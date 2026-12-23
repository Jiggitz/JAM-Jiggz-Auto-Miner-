'use strict';
// Decides whether someone is using the PC. Pure logic: feed it signals, read the answer.
//
// Rob's rule: look at what the person is *doing*, never at what is merely open.
// An Explorer window, a browser tab or an idle program produces none of these:
//   - mouse / keyboard input (Windows' own last-input clock)
//   - controller buttons or sticks (from the renderer's Gamepad API)
//   - another program using the GPU past a threshold (WildRig's own use excluded
//     upstream). This is also how video, games and full-screen apps are caught,
//     rather than detecting those directly.

const GPU_SAMPLES_NEEDED = 3; // sustained use, so one brief spike doesn't pause mining

const REASONS = {
  input: 'Mouse or keyboard in use',
  controller: 'Controller in use',
  gpu: 'Another program is using the graphics card',
};

class ActivityTracker {
  constructor(config = {}) {
    this.configure(config);
    this.lastActiveAt = null;
    this.lastReason = null;
    this.gpuStreak = 0;
  }

  configure(config) {
    this.resumeAfterMs = Math.max(1000, (config.resumeAfterMinutes ?? 1) * 60000);
    this.gpuThreshold = config.gpuThreshold ?? 25;
    this.useGpu = config.pauseOnGpuUse ?? true;
  }

  /**
   * @param {number} now  ms timestamp
   * @param {object} s    { idleSeconds, controller, otherGpu }
   * @returns {{present, reason, reasonKey, resumeInMs}}
   */
  update(now, s = {}) {
    const mark = (at, reason) => {
      if (this.lastActiveAt === null || at >= this.lastActiveAt) {
        this.lastActiveAt = at;
        this.lastReason = reason;
      }
    };

    if (Number.isFinite(s.idleSeconds)) {
      const at = now - Math.max(0, s.idleSeconds) * 1000;
      if (this.lastActiveAt === null || at > this.lastActiveAt) mark(at, 'input');
    }
    if (s.controller) mark(now, 'controller');

    if (this.useGpu && Number.isFinite(s.otherGpu) && s.otherGpu > this.gpuThreshold) {
      this.gpuStreak += 1;
      if (this.gpuStreak >= GPU_SAMPLES_NEEDED) mark(now, 'gpu');
    } else if (Number.isFinite(s.otherGpu)) {
      this.gpuStreak = 0;
    }

    if (this.lastActiveAt === null) return { present: false, reason: null, reasonKey: null, resumeInMs: 0 };
    const since = now - this.lastActiveAt;
    const present = since < this.resumeAfterMs;
    return {
      present,
      reason: present ? REASONS[this.lastReason] : null,
      reasonKey: present ? this.lastReason : null,
      resumeInMs: present ? this.resumeAfterMs - since : 0,
    };
  }
}

/**
 * What the miner should be doing.
 * mode: 'auto' (pause while the PC is in use), 'force' (mine now, ignore activity),
 *       'paused' (user pressed Pause).
 */
function decide({ started, mode, pauseWhenActive, present, scheduleBlocked }) {
  if (!started) return { run: false, state: 'stopped' };
  if (mode === 'paused') return { run: false, state: 'paused-manual' };
  if (scheduleBlocked) return { run: false, state: 'paused-schedule' };
  if (mode === 'force' || !pauseWhenActive) return { run: true, state: 'mining' };
  if (present) return { run: false, state: 'paused-activity' };
  return { run: true, state: 'mining' };
}

/**
 * Is the current time inside a "never mine" window?
 * @param {object} sched { enabled, startMin, endMin }  minutes from midnight, local
 * @param {Date} date
 */
function scheduleBlocks(sched, date = new Date()) {
  if (!sched || !sched.enabled) return false;
  const start = Number(sched.startMin);
  const end = Number(sched.endMin);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) return false;
  const m = date.getHours() * 60 + date.getMinutes();
  // A window that wraps past midnight (e.g. 22:00–07:00).
  return start < end ? (m >= start && m < end) : (m >= start || m < end);
}

module.exports = { ActivityTracker, decide, scheduleBlocks, REASONS, GPU_SAMPLES_NEEDED };
