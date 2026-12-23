'use strict';
// Runs the generated script (jam-mine.bat) and streams WildRig's output.
// Pausing means stopping the whole process tree; resuming starts the script again.
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { BAT_NAME } = require('./script');

/** Stop a process and everything it started. Only ever given pids JAM launched. */
function killTree(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve();
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      resolve();
    }
  });
}

/**
 * If JAM was closed abruptly, its script would keep mining on its own, with
 * nothing to pause it. Find that exact command line and stop it. A copy the user
 * started by hand (double-clicking the .bat) has a different command line.
 */
function stopLeftoverMiner() {
  if (process.platform !== 'win32') return Promise.resolve();
  const query = `Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { $_.CommandLine -match '/d /c "?${BAT_NAME.replace('.', '\\.')}"?\\s*$' } | ForEach-Object { $_.ProcessId }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, timeout: 20000 }, (_err, stdout) => {
      const pids = String(stdout || '').split(/\s+/).filter((p) => /^\d+$/.test(p));
      Promise.all(pids.map((p) => killTree(Number(p)))).then(() => resolve(pids.length));
    });
  });
}

/** Split a stream into lines, treating \r as a line end too (progress lines). */
function lineSplitter(onLine) {
  let buffer = '';
  return (chunk) => {
    buffer += chunk;
    const parts = buffer.split(/\r\n|\n|\r/);
    buffer = parts.pop();
    for (const p of parts) onLine(p);
  };
}

class Miner extends EventEmitter {
  constructor() {
    super();
    this.child = null;
    this.startedAt = null;
  }

  get running() { return Boolean(this.child); }

  /**
   * Write the script beside wildrig.exe and run it.
   * @param {string} dir  folder holding wildrig.exe
   * @param {string} bat  script text from buildScript()
   */
  start(dir, bat) {
    if (this.child) return;
    const file = path.join(dir, BAT_NAME);
    // UTF-8 without BOM, CRLF line endings (already in the text).
    fs.writeFileSync(file, bat, { encoding: 'utf8' });
    if (process.platform !== 'win32') {
      this.emit('line', 'Mining only runs on Windows. The script was written to ' + file);
      return;
    }
    // A fixed command with the folder as the working directory, so no path ever
    // has to be quoted on cmd's own command line.
    const child = spawn('cmd.exe', ['/d', '/c', BAT_NAME], { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    this.startedAt = Date.now();
    const onLine = lineSplitter((line) => this.emit('line', line));
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', onLine);
    child.stderr.on('data', onLine);
    child.on('error', (err) => this.emit('line', `Could not start the script: ${err.message}`));
    child.on('exit', (code) => {
      if (this.child === child) { this.child = null; this.startedAt = null; }
      this.emit('exit', code);
    });
    this.emit('start');
  }

  async stop() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    this.startedAt = null;
    await killTree(child.pid);
  }
}

/**
 * Run wildrig.exe once, directly, for a limited time (test run and benchmark).
 * Returns a handle: { done: Promise<{code, timedOut}>, stop() }.
 */
function runOnce(exe, argv, { cwd, timeoutMs, onLine }) {
  let child;
  let timer;
  let timedOut = false;
  const done = new Promise((resolve) => {
    try {
      child = spawn(exe, argv, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      onLine(`Could not start WildRig: ${err.message}`);
      return resolve({ code: null, timedOut: false, failed: true });
    }
    const split = lineSplitter(onLine);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', split);
    child.stderr.on('data', split);
    child.on('error', (err) => { onLine(`Could not start WildRig: ${err.message}`); clearTimeout(timer); resolve({ code: null, timedOut, failed: true }); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, timedOut }); });
    if (timeoutMs) timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
  });
  return { done, stop: () => { timedOut = true; return child ? killTree(child.pid) : Promise.resolve(); }, get pid() { return child && child.pid; } };
}

module.exports = { Miner, runOnce, killTree, lineSplitter, stopLeftoverMiner };
