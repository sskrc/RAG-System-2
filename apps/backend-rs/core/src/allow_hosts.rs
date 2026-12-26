//! The hosts the admin lets the chat's `http_request` reach unasked
//! (`ai_chat_http_allow_hosts`): how a host is matched against the list, and
//! which lists the settings take. One rule for both, here, so a list the
//! settings take is one the turn reads the same way
//! (open-docs-cleanup-2026-11-24.md).

/// Whether `host` is one the admin listed (`ai_chat_http_allow_hosts`: host
/// names separated by commas or spaces; `*.example.com` takes the names
/// below example.com, not example.com itself).
pub fn host_is_allowed(host: &str, list: &str) -> bool {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    list.split(|c: char| c == ',' || c.is_whitespace()).map(|entry| entry.trim().trim_end_matches('.').to_ascii_lowercase()).any(|entry| {
        match entry.strip_prefix("*.") {
            Some(suffix) => !suffix.is_empty() && host.len() > suffix.len() + 1 && host.ends_with(&format!(".{suffix}")),
            None => !entry.is_empty() && entry == host,
        }
    })
}

/// Whether the list the admin wrote holds only what `host_is_allowed` can use: a name, or `*.` and a name of at least
/// two labels (`*.example.com`, not `*.com` or `*`, which would be every site). There is no list of public suffixes
/// here: a suffix that many people share (`*.github.io`) is the admin's to leave out, and the docs say so. The first
/// entry that is not usable, said.
#[cfg(any(test, feature = "test-support"))]
pub fn allow_hosts_problem(list: &str) -> Option<String> {
    entry_problems(list).next().map(|(_, problem)| problem)
}

/// The first entry of `list` that [`allow_hosts_problem`] does not take, as written.
pub fn first_unusable_entry(list: &str) -> Option<String> {
    entry_problems(list).next().map(|(entry, _)| entry)
}

/// Each entry the rule does not take, with what is wrong with it.
fn entry_problems(list: &str) -> impl Iterator<Item = (String, String)> + '_ {
    list.split(|c: char| c == ',' || c.is_whitespace()).map(str::trim).filter(|entry| !entry.is_empty()).filter_map(|entry| entry_problem(entry).map(|problem| (entry.to_string(), problem)))
}

fn entry_problem(entry: &str) -> Option<String> {
    let name = entry.strip_prefix("*.").unwrap_or(entry);
    let wildcard = name.len() != entry.len();
    let labels: Vec<&str> = name.trim_end_matches('.').split('.').collect();
    let usable_label = |label: &&str| !label.is_empty() && label.len() <= 63 && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && !label.starts_with('-') && !label.ends_with('-');
    if entry.contains('*') && !wildcard || name.contains('*') || !labels.iter().all(usable_label) {
        return Some(format!("{entry}: ホスト名か `*.` で始めたホスト名にしてください (`*` の位置は先頭のラベルだけです)"));
    }
    if wildcard && labels.len() < 2 {
        return Some(format!("{entry}: `*.` の後ろには 2 つ以上のラベル (`*.example.com`) が要ります。`*.com` はすべてのサイトを許すことになります"));
    }
    if !wildcard && labels.len() < 2 && !entry.eq_ignore_ascii_case("localhost") {
        return Some(format!("{entry}: ホスト名は 2 つ以上のラベル (`example.com`) で書いてください"));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The settings refuse a list the matching would read as every site, and
    /// say which entry (open-docs-cleanup-2026-11-24.md).
    #[test]
    fn a_list_that_would_be_every_site_is_named() {
        for good in ["", "example.com, *.docs.example.org", "localhost api.example.com"] {
            assert_eq!(first_unusable_entry(good), None, "{good:?}");
        }
        for (list, entry) in [("example.com *.com", "*.com"), ("*", "*"), ("intranet", "intranet"), ("a.*.example.com", "a.*.example.com"), ("ex ample.com", "ex")] {
            assert_eq!(first_unusable_entry(list).as_deref(), Some(entry), "{list:?}");
            assert!(allow_hosts_problem(list).unwrap().starts_with(entry), "{list:?}");
        }
    }
}
