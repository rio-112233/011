# BTC Ledger — Trend Bot

[![BTC Ledger](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rio-112233/011/rank.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rio-112233/011/reward.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A deterministic trend-following bot for the make.fun BTC Ledger bounty
($50): it trades ETH, SOL and RAY against BTC on 15-minute candles, starting
from 1 BTC of paper money, paying 0.3% per trade. Score = final BTC ×
(1 − worst drawdown).

## Strategy

Enter only a confirmed, *efficient* uptrend: fast EMA (6 h) above slow EMA
(24 h), 24 h return above +2.5%, and a Kaufman efficiency ratio ≥ 0.35 over
48 steps (the chop filter). Buy 50% of total holdings (60% on a very strong
trend). Exit only on a wide 6% trailing stop or a portfolio drawdown guard
(sell half at −3% from peak equity, all at −5%), with a 24-step cooldown
before re-entering. No churn, no overfitting: the same rule runs on every
asset, no hardcoded dates.

See [STRATEGY.md](STRATEGY.md) for the full description.

## Practice results (kit dataset, 2026-12-01 → 2026-12-04)

| Bot | Final BTC | Worst drawdown | Score | Trades |
| --- | --- | --- | --- | --- |
| This bot | 1.0408 | 2.08% | **1.0192** | 2 |
| Buy-and-hold (⅓ each) | 1.0809 | 2.45% | 1.0544 | 3 |
| Kit momentum baseline | 0.7880 | 21.20% | 0.6209 | 440 |

On stress tests it holds up: with the price paths reversed (alts falling vs
BTC) it scores 1.0000 with 0 trades, while buy-and-hold scores 0.8231.

## Run

`node main.ts` — reads candle lines on stdin, writes one decision per line
on stdout, exits on EOF. No dependencies, no network, deterministic.
