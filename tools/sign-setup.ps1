# Make the two key pairs that Glint's updates and plugin list are signed with (minisign, not Windows' code
# signing). Run it once, on your own PC. A changed version of Glint needs keys of its own.
#
#   .\tools\sign-setup.ps1                     in-use.key and spare.key in %USERPROFILE%\GlintSigning
#   .\tools\sign-setup.ps1 -Folder E:\Glint    the same in another folder, for example on a USB stick
#   .\tools\sign-setup.ps1 -Names spare-2      one more key pair, after the spare key came into use
param(
    [string]$Folder = (Join-Path $HOME "GlintSigning"),
    [string[]]$Names = @("in-use", "spare")
)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\signing.ps1"

$Folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Folder).TrimEnd("\")
foreach ($bad in $GlintSignRoot, $env:OneDrive) {
    if ($bad -and "$Folder\".StartsWith("$($bad.TrimEnd("\"))\", [StringComparison]::OrdinalIgnoreCase)) { throw "The keys must not be in $bad, because its files are copied to a server. Choose another -Folder." }
}
foreach ($name in $Names) {
    if ($name -notmatch '^[a-z0-9-]+$') { throw "'$name' is not a name for a key. Use small letters, digits and dashes." }
    foreach ($file in "$Folder\$name.key", "$Folder\$name.pub") {
        if (Test-Path $file) { throw "$file exists already. Nothing was changed: a key that is overwritten is lost for good." }
    }
}

function Test-EmptyPassphrase([string]$Key) {
    $ErrorActionPreference = "Continue"
    $probe = Join-Path ([IO.Path]::GetTempPath()) ("glint-key-" + [Guid]::NewGuid().ToString("N"))
    Set-Content $probe "test" -Encoding ascii
    "" | & $exe -S -s $Key -x "$probe.minisig" -m $probe 2>$null | Out-Null
    $opened = $LASTEXITCODE -eq 0
    Remove-Item $probe, "$probe.minisig" -Force -ErrorAction SilentlyContinue
    return $opened
}

$exe = Get-GlintMinisign
if (-not (Test-Path "$Folder\")) { New-Item -ItemType Directory $Folder -Force | Out-Null }
foreach ($name in $Names) {
    $key = "$Folder\$name.key"
    $pub = "$Folder\$name.pub"
    Write-Host "`nThe key `"$name`". Choose a passphrase for it."
    # -E: an Ed25519 key. Without it minisign 2 makes another kind.
    & $exe -G -E -p $pub -s $key
    if ($LASTEXITCODE -ne 0) { throw "minisign could not make the key `"$name`"." }
    if (Test-EmptyPassphrase $key) {
        Remove-Item $key, $pub -Force
        throw "The passphrase of `"$name`" was empty, so that key was deleted. Run this again for it: .\tools\sign-setup.ps1 -Names $name"
    }
}

function Read-PublicKey([string]$Name) {
    $line = @(Get-Content "$Folder\$Name.pub")[1].Trim()
    if ($line -notmatch '^RW[A-Za-z0-9+/]{54}$') { throw "$Folder\$Name.pub does not hold a public key as expected." }
    return $line
}

Write-Host "`nThe secret keys are in $Folder (*.key). Never send or upload them."
if ((Test-Path "$Folder\in-use.pub") -and (Test-Path "$Folder\spare.pub") -and ($Names -contains "in-use" -or $Names -contains "spare")) {
    Write-Host "Put these two lines into src-tauri\src\signing_keys.rs, in place of the ones with the same names:`n"
    Write-Host "pub const IN_USE: &str = `"$(Read-PublicKey "in-use")`";"
    Write-Host "pub const SPARE: &str = `"$(Read-PublicKey "spare")`";"
} else {
    Write-Host "The public keys, for src-tauri\src\signing_keys.rs:`n"
    foreach ($name in $Names) { Write-Host "$name  $(Read-PublicKey $name)" }
}
Write-Host "`nNow copy the spare key to a USB stick, keep the stick somewhere else, and delete the spare .key file here."
Write-Host "Keep a second copy of in-use.key too, and write both passphrases down. Nobody can bring them back."
