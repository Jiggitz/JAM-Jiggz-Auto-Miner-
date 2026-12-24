'use strict';
// Saved settings. The file lives in the per-user data folder, which installers
// and updates never touch, so an update can't overwrite what the user entered.
const fs = require('fs');
const path = require('path');

const DEFAULTS = Object.freeze({
  // --- Mining form. The first three are the first-launch defaults Rob gave; intensity starts blank (auto). ---
  algo: 'pearlhash',
  url: 'pool.pearlhash.xyz:9000',
  user: 'prl1pp2gm9jljrwtcd3wtqjm7e7aayru6avz3qrq5dyfzkk0geep2kd6s9s9n75',
  intensity: '',             // blank = WildRig picks (auto)
  worker: '',
  pass: '',
  custom: '',
  gpuList: '',               // blank = all GPUs
  tempLimit: '',             // blank = WildRig's default (85)
  backupUrl: '',
  backupUser: '',

  // --- Pause while the PC is in use (all adjustable). ---
  pauseWhenActive: true,
  resumeAfterMinutes: 1,     // idle wait before mining resumes
  pauseOnGpuUse: true,
  gpuThreshold: 25,          // another app's GPU use that counts as "in use"

  // --- Crash restart / stats. ---
  restartDelaySeconds: 5,    // wait before relaunching WildRig after it stops
  statsRefreshSeconds: 10,   // how often the live view refreshes (pool refreshes ~10s)

  // --- Pause schedule: never mine inside this window. ---
  scheduleEnabled: false,
  scheduleStartMin: 9 * 60,  // 09:00
  scheduleEndMin: 17 * 60,   // 17:00

  // --- Power. Exactly one of these applies while mining. ---
  powerMode: 'keepAwake',    // 'keepAwake' | 'screenOff'

  // --- Startup. ---
  startWithWindows: false,
  startMinimized: false,     // open in the tray without a window, on every launch
  autoStartMining: false,    // start mining as soon as JAM launches, on every launch

  // --- WildRig updates. ---
  autoUpdateWildRig: false,  // true: install new WildRig versions without asking. false: ask first.

  // --- Intensity Benchmark. ---
  benchFrom: 1,
  benchTo: 8,
  benchStep: 1,
  benchSeconds: 180,         // the pool refreshes a worker's hashrate about every 2 minutes          // measured time per intensity, after a warm-up
  benchWarmupSeconds: 60,

  // --- Remembered facts (not user-facing toggles). ---
  defenderExclusionAsked: false,
  defenderExclusionAdded: false, // JAM added it; Windows hides the real list from non-admins
  trayHintShown: false,
  silentBackground: false,   // F12 ×3: run with no window, taskbar button or tray icon; kept across restarts
  resumeAfterUpdate: false,  // JAM restarted itself to update while mining
});

const STRING_KEYS = ['algo', 'url', 'user', 'intensity', 'worker', 'pass', 'custom', 'gpuList', 'tempLimit', 'backupUrl', 'backupUser'];

function clampNumber(key, value) {
  const bounds = {
    resumeAfterMinutes: [0.25, 240],
    gpuThreshold: [5, 95],
    restartDelaySeconds: [1, 120],
    statsRefreshSeconds: [5, 120],
    scheduleStartMin: [0, 1439],
    scheduleEndMin: [0, 1439],
    benchFrom: [0, 1000], benchTo: [0, 1000], benchStep: [0.1, 100], benchSeconds: [20, 900], benchWarmupSeconds: [5, 600],
  };
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULTS[key];
  const b = bounds[key];
  if (!b) return n;
  const v = Math.min(b[1], Math.max(b[0], n));
  return ['gpuThreshold', 'restartDelaySeconds', 'statsRefreshSeconds', 'scheduleStartMin', 'scheduleEndMin', 'benchSeconds', 'benchWarmupSeconds'].includes(key) ? Math.round(v) : v;
}

function sanitize(input) {
  const out = { ...DEFAULTS };
  if (!input || typeof input !== 'object') return out;
  for (const key of Object.keys(DEFAULTS)) {
    if (!(key in input)) continue;
    const def = DEFAULTS[key];
    const v = input[key];
    if (typeof def === 'string') {
      if (typeof v === 'string') out[key] = v.slice(0, 4000);
    } else if (typeof def === 'boolean') {
      out[key] = Boolean(v);
    } else if (typeof def === 'number') {
      out[key] = clampNumber(key, v);
    }
  }
  if (out.powerMode !== 'screenOff') out.powerMode = 'keepAwake';
  return out;
}

class SettingsStore {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    this.data = { ...DEFAULTS };
    this.firstLaunch = true;
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      this.data = sanitize(JSON.parse(raw));
      this.firstLaunch = false;
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Keep a damaged file for inspection instead of silently losing it.
        try { fs.renameSync(this.file, this.file + '.broken'); } catch { /* ignore */ }
      }
      this.data = { ...DEFAULTS };
    }
    return this.data;
  }

  get() { return { ...this.data }; }

  save(patch) {
    this.data = sanitize({ ...this.data, ...patch });
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
    return this.get();
  }
}

module.exports = { DEFAULTS, STRING_KEYS, sanitize, SettingsStore };
