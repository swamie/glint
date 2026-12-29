# Measures what the screen capture costs on this PC, one ffmpeg command line at a time.
#
#   powershell -ExecutionPolicy Bypass -File tools\capture-bench.ps1
param(
    [string]$Ffmpeg = "",
    [int]$Secs = 10,
    [int]$Monitor = 0,
    [int]$Width = 2560,
    [int]$Height = 1440,
    [int]$Hz = 280,
    [int]$Fps = 120,
    [int]$Mbps = 50,
    [string]$Out = "",
    [string]$Only = "",
    # A game is on screen: it is the moving picture, no test pattern is put over it.
    [switch]$InGame,
    [switch]$NoPattern
)
$ErrorActionPreference = "Stop"
if (-not $Out) { $Out = Join-Path $env:APPDATA "Glint\capture-bench.json" }
$ErrFile = [System.IO.Path]::ChangeExtension($Out, ".error.txt")
Remove-Item $ErrFile -ErrorAction SilentlyContinue
trap {
    ($_ | Out-String) + ($_.ScriptStackTrace | Out-String) | Set-Content -Encoding UTF8 $ErrFile
    Write-Host "capture-bench failed: $_" -ForegroundColor Red
    Write-Host "details: $ErrFile"
    break
}

if (-not $Ffmpeg) {
    $Ffmpeg = (Get-Command ffmpeg -CommandType Application | Select-Object -First 1).Source
}
# A Scoop shim starts the real ffmpeg as a child: measure the real one.
if ($Ffmpeg -match '\\scoop\\shims\\') {
    $real = Join-Path $env:USERPROFILE "scoop\apps\ffmpeg\current\bin\ffmpeg.exe"
    if (Test-Path $real) { $Ffmpeg = $real }
}
$Ffplay = Join-Path (Split-Path $Ffmpeg) "ffplay.exe"
$tmp = Join-Path $env:TEMP "glint-capture-bench"
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

function Quote-Args([string[]]$list) {
    ($list | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join " "
}

function Start-Hidden([string]$exe, [string[]]$list, [hashtable]$vars = @{}) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.Arguments = Quote-Args $list
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.WorkingDirectory = $tmp
    foreach ($k in $vars.Keys) { $psi.EnvironmentVariables[$k] = $vars[$k] }
    [System.Diagnostics.Process]::Start($psi)
}

function Sample-Gpu([int[]]$ffPids, [int[]]$dwmPids) {
    $r = @{ ffmpeg = @{}; dwm = @{}; all = @{} }
    $c = Get-Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction SilentlyContinue
    if (-not $c) { return $null }
    foreach ($s in $c.CounterSamples) {
        if ($s.InstanceName -notmatch 'pid_(\d+)_.*engtype_(\w+)') { continue }
        $procId = [int]$Matches[1]; $eng = $Matches[2]; $v = [double]$s.CookedValue
        $r.all[$eng] = [double]$r.all[$eng] + $v
        if ($ffPids -contains $procId) { $r.ffmpeg[$eng] = [double]$r.ffmpeg[$eng] + $v }
        if ($dwmPids -contains $procId) { $r.dwm[$eng] = [double]$r.dwm[$eng] + $v }
    }
    $r
}

function Average-Gpu($samples) {
    $o = @{}
    foreach ($who in "ffmpeg", "dwm", "all") {
        $o[$who] = @{}
        $engs = $samples | ForEach-Object { $_[$who].Keys } | Sort-Object -Unique
        foreach ($e in $engs) {
            $sum = 0.0
            foreach ($s in $samples) { $sum += [double]$s[$who][$e] }
            $avg = [math]::Round($sum / [math]::Max(1, $samples.Count), 1)
            if ($avg -ge 0.1) { $o[$who][$e] = $avg }
        }
    }
    $o
}

$smi = Get-Command nvidia-smi -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1

function Run-Variant([string]$name, [string]$what, [string[]]$ffArgs) {
    $progress = "$name.progress"
    Remove-Item (Join-Path $tmp $progress), (Join-Path $tmp "$name.log"), (Join-Path $tmp "$name.smi") -ErrorAction SilentlyContinue
    $smiProc = $null
    if ($smi) {
        $smiProc = Start-Process -FilePath $smi.Source -ArgumentList "--query-gpu=utilization.gpu,utilization.encoder,power.draw --format=csv,noheader,nounits -lms 500" -RedirectStandardOutput (Join-Path $tmp "$name.smi") -WindowStyle Hidden -PassThru
    }
    $ffPids = @(); $samples = @()
    if ($ffArgs) {
        $all = @("-hide_banner", "-nostats", "-nostdin", "-progress", $progress) + $ffArgs + @("-t", "$Secs", "-f", "mpegts", "-y", "NUL")
        $p = Start-Hidden $Ffmpeg $all @{ FFREPORT = "file=$name.log:level=24" }
        try { $p.PriorityClass = "AboveNormal" } catch {}
        $ffPids = @($p.Id)
    }
    $dwmPids = @(Get-Process dwm -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    $t0 = Get-Date
    while ($true) {
        $s = Sample-Gpu $ffPids $dwmPids
        $age = ((Get-Date) - $t0).TotalSeconds
        if ($s -and $age -gt 3) { $samples += $s }
        if ($ffArgs) { if ($p.HasExited) { break } } elseif ($age -ge $Secs) { break }
        if ($age -gt $Secs + 20) { try { $p.Kill() } catch {}; break }
    }
    $row = [ordered]@{ name = $name; what = $what }
    if ($ffArgs) {
        $p.WaitForExit()
        $wall = ($p.ExitTime - $p.StartTime).TotalSeconds
        $cpu = $p.TotalProcessorTime.TotalSeconds
        $frames = 0
        if (Test-Path (Join-Path $tmp $progress)) {
            $m = Select-String -Path (Join-Path $tmp $progress) -Pattern '^frame=\s*(\d+)' | Select-Object -Last 1
            if ($m) { $frames = [int]$m.Matches[0].Groups[1].Value }
        }
        $log = ""
        if (Test-Path (Join-Path $tmp "$name.log")) { $log = (Get-Content (Join-Path $tmp "$name.log") | Select-Object -Skip 2 | Select-Object -Last 6) -join " | " }
        $row.exit = $p.ExitCode
        $row.frames = $frames
        $row.fps = [math]::Round($frames / $Secs, 1)
        $row.cpu_pct_of_one_core = [math]::Round($cpu / [math]::Max(0.1, $wall) * 100, 1)
        $row.ffmpeg_said = $log
        $row.command = Quote-Args $ffArgs
    }
    if ($smiProc) {
        try { $smiProc.Kill() } catch {}
        Start-Sleep -Milliseconds 200
        $lines = @(Get-Content (Join-Path $tmp "$name.smi") -ErrorAction SilentlyContinue | Select-Object -Skip 6)
        $u = 0.0; $e = 0.0; $w = 0.0; $n = 0
        foreach ($l in $lines) {
            $f = $l -split ','
            if ($f.Count -ge 3) { $u += [double]$f[0]; $e += [double]$f[1]; $w += [double]$f[2]; $n++ }
        }
        if ($n -gt 0) {
            $row.card_busy_pct = [math]::Round($u / $n, 1)
            $row.card_encoder_pct = [math]::Round($e / $n, 1)
            $row.card_watts = [math]::Round($w / $n, 1)
        }
    }
    $row.gpu = Average-Gpu $samples
    $row
}

$select = "select='if(gte(t,ld(0)),st(0,max(ld(0),t-1/$Fps)+1/$Fps)*0+1,0)'"
# ffmpeg prints these on standard output; its error stream is left alone (with "Stop" above,
# Windows PowerShell turns a redirected error line of a program into a failure of the script).
$help = (& $Ffmpeg -hide_banner -h filter=gfxcapture | Out-String)
$hasDup = $help -match 'dup_frames'
$version = [string](& $Ffmpeg -version | Select-Object -First 1)

function Divisor([int]$least) {
    $k = 1
    for ($i = 1; $i -le $Hz; $i++) { if ([math]::Floor($Hz / $i) -ge $least) { $k = $i } else { break } }
    $k
}
function Wgc([int]$k, [bool]$thin, [string]$extra = "") {
    $s = "gfxcapture=monitor_idx=${Monitor}:max_framerate=$($Hz * 21)/$($k * 20):capture_cursor=1:display_border=0$extra"
    if ($thin) { $s += ",$select" }
    $s
}
function Nvenc([string]$preset, [double]$declared) {
    $rate = [long]($Mbps * 1000000 * [math]::Max(1.0, $declared / $Fps))
    @("-c:v", "h264_nvenc", "-preset", $preset, "-tune", "hq", "-bf", "0", "-rc", "cbr", "-b:v", "$rate", "-maxrate", "$rate", "-bufsize", "$rate",
      "-forced-idr", "1", "-force_key_frames", "expr:gte(t,n_forced*1)", "-g", "$($Fps * 2)")
}
$load = [long]$Width * $Height * $Fps
$preset = if ($load -le 200000000) { "p4" } elseif ($load -le 450000000) { "p3" } elseif ($load -le 700000000) { "p2" } else { "p1" }
$kNow = Divisor ($Fps * 2)
$kNear = Divisor $Fps
$rNow = $Hz * 1.05 / $kNow
$rNear = $Hz * 1.05 / $kNear

$variants = @(
    @{ name = "idle"; what = "no capture, only what is on screen"; args = $null },
    @{ name = "now"; what = "Glint today: capture up to $([int]($Hz / $kNow)) a second, keep $Fps, preset $preset"; args = @("-filter_complex", (Wgc $kNow $true)) + (Nvenc $preset $rNow) },
    @{ name = "near"; what = "capture up to $([int]($Hz / $kNear)) a second, keep $Fps, preset $preset"; args = @("-filter_complex", (Wgc $kNear $true)) + (Nvenc $preset $rNear) },
    @{ name = "now-p1"; what = "as 'now' with the fastest encoder preset (p1)"; args = @("-filter_complex", (Wgc $kNow $true)) + (Nvenc "p1" $rNow) },
    @{ name = "dda"; what = "Desktop Duplication at $Fps, preset $preset"; args = @("-filter_complex", "ddagrab=output_idx=${Monitor}:framerate=${Fps}:draw_mouse=1") + (Nvenc $preset $Fps) },
    @{ name = "all"; what = "every frame Windows delivers, nothing dropped (the pattern's real rate)"; args = @("-filter_complex", (Wgc $kNow $false)) + (Nvenc "p1" $rNow) },
    @{ name = "near-all"; what = "every frame at up to $([int]($Hz / $kNear)) a second, nothing dropped"; args = @("-filter_complex", (Wgc $kNear $false)) + (Nvenc $preset $rNear) }
)
if ($hasDup) {
    $variants += @{ name = "now-nodup"; what = "as 'now' with dup_frames=0 (no repeated frames while the picture is still)"; args = @("-filter_complex", (Wgc $kNow $true ":dup_frames=0")) + (Nvenc $preset $rNow) }
}
if ($Only) { $variants = $variants | Where-Object { ($Only -split ',') -contains $_.name } }

function Save-Report {
    $report = [ordered]@{
        ffmpeg = $Ffmpeg
        ffmpeg_version = $version
        gfxcapture_has_dup_frames = [bool]$hasDup
        pattern = [bool]$pattern
        in_game = [bool]$InGame
        monitor = $Monitor; width = $Width; height = $Height; hz = $Hz; fps = $Fps; mbps = $Mbps; secs = $Secs
        glint_running = [bool](Get-Process Glint -ErrorAction SilentlyContinue)
        finished = $script:finished
        variants = $script:rows
    }
    $report | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 $Out
}

$pattern = $null
$rows = @()
$finished = $false
try {
    if (-not $NoPattern -and -not $InGame -and (Test-Path $Ffplay)) {
        $pattern = Start-Hidden $Ffplay @("-hide_banner", "-loglevel", "quiet", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=$Hz", "-an", "-fs", "-left", "0", "-top", "0", "-window_title", "glint-capture-bench")
        Start-Sleep -Seconds 3
    }
    foreach ($v in $variants) {
        Write-Host "running $($v.name): $($v.what)"
        $rows += (Run-Variant $v.name $v.what $v.args)
        Save-Report
        Start-Sleep -Seconds 1
    }
} finally {
    if ($pattern) { try { $pattern.Kill() } catch {} }
}

$finished = $true
Save-Report
$rows | ForEach-Object {
    [pscustomobject]@{
        name = $_.name; fps = $_.fps; "cpu % of a core" = $_.cpu_pct_of_one_core
        "ffmpeg 3D %" = $_.gpu.ffmpeg["3D"]; "ffmpeg encode %" = $_.gpu.ffmpeg["VideoEncode"]; "dwm 3D %" = $_.gpu.dwm["3D"]; "all 3D %" = $_.gpu.all["3D"]
        "card busy %" = $_.card_busy_pct; watts = $_.card_watts
    }
} | Format-Table -AutoSize
Write-Host "report: $Out"
