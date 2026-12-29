# Installs the package that store\package.ps1 built for the signed-in user, tests it from the inside, and
# removes it again. Needs Developer Mode (Settings, System, For developers), no administrator rights.
# A Glint that is running or installed is left alone. So is Blur: its entry under Installed apps and its
# shortcuts, which Blur's installer would overwrite, are put back.
#
#   -Keep   leave the package installed, to try it by hand. Remove it later under Installed apps.
param([switch]$Keep)
$ErrorActionPreference = "Stop"
$out = "$(Split-Path $PSScriptRoot -Parent)\dist\store"
$id = Get-Content "$PSScriptRoot\identity.json" -Raw | ConvertFrom-Json

if ((Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock" -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense -ne 1) {
    throw "Developer Mode is off. Turn it on in Settings, System, For developers, then run this again."
}
if (Get-AppxPackage -Name $id.name) { throw "$($id.name) is already installed. Remove it under Installed apps first." }

# Outside dist\store, which package.ps1 empties. Still there only if an earlier run could not clean up.
$back = "$(Split-Path $PSScriptRoot -Parent)\dist\store-before"
if (Test-Path $back) { throw "An earlier run did not put everything back. Look in $back, then delete it." }
New-Item -ItemType Directory $back | Out-Null
$blurKey = "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{D283CF94-CD1F-432D-B4BE-0516562C258B}_is1"
$hadBlur = Test-Path "Registry::$($blurKey -replace '^HKCU', 'HKEY_CURRENT_USER')"
if ($hadBlur) {
    reg.exe export $blurKey "$back\blur.reg" /y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Blur's entry could not be backed up, so nothing was tested." }
}
$linkDirs = @([Environment]::GetFolderPath("Programs"), [Environment]::GetFolderPath("Desktop"))
function Get-Links { foreach ($d in $linkDirs) { Get-ChildItem $d -Recurse -Filter "*blur*.lnk" -ErrorAction SilentlyContinue } }
$links = @(Get-Links)
$n = 0
$saved = @($links | ForEach-Object { $n++; Copy-Item $_.FullName "$back\$n.lnk"; [pscustomobject]@{ From = $_.FullName; Copy = "$back\$n.lnk" } })
$saved | ConvertTo-Json | Set-Content "$back\links.json" -Encoding UTF8

Add-Type @"
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager {
    int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] string args, uint options, out uint pid);
}
[ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]
class ApplicationActivationManager { }
public static class Starter {
    public static uint Start(string id, string args) {
        uint pid;
        Marshal.ThrowExceptionForHR(((IApplicationActivationManager)new ApplicationActivationManager()).ActivateApplication(id, args, 0, out pid));
        return pid;
    }
}
"@
$mine = @()
try {
    Add-AppxPackage -Register "$out\pkg\AppxManifest.xml"
    $pkg = Get-AppxPackage -Name $id.name
    if (-not $pkg) { throw "The package is not installed." }
    "Installed $($pkg.PackageFullName)"
    $app = "$($pkg.PackageFamilyName)!Glint"

    $report = "$out\store-test.txt"
    Remove-Item $report -ErrorAction SilentlyContinue
    $test = [Starter]::Start($app, "--store-test `"$report`"")
    $mine += $test
    Wait-Process -Id $test -Timeout 720 -ErrorAction SilentlyContinue
    if (-not (Test-Path $report)) { throw "Glint wrote no report." }
    $lines = Get-Content $report -Encoding UTF8
    $lines
    if (-not ($lines -match "WebView2 is found")) { throw "The report stops early." }
    $bad = @($lines -match "^FAIL").Count

    if (Get-Process Glint -ErrorAction SilentlyContinue | Where-Object Id -ne $test) {
        "NOT RUN a normal start: another Glint is running. Quit it from its tray icon to test this too."
    } else {
        $run = [Starter]::Start($app, "")
        $mine += $run
        Start-Sleep 20
        $window = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object ParentProcessId -eq $run
        if ($window) { "PASS Glint starts normally and draws its window" } else { "FAIL Glint starts normally and draws its window"; $bad++ }
    }
    $same = @(Get-Links).Count -eq $saved.Count
    foreach ($l in $saved) { if (-not (Test-Path $l.From) -or (Get-FileHash $l.From).Hash -ne (Get-FileHash $l.Copy).Hash) { $same = $false } }
    if ($hadBlur) {
        reg.exe export $blurKey "$back\after.reg" /y | Out-Null
        if ((Get-FileHash "$back\after.reg").Hash -ne (Get-FileHash "$back\blur.reg").Hash) { $same = $false }
    } elseif (Test-Path "Registry::$($blurKey -replace '^HKCU', 'HKEY_CURRENT_USER')") { $same = $false }
    if ($same) { "PASS Blur's shortcut and entry are as they were" } else { "FAIL Blur's shortcut and entry are as they were"; $bad++ }
    if ($bad) { throw "$bad checks failed." }
} finally {
    # Windows PowerShell takes what reg.exe writes to stderr, even on success, for an error.
    $ErrorActionPreference = "Continue"
    foreach ($p in $mine) { Get-Process -Id $p -ErrorAction SilentlyContinue | Where-Object Name -eq "Glint" | Stop-Process -Force }
    if (-not $Keep) { Get-AppxPackage -Name $id.name | Remove-AppxPackage }
    Get-Links | Where-Object { $_.FullName -notin $saved.From } | Remove-Item
    foreach ($l in $saved) { Copy-Item $l.Copy $l.From -Force }
    $ok = -not ($saved | Where-Object { (Get-FileHash $_.From).Hash -ne (Get-FileHash $_.Copy).Hash })
    cmd.exe /c "reg.exe delete `"$blurKey`" /f >nul 2>&1"
    if ($hadBlur) {
        cmd.exe /c "reg.exe import `"$back\blur.reg`" >nul 2>&1"
        if ($LASTEXITCODE -ne 0) { $ok = $false }
    }
    if ($ok) { Remove-Item $back -Recurse -Force; "Cleaned up: Blur is as it was." } else { "NOT CLEANED UP: see $back" }
}
exit 0
