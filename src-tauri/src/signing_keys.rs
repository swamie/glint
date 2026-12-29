//! The release scripts read these two lines too: keep their form.
pub const IN_USE: &str = "";
pub const SPARE: &str = "";

const fn looks_right(key: &str) -> bool {
    let k = key.as_bytes();
    k.is_empty() || (k.len() == 56 && k[0] == b'R' && k[1] == b'W')
}

const _: () = assert!(looks_right(IN_USE) && looks_right(SPARE), "a key here is one line of 56 characters that starts with RW");
const _: () = assert!(IN_USE.is_empty() == SPARE.is_empty(), "set both keys or none: without the spare a lost key cannot be replaced");
