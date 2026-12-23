'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const pool = require('../src/main/pool');
const bench = require('../src/main/benchmark');
const { parseLine, OutputStats, findHashrate } = require('../src/main/output');
const { SettingsStore, DEFAULTS, sanitize } = require('../src/main/settings');
const wr = require('../src/main/wildrig');
const { parseReading } = require('../src/main/winprobe');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jam-test-'));

// ------------------------------------------------------------- settings
test('settings: first launch gives the defaults Rob chose, and they persist', () => {
  const dir = tmp();
  const a = new SettingsStore(dir);
  const first = a.load();
  assert.equal(a.firstLaunch, true);
  assert.equal(first.algo, 'pearlhash');
  assert.equal(first.url, 'pool.pearlhash.xyz:9000');
  assert.equal(first.user, 'prl1pp2gm9jljrwtcd3wtqjm7e7aayru6avz3qrq5dyfzkk0geep2kd6s9s9n75');
  assert.equal(first.intensity + first.worker + first.pass + first.custom, '', 'intensity starts blank, which means auto');
  assert.equal(first.resumeAfterMinutes, 1);
  assert.equal(first.gpuThreshold, 25);
  a.save({ worker: 'One', intensity: '4', pass: '', resumeAfterMinutes: 3 });
  const b = new SettingsStore(dir);
  const again = b.load();
  assert.equal(b.firstLaunch, false);
  assert.equal(again.worker, 'One');
  assert.equal(again.intensity, '4');
  assert.equal(again.resumeAfterMinutes, 3);
});

test('settings: bad values are clamped and a damaged file is kept aside', () => {
  const s = sanitize({ gpuThreshold: 500, resumeAfterMinutes: 'x', powerMode: 'nope', algo: 7, unknown: 1 });
  assert.equal(s.gpuThreshold, 95);
  assert.equal(s.resumeAfterMinutes, DEFAULTS.resumeAfterMinutes);
  assert.equal(s.powerMode, 'keepAwake');
  assert.equal(s.algo, 'pearlhash');
  assert.ok(!('unknown' in s));
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'settings.json'), '{broken');
  const store = new SettingsStore(dir);
  assert.equal(store.load().algo, 'pearlhash');
  assert.ok(fs.existsSync(path.join(dir, 'settings.json.broken')));
});

// ----------------------------------------------------------------- pool
test('pool: only pearlhash pools are read', () => {
  assert.equal(pool.isSupportedPool('pool.pearlhash.xyz:9000'), true);
  assert.equal(pool.isSupportedPool('stratum+tcp://POOL.pearlhash.xyz:9000'), true);
  assert.equal(pool.isSupportedPool('pearlhash.xyz.evil.example:9000'), false);
  assert.equal(pool.isSupportedPool('other.pool:1'), false);
});

test('pool: summary matches what the account page shows', () => {
  const now = 1_800_000_000_000;
  const h = 3600000;
  const account = {
    connected_workers: [
      { worker_name: '3060', version: 'WildRig_0.52.3', gpu_info: [{ name: 'RTX 3060', hashrate: 56.9e12 }] },
      { worker_name: '', gpu_info: [{ name: 'A', hashrate: 1e12 }, { name: 'B', hashrate: 2e12 }] },
    ],
    balance_transactions: [
      { amount: 2, reason: 'Epoch credit', timestamp: now - 30 * h, coin_type: 'pearl' },
      { amount: -1.5, reason: 'Auto Payment', timestamp: now - 20 * h, coin_type: 'pearl' },
      { amount: 0.5, reason: 'Epoch credit', timestamp: now - 10 * h, coin_type: 'pearl' },
      { amount: 0.25, reason: 'Epoch credit', timestamp: now - 1 * h, coin_type: 'pearl' },
      { amount: 9, reason: 'other coin', timestamp: now - 1 * h, coin_type: 'mdl' },
    ],
    pending_rewards: { epochs: [{ amount: 0.1, coin_type: 'pearl' }, { amount: 0.2 }, { amount: 5, coin_type: 'mdl' }] },
  };
  const s = pool.summarize(account, { usd: 2, usd_24h_change: -1 }, now);
  assert.equal(s.workersOnline, 2);
  assert.equal(s.totalGpus, 3);
  assert.equal(s.hashrate, 59.9e12);
  assert.equal(pool.formatHashrate(s.hashrate), '59.90 TH/s');
  assert.equal(s.balance, 1.25);
  assert.ok(Math.abs(s.pending - 0.3) < 1e-9);
  assert.deepEqual(s.credited, { h4: 0.25, h12: 0.75, h24: 0.75 });
  assert.equal(s.totalPaid, 1.5);
  assert.equal(s.workers[1].name, 'Worker 2');
  assert.equal(s.charts['4h'].length, 12);
  assert.equal(s.charts['1w'].length, 7);
  assert.equal(s.charts['24h'].reduce((a, b) => a + b.total, 0), 0.75);
  assert.equal(s.recent[0].amount, 0.25);
  assert.equal(s.priceUsd, 2);
});

test('pool: empty or odd data does not throw', () => {
  for (const bad of [null, {}, { balance_transactions: 'x', connected_workers: [{}] }]) {
    const s = pool.summarize(bad, null);
    assert.equal(s.balance, 0);
    assert.equal(s.priceUsd, null);
  }
});

// --------------------------------------------------------------- output
test('output: hashrate, shares and errors are read from lines', () => {
  assert.equal(findHashrate('speed 10s/60s/15m 56.90 56.71 n/a TH/s'), 56.9e12);
  assert.equal(findHashrate('Total: 1.5 MH/s'), 1.5e6);
  assert.equal(findHashrate('speed n/a n/a n/a H/s'), null);
  assert.equal(parseLine('\u001b[32mGPU#1 RTX 3060: 28.4 TH/s\u001b[0m').gpuHashrate.index, 1);
  const st = new OutputStats();
  ['GPU#0: 28 TH/s', 'GPU#1: 30 TH/s', 'accepted(3/1) diff 0.5'].forEach((l) => st.feed(l));
  assert.equal(st.total(), 58e12);
  assert.deepEqual([st.accepted, st.rejected, st.connected], [3, 1, true]);
  st.feed('speed 10s/60s/15m 57 56 n/a TH/s');
  assert.equal(st.total(), 57e12);
  assert.ok(parseLine('connection failed: timeout').errorLine);
  assert.equal(parseLine('   '), null);
});

// ------------------------------------------------------------ benchmark
test('benchmark: dips are measured against the usual GPU use', () => {
  const steady = bench.summarizeStep([98, 97, 98, 99, 98], [50e12, 52e12]);
  assert.equal(steady.steady, true);
  assert.equal(steady.dips, 0);
  assert.equal(steady.hashrate, 51e12);
  const partial = bench.summarizeStep([100, 100, 80, 100, 25, 25, 100, 100], []);
  assert.equal(partial.usualGpu, 100);
  assert.equal(partial.deepestDip, 75);
  assert.equal(partial.dips, 2);
  assert.equal(partial.steady, false);
  const zero = bench.summarizeStep([99, 0, 99, 99], []);
  assert.equal(Math.round(zero.deepestDip), 100);
  assert.equal(bench.summarizeStep([], []).steady, false);
});

test('benchmark: picks the fastest steady intensity, not simply the fastest', () => {
  const step = (intensity, gpu, hash, extra) => bench.summarizeStep(gpu, [hash], { intensity, ...extra });
  const steps = [
    step(2, [98, 98, 98], 40e12),
    step(3, [98, 97, 98], 50e12),
    step(4, [99, 40, 99, 0, 99], 58e12),
    step(5, [], 0, { exited: true }),
  ];
  assert.equal(steps[bench.pickBest(steps)].intensity, 3);
  // Nothing steady: best balance of speed and time spent dipped.
  const rough = [step(4, [100, 100, 100, 80], 50e12), step(5, [100, 0, 0, 100, 100], 55e12)];
  assert.equal(rough[bench.pickBest(rough)].intensity, 4);
  // Equal speed: the lower intensity wins.
  const tie = [step(3, [98, 98], 50e12), step(4, [98, 98], 50.2e12)];
  assert.equal(tie[bench.pickBest(tie)].intensity, 3);
  assert.equal(bench.pickBest([step(1, [], 0, { exited: true })]), -1);
  assert.deepEqual(bench.intensityList(1, 3, 0.5), [1, 1.5, 2, 2.5, 3]);
  assert.deepEqual(bench.intensityList(5, 1, 1), []);
});

test('benchmark: runs steps low to high and stops when WildRig refuses one', async () => {
  const listeners = new Set();
  const started = [];
  let say = null;
  const run = bench.runBenchmark({
    intensities: [1, 2, 3, 4],
    warmupMs: 1000, measureMs: 2000, cooldownMs: 0,
    wait: async () => { if (say) say(); for (const l of listeners) l({ minerRunning: true, minerGpu: 97 }); },
    onReading: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    onProgress: () => {},
    runStep: (intensity, onLine) => {
      started.push(intensity);
      let finish;
      const done = new Promise((r) => { finish = r; });
      if (intensity === 3) { onLine('error: invalid intensity'); finish({ code: 1, timedOut: false }); }
      else say = () => onLine(`speed ${intensity * 10} TH/s`);
      return { done, stop: async () => finish({ code: null, timedOut: true }) };
    },
  });
  const result = await run.promise;
  assert.deepEqual(started, [1, 2, 3]);
  assert.equal(result.steps[2].exited, true);
  assert.equal(result.steps[result.bestIndex].intensity, 2);
  assert.ok(result.steps[0].samples > 0);
  assert.equal(result.steps[1].hashrate, 20e12);
});

// -------------------------------------------------------------- wildrig
test('wildrig: version comparison', () => {
  assert.equal(wr.compareVersions('0.52.3', '0.52.3'), 0);
  assert.equal(wr.compareVersions('0.52.3', '0.52.10'), -1);
  assert.equal(wr.compareVersions('0.53.0', '0.52.10'), 1);
  assert.equal(wr.compareVersions('0.36.1b', '0.36.1'), 1);
  assert.equal(wr.compareVersions('v0.52.3', '0.52.3'), 0);
});

test('wildrig: only the official Windows zip is accepted', () => {
  const base = 'https://github.com/andru-kun/wildrig-multi/releases/download/0.52.3/';
  const release = { assets: [
    { name: 'wildrig-multi-linux-0.52.3.tar.gz', browser_download_url: base + 'l.tar.gz' },
    { name: 'wildrig-multi-windows-0.52.3.zip', size: 10, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: base + 'wildrig-multi-windows-0.52.3.zip' },
  ] };
  assert.equal(wr.pickWindowsAsset(release).sha256, 'a'.repeat(64));
  release.assets[1].browser_download_url = 'https://evil.example/wildrig-multi-windows.zip';
  assert.equal(wr.pickWindowsAsset(release), null);
  assert.equal(wr.pickWindowsAsset({}), null);
});

function fakeGitHub(zipBuffer, { version = '0.52.3', digest } = {}) {
  const url = `https://github.com/andru-kun/wildrig-multi/releases/download/${version}/wildrig-multi-windows-${version}.zip`;
  const calls = [];
  const fetchFn = async (u) => {
    calls.push(u);
    if (u.includes('api.github.com')) {
      return { ok: true, json: async () => ({ tag_name: version, assets: [{ name: `wildrig-multi-windows-${version}.zip`, size: zipBuffer.length, digest, browser_download_url: url }] }) };
    }
    return { ok: true, headers: { get: () => String(zipBuffer.length) }, body: (async function* () { yield zipBuffer; })() };
  };
  return { fetchFn, calls };
}
const zipWith = (files) => { const z = new AdmZip(); for (const [n, c] of Object.entries(files)) z.addFile(n, Buffer.from(c)); return z.toBuffer(); };
const sha = (b) => 'sha256:' + crypto.createHash('sha256').update(b).digest('hex');

test('wildrig: downloads, verifies the checksum, installs, and then reports up to date', async () => {
  const dir = tmp();
  const zip = zipWith({ 'wildrig-multi/wildrig.exe': 'exe', 'wildrig-multi/README.txt': 'hi' });
  const gh = fakeGitHub(zip, { digest: sha(zip) });
  const m = new wr.WildRigManager(dir, gh.fetchFn);
  const r = await m.ensureLatest();
  assert.equal(r.ok, true);
  assert.equal(r.updated, true);
  assert.equal(r.verified, true);
  assert.ok(fs.existsSync(r.exe));
  assert.ok(!fs.existsSync(path.join(dir, 'download.zip.part')));
  const again = await m.ensureLatest();
  assert.equal(again.updated, false);
  assert.match(again.message, /latest version/);
});

test('wildrig: a download that fails the checksum is discarded', async () => {
  const dir = tmp();
  const zip = zipWith({ 'wildrig.exe': 'exe' });
  const m = new wr.WildRigManager(dir, fakeGitHub(zip, { digest: 'sha256:' + '0'.repeat(64) }).fetchFn);
  const r = await m.ensureLatest();
  assert.equal(r.ok, false);
  assert.match(r.message, /checksum/);
  assert.equal(m.installed(), null);
});

test('wildrig: a newer version waits for approval unless allowed, and offline keeps the current one', async () => {
  const dir = tmp();
  const zip1 = zipWith({ 'wildrig.exe': 'one' });
  await new wr.WildRigManager(dir, fakeGitHub(zip1, { digest: sha(zip1) }).fetchFn).ensureLatest();
  const zip2 = zipWith({ 'wildrig.exe': 'two' });
  const newer = new wr.WildRigManager(dir, fakeGitHub(zip2, { version: '0.53.0', digest: sha(zip2) }).fetchFn);
  const asked = await newer.ensureLatest(() => {}, { allowUpdate: false });
  assert.equal(asked.updateAvailable, '0.53.0');
  assert.equal(asked.version, '0.52.3');
  const done = await newer.ensureLatest(() => {}, { allowUpdate: true });
  assert.equal(done.version, '0.53.0');
  assert.equal(fs.readFileSync(done.exe, 'utf8'), 'two');
  assert.ok(!fs.existsSync(path.join(dir, '0.52.3')), 'the old version is removed');
  const offline = await new wr.WildRigManager(dir, async () => { throw new Error('no network'); }).ensureLatest();
  assert.equal(offline.ok, true);
  assert.equal(offline.version, '0.53.0');
});

test('wildrig: a missing exe after install points at antivirus', async () => {
  const dir = tmp();
  const zip = zipWith({ 'readme.txt': 'no exe here' });
  const r = await new wr.WildRigManager(dir, fakeGitHub(zip, { digest: sha(zip) }).fetchFn).ensureLatest();
  assert.equal(r.ok, false);
  assert.equal(r.problem, 'antivirus');
});

test('wildrig: zip entries cannot escape the install folder', () => {
  const dir = tmp();
  const z = new AdmZip();
  z.addFile('ok.txt', Buffer.from('x'));
  const buf = z.toBuffer();
  // Rewrite the stored name to a path that climbs out of the folder.
  const evil = Buffer.from(buf.toString('latin1').replaceAll('ok.txt', '../a.x'), 'latin1');
  const file = path.join(dir, 'evil.zip');
  fs.writeFileSync(file, evil);
  const dest = path.join(dir, 'out');
  try { wr.extractZip(file, dest); } catch { /* refusing is fine */ }
  assert.ok(!fs.existsSync(path.join(dir, 'a.x')), 'nothing was written outside the folder');
});

// ---------------------------------------------------------------- probe
test('probe readings are normalised', () => {
  const r = parseReading('{"otherGpu":12.5,"minerGpu":null,"minerRunning":false,"gpus":{"name":"RTX 3060","temp":61,"util":99,"power":118.2,"fan":60},"controller":true}');
  assert.equal(r.otherGpu, 12.5);
  assert.equal(r.minerGpu, null);
  assert.equal(r.controller, true);
  assert.equal(r.gpus.length, 1, 'PowerShell turns a one-item list into an object');
  assert.equal(parseReading('not json'), null);
});

// ------------------------------------------------------------- defender
test('defender: outcomes are explained in plain words, never as a raw command', () => {
  const d = require('../src/main/defender');
  assert.equal(d.describe('add', { kind: 'ok', listed: true }).ok, true);
  assert.match(d.describe('add', { kind: 'declined' }).message, /declined/);
  assert.match(d.describe('add', { kind: 'error', text: 'Operation failed with the following error: 0x800106ba' }).message, /another antivirus/);
  const refused = d.describe('add', { kind: 'error', text: 'Access denied' });
  assert.match(refused.message, /Access denied/);
  assert.match(refused.message, /Windows Security/);
  assert.equal(d.describe('add', { kind: 'ok', listed: false }).ok, false);
  for (const o of [{ kind: 'failed', text: '' }, { kind: 'error', text: 'x' }, { kind: 'declined' }]) assert.ok(!/powershell|-Command|Start-Process/i.test(d.describe('add', o).message));
  const script = d.elevatedScript("C:\\Users\\O'Brien\\JAM\\wildrig", 'add', 'C:\\t\\r.txt');
  assert.match(script, /Add-MpPreference -ExclusionPath \$folder/);
  assert.match(script, /'C:\\Users\\O''Brien\\JAM\\wildrig'/);
  assert.ok(!/Set-MpPreference|DisableRealtime/i.test(script), 'only ever a folder exclusion');
});
