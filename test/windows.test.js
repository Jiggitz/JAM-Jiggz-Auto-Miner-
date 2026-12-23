'use strict';
// These run the generated script for real, so they only run on Windows
// (GitHub's Windows build machine). They need the stand-in wildrig.exe:
//   go build -o test/fixtures/bin/wildrig.exe ./test/fixtures/fakewildrig
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const script = require('../src/main/script');
const { DEFAULTS } = require('../src/main/settings');
const { killTree, stopLeftoverMiner } = require('../src/main/miner');
const { parseReading } = require('../src/main/winprobe');

const fake = path.join(__dirname, 'fixtures', 'bin', 'wildrig.exe');
const skip = process.platform !== 'win32' ? 'Windows only' : !fs.existsSync(fake) ? 'stand-in wildrig.exe not built' : false;

function runScript(dirName, settings, codes, runs) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jam-bat-')), dirName);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(fake, path.join(dir, 'wildrig.exe'));
  const built = script.buildScript(settings, null, { restartDelaySeconds: 1 });
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  fs.writeFileSync(path.join(dir, script.BAT_NAME), built.bat, 'utf8');
  const log = path.join(dir, 'calls.jsonl');
  return new Promise((resolve, reject) => {
    // Started the same way JAM starts it, from another folder's point of view.
    const child = spawn('cmd.exe', ['/d', '/c', script.BAT_NAME], { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, JAM_FAKE_LOG: log, JAM_FAKE_CODES: codes.join(',') } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const started = Date.now();
    const timer = setInterval(async () => {
      const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      const enough = calls.length >= runs;
      if (enough || Date.now() - started > 90000) {
        clearInterval(timer);
        await killTree(child.pid);
        if (enough) resolve({ calls, out, dir }); else reject(new Error(`Only ${calls.length} runs. Output:\n${out}`));
      }
    }, 300);
  });
}

test('the script passes every value to WildRig exactly, whatever characters it holds', { skip, timeout: 120000 }, async () => {
  const settings = {
    ...DEFAULTS,
    worker: 'One',
    pass: 'p&ss |<>^ 50% %PATH% !x! (y)',
    custom: '--log-file "C:\\my logs\\" --note a&b --pct 100% & echo hacked > hacked.txt',
  };
  const expected = script.buildArgv(settings, null).argv;
  const { calls, out, dir } = await runScript('jam t&st %TEMP% (x)!', settings, [0, 0], 2);
  assert.deepEqual(calls[0], expected);
  assert.deepEqual(calls[1], expected, 'the restart passes the same values');
  assert.ok(!fs.existsSync(path.join(dir, 'hacked.txt')), 'custom text never runs as a command');
  assert.ok(!/^hacked/m.test(out));
});

test('the script restarts after exit codes 0, 1 and a crash code', { skip, timeout: 120000 }, async () => {
  const { calls, out } = await runScript('plain', { ...DEFAULTS }, [0, 1, 3221225477, 0], 4);
  assert.equal(calls.length >= 4, true);
  assert.match(out, /Miner stopped with code 0\./);
  assert.match(out, /Miner stopped with code 1\./);
  assert.match(out, /Miner stopped with code -1073741819\./);
});

test('the sensor probe prints a reading', { skip: process.platform !== 'win32' ? 'Windows only' : false, timeout: 120000 }, () => {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'resources', 'probe.ps1'), '-Once', '-MinerExe', 'C:\\nowhere\\wildrig.exe'], { encoding: 'utf8', timeout: 100000 });
  const reading = parseReading(out.trim().split(/\r?\n/).pop());
  assert.ok(reading, `not a reading: ${out}`);
  assert.equal(reading.minerRunning, false);
  assert.equal(reading.controller, false);
});

test('the PowerShell helpers have no syntax errors', { skip: process.platform !== 'win32' ? 'Windows only' : false, timeout: 60000 }, () => {
  for (const name of ['probe.ps1', 'screen-off.ps1']) {
    const file = path.join(__dirname, '..', 'resources', name);
    const cmd = `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' });
  }
});

test('a script left running by an earlier JAM is found and stopped', { skip, timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jam-left-'));
  fs.copyFileSync(fake, path.join(dir, 'wildrig.exe'));
  fs.writeFileSync(path.join(dir, script.BAT_NAME), script.buildScript(DEFAULTS).bat, 'utf8');
  const child = spawn('cmd.exe', ['/d', '/c', script.BAT_NAME], { cwd: dir, windowsHide: true, stdio: 'ignore', env: { ...process.env, JAM_FAKE_LOG: path.join(dir, 'l'), JAM_FAKE_CODES: '0' } });
  const exited = new Promise((r) => child.on('exit', r));
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await stopLeftoverMiner(), 1);
  await exited;
});

// GitHub's Windows machine runs as administrator, so the whole path can run there,
// against a throwaway folder that is removed from the list again afterwards.
test('the Defender folder exclusion can be added and removed', { skip: process.platform !== 'win32' || !process.env.CI ? 'CI on Windows only' : false, timeout: 300000 }, async (t) => {
  const defender = require('../src/main/defender');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jam def'ender "));
  const added = await defender.setExclusion(dir, 'add');
  t.diagnostic(`add: ${JSON.stringify(added)}`);
  if (added.outcome === 'error' && /another antivirus|not running/i.test(added.message)) { t.skip('Defender is not running on this machine'); return; }
  assert.equal(added.ok, true, added.message);
  assert.equal(await defender.isExcluded(dir), true);
  const removed = await defender.setExclusion(dir, 'remove');
  assert.equal(removed.ok, true, removed.message);
  assert.equal(await defender.isExcluded(dir), false);
});
