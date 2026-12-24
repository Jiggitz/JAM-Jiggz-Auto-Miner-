'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, powerMonitor, powerSaveBlocker, shell, net, Notification, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const { SettingsStore } = require('./settings');
const script = require('./script');
const { WildRigManager, RELEASES_PAGE } = require('./wildrig');
const { Miner, runOnce, stopLeftoverMiner } = require('./miner');
const { ActivityTracker, decide, scheduleBlocks } = require('./activity');
const { SensorProbe, resourceFile } = require('./winprobe');
const { OutputStats, stripAnsi } = require('./output');
const pool = require('./pool');
const { EarningsTracker } = require('./earnings');
const { canEnterBackground, MultiPress } = require('./background');
const defender = require('./defender');
const bench = require('./benchmark');
const selfUpdate = require('./selfupdate');

const AUTOSTART_FLAG = '--autostart';
const MAX_LINES = 3000;
const isWin = process.platform === 'win32';

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null;
let tray = null;
let quitting = false;
const BG_HOTKEY = 'CommandOrControl+Alt+H'; // pressed 3× toggles silent background mode
const hotkey = new MultiPress(3, 2000);
let hotkeyArmed = false;
let store;
let wildrig;
const miner = new Miner();
const probe = new SensorProbe();
const stats = new OutputStats();
let tracker;

const state = {
  started: false,        // the user pressed Start
  mode: 'auto',          // 'auto' | 'force' | 'paused'
  phase: 'stopped',      // stopped | mining | paused-activity | paused-manual | paused-schedule | busy
  reason: null,
  resumeInMs: 0,
  busy: null,            // 'test' | 'benchmark' | 'update' while one of those owns WildRig
  restarts: 0,
  miningSince: null,
  problem: null,         // { kind, message } shown as a banner
  wildrig: { phase: 'idle', message: 'Not checked yet.', version: null, ok: false, updateAvailable: null, verified: null },
  knownOptions: [],
  sensors: null,
  sensorsAt: 0,
  pool: null,
  poolError: null,
  defender: { excluded: null },
  appUpdate: { phase: 'idle', message: '', version: null },
};
const lines = [];
let keepAwakeId = null;
let reconciling = false;
// What this PC has earned since JAM was opened. Kept in memory only, so it starts at zero on every launch.
let earnings = new EarningsTracker();
let earningsWallet = null;
let lastPoolFetch = 0;
let poolBusy = false;
let benchRun = null;
let testRun = null;

// ---------------------------------------------------------------- helpers
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function pushLine(text, kind = 'out') {
  const entry = { t: Date.now(), text: stripAnsi(text), kind };
  lines.push(entry);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
  send('output', entry);
}

function wildrigDir() { return path.join(app.getPath('userData'), 'wildrig'); }

function publicStatus() {
  const s = store.get();
  return {
    started: state.started, mode: state.mode, phase: state.phase, reason: state.reason, resumeInMs: state.resumeInMs,
    worker: s.worker.trim(), busy: state.busy, restarts: state.restarts, miningSince: state.miningSince, problem: state.problem,
    wildrig: state.wildrig, stats: stats.snapshot(), sensors: state.sensors,
    sensorsFresh: Date.now() - state.sensorsAt < 15000,
    system: { cpuLoad: cpuLoad(), memUsed: 1 - os.freemem() / os.totalmem() },
    pool: state.pool, poolError: state.poolError, poolSupported: pool.isSupportedPool(s.url),
    defender: state.defender, platformSupported: isWin, appUpdate: state.appUpdate,
    background: { on: s.silentBackground, available: canEnterBackground(s), hotkeyArmed },
  };
}

let lastCpu = null;
let cpuValue = null;
function cpuLoad() {
  const totals = os.cpus().reduce((a, c) => {
    const t = c.times; a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.irq + t.idle; return a;
  }, { idle: 0, total: 0 });
  if (lastCpu && totals.total > lastCpu.total) {
    cpuValue = 1 - (totals.idle - lastCpu.idle) / (totals.total - lastCpu.total);
  }
  lastCpu = totals;
  return cpuValue;
}

function broadcast() {
  send('status', publicStatus());
  updateTray();
}

function setProblem(kind, message) { state.problem = message ? { kind, message } : null; }

// ---------------------------------------------------------------- WildRig
async function checkWildRig({ allowUpdate = false } = {}) {
  if (state.wildrig.phase === 'working') return;
  const s = store.get();
  const wasRunning = miner.running;
  state.wildrig = { ...state.wildrig, phase: 'working', message: 'Checking for the latest WildRig...' };
  broadcast();
  let stoppedForUpdate = false;
  const result = await wildrig.ensureLatest(async (p) => {
    state.wildrig = { ...state.wildrig, phase: 'working', message: p.message, progress: p.total ? p.done / p.total : null };
    send('status', publicStatus());
  }, {
    // A first install always goes ahead. An update needs the setting or a click.
    allowUpdate: allowUpdate || s.autoUpdateWildRig,
  }).catch((err) => ({ ok: false, problem: 'failed', message: err.message }));

  if (result.updated && wasRunning) stoppedForUpdate = true;
  state.wildrig = {
    phase: 'idle', ok: Boolean(result.ok), message: result.message, version: result.version || null,
    exe: result.exe || null, dir: result.dir || null, verified: result.verified ?? null,
    updateAvailable: result.updateAvailable || null, problem: result.problem || null, checkedAt: Date.now(),
  };
  pushLine(`[JAM] ${result.message}`, result.ok ? 'jam' : 'err');
  if (!result.ok && result.problem === 'antivirus') {
    setProblem('antivirus', 'wildrig.exe is missing. Antivirus software has probably removed it. See Settings for the Windows Defender option, then check again.');
  } else if (!result.ok) {
    setProblem('wildrig', result.message);
  } else if (state.problem && ['wildrig', 'antivirus'].includes(state.problem.kind)) {
    setProblem(null);
  }
  if (result.ok) {
    state.knownOptions = await wildrig.knownOptions().catch(() => []);
    probe.start(result.exe, 2000);
  }
  if (stoppedForUpdate) await miner.stop(); // the next tick starts the new version
  broadcast();
  return result;
}

// ------------------------------------------------------------------ mining
function currentDecision(now = Date.now()) {
  const s = store.get();
  const idleSeconds = powerMonitor.getSystemIdleTime();
  const fresh = now - state.sensorsAt < 15000 ? state.sensors : null;
  const presence = tracker.update(now, {
    idleSeconds,
    controller: fresh ? fresh.controller : false,
    otherGpu: fresh ? fresh.otherGpu : null,
  });
  if (fresh) fresh.controller = false; // one reading counts once
  const d = decide({
    started: state.started && !state.busy,
    mode: state.mode,
    pauseWhenActive: s.pauseWhenActive,
    present: presence.present,
    scheduleBlocked: scheduleBlocks({ enabled: s.scheduleEnabled, startMin: s.scheduleStartMin, endMin: s.scheduleEndMin }, new Date(now)),
  });
  return { ...d, presence };
}

async function reconcile() {
  if (reconciling || !store) return;
  reconciling = true;
  try {
    const d = currentDecision();
    const before = state.phase;
    state.phase = state.busy ? 'busy' : d.state;
    state.reason = d.state === 'paused-activity' ? d.presence.reason : null;
    state.resumeInMs = d.state === 'paused-activity' ? d.presence.resumeInMs : 0;

    if (d.run && !miner.running) {
      const s = store.get();
      const built = script.buildScript(s, state.knownOptions, { restartDelaySeconds: s.restartDelaySeconds });
      if (!isWin) {
        state.phase = 'stopped'; state.started = false;
        setProblem('platform', 'Mining runs on Windows only.');
      } else if (!state.wildrig.ok || !state.wildrig.dir) {
        state.phase = 'stopped'; state.started = false;
        setProblem('wildrig', state.wildrig.message || 'WildRig is not installed yet.');
      } else if (!built.ok) {
        state.phase = 'stopped'; state.started = false;
        setProblem('settings', built.errors.map((e) => e.message).join(' '));
      } else {
        stats.reset();
        pushLine(`[JAM] Starting: ${script.displayCommand(built.commandLine)}`, 'jam');
        miner.start(state.wildrig.dir, built.bat);
        state.miningSince = Date.now();
        if (s.powerMode === 'screenOff' && before === 'paused-activity' && state.mode === 'auto') screenOff();
      }
    } else if (!d.run && miner.running) {
      const why = { 'paused-activity': `Paused: ${d.presence.reason || 'the PC is in use'}.`, 'paused-manual': 'Paused.', 'paused-schedule': 'Paused by the schedule.', stopped: 'Stopped.' }[d.state] || 'Stopped.';
      await miner.stop();
      state.miningSince = null;
      pushLine(`[JAM] ${why}`, 'jam');
    }
    applyPower();
    if (before !== state.phase) broadcast(); else send('status', publicStatus());
  } finally {
    reconciling = false;
  }
}

function applyPower() {
  const want = state.started; // both power options keep the PC awake
  if (want && keepAwakeId === null) keepAwakeId = powerSaveBlocker.start('prevent-app-suspension');
  if (!want && keepAwakeId !== null) { powerSaveBlocker.stop(keepAwakeId); keepAwakeId = null; }
}

function screenOff() {
  if (!isWin) return;
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resourceFile('screen-off.ps1')], { windowsHide: true, timeout: 15000 }, () => {});
}

miner.on('line', (line) => {
  if (/^Miner stopped with code/.test(line)) { state.restarts += 1; pushLine(line, 'jam'); return; }
  stats.feed(line);
  pushLine(line);
});
miner.on('exit', () => {
  // The script loops forever, so an exit we didn't ask for means cmd itself was closed.
  if (state.started && state.phase === 'mining') pushLine('[JAM] The script stopped. Starting it again...', 'jam');
  state.miningSince = null;
});

probe.on('reading', (r) => {
  const hadPad = state.sensors && state.sensors.controller;
  state.sensors = { ...r, controller: r.controller || Boolean(hadPad) };
  state.sensorsAt = Date.now();
  send('sensors', r);
});

async function startMining() {
  setProblem(null);
  if (!state.wildrig.ok) await checkWildRig({ allowUpdate: true });
  state.started = true;
  state.mode = 'auto';
  state.restarts = 0;
  await reconcile();
  broadcast();
}

async function stopMining() {
  state.started = false;
  state.mode = 'auto';
  await reconcile();
  broadcast();
}

// ------------------------------------------------------------- pool stats
async function refreshPool(force = false) {
  const s = store.get();
  if (!pool.isSupportedPool(s.url) || !s.user.trim()) { state.pool = null; state.poolError = null; return; }
  const visible = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  const every = visible ? s.statsRefreshSeconds * 1000 : 120000;
  if (poolBusy || (!force && Date.now() - lastPoolFetch < every)) return;
  poolBusy = true;
  lastPoolFetch = Date.now();
  try {
    const wallet = s.user.trim();
    const { account, price } = await pool.fetchRaw((u, o) => net.fetch(u, o), wallet);
    const summary = pool.summarize(account, price);
    summary.wallet = wallet;
    // A different wallet is a different count, still from when JAM opened.
    if (earningsWallet !== wallet) { earnings = new EarningsTracker(earnings.since); earningsWallet = wallet; }
    earnings.sample(account, { worker: s.worker.trim(), mining: state.phase === 'mining' });
    summary.thisPc = { ...earnings.total(), needsWorkerName: !s.worker.trim() && summary.workers.length > 1 };
    state.pool = summary;
    state.poolError = null;
  } catch (err) {
    state.poolError = err.status === 404 ? 'The pool has no account for this wallet yet.' : `Couldn't read the pool right now (${err.message}).`;
  } finally {
    poolBusy = false;
    send('status', publicStatus());
    updateTray();
  }
}

// ------------------------------------------------------ test run + benchmark
function argvWith(overrides = {}, extra = []) {
  const s = { ...store.get(), ...overrides };
  const built = script.buildArgv(s, state.knownOptions);
  if (built.ok && !built.argv.includes('--print-time')) built.argv.push(...extra);
  return built;
}

async function takeWildRig(kind) {
  if (state.busy) throw new Error('JAM is already running a test or benchmark.');
  if (!state.wildrig.ok) throw new Error(state.wildrig.message || 'WildRig is not installed yet.');
  state.busy = kind;
  await reconcile(); // stops mining if it was running
}
async function releaseWildRig() {
  state.busy = null;
  await reconcile();
  broadcast();
}

async function testConfig() {
  const s = store.get();
  const viaPool = pool.isSupportedPool(s.url);
  // On a pool JAM can read, the test mines as worker TEST and waits for the pool to list it.
  const built = argvWith(viaPool ? { worker: 'TEST' } : {}, ['--print-time', '10']);
  if (!built.ok) return { ok: false, message: built.errors.map((e) => e.message).join(' ') };
  await takeWildRig('test');
  const local = new OutputStats();
  const seen = [];
  let verdict = null;
  const limit = viaPool ? 120000 : 60000;
  let poolTimer = null;
  pushLine(`[JAM] Test run: starting WildRig for up to ${limit / 1000} seconds${viaPool ? ' as worker TEST' : ''}...`, 'jam');
  try {
    testRun = runOnce(state.wildrig.exe, built.argv, {
      cwd: state.wildrig.dir,
      timeoutMs: limit,
      onLine: (line) => {
        pushLine(line);
        seen.push(stripAnsi(line));
        local.feed(line);
        if (!verdict && !viaPool && local.accepted > 0) {
          verdict = { ok: true, message: 'Connected, and the pool accepted a share.' };
          testRun.stop();
        }
      },
    });
    if (viaPool) {
      poolTimer = setInterval(async () => {
        const account = await pool.fetchAccount((u, o) => net.fetch(u, o), s.user).catch(() => null);
        if (verdict || !account || !testRun) return;
        if (pool.workerNames(account).includes('TEST')) {
          const rate = pool.workerHashrate(account, 'TEST');
          verdict = { ok: true, message: rate ? `Connected. The pool sees this PC mining at ${pool.formatHashrate(rate)}.` : 'Connected. The pool lists this PC as a worker.' };
          testRun.stop();
        }
      }, 10000);
    }
    const result = await testRun.done;
    if (verdict) return verdict;
    if (result.failed) return { ok: false, message: 'WildRig could not be started. Antivirus software may be blocking it.' };
    if (!result.timedOut) return { ok: false, message: `WildRig closed by itself (code ${result.code}). ${local.lastError || seen.filter(Boolean).slice(-1)[0] || ''}`.trim() };
    if (viaPool) return { ok: false, message: `The pool did not list this PC within ${limit / 1000} seconds.${local.lastError ? ` Last problem: ${local.lastError}` : ' Check the WildRig output tab.'}` };
    if (local.lastError) return { ok: false, message: `Nothing confirmed a connection. Last problem: ${local.lastError}` };
    return { ok: false, message: `Nothing confirmed a connection within ${limit / 1000} seconds. Check the WildRig output tab.` };
  } finally {
    clearInterval(poolTimer);
    testRun = null;
    pushLine('[JAM] Test run finished.', 'jam');
    await releaseWildRig();
  }
}

async function startBenchmark(opts) {
  // The pool refreshes a worker's hashrate about every 2 minutes, so shorter steps can't be measured.
  const poolTimed = pool.isSupportedPool(store.get().url);
  const s = store.save({ benchFrom: opts.from, benchTo: opts.to, benchStep: opts.step, benchSeconds: poolTimed ? Math.max(150, Number(opts.seconds) || 0) : opts.seconds, benchWarmupSeconds: opts.warmup });
  const intensities = bench.intensityList(s.benchFrom, s.benchTo, s.benchStep);
  if (!intensities.length) return { ok: false, message: 'Enter a range to test, for example 1 to 8.' };
  const probeCheck = argvWith({ intensity: String(intensities[0]) });
  if (!probeCheck.ok) return { ok: false, message: probeCheck.errors.map((e) => e.message).join(' ') };
  await takeWildRig('benchmark');
  probe.start(state.wildrig.exe, 1000);
  // Hashrate is read from the pool. Each step mines under its own worker name so a
  // reading can only belong to that step. The saved worker name is never changed.
  const viaPool = pool.isSupportedPool(s.url);
  const fetchFn = (u, o) => net.fetch(u, o);
  let suffix = '';
  if (viaPool) {
    const before = await pool.fetchAccount(fetchFn, s.user).catch(() => null);
    const taken = new Set(before ? pool.workerNames(before) : []);
    // If an earlier run's names are still listed, pick a letter that isn't.
    for (const letter of ['', 'B', 'C', 'D', 'E']) { suffix = letter; if (!intensities.some((_, i) => taken.has(`TEST${i + 1}${letter}`))) break; }
  }
  const stepWorker = (i) => `TEST${i + 1}${suffix}`;
  pushLine(`[JAM] Intensity Benchmark: testing ${intensities.join(', ')}${viaPool ? `, as workers ${stepWorker(0)} to ${stepWorker(intensities.length - 1)}` : ''}.`, 'jam');
  benchRun = bench.runBenchmark({
    intensities,
    warmupMs: s.benchWarmupSeconds * 1000,
    measureMs: s.benchSeconds * 1000,
    extraWaitMs: viaPool ? 120000 : 0,
    readHashrate: viaPool ? async (i) => pool.workerHashrate(await pool.fetchAccount(fetchFn, s.user), stepWorker(i)) : null,
    runStep: (intensity, onLine, i) => {
      pushLine(`[JAM] Benchmark: intensity ${intensity}${viaPool ? ` as worker ${stepWorker(i)}` : ''}`, 'jam');
      const built = argvWith(viaPool ? { intensity: String(intensity), worker: stepWorker(i) } : { intensity: String(intensity) }, ['--print-time', '10']);
      return runOnce(state.wildrig.exe, built.argv, { cwd: state.wildrig.dir, onLine });
    },
    onLine: (line) => pushLine(line),
    onReading: (cb) => { probe.on('reading', cb); return () => probe.off('reading', cb); },
    onProgress: (info) => send('bench', { running: true, ...info, intensities, viaPool }),
  });
  benchRun.promise.then(async (result) => {
    benchRun = null;
    probe.start(state.wildrig.exe, 2000);
    pushLine('[JAM] Intensity Benchmark finished.', 'jam');
    await releaseWildRig();
    send('bench', { running: false, done: true, ...result, intensities, viaPool });
  }).catch(async (err) => {
    benchRun = null;
    probe.start(state.wildrig.exe, 2000);
    pushLine(`[JAM] Intensity Benchmark failed: ${err.message}`, 'err');
    await releaseWildRig();
    send('bench', { running: false, error: err.message, steps: [] });
  });
  return { ok: true };
}

// ------------------------------------------------------------------ window
function assetPath(name) { return path.join(__dirname, '..', 'assets', name); }

function createWindow(show) {
  win = new BrowserWindow({
    width: 1120, height: 760, minWidth: 900, minHeight: 600,
    show: false, backgroundColor: '#0b0d12', title: 'JAM', icon: assetPath('icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => { if (show) win.show(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // X and minimise always tuck JAM into the tray. Quit is in the tray menu.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    hideToTray();
  });
  win.on('minimize', (e) => {
    e.preventDefault();
    hideToTray();
  });
  win.on('closed', () => { win = null; });
  win.on('show', () => refreshPool(true));
}

function hideToTray() {
  if (!win) return;
  win.hide();
  const s = store.get();
  if (!s.trayHintShown && Notification.isSupported()) {
    new Notification({ title: 'JAM is still running', body: 'JAM stays in the system tray. Right-click its icon for Pause, Mine now and Quit.' }).show();
    store.save({ trayHintShown: true });
  }
}

function showWindow() {
  // Bringing the window up also leaves silent-background mode, so the user always
  // has a way back in: double-clicking JAM again restores everything.
  if (store && store.get().silentBackground) { setBackground(false); return; }
  if (!win) createWindow(true);
  else { if (win.isMinimized()) win.restore(); win.setSkipTaskbar(false); win.show(); win.focus(); }
}

// ------------------------------------------------------- silent background mode
function createTray() {
  if (tray) return;
  tray = new Tray(nativeImage.createFromPath(assetPath('tray-stopped.png')));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  trayKey = '';
  updateTray();
}

function destroyTray() {
  if (!tray) return;
  tray.destroy();
  tray = null;
}

// Turn silent background on/off: no window, no taskbar button, no tray icon when on.
// Mining carries on throughout. The choice is saved so a restart keeps it.
function setBackground(on) {
  if (!store) return;
  store.save({ silentBackground: Boolean(on) });
  if (on) {
    destroyTray();
    if (win) { win.setSkipTaskbar(true); win.hide(); }
  } else {
    createTray();
    if (!win) createWindow(true);
    else { win.setSkipTaskbar(false); if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  }
  armHotkey();
  broadcast();
}

function onHotkey() {
  if (!hotkey.press()) return;
  const s = store.get();
  if (s.silentBackground) setBackground(false);
  else if (canEnterBackground(s)) setBackground(true);
}

// The chord is captured system-wide only while the feature is usable: all three start-up
// options on, or JAM already in background (so there is always a way back out).
function armHotkey() {
  const s = store.get();
  const want = canEnterBackground(s) || s.silentBackground;
  globalShortcut.unregister(BG_HOTKEY);
  hotkeyArmed = want ? globalShortcut.register(BG_HOTKEY, onHotkey) : false;
  return hotkeyArmed;
}

const PHASE_TEXT = {
  stopped: 'Stopped', mining: 'Mining', 'paused-activity': 'Paused while you use the PC',
  'paused-manual': 'Paused', 'paused-schedule': 'Paused by schedule', busy: 'Running a test',
};

let trayKey = '';
function updateTray() {
  if (!tray) return;
  const icon = state.phase === 'mining' ? 'tray-mining.png' : state.phase.startsWith('paused') ? 'tray-paused.png' : 'tray-stopped.png';
  const rate = state.pool && state.pool.hashrate ? ` · ${pool.formatHashrate(state.pool.hashrate)}` : '';
  const tip = `JAM · ${PHASE_TEXT[state.phase] || state.phase}${state.phase === 'mining' ? rate : ''}`;
  const key = [icon, tip, state.started, state.mode].join('|');
  if (key === trayKey) return;
  trayKey = key;
  tray.setImage(nativeImage.createFromPath(assetPath(icon)));
  tray.setToolTip(tip);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: tip, enabled: false },
    { type: 'separator' },
    { label: 'Open JAM', click: showWindow },
    state.started
      ? { label: 'Stop mining', click: () => stopMining() }
      : { label: 'Start mining', click: () => startMining() },
    { type: 'separator' },
    { label: 'Pause', type: 'radio', checked: state.started && state.mode === 'paused', enabled: state.started, click: () => setMode('paused') },
    { label: 'Automatic (pause while I use the PC)', type: 'radio', checked: !state.started || state.mode === 'auto', enabled: state.started, click: () => setMode('auto') },
    { label: 'Mine now (ignore activity)', type: 'radio', checked: state.started && state.mode === 'force', enabled: state.started, click: () => setMode('force') },
    { type: 'separator' },
    { label: 'Quit JAM', click: quit },
  ]));
}

async function setMode(mode) {
  if (!['auto', 'force', 'paused'].includes(mode)) return;
  state.mode = mode;
  await reconcile();
  broadcast();
}

async function quit() {
  quitting = true;
  state.started = false;
  if (benchRun) await benchRun.cancel();
  if (testRun) await testRun.stop();
  await miner.stop();
  probe.stop();
  app.quit();
}

function applyLoginItem() {
  if (!isWin || !app.isPackaged) return;
  const s = store.get();
  app.setLoginItemSettings({ openAtLogin: s.startWithWindows, args: [AUTOSTART_FLAG] });
}

// --------------------------------------------------------------------- IPC
function registerIpc() {
  const handle = (name, fn) => ipcMain.handle(name, async (_e, arg) => {
    try { return await fn(arg); } catch (err) { return { ok: false, message: err.message }; }
  });

  handle('init', () => ({
    settings: store.get(), status: publicStatus(), lines, version: app.getVersion(),
    firstLaunch: store.firstLaunch, ranges: pool.RANGES, releasesPage: RELEASES_PAGE,
    rules: readRules(),
  }));
  handle('preview', (draft) => {
    const s = { ...store.get(), ...(draft || {}) };
    const built = script.buildScript(s, state.knownOptions, { restartDelaySeconds: s.restartDelaySeconds });
    return { ok: built.ok, errors: built.errors, warnings: built.warnings, command: built.ok ? script.displayCommand(built.commandLine) : '', bat: built.bat };
  });
  handle('save', async (patch) => {
    const before = store.get();
    const s = store.save(patch || {});
    tracker.configure(s);
    applyLoginItem();
    // Turning a start-up option on or off can arm or disarm the background hotkey.
    if (canEnterBackground(before) !== canEnterBackground(s)) armHotkey();
    const miningKeys = ['algo', 'url', 'user', 'worker', 'pass', 'intensity', 'custom', 'gpuList', 'tempLimit', 'backupUrl', 'backupUser', 'restartDelaySeconds'];
    const changed = miningKeys.some((k) => before[k] !== s[k]);
    if (changed && miner.running) {
      // Apply the new settings: stop, and the next tick starts the new script.
      pushLine('[JAM] Settings changed. Restarting the miner with the new settings.', 'jam');
      await miner.stop();
    }
    if (before.user !== s.user || before.url !== s.url) { state.pool = null; refreshPool(true); }
    await reconcile();
    broadcast();
    return { ok: true, settings: s };
  });
  handle('start', async () => { await startMining(); return { ok: state.started, message: state.problem && state.problem.message }; });
  handle('stop', async () => { await stopMining(); return { ok: true }; });
  handle('mode', async (mode) => { await setMode(mode); return { ok: true }; });
  handle('wildrig:check', async () => { await checkWildRig(); return { ok: true }; });
  handle('wildrig:update', async () => { await checkWildRig({ allowUpdate: true }); return { ok: true }; });
  handle('test', () => testConfig());
  handle('bench:start', (opts) => startBenchmark(opts || {}));
  handle('bench:cancel', async () => { if (benchRun) await benchRun.cancel(); return { ok: true }; });
  handle('defender:status', async () => {
    state.defender = await defenderState();
    return { ok: true, ...state.defender };
  });
  handle('defender:set', async (action) => {
    fs.mkdirSync(wildrigDir(), { recursive: true });
    const r = await defender.setExclusion(wildrigDir(), action === 'remove' ? 'remove' : 'add');
    store.save({ defenderExclusionAsked: true, ...(r.ok ? { defenderExclusionAdded: action !== 'remove' } : {}) });
    state.defender = await defenderState();
    if (r.ok && action !== 'remove' && !state.wildrig.ok) checkWildRig({ allowUpdate: true });
    broadcast();
    return r;
  });
  handle('defender:skip', () => { store.save({ defenderExclusionAsked: true }); return { ok: true }; });
  handle('pool:refresh', async () => { await refreshPool(true); return { ok: true }; });
  handle('open', (what) => {
    const s = store.get();
    if (what === 'pool' && pool.isSupportedPool(s.url) && s.user.trim()) shell.openExternal(pool.accountPageUrl(s.user.trim()));
    else if (what === 'releases') shell.openExternal(RELEASES_PAGE);
    else if (what === 'folder') { fs.mkdirSync(wildrigDir(), { recursive: true }); shell.openPath(state.wildrig.dir || wildrigDir()); }
    return { ok: true };
  });
  handle('app:update', () => { selfUpdate.installNow(); return { ok: true }; });
  handle('quit', () => quit());
}

async function defenderState() {
  const excluded = await defender.isExcluded(wildrigDir());
  return { excluded, added: store.get().defenderExclusionAdded, folder: wildrigDir() };
}

function readRules() {
  try { return fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'wildrig-script-rules.md'), 'utf8'); } catch { return ''; }
}

// --------------------------------------------------------------- lifecycle
app.on('second-instance', showWindow);
app.on('window-all-closed', () => { /* JAM stays in the tray; Quit is in the tray menu */ });
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => globalShortcut.unregisterAll());

app.whenReady().then(async () => {
  if (isWin) app.setAppUserModelId('com.jiggitz.jam');
  store = new SettingsStore(app.getPath('userData'));
  store.load();
  tracker = new ActivityTracker(store.get());
  wildrig = new WildRigManager(wildrigDir(), (u, o) => net.fetch(u, o));
  registerIpc();
  applyLoginItem();

  // Silent background mode, kept from last time: come up with no window, no taskbar
  // button and no tray icon. Only offered when all three start-up options are on.
  const background = store.get().silentBackground && canEnterBackground(store.get());
  if (!background) createTray();
  armHotkey();

  // "Start minimized" applies to every launch, whoever starts JAM. Opening JAM
  // again while it is running in the tray still shows the window (second-instance).
  const startHidden = background || store.get().startMinimized || store.get().resumeAfterUpdate;
  createWindow(!startHidden);
  if (background && win) win.setSkipTaskbar(true);
  probe.start('', 2000);
  await stopLeftoverMiner(); // if JAM was closed abruptly last time

  setInterval(() => { reconcile(); refreshPool(); }, 1000);
  setInterval(() => { if (!state.busy) checkWildRig(); }, 6 * 3600 * 1000);

  if (isWin) defenderState().then((d) => { state.defender = d; broadcast(); });

  // First launch on Windows: the window asks about Windows Defender first, then
  // triggers the download itself, so the download isn't removed mid-way.
  const waitForDefenderChoice = isWin && !store.get().defenderExclusionAsked && !wildrig.installed();
  if (!waitForDefenderChoice) await checkWildRig();

  const resume = store.get().resumeAfterUpdate;
  if (resume) store.save({ resumeAfterUpdate: false });
  // Automatic mining also applies to every launch.
  if (resume || store.get().autoStartMining) await startMining();

  // JAM's own updates, from its GitHub releases.
  selfUpdate.start({
    onState: (u) => { state.appUpdate = u; broadcast(); },
    log: (m) => pushLine(`[JAM] ${m}`, 'jam'),
    // Install by itself only when that won't interrupt a test or benchmark.
    canInstall: () => !state.busy,
    beforeInstall: async () => {
      if (state.started) store.save({ resumeAfterUpdate: true });
      quitting = true;
      await miner.stop();
      probe.stop();
    },
  });
});
