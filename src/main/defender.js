'use strict';
// A legitimate, opt-in Windows Defender helper.
//
// Miners are frequently quarantined by antivirus even when the user installed
// them deliberately. The ONLY thing this does, and only when the user asks for
// it, is add a Defender *folder exclusion* for JAM's own WildRig folder, using
// Microsoft's documented Add-MpPreference cmdlet, behind a UAC prompt. It never
// disables Defender, never turns off real-time protection, never hides files,
// and never touches anything outside that one folder. The user can remove the
// exclusion again from the same screen.
const { execFile } = require('child_process');
const path = require('path');

function scriptPath() {
  if (process.resourcesPath && !/node_modules[\\/]electron/.test(process.resourcesPath)) {
    return path.join(process.resourcesPath, 'defender-exclude.ps1');
  }
  return path.join(__dirname, '..', '..', 'resources', 'defender-exclude.ps1');
}

function run(args, options = {}) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
      { timeout: options.timeout || 20000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

/** Is the given folder already excluded? Returns true/false/null (unknown). */
async function isExcluded(folder) {
  if (process.platform !== 'win32') return null;
  const target = path.resolve(folder).toLowerCase().replace(/\\+$/, '');
  const { err, stdout } = await run([
    '-Command',
    "(Get-MpPreference).ExclusionPath | ForEach-Object { $_.ToLower().TrimEnd('\\') }",
  ]);
  if (err) return null;
  // Recent Windows versions only show the list to administrators and print "N/A: ...".
  if (/^\s*n\/a\b/im.test(stdout)) return null;
  return stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).includes(target);
}

/**
 * Add or remove the exclusion, prompting for admin rights (UAC).
 * Returns { ok, message }.
 */
async function setExclusion(folder, action /* 'add' | 'remove' */) {
  if (process.platform !== 'win32') return { ok: false, message: 'This is only available on Windows.' };
  const full = path.resolve(folder);
  const script = scriptPath();
  // Launch an elevated PowerShell that runs our script. -Verb RunAs triggers UAC.
  // The elevated child returns its exit code to us so we can report success.
  const ps = (v) => v.replace(/'/g, "''");
  // Start-Process does not quote list items, so pass one argument string with the paths quoted.
  const argString = `-NoProfile -ExecutionPolicy Bypass -File "${script}" -Action ${action} -Path "${full}"`;
  const inner = `$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '${ps(argString)}'; exit $p.ExitCode`;
  const { err, stderr } = await run(['-Command', inner], { timeout: 120000 });
  if (err) {
    if (/cancel/i.test(stderr)) {
      return { ok: false, message: 'Windows asked for permission and it was declined, so nothing was changed.' };
    }
    return { ok: false, message: `Couldn't change the Defender exclusion: ${stderr.trim() || err.message}` };
  }
  return {
    ok: true,
    message: action === 'add'
      ? 'Added a Defender exclusion for the WildRig folder. Defender stays on everywhere else.'
      : 'Removed the Defender exclusion for the WildRig folder.',
  };
}

module.exports = { isExcluded, setExclusion };
