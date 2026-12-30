# Runs tools/app-test.js against a real Glint on a PC where your own Glint may be installed and running.
# The exe must be a test build with an identifier of its own (TAURI_CONFIG={"identifier":"app.glint.apptest"}):
# the single instance lock and the WebView2 folder are named after it, and nothing else can move them.
# Everything of yours that Glint could touch is recorded before and after, and a difference is a FAIL.
#
#   pwsh tools/app-test.ps1 -Exe glint.exe -Ff <folder with ffmpeg.exe> -Work <new folder>
#   pwsh tools/app-test.ps1 -CleanUp -Work <that folder>     after a run that was cut off
param(
    [string]$Exe, [string]$Ff, [Parameter(Mandatory)][string]$Work, [string]$Id = "app.glint.apptest", [string]$Only,
    [switch]$List, [switch]$Memory, [int]$CloseWindow, [int]$Windows, [int]$PressKey, [switch]$CleanUp
)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Work = [IO.Path]::GetFullPath($Work)
if ($Id -notmatch '^app\.glint\.apptest') { throw "The identifier must be the test's own." }
$webview = Join-Path $env:LOCALAPPDATA $Id

# Only what this test started: a program inside its folder, or a WebView2 of its identifier.
function Get-Mine {
    Get-CimInstance Win32_Process | Where-Object {
        ($_.ExecutablePath -and $_.ExecutablePath.StartsWith("$Work\", "OrdinalIgnoreCase")) -or
        ($_.Name -eq "msedgewebview2.exe" -and "$($_.CommandLine)".Contains("\$Id\"))
    }
}
function Stop-Mine {
    foreach ($try in 1..5) {
        $mine = @(Get-Mine)
        if (-not $mine) { return }
        foreach ($p in $mine) { Write-Host "     stopping $($p.Name) $($p.ProcessId)"; Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep 1
    }
}
function Remove-Traces {
    foreach ($d in $webview, "$Work\data", "$Work\home", "$Work\temp", "$Work\app", "$Work\ff", "$Work\My clips ü") {
        foreach ($try in 1..10) {
            if (-not (Test-Path -LiteralPath $d)) { break }
            Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
            if (Test-Path -LiteralPath $d) { Start-Sleep 1 }
        }
        if (Test-Path -LiteralPath $d) { Write-Host "     could not delete $d" }
    }
}

if ($List) { @(Get-Mine | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ", "; exit 0 }
if ($CleanUp) { Stop-Mine; Remove-Traces; exit 0 }
if ($Memory) {
    $private = @{}
    Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess, WorkingSetPrivate | ForEach-Object { $private[[int]$_.IDProcess] = $_.WorkingSetPrivate }
    $rows = @(Get-Mine | ForEach-Object {
        $kind = if ($_.Name -ne "msedgewebview2.exe") { $_.Name } elseif ("$($_.CommandLine)" -match '--utility-sub-type=(\S+)') { $Matches[1] } elseif ("$($_.CommandLine)" -match '--type=(\S+)') { $Matches[1] } else { "browser" }
        [pscustomobject]@{ window = $_.Name -eq "msedgewebview2.exe"; kind = $kind; mb = [math]::Round($private[[int]$_.ProcessId] / 1MB, 1) }
    })
    ConvertTo-Json -Compress -InputObject $rows
    exit 0
}

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Win {
    delegate bool Each(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
    [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtrW(IntPtr h, int i);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    // The visible windows of one program, and which window has the focus. No titles of other programs.
    public static string List(uint pid) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        var all = new StringBuilder();
        EnumWindows((h, l) => {
            uint of, a; Rect r; GetWindowThreadProcessId(h, out of);
            if (of != pid || !IsWindowVisible(h)) return true;
            GetWindowRect(h, out r); GetWindowDisplayAffinity(h, out a);
            all.Append((all.Length > 0 ? "," : "") + "{\"h\":" + h + ",\"x\":" + r.L + ",\"y\":" + r.T + ",\"w\":" + (r.R - r.L) + ",\"ht\":" + (r.B - r.T) + ",\"ex\":" + (GetWindowLongPtrW(h, -20).ToInt64() & 0xffffffff) + ",\"affinity\":" + a + "}");
            return true;
        }, IntPtr.Zero);
        return "{\"front\":" + GetForegroundWindow() + ",\"windows\":[" + all + "]}";
    }
    public static void Press(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(60); keybd_event(vk, 0, 2, UIntPtr.Zero); }
    public static int Close(uint pid) {
        int n = 0;
        EnumWindows((h, l) => {
            uint of; GetWindowThreadProcessId(h, out of);
            var title = new StringBuilder(64); GetWindowTextW(h, title, 64);
            if (of == pid && IsWindowVisible(h) && title.ToString() == "Glint" && PostMessageW(h, 0x10, IntPtr.Zero, IntPtr.Zero)) n++;
            return true;
        }, IntPtr.Zero);
        return n;
    }
}
"@
if ($CloseWindow) {
    if (-not (Get-Mine | Where-Object ProcessId -eq $CloseWindow)) { throw "$CloseWindow is not the test's Glint." }
    [Win]::Close($CloseWindow)
    exit 0
}

if ($PressKey) {
    if ($PressKey -lt 0x7C -or $PressKey -gt 0x87) { throw "Only F13 to F24, which no keyboard sends by accident." }
    [Win]::Press($PressKey)
    exit 0
}
if ($Windows) {
    if (-not (Get-Mine | Where-Object ProcessId -eq $Windows)) { throw "$Windows is not the test's Glint." }
    [Win]::List($Windows)
    exit 0
}

function Get-Hash($file) {
    try {
        $s = [IO.File]::Open($file, "Open", "Read", "ReadWrite, Delete")
        try { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($s)) } finally { $s.Dispose() }
    } catch { "unreadable" }
}
function Add-Files($all, $name, $dir, [switch]$NoHash) {
    if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { $all["$name|"] = "no such folder"; return }
    foreach ($f in Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue) {
        $what = if ($NoHash -or $f.Length -gt 50MB) { "$($f.Length) $($f.LastWriteTimeUtc.Ticks)" } else { Get-Hash $f.FullName }
        $all["$name|$($f.FullName.Substring($dir.Length))"] = $what
    }
}
function Add-Key($all, $name, $path, [switch]$Deep) {
    $key = Get-Item -LiteralPath "Registry::$path" -ErrorAction SilentlyContinue
    if (-not $key) { $all["$name|$path"] = "no such key"; return }
    foreach ($k in @($key) + @(if ($Deep) { Get-ChildItem -LiteralPath "Registry::$path" -Recurse -ErrorAction SilentlyContinue })) {
        $all["$name|$($k.Name)"] = "key"
        foreach ($v in $k.GetValueNames()) { $all["$name|$($k.Name)|$v"] = "$(@($k.GetValue($v, $null, "DoNotExpandEnvironmentNames")) -join ',')" }
    }
}
function Get-Snapshot {
    $all = [ordered]@{}
    Add-Files $all "data" "$env:APPDATA\Glint"
    Add-Files $all "installed" "$env:LOCALAPPDATA\Glint"
    $all["webview|app.glint.clips"] = "$(Test-Path "$env:LOCALAPPDATA\app.glint.clips")"
    $clips = "$env:USERPROFILE\Videos\Glint"
    try { $d = (Get-Content "$env:APPDATA\Glint\settings.json" -Raw | ConvertFrom-Json).clips_dir; if ($d) { $clips = $d } } catch { }
    Add-Files $all "clips" $clips -NoHash
    Add-Files $all "kept clips" "$env:USERPROFILE\Glint Clips" -NoHash
    $cv = "HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion"
    Add-Key $all "autostart" "$cv\Run"
    Add-Key $all "autostart" "$cv\RunOnce"
    Add-Key $all "autostart" "$cv\Explorer\StartupApproved\Run"
    Add-Key $all "uninstall" "$cv\Uninstall" -Deep
    foreach ($k in Get-ChildItem "Registry::HKEY_CURRENT_USER\Software\Classes" -ErrorAction SilentlyContinue | Where-Object PSChildName -Match "glint|^\.(mp4|mkv|glint)") { Add-Key $all "associations" $k.Name -Deep }
    foreach ($k in Get-ChildItem "Registry::HKEY_CURRENT_USER\Software" -ErrorAction SilentlyContinue | Where-Object PSChildName -Match "glint") { Add-Key $all "software" $k.Name -Deep }
    foreach ($p in "Programs", "Desktop", "Startup") { $d = [Environment]::GetFolderPath($p); foreach ($l in Get-ChildItem -LiteralPath $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue) { $all["shortcuts|$($l.FullName)"] = Get-Hash $l.FullName } }
    Add-Files $all "shortcuts" "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned"
    foreach ($p in Get-Process -Name Glint -ErrorAction SilentlyContinue) { $all["processes|$($p.Id)"] = "$($p.StartTime.Ticks) $($p.Path)" }
    foreach ($t in Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object TaskName -Match "glint") { $all["tasks|$($t.TaskPath)$($t.TaskName)"] = "$($t.State)" }
    foreach ($r in Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules" -ErrorAction SilentlyContinue) { foreach ($p in $r.PSObject.Properties | Where-Object { "$($_.Value)" -match "glint" }) { $all["firewall|$($p.Name)"] = "$($p.Value)" } }
    $all["power|plan"] = "$(powercfg /getactivescheme)"
    $all["clipboard|sequence"] = "$([Win]::GetClipboardSequenceNumber())"
    foreach ($d in Get-ChildItem $env:LOCALAPPDATA, $env:APPDATA, $env:TEMP -Filter "*glint*" -ErrorAction SilentlyContinue | Where-Object Name -NotLike "$Id*") { $all["folders|$($d.FullName)"] = "there" }
    $all
}

$Exe = (Resolve-Path $Exe).Path
$text = [Text.Encoding]::Latin1.GetString([IO.File]::ReadAllBytes($Exe))
if (-not $text.Contains($Id)) { throw "$Exe is not a test build: it does not have the identifier $Id, so it could reach your own Glint." }
if ($text -cmatch 'app\.glint\.clips(?!\.selftest)') { throw "$Exe still has the identifier of the real Glint." }
if (Test-Path $webview) { Stop-Mine; Remove-Traces }
if (Test-Path $webview) { throw "$webview is left from an earlier run and cannot be deleted." }

New-Item -ItemType Directory "$Work\app" -Force | Out-Null
Copy-Item $Exe "$Work\app\glint-apptest.exe"
Copy-Item "$(Split-Path $Exe)\WebView2Loader.dll" "$Work\app\"
# In the test's folder too, so that Get-Mine finds the ones Glint starts.
New-Item -ItemType Directory "$Work\ff" -Force | Out-Null
Copy-Item "$Ff\ffmpeg.exe", "$Ff\ffprobe.exe", "$Ff\ffplay.exe" "$Work\ff\"
Get-ChildItem $Ff -Filter *.dll | Copy-Item -Destination "$Work\ff\"
Write-Host "     session $((Get-Process -Id $PID).SessionId), $(if (Get-Process LogonUI -ErrorAction SilentlyContinue) { 'the PC is locked' } else { 'the PC is not locked' }), your Glint $(if (Get-Process Glint -ErrorAction SilentlyContinue) { 'runs' } else { 'does not run' })"

$before = Get-Snapshot
$ownRuns = @($before.Keys -like "processes|*").Count -gt 0
$code = 1
try {
    $more = @(if ($Only) { "--only", $Only })
    node "$PSScriptRoot\app-test.js" --exe "$Work\app\glint-apptest.exe" --work $Work --id $Id --ff "$Work\ff" @more | Out-Host
    $code = $LASTEXITCODE
} finally {
    Stop-Mine
    Remove-Traces
    $after = Get-Snapshot
    # What your own Glint writes while it runs in the tray. Without it these must stay the same too.
    $itsOwn = '^data\|\\(glint(\.old)?\.log|update\.json|polls(-address)?\.json|running|tmp\\.*|buffer\\.*|plugins\\(market|api)\.json)$|^installed\|\\buffer\\'
    $keys = [Collections.Generic.HashSet[string]]::new([string[]]$before.Keys)
    $keys.UnionWith([string[]]$after.Keys)
    $diff = @($keys | Where-Object { $before[$_] -cne $after[$_] })
    $allowed = @($diff | Where-Object { $ownRuns -and $_ -match $itsOwn })
    $diff = @($diff | Where-Object { $_ -notin $allowed })
    $kinds = ($before.Keys | Group-Object { $_.Split("|")[0] } | ForEach-Object { "$($_.Count) $($_.Name)" }) -join ", "
    if ($allowed) { Write-Host "     written by your running Glint meanwhile: $($allowed -join ' ; ')" }
    if ($diff) {
        Write-Host "FAIL safety: something of yours is not as it was: $(($diff | Select-Object -First 20 | ForEach-Object { if ($_ -match '^(clips|kept clips)\|') { "a file in the $($Matches[1]) folder" } else { "$_ ($(if ($null -eq $before[$_]) { 'new' } elseif ($null -eq $after[$_]) { 'gone' } else { 'changed' }))" } }) -join ' ; ')"
        $code = 1
    } else { Write-Host "PASS safety: your own Glint and Windows settings are as they were (compared $kinds)" }
    if (@(Get-Mine) -or (Test-Path $webview)) { Write-Host "FAIL safety: something of the test is left on the PC"; $code = 1 } else { Write-Host "PASS safety: no program and no WebView2 folder of the test is left" }
}
exit $code
