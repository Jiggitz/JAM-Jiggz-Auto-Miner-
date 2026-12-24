'use strict';
// Reads the same public data the pearlhash.xyz account page shows, and boils it
// down to what the Live view needs.
//   https://pearlhash.xyz/api/account/<wallet>   (the site refreshes it every 10 s)
//   https://pearlhash.xyz/api/pearl-price

const POOL_HOST = 'pearlhash.xyz';
const HOUR = 3600000;

const RANGES = [
  { key: '1h', label: '1H', windowMs: HOUR, buckets: 12 },
  { key: '4h', label: '4H', windowMs: 4 * HOUR, buckets: 12 },
  { key: '12h', label: '12H', windowMs: 12 * HOUR, buckets: 12 },
  { key: '24h', label: '24H', windowMs: 24 * HOUR, buckets: 12 },
  { key: '1w', label: '1W', windowMs: 168 * HOUR, buckets: 7 },
];

/** True when the pool in the form is one whose account page JAM knows how to read. */
function isSupportedPool(url) {
  const m = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/)?([^\s:/]+)/.exec(String(url || '').trim());
  if (!m) return false;
  const host = m[1].toLowerCase();
  return host === POOL_HOST || host.endsWith('.' + POOL_HOST);
}

function accountPageUrl(wallet) {
  return `https://${POOL_HOST}/account/${encodeURIComponent(wallet)}`;
}

function formatHashrate(h) {
  if (!h || h <= 0) return '0 H/s';
  const units = ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s'];
  let i = 0;
  while (h >= 1000 && i < units.length - 1) { h /= 1000; i++; }
  return `${h.toFixed(2)} ${units[i]}`;
}

const isPearl = (t) => (t.coin_type || 'pearl') === 'pearl';
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function bucketize(credits, start, end, count) {
  const width = (end - start) / count;
  const out = Array.from({ length: count }, (_, i) => ({ start: start + i * width, end: start + (i + 1) * width, total: 0 }));
  for (const c of credits) {
    if (c.timestamp >= start && c.timestamp < end) {
      const i = Math.min(count - 1, Math.floor((c.timestamp - start) / width));
      out[i].total += c.amount;
    }
  }
  return out;
}

/** Turn the raw account JSON into the numbers shown on the account page. */
function summarize(account, price, now = Date.now()) {
  const a = account && typeof account === 'object' ? account : {};
  const tx = Array.isArray(a.balance_transactions) ? a.balance_transactions.filter((t) => t && isPearl(t)) : [];
  const workersRaw = Array.isArray(a.connected_workers) ? a.connected_workers : [];
  const credits = tx.filter((t) => num(t.amount) > 0).map((t) => ({ timestamp: num(t.timestamp), amount: num(t.amount) }));

  const workers = workersRaw.map((w, i) => {
    const gpus = (Array.isArray(w.gpu_info) ? w.gpu_info : []).map((g) => ({ name: String(g.name || 'Unknown GPU'), hashrate: num(g.hashrate) }));
    return {
      name: String(w.worker_name || `Worker ${i + 1}`),
      version: String(w.version || ''),
      hashrate: gpus.reduce((s, g) => s + g.hashrate, 0),
      gpus,
    };
  });

  const epochs = a.pending_rewards && Array.isArray(a.pending_rewards.epochs) ? a.pending_rewards.epochs.filter(isPearl) : [];
  const creditedSince = (ms) => credits.filter((c) => c.timestamp >= now - ms).reduce((s, c) => s + c.amount, 0);
  const paid = tx.filter((t) => num(t.amount) < 0);

  const charts = {};
  for (const r of RANGES) charts[r.key] = bucketize(credits, now - r.windowMs, now, r.buckets);

  const usd = price && Number.isFinite(Number(price.usd)) ? Number(price.usd) : null;
  return {
    fetchedAt: now,
    balance: tx.reduce((s, t) => s + num(t.amount), 0),
    pending: epochs.reduce((s, e) => s + num(e.amount), 0),
    workersOnline: workers.length,
    totalGpus: workers.reduce((s, w) => s + w.gpus.length, 0),
    hashrate: workers.reduce((s, w) => s + w.hashrate, 0),
    credited: { h4: creditedSince(4 * HOUR), h12: creditedSince(12 * HOUR), h24: creditedSince(24 * HOUR) },
    totalCredited: credits.reduce((s, c) => s + c.amount, 0),
    totalPaid: -paid.reduce((s, t) => s + num(t.amount), 0),
    lastPayment: paid.length ? { amount: -num(paid[paid.length - 1].amount), timestamp: num(paid[paid.length - 1].timestamp) } : null,
    charts,
    workers,
    recent: tx.slice(-40).reverse().map((t) => ({ amount: num(t.amount), reason: String(t.reason || ''), timestamp: num(t.timestamp) })),
    priceUsd: usd,
    priceChange24h: price && Number.isFinite(Number(price.usd_24h_change)) ? Number(price.usd_24h_change) : null,
  };
}

/**
 * One worker's hashrate from raw account data, in H/s.
 * null means "no reading yet": the worker isn't listed, or is listed with no GPU figures.
 */
function workerHashrate(account, name) {
  const workers = account && Array.isArray(account.connected_workers) ? account.connected_workers : [];
  const mine = workers.filter((w) => String(w.worker_name || '') === name);
  if (!mine.length) return null;
  const total = mine.reduce((s, w) => s + (Array.isArray(w.gpu_info) ? w.gpu_info : []).reduce((a, g) => a + num(g.hashrate), 0), 0);
  return total > 0 ? total : null;
}

/** Names of the workers the pool lists right now. */
function workerNames(account) {
  const workers = account && Array.isArray(account.connected_workers) ? account.connected_workers : [];
  return workers.map((w) => String(w.worker_name || ''));
}

function fetchAccount(fetchFn, wallet) {
  return getJson(fetchFn, `https://${POOL_HOST}/api/account/${encodeURIComponent(String(wallet || '').trim())}`);
}

async function getJson(fetchFn, url) {
  const res = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
  return res.json();
}

/** Fetch and summarise. Price is optional: its failure doesn't fail the whole read. */
async function fetchSummary(fetchFn, wallet) {
  const w = String(wallet || '').trim();
  if (!w) throw new Error('No wallet entered.');
  const { account, price } = await fetchRaw(fetchFn, w);
  return summarize(account, price);
}

/** The account data and the price as the pool sends them. */
async function fetchRaw(fetchFn, wallet) {
  const w = String(wallet || '').trim();
  if (!w) throw new Error('No wallet entered.');
  const [account, price] = await Promise.all([
    getJson(fetchFn, `https://${POOL_HOST}/api/account/${encodeURIComponent(w)}`),
    getJson(fetchFn, `https://${POOL_HOST}/api/pearl-price`).catch(() => null),
  ]);
  return { account, price };
}

module.exports = { fetchRaw, workerHashrate, workerNames, fetchAccount, POOL_HOST, RANGES, isSupportedPool, accountPageUrl, formatHashrate, summarize, fetchSummary, bucketize };
