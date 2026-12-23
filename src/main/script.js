'use strict';
// Builds the WildRig start script. Implements docs/wildrig-script-rules.md.
// Pure functions only, so every rule can be unit tested.

const BAT_NAME = 'jam-mine.bat';
const MAX_LINE = 8191;

// Options from the WildRig README (0.52.x). Used when `wildrig.exe --help`
// from the installed version can't be read.
const BASELINE_OPTIONS = [
  '-a', '--algo', '-o', '--url', '--proxy', '-O', '--userpass', '-u', '--user', '-p', '--pass',
  '-w', '--worker', '-r', '--retries', '-R', '--retry-pause', '--max-rejects', '--max-difficulty',
  '--send-stale', '--diff-factor', '--no-extranonce', '--protocol', '--watchdog', '--watchdog-script',
  '--strategy', '--split-job', '--opencl-platforms', '--force-eff-mode', '--progpow-kernel',
  '--pearlhash-kernel', '--no-dag-split', '--print-platforms', '--print-devices', '--no-adl',
  '--no-igcl', '--no-nvml', '--no-sysfs', '-d', '--gpu-list', '--gpu-threads', '--gpu-affinity',
  '-i', '--gpu-intensity', '--gpu-temp-limit', '--gpu-temp-resume', '--gpu-reset-oc',
  '--gpu-delay-oc', '--gpu-core-clock', '--gpu-core-offset', '--gpu-memory-clock',
  '--gpu-memory-offset', '--gpu-powerlimit', '--gpu-fan-speed', '--execute-at-start', '--execute',
  '--execute-wait', '--multiple-instance', '-l', '--log-file', '--no-color', '--print-time',
  '--print-debug', '--api-port', '--api-worker-id', '-h', '--help', '-V', '--version',
];

// Options that already have their own field in the form.
const FIELD_OPTIONS = {
  '-a': 'Algorithm', '--algo': 'Algorithm',
  '-o': 'Pool URL', '--url': 'Pool URL',
  '-u': 'Wallet & login', '--user': 'Wallet & login',
  '-O': 'Wallet & login / Pool password', '--userpass': 'Wallet & login / Pool password',
  '-w': 'Worker name', '--worker': 'Worker name',
  '-p': 'Pool password', '--pass': 'Pool password',
  '-i': 'Intensity', '--gpu-intensity': 'Intensity',
  '-d': 'GPUs to use', '--gpu-list': 'GPUs to use',
  '--gpu-temp-limit': 'Temperature limit',
};

// These print something and exit, so the restart loop would spin forever.
const BLOCKED_OPTIONS = new Set(['-h', '--help', '-V', '--version', '--print-platforms', '--print-devices']);

const OPTION_NAME = /^--?[A-Za-z][A-Za-z0-9-]*$/;

function isOptionToken(token) {
  // "-100" or "-0.5" is a negative number (a value), not an option.
  return token.startsWith('-') && !/^-\.?\d/.test(token) && token !== '-' && token !== '--';
}

/** Reasons a value can't be written safely. Returns a message or null. */
function valueProblem(value) {
  if (value.includes('"')) return 'contains a double quote (")';
  if (/[\r\n]/.test(value)) return 'contains a line break';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'contains a control character';
  return null;
}

/** Quote one value for a .bat file. Throws on values that can never be safe. */
function quoteValue(value) {
  const v = String(value);
  const problem = valueProblem(v);
  if (problem) throw new Error(`Value ${problem}`);
  let out = v.replace(/%/g, '%%');
  // Trailing backslashes would escape the closing quote, so double them.
  out = out.replace(/\\+$/, (m) => m + m);
  return `"${out}"`;
}

/**
 * Split the custom field into arguments, respecting double quotes.
 * Returns { tokens: [{text, quoted}], error }. `quoted` means the token began with a quote.
 */
function tokenizeCustom(input) {
  const s = String(input || '');
  if (/[\r\n]/.test(s)) return { tokens: [], error: 'Custom options must be on one line.' };
  const tokens = [];
  let cur = '';
  let inQuote = false;
  let has = false;
  let quoted = false;
  for (const ch of s) {
    if (ch === '"') {
      // Only a token that starts with a quote is treated as a plain value.
      if (!has) quoted = true;
      inQuote = !inQuote;
      has = true;
    } else if (!inQuote && /\s/.test(ch)) {
      if (has) tokens.push({ text: cur, quoted });
      cur = '';
      has = false;
      quoted = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (inQuote) return { tokens: [], error: 'Custom options have an unclosed double quote (").' };
  if (has) tokens.push({ text: cur, quoted });
  return { tokens, error: null };
}

/** Pull option names out of `wildrig.exe --help` output. */
function parseHelpOptions(helpText) {
  const found = new Set();
  const re = /(?:^|[\s,(\[])(--[A-Za-z][A-Za-z0-9-]*|-[A-Za-z])(?=[\s,=)\]]|$)/gm;
  let m;
  while ((m = re.exec(String(helpText || '')))) found.add(m[1]);
  return [...found];
}

const clean = (v) => String(v == null ? '' : v).trim();

/** The options that come from form fields, in order. Blank values are left out later. */
function fieldArgs(settings) {
  const list = [
    ['--algo', settings.algo],
    ['--url', settings.url],
    ['--user', settings.user],
    ['--worker', settings.worker],
    ['--pass', settings.pass],
    ['--gpu-intensity', settings.intensity],
    ['--gpu-list', settings.gpuList],
    ['--gpu-temp-limit', settings.tempLimit],
  ];
  // Optional backup pool: a second --url/--user pair after the main one.
  if (clean(settings.backupUrl)) {
    list.push(['--url', settings.backupUrl], ['--user', clean(settings.backupUser) || settings.user]);
    if (clean(settings.pass)) list.push(['--pass', settings.pass]);
  }
  return list.map(([o, v]) => [o, clean(v)]).filter(([, v]) => v);
}

/** Check the form fields. Returns { errors, warnings } of { field, message }. */
function validateFields(settings) {
  const errors = [];
  const warnings = [];
  const fields = [
    ['algo', 'Algorithm', true],
    ['url', 'Pool URL', true],
    ['user', 'Wallet & login', true],
    ['worker', 'Worker name', false],
    ['pass', 'Pool password', false],
    ['intensity', 'Intensity', false],
    ['gpuList', 'GPUs to use', false],
    ['tempLimit', 'Temperature limit', false],
    ['backupUrl', 'Backup pool URL', false],
    ['backupUser', 'Backup pool wallet', false],
  ];
  for (const [key, label, required] of fields) {
    const v = clean(settings[key]);
    if (!v) {
      if (required) errors.push({ field: key, message: `${label} is required.` });
      continue;
    }
    const problem = valueProblem(v);
    if (problem) errors.push({ field: key, message: `${label} ${problem}, which can't be used in the script.` });
  }

  const algo = clean(settings.algo);
  if (algo && !/^[A-Za-z0-9_.-]+$/.test(algo)) {
    warnings.push({ field: 'algo', message: 'Algorithm names are normally letters, numbers and dashes only.' });
  }

  for (const [key, label] of [['url', 'Pool URL'], ['backupUrl', 'Backup pool URL']]) {
    const url = clean(settings[key]);
    if (!url || valueProblem(url)) continue;
    const m = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/)?(\[[0-9A-Fa-f:.]+\]|[^\s:/]+):(\d{1,5})$/.exec(url);
    if (!m) {
      errors.push({ field: key, message: `${label} must look like host:port, for example pool.pearlhash.xyz:9000.` });
    } else if (Number(m[2]) < 1 || Number(m[2]) > 65535) {
      errors.push({ field: key, message: `${label}: the port must be between 1 and 65535.` });
    }
  }

  const gpuList = clean(settings.gpuList);
  if (gpuList && !/^\d+(?:,\d+)*$/.test(gpuList)) {
    errors.push({ field: 'gpuList', message: 'GPUs to use must be GPU numbers separated by commas, for example 0,1. Leave it blank for all.' });
  }
  const tempLimit = clean(settings.tempLimit);
  if (tempLimit && !(/^\d{2,3}$/.test(tempLimit) && Number(tempLimit) >= 40 && Number(tempLimit) <= 110)) {
    errors.push({ field: 'tempLimit', message: 'Temperature limit must be a number of degrees between 40 and 110. Leave it blank for WildRig\'s default (85).' });
  }

  const user = clean(settings.user);
  if (user && /\s/.test(user)) {
    warnings.push({ field: 'user', message: 'Wallet & login contains a space. Check it was pasted correctly.' });
  }

  const worker = clean(settings.worker);
  if (worker && !/^[A-Za-z0-9]+$/.test(worker)) {
    warnings.push({ field: 'worker', message: 'Letters and numbers are safest for worker names. Some pools reject other characters.' });
  }

  const intensity = clean(settings.intensity);
  if (intensity && !/^(?:\d+(?:\.\d+)?|\*)(?:,(?:\d+(?:\.\d+)?|\*))*$/.test(intensity)) {
    errors.push({ field: 'intensity', message: 'Intensity must be a number, or a comma list with one value per GPU (for example 4,*,3). Leave it blank for auto.' });
  }
  return { errors, warnings };
}

/**
 * Check and rewrite the custom field. Returns { args, errors, warnings }.
 * `args` are ready to append to the command line.
 */
function processCustom(input, knownOptions, fieldsUsed = new Set()) {
  const errors = [];
  const warnings = [];
  const args = [];
  const { tokens, error } = tokenizeCustom(input);
  if (error) return { args, errors: [{ field: 'custom', message: error }], warnings };
  const known = new Set(knownOptions && knownOptions.length ? knownOptions : BASELINE_OPTIONS);
  const seenWarn = new Set();
  const warnOnce = (message) => {
    if (!seenWarn.has(message)) { seenWarn.add(message); warnings.push({ field: 'custom', message }); }
  };

  for (const { text, quoted } of tokens) {
    const problem = valueProblem(text);
    if (problem) { errors.push({ field: 'custom', message: `A custom option ${problem}.` }); continue; }

    if (!quoted && isOptionToken(text)) {
      const eq = text.indexOf('=');
      const name = eq === -1 ? text : text.slice(0, eq);
      if (!OPTION_NAME.test(name)) {
        errors.push({ field: 'custom', message: `"${text}" is not a valid option name.` });
        continue;
      }
      if (BLOCKED_OPTIONS.has(name)) {
        errors.push({ field: 'custom', message: `${name} makes WildRig print and exit, so the miner would restart forever. Remove it.` });
        continue;
      }
      const fieldInUse = !['-d', '--gpu-list', '--gpu-temp-limit'].includes(name) || fieldsUsed.has(name.replace(/^-d$/, '--gpu-list'));
      if (FIELD_OPTIONS[name] && fieldInUse) {
        warnOnce(`${name} is already set by the ${FIELD_OPTIONS[name]} field. WildRig will receive it twice.`);
      } else if (name.startsWith('--benchmark')) {
        warnOnce(`${name} runs a benchmark instead of mining.`);
      } else if (!known.has(name)) {
        warnOnce(`${name} is not listed by this WildRig version's --help. Check the spelling.`);
      }
      if (eq === -1) {
        args.push(name);
      } else {
        // --option=value: keep the form, but quote the whole argument.
        args.push(quoteValue(text));
      }
    } else {
      if (text === '' && !quoted) continue;
      args.push(quoteValue(text));
    }
  }
  return { args, errors, warnings };
}

/**
 * Build everything from the form values.
 * Returns { ok, errors, warnings, commandLine, bat }.
 */
function buildScript(settings, knownOptions, options = {}) {
  const delay = Math.min(120, Math.max(1, Math.round(Number(options.restartDelaySeconds) || 5)));
  const { errors, warnings } = validateFields(settings);
  const custom = processCustom(settings.custom, knownOptions, new Set(fieldArgs(settings).map(([o]) => o)));
  errors.push(...custom.errors);
  warnings.push(...custom.warnings);
  if (errors.length) return { ok: false, errors, warnings, commandLine: '', bat: '' };

  const parts = ['"%~dp0wildrig.exe"'];
  // Blank optional fields are left out entirely; an option is never written without a value.
  for (const [option, value] of fieldArgs(settings)) parts.push(option, quoteValue(value));
  parts.push(...custom.args);
  const commandLine = parts.join(' ');

  if (commandLine.length > MAX_LINE - 200) {
    errors.push({ field: 'custom', message: 'The command is too long for a Windows script. Shorten the custom options.' });
    return { ok: false, errors, warnings, commandLine, bat: '' };
  }

  const lines = [
    '@echo off',
    'rem Written by JAM. Edit the settings in JAM instead of this file; it is rewritten on every start.',
    'setlocal DisableDelayedExpansion',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    '',
    ':loop',
    commandLine,
    `echo Miner stopped with code %ERRORLEVEL%. Restarting in ${delay} seconds...`,
    // ping, not timeout: timeout fails at once when JAM runs the script in the background.
    `ping -n ${delay + 1} 127.0.0.1 >nul`,
    'goto loop',
    '',
  ];
  return { ok: true, errors, warnings, commandLine, bat: lines.join('\r\n') };
}

/** A readable one-line version of the command for the UI. */
function displayCommand(commandLine) {
  return commandLine.replace('"%~dp0wildrig.exe"', 'wildrig.exe').replace(/%%/g, '%');
}

/**
 * Raw custom-field arguments for a direct process spawn (no .bat quoting).
 * Same checks as processCustom, but values are kept literal for argv.
 */
function processCustomArgv(input, knownOptions, fieldsUsed) {
  const result = processCustom(input, knownOptions, fieldsUsed);
  if (result.errors.length) return { args: [], errors: result.errors, warnings: result.warnings };
  const { tokens } = tokenizeCustom(input);
  const args = [];
  for (const { text, quoted } of tokens) {
    if (text === '' && !quoted) continue;
    args.push(text);
  }
  return { args, errors: [], warnings: result.warnings };
}

/**
 * Build the argv array to run wildrig.exe directly (shell:false).
 * Returns { ok, errors, warnings, argv }.
 */
function buildArgv(settings, knownOptions) {
  const { errors, warnings } = validateFields(settings);
  const custom = processCustomArgv(settings.custom, knownOptions, new Set(fieldArgs(settings).map(([o]) => o)));
  errors.push(...custom.errors);
  warnings.push(...custom.warnings);
  if (errors.length) return { ok: false, errors, warnings, argv: [] };

  const argv = [];
  for (const [option, value] of fieldArgs(settings)) argv.push(option, value);
  argv.push(...custom.args);
  return { ok: true, errors, warnings, argv };
}

module.exports = {
  BAT_NAME, BASELINE_OPTIONS, FIELD_OPTIONS, BLOCKED_OPTIONS,
  quoteValue, tokenizeCustom, parseHelpOptions, validateFields, processCustom, processCustomArgv,
  buildScript, buildArgv, displayCommand, fieldArgs,
};
