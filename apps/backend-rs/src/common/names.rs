//! Single source of truth for "is this a safe file / directory name".
//!
//! Every place that turns user input into a child name of the virtual tree
//! (uploads, mkdir, rename, writable public shares, AI tools, WebDAV) must go
//! through [`validate_component_name`]. The physical backends re-check on
//! their own as a last line of defence, but the virtual tree itself also
//! relies on names never containing `/`: share path resolution, the AI tools'
//! virtual paths and the photo index's `virtual_path` prefix matching all
//! split on that character.

use std::path::Path;

/// Longest name accepted. Matches the common on-disk limit (ext4 / XFS / NTFS
/// all cap a component at 255 bytes) so a name accepted here can always be
/// materialised by a local backend.
pub const MAX_COMPONENT_BYTES: usize = 255;

/// Reject names that are not a single, plain path component.
///
/// Rejected: empty / whitespace-only names, `.`, `..`, anything containing
/// `/`, `\`, NUL or other control characters, and names longer than
/// [`MAX_COMPONENT_BYTES`]. The error message is safe to return to clients.
pub fn validate_component_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("Invalid name: empty".to_string());
    }
    if name == "." || name == ".." {
        return Err(format!("Invalid name '{name}': reserved"));
    }
    if name.len() > MAX_COMPONENT_BYTES {
        return Err(format!(
            "Invalid name: longer than {MAX_COMPONENT_BYTES} bytes"
        ));
    }
    if name
        .chars()
        .any(|c| c == '/' || c == '\\' || c.is_control())
    {
        return Err(format!(
            "Invalid name '{}': contains a path separator or control character",
            name.escape_debug()
        ));
    }
    // `Path::components` folds things like a leading `/` or `.` prefixes; if
    // the name does not survive as exactly one Normal component, reject it.
    let mut components = Path::new(name).components();
    match (components.next(), components.next()) {
        (Some(std::path::Component::Normal(_)), None) => Ok(()),
        _ => Err(format!(
            "Invalid name '{}': not a single path component",
            name.escape_debug()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_ordinary_names() {
        for name in ["report.pdf", "写真 2026", "a.b.c", "-leading-dash", "..hidden", " spaced "] {
            assert!(validate_component_name(name).is_ok(), "{name}");
        }
    }

    #[test]
    fn rejects_traversal_and_separators() {
        for name in [
            "", "   ", ".", "..", "a/b", "/abs", "a\\b", "..\\x", "nul\0byte", "line\nbreak",
        ] {
            assert!(validate_component_name(name).is_err(), "{name:?}");
        }
    }

    #[test]
    fn rejects_overlong_names() {
        let long = "x".repeat(MAX_COMPONENT_BYTES + 1);
        assert!(validate_component_name(&long).is_err());
        let ok = "x".repeat(MAX_COMPONENT_BYTES);
        assert!(validate_component_name(&ok).is_ok());
    }
}
