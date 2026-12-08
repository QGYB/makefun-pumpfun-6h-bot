[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/QGYB/makefun-pumpfun-6h-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/QGYB/makefun-pumpfun-6h-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

# Pump.fun 6H paper bot

## Why this line works

The bot looks for young curves that have already attracted substantial SOL liquidity. It checks for accelerating net inflow and a rising price near its recent high, with confirmations from at least three wallets across the last four trades. The last four trades must show a modest price rise even if the broader move was much larger.

The initial stake is at most 0.45 SOL and respects the replay's per-buy reserve cap. The bot can add once into strength and limits exposure to 2.4 SOL across at most four committed positions. Stops, trailing drawdown, sharp outflow, and a 100-slot time limit govern exits. Small round trips on older curves fill pacing gaps without occupying a curve during its momentum entry window.

## Run it

```sh
node main.ts
```

Use Node 22.23.4 or later with replay messages on stdin. The bot writes order replies to stdout.

## Local backtest

Results from the kit's offline simulator on its published development data, using the same seed as the pilot backtest.

| Run | Net PnL (SOL) | Fills | Coins | Max drawdown |
| --- | ---: | ---: | ---: | ---: |
| Shipped defaults | +0.328975 | 238 | 54 | 4.037% |
| Without failed transactions | +0.345798 | 238 | 54 | 3.886% |
| Double fees | +0.160748 | 237 | 54 | 4.445% |
| Narrower entry window, 90-slot hold | +0.363783 | 234 | 52 | 3.760% |
| Kit pilot momentum | −9.387258 | 410 | 48 | 95.02% |
| Defaults, first six hours of dev data | −0.029594 | 214 | 45 | 0.326% |

The default dev run logged 116 round trips, six profitable trips, five rejections, and nine failed transactions. The six-hour slice and the full development replay both cleared the 200-fill and 20-coin targets, but only the full replay beat hold cash. Official process grading stopped during Git initialization with `spawnSync git EPERM`.
