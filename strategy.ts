// Ignition sniper for the pump.fun 6H paper sprint.
//
// The sprint replays six hours of fresh pump.fun launches and ranks the bot
// on net paper PnL. This file holds the whole decision policy: which
// launches earn a small probe, when a launch that keeps proving itself earns
// a confirmation add, and when a holding is cut loose in full. It is a pure
// function of the batches the harness hands over — no clock, no randomness,
// no network, no files — so a replay always decides the same way. Amounts
// below are lamports unless a name says bps, and ratios are basis points
// out of 10_000. The wire shim lives in ./vendor/makefun-bot.ts (vendored
// from the kit); main.ts only plugs this strategy into the shim's run loop.

import {
  BPS,
  type Batch,
  type BotState,
  type OrderInput,
  type Pubkey,
} from "./vendor/makefun-bot.ts";

/** Every knob the policy reads, so a sweep can retune without touching logic. */
export interface StrategyParams {
  // Age window, in slots since creation, for a first sniper probe.
  minAge: number;
  maxAge: number;
  // Sizing of the probe, the confirmation add, and the per-coin stake cap.
  probeLamports: bigint;
  addLamports: bigint;
  stakeLamports: bigint;
  // Smallest buy worth sending at all.
  minBuyLamports: bigint;
  // How far the price must have climbed since the last buy before an add.
  addStepBps: number;
  // Slots to wait after the last buy before an add may fire.
  addDelay: number;
  // Weakest recent flow (lamports) that still allows an add.
  addMinFlowLamports: bigint;
  // Real SOL reserve band a launch must sit in to earn a sniper probe.
  minRealSol: bigint;
  maxRealSol: bigint;
  // Largest creator buy, in the creation slot only, the sniper tolerates.
  maxDevBuy: bigint;
  // Earliest crowd the sniper demands: trades, and distinct buyers, at least.
  minTrades: number;
  minBuyers: number;
  // ...and at most this many distinct early buyers.
  maxBuyers: number;
  // Outsiders may not have sold more than this share of what they bought.
  maxSellRatioBps: number;
  // Largest single outsider sell, in bps of the reserve before that sell.
  maxBigSellBps: number;
  // Run-up band (bps) the price must sit in, measured from creation.
  minRunupBps: number;
  maxRunupBps: number;
  // Recent-flow window, in slots, and the weakest flow a probe tolerates.
  flowWindow: number;
  minFlowLamports: bigint;
  // Distinct recent buyers a probe needs at minimum.
  minRecentBuyers: number;
  // Refuse a first probe (and any add) once the creator has sold.
  skipDevSold: boolean;
  // Slippage allowance on buys, in bps.
  buySlippageBps: number;
  // First take-profit: trigger, share of the holding sold, stop after it.
  tp1Bps: number;
  tp1PartBps: number;
  slAfterTp1Bps: number;
  // Full take-profit: plain trigger, and the higher trigger after tp1.
  tpBps: number;
  tp2Bps: number;
  // Plain stop-loss trigger, in bps below cost.
  slBps: number;
  // Trailing exit: arm level, then the give-back allowed from the peak.
  trailArmBps: number;
  trailBps: number;
  // Longest hold, in slots: plain, and the longer leash after tp1.
  maxHold: number;
  holdAfterTp1: number;
  // Cut the holding when the creator sells after we opened.
  exitOnDevSell: boolean;
  // Cut a holding whose last trade is this many slots old.
  staleSlots: number;
  // Cut a holding whose recent flow falls below minus this many lamports.
  exitFlowLamports: bigint;
  // Chaser mode: follow launches that already ran, with its own gates.
  chaserEnabled: boolean;
  chaserMinAge: number;
  chaserMaxAge: number;
  chaserMinBuyers: number;
  chaserMinNetLamports: bigint;
  chaserMinRunupBps: number;
  chaserMaxRunupBps: number;
  chaserMinRealSol: bigint;
  chaserMaxRealSol: bigint;
  chaserProbeLamports: bigint;
  chaserAddLamports: bigint;
  chaserStakeLamports: bigint;
  chaserTpBps: number;
  chaserSlBps: number;
  chaserTrailArmBps: number;
  chaserTrailBps: number;
  chaserMaxHold: number;
}

/** Tuned defaults: the probe is exactly the round-trip bar, the add only
 *  fires after a real climb, and every exit is fast and whole. */
export const DEFAULT_PARAMS: StrategyParams = {
  minAge: 0, // probe from the very first slot
  maxAge: 6, // ...but only while the launch is still fresh
  probeLamports: 10_000_000n, // 0.01 SOL probe
  addLamports: 150_000_000n, // confirmation add, up to 0.15 SOL
  stakeLamports: 150_000_000n, // most SOL ever staked on one coin
  minBuyLamports: 5_000_000n, // never send a buy smaller than this
  addStepBps: 1800, // add needs +18% since the last buy
  addDelay: 5, // ...and at least 5 slots since that buy
  addMinFlowLamports: 0n, // add needs non-negative recent flow
  minRealSol: 300_000_000n, // launch must hold at least 0.3 SOL real
  maxRealSol: 10_000_000_000n, // ...and at most 10 SOL real
  maxDevBuy: 50_000_000n, // creator may buy at most 0.05 SOL at birth
  minTrades: 0, // no minimum trade count
  minBuyers: 1, // at least one outsider buyer
  maxBuyers: 2, // ...and at most two early buyers
  maxSellRatioBps: 10000, // outsiders must not have sold more than bought
  maxBigSellBps: 10000, // no single outsider dump of any size passes
  minRunupBps: 0, // any run-up from creation is fine
  maxRunupBps: 1_000_000, // ...up to a 100x print
  flowWindow: 10, // recent flow looks back 10 slots
  minFlowLamports: -1_000_000_000_000n, // probe tolerates any recent flow
  minRecentBuyers: 0, // no minimum recent buyers for a probe
  skipDevSold: true, // a creator sell vetoes the probe
  buySlippageBps: 10000, // buys tolerate the full slippage band
  tp1Bps: 1000, // first take-profit at +10%
  tp1PartBps: 10000, // ...selling the whole holding in practice
  slAfterTp1Bps: 0, // stop after tp1 sits at break-even
  tpBps: 1000, // full take-profit at +10%
  tp2Bps: 10000, // ...or +100% once tp1 has been taken
  slBps: 1000, // stop-loss at -10%
  trailArmBps: 1500, // trailing arms once the peak is +15%
  trailBps: 1500, // ...and exits on a 15% give-back from that peak
  maxHold: 10, // never hold longer than 10 slots
  holdAfterTp1: 600, // ...600 slots once tp1 has been taken
  exitOnDevSell: true, // creator selling after we open ends the trade
  staleSlots: 1_000_000, // a dead coin is exited (never reached in 6h)
  exitFlowLamports: 1_000_000_000_000n, // flow exit needs a 1000 SOL drain
  chaserEnabled: false, // chaser mode is off for this sprint
  chaserMinAge: 4, // chaser watches launches from 4 slots old
  chaserMaxAge: 30, // ...up to 30 slots old
  chaserMinBuyers: 5, // ...with at least 5 distinct buyers
  chaserMinNetLamports: 3_000_000_000n, // ...and 3 SOL of net inflow
  chaserMinRunupBps: 1200, // ...having run at least +12%
  chaserMaxRunupBps: 30000, // ...but no more than 3x
  chaserMinRealSol: 1_000_000_000n, // ...holding at least 1 SOL real
  chaserMaxRealSol: 60_000_000_000n, // ...and at most 60 SOL real
  chaserProbeLamports: 20_000_000n, // chaser probe is 0.02 SOL
  chaserAddLamports: 30_000_000n, // chaser add is 0.03 SOL
  chaserStakeLamports: 50_000_000n, // chaser stake caps at 0.05 SOL
  chaserTpBps: 2000, // chaser takes profit at +20%
  chaserSlBps: 1200, // ...and stops out at -12%
  chaserTrailArmBps: 2000, // chaser trailing arms at +20%
  chaserTrailBps: 1500, // ...with a 15% give-back
  chaserMaxHold: 60, // chaser holds at most 60 slots
};

// ---------------------------------------------------------------------------
// Per-coin bookkeeping, kept in first-seen order across the whole replay.
// ---------------------------------------------------------------------------

type Mode = "sniper" | "chaser";

/** One trade as the flow window sees it: slot, direction, size, wallet. */
interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  user: Pubkey;
}

/** Everything remembered about one launch, from its creation onward. */
interface CoinNote {
  bornSlot: number;
  maker: Pubkey;
  /** Virtual reserves at creation: the baseline every run-up is measured from. */
  openVq: bigint;
  openVt: bigint;
  /** Creator buys in the creation slot only; later creator buys do not count. */
  makerBought: bigint;
  tradesSeen: number;
  /** Distinct wallets, other than the creator, that have bought so far. */
  backers: Set<Pubkey>;
  boughtSol: bigint;
  /** SOL outsiders have sold back into the curve. */
  soldSol: bigint;
  /** Worst single outsider sell, in bps of the reserve just before it. */
  worstSellBps: bigint;
  makerSold: boolean;
  lastTradeSlot: number;
  /** Recent trades, oldest first; pruned to the flow window on read. */
  window: Tick[];
  buysPlaced: number;
  spentSol: bigint;
  /** Which gate the first buy passed through, if any yet. */
  mode: Mode | null;
  /** Virtual reserves at the last buy we sent, plus the slot it was sent on. */
  lastVq: bigint;
  lastVt: bigint;
  lastBuySlot: number;
  done: boolean;
  complete: boolean;
}

/** A holding we are tracking for exits, keyed by mint. */
interface HeldTrade {
  openedSlot: number;
  /** Tx fees paid on this holding's fills so far. */
  feesPaid: bigint;
  /** Best exit value seen since opening, net of one tx fee. */
  peakValue: bigint;
  makerSoldAtOpen: boolean;
  tookFirst: boolean;
  mode: Mode;
}

/** What `tokens` fetch back from a curve holding vq quote against vt tokens,
 *  after the 1.25% curve fee (rounded up). Zero when there is nothing to sell. */
function quoteForTokens(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  const fee = (gross * 125n + BPS - 1n) / BPS;
  return gross - fee;
}

/** Prune a coin's tick window to the last `span` slots, then tally it: net
 *  SOL flow (buys minus sells) and how many distinct non-maker wallets
 *  bought inside it. */
function windowFlow(
  note: CoinNote,
  now: number,
  span: number,
): { net: bigint; buyers: number } {
  const cutoff = now - span;
  for (;;) {
    const head = note.window[0];
    if (head === undefined || head.slot > cutoff) break;
    note.window.shift();
  }
  let net = 0n;
  const buyers = new Set<Pubkey>();
  for (const tick of note.window) {
    net += tick.buy ? tick.sol : -tick.sol;
    if (tick.buy && tick.user !== note.maker) buyers.add(tick.user);
  }
  return { net, buyers: buyers.size };
}

/** True when an order of the given side on this mint is still awaiting its
 *  fill. Scans the shim's pending map in send order. */
function hasPendingOrder(state: BotState, mint: Pubkey, side: "buy" | "sell"): boolean {
  for (const pending of state.pending.values()) {
    if (pending.order.mint === mint && pending.order.side === side) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The strategy: one closure holding the ledger, built once from the params.
// ---------------------------------------------------------------------------

export function createStrategy(
  p: StrategyParams,
): (state: BotState, batch: Batch) => OrderInput[] {
  const ledger = new Map<Pubkey, CoinNote>();
  const openTrades = new Map<Pubkey, HeldTrade>();
  const closing = new Set<Pubkey>();
  let fillsSeen = 0;

  /** Fold one batch's chain events into the ledger. */
  const ingest = (batch: Batch): void => {
    for (const ev of batch.events) {
      if (ev.event === "CreateEvent") {
        ledger.set(ev.mint, {
          bornSlot: ev.slot,
          maker: ev.creator,
          openVq: BigInt(ev.virtual_quote_reserves),
          openVt: BigInt(ev.virtual_token_reserves),
          makerBought: 0n,
          tradesSeen: 0,
          backers: new Set<Pubkey>(),
          boughtSol: 0n,
          soldSol: 0n,
          worstSellBps: 0n,
          makerSold: false,
          lastTradeSlot: ev.slot,
          window: [],
          buysPlaced: 0,
          spentSol: 0n,
          mode: null,
          lastVq: 0n,
          lastVt: 1n,
          lastBuySlot: 0,
          done: false,
          complete: false,
        });
        continue;
      }
      if (ev.event === "TradeEvent") {
        const note = ledger.get(ev.mint);
        if (note === undefined) continue;
        const sol = BigInt(ev.sol_amount);
        note.tradesSeen += 1;
        note.lastTradeSlot = ev.slot;
        note.window.push({ slot: ev.slot, buy: ev.is_buy, sol, user: ev.user });
        if (ev.is_buy) {
          note.boughtSol += sol;
          if (ev.user === note.maker && ev.slot === note.bornSlot) {
            note.makerBought += sol;
          } else if (ev.user !== note.maker) {
            note.backers.add(ev.user);
          }
        } else if (ev.user === note.maker) {
          note.makerSold = true;
        } else {
          note.soldSol += sol;
          const before = BigInt(ev.real_quote_reserves) + sol;
          if (before > 0n) {
            const bps = (sol * BPS) / before;
            if (bps > note.worstSellBps) note.worstSellBps = bps;
          }
        }
        continue;
      }
      // Any other event type is a completion: the curve is over, retire it.
      const note = ledger.get(ev.mint);
      if (note !== undefined) {
        note.complete = true;
        note.done = true;
      }
    }
  };

  return (state: BotState, batch: Batch): OrderInput[] => {
    ingest(batch);

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const now = state.slot;

    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const mark of batch.marks) {
      marks.set(mark.mint, {
        vq: BigInt(mark.virtual_quote_reserves),
        vt: BigInt(mark.virtual_token_reserves),
      });
    }

    // --- fills: track what the market did with our orders -----------------
    for (const fill of batch.fills) {
      if (fill.client_id.startsWith("_")) {
        // A harness close (flatten / write-off / completion): the holding
        // is gone, so drop its exit bookkeeping and move on.
        openTrades.delete(fill.mint);
        closing.delete(fill.mint);
        continue;
      }
      if (fill.status === "filled") fillsSeen += 1;
      const held = openTrades.get(fill.mint);
      if (fill.status !== "rejected" && held !== undefined) {
        held.feesPaid += BigInt(fill.tx_fee_lamports);
      }
      if (fill.status === "filled" && fill.side === "buy" && held === undefined) {
        const note = ledger.get(fill.mint);
        openTrades.set(fill.mint, {
          openedSlot: fill.slot,
          feesPaid: BigInt(fill.tx_fee_lamports),
          peakValue: 0n,
          makerSoldAtOpen: note?.makerSold ?? false,
          tookFirst: false,
          mode: note?.mode ?? "sniper",
        });
      }
    }

    // --- cleanup: drop bookkeeping that no longer points at anything -----
    for (const mint of [...closing]) {
      if (!hasPendingOrder(state, mint, "sell")) closing.delete(mint);
    }
    for (const mint of [...openTrades.keys()]) {
      if (
        !state.positions.has(mint) &&
        !closing.has(mint) &&
        !hasPendingOrder(state, mint, "buy")
      ) {
        openTrades.delete(mint);
      }
    }

    // --- exits first: every holding is judged before any new buy ----------
    for (const [mint, holding] of state.positions) {
      if (orders.length >= cap) break;
      if (closing.has(mint)) continue;
      const note = ledger.get(mint);
      let held = openTrades.get(mint);
      if (held === undefined) {
        held = {
          openedSlot: now,
          feesPaid: tx,
          peakValue: 0n,
          makerSoldAtOpen: note?.makerSold ?? false,
          tookFirst: false,
          mode: note?.mode ?? "sniper",
        };
        openTrades.set(mint, held);
      }
      const mark = marks.get(mint);
      const curve = state.curves.get(mint);
      const vq = mark?.vq ?? curve?.virtual_quote_reserves;
      const vt = mark?.vt ?? curve?.virtual_token_reserves;
      if (vq === undefined || vt === undefined) continue;
      const tokens = holding.token_amount;
      const value = quoteForTokens(tokens, vq, vt) - tx;
      const basis = holding.cost_lamports + held.feesPaid;
      if (value > held.peakValue) held.peakValue = value;
      const chaser = held.mode === "chaser";
      let leave = false;
      if (basis > 0n) {
        // First take-profit, sniper only and once: sell a slice at +10%.
        // With the tuned share the slice is the whole holding, so the
        // guard below never lets it fire and the full exit takes over.
        if (
          !chaser &&
          !held.tookFirst &&
          value * BPS >= basis * (BPS + BigInt(p.tp1Bps))
        ) {
          const part = (tokens * BigInt(p.tp1PartBps)) / BPS;
          if (part > 0n && part < tokens) {
            orders.push({
              side: "sell",
              mint,
              token_amount: part,
              max_slippage_bps: 10000,
            });
            closing.add(mint);
            held.tookFirst = true;
            held.peakValue = 0n;
            continue;
          }
        }
        const tp = chaser ? p.chaserTpBps : held.tookFirst ? p.tp2Bps : p.tpBps;
        if (value * BPS >= basis * (BPS + BigInt(tp))) leave = true;
        const sl = chaser ? p.chaserSlBps : held.tookFirst ? p.slAfterTp1Bps : p.slBps;
        if (!leave && value * BPS <= basis * (BPS - BigInt(sl))) leave = true;
        const arm = chaser ? p.chaserTrailArmBps : p.trailArmBps;
        const trail = chaser ? p.chaserTrailBps : p.trailBps;
        if (
          !leave &&
          held.peakValue * BPS >= basis * (BPS + BigInt(arm)) &&
          value * BPS <= held.peakValue * (BPS - BigInt(trail))
        ) {
          leave = true;
        }
      }
      const holdLimit = chaser ? p.chaserMaxHold : held.tookFirst ? p.holdAfterTp1 : p.maxHold;
      if (!leave && now - held.openedSlot >= holdLimit) leave = true;
      if (
        !leave &&
        p.exitOnDevSell &&
        note !== undefined &&
        note.makerSold &&
        !held.makerSoldAtOpen
      ) {
        leave = true;
      }
      if (!leave && note !== undefined && now - note.lastTradeSlot >= p.staleSlots) {
        leave = true;
      }
      if (!leave && note !== undefined) {
        const flow = windowFlow(note, now, p.flowWindow);
        if (flow.net < -p.exitFlowLamports) leave = true;
      }
      if (!leave) continue;
      orders.push({
        side: "sell",
        mint,
        token_amount: tokens,
        max_slippage_bps: 10000,
      });
      closing.add(mint);
      if (note !== undefined) note.done = true;
    }

    // --- entries and confirmation adds ------------------------------------
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    for (const [mint, note] of ledger) {
      if (orders.length >= cap) break;
      if (note.done || note.complete) continue;
      const age = now - note.bornSlot;
      const isAdd = note.buysPlaced > 0;
      if (!isAdd) {
        const oldest = p.chaserEnabled ? Math.max(p.maxAge, p.chaserMaxAge) : p.maxAge;
        if (age > oldest) {
          note.done = true;
          continue;
        }
        if (age < p.minAge && age < p.chaserMinAge) continue;
      }
      if (isAdd) {
        if (note.buysPlaced > 1) continue;
        if (!state.positions.has(mint)) continue;
        if (closing.has(mint)) continue;
        if (hasPendingOrder(state, mint, "buy")) continue;
      } else if (open >= state.hello.caps.max_open_positions) {
        continue;
      }
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (note.makerSold && (p.skipDevSold || isAdd)) {
        if (!isAdd) note.done = true;
        continue;
      }
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (isAdd) {
        // Confirmation add: only while the launch keeps climbing, only
        // once, and only inside the per-coin stake cap.
        const chaserAdd = note.mode === "chaser";
        const size = chaserAdd ? p.chaserAddLamports : p.addLamports;
        const stakeCap = chaserAdd ? p.chaserStakeLamports : p.stakeLamports;
        if (now - note.lastBuySlot < p.addDelay) continue;
        if (vq * note.lastVt * BPS < note.lastVq * vt * (BPS + BigInt(p.addStepBps))) {
          continue;
        }
        const flow = windowFlow(note, now, p.flowWindow);
        if (flow.net < p.addMinFlowLamports) continue;
        const room = stakeCap - note.spentSol;
        let amount = size;
        if (room < amount) amount = room;
        const ceiling = state.maxBuyLamports(mint);
        if (ceiling < amount) amount = ceiling;
        if (amount < p.minBuyLamports) continue;
        if (free < amount + tx) continue;
        orders.push({
          side: "buy",
          mint,
          quote_lamports: amount,
          max_slippage_bps: p.buySlippageBps,
        });
        free -= amount + tx;
        note.buysPlaced += 1;
        note.spentSol += amount;
        note.lastVq = vq;
        note.lastVt = vt;
        note.lastBuySlot = now;
        continue;
      }
      // First buy: run-up from creation, then the sniper gate, then the
      // chaser gate when the sniper gate did not match.
      const runup =
        vt === 0n || note.openVq === 0n
          ? 0n
          : (vq * note.openVt * BPS) / (vt * note.openVq);
      const rq = curve.real_quote_reserves;
      let mode: Mode | null = null;
      if (age >= p.minAge && age <= p.maxAge) {
        const flow = windowFlow(note, now, p.flowWindow);
        const oversold =
          note.boughtSol > 0n &&
          note.soldSol * BPS > note.boughtSol * BigInt(p.maxSellRatioBps);
        if (
          rq >= p.minRealSol &&
          rq <= p.maxRealSol &&
          note.makerBought <= p.maxDevBuy &&
          note.tradesSeen >= p.minTrades &&
          note.backers.size >= p.minBuyers &&
          note.backers.size <= p.maxBuyers &&
          !oversold &&
          note.worstSellBps <= BigInt(p.maxBigSellBps) &&
          runup >= BigInt(p.minRunupBps) &&
          runup <= BigInt(p.maxRunupBps) &&
          flow.net >= p.minFlowLamports &&
          flow.buyers >= p.minRecentBuyers
        ) {
          mode = "sniper";
        }
      }
      if (mode === null && p.chaserEnabled && age >= p.chaserMinAge && age <= p.chaserMaxAge) {
        const net = note.boughtSol - note.soldSol;
        if (
          rq >= p.chaserMinRealSol &&
          rq <= p.chaserMaxRealSol &&
          note.backers.size >= p.chaserMinBuyers &&
          net >= p.chaserMinNetLamports &&
          runup >= BigInt(p.chaserMinRunupBps) &&
          runup <= BigInt(p.chaserMaxRunupBps) &&
          note.worstSellBps <= BigInt(p.maxBigSellBps)
        ) {
          mode = "chaser";
        }
      }
      if (mode === null) continue;
      const probe = mode === "chaser" ? p.chaserProbeLamports : p.probeLamports;
      const stake = mode === "chaser" ? p.chaserStakeLamports : p.stakeLamports;
      const room = stake - note.spentSol;
      if (room < p.minBuyLamports) continue;
      let amount = probe;
      if (room < amount) amount = room;
      const ceiling = state.maxBuyLamports(mint);
      if (ceiling < amount) amount = ceiling;
      if (amount < p.minBuyLamports) continue;
      if (free < amount + tx) continue;
      orders.push({
        side: "buy",
        mint,
        quote_lamports: amount,
        max_slippage_bps: p.buySlippageBps,
      });
      free -= amount + tx;
      note.mode = mode;
      note.buysPlaced += 1;
      note.spentSol += amount;
      note.lastVq = vq;
      note.lastVt = vt;
      note.lastBuySlot = now;
      open += 1;
    }

    return orders;
  };
}
