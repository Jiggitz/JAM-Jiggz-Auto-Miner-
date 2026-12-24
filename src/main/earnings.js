'use strict';
// Estimates what this PC has earned since JAM was opened.
//
// The pool pays the wallet as a whole, one reward per hour ("epoch"), and does not
// say which worker earned what. So JAM watches this PC's hashrate next to the
// hashrate of every worker on the wallet, and gives this PC that share of each
// hour's reward. Hours the pool hasn't priced yet use the latest known rate.
// Nothing is saved: the count starts from zero every time JAM opens.

const HOUR = 3600000;
const MAX_GAP_MS = 5 * 60000; // a longer gap between readings is not counted

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const isPearl = (t) => (t.coin_type || 'pearl') === 'pearl';

/** "2026-12-23 22:00:00 UTC .. 2026-12-23 23:00:00 UTC" -> start of that hour in ms, or null. */
function epochStart(text) {
  const m = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) UTC\s*\.\./.exec(String(text || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

/** Wallet-wide reward per hour, from pending epochs and already credited ones. */
function epochAmounts(account) {
  const out = new Map();
  const a = account && typeof account === 'object' ? account : {};
  const add = (label, amount) => {
    const start = epochStart(label);
    if (start != null && num(amount) > 0) out.set(start, (out.get(start) || 0) + num(amount));
  };
  const credited = new Set();
  for (const t of Array.isArray(a.balance_transactions) ? a.balance_transactions.slice(-200) : []) {
    if (t && isPearl(t) && /credit/i.test(String(t.reason || ''))) { add(t.reason, t.amount); credited.add(epochStart(t.reason)); }
  }
  const epochs = a.pending_rewards && Array.isArray(a.pending_rewards.epochs) ? a.pending_rewards.epochs : [];
  for (const e of epochs) if (e && isPearl(e) && !credited.has(epochStart(e.epoch_label))) add(e.epoch_label, e.amount);
  return out;
}

/** Hashrate per worker name. A worker listed with no figure yet keeps its last known one. */
function workerRates(account, lastKnown) {
  const rates = new Map();
  const workers = account && Array.isArray(account.connected_workers) ? account.connected_workers : [];
  for (const w of workers) {
    const name = String(w.worker_name || '');
    const rate = (Array.isArray(w.gpu_info) ? w.gpu_info : []).reduce((s, g) => s + num(g.hashrate), 0);
    rates.set(name, (rates.get(name) || 0) + (rate > 0 ? rate : lastKnown.get(name) || 0));
  }
  for (const [name, rate] of rates) if (rate > 0) lastKnown.set(name, rate);
  return rates;
}

class EarningsTracker {
  constructor(now = Date.now()) {
    this.since = now;
    this.buckets = new Map(); // hour start -> { me, all, ms }
    this.amounts = new Map();
    this.lastKnown = new Map();
    this.prev = null; // { at, me, all }
    this.rateNow = 0;
  }

  /**
   * Feed one pool reading.
   * worker: this PC's worker name ('' when none is set). mining: JAM is mining right now.
   */
  sample(account, { worker = '', mining = false, now = Date.now() } = {}) {
    const rates = workerRates(account, this.lastKnown);
    let all = 0;
    for (const r of rates.values()) all += r;
    let me = 0;
    if (mining) {
      if (worker) me = rates.get(worker) || 0;
      else if (rates.size === 1) me = all; // no name set and only one PC on the wallet: it is this one
    }
    for (const [start, amount] of epochAmounts(account)) this.amounts.set(start, amount);
    this.rateNow = all;

    // The time since the last reading is credited at that reading's figures.
    if (this.prev && now > this.prev.at && now - this.prev.at <= MAX_GAP_MS) {
      let from = this.prev.at;
      while (from < now) {
        const start = Math.floor(from / HOUR) * HOUR;
        const to = Math.min(now, start + HOUR);
        const b = this.buckets.get(start) || { me: 0, all: 0, ms: 0 };
        b.me += this.prev.me * (to - from); b.all += this.prev.all * (to - from); b.ms += to - from;
        this.buckets.set(start, b);
        from = to;
      }
    }
    this.prev = { at: now, me, all };
  }

  /** PRL per (H/s x ms) across the wallet, from the latest hour the pool has priced. */
  fallbackRate() {
    const known = [...this.amounts.keys()].sort((a, b) => b - a);
    for (const start of known) {
      const b = this.buckets.get(start);
      // An hour JAM watched most of gives a true rate for this wallet.
      if (b && b.all > 0 && b.ms >= HOUR * 0.5) return this.amounts.get(start) / (b.all * (HOUR / b.ms));
    }
    // Otherwise assume the wallet's hashrate in that hour was what it is now.
    if (known.length && this.rateNow > 0) return this.amounts.get(known[0]) / (this.rateNow * HOUR);
    return 0;
  }

  /** { since, prl, settledPrl, estimatedPrl, known } - known is false until there is anything to go on. */
  total() {
    const fallback = this.fallbackRate();
    let settled = 0;
    let estimated = 0;
    for (const [start, b] of this.buckets) {
      if (b.me <= 0 || b.all <= 0) continue;
      if (this.amounts.has(start)) settled += this.amounts.get(start) * (b.me / b.all) * Math.min(1, b.ms / HOUR);
      else estimated += b.me * fallback;
    }
    return { since: this.since, prl: settled + estimated, settledPrl: settled, estimatedPrl: estimated, known: fallback > 0 || settled > 0 };
  }
}

module.exports = { EarningsTracker, epochStart, epochAmounts, workerRates, HOUR };
