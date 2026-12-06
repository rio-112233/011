// BTC Ledger bot: deterministic trend-follower over ETH / SOL / RAY quoted in BTC.
//
// One line in (a closed 15-minute candle), one decision out, in lockstep.
// Prices are exact BigInt pBTC strings; all decisions use log closes (floats
// only for ratios, never for money). The bot mirrors its own ledger exactly
// (balance, positions, pending fills at the next candle's open, 0.3% fee) so
// every percentage it asks for is a percentage of its true total holdings.
//
// Strategy (see STRATEGY.md): per asset, enter only a confirmed, efficient
// uptrend (fast EMA above slow EMA, strong 24 h return, high Kaufman
// efficiency ratio over 48 steps — the chop filter), exit on a wide trailing
// stop or a portfolio drawdown guard, then wait out a cooldown before any
// re-entry. Few trades, no churn: the final window is unseen, so the bot
// generalises instead of overfitting the practice data.
//
// Run as `node /bot/main.ts`. No imports, no network, no randomness.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const BPS = 10000n;
const FEE_BPS = 30n;
const START_BTC = PBTC;

// --- Parameters (round numbers, chosen for robustness across regimes) -----
const FAST_SPAN = 24; // ~6 h EMA on log closes
const SLOW_SPAN = 96; // ~24 h EMA on log closes
const WARMUP = 96; // closes before any entry
const ER_WINDOW = 48; // steps for the efficiency ratio
const ER_MIN = 0.35; // efficiency ratio needed to enter (chop filter)
const ENTRY_RET = 0.025; // 24 h log return needed to enter
const STRONG_RET = 0.045; // 24 h return for the larger size
const BASE_PCT = 50; // buy size, percent of total holdings
const STRONG_PCT = 60; // buy size on a very strong trend
const TRAIL_DROP = 0.06; // 6% below the high since entry: exit
const COOLDOWN = 24; // steps to wait after any exit before re-entering
const DD_SOFT = 0.03; // equity 3% under peak: sell half of everything
const DD_HARD = 0.05; // equity 5% under peak: sell everything

const HOLD = '{"action":"hold"}\n';

/** Every line of stdin, split on "\n" alone, decoded as UTF-8. */
async function* stdinLines() {
  let rest = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

const value = (qty, price) => (qty * price) / PBTC;
const afterFee = (x) => (x * (BPS - FEE_BPS)) / BPS;

class Asset {
  closes = []; // log closes, newest last
  emaFast = null;
  emaSlow = null;
  qty = 0n; // position, 10^-12 units
  latestClose = 0n;
  highSinceEntry = 0; // log close high while holding
  pending = null; // { side, amount (spend pBTC for buy, qty for sell), t }
  coolUntil = -1; // step number before which no re-entry
}

const assets = new Map();
let balance = START_BTC; // pBTC
let peakEquity = START_BTC; // pBTC, highest total holdings seen
let stepNo = -1;
let lastStepSeen = -1;

function getAsset(name) {
  let a = assets.get(name);
  if (a === undefined) assets.set(name, (a = new Asset()));
  return a;
}

/** Total holdings: BTC balance plus every position at its latest close. */
function equity() {
  let e = balance;
  for (const a of assets.values()) if (a.qty > 0n) e += value(a.qty, a.latestClose);
  return e;
}

/** Spend of buys still waiting to fill (they have not left the balance). */
function waitingBuys() {
  let s = 0n;
  for (const a of assets.values()) if (a.pending !== null && a.pending.side === 'buy') s += a.pending.amount;
  return s;
}

function logReturn(a, n) {
  const c = a.closes;
  if (c.length <= n) return 0;
  return c[c.length - 1] - c[c.length - 1 - n];
}

/** Kaufman efficiency ratio over n steps: |net move| / sum |moves|. */
function effRatio(a, n) {
  const c = a.closes;
  if (c.length <= n) return 0;
  let sum = 0;
  for (let i = c.length - n; i < c.length; i++) sum += Math.abs(c[i] - c[i - 1]);
  if (sum === 0) return 0;
  return Math.abs(c[c.length - 1] - c[c.length - 1 - n]) / sum;
}

/** Settle this asset's pending order against the candle it fills on. */
function settle(a, line) {
  const p = a.pending;
  if (p === null) return;
  if (line.t !== p.t + STEP_MS) {
    // No candle at the next step: the order was rejected, nothing changed.
    a.pending = null;
    return;
  }
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / line.open;
    if (q > 0n) {
      balance -= p.amount;
      a.qty += q;
      a.highSinceEntry = a.closes[a.closes.length - 1];
    }
  } else {
    const gross = value(p.amount, line.open);
    balance += afterFee(gross);
    a.qty -= p.amount;
  }
  a.pending = null;
}

function decide(line, step) {
  let c;
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const openB = BigInt(open);
  const closeB = BigInt(close);
  const a = getAsset(asset);

  // 1. Settle the pending order (it fills at this candle's open).
  settle(a, { t, open: openB });

  // 2. Record the close and update the trend.
  a.latestClose = closeB;
  const logClose = Math.log(Number(closeB));
  a.closes.push(logClose);
  const kF = 2 / (FAST_SPAN + 1);
  const kS = 2 / (SLOW_SPAN + 1);
  a.emaFast = a.emaFast === null ? logClose : logClose * kF + a.emaFast * (1 - kF);
  a.emaSlow = a.emaSlow === null ? logClose : logClose * kS + a.emaSlow * (1 - kS);
  if (a.qty > 0n && logClose > a.highSinceEntry) a.highSinceEntry = logClose;

  const e = equity();
  if (e > peakEquity) peakEquity = e;
  const dd = 1 - Number(e) / Number(peakEquity); // equity drawdown vs peak

  const fastAboveSlow = a.emaFast > a.emaSlow;
  const retSlow = logReturn(a, SLOW_SPAN); // 24 h log return
  const retFast = logReturn(a, FAST_SPAN); // 6 h log return
  const er = effRatio(a, ER_WINDOW);
  const holding = a.qty > 0n || (a.pending !== null && a.pending.side === 'buy');

  // The harness's sell quantity for pct of total holdings at the latest
  // close, capped at the whole position (mirrors the replay exactly).
  const sellQtyFor = (pct) => {
    const want = (e * BigInt(pct)) / 100n;
    const q = (want * PBTC) / a.latestClose;
    return q >= a.qty ? a.qty : q;
  };
  const exitAll = (pct) => {
    a.pending = { side: 'sell', amount: sellQtyFor(pct), t };
    a.coolUntil = step + COOLDOWN;
    return `{"action":"sell","pct":${pct}}\n`;
  };

  // 3. Portfolio drawdown guard: deleverage everything, this asset included.
  if (dd >= DD_HARD && a.qty > 0n && a.pending === null) return exitAll(100);
  if (dd >= DD_SOFT && a.qty > 0n && a.pending === null) {
    const half = sellQtyFor(50);
    if (half > 0n) {
      a.pending = { side: 'sell', amount: half, t };
      a.coolUntil = step + COOLDOWN;
      return '{"action":"sell","pct":50}\n';
    }
  }

  // 4. Exit: only the wide trailing stop. No exit on a mere EMA cross —
  // in chop that whipsaws; the stop and the drawdown guard do the work.
  if (a.qty > 0n && a.pending === null && logClose < a.highSinceEntry - TRAIL_DROP) {
    return exitAll(100);
  }

  // 5. Entry: confirmed, efficient uptrend only, sized by strength.
  if (
    !holding &&
    a.pending === null &&
    a.closes.length >= WARMUP &&
    step >= a.coolUntil &&
    fastAboveSlow &&
    retSlow > ENTRY_RET &&
    retFast > 0 &&
    er >= ER_MIN
  ) {
    const wantPct = retSlow > STRONG_RET ? STRONG_PCT : BASE_PCT;
    const affordable = Number(((balance - waitingBuys()) * 100n) / e);
    const pct = Math.min(wantPct, affordable);
    if (pct >= 20) {
      const spend = (e * BigInt(pct)) / 100n;
      a.pending = { side: 'buy', amount: spend, t };
      return `{"action":"buy","pct":${pct}}\n`;
    }
  }
  return HOLD;
}

let lastT = -1;

for await (const line of stdinLines()) {
  // Steps advance when the candle close time changes (three lines per step,
  // one per asset, all sharing the step's close time).
  let step = stepNo;
  try {
    const t = JSON.parse(line).t;
    if (Number.isSafeInteger(t) && t !== lastT) {
      lastT = t;
      stepNo += 1;
      step = stepNo;
    }
  } catch {
    // Unparseable line: answered hold, step unchanged.
  }
  const out = decide(line, step);
  if (!process.stdout.write(out)) await new Promise((resolve) => process.stdout.once('drain', resolve));
}
