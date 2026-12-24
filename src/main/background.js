'use strict';
// "Silent background" mode. When JAM is set to start with Windows, start minimised
// and start mining automatically, Rob wants a way to make it vanish completely:
// no window, no taskbar button, no tray icon. It keeps mining in the background.
// Pressing the hotkey three times hides it; three times again brings it back.
// The hidden/shown state is saved, so a PC restart keeps whichever was last chosen.

// Background mode is only offered when all three start-up options are on, so that
// there is always a predictable way back: launch JAM again (it restores the window),
// or press the hotkey three times.
function canEnterBackground(settings) {
  return Boolean(settings && settings.startWithWindows && settings.startMinimized && settings.autoStartMining);
}

// Counts presses of a key within a window, firing when the count is reached.
class MultiPress {
  constructor(count = 3, windowMs = 2000) {
    this.count = count;
    this.windowMs = windowMs;
    this.times = [];
  }

  /** Record a press. Returns true when `count` presses have landed within `windowMs`. */
  press(now = Date.now()) {
    this.times = this.times.filter((t) => now - t < this.windowMs);
    this.times.push(now);
    if (this.times.length >= this.count) { this.times = []; return true; }
    return false;
  }
}

module.exports = { canEnterBackground, MultiPress };
