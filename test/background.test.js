'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { canEnterBackground, MultiPress } = require('../src/main/background');

test('background mode needs all three start-up options on', () => {
  assert.equal(canEnterBackground({ startWithWindows: true, startMinimized: true, autoStartMining: true }), true);
  assert.equal(canEnterBackground({ startWithWindows: true, startMinimized: true, autoStartMining: false }), false);
  assert.equal(canEnterBackground({ startWithWindows: false, startMinimized: true, autoStartMining: true }), false);
  assert.equal(canEnterBackground({}), false);
  assert.equal(canEnterBackground(null), false);
});

test('three presses within the window fire; slow presses do not', () => {
  const p = new MultiPress(3, 2000);
  assert.equal(p.press(1000), false);
  assert.equal(p.press(1500), false);
  assert.equal(p.press(2000), true, 'third quick press fires');
  // Counter resets after firing.
  assert.equal(p.press(2200), false);
  assert.equal(p.press(2300), false);
  assert.equal(p.press(2400), true);
});

test('a press that falls outside the window drops the oldest', () => {
  const p = new MultiPress(3, 2000);
  assert.equal(p.press(0), false);
  assert.equal(p.press(2500), false); // first has aged out, this is the new first
  assert.equal(p.press(3000), false); // only two within window
  assert.equal(p.press(3500), true); // three within 2 s
});
