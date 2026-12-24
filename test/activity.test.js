'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ActivityTracker, decide, scheduleBlocks, GPU_SAMPLES_NEEDED } = require('../src/main/activity');

const T0 = 1_000_000_000;
const min = 60000;

test('input pauses at once and mining resumes after the idle wait', () => {
  const t = new ActivityTracker({ resumeAfterMinutes: 1 });
  let r = t.update(T0, { idleSeconds: 0 });
  assert.equal(r.present, true);
  assert.equal(r.reasonKey, 'input');
  r = t.update(T0 + 30000, { idleSeconds: 30 });
  assert.equal(r.present, true);
  assert.equal(Math.round(r.resumeInMs / 1000), 30);
  assert.equal(t.update(T0 + min + 1, { idleSeconds: 60 }).present, false);
});

test('a PC that has been idle since before JAM started counts as away', () => {
  const t = new ActivityTracker({ resumeAfterMinutes: 1 });
  assert.equal(t.update(T0, { idleSeconds: 3600 }).present, false);
});

test('open windows produce no signal, so nothing pauses', () => {
  const t = new ActivityTracker({ resumeAfterMinutes: 1 });
  for (let i = 0; i < 50; i++) assert.equal(t.update(T0 + i * 2000, { idleSeconds: 600 + i * 2, otherGpu: 4, controller: false }).present, false);
});

test('controller use counts as activity', () => {
  const t = new ActivityTracker({ resumeAfterMinutes: 1 });
  t.update(T0, { idleSeconds: 900 });
  const r = t.update(T0 + 1000, { idleSeconds: 901, controller: true });
  assert.equal(r.present, true);
  assert.equal(r.reasonKey, 'controller');
});

test('GPU use above the threshold pauses only when sustained', () => {
  const t = new ActivityTracker({ resumeAfterMinutes: 1, gpuThreshold: 25 });
  let r;
  for (let i = 0; i < GPU_SAMPLES_NEEDED - 1; i++) r = t.update(T0 + i * 2000, { idleSeconds: 900, otherGpu: 60 });
  assert.equal(r.present, false, 'a short spike is ignored');
  r = t.update(T0 + 6000, { idleSeconds: 900, otherGpu: 60 });
  assert.equal(r.present, true);
  assert.equal(r.reasonKey, 'gpu');
  t.update(T0 + 8000, { idleSeconds: 900, otherGpu: 25 }); // exactly at the threshold does not count
  assert.equal(t.update(T0 + 8000 + min, { idleSeconds: 900, otherGpu: 3 }).present, false);
});

test('the GPU check can be turned off and the threshold changed', () => {
  const off = new ActivityTracker({ pauseOnGpuUse: false });
  for (let i = 0; i < 5; i++) assert.equal(off.update(T0 + i, { idleSeconds: 900, otherGpu: 99 }).present, false);
  const high = new ActivityTracker({ gpuThreshold: 80 });
  for (let i = 0; i < 5; i++) assert.equal(high.update(T0 + i, { idleSeconds: 900, otherGpu: 60 }).present, false);
});

test('decide: what the miner should do', () => {
  const base = { started: true, mode: 'auto', pauseWhenActive: true, present: false, scheduleBlocked: false };
  assert.deepEqual(decide({ ...base, started: false }), { run: false, state: 'stopped' });
  assert.equal(decide(base).state, 'mining');
  assert.equal(decide({ ...base, present: true }).state, 'paused-activity');
  assert.equal(decide({ ...base, present: true, mode: 'force' }).run, true);
  assert.equal(decide({ ...base, present: true, pauseWhenActive: false }).run, true);
  assert.equal(decide({ ...base, mode: 'paused' }).state, 'paused-manual');
  assert.equal(decide({ ...base, scheduleBlocked: true, mode: 'force' }).state, 'paused-schedule');
});

test('schedule windows, including ones that pass midnight', () => {
  const at = (h, m = 0) => new Date(2026, 0, 5, h, m);
  const day = { enabled: true, startMin: 9 * 60, endMin: 17 * 60 };
  assert.equal(scheduleBlocks(day, at(8, 59)), false);
  assert.equal(scheduleBlocks(day, at(9)), true);
  assert.equal(scheduleBlocks(day, at(17)), false);
  const night = { enabled: true, startMin: 22 * 60, endMin: 7 * 60 };
  assert.equal(scheduleBlocks(night, at(23)), true);
  assert.equal(scheduleBlocks(night, at(3)), true);
  assert.equal(scheduleBlocks(night, at(12)), false);
  assert.equal(scheduleBlocks({ ...night, enabled: false }, at(23)), false);
});

test('a background program using the GPU in brief bursts does not keep an idle PC paused', () => {
  // Reproduces the silent-stall: a program (e.g. an antivirus sweep) uses the GPU for
  // ~6 s each minute. Mining must resume between bursts, not stay paused forever.
  const { GPU_GRACE_MS } = require('../src/main/activity');
  const t = new ActivityTracker({ resumeAfterMinutes: 1, gpuThreshold: 25 });
  let now = T0;
  let everMinedAfterFirstBurst = false;
  for (let cycle = 0; cycle < 5; cycle++) {
    // 6 s of GPU use (person long gone, so idle keeps climbing).
    for (let i = 0; i < 3; i++) { now += 2000; t.update(now, { idleSeconds: 3600, otherGpu: 70 }); }
    // The rest of the minute idle. Well after the grace, mining is allowed again.
    now += GPU_GRACE_MS + 2000;
    if (!t.update(now, { idleSeconds: 3600, otherGpu: 2 }).present) everMinedAfterFirstBurst = true;
    now += 40000;
    t.update(now, { idleSeconds: 3600, otherGpu: 2 });
  }
  assert.equal(everMinedAfterFirstBurst, true);
});

test('GPU competition holds the pause only while it lasts, plus a short grace', () => {
  const { GPU_GRACE_MS } = require('../src/main/activity');
  const t = new ActivityTracker({ resumeAfterMinutes: 10, gpuThreshold: 25 });
  for (let i = 0; i < 3; i++) t.update(T0 + i * 2000, { idleSeconds: 3600, otherGpu: 80 });
  assert.equal(t.update(T0 + 4000, { idleSeconds: 3600, otherGpu: 80 }).present, true);
  // Within the grace after it stops: still paused.
  assert.equal(t.update(T0 + 4000 + GPU_GRACE_MS - 1000, { idleSeconds: 3600, otherGpu: 1 }).present, true);
  // Past the grace: mining, even though the long input wait hasn't elapsed (person is away).
  assert.equal(t.update(T0 + 4000 + GPU_GRACE_MS + 1000, { idleSeconds: 3600, otherGpu: 1 }).present, false);
});

test('a person at the desk still holds the pause for the full resume wait', () => {
  // The GPU change must not shorten the wait after real mouse/keyboard use.
  const t = new ActivityTracker({ resumeAfterMinutes: 2 });
  t.update(T0, { idleSeconds: 0 });
  assert.equal(t.update(T0 + 90000, { idleSeconds: 90 }).present, true);
  assert.equal(t.update(T0 + 2 * min + 1, { idleSeconds: 121 }).present, false);
});
