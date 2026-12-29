use crate::signing_keys::{IN_USE, SPARE};
use minisign_verify::{PublicKey, Signature};

pub const REFUSE_MISSING: bool = false;

pub const INDEX: &str = "plugins/index.json";
pub const ENDING: &str = ".minisig";

pub const E_UPDATE: &str = "The update is not signed by the people who make Glint, so it was not installed.";
pub const E_UPDATE_FETCH: &str = "The update's signature could not be downloaded, so it was not installed. Try again in a moment.";
pub const E_INDEX: &str = "The plugin list is not signed by the people who make Glint, so it was not used. If a plugin was just updated, try again in a few minutes.";

pub struct Rules {
    keys: Vec<&'static str>,
    refuse_missing: bool,
}

#[derive(Debug, PartialEq)]
enum Found {
    NoKeys,
    Missing,
    Good { key: &'static str, value: String },
}

impl Rules {
    pub fn built_in() -> Rules {
        Rules { keys: [IN_USE, SPARE].into_iter().filter(|k| !k.is_empty()).collect(), refuse_missing: REFUSE_MISSING }
    }

    pub fn on(&self) -> bool {
        !self.keys.is_empty()
    }

    fn check(&self, file: &[u8], signature: Option<&str>, name: &str) -> Result<Found, String> {
        if !self.on() {
            return Ok(Found::NoKeys);
        }
        let Some(text) = signature else {
            return if self.refuse_missing { Err("it has no signature".into()) } else { Ok(Found::Missing) };
        };
        let signature = Signature::decode(text).map_err(|e| format!("its signature cannot be read: {e}"))?;
        let made_by = |k: &&&'static str| PublicKey::from_base64(k).is_ok_and(|key| key.verify(file, &signature, false).is_ok());
        let key = self.keys.iter().find(made_by).ok_or("its signature is for other content, or made with a key this Glint does not know")?;
        let signed_as = signature.trusted_comment();
        let value = signed_as.strip_prefix(name).and_then(|rest| rest.strip_prefix(' ')).ok_or(format!("its signature is for \"{signed_as}\", not for {name}"))?;
        Ok(Found::Good { key, value: value.to_string() })
    }

    pub fn update(&self, file: &[u8], signature: Option<&str>, asset: &str, version: &str) -> Result<String, String> {
        Ok(match self.check(file, signature, asset)? {
            Found::NoKeys => "this Glint has no signing keys, so only the checksum was checked".into(),
            Found::Missing => format!("Glint {version} has no signature, so only the checksum was checked"),
            Found::Good { value, .. } if value != version => return Err(format!("it is signed as version {value}, not {version}")),
            Found::Good { key, .. } => format!("the signature of Glint {version} is right ({})", if key == self.keys[0] { "main key" } else { "spare key" }),
        })
    }

    pub fn index(&self, file: &[u8], signature: Option<&str>, newest: &str) -> Result<Option<String>, String> {
        let Found::Good { key, value } = self.check(file, signature, INDEX)? else { return Ok(None) };
        let number: u64 = value.parse().map_err(|_| format!("its signature has no number: \"{value}\""))?;
        let seen = newest.split_once(' ').filter(|(_, by)| self.keys.contains(by)).and_then(|(n, _)| n.parse().ok()).unwrap_or(0u64);
        if number < seen {
            return Err(format!("it is an old one: number {number}, and this PC has seen {seen}"));
        }
        Ok((number > seen).then(|| format!("{number} {key}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    macro_rules! made {
        ($file:literal) => {
            include_str!(concat!("../testdata/signed/", $file))
        };
    }
    const MAIN: &str = made!("test-only-in-use.pub");
    const SECOND: &str = made!("test-only-spare.pub");
    const UNKNOWN: &str = made!("test-only-unknown.pub");
    const APP: &str = made!("app.zip");
    const LIST: &str = made!("index.json");
    const ZIP: &str = "Glint-windows-x64.zip";

    fn key(pub_file: &'static str) -> &'static str {
        pub_file.lines().nth(1).unwrap()
    }

    fn rules(keys: &[&'static str], refuse_missing: bool) -> Rules {
        Rules { keys: keys.to_vec(), refuse_missing }
    }

    fn both() -> Rules {
        rules(&[key(MAIN), key(SECOND)], false)
    }

    #[test]
    fn an_update_is_installed_only_with_the_right_signature_or_for_now_with_none() {
        let good = made!("app-2.8.0.minisig");
        let windows = good.replace('\n', "\r\n");
        let changed = APP.replace("stands", "Stands");
        let relabelled = made!("app-2.7.9.minisig").replace("2.7.9", "2.8.0");
        let half = &good[..good.len() / 2];
        let cases: &[(&str, &str, Option<&str>, bool)] = &[
            ("the right one", APP, Some(good), true),
            ("the right one with Windows line ends", APP, Some(&windows), true),
            ("the right one, by the spare key", APP, Some(made!("app-spare.minisig")), true),
            ("one byte of the download changed", &changed, Some(good), false),
            ("nothing in the download", "", Some(good), false),
            ("an old version offered as 2.8.0", APP, Some(made!("app-2.7.9.minisig")), false),
            ("an old version, its comment changed to 2.8.0", APP, Some(&relabelled), false),
            ("signed as the plugin list", APP, Some(made!("app-as-index.minisig")), false),
            ("by an unknown key", APP, Some(made!("app-unknown.minisig")), false),
            ("in minisign's old format", APP, Some(made!("app-old-format.minisig")), false),
            ("an empty signature file", APP, Some(""), false),
            ("a web page instead of a signature", APP, Some("<html>\nNot\nFound\n</html>"), false),
            ("half a signature file", APP, Some(half), false),
            ("no signature", APP, None, true),
        ];
        for (name, file, signature, fine) in cases {
            let got = both().update(file.as_bytes(), *signature, ZIP, "2.8.0");
            assert_eq!(got.is_ok(), *fine, "{name}: {got:?}");
        }
    }

    #[test]
    fn a_plugin_list_is_used_only_when_it_is_signed_and_not_an_old_one() {
        let first = format!("20270101120000 {}", key(MAIN));
        let second = format!("20270102120000 {}", key(MAIN));
        let by_spare = format!("20270103120000 {}", key(SECOND));
        let far = format!("{} {}", u64::MAX, key(UNKNOWN));
        let cases: &[(&str, &str, Option<&str>, &str, Result<Option<&str>, ()>)] = &[
            ("the first one here", LIST, Some(made!("index-1.minisig")), "", Ok(Some(&first))),
            ("a newer one", LIST, Some(made!("index-2.minisig")), &first, Ok(Some(&second))),
            ("the same one again", LIST, Some(made!("index-2.minisig")), &second, Ok(None)),
            ("an old one", LIST, Some(made!("index-1.minisig")), &second, Err(())),
            ("a newer one by the spare key", LIST, Some(made!("index-spare.minisig")), &second, Ok(Some(&by_spare))),
            ("an old one by the main key after that", LIST, Some(made!("index-2.minisig")), &by_spare, Err(())),
            ("a huge number by a key that was taken out", LIST, Some(made!("index-1.minisig")), &far, Ok(Some(&first))),
            ("a note on this PC that cannot be read", LIST, Some(made!("index-1.minisig")), "\0\0", Ok(Some(&first))),
            ("a changed list", "{}", Some(made!("index-1.minisig")), "", Err(())),
            ("by an unknown key", LIST, Some(made!("index-unknown.minisig")), "", Err(())),
            ("signed as an update", LIST, Some(made!("index-as-app.minisig")), "", Err(())),
            ("signed without a number", LIST, Some(made!("index-no-number.minisig")), "", Err(())),
            ("an empty signature file", LIST, Some(""), "", Err(())),
            ("no signature", LIST, None, &second, Ok(None)),
        ];
        for (name, file, signature, newest, want) in cases {
            let got = both().index(file.as_bytes(), *signature, newest);
            assert_eq!(got.as_ref().map(|k| k.as_deref()).map_err(|_| ()), *want, "{name}: {got:?}");
        }
    }

    #[test]
    fn a_missing_signature_is_refused_once_that_is_switched_on() {
        let strict = rules(&[key(MAIN), key(SECOND)], true);
        assert!(strict.update(APP.as_bytes(), None, ZIP, "2.8.0").is_err());
        assert!(strict.index(LIST.as_bytes(), None, "").is_err());
        assert!(strict.update(APP.as_bytes(), Some(made!("app-2.8.0.minisig")), ZIP, "2.8.0").is_ok());
        assert!(rules(&[], true).update(APP.as_bytes(), None, ZIP, "2.8.0").is_ok(), "a Glint without keys can always update");
    }

    #[test]
    fn without_keys_nothing_changes() {
        let none = rules(&[], false);
        assert!(!none.on());
        for signature in [None, Some(""), Some(made!("app-2.8.0.minisig")), Some(made!("app-unknown.minisig"))] {
            assert!(none.update(APP.as_bytes(), signature, ZIP, "2.8.0").is_ok());
            assert_eq!(none.index(LIST.as_bytes(), signature, "20270102120000 x"), Ok(None));
        }
    }

    #[test]
    fn a_release_never_accepts_the_test_keys() {
        let built_in = Rules::built_in();
        for k in &built_in.keys {
            assert!(PublicKey::from_base64(k).is_ok(), "{k} in signing_keys.rs is not a public key");
        }
        assert!(IN_USE.is_empty() || IN_USE != SPARE, "the spare key must be another one");
        for test_key in [MAIN, SECOND, UNKNOWN] {
            assert!(!built_in.keys.contains(&key(test_key)), "a test key is in signing_keys.rs");
        }
        for signature in [made!("app-2.8.0.minisig"), made!("app-spare.minisig"), made!("app-unknown.minisig")] {
            let got = built_in.check(APP.as_bytes(), Some(signature), ZIP);
            assert!(matches!(got, Err(_) | Ok(Found::NoKeys)), "{got:?}");
        }
    }
}
