'use strict';
// Development aid: opens the window's page in Chromium with stand-in data and
// saves screenshots to the folder given as the first argument. Uses the real
// script builder and pool summary, so the page is exercised with real shapes.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const script = require('../src/main/script');
const { DEFAULTS, sanitize } = require('../src/main/settings');
const pool = require('../src/main/pool');
const bench = require('../src/main/benchmark');

const outDir = process.argv[2] || path.join(require('os').tmpdir(), 'jam-ui');
const accountFile = process.argv[3];
fs.mkdirSync(outDir, { recursive: true });

(async () => {
  let settings = { ...DEFAULTS, worker: 'One', defenderExclusionAsked: true };
  const account = accountFile ? JSON.parse(fs.readFileSync(accountFile, 'utf8')) : { connected_workers: [], balance_transactions: [] };
  const summary = pool.summarize(account, { usd: 1.47, usd_24h_change: 4.57 });
  summary.thisPc = { since: Date.now() - 3 * 3600000, prl: 0.1532, settledPrl: 0.1, estimatedPrl: 0.0532, known: true, needsWorkerName: false };
  summary.wallet = settings.user;
  const status = {
    started: true, mode: 'auto', phase: 'mining', reason: null, resumeInMs: 0, busy: null, restarts: 1, miningSince: Date.now() - 5400000, problem: null,
    wildrig: { phase: 'idle', ok: true, message: 'WildRig 0.52.3 is the latest version.', version: '0.52.3', updateAvailable: null },
    stats: { hashrate: 56.9e12, accepted: 212, rejected: 1 },
    sensors: { otherGpu: 3, minerGpu: 98, minerRunning: true, gpus: [{ name: 'NVIDIA GeForce RTX 3060', temp: 63, util: 99, power: 118, fan: 62 }] },
    sensorsFresh: true, system: { cpuLoad: 0.07, memUsed: 0.41 }, pool: summary, poolError: null, poolSupported: true,
    defender: { excluded: true }, platformSupported: true, appUpdate: { phase: 'idle', message: '' },
  };
  const lines = ['[JAM] WildRig 0.52.3 is the latest version.', '[JAM] Starting: wildrig.exe --algo "pearlhash" ...', 'connected to pool.pearlhash.xyz:9000', 'accepted(1/0) diff 0.5 GPU#0 (61 ms)', 'speed 10s/60s/15m 56.90 56.71 n/a TH/s']
    .map((text, i) => ({ t: Date.now() - (5 - i) * 1000, text, kind: text.startsWith('[JAM]') ? 'jam' : 'out' }));
  const steps = [
    bench.summarizeStep([97, 98, 98, 97, 98, 98], [41e12, 41.2e12], { intensity: 2 }),
    bench.summarizeStep([98, 98, 99, 98, 97, 98], [49e12, 49.3e12], { intensity: 3 }),
    bench.summarizeStep([98, 99, 98, 90, 99, 98], [56.8e12, 57e12], { intensity: 4 }),
    bench.summarizeStep([99, 99, 20, 99, 0, 99, 99, 60], [58e12, 51e12], { intensity: 5 }),
  ];

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 800 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.exposeFunction('__jamCall', (name, arg) => {
    if (name === 'init') return { settings, status, lines, version: '0.1.0', ranges: pool.RANGES, rules: 'Rules text', firstLaunch: false };
    if (name === 'preview') {
      const b = script.buildScript({ ...settings, ...arg }, null, {});
      return { ok: b.ok, errors: b.errors, warnings: b.warnings, command: b.ok ? script.displayCommand(b.commandLine) : '' };
    }
    if (name === 'save') { settings = sanitize({ ...settings, ...arg }); return { ok: true, settings }; }
    if (name === 'defender:status') return { ok: true, excluded: true, folder: 'C:\\Users\\Rob\\AppData\\Roaming\\JAM\\wildrig' };
    return { ok: true };
  });
  await page.addInitScript(() => {
    window.__handlers = {};
    window.jam = { call: (n, a) => window.__jamCall(n, a), on: (n, cb) => { (window.__handlers[n] = window.__handlers[n] || []).push(cb); return () => {}; } };
  });
  await page.goto('file://' + path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await page.waitForTimeout(400);
  const shot = (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });
  await shot('1-miner');
  await page.fill('#f-custom', '--frobnicate 3 --help "C:\\my logs\\"');
  await page.waitForTimeout(400);
  await shot('2-miner-warnings');
  await page.fill('#f-custom', '');
  await page.click('[data-tab=live]');
  await page.waitForTimeout(300);
  await shot('3-live');
  await page.click('[data-tab=output]'); await shot('4-output');
  await page.click('[data-tab=settings]'); await page.waitForTimeout(200); await shot('5-settings');
  await page.click('[data-tab=miner]');
  await page.click('#benchOpen');
  await page.evaluate((b) => window.__handlers.bench.forEach((f) => f(b)), { running: false, done: true, steps, bestIndex: bench.pickBest(steps), cancelled: false });
  await page.waitForTimeout(200);
  await shot('6-benchmark');
  await page.evaluate(() => document.getElementById('benchDlg').close());
  await page.evaluate((s) => window.__handlers.status.forEach((f) => f(s)), { ...status, phase: 'paused-activity', reason: 'Mouse or keyboard in use', resumeInMs: 42000, miningSince: null });
  await shot('7-paused');
  await browser.close();
  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'no page errors', '\nscreenshots in', outDir);
})();
