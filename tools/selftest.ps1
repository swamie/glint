# Runs glint.exe's own self-tests, a few at a time, and prints what failed. Those that measure time run alone, last.
# Needs ffmpeg on PATH or beside the exe.
#
#   pwsh tools/selftest.ps1 -Exe target\release\glint.exe
#   pwsh tools/selftest.ps1 -Exe glint.exe -Only buffer,naming
#
# "rain" is not in the list: it plays soft rain that whoever sits at the PC hears, for about eight minutes, and opens
# windows. Run it by name, with their word: -Only rain. "rain-long" is 16 minutes of it: what the
# tracks cost, and whether they stay together. "rain-front" is a minute: a full-screen app in front of the game
#
# "stage" is not in the list either: it needs a real graphics card. It takes about three minutes, all of it out of sight.
param(
    [Parameter(Mandatory)][string]$Exe,
    [string[]]$Only = @("editor", "buffer", "project", "folders", "naming", "jobs", "import", "update", "polls", "rules", "gif", "upscale", "compress", "bug", "capmode", "longrec", "live", "live-rec", "join", "deps", "icons", "screenshot", "gameaudio", "polish", "session", "gametray", "websrc", "livepreview"),
    [string[]]$Alone = @("upscale", "longrec", "live-rec", "stage", "rain", "rain-long", "rain-front"),
    [int]$AtOnce = 3,
    [int]$Minutes = 15,
    [string]$Out = "selftest"
)
$ErrorActionPreference = "Stop"
$Exe = (Resolve-Path $Exe).Path
New-Item -ItemType Directory $Out -Force | Out-Null
$Out = (Resolve-Path $Out).Path
$names = @($Only | ForEach-Object { $_ -split "," })
# A name Glint does not know would start it as usual, and that shows the window of a Glint that is running already.
$known = [regex]::Matches([IO.File]::ReadAllText("$PSScriptRoot\..\src-tauri\src\main.rs"), '"--([a-z-]+)-test"') | ForEach-Object { $_.Groups[1].Value }
foreach ($n in $names) { if ($n -notin $known) { throw "Glint has no self-test named $n." } }
$waiting = [Collections.Generic.Queue[string]]::new([string[]](@($names | Where-Object { $_ -notin $Alone }) + @($names | Where-Object { $_ -in $Alone })))
$running = @()
$results = @()
while ($waiting.Count -or $running) {
    while ($waiting.Count -and $running.Count -lt $(if ($waiting.Peek() -in $Alone) { 1 } else { $AtOnce })) {
        $name = $waiting.Dequeue()
        $data = Join-Path $Out "$name-data"
        New-Item -ItemType Directory $data -Force | Out-Null
        $env:GLINT_DATA_DIR = $data
        $report = Join-Path $Out "$name.txt"
        $running += [pscustomobject]@{ Name = $name; Report = $report; Start = Get-Date; Process = Start-Process $Exe "--$name-test", "`"$report`"" -PassThru -WorkingDirectory $data }
    }
    Start-Sleep -Milliseconds 300
    $still = @()
    foreach ($r in $running) {
        $secs = ((Get-Date) - $r.Start).TotalSeconds
        $late = $secs -gt $(if ($r.Name -eq "rain-long") { [math]::Max($Minutes, 25) } else { $Minutes }) * 60
        if (-not $r.Process.HasExited -and -not $late) { $still += $r; continue }
        if ($late) { $r.Process.Kill($true) }
        $lines = if (Test-Path $r.Report) { @(Get-Content $r.Report) } else { @() }
        $fails = @($lines -cmatch '^\s*FAIL')
        $passes = @($lines -cmatch '^\s*PASS').Count
        $note = if ($late) { "stopped after $Minutes minutes" } elseif (-not $lines) { "no report (exit $($r.Process.ExitCode))" } else { "" }
        $results += [pscustomobject]@{ Name = $r.Name; Passed = $passes; Failed = $fails.Count; Secs = [int]$secs; Note = $note; Fails = $fails }
        Write-Host ("{0,-12} {1,4} passed {2,3} failed {3,4} s  {4}" -f $r.Name, $passes, $fails.Count, [int]$secs, $note)
    }
    $running = $still
}
foreach ($r in $running + $results) { $f = Join-Path $Out "$($r.Name).txt"; if (Test-Path $f) { Get-Content $f | Where-Object { $_ -cmatch '^(TRACKS|FRONT)' -or $r.Name -eq "stage" } | ForEach-Object { Write-Host $_ } } }
foreach ($r in $results | Where-Object { $_.Failed -or $_.Note }) {
    Write-Host "`n== $($r.Name) $($r.Note)"
    $r.Fails | ForEach-Object { Write-Host $_ }
    if ($r.Note -and (Test-Path (Join-Path $Out "$($r.Name).txt"))) { Get-Content (Join-Path $Out "$($r.Name).txt") -Tail 5 | ForEach-Object { Write-Host "   $_" } }
}
if ($results | Where-Object { $_.Failed -or $_.Note }) { exit 1 }
