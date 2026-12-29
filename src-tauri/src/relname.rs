pub fn release_name(title: &str, number: &str) -> String {
    let name = title.trim().strip_prefix("Glint ").unwrap_or("").trim_start_matches('v');
    let plain = name.split('.').count() == 3 && name.split('.').all(|p| (1..=4).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()));
    if plain { name } else { number }.to_string()
}

#[cfg(test)]
mod tests {
    use super::release_name;

    #[test]
    fn the_title_names_the_release() {
        for (title, name) in [("Glint 2.1.1", "2.1.1"), (" Glint v2.1.1 ", "2.1.1"), ("Glint 2.7.2", "2.7.2"), ("", "2.7.2"), ("Glint", "2.7.2"), ("Glint 2.1", "2.7.2"), ("Glint 2.1.x", "2.7.2"), ("Glint 2.1.1<b>", "2.7.2"), ("Big update 2.1.1", "2.7.2")] {
            assert_eq!(release_name(title, "2.7.2"), name, "{title:?}");
        }
    }
}
