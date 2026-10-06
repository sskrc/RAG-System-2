//! The one way a user's file reaches ImageMagick (PA-154).
//!
//! Given a bare path, ImageMagick picks the decoder from the file's content.
//! A `.jpg` that was really PostScript went to Ghostscript, and one that was
//! SVG drew `text:` references to root-only files into its thumbnail. So an
//! input names its decoder (its "coder") from the extension the file was
//! accepted under, and a file of any other content fails to decode. The
//! setup's policy.xml (`write_imagemagick_policy` in async-setup.sh) allows
//! exactly these coders; a test below reads it and checks.
//!
//! SVG has no coder here: ImageMagick draws it through MVG, which the policy
//! turns off. It goes to `rsvg-convert` instead
//! ([`crate::common::thumbnail::render_svg_png`]).

use std::process::Command;

/// The programs to try, newest first: ImageMagick 7 is `magick`, 6 is
/// `convert`.
pub const PROGRAMS: [&str; 2] = ["magick", "convert"];

/// ImageMagick's own resource ceilings, given before the input: past them it
/// fails rather than growing without bound (PA-159). The time limit is its
/// own; the caller's runner is the backstop.
pub fn command(program: &str) -> Command {
    let mut command = Command::new(program);
    command.args(["-limit", "memory", "1GiB", "-limit", "map", "2GiB", "-limit", "time", "90"]);
    command
}

/// The coder that reads a file accepted under `extension`, or `None` when
/// ImageMagick is not the decoder for it.
pub fn coder_for_extension(extension: &str) -> Option<&'static str> {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    Some(match extension.as_str() {
        "jpg" | "jpeg" | "jpe" | "jfif" => "jpeg",
        // An animated PNG's first frame is a plain PNG image.
        "png" | "apng" => "png",
        "gif" => "gif",
        "webp" => "webp",
        "bmp" | "dib" => "bmp",
        "ico" => "ico",
        "cur" => "cur",
        "tif" | "tiff" => "tiff",
        "heic" | "heif" => "heic",
        "avif" => "avif",
        "jxl" => "jxl",
        "jp2" => "jp2",
        "j2k" => "j2k",
        "j2c" => "j2c",
        "jpc" => "jpc",
        "psd" => "psd",
        "psb" => "psb",
        "xcf" => "xcf",
        "xpm" => "xpm",
        "xbm" => "xbm",
        "pnm" => "pnm",
        "pbm" => "pbm",
        "pgm" => "pgm",
        "ppm" => "ppm",
        "pam" => "pam",
        "exr" => "exr",
        "dds" => "dds",
        "tga" => "tga",
        "hdr" => "hdr",
        "dng" => "dng",
        "arw" => "arw",
        "cr2" => "cr2",
        "cr3" => "cr3",
        "nef" => "nef",
        "orf" => "orf",
        "raf" => "raf",
        "rw2" => "rw2",
        // No PostScript: ImageMagick reads it by running Ghostscript, and
        // a file put in a folder would run it as the backend
        // (security-review-2026-10-06.md SR-29).
        _ => return None,
    })
}

/// The input argument for `path`: its coder, the path, and `[0]` for the
/// first frame or layer when `first_frame`. `None` when no coder reads the
/// extension — the caller has no ImageMagick route for it.
pub fn input(path: &str, extension: &str, first_frame: bool) -> Option<String> {
    let coder = coder_for_extension(extension)?;
    let frame = if first_frame { "[0]" } else { "" };
    Some(format!("{coder}:{path}{frame}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::media_types::THUMBNAIL_IMAGEMAGICK_EXTENSIONS;

    #[test]
    fn an_input_names_its_coder_from_the_extension() {
        assert_eq!(input("/blobs/a", "JPG", false).as_deref(), Some("jpeg:/blobs/a"));
        assert_eq!(input("/blobs/a", ".psd", true).as_deref(), Some("psd:/blobs/a[0]"));
        assert_eq!(input("/blobs/a", "apng", true).as_deref(), Some("png:/blobs/a[0]"));
        // SVG is not ImageMagick's, and neither is an unknown extension.
        assert_eq!(input("/blobs/a", "svg", false), None);
        assert_eq!(input("/blobs/a", "txt", false), None);
        assert_eq!(input("/blobs/a", "", false), None);
    }

    /// The coders the setup's policy gives `rights`.
    fn policy_coders(rights: &str) -> Vec<String> {
        let setup = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../async-setup.sh"),
        )
        .unwrap();
        let start = setup.find("<policymap>").expect("the policy in async-setup.sh");
        let policy = &setup[start..start + setup[start..].find("</policymap>").unwrap()];
        policy
            .lines()
            .filter(|line| line.contains("domain=\"coder\"") && line.contains(&format!("rights=\"{rights}\"")))
            .flat_map(|line| {
                let pattern = line.split("pattern=\"").nth(1).unwrap().split('"').next().unwrap();
                pattern
                    .trim_matches(|c| c == '{' || c == '}')
                    .split(',')
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    /// PostScript reaches Ghostscript by no route: no extension names its
    /// coder, no thumbnail or photo list takes `.eps` / `.ps`, and the policy
    /// shuts the Ghostscript coders off by name (security-review-2026-10-06.md
    /// SR-29).
    #[test]
    fn postscript_has_no_way_to_ghostscript() {
        use crate::common::media_types::{is_thumbnail_supported_extension, media_kind_for_extension};
        for extension in ["eps", "epsf", "epsi", "epi", "ept", "ps", "ai"] {
            assert_eq!(coder_for_extension(extension), None, "{extension}");
            assert!(!is_thumbnail_supported_extension(extension), "{extension} gets a thumbnail");
            assert_eq!(media_kind_for_extension(extension), None, "{extension} is a photo");
        }
        let readable: Vec<String> = [policy_coders("read"), policy_coders("read|write")].concat();
        let shut = policy_coders("none");
        for coder in ["PS", "PS2", "PS3", "EPS", "EPI", "EPSF", "EPSI", "EPT", "EPDF", "PDF", "AI"] {
            assert!(!readable.contains(&coder.to_string()), "the policy lets {coder} read");
            assert!(shut.contains(&coder.to_string()), "the policy does not name {coder}");
        }
    }

    /// The setup's policy.xml allows every coder named here, and none of the
    /// ones it shuts off for good; and every extension the thumbnails send to
    /// ImageMagick has a coder, but SVG and the KTX textures (which no coder
    /// reads).
    #[test]
    fn every_coder_is_one_the_setup_policy_allows() {
        let readable: Vec<String> = [policy_coders("read"), policy_coders("read|write")].concat();
        let shut: Vec<String> = policy_coders("none");
        assert!(shut.contains(&"*".to_string()), "every other coder is off");

        for extension in THUMBNAIL_IMAGEMAGICK_EXTENSIONS
            .iter()
            .chain(&["jpg", "jpeg", "jfif", "png", "gif", "webp", "bmp", "ico", "tif", "tiff"])
        {
            let Some(coder) = coder_for_extension(extension) else {
                assert!(
                    matches!(*extension, "svg" | "ktx" | "ktx2"),
                    "{extension} goes to ImageMagick but has no coder"
                );
                continue;
            };
            let coder = coder.to_ascii_uppercase();
            assert!(readable.contains(&coder), "the policy does not let {coder} read");
            assert!(!shut.contains(&coder), "the policy shuts {coder} off");
        }
    }
}
