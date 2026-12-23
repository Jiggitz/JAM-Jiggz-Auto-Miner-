'use strict';
// Pulls numbers out of WildRig's console output for the live view and the
// Intensity Benchmark. WildRig's exact wording differs between versions and has
// not been checked against a real pearlhash run, so the patterns are loose and
// every field is optional.

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const UNIT = { 'h/s': 1, 'kh/s': 1e3, 'mh/s': 1e6, 'gh/s': 1e9, 'th/s': 1e12, 'ph/s': 1e15 };

const stripAnsi = (s) => String(s || '').replace(ANSI, '');

/**
 * Find a hashrate in a line. Handles "56.9 TH/s" and the three-window form
 * "speed 10s/60s/15m 56.9 57.1 n/a TH/s" (takes the first number of the run).
 */
function findHashrate(line) {
  const m = /((?:(?:\d+(?:\.\d+)?|n\/a)\s+){0,2}(?:\d+(?:\.\d+)?|n\/a))\s*([kMGTP]?H\/s)/i.exec(line);
  if (!m) return null;
  const first = m[1].split(/\s+/).find((t) => /^\d/.test(t));
  if (!first) return null;
  const mult = UNIT[m[2].toLowerCase()];
  return mult ? parseFloat(first) * mult : null;
}

/** Parse one line. Returns a patch of what it learned, or null. */
function parseLine(raw) {
  const line = stripAnsi(raw).trim();
  if (!line) return null;
  const patch = {};

  const rate = findHashrate(line);
  if (rate !== null) {
    const gpu = /GPU\s*#?\s*(\d+)/i.exec(line);
    if (gpu) patch.gpuHashrate = { index: Number(gpu[1]), hashrate: rate };
    else patch.hashrate = rate;
  }

  const shares = /accepted\s*[:(]?\s*(\d+)\s*\/\s*(\d+)/i.exec(line);
  if (shares) { patch.accepted = Number(shares[1]); patch.rejected = Number(shares[2]); }
  else if (/\baccepted\b/i.test(line)) patch.acceptedOne = true;
  else if (/\brejected\b/i.test(line)) patch.rejectedOne = true;

  if (/\b(error|failed|cannot|can't|disconnect\w*|no devices|not found|unknown algo\w*|unsupported|invalid)\b/i.test(line)) patch.errorLine = line;
  if (patch.acceptedOne || shares || /\b(new job|use pool|connected)\b/i.test(line)) patch.healthyLine = line;

  return Object.keys(patch).length ? patch : null;
}

/** Running totals built from parsed lines. */
class OutputStats {
  constructor() { this.reset(); }
  reset() {
    this.hashrate = null; this.gpuHashrates = {}; this.accepted = 0; this.rejected = 0;
    this.lastError = null; this.connected = false; this.lastLineAt = null;
  }
  feed(line, now = Date.now()) {
    const p = parseLine(line);
    this.lastLineAt = now;
    if (!p) return null;
    if (p.hashrate != null) this.hashrate = p.hashrate;
    if (p.gpuHashrate) this.gpuHashrates[p.gpuHashrate.index] = p.gpuHashrate.hashrate;
    if (p.accepted != null) { this.accepted = p.accepted; this.rejected = p.rejected; }
    if (p.acceptedOne) this.accepted += 1;
    if (p.rejectedOne) this.rejected += 1;
    if (p.errorLine) this.lastError = p.errorLine;
    if (p.healthyLine) this.connected = true;
    return p;
  }
  /** Total hashrate: the totals line when seen, else the per-GPU lines added up. */
  total() {
    if (this.hashrate != null) return this.hashrate;
    const v = Object.values(this.gpuHashrates);
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  }
  snapshot() {
    return { hashrate: this.total(), accepted: this.accepted, rejected: this.rejected, lastError: this.lastError, connected: this.connected };
  }
}

module.exports = { parseLine, findHashrate, stripAnsi, OutputStats };
