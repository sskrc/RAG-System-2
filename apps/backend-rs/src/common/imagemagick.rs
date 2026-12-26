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
//! ImageMagick runs as the converter user (`common::converter`), and the file
//! goes in as a descriptor this process opened (`coder:fd:N`); a result to a
//! file goes out the same way (security-review-2026-10-06.md SR-44). [`run`]
//! does both.
//!
//! SVG has no coder here: ImageMagick draws it through MVG, which the policy
//! turns off. It goes to `rsvg-convert` instead
//! ([`crate::common::thumbnail::render_svg_png`]).

use crate::common::converter::Converter;
use crate::common::arbiter::media::MediaJobClass;
use std::os::fd::RawFd;
use std::path::Path;
use std::time::Duration;

/// The programs to try, newest first: ImageMagick 7 is `magick`, 6 is
/// `convert`.
pub const PROGRAMS: [&str; 2] = ["magick", "convert"];

/// ImageMagick's own resource ceilings, given before the input: past them it
/// fails rather than growing without bound (PA-159). The time limit is its
/// own; the caller's runner is the backstop.
pub fn command(program: &str) -> Converter {
    let mut command = Converter::new(program);
    command.args(["-limit", "memory", "1GiB", "-limit", "map", "2GiB", "-limit", "time", "90"]);
    // Its own ceilings hold only while it is what it was; past them the
    // kernel's (security-review-2026-10-07.md SC-17).
    command.limit_address_space(6 * 1024 * 1024 * 1024);
    command
}

/// What ImageMagick reads.
pub enum Source<'a> {
    /// A user's file, read as what the extension it was accepted under
    /// names; `first_frame` for the first frame or layer. `kept` is the
    /// longest side of it the caller keeps, when `args` make it smaller:
    /// a JPEG is then decoded at the fraction that still holds half as much
    /// again, not whole (performance-2026-12-26.md).
    File { path: &'a Path, extension: &'a str, first_frame: bool, kept: Option<u32> },
    /// Bytes this process made, on stdin, read as `coder`.
    Bytes { bytes: &'a [u8], coder: &'a str },
}

/// Where the result goes, and in which format.
pub enum Sink<'a> {
    /// Stdout, as the returned output.
    Stdout(&'a str),
    /// A file this process opened for writing (emptied before each try).
    File(&'a std::fs::File, &'a str),
}

/// ImageMagick on `source`, then `args`, into `sink`, under `limit` (and at
/// the media-job gate for `class`). Each of [`PROGRAMS`] is tried until one
/// succeeds (with something on stdout, for [`Sink::Stdout`]); else the last
/// failure. `Err` without a try when no coder reads the file's extension.
pub fn run(
    source: &Source,
    args: &[String],
    sink: &Sink,
    limit: Duration,
    class: Option<MediaJobClass>,
) -> Result<std::process::Output, String> {
    if let Source::File { extension, .. } = source {
        if coder_for_extension(extension).is_none() {
            return Err(format!("No ImageMagick coder reads .{} files", extension.trim_start_matches('.')));
        }
    }
    let mut last_error = None;
    for program in PROGRAMS {
        let mut command = command(program);
        if let Source::File { kept: Some(edge), .. } = source {
            let edge = edge + edge / 2;
            command.args(["-define".to_string(), format!("jpeg:size={edge}x{edge}")]);
        }
        let input = match source {
            Source::File { path, extension, first_frame, .. } => match copied_input(extension, *first_frame) {
                Some((name, input)) => {
                    command.copy_in(path, &name);
                    input
                }
                None => {
                    let fd = command.input(path);
                    input(fd, extension, *first_frame).unwrap_or_default()
                }
            },
            Source::Bytes { coder, .. } => format!("{coder}:-"),
        };
        command.arg(input).args(args);
        match sink {
            Sink::Stdout(format) => {
                command.arg(format!("{format}:-"));
            }
            Sink::File(file, format) => {
                if let Err(error) = crate::common::converter::rewind_output(file) {
                    return Err(format!("the output could not be emptied: {error}"));
                }
                let fd = command.output(file);
                command.arg(format!("{format}:fd:{fd}"));
            }
        }
        let ran = match (source, class) {
            (Source::Bytes { bytes, .. }, _) => command.run_blocking_with_input(bytes.to_vec(), limit),
            (Source::File { .. }, Some(class)) => command.run_media_blocking(limit, class),
            (Source::File { .. }, None) => command.run_blocking(limit),
        };
        match ran {
            Ok(output) if output.status.success() && (matches!(sink, Sink::File(..)) || !output.stdout.is_empty()) => {
                return Ok(output)
            }
            Ok(output) => {
                last_error = Some(format!("{program} failed: {}", String::from_utf8_lossy(&output.stderr).trim()));
            }
            Err(error) => last_error = Some(format!("{program} {error}")),
        }
    }
    Err(last_error.unwrap_or_else(|| "ImageMagick conversion failed".to_string()))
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
        "heic" | "heif" | "hif" => "heic",
        "avif" => "avif",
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
        "pef" => "pef",
        "srw" => "srw",
        "rwl" => "rwl",
        "3fr" => "3fr",
        "fff" => "fff",
        "iiq" => "iiq",
        "mrw" => "mrw",
        "erf" => "erf",
        "kdc" => "kdc",
        "dcr" => "dcr",
        "mef" => "mef",
        "mos" => "mos",
        "nrw" => "nrw",
        "sr2" => "sr2",
        "srf" => "srf",
        // No PostScript: ImageMagick reads it by running Ghostscript, and
        // a file put in a folder would run it as the backend
        // (security-review-2026-10-06.md SR-29).
        _ => return None,
    })
}

/// The coders that open the file by its name: OpenEXR's library opens and
/// seeks a named file, so `exr:fd:N` reads nothing ("Unable to open file").
/// The camera-RAW coders (LibRaw, ImageMagick's `dng` module) are the same:
/// `nef:fd:N` fails with "Input/output error `fd:N`" at `dng.c`
/// (ImageMagick 7.1.2-18, LibRaw 0.21.5), a named copy decodes.
/// Such a file goes in as a copy in the converter's workspace, as the
/// path-only decoders' do (`thumbnail::decode_jxr_primary_png`; SR-44), never
/// as `/dev/fd/N`, which the converter user may not open again.
const READ_BY_NAME: &[&str] = &[
    "exr", "dng", "arw", "cr2", "cr3", "nef", "orf", "raf", "rw2", "pef", "srw", "rwl", "3fr", "fff", "iiq", "mrw", "erf", "kdc", "dcr", "mef",
    "mos", "nrw", "sr2", "srf",
];

/// For a coder of [`READ_BY_NAME`]: the name of the copy in the workspace,
/// and the input naming it.
fn copied_input(extension: &str, first_frame: bool) -> Option<(String, String)> {
    let coder = coder_for_extension(extension).filter(|coder| READ_BY_NAME.contains(coder))?;
    let frame = if first_frame { "[0]" } else { "" };
    let name = format!("input.{coder}");
    let input = format!("{coder}:{name}{frame}");
    Some((name, input))
}

/// The input argument for the descriptor `fd` the program inherits: its
/// coder, the descriptor, and `[0]` for the first frame or layer when
/// `first_frame`. `None` when no coder reads the extension — the caller has
/// no ImageMagick route for it.
pub fn input(fd: RawFd, extension: &str, first_frame: bool) -> Option<String> {
    let coder = coder_for_extension(extension)?;
    let frame = if first_frame { "[0]" } else { "" };
    Some(format!("{coder}:fd:{fd}{frame}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_input_names_its_coder_from_the_extension() {
        assert_eq!(input(7, "JPG", false).as_deref(), Some("jpeg:fd:7"));
        assert_eq!(input(7, ".psd", true).as_deref(), Some("psd:fd:7[0]"));
        assert_eq!(input(7, "apng", true).as_deref(), Some("png:fd:7[0]"));
        // SVG is not ImageMagick's, and neither is an unknown extension.
        assert_eq!(input(7, "svg", false), None);
        assert_eq!(input(7, "txt", false), None);
        assert_eq!(input(7, "", false), None);
        // OpenEXR reads a named file: a copy in the workspace.
        assert_eq!(copied_input("EXR", true), Some(("input.exr".to_string(), "exr:input.exr[0]".to_string())));
        assert_eq!(copied_input("psd", true), None);
    }

    /// The real ImageMagick reads a file it was handed open, from a
    /// directory it cannot enter, and writes to stdout or to a file it was
    /// handed open; a file no coder reads is not tried
    /// (security-review-2026-10-06.md SR-44).
    #[test]
    fn imagemagick_reads_and_writes_through_descriptors() {
        use std::os::unix::fs::PermissionsExt;
        if !PROGRAMS.iter().any(|program| crate::common::converter::installed(program)) {
            crate::common::converter::skipped("ImageMagick is not installed");
            return;
        }
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-magick-fd").unwrap();
        let path = dir.path().join("blob");
        let mut ppm = b"P6\n4 3\n255\n".to_vec();
        ppm.extend(std::iter::repeat_n([200u8, 30, 30], 12).flatten());
        std::fs::write(&path, &ppm).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let limit = Duration::from_secs(60);
        let source = Source::File { path: &path, extension: "ppm", first_frame: false, kept: None };
        let png = run(&source, &["-auto-orient".to_string()], &Sink::Stdout("png"), limit, None).unwrap();
        let decoded = image::load_from_memory(&png.stdout).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (4, 3));

        let target = dir.path().join("out.webp");
        let file = crate::common::converter::create_output(&target).unwrap();
        run(&source, &["-quality".to_string(), "80".to_string()], &Sink::File(&file, "webp"), limit, None).unwrap();
        assert!(std::fs::read(&target).unwrap().starts_with(b"RIFF"));

        let webp = run(
            &Source::Bytes { bytes: &png.stdout, coder: "png" },
            &[],
            &Sink::Stdout("webp"),
            limit,
            None,
        )
        .unwrap();
        assert!(webp.stdout.starts_with(b"RIFF"));
        let refused = Source::File { path: &path, extension: "svg", first_frame: false, kept: None };
        assert!(run(&refused, &[], &Sink::Stdout("png"), limit, None).unwrap_err().contains("No ImageMagick coder"));
    }

    /// The coders the setup's policy gives `rights`.
    fn policy_coders(rights: &str) -> Vec<String> {
        let setup = crate::common::setup_script::setup_sources();
        let start = setup.find("<policymap>").expect("the policy in the setup");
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
        use crate::common::media_types::{may_have_thumbnail, media_kind_for_extension};
        for extension in ["eps", "epsf", "epsi", "epi", "ept", "ps", "ai"] {
            assert_eq!(coder_for_extension(extension), None, "{extension}");
            assert!(!may_have_thumbnail(extension), "{extension} gets a thumbnail");
            assert_eq!(media_kind_for_extension(extension), None, "{extension} is a photo");
        }
        let readable: Vec<String> = [policy_coders("read"), policy_coders("read|write")].concat();
        let shut = policy_coders("none");
        for coder in ["PS", "PS2", "PS3", "EPS", "EPI", "EPSF", "EPSI", "EPT", "EPDF", "PDF", "AI"] {
            assert!(!readable.contains(&coder.to_string()), "the policy lets {coder} read");
            assert!(shut.contains(&coder.to_string()), "the policy does not name {coder}");
        }
    }

    /// Every format the code has ImageMagick write is one the setup's policy
    /// lets it write: the chat's JPEG copies were refused once the policy
    /// was applied, as only PNG and WebP were (2026-10-19).
    #[test]
    fn every_output_is_one_the_setup_policy_lets_write() {
        let writable = policy_coders("read|write");
        let sink = regex::Regex::new(r#"Sink::(?:Stdout\(|File\([^,]+,\s*)"([a-z0-9]+)""#).unwrap();
        let mut seen = 0;
        for (rel, path) in crate::common::source_scan::rust_sources() {
            let text = std::fs::read_to_string(&path).unwrap();
            for (_, line) in crate::common::source_scan::production_lines(&text) {
                for found in sink.captures_iter(line) {
                    seen += 1;
                    let coder = found[1].to_ascii_uppercase();
                    assert!(writable.contains(&coder), "{rel} writes {coder}, which the policy does not let ImageMagick write");
                }
            }
        }
        assert!(seen >= 5, "the scan finds the writers ({seen})");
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

        let magick = crate::common::media_types::FORMATS.iter().filter(|row| row.magick).map(|row| &row.ext);
        for extension in magick.chain(&["jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp", "bmp", "ico", "tif", "tiff"]) {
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
