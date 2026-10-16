use crate::common::converter::Converter;
use serde_json::Value;
use std::path::Path;
use std::time::Duration;

/// Upper bound for one probe. ffprobe/exiftool can wedge on a truncated file
/// or a slow storage pool; without a bound the task hangs forever.
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

/// Run a metadata probe as an async child process, killing it if it wedges.
///
/// These were synchronous `std::process::Command::output()` calls inside an
/// `async fn`, which pinned a tokio worker thread — there are only as many as
/// CPU cores — for the whole probe. A handful of slow files (or a busy host,
/// e.g. while whisper transcribes) was enough to starve the runtime and stall
/// every endpoint, liveness checks included. Through the converter launcher
/// (security-review-2026-10-06.md SR-44).
async fn run_probe(command: Converter) -> Option<std::process::Output> {
    match command.run(PROBE_TIMEOUT).await {
        Ok(output) => Some(output),
        Err(crate::common::process::RunError::TimedOut(_)) => {
            tracing::warn!(
                timeout_secs = PROBE_TIMEOUT.as_secs(),
                "metadata extractor exceeded its timeout; killed"
            );
            None
        }
        Err(_) => None,
    }
}

const FFPROBE_METADATA_EXTENSIONS: &[&str] = &[
    "264", "265", "3g2", "3gp", "3gpp", "aa", "aac", "aax", "ac3", "aif", "aifc", "aiff", "alac",
    "amr", "amv", "ape", "asf", "au", "av1", "avchd", "avi", "bik", "caf", "dff", "divx", "dsd",
    "dsf", "dts", "dtshd", "dv", "dvr-ms", "eac3", "evo", "f4v", "flac", "flc", "fli", "flv",
    "gif", "gifv", "gsm", "h264", "h265", "hevc", "m1v", "m2t", "m2ts", "m2v", "m4a", "m4b", "m4p",
    "m4v", "mka", "mkv", "mk3d", "mov", "mp1", "mp2", "mp3", "mp4", "mpa", "mpe", "mpeg", "mpg",
    "mpv", "mts", "mxf", "oga", "ogg", "ogm", "ogv", "oma", "opus", "qt", "ra", "ram", "rm",
    "rmvb", "rmi", "snd", "spx", "swf", "tak", "tod", "trp", "ts", "tta", "vob", "voc", "vro",
    "w64", "wav", "weba", "webm", "wm", "wma", "wmv", "wtv", "wv", "y4m",
];

const EXIFTOOL_IMAGE_EXTENSIONS: &[&str] = &[
    "apng", "arw", "avif", "bmp", "cin", "cr2", "cr3", "cur", "dds", "dib", "dng", "dpx", "exr",
    "gif", "hdr", "heic", "heif", "icns", "ico", "j2c", "j2k", "jfif", "jp2", "jpc", "jpeg", "jpg",
    "jxl", "mng", "nef", "pam", "pbm", "pcx", "pfm", "pgm", "png", "pnm", "ppm", "psd", "qoi",
    "ras", "rgb", "sgi", "svg", "tga", "tif", "tiff", "webp", "xbm", "xpm",
];

pub async fn extract_metadata(path: &Path, filename: &str) -> Option<String> {
    extract_metadata_holding(path, filename, None).await
}

/// [`extract_metadata`] for a request that took a heavy-read slot: the slot is
/// held until the work is over, including a ZIP scan on a blocking thread that
/// goes on after the request is gone (security-review-2026-10-10.md SD-8).
async fn extract_metadata_holding(
    path: &Path,
    filename: &str,
    slot: Option<crate::common::heavy_read::HeavyRead>,
) -> Option<String> {
    let ext = filename.split('.').next_back().unwrap_or("").to_lowercase();

    // 1. Media (Audio/Video) via ffprobe
    if FFPROBE_METADATA_EXTENSIONS.contains(&ext.as_str()) {
        let mut command = crate::common::ffmpeg::ffprobe(path);
        command.args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            // Chapters are human-authored titles with time ranges, and
            // they come out of the same probe for nothing.
            "-show_chapters",
        ]);
        if let Some(output) = run_probe(command).await {
            if output.status.success() {
                if let Ok(json) = serde_json::from_slice::<Value>(&output.stdout) {
                    return Some(json.to_string());
                }
            }
        }
    }

    // 2. Images via exiftool
    if EXIFTOOL_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        // The file on stdin: the converter cannot open it by its path. Its
        // tags are the same; the JSON names it `-` instead of the blob.
        let mut command = Converter::new("exiftool");
        command.args(["-j", "-"]).stdin_file(path).limit_address_space(2 * 1024 * 1024 * 1024);
        if let Some(output) = run_probe(command).await {
            if output.status.success() {
                if let Ok(json_arr) = serde_json::from_slice::<Vec<Value>>(&output.stdout) {
                    if let Some(first) = json_arr.into_iter().next() {
                        return Some(first.to_string());
                    }
                }
            }
        }
    }

    // 3. Archives (ZIP) for Gerber or other custom zip-based formats
    if ext == "zip" {
        // Scanning every entry is synchronous file I/O, so it belongs on the
        // blocking pool rather than a runtime worker thread.
        let path = path.to_path_buf();
        return tokio::task::spawn_blocking(move || {
            let _slot = slot;
            scan_zip_for_gerber(&path)
        })
        .await
            .ok()
            .flatten();
    }

    None
}

/// Extensions a fab package uses for board data.
///
/// Wider than it looks, because every EDA tool names its output differently
/// and a JLCPCB upload can come from any of them:
///   - `gbr` is KiCad 6+ for every layer; the role is in the file NAME there.
///   - `gtl`/`gbl`/`gts`/`gbs`/`gto`/`gbo`/`gtp`/`gbp` are the Altium-style
///     per-role extensions, which is what most fab houses document.
///   - `g1`..`g16` are inner copper. Leaving them out drops the inner layers
///     of every 4-layer board.
///   - `gm1`..`gm16`/`gko`/`gkp` are mechanical and keep-out, where the board
///     outline usually lives.
///   - `cmp`/`sol`/`stc`/`sts`/`plc`/`pls`/`crc`/`crs` are Eagle.
///   - `drl`/`xln`/`drd`/`nc`/`tap`/`exc`/`txt` are NC drill. `txt` is
///     Altium's name for it and is also what a fab-notes readme is called,
///     which is why it does not count towards `has_board_layer` below and why
///     the viewer sniffs the contents before treating one as a drill file.
const GERBER_EXTS: &[&str] = &[
    // generic / KiCad
    "gbr", "ger", "pho", "gbrjob", // outer copper, mask, silk, paste
    "gtl", "gbl", "gts", "gbs", "gto", "gbo", "gtp", "gbp", "gpt", "gpb",
    // inner copper
    "g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8", "g9", "g10", "g11", "g12", "g13", "g14", "g15",
    "g16", // mechanical / outline / keep-out
    "gko", "gkp", "gd1", "gm1", "gm2", "gm3", "gm4", "gm5", "gm6", "gm7", "gm8", "gm9", "gm10",
    "gm11", "gm12", "gm13", "gm14", "gm15", "gm16", // Eagle
    "cmp", "sol", "stc", "sts", "plc", "pls", "crc", "crs", // NC drill
    "drl", "xln", "drd", "nc", "tap", "exc", "txt",
    // EasyEDA Pro's own layers. `gdl`/`gdd`/`gcl` (document, drill drawing,
    // custom) and `fcbm` are ordinary RS-274X. `fcts`/`fcbs`/`fcbo` are
    // JLCPCB's multi-colour silkscreen artwork and are NOT: the whole file is
    // AES-GCM ciphertext under JLCPCB's RSA key. They are listed so the
    // viewer can tell the user the board carries colour artwork, and the
    // viewer never fetches or parses them.
    "gdl", "gdd", "gcl", "fcbm", "fcts", "fcbs", "fcbo",
    // Altium source, kept for the file list only
    "pcbdoc",
];

/// Extensions that are board data but cannot, alone, make an archive a board.
///
/// The colour-silkscreen trio is here because it is encrypted: an archive of
/// nothing but artwork has no board to draw, and the viewer says so rather
/// than opening on an empty stage.
const AMBIGUOUS_EXTS: &[&str] = &["txt", "pcbdoc", "gbrjob", "fcts", "fcbs", "fcbo"];

/// Archive members that are never board data whatever they are called.
///
/// `__MACOSX/._Gerber_TopLayer.GTL` is the one that bites: macOS writes an
/// AppleDouble resource fork beside every file it zips, keeping the original
/// name and so the original extension. It types as top copper from the name
/// and plots as nothing.
fn is_ignored_entry(name: &str) -> bool {
    if name.ends_with('/') {
        return true;
    }
    let base = name.rsplit('/').next().unwrap_or(name);
    name.starts_with("__MACOSX/")
        || name.contains("/__MACOSX/")
        || base.starts_with("._")
        || base.eq_ignore_ascii_case(".DS_Store")
        || base.eq_ignore_ascii_case("Thumbs.db")
}

/// The board-data members of an archive, given its entry names.
///
/// Split out from the zip reading so it can be tested without building an
/// archive. Returns `None` when nothing in here is a board.
fn gerber_entries(names: impl IntoIterator<Item = String>) -> Option<Vec<String>> {
    let mut gerber_files = Vec::new();
    let mut has_board_layer = false;

    for name in names {
        if is_ignored_entry(&name) {
            continue;
        }
        let base = name.rsplit('/').next().unwrap_or(&name).to_lowercase();
        // A name with no dot has no extension; `split('.').last()` would
        // otherwise hand back the whole name and match `sol`, `nc`, ...
        let Some((_, ext)) = base.rsplit_once('.') else {
            continue;
        };
        if GERBER_EXTS.contains(&ext) {
            gerber_files.push(name);
            if !AMBIGUOUS_EXTS.contains(&ext) {
                has_board_layer = true;
            }
        }
    }

    has_board_layer.then_some(gerber_files)
}

fn scan_zip_for_gerber(path: &Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let archive = crate::common::zip_open::open(file).ok()?;

    // From the central directory: `by_index` skips an encrypted entry,
    // and only the names are needed here.
    let names: Vec<String> = archive.file_names().map(str::to_string).collect();

    let gerber_files = gerber_entries(names)?;

    Some(
        serde_json::json!({
            "archive_type": "gerber",
            "gerber_files": gerber_files
        })
        .to_string(),
    )
}

pub async fn extract_inode_rich_metadata(path: &Path, filename: &str) -> Option<String> {
    // Image/video metadata is normalized and stored by MediaMetadataStore.
    // Inode rich_metadata remains only for other formats such as audio and
    // ZIP/Gerber, whose schemas do not belong to the photo-oriented table.
    if crate::common::media_types::media_kind_for_name(filename).is_some() {
        return None;
    }
    extract_metadata(path, filename).await
}

/// Whether [`extract_inode_rich_metadata`] would run a probe or scan a ZIP for
/// `filename`, as opposed to returning nothing at once.
pub fn extraction_does_work(filename: &str) -> bool {
    if crate::common::media_types::media_kind_for_name(filename).is_some() {
        return false;
    }
    let ext = filename.split('.').next_back().unwrap_or("").to_lowercase();
    ext == "zip"
        || FFPROBE_METADATA_EXTENSIONS.contains(&ext.as_str())
        || EXIFTOOL_IMAGE_EXTENSIONS.contains(&ext.as_str())
}

/// [`extract_inode_rich_metadata`] for the request-driven re-extraction in the
/// rich-metadata endpoint, which holds a heavy-read slot (SD-8). Uploads take
/// theirs in [`extract_inode_rich_metadata_metered`]; the thumbnail and
/// upscale workers use the plain form: they are not a visitor's request to
/// meter.
pub async fn extract_inode_rich_metadata_holding(
    path: &Path,
    filename: &str,
    slot: crate::common::heavy_read::HeavyRead,
) -> Option<String> {
    if crate::common::media_types::media_kind_for_name(filename).is_some() {
        return None;
    }
    extract_metadata_holding(path, filename, Some(slot)).await
}

/// [`extract_inode_rich_metadata`] for a file an upload has just taken in,
/// one of the heavy reads the gate counts: the probe or the ZIP scan is the
/// same work as the endpoint's, and an upload (a share's, with no account)
/// reaches it as often as it is sent. A file with nothing to extract takes no
/// slot. When the gate gives none in time the upload is not failed for it: the
/// file goes in without, and the rich-metadata endpoint extracts it when asked
/// (security-review-2026-10-10.md, the note of SD-8).
pub async fn extract_inode_rich_metadata_metered(path: &Path, filename: &str) -> Option<String> {
    if !extraction_does_work(filename) {
        return None;
    }
    let slot = crate::common::heavy_read::enter().await?;
    extract_inode_rich_metadata_holding(path, filename, slot).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The writes of a file's bytes extract through the gate, none past it,
    /// and the entrances leave it to them.
    #[test]
    fn uploads_extract_through_the_heavy_read_gate() {
        let sources = [
            ("fsops/create.rs", include_str!("../fsops/create.rs"), 2),
            ("api/upload.rs", include_str!("../api/upload.rs"), 0),
            ("api/shares.rs", include_str!("../api/shares.rs"), 0),
            ("api/webdav.rs", include_str!("../api/webdav.rs"), 0),
        ];
        for (name, source, metered) in sources {
            let production = source.split("#[cfg(test)]\nmod ").next().unwrap();
            assert_eq!(
                production.matches("extract_inode_rich_metadata_metered(").count(),
                metered,
                "{name}"
            );
            assert_eq!(production.matches("extract_inode_rich_metadata(").count(), 0, "{name}");
        }
    }

    #[tokio::test]
    async fn a_file_with_nothing_to_extract_takes_no_slot() {
        assert_eq!(extract_inode_rich_metadata_metered(Path::new("/nonexistent"), "notes.txt").await, None);
        assert_eq!(extract_inode_rich_metadata_metered(Path::new("/nonexistent"), "photo.jpg").await, None);
    }

    fn entries(names: &[&str]) -> Option<Vec<String>> {
        gerber_entries(names.iter().map(|s| s.to_string()))
    }

    #[test]
    fn keeps_every_role_of_a_kicad_package() {
        let found = entries(&[
            "board-F_Cu.gbr",
            "board-B_Cu.gbr",
            "board-In1_Cu.gbr",
            "board-F_Mask.gbr",
            "board-F_Silkscreen.gbr",
            "board-Edge_Cuts.gbr",
            "board-PTH.drl",
        ])
        .expect("a KiCad package is a board");
        assert_eq!(found.len(), 7);
    }

    #[test]
    fn keeps_altium_inner_layers_and_paste() {
        let found = entries(&[
            "Gerber_TopLayer.GTL",
            "Gerber_Inner1.G1",
            "Gerber_Inner2.G2",
            "Gerber_TopPasteMaskLayer.GTP",
            "Gerber_BoardOutlineLayer.GKO",
        ])
        .expect("an Altium package is a board");
        // All five used to be dropped except the top layer.
        assert_eq!(found.len(), 5);
    }

    #[test]
    fn keeps_an_easyeda_pro_multi_colour_package() {
        // The real Gerber_UNO-TH_Rev3e export. Every one of these used to be
        // dropped except the six classic layers and the drills.
        let found = entries(&[
            "Gerber_TopLayer.GTL",
            "Gerber_TopPasteMaskLayer.GTP",
            "Gerber_BoardOutlineLayer.GKO",
            "Gerber_DocumentLayer.GDL",
            "Gerber_DrillDrawingLayer.GDD",
            "Gerber_CustomLayer3.GCL",
            "Fabrication_ColorfulBoardOutlineMark.FCBM",
            "Fabrication_ColorfulTopSilkscreen.FCTS",
            "Fabrication_ColorfulBottomSilkscreen.FCBS",
            "Fabrication_ColorfulBoardOutlineLayer.FCBO",
            "Drill_PTH_Through.DRL",
            "FlyingProbeTesting.json",
            "How-to-order-PCB.txt",
        ])
        .expect("an EasyEDA Pro package is a board");
        assert!(found.contains(&"Fabrication_ColorfulTopSilkscreen.FCTS".to_string()));
        assert!(found.contains(&"Gerber_DrillDrawingLayer.GDD".to_string()));
        // The flying-probe test program is not board data.
        assert!(!found.contains(&"FlyingProbeTesting.json".to_string()));
        assert_eq!(found.len(), 12);
    }

    #[test]
    fn colour_artwork_alone_is_not_a_board() {
        // Encrypted artwork with no Gerber beside it has nothing to draw.
        assert!(entries(&[
            "Fabrication_ColorfulTopSilkscreen.FCTS",
            "Fabrication_ColorfulBottomSilkscreen.FCBS",
        ])
        .is_none());
    }

    #[test]
    fn drops_macos_resource_forks() {
        let found = entries(&[
            "Gerber_TopLayer.GTL",
            "__MACOSX/._Gerber_TopLayer.GTL",
            "gerber/__MACOSX/._Gerber_BottomLayer.GBL",
            ".DS_Store",
        ])
        .expect("a board with macOS junk beside it is still a board");
        assert_eq!(found, vec!["Gerber_TopLayer.GTL"]);
    }

    #[test]
    fn a_readme_alone_is_not_a_board() {
        assert!(entries(&["README.txt", "how-to-order.pdf"]).is_none());
        // ... but it rides along once there is a real layer, because it may
        // be the Excellon file. The viewer sniffs the contents.
        let found = entries(&["board.gtl", "README.txt"]).expect("a board");
        assert_eq!(found.len(), 2);
    }

    #[test]
    fn ignores_extensionless_names_that_spell_an_extension() {
        assert!(entries(&["sol", "nc", "gerber/cmp"]).is_none());
    }

    #[test]
    fn skips_directory_entries() {
        let found = entries(&["gerber/", "gerber/board.gtl"]).expect("a board");
        assert_eq!(found, vec!["gerber/board.gtl"]);
    }
}
