# JAM sensor probe. Stays running and prints one JSON line per interval.
# Read-only: it reports readings, it changes nothing on the system.
#   -MinerExe    full path of JAM's own wildrig.exe, so its GPU use is reported separately
#   -IntervalMs  time between readings
#   -Once        print one reading and exit (used by tests)
param(
  [string]$MinerExe = '',
  [int]$IntervalMs = 2000,
  [switch]$Once
)

$ErrorActionPreference = 'SilentlyContinue'
$nvidiaSmi = (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue).Source
if (-not $nvidiaSmi) {
  $candidate = Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'
  if (Test-Path $candidate) { $nvidiaSmi = $candidate }
}

# Controllers (XInput: Xbox-style pads, and most others through Steam or their drivers).
$xinputReady = $false
try {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class JamPad {
  [StructLayout(LayoutKind.Sequential)] public struct GAMEPAD { public ushort Buttons; public byte LT; public byte RT; public short LX; public short LY; public short RX; public short RY; }
  [StructLayout(LayoutKind.Sequential)] public struct STATE { public uint Packet; public GAMEPAD Pad; }
  [DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")] static extern uint GetState(uint index, out STATE state);
  // True when any connected pad has a button held, a trigger pulled or a stick pushed.
  public static bool InUse() {
    for (uint i = 0; i < 4; i++) {
      STATE s;
      if (GetState(i, out s) != 0) continue;
      if (s.Pad.Buttons != 0 || s.Pad.LT > 40 || s.Pad.RT > 40) return true;
      if (Math.Abs((int)s.Pad.LX) > 12000 || Math.Abs((int)s.Pad.LY) > 12000 || Math.Abs((int)s.Pad.RX) > 12000 || Math.Abs((int)s.Pad.RY) > 12000) return true;
    }
    return false;
  }
}
"@
  [void][JamPad]::InUse()
  $xinputReady = $true
} catch {}
$script:padUsed = $false

function Read-Sensors {
  $out = [ordered]@{
    otherGpu     = $null    # busiest other program's GPU use, 0-100
    minerGpu     = $null    # our WildRig's GPU use, 0-100
    minerRunning = $false   # is our wildrig.exe alive
    gpus         = @()      # per card: name, temp, util, power, fan (NVIDIA only)
    controller   = $script:padUsed   # a controller was used since the last reading
  }
  $script:padUsed = $false

  # Which processes are our miner.
  $minerPids = @()
  if ($MinerExe) {
    Get-Process -Name wildrig -ErrorAction SilentlyContinue | ForEach-Object {
      if ($_.Path -and ($_.Path -ieq $MinerExe)) { $minerPids += $_.Id }
    }
  }
  $out.minerRunning = ($minerPids.Count -gt 0)

  # GPU use per process. Engine names look like "pid_1234_luid_..._engtype_3D".
  # Per process, add up each engine type and keep the busiest type.
  try {
    $rows = Get-CimInstance -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction Stop
    $byKey = @{}
    foreach ($r in $rows) {
      if ($r.Name -match 'pid_(\d+).*engtype_(.+)$') {
        $key = "$($Matches[1])|$($Matches[2])"
        if (-not $byKey.ContainsKey($key)) { $byKey[$key] = 0.0 }
        $byKey[$key] += [double]$r.UtilizationPercentage
      }
    }
    $other = 0.0; $own = 0.0
    foreach ($kv in $byKey.GetEnumerator()) {
      $procId = [int]($kv.Key.Split('|')[0])
      if ($minerPids -contains $procId) { if ($kv.Value -gt $own) { $own = $kv.Value } }
      elseif ($kv.Value -gt $other) { $other = $kv.Value }
    }
    $out.otherGpu = [Math]::Round([Math]::Min(100.0, $other), 1)
    if ($out.minerRunning) { $out.minerGpu = [Math]::Round([Math]::Min(100.0, $own), 1) }
  } catch {}

  # Card temperature, load, power and fan from NVIDIA's own tool, when present.
  if ($nvidiaSmi) {
    try {
      $lines = & $nvidiaSmi '--query-gpu=name,temperature.gpu,utilization.gpu,power.draw,fan.speed' '--format=csv,noheader,nounits' 2>$null
      $list = @()
      foreach ($line in $lines) {
        $p = $line.Split(',') | ForEach-Object { $_.Trim() }
        if ($p.Count -ge 5) {
          $num = { param($v) $n = 0.0; if ([double]::TryParse($v, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$n)) { $n } else { $null } }
          $list += [ordered]@{ name = $p[0]; temp = (& $num $p[1]); util = (& $num $p[2]); power = (& $num $p[3]); fan = (& $num $p[4]) }
        }
      }
      $out.gpus = $list
    } catch {}
  }
  return $out
}

while ($true) {
  $reading = Read-Sensors
  [Console]::Out.WriteLine(($reading | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
  if ($Once) { break }
  # Wait for the next reading in short slices, watching the controllers meanwhile.
  $waited = 0
  while ($waited -lt $IntervalMs) {
    Start-Sleep -Milliseconds 100
    $waited += 100
    if ($xinputReady -and -not $script:padUsed) { try { if ([JamPad]::InUse()) { $script:padUsed = $true } } catch {} }
  }
}
