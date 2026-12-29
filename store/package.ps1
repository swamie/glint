# Build Glint's Microsoft Store package: dist\store\Glint-<version>-x64.msix, unsigned, as Partner Center
# wants it (Microsoft signs it). The same files stay in dist\store\pkg for store\test-package.ps1.
#
# The package's identity is in store\identity.json. Needs: Rust (GNU toolchain).
# Microsoft's packaging tools are fetched from nuget.org when the Windows SDK is not installed.
# Nothing is uploaded.
#
#   -Local   to try it: Glint-<version>-x64-LOCAL.msix, which does not name a published source. Never for the Store
param([switch]$Local)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$version = (Select-String -Path "$root\src-tauri\Cargo.toml" -Pattern '^version\s*=\s*"(.+)"').Matches[0].Groups[1].Value
$id = Get-Content "$PSScriptRoot\identity.json" -Raw -Encoding UTF8 | ConvertFrom-Json

# The licence promises the source of every package. It is public under the tag of the release.
$source = "https://github.com/swamie/glint/tree/v$version"

$cache = "$root\dist\store-cache"
New-Item -ItemType Directory $cache -Force | Out-Null
function Find-SdkTool([string]$name) {
    $find = {
        Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\$name", "$cache\sdk\bin\10.*\x64\$name" -ErrorAction SilentlyContinue |
            Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
    }
    $tool = & $find
    if (-not $tool) {
        Invoke-WebRequest "https://www.nuget.org/api/v2/package/Microsoft.Windows.SDK.BuildTools/10.0.26100.1742" -OutFile "$cache\sdk.zip" -UseBasicParsing
        Expand-Archive "$cache\sdk.zip" "$cache\sdk" -Force
        $tool = & $find
    }
    if (-not $tool) { throw "$name was not found. Install the Windows SDK." }
    $sig = Get-AuthenticodeSignature $tool.FullName
    if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "O=Microsoft Corporation") { throw "$name is not signed by Microsoft." }
    $tool.FullName
}
function Run([string]$exe) {
    & $exe @args | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "$(Split-Path $exe -Leaf) failed ($LASTEXITCODE)." }
}
$makeappx = Find-SdkTool "makeappx.exe"
$makepri = Find-SdkTool "makepri.exe"

$env:GLINT_BUILD_TAG = ""
Push-Location "$root\src-tauri"
try { cargo build --release --locked --bin glint --features store; if ($LASTEXITCODE -ne 0) { throw "The build failed." } } finally { Pop-Location }
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "$root\src-tauri\target" }

$out = "$root\dist\store"
$pkg = "$out\pkg"
Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory "$pkg\assets" -Force | Out-Null
Copy-Item "$target\release\glint.exe" "$pkg\Glint.exe"
Copy-Item "$target\release\WebView2Loader.dll", "$root\ui\THIRD_PARTY_LICENSES.txt" $pkg
Copy-Item "$PSScriptRoot\assets\*.png" "$pkg\assets"
Copy-Item "$root\LICENSE" "$pkg\LICENSE.txt"
$sourceText = if ($Local) { "This is a local test build and must not be passed on: its source is not published." } else { "The source code this package was built from: $source" }
@"
Glint $version is free software under the GNU General Public License version 3 (LICENSE.txt).
It comes without any warranty.

$sourceText

FFmpeg has its own licence and source: see ffmpeg-SOURCE.txt.
The licences of the other parts are in THIRD_PARTY_LICENSES.txt.
"@ | Set-Content "$pkg\SOURCE.txt" -Encoding utf8

$downloads = Get-Content "$root\src-tauri\src\downloads.rs" -Raw
$ffmpeg = [regex]::Match($downloads, '(?s)const FFMPEG: File = File \{\s*name: "(?<name>[^"]+)",\s*url: "(?<url>[^"]+)",.*?sha256: "(?<sha>[0-9a-f]{64})"')
$ffmpegFiles = [regex]::Matches([regex]::Match($downloads, 'const FFMPEG_FILES[^=]*=\s*\[([^\]]+)\]').Groups[1].Value, '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
if (-not $ffmpeg.Success -or -not $ffmpegFiles) { throw "downloads.rs does not name ffmpeg as this script expects." }
$zip = "$cache\$($ffmpeg.Groups['name'].Value)"
if (-not (Test-Path $zip)) {
    curl.exe -sSL --fail -o $zip $ffmpeg.Groups['url'].Value
    if ($LASTEXITCODE -ne 0) { throw "ffmpeg could not be downloaded." }
}
$zipSha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
if ($zipSha -ne $ffmpeg.Groups['sha'].Value) { Remove-Item $zip; throw "ffmpeg's download does not match its checksum. Run this again." }
Expand-Archive $zip "$out\ff"
foreach ($f in $ffmpegFiles) {
    $found = Get-ChildItem "$out\ff" -Recurse -Filter $f | Select-Object -First 1
    if (-not $found) { throw "$f is not in $(Split-Path $zip -Leaf)." }
    Copy-Item $found.FullName $pkg
}
Copy-Item (Get-ChildItem "$out\ff" -Recurse -Filter "LICENSE*" | Select-Object -First 1).FullName "$pkg\ffmpeg-LICENSE.txt"
Copy-Item (Get-ChildItem "$out\ff" -Recurse -Filter "README*" | Select-Object -First 1).FullName "$pkg\ffmpeg-README.txt"
@"
ffmpeg.exe, ffprobe.exe and their DLLs in this package are the unchanged files from $(Split-Path $zip -Leaf)
(SHA-256 $zipSha), built by Gyan Doshi, https://www.gyan.dev/ffmpeg/builds/.
They are licensed under the GNU General Public License version 3: see ffmpeg-LICENSE.txt.
Glint runs them as separate programs.

Source code of FFmpeg: the address after "Source Code" in ffmpeg-README.txt. It names the exact commit.
Source code of the libraries in it: from their makers. ffmpeg-README.txt lists them at its end, with their versions.
The download this comes from holds neither the build scripts nor the source of the libraries.
"@ | Set-Content "$pkg\ffmpeg-SOURCE.txt" -Encoding utf8

$xml = Get-Content "$PSScriptRoot\AppxManifest.xml" -Raw -Encoding UTF8
$values = @{ name = $id.name; publisher = $id.publisher; publisherDisplayName = $id.publisherDisplayName; displayName = $id.displayName; version = "$version.0" }
foreach ($k in $values.Keys) { $xml = $xml.Replace("{$k}", [Security.SecurityElement]::Escape($values[$k])) }
[IO.File]::WriteAllText("$pkg\AppxManifest.xml", $xml)

Run $makepri createconfig /cf "$out\priconfig.xml" /dq en-US /pv 10.0.0 /o
$pri = [xml](Get-Content "$out\priconfig.xml" -Raw)
$split = $pri.SelectSingleNode("/resources/packaging")
if ($split) { [void]$split.ParentNode.RemoveChild($split) }
$pri.Save("$out\priconfig.xml")
Run $makepri new /pr $pkg /cf "$out\priconfig.xml" /mn "$pkg\AppxManifest.xml" /of "$pkg\resources.pri" /o
$msix = "$out\Glint-$version-x64$(if ($Local) { "-LOCAL" }).msix"
Run $makeappx pack /d $pkg /p $msix /o
Remove-Item "$out\ff", "$out\priconfig.xml" -Recurse -Force

"{0}  {1:N1} MB" -f $msix, ((Get-Item $msix).Length / 1MB)
"SHA-256 $((Get-FileHash $msix -Algorithm SHA256).Hash.ToLower())"
if ($Local) { Write-Host "LOCAL PACKAGE: not for submission." } else { Write-Host "Submit it only once $source is there: SOURCE.txt in the package points to it." }
if ($id.test) { Write-Host "TEST IDENTITY: not for submission. Put the values from Partner Center in store\identity.json first." }
