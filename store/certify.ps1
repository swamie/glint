# Runs Microsoft's Windows App Certification Kit on dist\store\*.msix. It needs a signed-in desktop
# session and administrator rights, so it may not run on a build machine.
$ErrorActionPreference = "Stop"
$out = "$(Split-Path $PSScriptRoot -Parent)\dist\store"
$kit = "${env:ProgramFiles(x86)}\Windows Kits\10\App Certification Kit\appcert.exe"
if (-not (Test-Path $kit)) { Write-Host "::warning::NOT RUN: the certification kit is not on this machine."; exit 0 }
$report = "$out\certification.xml"
& $kit reset | Out-Host
& $kit test -appxpackagepath (Get-ChildItem "$out\*.msix")[0].FullName -reportoutputpath $report | Out-Host
if (-not (Test-Path $report)) { Write-Host "::warning::NOT RUN: the certification kit wrote no report."; exit 0 }
[xml]$xml = Get-Content $report
"Certification: $($xml.REPORT.OVERALL_RESULT)"
$xml.SelectNodes("//TEST") | Where-Object { $_.RESULT.InnerText -ne "PASS" } | ForEach-Object {
    "$($_.RESULT.InnerText)  $($_.NAME)"
    $_.SelectNodes(".//MESSAGE") | Select-Object -First 5 | ForEach-Object { "    $($_.TEXT)" }
}
if ($xml.REPORT.OVERALL_RESULT -ne "PASS") { throw "The certification kit did not pass the package." }
exit 0
