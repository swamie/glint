#!/usr/bin/env bash
#   tools/release-check.sh              the public "latest" release (what installed copies see)
#   tools/release-check.sh v0.1.72      one release by tag (a draft too, with gh signed in)
# GLINT_CHECK_LINUX=1 also requires the Linux AppImage, for when Linux comes back.
# Once src-tauri/src/signing_keys.rs holds keys it also checks the signature of the zip, and for the
# latest release that of the public plugin list. That needs minisign (Ubuntu: apt install minisign).
# Needs curl and either gh (signed in, for drafts) or nothing else (public releases).
# Exit code 0 = complete, 1 = something missing or wrongly signed, 2 = could not check.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
repo="${GLINT_PUBLIC_REPO:-swamie/glint}"
tag="${1:-}"

need=(GlintSetup.exe Glint-windows-x64.zip Glint-windows-x64.zip.sha256)
if [ "${GLINT_CHECK_LINUX:-0}" = 1 ]; then
  need+=(Glint-linux-x86_64.AppImage Glint-linux-x86_64.AppImage.sha256)
fi

mapfile -t keys < <(sed -n 's/^pub const \(IN_USE\|SPARE\): &str = "\(..*\)";.*$/\2/p' "$root/src-tauri/src/signing_keys.rs")
if [ "${#keys[@]}" -gt 0 ]; then
  need+=(Glint-windows-x64.zip.minisig)
  command -v minisign >/dev/null 2>&1 || { echo "minisign is needed to check the signature, and it is not installed"; exit 2; }
fi

if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  if [ -n "$tag" ]; then
    # A draft has no tag address yet, so it is found in the list.
    json=$(gh api "repos/$repo/releases?per_page=30" --jq "[.[] | select(.tag_name == \"$tag\")][0]") || { echo "Could not ask GitHub"; exit 2; }
  else
    json=$(gh api "repos/$repo/releases/latest") || { echo "Could not ask GitHub"; exit 2; }
  fi
else
  url="https://api.github.com/repos/$repo/releases/latest"
  [ -n "$tag" ] && url="https://api.github.com/repos/$repo/releases/tags/$tag"
  json=$(curl -sS -L --fail -H "User-Agent: Glint-release-check" -H "Accept: application/vnd.github+json" "$url") || { echo "Could not ask GitHub"; exit 2; }
fi
if [ -z "$json" ] || [ "$json" = "null" ]; then echo "No release ${tag:-latest} on $repo"; exit 1; fi

name=$(printf '%s' "$json" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tag_name",""))')
echo "Release $name on $repo"
bad=0
title=$(printf '%s' "$json" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("name") or "")')
number="${name#v}"
shown=$(sed -n "s/^ *\"${number//./\\.}\": *\"\([0-9.]*\)\".*/\1/p" "$(dirname "$0")/../ui/versions.js")
if [ "$title" = "Glint ${shown:-$number}" ]; then
  echo "  ok      title \"$title\""
else
  echo "  TITLE   \"$title\" should be \"Glint ${shown:-$number}\": gh release edit $name --repo $repo --title \"Glint ${shown:-$number}\""; bad=1
fi
if [ -n "$tag" ]; then
  last=$(curl -sS -L --fail -H "User-Agent: Glint-release-check" "https://api.github.com/repos/$repo/releases/latest" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tag_name","").lstrip("v"))') || last=""
  waiting=$(printf '%s' "$json" | python3 -c 'import json,sys; r=json.load(sys.stdin); print(int(bool(r.get("draft") or r.get("prerelease"))))')
  if [ "$waiting" = 1 ] && [ -n "$last" ] && [ "$(printf '%s\n%s\n' "$last" "$number" | sort -V | tail -1)" != "$number" -o "$last" = "$number" ]; then
    echo "  NUMBER  $number is not higher than the last release, $last: no installed copy would take it"; bad=1
  fi
fi
for f in "${need[@]}"; do
  size=$(printf '%s' "$json" | python3 -c '
import json, sys
for a in json.load(sys.stdin).get("assets", []):
    if a.get("name") == sys.argv[1]:
        print(a.get("size", 0)); break
else:
    print(-1)' "$f")
  if [ "$size" = "-1" ]; then
    echo "  MISSING $f"; bad=1
  elif [ "$size" = "0" ]; then
    echo "  EMPTY   $f"; bad=1
  elif [[ "$f" == *.sha256 ]] && [ "$size" -lt 64 ]; then
    echo "  BAD     $f ($size bytes, a SHA-256 is 64)"; bad=1
  elif [[ "$f" != *.sha256 && "$f" != *.minisig ]] && [ "$size" -lt 1000000 ]; then
    echo "  SMALL   $f ($size bytes)"; bad=1
  else
    echo "  ok      $f ($size bytes)"
  fi
done
if [ "$bad" = 1 ]; then
  echo "This release is not right. Missing files are added with:"
  echo "  gh release upload $name <files> --repo $repo"
  exit 1
fi
echo "All files are there."

if [ "${#keys[@]}" = 0 ]; then
  echo "Not checked: the signature (src-tauri/src/signing_keys.rs has no keys yet)."
  exit 0
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
signed_as() {
  local key
  for key in "${keys[@]}"; do
    minisign -V -Q -m "$1" -x "$1.minisig" -P "$key" 2>/dev/null && return 0
  done
  return 1
}
zip=Glint-windows-x64.zip
if [ -n "$tag" ] && command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  gh release download "$name" --repo "$repo" --dir "$work" --pattern "$zip" --pattern "$zip.minisig" || { echo "Could not download $zip"; exit 2; }
else
  for f in "$zip" "$zip.minisig"; do
    curl -sS -L --fail --retry 2 -o "$work/$f" "https://github.com/$repo/releases/download/$name/$f" || { echo "Could not download $f"; exit 2; }
  done
fi
said=$(signed_as "$work/$zip") || said="nothing by a key that Glint knows"
if [ "$said" != "$zip ${name#v}" ]; then
  echo "  WRONG   the signature of $zip: it says \"$said\", not \"$zip ${name#v}\". Glint refuses this release."
  exit 1
fi
echo "  ok      the signature of $zip ($said)"

[ -z "$tag" ] || exit 0
for f in index.json index.json.minisig; do
  curl -sS -L --fail --retry 2 -o "$work/$f" "https://raw.githubusercontent.com/$repo/main/plugins/$f" || { echo "  MISSING plugins/$f, or GitHub did not answer"; exit 1; }
done
said=$(signed_as "$work/index.json") || said="nothing by a key that Glint knows"
if ! [[ "$said" =~ ^plugins/index\.json\ [0-9]+$ ]]; then
  echo "  WRONG   the signature of plugins/index.json: it says \"$said\". Glint refuses this plugin list."
  exit 1
fi
echo "  ok      the signature of plugins/index.json ($said)"
