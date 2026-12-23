'use strict';
// JAM's own updates. On launch (and every few hours) JAM looks at its GitHub
// releases; a newer version is downloaded, checked and installed. Settings live
// in the per-user data folder and are not touched by an update.
//
// Safety: only a higher version number is accepted, and on Windows the download
// must carry a valid signature from JAM's publisher (set at build time) or it is
// refused. If GitHub can't be reached, JAM carries on with the installed version.
const { app } = require('electron');

let updater = null;
let hooks = null;
let downloaded = false;
let installing = false;

function set(phase, message, version) { if (hooks) hooks.onState({ phase, message, version: version || null }); }

async function installNow() {
  if (!updater || !downloaded || installing) return;
  installing = true;
  try {
    await hooks.beforeInstall();
    updater.quitAndInstall(true, true); // silent install, then start JAM again
  } catch (err) {
    installing = false;
    hooks.log(`Update could not be installed: ${err.message}`);
  }
}

function start(h) {
  hooks = h;
  if (!app.isPackaged || process.platform !== 'win32') return; // nothing to update in a dev run
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch (err) {
    h.log(`Update check unavailable: ${err.message}`);
    return;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.logger = null;

  updater.on('update-available', (info) => { set('downloading', `Downloading JAM ${info.version}...`, info.version); h.log(`JAM ${info.version} is available. Downloading it.`); });
  updater.on('update-not-available', () => { set('idle', `JAM ${app.getVersion()} is the latest version.`); h.log(`JAM ${app.getVersion()} is the latest version.`); });
  updater.on('error', (err) => { set('idle', ''); h.log(`JAM update check failed: ${String(err && err.message ? err.message : err).split('\n')[0]}`); });
  updater.on('update-downloaded', (info) => {
    downloaded = true;
    set('ready', `JAM ${info.version} is ready to install.`, info.version);
    h.log(`JAM ${info.version} downloaded and verified. Installing.`);
    tryInstall();
  });

  const tryInstall = () => {
    if (!downloaded || installing) return;
    if (hooks.canInstall()) installNow();
    else setTimeout(tryInstall, 60000);
  };
  const check = () => { if (!downloaded) updater.checkForUpdates().catch(() => {}); };
  check();
  setInterval(check, 6 * 3600 * 1000);
}

module.exports = { start, installNow };
