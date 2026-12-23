'use strict';
// Keeps WildRig up to date from its official GitHub releases page:
//   https://github.com/andru-kun/wildrig-multi/releases
// Downloads are checked against the SHA-256 that GitHub publishes for the file.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const AdmZip = require('adm-zip');
const { parseHelpOptions } = require('./script');

const REPO = 'andru-kun/wildrig-multi';
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const EXE = 'wildrig.exe';

/** Compare versions like 0.52.3 or 0.36.1b. Returns -1, 0 or 1. */
function compareVersions(a, b) {
  const split = (v) => String(v || '').replace(/^v/i, '').split(/[.\-_]/).map((p) => {
    const m = /^(\d*)(.*)$/.exec(p);
    return [m[1] === '' ? -1 : Number(m[1]), m[2]];
  });
  const pa = split(a);
  const pb = split(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const [na, sa] = pa[i] || [0, ''];
    const [nb, sb] = pb[i] || [0, ''];
    if (na !== nb) return na < nb ? -1 : 1;
    if (sa !== sb) return sa < sb ? -1 : 1;
  }
  return 0;
}

/** Pick the Windows download out of a GitHub release. */
function pickWindowsAsset(release) {
  const assets = (release && Array.isArray(release.assets)) ? release.assets : [];
  const asset = assets.find((a) => /windows/i.test(a.name) && /\.zip$/i.test(a.name))
    || assets.find((a) => /win/i.test(a.name) && /\.zip$/i.test(a.name));
  if (!asset) return null;
  const m = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
  const url = String(asset.browser_download_url || '');
  // Only ever download from the official repository.
  if (!url.startsWith(`https://github.com/${REPO}/releases/download/`)) return null;
  return { name: asset.name, url, size: asset.size || 0, sha256: m ? m[1].toLowerCase() : null };
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => hash.update(d)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
  });
}

function findExe(dir, depth = 0) {
  if (depth > 3) return null;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  const hit = entries.find((e) => e.isFile() && e.name.toLowerCase() === EXE);
  if (hit) return path.join(dir, hit.name);
  for (const e of entries) {
    if (e.isDirectory()) {
      const r = findExe(path.join(dir, e.name), depth + 1);
      if (r) return r;
    }
  }
  return null;
}

/** Unpack a zip, refusing entries that would land outside the target folder. */
function extractZip(zipFile, destDir) {
  const zip = new AdmZip(zipFile);
  const root = path.resolve(destDir);
  for (const entry of zip.getEntries()) {
    const target = path.resolve(root, entry.entryName);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`The download contains an unsafe file path (${entry.entryName}).`);
    }
  }
  fs.mkdirSync(root, { recursive: true });
  zip.extractAllTo(root, true);
}

class WildRigManager {
  /**
   * @param {string} baseDir  folder to keep WildRig in
   * @param {function} fetchFn  fetch implementation
   */
  constructor(baseDir, fetchFn) {
    this.baseDir = baseDir;
    this.fetch = fetchFn;
    this.stateFile = path.join(baseDir, 'installed.json');
  }

  /** What is installed right now, or null. */
  installed() {
    try {
      const s = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      if (s && s.version && s.exe && fs.existsSync(s.exe)) return s;
      if (s && s.version) return { ...s, missing: true };
    } catch { /* nothing installed */ }
    return null;
  }

  async latestRelease() {
    const res = await this.fetch(LATEST_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'JAM-miner-app' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} when checking for the latest WildRig.`);
    const release = await res.json();
    const asset = pickWindowsAsset(release);
    if (!release.tag_name || !asset) throw new Error('The latest WildRig release has no Windows download.');
    return { version: String(release.tag_name), asset, notes: String(release.body || '').slice(0, 2000) };
  }

  async download(asset, destFile, onProgress) {
    const res = await this.fetch(asset.url, { headers: { 'User-Agent': 'JAM-miner-app' } });
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
    const total = Number(res.headers.get('content-length')) || asset.size || 0;
    const out = fs.createWriteStream(destFile);
    let done = 0;
    try {
      for await (const chunk of res.body) {
        done += chunk.length;
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        if (onProgress) onProgress(done, total);
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
  }

  /**
   * Make sure the newest WildRig is installed.
   * Never throws for network trouble when a working copy already exists.
   * Returns { ok, version, exe, dir, updated, verified, message, problem }.
   */
  async ensureLatest(report = () => {}, options = {}) {
    const allowUpdate = options.allowUpdate !== false;
    const current = this.installed();
    const usable = current && !current.missing ? current : null;
    let latest;
    report({ phase: 'checking', message: 'Checking for the latest WildRig...' });
    try {
      latest = await this.latestRelease();
    } catch (err) {
      if (usable) {
        return { ok: true, ...usable, updated: false, latestKnown: false, message: `Couldn't check for updates (${err.message}). Using WildRig ${usable.version}.` };
      }
      return { ok: false, problem: 'offline', message: `Couldn't reach GitHub to download WildRig. ${err.message}` };
    }

    if (usable && compareVersions(usable.version, latest.version) >= 0) {
      return { ok: true, ...usable, updated: false, latestKnown: true, message: `WildRig ${usable.version} is the latest version.` };
    }

    if (usable && !allowUpdate) {
      return { ok: true, ...usable, updated: false, latestKnown: true, updateAvailable: latest.version, message: `WildRig ${latest.version} is available. You have ${usable.version}.` };
    }

    const dir = path.join(this.baseDir, latest.version.replace(/[^A-Za-z0-9._-]/g, '_'));
    const zipFile = path.join(this.baseDir, 'download.zip.part');
    try {
      fs.mkdirSync(this.baseDir, { recursive: true });
      report({ phase: 'downloading', message: `Downloading WildRig ${latest.version}...`, done: 0, total: latest.asset.size });
      await this.download(latest.asset, zipFile, (done, total) => report({ phase: 'downloading', message: `Downloading WildRig ${latest.version}...`, done, total }));

      report({ phase: 'verifying', message: 'Verifying the download...' });
      const actual = await sha256File(zipFile);
      if (latest.asset.sha256 && actual !== latest.asset.sha256) {
        throw new Error('The download did not match the checksum published on GitHub, so it was discarded.');
      }

      report({ phase: 'installing', message: 'Unpacking WildRig...' });
      fs.rmSync(dir, { recursive: true, force: true });
      extractZip(zipFile, dir);
      const exe = findExe(dir);
      if (!exe) {
        const e = new Error('wildrig.exe was not found after unpacking. Antivirus software may have removed it.');
        e.problem = 'antivirus';
        throw e;
      }
      const state = { version: latest.version, exe, dir: path.dirname(exe), sha256: actual, verified: Boolean(latest.asset.sha256), installedAt: new Date().toISOString() };
      fs.writeFileSync(this.stateFile, JSON.stringify(state, null, 2));
      this.cleanup(dir);
      return {
        ok: true, ...state, updated: true, latestKnown: true,
        message: state.verified
          ? `WildRig ${latest.version} installed and verified.`
          : `WildRig ${latest.version} installed. GitHub published no checksum for it, so it could not be verified.`,
      };
    } catch (err) {
      if (usable) {
        return { ok: true, ...usable, updated: false, latestKnown: true, message: `WildRig ${latest.version} is available but the update failed: ${err.message} Using ${usable.version}.` };
      }
      return { ok: false, problem: err.problem || (current && current.missing ? 'antivirus' : 'failed'), message: err.message };
    } finally {
      fs.rmSync(zipFile, { force: true });
    }
  }

  /** Remove older versions, keeping the one in use. */
  cleanup(keepDir) {
    try {
      for (const e of fs.readdirSync(this.baseDir, { withFileTypes: true })) {
        const full = path.join(this.baseDir, e.name);
        if (e.isDirectory() && path.resolve(full) !== path.resolve(keepDir)) fs.rmSync(full, { recursive: true, force: true });
      }
    } catch { /* best effort */ }
  }

  /** Option names from the installed version's own --help, cached per version. */
  async knownOptions() {
    const cur = this.installed();
    if (!cur || cur.missing) return [];
    const cache = path.join(cur.dir, 'jam-help.txt');
    let text = '';
    // WildRig ships its help as help.txt; fall back to asking the program itself.
    for (const file of [path.join(cur.dir, 'help.txt'), cache]) {
      try { text = fs.readFileSync(file, 'utf8'); } catch { /* try the next */ }
      if (parseHelpOptions(text).length > 10) break;
      text = '';
    }
    if (!text) {
      text = await new Promise((resolve) => {
        execFile(cur.exe, ['--help'], { timeout: 15000, windowsHide: true, cwd: cur.dir }, (err, stdout, stderr) => resolve(`${stdout || ''}\n${stderr || ''}`));
      });
      if (parseHelpOptions(text).length > 10) {
        try { fs.writeFileSync(cache, text); } catch { /* ignore */ }
      }
    }
    const options = parseHelpOptions(text);
    return options.length > 10 ? options : [];
  }
}

module.exports = { WildRigManager, compareVersions, pickWindowsAsset, extractZip, findExe, sha256File, RELEASES_PAGE, REPO };
