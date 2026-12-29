# Glint's own signature (minisign) on an update's zip and on the plugin list. Windows' signature on the
# programs is another thing: release.ps1, $Publisher.
# Load it with  . .\tools\signing.ps1 ; docs\dev.md ("Signing") has the commands to type.
$GlintSignRoot = Split-Path -Parent $PSScriptRoot
$GlintMinisignUrl = "https://github.com/jedisct1/minisign/releases/download/2.0.1/minisign-2.0.1-win64.zip"
$GlintMinisignZip = "c96dba875b7b8ad9c0e5f1341182ee1854f03f8b0315dfd7faa39a9770297bf9"
$GlintMinisignExe = "6a77aa1044fcb96f507263baeca5e895193e41608de759ef8e8f7e6d210bf438"

function Get-GlintMinisign {
    $folder = Join-Path $env:LOCALAPPDATA "GlintSigning"
    $exe = Join-Path $folder "minisign-2.0.1.exe"
    if ((Test-Path $exe) -and (Get-FileHash $exe -Algorithm SHA256).Hash -eq $GlintMinisignExe) { return $exe }
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("minisign-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory $tmp, $folder -Force | Out-Null
    try {
        curl.exe -sSL --fail --max-time 120 -o "$tmp\minisign.zip" $GlintMinisignUrl
        if ($LASTEXITCODE -ne 0) { throw "Could not download minisign from $GlintMinisignUrl." }
        if ((Get-FileHash "$tmp\minisign.zip" -Algorithm SHA256).Hash -ne $GlintMinisignZip) { throw "The downloaded minisign is not the expected file, so it was not used." }
        Expand-Archive "$tmp\minisign.zip" "$tmp\files"
        Copy-Item "$tmp\files\minisign-win64\x86_64\minisign.exe" $exe -Force
    } finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    if ((Get-FileHash $exe -Algorithm SHA256).Hash -ne $GlintMinisignExe) { throw "$exe is not the expected minisign, so it was not used." }
    return $exe
}

function Get-GlintSignKeys {
    $text = [IO.File]::ReadAllText("$GlintSignRoot/src-tauri/src/signing_keys.rs")
    foreach ($name in "IN_USE", "SPARE") {
        $found = [regex]::Match($text, "pub const ${name}: &str = `"([^`"]*)`";")
        if (-not $found.Success) { throw "src-tauri\src\signing_keys.rs has no line for $name." }
        if ($found.Groups[1].Value) { $found.Groups[1].Value }
    }
}

function Test-GlintSigning { return @(Get-GlintSignKeys).Count -gt 0 }

function Get-GlintSecretKey {
    $path = if ($env:GLINT_SIGN_KEY) { $env:GLINT_SIGN_KEY } else { Join-Path $HOME "GlintSigning\in-use.key" }
    if (-not (Test-Path $path -PathType Leaf)) { throw "The signing key is not at $path. Set GLINT_SIGN_KEY to the path of the .key file, then run this again. Nothing was published." }
    return $path
}

function Get-GlintSigned([string]$File, [string]$Signature) {
    if (-not (Test-Path $File) -or -not (Test-Path $Signature)) { return "" }
    $exe = Get-GlintMinisign
    # Windows PowerShell 5.1 ends the script at a redirected error line of a program unless this is Continue.
    $ErrorActionPreference = "Continue"
    foreach ($key in @(Get-GlintSignKeys)) {
        $said = & $exe -V -Q -m $File -x $Signature -P $key 2>$null
        if ($LASTEXITCODE -eq 0) { return [string]$said }
    }
    return ""
}

function Add-GlintSignature([string]$File, [string]$Text) {
    $secret = Get-GlintSecretKey
    $exe = Get-GlintMinisign
    Write-Host "Signing $(Split-Path $File -Leaf) as `"$Text`". Type the passphrase of $secret."
    & $exe -S -s $secret -t $Text -x "$File.minisig" -m $File
    $failed = $LASTEXITCODE -ne 0
    if ($failed -or (Get-GlintSigned $File "$File.minisig") -cne $Text) {
        Remove-Item "$File.minisig" -Force -ErrorAction SilentlyContinue
        if ($failed) { throw "Signing failed. Nothing was published." }
        throw "$secret is not one of the two keys in src-tauri\src\signing_keys.rs, so Glint would refuse this file. Nothing was published."
    }
}

function Get-GlintIndexNumber([string]$Index) {
    $signed = Get-GlintSigned $Index "$Index.minisig"
    if ($signed -match '^plugins/index\.json (\d+)$') { return [uint64]$Matches[1] }
    return [uint64]0
}

# GitHub's clock, not this PC's: after one number from a wrong clock Glint would refuse every later list.
function Update-GlintIndexSignature([string]$Index) {
    if ((Get-GlintIndexNumber $Index) -gt 0) { return }
    $date = curl.exe -sSI --max-time 20 https://github.com | Select-String '^date:\s*(.+?)\s*$' | Select-Object -First 1
    if (-not $date) { throw "Could not read the time from github.com, so the plugin list was not signed. Nothing was published." }
    $culture = [Globalization.CultureInfo]::InvariantCulture
    $number = [DateTime]::ParseExact($date.Matches[0].Groups[1].Value, "r", $culture).ToString("yyyyMMddHHmmss", $culture)
    Add-GlintSignature $Index "plugins/index.json $number"
}
