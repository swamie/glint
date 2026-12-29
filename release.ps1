# Build Glint, and publish it as a GitHub release.
#
#   .\release.ps1 -NoPublish      build and package into dist\release, publish nothing
#   .\release.ps1                 build, package and publish v<version> from this PC, in a clone of $Repo
#   .\release.ps1 -DevTag "-dev.share"   a private build: tagged version, no self-update, never published
#   .\release.ps1 -Notes "text"   release notes shown on GitHub and in Glint's update prompt
#   .\release.ps1 -WithLinux      also attach the Linux AppImage
#   .\release.ps1 -FreshSetup     ship this build's GlintSetup.exe even if the installer's source did not change
#
# The same work in four steps, for a release that GitHub builds and signs (docs\dev.md, Release):
#
#   -Step build      Glint.exe and GlintSetup.exe into dist\release\files, where they can be signed
#   -Step package    the zip and the checksums from dist\release\files
#   -Step draft      a draft release on $Repo from what is in dist\release
#   -Step publish    fetch the draft, check it, sign the zip with minisign, publish. On the PC with the key
#
# -Step build and -Step package refuse a folder with changes that are not committed. -NoPublish allows them,
# and no draft can be made from those files.
#
# There are two signatures. Windows' own (Authenticode) goes on the two programs before they are zipped, and
# $Publisher says whose it must be. Glint's (minisign) goes on the finished zip. Any other order breaks one.
#
# GlintSetup.exe is kept the SAME FILE from release to release for as long as its source (see Get-SetupKey)
# does not change and $Publisher is empty: Windows and antivirus programs judge every new unsigned file from
# zero. Each release carries GlintSetup.source.sha256, the key of the source its installer was built from. The
# file is only used again while that key is the same, so the tag of every release holds its installer's source.
#
# The version comes from src-tauri\Cargo.toml. To ship an update: raise `version` there and in
# src-tauri\tauri.conf.json, name it in ui\versions.js, and push that commit to main of $Repo.
# Needs: Rust (GNU toolchain) and git. To publish, the GitHub CLI (`gh`) signed in with access to $Repo, and
# once signing_keys.rs holds keys, the signing key and its passphrase (docs\dev.md, Signing).
param(
    [ValidateSet("all", "build", "package", "draft", "publish")][string]$Step = "all",
    [switch]$NoPublish,
    # A private build: shown after the version (e.g. "-dev.share"), never updates itself, never published.
    [string]$DevTag = "",
    [string]$Notes = "",
    # Linux is parked: releases are Windows only unless this is given.
    [switch]$WithLinux,
    # Never reuse the last release's GlintSetup.exe.
    [switch]$FreshSetup,
    # Old switch, kept so old commands still work. Windows only is now the default.
    [switch]$WindowsOnly,
    # With -Step publish: the draft was built on this PC, so GitHub has no record of its build to check.
    [switch]$BuiltHere,
    # The name on the Windows signature. Empty while Glint is not signed. Once it
    # is set, no release without that signature goes out.
    [string]$Publisher = "",
    # The public repository: every installed Glint looks for releases here, so never change it.
    [string]$Repo = "swamie/glint"
)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$out = "$root/dist/release"
$files = "$out/files"
$setup = "$out/GlintSetup.exe"
$zip = "$out/Glint-windows-x64.zip"
# Beside dist\release, not in it: everything in dist\release is a file of the release.
$record = "$root/dist/release-commit.txt"
$version = (Select-String -Path "$root/src-tauri/Cargo.toml" -Pattern '^version\s*=\s*"(.+)"').Matches[0].Groups[1].Value
$tag = "v$version"
$inConf = ([IO.File]::ReadAllText("$root/src-tauri/tauri.conf.json") | ConvertFrom-Json).version
if ($inConf -ne $version) { throw "src-tauri\Cargo.toml says $version and src-tauri\tauri.conf.json says $inConf. Make them the same." }
$name = Select-String -Path "$root/ui/versions.js" -Pattern ('^\s*"' + [regex]::Escape($version) + '":\s*"(\d+\.\d+\.\d+)"') | ForEach-Object { $_.Matches[0].Groups[1].Value }
if (-not $name) { throw "ui\versions.js has no name for $version. Add a line with the number and the name players see." }
$title = "Glint $name"
Write-Host "$title ($version)"
if ($DevTag -and $Step -ne "all") { throw "A build with -DevTag is private: it is never signed, drafted or published." }
if ($DevTag) { $NoPublish = $true; Write-Host "Private build $version$DevTag (not published)" }
if ($NoPublish -and $Step -in "draft", "publish") { throw "-NoPublish does not go with -Step $Step." }
$publishing = $Step -in "draft", "publish" -or ($Step -eq "all" -and -not $NoPublish)

try { $latest = Invoke-RestMethod "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ "User-Agent" = "Glint-release" } -TimeoutSec 20 }
catch { if ($publishing) { throw "GitHub did not say which release is the latest: $_" }; $latest = $null }
if ($publishing -and [version]$version -le [version]($latest.tag_name -replace '^v', '')) {
    throw "$version is not higher than the last release, $($latest.tag_name). Installed copies would never take it. Raise version in src-tauri\Cargo.toml and tauri.conf.json, and give players their name in ui\versions.js."
}

# The licence promises the source of every release, so a release is only made from a commit everyone can read.
function Get-ReleaseCommit {
    # Windows PowerShell 5.1 ends the script at a redirected error line of a program unless this is Continue.
    $ErrorActionPreference = "Continue"
    $commit = git -C $root rev-parse HEAD
    $place = gh api "repos/$Repo/compare/main...$commit" --jq .status 2>$null
    if ($LASTEXITCODE -ne 0 -or $place -notin "identical", "behind") { throw "Commit $commit is not on main of $Repo, so nobody could read the source of this release. For a build from another repository add -NoPublish. Nothing was published." }
    $tagged = gh api "repos/$Repo/commits/tags/$tag" --jq .sha 2>$null
    if ($LASTEXITCODE -eq 0 -and $tagged -ne $commit) { throw "$tag of $Repo is commit $tagged, and this folder is at $commit. Check out $tag, or raise the version. Nothing was published." }
    node "$root/tools/public-check.js" | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "This source is not fit to be public (see above). Nothing was published." }
    return $commit
}

# What dist\release-commit.txt says: the commit the files are made from, or "none" when they may hold anything.
function Get-BuildCommit {
    if ($NoPublish) { return "none" }
    $changes = git -C $root status --porcelain
    if ($LASTEXITCODE -ne 0) { throw "git cannot say if something here was changed. For a build that is not released add -NoPublish." }
    if ($changes) { throw "There are changes that are not committed, so nobody could find the source of this build. Commit them, or add -NoPublish for a build that is not released." }
    return (git -C $root rev-parse HEAD)
}

# No record means that the files came from another machine, as in the release workflow.
function Assert-SameBuild([string]$Commit) {
    if (-not (Test-Path $record)) { return }
    $built = (Get-Content $record -Raw).Trim()
    if ($built -eq "none") { throw "The files in dist\release were built with -NoPublish, so they cannot be released. Run .\release.ps1 -Step build again. Nothing was published." }
    if ($built -ne $Commit) { throw "The files in dist\release were built from commit $built, and this folder is at $Commit. Run .\release.ps1 -Step build again. Nothing was published." }
}

function Assert-WindowsSigned([string[]]$Paths) {
    foreach ($path in $Paths) {
        $signature = Get-AuthenticodeSignature $path
        $by = if ($signature.SignerCertificate) { $signature.SignerCertificate.GetNameInfo("SimpleName", $false) } else { "nobody" }
        if ($signature.Status -ne "Valid" -or $by -ne $Publisher) { throw "$(Split-Path $path -Leaf) is not signed by $Publisher (signed by $by, $($signature.Status)). Nothing was published." }
        if (-not $signature.TimeStamperCertificate) { throw "The signature of $(Split-Path $path -Leaf) has no time stamp, so it would end with the certificate. Nothing was published." }
    }
}

function Get-SetupKey {
    # Text is hashed with LF line endings, so a checkout with CRLF gives the same key.
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $hashes = foreach ($f in "src-tauri/src/setup.rs", "src-tauri/src/relname.rs", "src-tauri/src/setup_ui.rs", "src-tauri/src/setup_defender.rs", "src-tauri/src/setup_lang.rs", "src-tauri/src/setup_signer.rs", "src-tauri/src/downloads.rs", "src-tauri/build.rs") {
            $text = [IO.File]::ReadAllText("$root/$f").Replace("`r`n", "`n")
            -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text)) | ForEach-Object { $_.ToString("x2") })
        }
        $hashes = @($hashes) + (Get-FileHash "$root/src-tauri/icons/icon.ico" -Algorithm SHA256).Hash.ToLower()
        -join ($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($hashes -join "`n")) | ForEach-Object { $_.ToString("x2") })
    } finally { $sha.Dispose() }
}

function Get-LastSetup([string]$Key, [string]$To) {
    $base = "https://github.com/$Repo/releases/latest/download"
    $tmp = "$out/last-setup"
    New-Item -ItemType Directory $tmp -Force | Out-Null
    try {
        curl.exe -sL --fail --max-time 30 -o "$tmp/key" "$base/GlintSetup.source.sha256"
        if ($LASTEXITCODE -ne 0 -or (Get-Content "$tmp/key" -Raw).Trim().ToLower() -ne $Key) { return $false }
        curl.exe -sL --fail --max-time 30 -o "$tmp/sha" "$base/GlintSetup.exe.sha256"
        if ($LASTEXITCODE -ne 0) { return $false }
        curl.exe -sL --fail --max-time 300 -o "$tmp/exe" "$base/GlintSetup.exe"
        if ($LASTEXITCODE -ne 0) { return $false }
        $want = ((Get-Content "$tmp/sha" -Raw).Trim() -split '\s+')[0]
        if ((Get-FileHash "$tmp/exe" -Algorithm SHA256).Hash -ne $want) { return $false }
        Copy-Item "$tmp/exe" $To -Force
        return $true
    } catch { return $false } finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
        # A missed lookup (curl exit 22) must not leak into $LASTEXITCODE: a CI step ends with it and fails.
        $global:LASTEXITCODE = 0
    }
}

function Invoke-Cargo([string]$Program) {
    Push-Location "$root/src-tauri"
    try { cargo build --release --locked --bin $Program; if ($LASTEXITCODE -ne 0) { throw "The build of $Program failed." } } finally { Pop-Location }
}

function Step-Build {
    $made = Get-BuildCommit
    $env:GLINT_BUILD_TAG = $DevTag
    Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory $files -Force | Out-Null
    Set-Content $record $made -NoNewline -Encoding ascii
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "$root/src-tauri/target" }
    $bin = Join-Path $target "release"
    Invoke-Cargo "glint"
    # Glint.exe needs WebView2Loader.dll beside it (GNU toolchain builds load it at run time).
    Copy-Item "$bin/glint.exe" "$files/Glint.exe"
    Copy-Item "$bin/WebView2Loader.dll", "$root/ui/THIRD_PARTY_LICENSES.txt" $files
    # A signing service takes only what the same run built, and all with the same version.
    if (-not $DevTag -and -not $FreshSetup -and -not $Publisher -and (Get-LastSetup (Get-SetupKey) "$files/GlintSetup.exe")) {
        Write-Host "GlintSetup.exe: unchanged source, the last release's file is used again."
    } else {
        Invoke-Cargo "glint-setup"
        Copy-Item "$bin/glint-setup.exe" "$files/GlintSetup.exe" -Force
        Write-Host "GlintSetup.exe: this build's (a new file)."
    }
}

function Step-Package {
    $made = Get-BuildCommit
    if ($made -ne "none") { Assert-SameBuild $made }
    # An installed Glint is removed by its own copy of GlintSetup.exe, and an update brings only what is in the zip.
    $inZip = "Glint.exe", "WebView2Loader.dll", "GlintSetup.exe", "THIRD_PARTY_LICENSES.txt" | ForEach-Object { "$files/$_" }
    foreach ($f in $inZip) { if (-not (Test-Path $f)) { throw "$f is missing. Run .\release.ps1 -Step build first." } }
    if ($Publisher) { Assert-WindowsSigned "$files/Glint.exe", "$files/GlintSetup.exe" }
    Set-Content $record $made -NoNewline -Encoding ascii
    Copy-Item "$files/GlintSetup.exe" $setup -Force
    Compress-Archive -Path $inZip -DestinationPath $zip -Force
    foreach ($f in $setup, $zip) { (Get-FileHash $f -Algorithm SHA256).Hash.ToLower() | Set-Content "$f.sha256" -NoNewline -Encoding ascii }
    Get-SetupKey | Set-Content "$out/GlintSetup.source.sha256" -NoNewline -Encoding ascii
    Remove-Item $files -Recurse -Force
    Get-ChildItem $out | ForEach-Object { "{0,-32} {1,8:N1} MB" -f $_.Name, ($_.Length / 1MB) }
}

function Add-LinuxFiles {
    # Parsed here, not with --jq: Windows PowerShell 5.1 drops quotes inside native arguments.
    $prefix = "linux-build-$version-"
    $linTag = (gh api "repos/$Repo/releases?per_page=50" | ConvertFrom-Json) |
        Where-Object { $_.draft -and $_.tag_name.StartsWith($prefix) -and ($_.tag_name.Substring($prefix.Length) -match '^\d+$') } |
        Sort-Object { [int]$_.tag_name.Substring($prefix.Length) } | Select-Object -Last 1 -ExpandProperty tag_name
    if (-not $linTag) {
        throw "No Linux build of $version. Run: gh workflow run linux.yml --repo $Repo --ref main, wait for it, then run this again (or leave out -WithLinux)."
    }
    Write-Host "Linux files from $linTag"
    gh release download $linTag --repo $Repo --dir $out --pattern "Glint-linux-x86_64.AppImage" --pattern "Glint-linux-x86_64.AppImage.sha256" --clobber
    if ($LASTEXITCODE -ne 0) { throw "Could not download the Linux files from $linTag." }
    Assert-Checksum "$out/Glint-linux-x86_64.AppImage"
}

function Assert-Checksum([string]$Path) {
    $want = ((Get-Content "$Path.sha256" -Raw).Trim() -split '\s+')[0]
    $got = (Get-FileHash $Path -Algorithm SHA256).Hash.ToLower()
    if ($want -ne $got) { throw "$(Split-Path $Path -Leaf) does not match its .sha256 ($got, the file says $want). Nothing was published." }
}

function Step-Draft([string]$Commit) {
    Assert-SameBuild $Commit
    $assets = @($setup, "$setup.sha256", "$out/GlintSetup.source.sha256", $zip, "$zip.sha256")
    if ($WithLinux) {
        Add-LinuxFiles
        $assets += "$out/Glint-linux-x86_64.AppImage", "$out/Glint-linux-x86_64.AppImage.sha256"
    }
    $text = if ($Notes) { $Notes } else { $title }
    $text += "`n`nSource code`nhttps://github.com/$Repo/tree/$tag"
    $text += "`n`nSHA-256`n" + ((@($setup, $zip) | ForEach-Object { "{0}  {1}" -f (Get-FileHash $_ -Algorithm SHA256).Hash.ToLower(), (Split-Path $_ -Leaf) }) -join "`n")
    gh release create $tag @assets --repo $Repo --target $Commit --title $title --notes $text --draft
    if ($LASTEXITCODE -ne 0) { throw "Could not make the draft. If $tag already exists, raise the version first." }
    Write-Host "The draft $tag is on $Repo. Nobody sees it yet."
}

function Get-Draft([string]$Commit) {
    Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory $out -Force | Out-Null
    gh release download $tag --repo $Repo --dir $out
    if ($LASTEXITCODE -ne 0) { throw "Could not download the draft $tag from $Repo." }
    Assert-Checksum $setup
    Assert-Checksum $zip
    if (-not $BuiltHere) {
        foreach ($f in $setup, $zip) {
            gh attestation verify $f --repo $Repo --signer-workflow "$Repo/.github/workflows/release.yml" --source-digest $Commit --deny-self-hosted-runners
            if ($LASTEXITCODE -ne 0) { throw "GitHub has no proof that it built $(Split-Path $f -Leaf) from $Commit. Nothing was published." }
        }
    }
}

function Step-Publish {
    $open = "$out/open"
    try {
        Expand-Archive $zip $open -Force
        if ((Get-FileHash "$open/GlintSetup.exe").Hash -ne (Get-FileHash $setup).Hash) { throw "The GlintSetup.exe in the zip is another file than the one beside it. Nothing was published." }
        if ($Publisher) { Assert-WindowsSigned "$open/Glint.exe", $setup }
    } finally { Remove-Item $open -Recurse -Force -ErrorAction SilentlyContinue }

    $need = @("GlintSetup.exe", "Glint-windows-x64.zip", "Glint-windows-x64.zip.sha256")
    if ($WithLinux) { $need += "Glint-linux-x86_64.AppImage", "Glint-linux-x86_64.AppImage.sha256" }
    if ($signing) {
        if ((Get-GlintIndexNumber "$root/plugins/index.json") -eq 0) { throw "plugins\index.json has no valid signature (docs\dev.md, Signing). Nothing was published." }
        Add-GlintSignature $zip "Glint-windows-x64.zip $version"
        gh release upload $tag "$zip.minisig" --repo $Repo --clobber
        if ($LASTEXITCODE -ne 0) { throw "Could not add the signature to the draft $tag. It was NOT published." }
        $need += "Glint-windows-x64.zip.minisig"
    } else { Write-Warning "This release has no minisign signature: src-tauri\src\signing_keys.rs has no keys yet (docs\dev.md, Signing)." }

    $draft = (gh api "repos/$Repo/releases?per_page=30" | ConvertFrom-Json) | Where-Object { $_.tag_name -eq $tag } | Select-Object -First 1
    $have = @($draft.assets | Where-Object { $_.size -gt 0 } | ForEach-Object { $_.name })
    $lack = $need | Where-Object { $have -notcontains $_ }
    if ($draft.name -ne $title) { throw "The draft $tag is called '$($draft.name)', not '$title'. It was NOT published. Correct it: gh release edit $tag --repo $Repo --title '$title'" }
    if ($lack) { throw "The draft $tag lacks: $($lack -join ', '). It was NOT published. Add them, then: gh release edit $tag --repo $Repo --draft=false --latest" }
    gh release edit $tag --repo $Repo --draft=false --latest
    if ($LASTEXITCODE -ne 0) { throw "Could not publish the draft $tag." }
    Write-Host "Published https://github.com/$Repo/releases/tag/$tag"
}

if ($Publisher -and $Step -eq "all" -and -not $NoPublish) { throw "A signed release has a stop between build and package. Use -Step (docs\dev.md, Release)." }
. "$root/tools/signing.ps1"
$signing = Test-GlintSigning
if ($signing -and $publishing -and $Step -ne "draft") { Get-GlintSecretKey | Out-Null }
$commit = if ($publishing) { Get-ReleaseCommit } else { "" }

switch ($Step) {
    "build" { Step-Build; Write-Host "Built into $files. Sign Glint.exe and GlintSetup.exe there, then: .\release.ps1 -Step package" }
    "package" { Step-Package }
    "draft" { Step-Draft $commit }
    "publish" { Get-Draft $commit; Step-Publish }
    "all" {
        Step-Build
        Step-Package
        if ($NoPublish) {
            Write-Host "Packaged in $out (not published)."
            if ($signing -and -not $DevTag) { Write-Host "Sign Glint-windows-x64.zip before you publish it: docs\dev.md, Signing." }
            break
        }
        Step-Draft $commit
        Step-Publish
    }
}
