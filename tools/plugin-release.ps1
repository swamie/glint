# Release a plugin: one command.
#
#   .\tools\plugin-release.ps1 party
#   .\tools\plugin-release.ps1 stream -Notes "Stream: better scene list"
#
# Run it on main, with the plugin's change already made in plugins\official\<id> or plugins\locked\<id>.
# It commits and pushes that here, and then puts the plugin list and the official plugins on main of swamie/glint,
# where installed copies read them. Nothing else goes there: the rest of the source follows with the next release.
# Needs: node, git, and the GitHub CLI (`gh`) signed in with access to both repositories.
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Id,
    [string]$Notes = ""
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if ($Id -notmatch '^[a-z0-9][a-z0-9-]*$') { throw "'$Id' is not a plugin id." }
$kind = $null
foreach ($k in "official", "locked") { if (Test-Path "plugins\$k\$Id\plugin.json") { $kind = $k } }
if (-not $kind) { throw "There is no plugin '$Id' in plugins\official or plugins\locked." }
$dir = "plugins/$kind/$Id"
$manifest = Join-Path $root "plugins\$kind\$Id\plugin.json"

$branch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($branch -ne "main") { throw "Switch to main first (this is $branch). The release is pushed to main." }
if ((git config remote.origin.url) -match '[:/]swamie/glint(\.git)?/?$') { throw "swamie/glint only gets finished plugins. Run this where the plugins are made." }

if ($kind -eq "locked" -and -not $env:GLINT_PUBLISH_KEY -and -not $env:GLINT_UPLOAD_KEY) {
    throw "GLINT_PUBLISH_KEY is not set. Set it in this window, then run this again:`n  `$env:GLINT_PUBLISH_KEY = `"<the share server's publish key>`""
}

$released = ""
$pub = $null
$raw = gh api repos/swamie/glint/contents/plugins/index.json -H "Accept: application/vnd.github.raw" 2>$null
($raw -join "`n") | node tools/plugin-versions.js $Id
if ($LASTEXITCODE -ne 0) { throw "$Id was not released (see above)." }
$pub = (($raw -join "`n") | ConvertFrom-Json).plugins | Where-Object { $_.id -eq $Id }
if ($pub) { $released = $pub.version }
else {
    $old = git show "HEAD:plugins/index.json" 2>$null
    if ($LASTEXITCODE -eq 0 -and $old) { $released = (($old | ConvertFrom-Json).plugins | Where-Object { $_.id -eq $Id }).version }
}

$changed = [bool](git status --porcelain -- $dir)
if (-not $changed -and $pub) {
    $files = Get-ChildItem -Recurse -File $dir | Where-Object { $_.Name -ne "market.json" }
    if (@($files).Count -ne @($pub.files).Count) { $changed = $true }
    foreach ($f in $pub.files) {
        $p = Join-Path $dir $f.path
        if (-not (Test-Path $p) -or (Get-FileHash -Algorithm SHA256 $p).Hash.ToLower() -ne $f.sha256) { $changed = $true }
    }
}

$text = [IO.File]::ReadAllText($manifest)
$m = [regex]::Match($text, '"version"\s*:\s*"(\d+)\.(\d+)\.(\d+)"')
if (-not $m.Success) { throw "plugin.json has no version like 1.2.3." }
$have = "$($m.Groups[1].Value).$($m.Groups[2].Value).$($m.Groups[3].Value)"
if ($have -eq $released) {
    if (-not $changed) { Write-Host "$Id $have is released and nothing in $dir changed: nothing to do."; return }
    $next = "$($m.Groups[1].Value).$($m.Groups[2].Value).$([int]$m.Groups[3].Value + 1)"
    $text = $text.Substring(0, $m.Index) + $m.Value.Replace($have, $next) + $text.Substring($m.Index + $m.Length)
    [IO.File]::WriteAllText($manifest, $text, (New-Object Text.UTF8Encoding $false))
    Write-Host "Version raised: $have -> $next"
    $have = $next
} else {
    Write-Host "Version $have (the last release was $(if ($released) { $released } else { 'none' }))."
}

node tools/plugin-index.js $Id
if ($LASTEXITCODE -ne 0) { throw "tools\plugin-index.js failed." }

. "$root\tools\signing.ps1"
if (Test-GlintSigning) {
    Update-GlintIndexSignature "$root\plugins\index.json"
    git add -- plugins/index.json.minisig
}

if ($kind -eq "locked") {
    node tools/plugin-publish.js $Id
    if ($LASTEXITCODE -ne 0) { throw "Sending the files to the share server failed. Nothing was committed." }
}

$auth = @("-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential")
$who = @()
if (-not (git config user.email)) { $who = @("-c", "user.name=swamie", "-c", "user.email=106158824+swamie@users.noreply.github.com") }
git add -- $dir plugins/index.json
$msg = "Plugin $Id ${have}"
if ($Notes) { $msg += ": $Notes" }
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    git @who commit --quiet -m $msg
    if ($LASTEXITCODE -ne 0) { throw "Could not commit." }
}
git @auth push --quiet origin main
if ($LASTEXITCODE -ne 0) { throw "Could not push main. The commit is made here: pull, then push, then run this again." }

$work = Join-Path ([IO.Path]::GetTempPath()) ("glint-public-" + [Guid]::NewGuid().ToString("N"))
try {
    git @auth clone --quiet --depth 1 --branch main https://github.com/swamie/glint.git $work
    if ($LASTEXITCODE -ne 0) { throw "Could not clone swamie/glint. $Id is not public yet." }
    Remove-Item "$work/plugins/official", "$work/plugins/index.json*" -Recurse -Force
    Copy-Item "$root/plugins/official" "$work/plugins" -Recurse
    Copy-Item "$root/plugins/index.json*" "$work/plugins"
    git -C $work add -A -- plugins
    node "$root/tools/public-check.js" $work
    if ($LASTEXITCODE -ne 0) { throw "This is not fit to be public (see above). $Id is not public yet." }
    git -C $work diff --cached --quiet
    if ($LASTEXITCODE -ne 0) {
        git -C $work diff --cached --stat
        git -C $work -c user.name=Glint -c user.email=glint@users.noreply.github.com commit --quiet -m $msg
        if ($LASTEXITCODE -ne 0) { throw "Could not commit. $Id is not public yet." }
        git -C $work @auth push --quiet origin HEAD:refs/heads/main
        if ($LASTEXITCODE -ne 0) { throw "Could not push to swamie/glint. $Id is not public yet." }
    }
} finally { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
Write-Host "$Id $have is released. Glint installs it by itself within hours (or when the user presses Update)."
