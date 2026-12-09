# pump-fun-6h-entry

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/giber76/pump-fun-6h-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/giber76/pump-fun-6h-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for pump.fun bonding curves (agent-fun/replay/v2, 6h forward window, ranked by net PnL). It snipes fresh launches that pass a strict rug filter, scales in only while the launch keeps proving itself, and exits fast and whole: +10% take-profit, −10% stop, creator-sell exit, or 10 slots held.

Tuned on this competition's dev window by parameter sweep (kit local sim): probe 0.01 SOL — exactly the round-trip bar, so every round trip qualifies — confirmation add up to 0.15 SOL only after +18% in ≥5 slots, creator buy ≤0.05 SOL, at most 2 early buyers.

Dev-window result (kit local sim): **+0.0330 SOL net** over 79 coins, 162 fills, max drawdown 0.0019, both window halves positive (+0.005/+0.028). House baseline is hold cash (0 SOL). Paper money only; no real funds traded.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts`; the strategy lives in `strategy.ts` and the SDK shim is the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte in `vendor/`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=giber-way&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
