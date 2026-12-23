'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('../src/main/script');
const { DEFAULTS } = require('../src/main/settings');

const base = { ...DEFAULTS, intensity: '4' };
const line = (settings, known) => s.buildScript(settings, known).commandLine;

test('first-launch defaults produce the expected command', () => {
  const r = s.buildScript(DEFAULTS);
  assert.equal(r.ok, true);
  assert.equal(r.commandLine, '"%~dp0wildrig.exe" --algo "pearlhash" --url "pool.pearlhash.xyz:9000" --user "prl1pp2gm9jljrwtcd3wtqjm7e7aayru6avz3qrq5dyfzkk0geep2kd6s9s9n75"');
});

test('blank optional fields are left out, never written without a value', () => {
  const r = s.buildScript({ ...base, worker: '  ', pass: '', intensity: '' });
  assert.ok(!/--worker|--pass|--gpu-intensity/.test(r.commandLine));
  assert.match(s.buildScript({ ...base, worker: 'One', pass: 'x' }).commandLine, /--worker "One" --pass "x"/);
});

test('the script uses one restart path with ping, CRLF endings and no BOM', () => {
  const { bat } = s.buildScript(base, null, { restartDelaySeconds: 9 });
  assert.ok(!bat.startsWith('\ufeff'));
  assert.ok(!/[^\r]\n/.test(bat), 'every line ends with CRLF');
  assert.match(bat, /^@echo off\r\n/);
  assert.match(bat, /setlocal DisableDelayedExpansion/);
  assert.match(bat, /cd \/d "%~dp0"/);
  assert.match(bat, /ping -n 10 127\.0\.0\.1 >nul\r\ngoto loop/);
  assert.ok(!/timeout|ERRORLEVEL 1/i.test(bat));
  assert.equal(bat.split('\r\n').filter((l) => l.includes('wildrig.exe')).length, 1, 'miner call is on one line');
});

test('values are quoted, percent signs doubled, trailing backslashes doubled', () => {
  assert.equal(s.quoteValue('a b'), '"a b"');
  assert.equal(s.quoteValue('50%'), '"50%%"');
  assert.equal(s.quoteValue('%PATH%'), '"%%PATH%%"');
  assert.equal(s.quoteValue('C:\\dir\\'), '"C:\\dir\\\\"');
  assert.equal(s.quoteValue('C:\\dir\\file'), '"C:\\dir\\file"');
  assert.equal(s.quoteValue('a&b|c<d>e^f(g)!'), '"a&b|c<d>e^f(g)!"');
  assert.throws(() => s.quoteValue('a"b'));
  assert.throws(() => s.quoteValue('a\nb'));
});

test('quotes, line breaks and control characters in fields are rejected', () => {
  for (const bad of ['x"y', 'x\ny', 'x\u0007y']) {
    const r = s.buildScript({ ...base, pass: bad });
    assert.equal(r.ok, false);
    assert.equal(r.errors[0].field, 'pass');
    assert.equal(r.bat, '');
  }
});

test('required fields and field formats', () => {
  assert.deepEqual(s.validateFields({ ...base, algo: '', url: '', user: '' }).errors.map((e) => e.field), ['algo', 'url', 'user']);
  for (const url of ['pool.example', 'pool:0', 'pool:70000', 'http://', 'a b:1']) assert.equal(s.buildScript({ ...base, url }).ok, false, url);
  for (const url of ['pool.example:9000', 'stratum+tcp://pool.example:9000', '10.0.0.1:1', '[::1]:3333']) assert.equal(s.buildScript({ ...base, url }).ok, true, url);
  for (const intensity of ['4', '3.5', '4,*,3', '']) assert.equal(s.buildScript({ ...base, intensity }).ok, true, intensity);
  for (const intensity of ['high', '4,', '4 5', '-1']) assert.equal(s.buildScript({ ...base, intensity }).ok, false, intensity);
  assert.equal(s.validateFields({ ...base, worker: 'rig-1' }).warnings[0].field, 'worker');
  assert.equal(s.buildScript({ ...base, gpuList: '0,2' }).ok, true);
  assert.equal(s.buildScript({ ...base, gpuList: 'all' }).ok, false);
  assert.equal(s.buildScript({ ...base, tempLimit: '200' }).ok, false);
});

test('custom field is split, re-quoted and put last', () => {
  const r = s.buildScript({ ...base, custom: '--gpu-fan-speed 70   --log-file "C:\\my logs\\w.log" --gpu-core-clock 2500,*,2400 --gpu-core-offset -100' });
  assert.equal(r.ok, true);
  assert.ok(r.commandLine.endsWith('--gpu-intensity "4" --gpu-fan-speed "70" --log-file "C:\\my logs\\w.log" --gpu-core-clock "2500,*,2400" --gpu-core-offset "-100"'));
  assert.deepEqual(r.warnings, []);
});

test('shell characters in the custom field become plain text', () => {
  const c = line({ ...base, custom: '--log-file a.log & del /q *.* | more > x %TEMP%' });
  assert.ok(c.endsWith('--log-file "a.log" "&" "del" "/q" "*.*" "|" "more" ">" "x" "%%TEMP%%"'));
});

test('--option=value keeps its form and is quoted whole', () => {
  assert.ok(line({ ...base, custom: '--print-time=30' }).endsWith('"--print-time=30"'));
  assert.ok(line({ ...base, custom: '--log-file="C:\\a b\\x.log"' }).endsWith('"--log-file=C:\\a b\\x.log"'));
});

test('custom field problems are reported', () => {
  assert.match(s.buildScript({ ...base, custom: '--log-file "C:\\x' }).errors[0].message, /unclosed/);
  for (const opt of ['-h', '--help', '-V', '--version', '--print-devices', '--print-platforms']) {
    assert.equal(s.buildScript({ ...base, custom: opt }).ok, false, opt);
  }
  const w = (custom, known) => s.buildScript({ ...base, custom }, known).warnings.map((x) => x.message).join(' ');
  assert.match(w('--frobnicate 1'), /--frobnicate is not listed/);
  assert.match(w('-a x'), /already set by the Algorithm field/);
  assert.match(w('--url backup:1'), /already set by the Pool URL field/);
  assert.match(w('--benchmark'), /benchmark/);
  assert.equal(w('--pearlhash-kernel 2'), '');
  assert.match(w('--pearlhash-kernel 2', ['--algo', '--url']), /not listed/);
  assert.equal(w('--newopt 1', ['--newopt']), '');
});

test('help output is parsed into option names', () => {
  const help = '  -a, --algo ALGO                specify the algorithm\n      --watchdog-script FILE     file (can be used without --watchdog parameter)\n  -h, --help                     display this help and exit\n';
  assert.deepEqual(s.parseHelpOptions(help).sort(), ['--algo', '--help', '--watchdog', '--watchdog-script', '-a', '-h']);
});

test('argv for a direct run carries the same values unquoted', () => {
  const r = s.buildArgv({ ...base, pass: '50%', custom: '--log-file "C:\\my logs\\"' });
  assert.deepEqual(r.argv.slice(-6), ['--pass', '50%', '--gpu-intensity', '4', '--log-file', 'C:\\my logs\\']);
});

test('backup pool adds a second pool after the first', () => {
  const r = s.buildArgv({ ...base, backupUrl: 'b.example:1', backupUser: 'w2' });
  assert.deepEqual(r.argv.slice(-4), ['--url', 'b.example:1', '--user', 'w2']);
});

test('an over-long command is refused', () => {
  assert.equal(s.buildScript({ ...base, custom: 'x'.repeat(9000) }).ok, false);
});
