'use strict';
// Runs resources/probe.ps1 as one long-lived helper and emits its readings.
// The probe only reads system state; it never changes anything.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const path = require('path');

function resourceFile(name) {
  // Packaged: files from /resources sit in process.resourcesPath. Dev: the repo folder.
  if (process.resourcesPath && !/node_modules[\\/]electron/.test(process.resourcesPath)) {
    return path.join(process.resourcesPath, name);
  }
  return path.join(__dirname, '..', '..', 'resources', name);
}

/** Normalise one JSON line from the probe. Returns null when it isn't a reading. */
function parseReading(line) {
  let o;
  try { o = JSON.parse(line); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const gpus = Array.isArray(o.gpus) ? o.gpus : (o.gpus && typeof o.gpus === 'object' ? [o.gpus] : []);
  return {
    otherGpu: n(o.otherGpu),
    minerGpu: n(o.minerGpu),
    minerRunning: Boolean(o.minerRunning),
    controller: Boolean(o.controller),
    gpus: gpus.map((g) => ({ name: String(g.name || 'GPU'), temp: n(g.temp), util: n(g.util), power: n(g.power), fan: n(g.fan) })),
  };
}

class SensorProbe extends EventEmitter {
  constructor() {
    super();
    this.child = null;
    this.minerExe = '';
    this.intervalMs = 2000;
    this.stopped = true;
    this.restarts = 0;
  }

  /** Start (or restart with new arguments). */
  start(minerExe = '', intervalMs = 2000) {
    if (process.platform !== 'win32') return;
    if (this.child && minerExe === this.minerExe && intervalMs === this.intervalMs) return;
    this.stop();
    this.minerExe = minerExe;
    this.intervalMs = intervalMs;
    this.stopped = false;
    this.launch();
  }

  launch() {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resourceFile('probe.ps1'),
      '-IntervalMs', String(this.intervalMs)];
    if (this.minerExe) args.push('-MinerExe', this.minerExe);
    const child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.child = child;
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buffer += d;
      let i;
      while ((i = buffer.indexOf('\n')) !== -1) {
        const reading = parseReading(buffer.slice(0, i).trim());
        buffer = buffer.slice(i + 1);
        if (reading) { this.restarts = 0; this.emit('reading', reading); }
      }
    });
    child.on('error', () => {});
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      // Come back if it dies, but give up after repeated failures.
      if (!this.stopped && this.restarts < 5) {
        this.restarts += 1;
        setTimeout(() => { if (!this.stopped && !this.child) this.launch(); }, 5000);
      }
    });
  }

  stop() {
    this.stopped = true;
    const child = this.child;
    this.child = null;
    if (child) { try { child.kill(); } catch { /* already gone */ } }
  }
}

module.exports = { SensorProbe, parseReading, resourceFile };
