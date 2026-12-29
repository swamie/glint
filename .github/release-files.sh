#!/usr/bin/env bash
set -euo pipefail
repo=${GLINT_PUBLIC_REPO:-swamie/glint}
tag=${1:-}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bad=0
ok() { echo "  ok      $1"; }
wrong() { echo "  WRONG   $1"; bad=1; }
get() { curl -sS -L --fail --retry 3 --max-time 300 -A Glint-release-check "$@"; }

api="https://api.github.com/repos/$repo/releases/latest"
[ -z "$tag" ] || api="https://api.github.com/repos/$repo/releases/tags/$tag"
get -H "Accept: application/vnd.github+json" ${GH_TOKEN:+-H "Authorization: Bearer $GH_TOKEN"} -o "$work/release.json" "$api" || { echo "Could not ask GitHub for ${tag:-the latest release} of $repo"; exit 2; }
field() { python3 -I -c 'import json, sys; r = json.load(open(sys.argv[1])); print(r["tag_name"] if len(sys.argv) < 3 else next((a["size"] for a in r["assets"] if a["name"] == sys.argv[2]), -1))' "$work/release.json" "$@"; }
name=$(field)
echo "Release $name on $repo"

for f in GlintSetup.exe Glint-windows-x64.zip; do
  size=$(field "$f")
  if [ "$size" -lt 0 ]; then wrong "$f is missing"; continue; fi
  if [ "$(field "$f.sha256")" -lt 0 ]; then wrong "$f.sha256 is missing"; continue; fi
  if ! get -o "$work/$f" "https://github.com/$repo/releases/download/$name/$f" || ! get -o "$work/$f.sha256" "https://github.com/$repo/releases/download/$name/$f.sha256"; then wrong "$f cannot be downloaded"; continue; fi
  have=$(stat -c %s "$work/$f") sum=$(sha256sum "$work/$f" | cut -c1-64) said=$(grep -oiE '[0-9a-f]{64}' "$work/$f.sha256" | head -1 | tr A-F a-f || true)
  if [ "$have" != "$size" ] || [ "$have" -lt 1000000 ]; then wrong "$f: $have bytes arrived, GitHub lists $size"
  elif [ "$sum" != "$said" ]; then wrong "$f: its SHA-256 is $sum, $f.sha256 says ${said:-nothing}"
  else ok "$f ($size bytes, SHA-256 as published)"; fi
done
if [ -s "$work/Glint-windows-x64.zip" ]; then
  if python3 -I -c 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); sys.exit(1) if z.testzip() else print("\n".join(z.namelist()))' "$work/Glint-windows-x64.zip" >"$work/list" 2>/dev/null; then
    for f in Glint.exe WebView2Loader.dll; do if grep -qixF "$f" "$work/list"; then ok "$f in the zip"; else wrong "$f is not in the zip"; fi; done
  else wrong "Glint-windows-x64.zip is damaged"; fi
fi
if [ "$bad" = 1 ]; then echo "This release is broken for players: updates or new installs fail."; exit 1; fi
echo "All files are there and whole."
