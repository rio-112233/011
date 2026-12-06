# STRATEGY.md — BTC Ledger bot

## The idea in one paragraph

Trade rarely, only into a confirmed and *efficient* uptrend, and let a wide
trailing stop plus a portfolio drawdown guard do all the selling. The score is
`final BTC × (1 − worst drawdown)`, so a single deep drawdown costs as much as
a missed rally: this bot is built to never bleed. It makes 2 trades on the
practice window (both buys, held to the end) and 0 trades on a falling or flat
window — it would rather sit in BTC than churn.

## How it decides

One line in (a closed 15-minute candle for ETH, SOL or RAY, quoted in BTC),
one decision out. Per asset it keeps the log closes and two EMAs on them
(fast 24 steps ≈ 6 h, slow 96 steps ≈ 24 h). It also mirrors its own ledger
exactly — BTC balance, positions, pending fills at the next candle's open,
0.3% fee — so every percentage it asks for is a percentage of its true total
holdings.

**Enter** (buy 50% of total holdings, 60% on a very strong trend) only when
all of these hold:

- at least 96 closes of history (warm-up),
- fast EMA above slow EMA,
- 24 h log return above +2.5% (above +4.5% for the larger size),
- 6 h log return positive,
- Kaufman efficiency ratio over 48 steps at or above 0.35 — the chop
  filter: the net move must be at least 35% of the total path travelled, so
  sideways noise does not trigger entries.

**Exit** (sell 100%) only on the trailing stop: the log close falls more than
6% below the highest close since entry. There is deliberately **no** exit on
an EMA cross-down — in chop that whipsaws, and the kit's own momentum
baseline shows what churn costs (440 trades, score 0.62 on practice).

**Drawdown guard** (portfolio level): if total holdings fall 3% below their
peak, sell half of every position; at 5% below peak, sell everything. After
any exit, the asset waits 24 steps before it may re-enter.

## What it does not do

- No hardcoded dates, no asset-specific rules: the same rule runs on ETH,
  SOL and RAY.
- No randomness, no network, no files: fully deterministic (two runs give
  byte-identical decisions).
- Never trades more than the BTC balance allows: a buy is shrunk to what the
  balance minus pending buys affords, and skipped entirely below 20%.
- Orders on the last step are never placed (they cannot fill); the bot simply
  holds then.

## Practice results (kit dataset, 2026-12-01 → 2026-12-04, 288 steps)

| Bot | Final BTC | Worst drawdown | Score | Trades |
| --- | --- | --- | --- | --- |
| This bot | 1.0408 | 2.08% | **1.0192** | 2 |
| Buy-and-hold (⅓ each) | 1.0809 | 2.45% | 1.0544 | 3 |
| Kit momentum baseline | 0.7880 | 21.20% | 0.6209 | 440 |
| Hold-only | 1.0000 | 0.00% | 1.0000 | 0 (not prize-eligible) |

Buy-and-hold wins on this one window because the whole rally came in the
second half and it was invested from step 0. The bot trades that upside for
downside protection, and it shows on stress tests of the same data: with the
price paths reversed (alts falling ~9% vs BTC instead of rising), this bot
scores **1.0000 with 0 trades** while buy-and-hold scores 0.8231; on the flat
first half alone it scores 1.0000 with 0 trades. It was tuned for robustness
across regimes, not for the maximum practice score.
