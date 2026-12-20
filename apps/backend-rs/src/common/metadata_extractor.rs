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

/// The tool that describes a file by its type's row
/// (`media_types::FORMATS`): ffprobe for audio and video, exiftool for an
/// image, the server's own reader for a song's words (`song_tags`). The
/// first two had lists of their own, and missed formats the converter
/// read (a `.mpc`, a `.qoi`) while probing every TypeScript file as a
/// transport stream (architecture-review-ext-info-2026-10-18.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Probe {
    Ffprobe,
    Exiftool,
    /// A song's title, composer and memo, read from its first bytes
    /// (fm-music-viewer-f12-2026-11-15.md). Never ffprobe: a song is not
    /// audio to the server.
    SongTags,
}

fn probe_for(row: Option<&crate::common::media_types::ExtInfo>) -> Option<Probe> {
    match row?.kind {
        crate::common::media_types::Kind::Audio | crate::common::media_types::Kind::Video => Some(Probe::Ffprobe),
        crate::common::media_types::Kind::Image => Some(Probe::Exiftool),
        // Only the types whose words the server reads: the others (MDX, KSS,
        // VGM...) are claimed by name and have nothing to describe yet.
        crate::common::media_types::Kind::Song if rag_core::song_text::reads_text(row?.ext) => Some(Probe::SongTags),
        _ => None,
    }
}

/// What ffprobe or exiftool says of the file at `path`, or a ZIP's listing,
/// as JSON. Run by the pipeline (the media metadata worker), never for a
/// request.
pub async fn extract_metadata(path: &Path, filename: &str) -> Option<String> {
    let ext = filename.split('.').next_back().unwrap_or("").to_lowercase();

    let probe = probe_for(crate::common::media_types::ext_info_at_async(&ext, path).await);
    // 1. Media (Audio/Video) via ffprobe
    if probe == Some(Probe::Ffprobe) {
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
    if probe == Some(Probe::Exiftool) {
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

    // 3. A song's words, read here from its first 64 KiB.
    if probe == Some(Probe::SongTags) {
        return crate::common::song_tags::describe_file(&ext, path).await;
    }

    // 4. Archives (ZIP) for Gerber or other custom zip-based formats
    if ext == "zip" {
        // Scanning every entry is synchronous file I/O, so it belongs on the
        // blocking pool rather than a runtime worker thread.
        let path = path.to_path_buf();
        return tokio::task::spawn_blocking(move || scan_zip_for_gerber(&path))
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
    let names: Vec<String> = archive.file_names().filter_map(Result::ok).map(|name| name.into_owned()).collect();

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
    // A name two types share is its bytes' (a `.webm` of sound alone is described as audio is).
    let (name, at) = (filename.to_string(), path.to_path_buf());
    let photo = tokio::task::spawn_blocking(move || crate::common::media_types::media_kind_at(&name, &at)).await.ok().flatten();
    if photo.is_some() {
        return None;
    }
    extract_metadata(path, filename).await
}

/// Whether [`extract_inode_rich_metadata`] may run a probe or scan a ZIP for
/// `filename`, as opposed to returning nothing at once (a `.ts` may be a
/// transport stream: its bytes decide).
pub fn extraction_does_work(filename: &str) -> bool {
    if crate::common::media_types::media_kind_for_name(filename).is_some() && !crate::common::media_types::media_kind_by_head(filename) {
        return false;
    }
    let ext = filename.split('.').next_back().unwrap_or("").to_lowercase();
    ext == "zip" || crate::common::media_types::ext_rows(&ext).any(|row| probe_for(Some(row)).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AR-32: a file's description is made by the pipeline only: the media
    /// metadata worker for the files that are not photos or videos, the
    /// media metadata service (which the worker and the photo worker run) for
    /// those. Nothing a request reaches extracts.
    #[test]
    fn only_the_pipeline_extracts() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                let calls = line.contains("metadata_extractor::extract_inode_rich_metadata(")
                    || line.contains("metadata_extractor::extract_metadata(");
                if calls {
                    found.push(format!("{rel}:{}", n + 1));
                }
            }
        }
        found.sort();
        assert_eq!(
            found.iter().map(|at| at.split(':').next().unwrap()).collect::<Vec<_>>(),
            ["src/services/media_metadata.rs", "src/workers/media_metadata_event_worker.rs"],
            "{found:?}"
        );
    }

    /// A song is described by the server's own reader and by nothing else:
    /// not ffprobe (it is not audio to the server), and only the types whose
    /// words are read (fm-music-viewer-f12-2026-11-15.md).
    #[test]
    fn a_song_is_described_by_its_words_only() {
        use crate::common::media_types::ext_rows;
        let probe = |extension: &str| ext_rows(extension).find_map(|row| probe_for(Some(row)));
        for extension in ["m", "m2", "mz", "syx", "mdx"] {
            assert_eq!(probe(extension), Some(Probe::SongTags), "{extension}");
            assert!(extraction_does_work(&format!("song.{extension}")));
        }
        // MGS has an extension of its own, and the title of its text block is read
        assert_eq!(probe("mgs"), Some(Probe::SongTags));
        assert!(extraction_does_work("song.mgs"));
        for extension in ["vgm", "s98", "kss", "nsf", "m26"] {
            assert_eq!(probe(extension), None, "{extension}");
            assert!(!extraction_does_work(&format!("song.{extension}")), "{extension}");
        }
        assert_eq!(probe("mp3"), Some(Probe::Ffprobe));
    }

    #[tokio::test]
    async fn a_pmd_song_s_words_are_its_description_and_a_matlab_script_has_none() {
        const LOFI5: &[u8] = include_bytes!("../../../../scripts/fm-audio/pmd-test/fixtures/LOFI5.M2");
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-song-meta").unwrap();
        let song = dir.path().join("rain.m");
        std::fs::write(&song, LOFI5).unwrap();
        let json: Value = serde_json::from_str(&extract_metadata(&song, "rain.m").await.unwrap()).unwrap();
        assert_eq!(json["song_tags"]["title"], "Rainy Day");
        assert_eq!(json["song_tags"]["composer"], "Ian Johnson");
        assert!(json.get("format").is_none() && json.get("streams").is_none(), "not an ffprobe object");
        let script = dir.path().join("plot.m");
        std::fs::write(&script, "x = linspace(0, 1);\nplot(x, x.^2);\n").unwrap();
        assert_eq!(extract_metadata(&script, "plot.m").await, None);
        // An MGS song: its title is its description
        let mut mgs = b"MGS313\r\nRainy Day\r\n\x1a".to_vec();
        mgs.extend_from_slice(&[0u8; 40]);
        let song = dir.path().join("rain.mgs");
        std::fs::write(&song, &mgs).unwrap();
        let json: Value = serde_json::from_str(&extract_metadata(&song, "rain.mgs").await.unwrap()).unwrap();
        assert_eq!(json["song_tags"]["title"], "Rainy Day");
        assert_eq!(json["song_tags"]["format"], "mgs");
        // Claimed by name, and nothing to describe yet.
        let vgm = dir.path().join("a.vgm");
        std::fs::write(&vgm, b"Vgm \x00\x00\x00\x00").unwrap();
        assert_eq!(extract_metadata(&vgm, "a.vgm").await, None);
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
