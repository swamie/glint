#!/usr/bin/env bash
# Needs cargo (serde, serde_json and minisign-verify, versions from Cargo.lock).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="${1:-$(mktemp -d)}"
[ $# -gt 0 ] || trap 'rm -rf "$work"' EXIT
mkdir -p "$work/src" "$work/bin"
data="$root/src-tauri/testdata/signed"

cp "$root/tools/testdata/update-271.rs" "$work/src/update_271.rs"
cp "$root"/src-tauri/src/{update,trial,rangedl,signed,signing_keys,relname,vername}.rs "$work/src/"
cp "$root/ui/versions.js" "$work/src/"; sed -i 's#\.\./\.\./ui/versions.js#versions.js#' "$work/src/vername.rs" "$work/src/relname.rs"
mkdir -p "$work/testdata"; cp -r "$data" "$work/testdata/"
sed -i 's/Glint-linux-x86_64.AppImage/Glint-windows-x64.zip/' "$work/src/update.rs" "$work/src/update_271.rs"
mkdir -p "$work/src/keyed"
cp "$work"/src/{update,signed}.rs "$work/src/keyed/"
sed -i 's/crate::signed/super::signed/' "$work/src/keyed/update.rs"
sed -i 's/crate::signing_keys/super::signing_keys/; s#\.\./testdata#../../testdata#' "$work/src/keyed/signed.rs"
main=$(tail -1 "$data/test-only-in-use.pub"); spare=$(tail -1 "$data/test-only-spare.pub")
sed "s#IN_USE: &str = \".*\"#IN_USE: \&str = \"$main\"#; s#SPARE: &str = \".*\"#SPARE: \&str = \"$spare\"#" "$work/src/signing_keys.rs" > "$work/src/keyed/signing_keys.rs"

cat > "$work/Cargo.toml" <<'T'
[package]
name = "signature-test"
version = "2.7.1"
edition = "2021"
[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
minisign-verify = "0.3.2"
[workspace]
T
echo 'fn main() { println!("cargo:rustc-env=GLINT_BUILD_TAG="); }' > "$work/build.rs"
cat > "$work/bin/curl" <<'T'
#!/usr/bin/env bash
to=/dev/stdout; url=
while [ $# -gt 0 ]; do case "$1" in -o) to="$2"; shift ;; https://*) url="$1" ;; esac; shift; done
echo "$url" >> "$WEB/asked"
[ -f "$WEB/${url##*/}" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }
cat "$WEB/${url##*/}" > "$to"
T
chmod +x "$work/bin/curl"

cat > "$work/src/lib.rs" <<'T'
#![allow(dead_code, unused_imports, clippy::all)]
mod util {
    use std::path::{Path, PathBuf};
    use std::process::Command;
    pub static LOG: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
    pub fn log(m: &str) { LOG.lock().unwrap().push_str(&format!("{m}\n")); }
    pub fn data_dir() -> PathBuf { PathBuf::from(std::env::var_os("WEB").unwrap()).join("data") }
    pub fn tmp_dir() -> PathBuf { data_dir() }
    pub fn unix_ms() -> u64 { std::time::UNIX_EPOCH.elapsed().unwrap().as_millis() as u64 }
    pub fn new_id() -> String { "work".into() }
    pub fn last_lines(b: &[u8], _: usize) -> String { String::from_utf8_lossy(b).trim().into() }
    pub fn hidden_cmd(p: &Path) -> Command { Command::new(p.to_string_lossy().trim_end_matches(".exe")) }
    pub fn write_atomic(p: &Path, d: impl AsRef<[u8]>) -> std::io::Result<()> { std::fs::write(p, d) }
    pub fn same_path(a: &Path, b: &Path) -> bool { a == b }
}
mod store { pub const ON: bool = false; pub const NOT_HERE: &str = ""; }
mod plat {
    pub fn own_program() -> Option<std::path::PathBuf> { None }
    pub fn which(_: &[&str]) -> Option<std::path::PathBuf> { Some("sha256sum".into()) }
    pub fn clean_env(_: &mut std::process::Command) {}
}
mod win {
    pub fn wait_for_exit(_: u32, _: u32) -> bool { true }
    pub fn process_alive(_: u32) -> bool { false }
    pub fn process_paths() -> Vec<String> { vec![] }
}
mod games {
    #[derive(Default)] pub struct Game { pub name: String, pub exe: String, pub x: () }
    pub fn game_among(_: &[String], _: &[Game]) -> Option<String> { None }
}
mod comeback { pub const AFTER_WINDOWS: &str = "--after-windows"; pub const BACK: &str = "--comeback"; }
mod relname; mod vername; mod rangedl; mod trial; mod signed; mod signing_keys; mod update; mod update_271;
mod keyed { pub mod signed; pub mod signing_keys; pub mod update; }

#[cfg(test)]
mod end_to_end {
    use std::fs;
    use std::path::PathBuf;
    use std::process::Command;
    const ZIP: &str = "Glint-windows-x64.zip";
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// A release with `zip`, its checksum and `signature`, as GitHub would list it.
    fn release(zip: &[u8], signature: Option<&str>) -> PathBuf {
        let web = PathBuf::from(std::env::var_os("WEB").unwrap());
        let _ = fs::remove_dir_all(&web);
        fs::create_dir_all(web.join("data")).unwrap();
        fs::write(web.join(ZIP), zip).unwrap();
        let sum = Command::new("sha256sum").arg(web.join(ZIP)).output().unwrap().stdout;
        let sum = String::from_utf8(sum).unwrap()[..64].to_string();
        fs::write(web.join(format!("{ZIP}.sha256")), &sum).unwrap();
        let mut files = vec!["GlintSetup.exe".to_string(), "GlintSetup.exe.sha256".into(), "GlintSetup.source.sha256".into()];
        if let Some(text) = signature {
            files.push(format!("{ZIP}.minisig"));
            if text != "not there" {
                fs::write(web.join(format!("{ZIP}.minisig")), text).unwrap();
            }
        }
        files.extend([ZIP.to_string(), format!("{ZIP}.sha256")]);
        let files: Vec<_> = files.iter().map(|n| serde_json::json!({ "name": n, "browser_download_url": format!("https://github.com/swamie/glint/releases/download/v2.8.0/{n}"),
            "size": fs::metadata(web.join(n)).map_or(9, |m| m.len()), "digest": if n == ZIP { format!("sha256:{sum}") } else { "sha256:0".into() } })).collect();
        fs::write(web.join("latest"), serde_json::json!({ "tag_name": "v2.8.0", "body": "Notes", "html_url": "https://github.com/swamie/glint", "assets": files }).to_string()).unwrap();
        web
    }

    fn asked_for_signature(web: &PathBuf) -> bool {
        fs::read_to_string(web.join("asked")).unwrap().contains(".minisig")
    }

    #[test]
    fn glint_271_updates_as_before() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let new: Vec<u8> = (0..1_500_000u32).map(|i| (i % 251) as u8).collect();
        let mut seen = Vec::new();
        for signature in [None, Some("anything")] {
            let web = release(&new, signature);
            let glint = web.join("data").join("glint");
            fs::write(&glint, "old").unwrap();
            std::env::set_var("APPIMAGE", &glint);
            let mut info = crate::update_271::check();
            assert_eq!((info.available, info.error.as_str(), info.latest.as_str(), info.size), (true, "", "2.8.0", 1_500_000), "{info:?}");
            assert_eq!(crate::update_271::install_into(&info, &web.join("data"), &mut |_| {}), Ok(()));
            assert!(fs::read(&glint).unwrap() == new, "the new file is in place");
            assert!(!asked_for_signature(&web));
            info.checked = 0;
            seen.push(format!("{info:?}"));
        }
        assert_eq!(seen[0], seen[1], "what 2.7.1 reads from the release");
    }

    /// The test download is too small to be a Glint, which is looked at right after the signature.
    const PASSED: &str = "The update could not be read";

    macro_rules! install {
        ($update:path, $zip:expr, $signature:expr) => {{
            use $update as update;
            let web = release($zip.as_bytes(), $signature);
            let glint = web.join("data").join("glint");
            fs::write(&glint, "old").unwrap();
            std::env::set_var("APPIMAGE", &glint);
            let info = update::check(false);
            assert!(info.available, "{info:?}");
            let got = update::install_into(&info, &web.join("data"), &mut |_| {}).unwrap_err();
            assert_eq!(fs::read_to_string(&glint).unwrap(), "old");
            (got, asked_for_signature(&web))
        }};
    }

    #[test]
    fn a_glint_with_keys() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        macro_rules! made { ($f:literal) => { include_str!(concat!("../testdata/signed/", $f)) } }
        use crate::keyed::signed::{E_UPDATE, E_UPDATE_FETCH};
        let app = made!("app.zip");
        let swapped = app.replace("stands", "Stands");
        for (name, zip, signature, want) in [
            ("right", app, Some(made!("app-2.8.0.minisig")), PASSED),
            ("spare key", app, Some(made!("app-spare.minisig")), PASSED),
            ("none", app, None, PASSED),
            ("download and checksum replaced", swapped.as_str(), Some(made!("app-2.8.0.minisig")), E_UPDATE),
            ("an old version offered as new", app, Some(made!("app-2.7.9.minisig")), E_UPDATE),
            ("unknown key", app, Some(made!("app-unknown.minisig")), E_UPDATE),
            ("empty", app, Some(""), E_UPDATE),
            ("listed, but it does not arrive", app, Some("not there"), E_UPDATE_FETCH),
        ] {
            assert_eq!(install!(crate::keyed::update, zip, signature), (want.to_string(), signature.is_some()), "{name}");
        }
    }

    #[test]
    fn a_glint_without_keys_never_asks_for_a_signature() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        if crate::signed::Rules::built_in().on() {
            return;
        }
        crate::util::LOG.lock().unwrap().clear();
        for signature in [None, Some(""), Some("not there")] {
            assert_eq!(install!(crate::update, "anything", signature), (PASSED.to_string(), false));
        }
        let lines = crate::util::LOG.lock().unwrap().matches("signing keys").count();
        assert_eq!(lines, 3, "one line for each install");
    }
}
T
cp "$root/src-tauri/Cargo.lock" "$work/Cargo.lock"
cd "$work"
WEB="$work/web" PATH="$work/bin:$PATH" cargo test --offline -j 2 -- end_to_end:: signed::tests --skip keyed::
