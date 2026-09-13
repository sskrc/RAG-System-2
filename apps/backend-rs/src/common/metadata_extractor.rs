use serde_json::Value;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

/// Upper bound for one probe. ffprobe/exiftool can wedge on a truncated file
/// or a slow storage pool; without a bound the task hangs forever.
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

/// Run a metadata probe as an async child process, killing it if it wedges.
///
/// These were synchronous `std::process::Command::output()` calls inside an
/// `async fn`, which pinned a tokio worker thread — there are only as many as
/// CPU cores — for the whole probe. A handful of slow files (or a busy host,
/// e.g. while whisper transcribes) was enough to starve the runtime and stall
/// every endpoint, liveness checks included.
async fn run_probe(program: &str, args: &[&str]) -> Option<std::process::Output> {
    let child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    match tokio::time::timeout(PROBE_TIMEOUT, child.wait_with_output()).await {
        Ok(result) => result.ok(),
        // Dropping the child kills it (kill_on_drop).
        Err(_) => {
            tracing::warn!(
                program,
                timeout_secs = PROBE_TIMEOUT.as_secs(),
                "metadata extractor exceeded its timeout; killed"
            );
            None
        }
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
    let ext = filename.split('.').last().unwrap_or("").to_lowercase();

    // 1. Media (Audio/Video) via ffprobe
    if FFPROBE_METADATA_EXTENSIONS.contains(&ext.as_str()) {
        if let Some(output) = run_probe(
            "ffprobe",
            &[
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                path.to_str().unwrap_or_default(),
            ],
        )
        .await
        {
            if output.status.success() {
                if let Ok(json) = serde_json::from_slice::<Value>(&output.stdout) {
                    return Some(json.to_string());
                }
            }
        }
    }

    // 2. Images via exiftool
    if EXIFTOOL_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        if let Some(output) =
            run_probe("exiftool", &["-j", path.to_str().unwrap_or_default()]).await
        {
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
        return tokio::task::spawn_blocking(move || scan_zip_for_gerber(&path))
            .await
            .ok()
            .flatten();
    }

    None
}

fn scan_zip_for_gerber(path: &Path) -> Option<String> {
    if let Ok(file) = std::fs::File::open(path) {
        if let Ok(mut archive) = zip::ZipArchive::new(file) {
            let mut gerber_files = Vec::new();
            let mut has_gbr = false;

            let gerber_exts = [
                "gbr", "gtl", "gbl", "gts", "gbs", "gto", "gbo", "gkp", "gm1", "gm2", "gm3", "gm4",
                "gm5", "gm6", "gm7", "gm8", "gm9", "gm10", "gm11", "gm12", "gm13", "gm14", "gm15",
                "gm16", "drl", "xln", "txt", "pcbdoc",
            ];

            for i in 0..archive.len() {
                if let Ok(entry) = archive.by_index(i) {
                    let name = entry.name().to_lowercase();
                    if let Some(ext) = name.split('.').last() {
                        if gerber_exts.contains(&ext) {
                            gerber_files.push(entry.name().to_string());
                            if ext != "txt" && ext != "pcbdoc" {
                                has_gbr = true;
                            }
                        }
                    }
                }
            }

            if has_gbr {
                return Some(
                    serde_json::json!({
                        "archive_type": "gerber",
                        "gerber_files": gerber_files
                    })
                    .to_string(),
                );
            }
        }
    }

    None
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
