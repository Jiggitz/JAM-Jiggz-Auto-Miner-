'use strict';
// Intensity Benchmark: runs WildRig briefly at each intensity, from low to high,
// and looks for the highest hashrate with the steadiest GPU usage.
//
// "Drop-off" (Rob's term): at higher intensities the miner's GPU usage dips, by
// anything from 20% to all the way to 0%, as if the miner restarts. Each step
// therefore samples WildRig's own GPU usage the whole time and measures how
// often and how deep it dips below its usual level, alongside the hashrate.
const { OutputStats } = require('./output');

const STEADY_MAX_DIP = 15;   // % below usual. A step whose deepest dip stays under this is "steady".
const DIP_EVENT = 10;        // a sample this far below usual counts as a dip

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/**
 * Describe one step from its samples (taken after the warm-up).
 * @param {number[]} gpuSamples   WildRig's GPU usage readings, 0-100
 * @param {number[]} hashSamples  hashrate readings in H/s
 */
function summarizeStep(gpuSamples, hashSamples, extra = {}) {
  const usual = median(gpuSamples);
  let deepestDip = null;
  let averageDip = null;
  let dips = 0;
  if (usual && usual > 0) {
    const short = gpuSamples.map((g) => Math.max(0, ((usual - g) / usual) * 100));
    deepestDip = Math.max(...short);
    averageDip = mean(short);
    let inDip = false;
    for (const s of short) {
      if (s >= DIP_EVENT && !inDip) dips += 1;
      inDip = s >= DIP_EVENT;
    }
  }
  return {
    hashrate: mean(hashSamples),
    usualGpu: usual,
    deepestDip,          // % below the usual usage at the worst moment
    averageDip,          // average % below usual across the step
    dips,                // how many separate dips
    samples: gpuSamples.length,
    steady: deepestDip !== null && deepestDip <= STEADY_MAX_DIP,
    ...extra,
  };
}

/**
 * Choose the intensity to recommend.
 * 1. Ignore steps where WildRig exited or produced nothing to measure.
 * 2. Among steady steps, take the highest hashrate.
 * 3. If none is steady, take the best hashrate after discounting for time spent dipped.
 * Without hashrate readings, GPU usage stands in for it.
 * Returns the index into `steps`, or -1.
 */
function pickBest(steps) {
  const usable = steps.map((s, i) => ({ s, i })).filter(({ s }) => !s.exited && !s.failed && s.usualGpu);
  if (!usable.length) return -1;
  const speed = (s) => (s.hashrate != null ? s.hashrate : s.usualGpu);
  const comparable = usable.every(({ s }) => s.hashrate != null) || usable.every(({ s }) => s.hashrate == null)
    ? usable : usable.filter(({ s }) => s.hashrate != null);
  const steady = comparable.filter(({ s }) => s.steady);
  const pool = steady.length ? steady : comparable;
  const score = (s) => (steady.length ? speed(s) : speed(s) * (1 - (s.averageDip || 0) / 100));
  let best = pool[0];
  for (const c of pool) {
    const d = score(c.s) - score(best.s);
    // Within 1%: prefer the steadier one, then the lower intensity.
    if (d > score(best.s) * 0.01 || (Math.abs(d) <= score(best.s) * 0.01 && (c.s.averageDip || 0) < (best.s.averageDip || 0) - 0.5)) best = c;
  }
  return best.i;
}

/** Intensities to try, low to high. */
function intensityList(from, to, step) {
  const a = Number(from); const b = Number(to); const st = Math.max(0.1, Number(step) || 1);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return [];
  const out = [];
  for (let v = a; v <= b + 1e-9 && out.length < 40; v += st) out.push(Math.round(v * 100) / 100);
  return out;
}

/**
 * Run the benchmark.
 * @param {object} o
 *   intensities  number[]
 *   warmupMs, measureMs
 *   runStep(intensity, onLine) -> { done: Promise<{code,timedOut,failed}>, stop() }  starts WildRig
 *   onReading(cb) -> unsubscribe   subscribes to sensor readings ({minerGpu, minerRunning})
 *   onProgress(info)
 *   wait(ms) (optional, for tests)
 * @returns {Promise<{steps, bestIndex, cancelled}>}
 */
function runBenchmark(o) {
  let cancelled = false;
  let current = null;
  const wait = o.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const steps = [];

  const promise = (async () => {
    for (let n = 0; n < o.intensities.length && !cancelled; n++) {
      const intensity = o.intensities[n];
      const stats = new OutputStats();
      const gpu = [];
      const card = []; // whole-card load, used if Windows reports nothing for WildRig itself
      const hash = [];
      let measuring = false;
      let exited = null;
      let lastError = null;

      o.onProgress({ phase: 'warmup', index: n, total: o.intensities.length, intensity, steps: [...steps] });
      current = o.runStep(intensity, (line) => {
        const p = stats.feed(line);
        if (p && p.errorLine) lastError = p.errorLine;
        if (measuring && p && (p.hashrate != null || p.gpuHashrate)) { const t = stats.total(); if (t != null) hash.push(t); }
        if (o.onLine) o.onLine(line);
      });
      current.done.then((r) => { exited = r; });
      const unsubscribe = o.onReading((r) => {
        if (!measuring || !r.minerRunning) return;
        if (r.minerGpu != null) gpu.push(r.minerGpu);
        const loads = (r.gpus || []).map((g) => g.util).filter((u) => u != null);
        if (loads.length) card.push(mean(loads));
      });

      // Warm-up, then measure, checking for an early exit as we go.
      const sliced = async (total) => {
        for (let t = 0; t < total && !cancelled && !exited; t += 500) await wait(Math.min(500, total - t));
      };
      await sliced(o.warmupMs);
      measuring = true;
      if (!cancelled && !exited) o.onProgress({ phase: 'measuring', index: n, total: o.intensities.length, intensity, steps: [...steps] });
      await sliced(o.measureMs);
      measuring = false;
      unsubscribe();

      const stoppedEarly = Boolean(exited) && !exited.timedOut;
      await current.stop();
      await current.done;
      current = null;
      if (cancelled) break;

      const step = summarizeStep(median(gpu) ? gpu : card, hash, {
        intensity,
        exited: stoppedEarly,                       // WildRig itself quit during the step
        failed: Boolean(exited && exited.failed),
        exitCode: stoppedEarly ? exited.code : null,
        error: stoppedEarly ? lastError : null,
      });
      steps.push(step);
      o.onProgress({ phase: 'step-done', index: n, total: o.intensities.length, intensity, steps: [...steps] });

      // Stop climbing once WildRig refuses an intensity (after at least one good step).
      if (stoppedEarly && steps.some((s) => !s.exited)) break;
      if (step.failed) break;
      await wait(o.cooldownMs ?? 3000);
    }
    return { steps, bestIndex: cancelled ? -1 : pickBest(steps), cancelled };
  })();

  return { promise, cancel: () => { cancelled = true; return current ? current.stop() : Promise.resolve(); } };
}

module.exports = { summarizeStep, pickBest, intensityList, runBenchmark, median, STEADY_MAX_DIP, DIP_EVENT };
