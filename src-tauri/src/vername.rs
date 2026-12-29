const LIST: &str = include_str!("../../ui/versions.js");
pub const REAL: &str = env!("CARGO_PKG_VERSION");

fn pairs() -> impl Iterator<Item = (&'static str, &'static str)> {
    LIST.lines().filter_map(|l| {
        let mut words = l.trim().strip_prefix('"')?.split('"');
        Some((words.next()?, words.nth(1)?))
    })
}

pub fn known(real: &str) -> Option<&'static str> {
    pairs().find(|(number, _)| *number == real).map(|(_, name)| name)
}

pub fn of(real: &str) -> String {
    known(real).unwrap_or(real).to_string()
}

pub fn both(real: &str) -> String {
    match known(real) {
        Some(name) if name != real => format!("{name} ({real})"),
        _ => real.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn number(v: &str) -> Vec<u32> {
        v.split('.').map(|p| p.parse().expect(v)).collect()
    }

    #[test]
    fn this_version_has_a_name() {
        assert!(known(REAL).is_some(), "Add {REAL} and its name to ui/versions.js");
    }

    #[test]
    fn names_rise_with_the_numbers() {
        let all: Vec<_> = pairs().collect();
        assert_eq!(all[0], ("2.0.0", "2.0.0"));
        assert!(all.len() >= 13);
        for w in all.windows(2) {
            assert!(number(w[0].0) < number(w[1].0) && number(w[0].1) < number(w[1].1), "{w:?}");
        }
    }

    #[test]
    fn a_report_shows_both() {
        assert_eq!(both("2.7.1"), "2.1.0 (2.7.1)");
        assert_eq!(both("2.0.0"), "2.0.0");
        assert_eq!(both("99.0.0"), "99.0.0");
        assert_eq!(of("2.6.0"), "2.0.9");
        assert_eq!(of("0.1.70"), "0.1.70");
    }
}
