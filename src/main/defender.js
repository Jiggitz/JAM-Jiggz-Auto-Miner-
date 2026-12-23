'use strict';
// A legitimate, opt-in Windows Defender helper.
//
// Miners are frequently quarantined by antivirus even when the user installed
// them deliberately. The ONLY thing this does, and only when the user asks for
// it, is add a Defender *folder exclusion* for JAM's own WildRig folder, using
// Microsoft's documented Add-MpPreference cmdlet, behind a UAC prompt. It never
// disables Defender, never turns off real-time protection, never hides files,
// and never touches anything outside that one folder. The user can remove the
// exclusion again from the same screen. If Windows refuses, JAM says so and
// explains how to add the exclusion by hand; it does not try another route.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MANUAL = 'To add it yourself: open Windows Security, choose Virus & threat protection, Manage settings, then Add or remove exclusions, and add this folder.';

// PowerShell takes a whole script as base64 (UTF-16), which avoids every quoting problem.
const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');
const psString = (v) => `'${String(v).replace(/'/g, "''")}'`;

function run(script, timeout = 20000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encode(script)],
      { timeout, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

/** Is the given folder already excluded? Returns true/false/null (unknown). */
async function isExcluded(folder) {
  if (process.platform !== 'win32') return null;
  const target = path.resolve(folder).toLowerCase().replace(/\\+$/, '');
  const { code, stdout } = await run("$ErrorActionPreference='Stop'; try { (Get-MpPreference).ExclusionPath | ForEach-Object { [Console]::Out.WriteLine($_.ToLower().TrimEnd('\\')) } } catch { exit 1 }");
  if (code !== 0) return null;
  // Recent Windows versions only show the list to administrators and print "N/A: ...".
  if (/^\s*n\/a\b/im.test(stdout)) return null;
  return stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).includes(target);
}

/** The script that runs with admin rights. It writes what happened to a file we can read. */
function elevatedScript(folder, action, resultFile) {
  const cmdlet = action === 'remove' ? 'Remove-MpPreference' : 'Add-MpPreference';
  return [
    "$ErrorActionPreference = 'Stop'",
    `$folder = ${psString(folder)}`,
    'try {',
    `  ${cmdlet} -ExclusionPath $folder`,
    "  $listed = @((Get-MpPreference).ExclusionPath) -contains $folder",
    "  $result = 'ok ' + $listed",
    "} catch { $result = 'error ' + $_.Exception.Message }",
    `[System.IO.File]::WriteAllText(${psString(resultFile)}, $result)`,
  ].join('\n');
}

/** Turn the outcome into words for the person. */
function describe(action, outcome) {
  const adding = action !== 'remove';
  if (outcome.kind === 'ok') {
    if (adding && outcome.listed === false) return { ok: false, message: `Windows accepted the request, but the folder is not in Defender's exclusion list. Your PC may be managed by an organisation or another security program. ${MANUAL}` };
    return { ok: true, message: adding ? 'Added a Defender exclusion for the WildRig folder. Defender stays on everywhere else.' : 'Removed the Defender exclusion for the WildRig folder.' };
  }
  if (outcome.kind === 'declined') return { ok: false, message: 'Windows asked for permission and it was declined, so nothing was changed.' };
  if (outcome.kind === 'error') {
    const text = outcome.text || '';
    if (/800106ba|service.*(not|stopped)|not running/i.test(text)) {
      return { ok: false, message: 'Windows Defender is not running on this PC, usually because another antivirus program is in charge. Add the WildRig folder to that program\'s exclusions instead.' };
    }
    return { ok: false, message: `Windows Defender did not accept the change: ${text.trim() || 'no reason given'}. ${adding ? MANUAL : ''}`.trim() };
  }
  return { ok: false, message: `Windows could not run the step that needs administrator rights${outcome.text ? ` (${outcome.text.trim()})` : ''}. ${adding ? MANUAL : ''}`.trim() };
}

/**
 * Add or remove the exclusion, prompting for admin rights (UAC).
 * Returns { ok, message }.
 */
async function setExclusion(folder, action /* 'add' | 'remove' */) {
  if (process.platform !== 'win32') return { ok: false, message: 'This is only available on Windows.' };
  const full = path.resolve(folder);
  const resultFile = path.join(os.tmpdir(), `jam-defender-${process.pid}-${Date.now()}.txt`);
  const inner = encode(elevatedScript(full, action, resultFile));
  // -Verb RunAs is what shows the Windows permission prompt. No argument contains a space or a quote.
  const outer = [
    'try {',
    `  $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${inner}'`,
    '  exit 0',
    '} catch {',
    '  $n = $_.Exception.NativeErrorCode; if (-not $n -and $_.Exception.InnerException) { $n = $_.Exception.InnerException.NativeErrorCode }',
    '  if ($n -eq 1223) { exit 4 }', // ERROR_CANCELLED: the prompt was declined
    "  [Console]::Out.WriteLine('JAMERR ' + $_.Exception.Message); exit 3",
    '}',
  ].join('\n');
  const { code, stdout } = await run(outer, 180000);

  let outcome;
  let written = null;
  try { written = fs.readFileSync(resultFile, 'utf8').replace(/^\ufeff/, ''); } catch { /* the elevated step never wrote it */ }
  fs.rm(resultFile, { force: true }, () => {});
  if (written && written.startsWith('ok')) outcome = { kind: 'ok', listed: /true/i.test(written) };
  else if (written) outcome = { kind: 'error', text: written.replace(/^error\s*/, '') };
  else if (code === 4) outcome = { kind: 'declined' };
  else outcome = { kind: 'failed', text: (/JAMERR (.*)/.exec(stdout) || [])[1] || '' };
  return { ...describe(action, outcome), outcome: outcome.kind };
}

module.exports = { isExcluded, setExclusion, describe, elevatedScript, encode };
