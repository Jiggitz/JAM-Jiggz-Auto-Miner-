# WildRig script rules for JAM

Status: from the WildRig README (master, read 2026-12-22) and standard Windows cmd/argument rules.
Not yet run on Windows; the build must test it there. "Unverified" items are marked.

## Template
```bat
@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"

:loop
"%~dp0wildrig.exe" --algo "ALGO" --url "HOST:PORT" --user "WALLET" --worker "WORKER" --pass "PASSWORD" --gpu-intensity "N" CUSTOM
echo Miner stopped with code %ERRORLEVEL%. Restarting in 5 seconds...
ping -n 6 127.0.0.1 >nul
goto loop
```
The .bat sits beside wildrig.exe. Keep the miner call on one line (no ^ continuations), under 8,191 characters.

## Changes from Rob's original script, and why
- One restart path. `if ERRORLEVEL 1` means "1 or higher"; Windows crash codes are usually negative, so it misses them. Both original branches restarted anyway.
- `ping` instead of `timeout`. `timeout` exits at once with "Input redirection is not supported" when stdin is redirected, as when an app runs the script in the background. That would give a restart loop with no pause.
- `cd /d "%~dp0"` and a full exe path, so it works from any start folder.

## Writing values
1. Trim. Reject line breaks, control characters and `"`.
2. Leave out the whole option when an optional field (worker, password, intensity) is blank. Never write an option with no value.
3. Wrap every value in double quotes. This makes spaces and & | < > ^ ( ) safe.
4. Double every `%` to `%%`.
5. Double any backslashes at the end of a value, or they escape the closing quote.
6. Save as UTF-8 without BOM, CRLF line endings.

## Custom field
- Never paste it in raw. Split into arguments (respecting quotes), then rewrite each value by the rules above. Put it last.
- Unquoted & | < > are then plain text, so they can't run a second command.
- Report unbalanced quotes before starting.
- Check option names against `wildrig.exe --help` from the installed version, since options change between releases. Unknown name: warn, naming it.
- Warn when it repeats an option that has its own field, short forms included: -a --algo, -o --url, -u --user, -O --userpass, -w --worker, -p --pass, -i --gpu-intensity. Repeated --url may be how backup pools are set (unverified), so warn, don't block.
- Block options that print and exit, as they would restart forever: -h --help, -V --version, --print-platforms, --print-devices. Warn on --benchmark*.
- Per-GPU values use commas, `*` skips a GPU, e.g. `--gpu-core-clock "2500,*,2400"`. No spaces.

## Field checks
- Algorithm, URL and wallet are required.
- URL: host:port, port 1-65535, optional scheme:// prefix (accepted schemes unverified).
- Worker: letters and numbers are safest; Kryptex's Pearl guide requires that. The README says --worker is "progpow variants only", but Rob confirms it works with pearlhash.
- Intensity: a number, or a comma list per GPU. Blank means auto.

## Limit
Correct formatting can't prevent failures from a wrong wallet, a pool that is down, a value WildRig rejects, or drivers. Show WildRig's own output so those are visible.

## Tests to include
Values with spaces, & | < > ^ % ! and trailing backslash; blank optionals; install path with spaces, & and %; custom field with quotes, unknown option, unbalanced quote; restart after exit codes 0, 1 and negative.
