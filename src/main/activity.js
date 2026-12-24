'use strict';
// Decides whether someone is using the PC. Pure logic: feed it signals, read the answer.
//
// Rob's rule: look at what the person is *doing*, never at what is merely open.
// An Explorer window, a browser tab or an idle program produces none of these:
//   - mouse / keyboard input (Windows' own last-input clock)
//   - controller buttons or sticks (XInput, from the sensor probe)
//   - another program using the GPU past a threshold (WildRig's own use excluded
//     upstream). This is also how video, games and full-screen apps are caught,
//     rather than detecting those directly.
//
// Two kinds of "in use" are kept apart on purpose:
//   - A *person* at the desk (input or controller) holds the pause for the full
//     resume delay after their last action, so a glance away doesn't restart mining.
//   - *Another program competing for the GPU* holds the pause only while it is
//     actually running, plus a short grace. This matters: a background program
//     (an antivirus sweep, a browser) that uses the card for a few seconds now
//     and then must NOT keep an idle PC paused for a full minute each time, or
//     mining never resumes. This was the cause of JAM silently sitting paused.

const GPU_SAMPLES_NEEDED = 3; // sustained use, so one brief spike doesn't pause mining
const GPU_GRACE_MS = 12000; // how long after another program frees the GPU before mining resumes

const REASONS = {
  input: 'Mouse or keyboard in use',
  controller: 'Controller in use',
  gpu: 'Another program is using the graphics card',
};

class ActivityTracker {
  constructor(config = {}) {
    this.configure(config);
    this.inputActiveAt = null; // ms of the last mouse/keyboard/controller action
    this.inputReason = null;
    this.gpuStreak = 0;
    this.gpuBusyUntil = 0; // ms until which another program's GPU use holds the pause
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
    // A person at the keyboard/mouse: Windows reports seconds since the last input.
    if (Number.isFinite(s.idleSeconds)) {
      const at = now - Math.max(0, s.idleSeconds) * 1000;
      if (this.inputActiveAt === null || at > this.inputActiveAt) { this.inputActiveAt = at; this.inputReason = 'input'; }
    }
    // A controller button/stick since the last reading.
    if (s.controller) { this.inputActiveAt = now; this.inputReason = 'controller'; }

    // Another program competing for the GPU, held only while it is actually busy.
    if (this.useGpu && Number.isFinite(s.otherGpu) && s.otherGpu > this.gpuThreshold) {
      this.gpuStreak += 1;
      if (this.gpuStreak >= GPU_SAMPLES_NEEDED) this.gpuBusyUntil = now + GPU_GRACE_MS;
    } else if (Number.isFinite(s.otherGpu)) {
      this.gpuStreak = 0;
    }

    const inputFor = this.inputActiveAt === null ? Infinity : now - this.inputActiveAt;
    const inputResumeInMs = inputFor < this.resumeAfterMs ? this.resumeAfterMs - inputFor : 0;
    const gpuResumeInMs = now < this.gpuBusyUntil ? this.gpuBusyUntil - now : 0;

    // Whichever reason has longer left to wait decides the countdown shown.
    let reasonKey = null;
    let resumeInMs = 0;
    if (inputResumeInMs > 0) { reasonKey = this.inputReason; resumeInMs = inputResumeInMs; }
    if (gpuResumeInMs > resumeInMs) { reasonKey = 'gpu'; resumeInMs = gpuResumeInMs; }

    const present = resumeInMs > 0;
    return {
      present,
      reason: present ? REASONS[reasonKey] : null,
      reasonKey: present ? reasonKey : null,
      resumeInMs,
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

module.exports = { ActivityTracker, decide, scheduleBlocks, REASONS, GPU_SAMPLES_NEEDED, GPU_GRACE_MS };
