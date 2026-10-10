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

/// The longest absolute path a folder may be created at (Linux's `PATH_MAX`).
/// `inode_paths` keeps every path whole, one row each, so a tree made of
/// 255-byte names nested without a bound makes its rows (and the rewrite of
/// all of them when a folder near the top is renamed) grow with the square of
/// its depth (security-review-2026-10-10.md SD-12).
pub const MAX_PATH_BYTES: usize = 4096;

/// Whether a folder called `name` fits under the folder at `parent_path`.
pub fn ensure_path_fits(parent_path: &str, name: &str) -> Result<(), String> {
    let length = parent_path.trim_end_matches('/').len() + 1 + name.len();
    if length > MAX_PATH_BYTES {
        return Err(format!("Path too long: more than {MAX_PATH_BYTES} bytes"));
    }
    Ok(())
}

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

    #[test]
    fn a_folder_path_is_held_to_the_path_limit() {
        let name = "x".repeat(MAX_COMPONENT_BYTES);
        assert!(ensure_path_fits("/", "a").is_ok());
        assert!(ensure_path_fits("/team/docs", &name).is_ok());
        let deep = format!("/{}", vec![name.as_str(); 16].join("/"));
        assert!(ensure_path_fits(&deep, &name).is_err());
        // Exactly at the limit still fits; one more byte does not.
        let parent = format!("/{}", "p".repeat(MAX_PATH_BYTES - 3));
        assert!(ensure_path_fits(&parent, "a").is_ok());
        assert!(ensure_path_fits(&parent, "ab").is_err());
    }
}
