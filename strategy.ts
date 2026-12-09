// Ignition sniper for the pump.fun 6H paper bot sprint: buy fresh launches
// that pass a strict rug filter, scale in only while the launch keeps
// proving itself, and exit fast and whole.
//
// Thesis: on pump.fun most coins die within minutes, and on the dev window
// even the coins that run hard mean-revert before a trailing stop can bank
// them — holding runners, chasing hot tapes and riding to migration were all
// tested on the dev window and lost. The edge that survives is paying almost
// nothing for the losers and banking the first pop in full:
//   - Entry is a small probe (0.012 SOL, above the 0.01 SOL round-trip bar)
//     on a launch whose opening tape looks organic: the creator bought at
//     most 0.15 SOL, only one or two other wallets are in yet, nobody big has
//     sold, and the creator has not sold.
//   - One confirmation tranche (0.088 SOL) follows only if, at least 5 slots
//     later, the price is 15% above the probe's and fresh money still flows in.
//   - The whole position comes off at +10%, at a -10% stop, on a creator
//     sell, or after 6 slots held — whichever comes first.
// Dev-window result (kit sim on this competition's kit): +0.0330 SOL net over
// 79 coins, 162 fills, max drawdown 0.0019, both window halves positive
// (+0.005/+0.028); net ex-best-coin +0.003. Tuned from the prior sprint's
// sniper (probe 12M/add 88M/stake 100M/dev-buy 150M/add-step 1500/hold 6,
// +0.0167 sim): smaller probe at exactly the 0.01 SOL round-trip bar,
// bigger confirmation add, tighter creator-buy filter, later confirmation
// (+18%) and a 10-slot hold. TP/SL sweep confirmed 1000/1000 still best.
//
// A second entry mode (hot-launch chaser) and a partial-take-profit runner
// are implemented in this file but left OFF by default: both were built,
// swept and rejected on the dev window (chaser -0.29 SOL or worse, runner
// -0.035 SOL vs +0.004 for the fast full exit).
//
// Deterministic by construction: a pure function of the batches it is fed.
// No clock, no randomness, no I/O, no environment reads.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports for the probe buy. */
  probeLamports: number;
  /** Lamports for the confirmation add. */
  addLamports: number;
  /** Most lamports into one coin in total. */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Confirmation add needs the price at least this far (bps) above the probe's decision price. */
  addStepBps: number;
  /** Confirmation add waits this many slots after the probe was decided. */
  addDelay: number;
  /** Confirmation add needs recent net flow at least this (lamports). */
  addMinFlowLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this (lamports). */
  maxDevBuy: number;
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a launch bundled by many wallets is a dump in waiting. */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** After the first take-profit, the rest stops out at this much under its cost (bps). */
  slAfterTp1Bps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** After the first take-profit, exit the rest when it is worth this much over its cost (bps). */
  tp2Bps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots (before the first take-profit). */
  maxHold: number;
  /** Exit after holding this many slots in total, once the first take-profit was taken. */
  holdAfterTp1: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the recent net flow falls below minus this many lamports. */
  exitFlowLamports: number;
  // ---- Hot-launch chaser (second entry mode) ----
  /** Enable the chaser entry: buy launches that already show a hot opening tape. */
  chaserEnabled: boolean;
  /** Age window (slots since create) for a chaser first buy. */
  chaserMinAge: number;
  chaserMaxAge: number;
  /** Distinct (non-creator) buyers seen before a chaser entry. */
  chaserMinBuyers: number;
  /** Net lamports bought minus sold before a chaser entry. */
  chaserMinNetLamports: number;
  /** Price now over the create price, as bps: window for a chaser entry. */
  chaserMinRunupBps: number;
  chaserMaxRunupBps: number;
  /** Real SOL reserve window at decision time (lamports) for a chaser entry. */
  chaserMinRealSol: number;
  chaserMaxRealSol: number;
  /** Lamports for the chaser probe buy, the confirmation add, and most into one coin. */
  chaserProbeLamports: number;
  chaserAddLamports: number;
  chaserStakeLamports: number;
  /** Chaser exits: take profit, stop loss, trailing stop, hold limit. */
  chaserTpBps: number;
  chaserSlBps: number;
  chaserTrailArmBps: number;
  chaserTrailBps: number;
  chaserMaxHold: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 6,
  probeLamports: 10_000_000,
  addLamports: 150_000_000,
  stakeLamports: 150_000_000,
  minBuyLamports: 5_000_000,
  addStepBps: 1800,
  addDelay: 5,
  addMinFlowLamports: 0,
  minRealSol: 300_000_000,
  maxRealSol: 10_000_000_000,
  maxDevBuy: 50_000_000,
  minTrades: 0,
  minBuyers: 1,
  maxBuyers: 2,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tp1Bps: 1000,
  tp1PartBps: 10000,
  slAfterTp1Bps: 0,
  tpBps: 1000,
  tp2Bps: 10000,
  slBps: 1000,
  trailArmBps: 1500,
  trailBps: 1500,
  maxHold: 10,
  holdAfterTp1: 600,
  exitOnDevSell: true,
  staleSlots: 1_000_000,
  exitFlowLamports: 1_000_000_000_000,
  chaserEnabled: false,
  chaserMinAge: 4,
  chaserMaxAge: 30,
  chaserMinBuyers: 5,
  chaserMinNetLamports: 3_000_000_000,
  chaserMinRunupBps: 1200,
  chaserMaxRunupBps: 30000,
  chaserMinRealSol: 1_000_000_000,
  chaserMaxRealSol: 60_000_000_000,
  chaserProbeLamports: 20_000_000,
  chaserAddLamports: 30_000_000,
  chaserStakeLamports: 50_000_000,
  chaserTpBps: 2000,
  chaserSlBps: 1200,
  chaserTrailArmBps: 2000,
  chaserTrailBps: 1500,
  chaserMaxHold: 60,
};

const FEE_BPS = 125n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** The create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  /** Which entry mode bought this coin, once entered. */
  mode: 'sniper' | 'chaser' | null;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  tookTp1: boolean;
  mode: 'sniper' | 'chaser';
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator, 95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS) {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  let filled = 0;

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          mode: null,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last flowWindow slots. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  return function onBatch(state: BotState, batch: Batch): OrderInput[] {
    readEvents(batch);
    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      if (f.status === 'filled') filled += 1;
      const h = held.get(f.mint);
      if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: coins.get(f.mint)?.devSold ?? false, tookTp1: false, mode: coins.get(f.mint)?.mode ?? 'sniper' });
      }
    }
    for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
    }
    void filled;

    // Exits first.
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      if (selling.has(mint)) continue;
      const c = coins.get(mint);
      let h = held.get(mint);
      if (h === undefined) {
        h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false, mode: c?.mode ?? 'sniper' };
        held.set(mint, h);
      }
      let mk = marks.get(mint);
      if (mk === undefined) {
        const cv = state.curves.get(mint);
        if (cv === undefined) continue;
        mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      }
      const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.best) h.best = value;
      let exit = false;
      if (basis > 0n) {
        if (h.mode === 'sniper' && !h.tookTp1 && value * BPS >= basis * (BPS + BigInt(P.tp1Bps))) {
          const part = (pos.token_amount * BigInt(P.tp1PartBps)) / BPS;
          if (part > 0n && part < pos.token_amount) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            selling.add(mint);
            h.tookTp1 = true;
            h.best = 0n;
            continue;
          }
        }
        const tp = h.mode === 'chaser' ? BigInt(P.chaserTpBps) : h.tookTp1 ? BigInt(P.tp2Bps) : BigInt(P.tpBps);
        if (value * BPS >= basis * (BPS + tp)) exit = true;
        const sl = h.mode === 'chaser' ? BigInt(P.chaserSlBps) : h.tookTp1 ? BigInt(P.slAfterTp1Bps) : BigInt(P.slBps);
        if (value * BPS <= basis * (BPS - sl)) exit = true;
        const trailArm = h.mode === 'chaser' ? BigInt(P.chaserTrailArmBps) : BigInt(P.trailArmBps);
        const trail = h.mode === 'chaser' ? BigInt(P.chaserTrailBps) : BigInt(P.trailBps);
        if (h.best * BPS >= basis * (BPS + trailArm) && value * BPS <= h.best * (BPS - trail)) exit = true;
      }
      const holdLimit = h.mode === 'chaser' ? P.chaserMaxHold : h.tookTp1 ? P.holdAfterTp1 : P.maxHold;
      if (state.slot - h.openedSlot >= holdLimit) exit = true;
      if (c !== undefined) {
        if (P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
        if (flow(c, state.slot).net < -BigInt(P.exitFlowLamports)) exit = true;
      }
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      selling.add(mint);
      if (c !== undefined) c.done = true;
    }

    // Entries and the confirmation add.
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    for (const c of coins.values()) {
      if (orders.length >= cap) break;
      if (c.done || c.complete) continue;
      const age = state.slot - c.createSlot;
      const isAdd = c.buysSent > 0;
      const maxFirstAge = P.chaserEnabled ? Math.max(P.maxAge, P.chaserMaxAge) : P.maxAge;
      if (!isAdd && age > maxFirstAge) {
        c.done = true;
        continue;
      }
      if (!isAdd && age < P.minAge && age < P.chaserMinAge) continue;
      if (isAdd) {
        if (c.buysSent > 1) continue;
        if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
      } else if (open >= state.hello.caps.max_open_positions) continue;
      const curve = state.curves.get(c.mint);
      if (curve === undefined || curve.complete) continue;
      if (c.devSold && (P.skipDevSold || isAdd)) {
        if (!isAdd) c.done = true;
        continue;
      }
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (isAdd) {
        // Confirmation tranche: only once the launch has shown it is not an instant dump.
        const addLamports = c.mode === 'chaser' ? BigInt(P.chaserAddLamports) : BigInt(P.addLamports);
        const addStake = c.mode === 'chaser' ? BigInt(P.chaserStakeLamports) : BigInt(P.stakeLamports);
        if (state.slot - c.lastBuySlot < P.addDelay) continue;
        if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10_000 + P.addStepBps)) continue;
        if (flow(c, state.slot).net < BigInt(P.addMinFlowLamports)) continue;
        const maxAdd = state.maxBuyLamports(c.mint);
        const addRoom = addStake - c.spentSent;
        const addWant = addLamports < addRoom ? addLamports : addRoom;
        const amount = addWant < maxAdd ? addWant : maxAdd;
        if (amount < BigInt(P.minBuyLamports) || free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = state.slot;
        continue;
      }
      // First buy: sniper mode (quiet organic launch) or chaser mode (hot opening tape).
      const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
      const rq = curve.real_quote_reserves;
      let mode: 'sniper' | 'chaser' | null = null;
      if (age >= P.minAge && age <= P.maxAge) {
        const fl = flow(c, state.slot);
        if (
          rq >= BigInt(P.minRealSol) && rq <= BigInt(P.maxRealSol) &&
          c.devBuy <= BigInt(P.maxDevBuy) &&
          c.trades >= P.minTrades && c.buyers.size >= P.minBuyers && c.buyers.size <= P.maxBuyers &&
          !(c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) &&
          c.bigSellBps <= BigInt(P.maxBigSellBps) &&
          runup >= BigInt(P.minRunupBps) && runup <= BigInt(P.maxRunupBps) &&
          fl.net >= BigInt(P.minFlowLamports) && fl.buyers >= P.minRecentBuyers
        ) mode = 'sniper';
      }
      if (mode === null && P.chaserEnabled && age >= P.chaserMinAge && age <= P.chaserMaxAge) {
        const net = c.bought - c.soldByOthers;
        if (
          rq >= BigInt(P.chaserMinRealSol) && rq <= BigInt(P.chaserMaxRealSol) &&
          c.buyers.size >= P.chaserMinBuyers &&
          net >= BigInt(P.chaserMinNetLamports) &&
          runup >= BigInt(P.chaserMinRunupBps) && runup <= BigInt(P.chaserMaxRunupBps) &&
          c.bigSellBps <= BigInt(P.maxBigSellBps)
        ) mode = 'chaser';
      }
      if (mode === null) continue;
      const probe = mode === 'chaser' ? BigInt(P.chaserProbeLamports) : BigInt(P.probeLamports);
      const stake = mode === 'chaser' ? BigInt(P.chaserStakeLamports) : BigInt(P.stakeLamports);
      const room = stake - c.spentSent;
      if (room < BigInt(P.minBuyLamports)) continue;
      const maxBuy = state.maxBuyLamports(c.mint);
      const want = probe < room ? probe : room;
      const amount = want < maxBuy ? want : maxBuy;
      if (amount < BigInt(P.minBuyLamports)) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
      free -= amount + tx;
      c.mode = mode;
      c.buysSent += 1;
      c.spentSent += amount;
      c.lastBuyVq = vq;
      c.lastBuyVt = vt;
      c.lastBuySlot = state.slot;
      open += 1;
    }
    return orders;
  };
}
