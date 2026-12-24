# JAM · Jiggz Auto Miner

JAM is a Windows app that runs the [WildRig Multi](https://github.com/andru-kun/wildrig-multi) miner for you. Set it up once and leave it: it mines while you are away and pauses whenever you use the PC.

## What it does

- **Keeps WildRig up to date.** On every launch JAM checks WildRig's official GitHub releases, downloads the newest Windows build and checks it against the SHA-256 that GitHub publishes. New versions are installed with your approval, or automatically if you turn that on.
- **Simple form.** Algorithm, pool URL, wallet & login, worker name, pool password, intensity, and a custom field for any other WildRig option. More options hold GPU selection, a temperature limit and a backup pool.
- **Writes and runs the script.** JAM builds `jam-mine.bat` with a restart loop and runs it. Every value is quoted and checked so an entry can't break the script. The rules are in [docs/wildrig-script-rules.md](docs/wildrig-script-rules.md) and can be read inside the app.
- **Pauses while you use the PC.** Mouse, keyboard or controller input pauses mining at once. So does another program using more than 25% of the graphics card, which is how games and video are noticed. WildRig's own use is not counted, and windows or programs that are merely open don't count. Mining resumes after 1 idle minute. A background program that uses the card only in short bursts no longer keeps the PC marked as busy, so it won't hold mining paused once you are away. All of this is adjustable.
- **Lives in the tray.** The X and minimise buttons tuck JAM into the system tray, and mining continues. The tray menu has Pause, Automatic, Mine now and Quit.
- **WildRig output tab.** The miner's own output, live.
- **Live view tab.** Card temperature, load, power and fan (NVIDIA), share counts and restarts, plus your pool account from pearlhash.xyz for the wallet in the form: live TH/s, workers online, balance, pending rewards, credited over time and recent payments, with USD estimates. It also estimates what this PC has earned, in PRL and USD, since JAM was opened: the pool pays the wallet as a whole, so JAM gives this PC its share of each hour's reward by hashrate. The count starts from zero each time JAM opens.
- **Intensity Benchmark.** Tries each intensity from low to high and measures hashrate and how steady the graphics card's use stays. It recommends the fastest intensity without dips, and shows every result so you can pick another.
- **Test settings.** Runs WildRig for up to a minute to confirm the settings connect.
- **Schedule.** Optional hours in which JAM never mines.
- **Startup and power.** Start with Windows, start minimized in the tray and start mining automatically on every launch, keep the PC awake, and optionally turn the screen off when mining resumes.
- **Silent background mode.** With "Start with Windows", "Start minimized" and "Start mining automatically" all on, press Ctrl + Alt + H three times to make JAM vanish completely: no window, no taskbar button, no tray icon, while it keeps mining. Press Ctrl + Alt + H three times again, or reopen JAM, to bring it back. The choice is kept across restarts.
- **Updates itself.** On launch JAM checks this repository's releases and installs a newer signed version. Your settings are kept.

## First launch

The form comes filled in with:

| Field | Value |
| --- | --- |
| Algorithm | `pearlhash` |
| Pool URL | `pool.pearlhash.xyz:9000` |
| Wallet & login | `prl1pp2gm9jljrwtcd3wtqjm7e7aayru6avz3qrq5dyfzkk0geep2kd6s9s9n75` |
| Intensity | blank, which lets WildRig choose (auto) |

Change anything you like and press Save. Settings are kept in `%APPDATA%\JAM\settings.json`, and stay that way through app updates.

## Windows Defender

Antivirus programs often remove mining software even when you installed it on purpose. JAM does not hide from Defender or switch it off. On first launch it explains this and offers to ask Defender to trust the one folder WildRig is kept in. Windows asks for your permission, Defender stays on, and the rest of the PC is scanned as before. You can remove the exclusion in Settings.

## Install

Download `JAM-Setup-<version>.exe` from [Releases](https://github.com/Jiggitz/JAM-Jiggz-Auto-Miner-/releases) and run it.

## Build it yourself

Needs [Node.js](https://nodejs.org) 22 or newer.

```
npm ci
npm test
npm start        # run from source
npm run dist     # build dist\JAM-Setup-<version>.exe (unsigned)
```

Signed builds are made on a PC with Azure Artifact Signing set up. See [signing/README.md](signing/README.md).

### Releasing

1. Raise `version` in `package.json`.
2. Run `build-signed.bat`.
3. Create a GitHub release tagged `v<version>` and upload `JAM-Setup-<version>.exe`, `JAM-Setup-<version>.exe.blockmap` and `latest.yml` from `dist`.

Installed copies find the release on their next launch and update themselves.

## Good to know

- Card temperature, power and fan readings come from NVIDIA's `nvidia-smi`. Other cards show load only.
- Controller detection covers XInput controllers (Xbox pads, and most others through Steam or their drivers).
- The pool figures are read for pearlhash.xyz pools. With another pool the Live view shows this PC only.
- Pausing stops WildRig and resuming starts it again, because WildRig has no pause of its own.

## WildRig

WildRig Multi is separate software by its own developer, with its own licence and developer fee. JAM downloads it from the official releases and does not change it.
