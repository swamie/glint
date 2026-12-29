#!/usr/bin/env bash
# PARKED since 2026-12-11: Glint is Windows only. Publish with release.ps1 on Windows instead.
# Kept for when Linux comes back; it refuses to run unless GLINT_LINUX=1 is set.
#
#   tools/publish-release.sh                  publish v<version from src-tauri/Cargo.toml>
#   tools/publish-release.sh --notes "text"   release notes (GitHub and Glint's update prompt)
#   tools/publish-release.sh --dry-run        fetch and check everything, publish nothing
#   tools/publish-release.sh --allow-different-commits
#                                             publish although the two builds were made from different commits
set -euo pipefail
if [ "${GLINT_LINUX:-0}" != 1 ]; then
  echo "Linux is parked: publish with .\\release.ps1 on Windows. (GLINT_LINUX=1 runs this anyway.)"
  exit 2
fi
pub_repo="${GLINT_PUBLIC_REPO:-swamie/glint}"
root="$(cd "$(dirname "$0")/.." && pwd)"
# The drafts are in the repository this is a clone of. The source of the release has to be on main of $pub_repo already.
src_repo="${GLINT_BUILD_REPO:-$(cd "$root" && gh repo view --json nameWithOwner --jq .nameWithOwner)}"
notes=""
dry=0
mixed=0
while [ $# -gt 0 ]; do
  case "$1" in
    --notes) notes="$2"; shift 2 ;;
    --dry-run) dry=1; shift ;;
    --allow-different-commits) mixed=1; shift ;;
    *) echo "Unknown option $1"; exit 2 ;;
  esac
done

version=$(sed -n 's/^version *= *"\(.*\)"/\1/p' "$root/src-tauri/Cargo.toml" | head -1)
tag="v$version"
name=$(sed -n "s/^ *\"${version//./\\.}\": *\"\([0-9.]*\)\".*/\1/p" "$root/ui/versions.js")
[ -n "$name" ] || { echo "ui/versions.js has no name for $version. Add a line with the number and the name players see."; exit 1; }
echo "Glint $name ($version)"

if gh api "repos/$pub_repo/releases/tags/$tag" >/dev/null 2>&1; then
  echo "$tag is already published on $pub_repo. Raise the version first."; exit 1
fi

# (The REST list leaves out new drafts at times; gh release list sees them, each is then read by its own address.)
drafts=$(for t in $(gh release list --repo "$src_repo" --limit 100 --json tagName,isDraft -q '.[] | select(.isDraft) | .tagName' | grep -F -- "-$version-"); do
  gh api "$(gh release view "$t" --repo "$src_repo" --json apiUrl -q .apiUrl)"; echo; done | python3 -c 'import json, sys; print(json.dumps([json.loads(l) for l in sys.stdin if l.strip()]))')
pick() {
  printf '%s' "$drafts" | python3 -c '
import json, sys
prefix = sys.argv[1]
best = None
for r in json.load(sys.stdin):
    t = r.get("tag_name", "")
    if r.get("draft") and t.startswith(prefix):
        run = t[len(prefix):]
        if run.isdigit() and (best is None or int(run) > best[0]):
            best = (int(run), t, r.get("target_commitish", ""))
if best: print(best[1], best[2])' "$1"
}
read -r win_tag win_sha <<<"$(pick "build-$version-")" || true
read -r lin_tag lin_sha <<<"$(pick "linux-build-$version-")" || true
missing=0
if [ -z "${win_tag:-}" ]; then echo "No Windows build of $version. Run: gh workflow run windows.yml --repo $src_repo --ref main"; missing=1; fi
if [ -z "${lin_tag:-}" ]; then echo "No Linux build of $version. Run: gh workflow run linux.yml --repo $src_repo --ref main"; missing=1; fi
[ "$missing" = 1 ] && { echo "Not published: a release must have Glint for both Windows and Linux."; exit 1; }
echo "Windows: $win_tag ($win_sha)"
echo "Linux:   $lin_tag ($lin_sha)"
if [ "$win_sha" != "$lin_sha" ]; then
  if [ "$mixed" != 1 ]; then
    echo "Not published: the two builds come from different commits, so Windows and Linux would not be the same $version."
    echo "Run the older build's workflow again on main, or pass --allow-different-commits if nothing in the app changed in between."
    exit 1
  fi
  echo "WARNING: the two builds come from different commits (allowed by --allow-different-commits)."
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
gh release download "$win_tag" --repo "$src_repo" --dir "$work" --pattern 'GlintSetup.exe' --pattern 'GlintSetup.exe.sha256' --pattern 'GlintSetup.source.sha256' --pattern 'Glint-windows-x64.zip' --pattern 'Glint-windows-x64.zip.sha256'
gh release download "$lin_tag" --repo "$src_repo" --dir "$work" --pattern 'Glint-linux-x86_64.AppImage' --pattern 'Glint-linux-x86_64.AppImage.sha256'
files=(GlintSetup.exe Glint-windows-x64.zip Glint-windows-x64.zip.sha256 Glint-linux-x86_64.AppImage Glint-linux-x86_64.AppImage.sha256)
for f in "${files[@]}"; do [ -s "$work/$f" ] || { echo "Missing after download: $f"; exit 1; }; done
for f in GlintSetup.exe.sha256 GlintSetup.source.sha256; do if [ -s "$work/$f" ]; then files+=("$f"); fi; done
for f in Glint-windows-x64.zip Glint-linux-x86_64.AppImage; do
  want=$(awk '{print tolower($1)}' "$work/$f.sha256")
  got=$(sha256sum "$work/$f" | awk '{print $1}')
  [ "$want" = "$got" ] || { echo "$f does not match its .sha256 ($got, file says $want)"; exit 1; }
  echo "checksum ok: $f"
done

if [ "$dry" = 1 ]; then echo "Dry run: everything is there, nothing published."; exit 0; fi

[ -n "$notes" ] || notes="Glint $name"
(cd "$work" && gh release create "$tag" "${files[@]}" --repo "$pub_repo" --target main --title "Glint $name" --notes "$notes" --draft)
if ! "$root/tools/release-check.sh" "$tag"; then
  echo "The draft $tag on $pub_repo is incomplete and was NOT published. Fix it, then: gh release edit $tag --repo $pub_repo --draft=false --latest"
  exit 1
fi
gh release edit "$tag" --repo "$pub_repo" --draft=false --latest
echo "Published https://github.com/$pub_repo/releases/tag/$tag (Windows and Linux)"
