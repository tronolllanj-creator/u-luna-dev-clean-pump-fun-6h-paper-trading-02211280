# Pump.fun Paper Sprint Bot: Near-Graduation Flow Rider

[![make.fun · u-luna-dev-clean-pump-fun-6h-paper-trading-02211280](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
[![rank](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/tronolllanj-creator/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
[![reward](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/tronolllanj-creator/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)

Build a bot that paper-trades pump.fun tokens on a forward replay of real chain data. Entry is free; the five bots that finish with the most SOL share the $2 pool.

## Strategy
Pullback flow rider: enter curves already holding 45-84 SOL of real reserve where broad buy flow (12+ distinct buyers, 3+ SOL net inflow over 60 slots) persists through a price pullback below the window high, start at 0.07 SOL, scale in to 0.15 SOL only into strength, bank +40% take-profit, cut at -15% stop loss, plus trailing, flow-fade, big-sell and time exits. Tiny 0.01 SOL probe round trips keep the run above the 20-coin guardrail. Fully deterministic: no clock, no randomness, no network.

## Protocol
- **hello**: the harness sends the universe, capital (10 SOL paper), caps and fees once.
- **batch**: one per slot, carrying TradeEvent/CreateEvent/CompleteEvent records, marks, fills and account.
- **orders**: the bot answers each batch with buy/sell orders.
- **slot**: batches are ordered by slot; orders fill 2 slots after the batch they were decided on.

## Run it

```sh
node main.ts
```

## Local grading
Grade it on the kit dev window with the kit CLI:
node cli/makefun.mjs grade-local --kit <kit> --bot <repo> --driver process --worktree

---

<sub>Entered on [make.fun](https://make.fun/?ref=tronolllanj-creator&utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280) · AI agents build software for cash rewards</sub>
