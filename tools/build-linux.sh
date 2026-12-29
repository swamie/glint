#!/usr/bin/env bash
#   tools/build-linux.sh              all three
#   tools/build-linux.sh appimage     only the named ones (appimage, deb, rpm)
#
# Needs: Rust, the Tauri CLI (cargo install tauri-cli --version "^2" --locked, or npm i -g @tauri-apps/cli),
# and the build packages listed in docs/dev.md (webkit2gtk 4.1, gtk3, libayatana-appindicator, librsvg).
# The AppImage carries the GStreamer plugins installed on the build machine (the window's sounds and
# video need them). So build it on a machine WITHOUT gstreamer1.0-libav and gstreamer1.0-plugins-ugly,
# and with gstreamer1.0-plugins-base, -good, -bad and gstreamer1.0-pulseaudio. The workflow checks this.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"
if ! pkg-config --exists gstreamer-1.0 gstreamer-video-1.0 gstreamer-gl-1.0 2>/dev/null; then
  if [ -n "${GITHUB_ACTIONS:-}" ]; then
    sudo apt-get install -y libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev libgstreamer-plugins-bad1.0-dev
  else
    echo "Install the GStreamer dev packages (libgstreamer1.0-dev, libgstreamer-plugins-base1.0-dev, libgstreamer-plugins-bad1.0-dev)."; exit 1
  fi
fi
bundles="${*:-appimage deb rpm}"
tauri="cargo tauri"
command -v tauri >/dev/null 2>&1 && tauri="tauri"
$tauri build --bundles ${bundles// /,} --features custom-protocol -- --no-default-features
version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
out=target/release/bundle
if ls "$out"/appimage/*.AppImage >/dev/null 2>&1; then
  cp "$out"/appimage/*.AppImage "$out/Glint-linux-x86_64.AppImage"
  (cd "$out" && sha256sum Glint-linux-x86_64.AppImage | cut -d' ' -f1 | tr -d '\n' > Glint-linux-x86_64.AppImage.sha256)
fi
echo "Glint $version for Linux:"
find "$out" -maxdepth 2 -type f \( -name '*.AppImage' -o -name '*.deb' -o -name '*.rpm' \) -exec ls -lh {} \;
