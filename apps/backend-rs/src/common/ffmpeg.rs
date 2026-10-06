//! The one way this crate starts ffmpeg and ffprobe on a file
//! (security-review-2026-10-06.md SR-5).
//!
//! Given a bare path, ffmpeg picks the demuxer from the file's bytes, and a
//! few demuxers go on to open files the input names. A blob that began
//! `ffconcat version 1.0` and listed another blob's uuid made the concat
//! demuxer read that blob from the same pool directory, and converting it
//! handed back someone else's video. So every file ffmpeg or ffprobe reads
//! goes in through [`input_args`]: the demuxer must be one of [`DEMUXERS`],
//! and the input opens through the `file` protocol only.
//!
//! The commands come from [`ffmpeg`] / [`ffprobe`] (and their `_blocking`
//! forms) and from nowhere else. A test reads the crate's source and fails on
//! any other code that names either program or writes an `-i` of its own.

use std::ffi::{OsStr, OsString};
use std::sync::OnceLock;

/// The demuxers ffmpeg may pick for a file we hand it: every demuxer of the
/// ffmpeg builds we run (6.1 on the CI runner, 8.0 in the setup's
/// container), but those in [`LEFT_OUT`]. A demuxer missing from both lists
/// (a newer ffmpeg's) is refused until someone looks at it;
/// `every_installed_demuxer_is_sorted` names it.
///
/// Each entry is a demuxer's first name: ffmpeg matches `mov` against
/// `mov,mp4,m4a,3gp,3g2,mj2`.
///
/// `image2` stays. It reads a sequence only when the file name holds a
/// `%d`, and only next to the input. Pool blobs are named by uuid (and,
/// having no extension, never reach `image2`); a file of an `fs` backend
/// with such a name reads its neighbours in the same folder of the same
/// backend. `mov` stays too: it follows a file's data references only with
/// `enable_drefs`, which is off.
pub const DEMUXERS: &[&str] = &[
    "3dostr", "4xm", "aa", "aac", "aax", "ac3", "ac4", "ace", "acm", "act", "adf", "adp", "ads",
    "adx", "aea", "afc", "aiff", "aix", "alaw", "alias_pix", "alp", "amr", "amrnb", "amrwb", "anm",
    "apac", "apc", "ape", "apm", "apng", "aptx", "aptx_hd", "apv", "aqtitle", "argo_asf",
    "argo_brp", "argo_cvg", "asf", "asf_o", "ass", "ast", "au", "av1", "avi", "avr", "avs", "avs2",
    "avs3", "bethsoftvid", "bfi", "bfstm", "bin", "bink", "binka", "bit", "bitpacked", "bmp_pipe",
    "bmv", "boa", "bonk", "brender_pix", "brstm", "c93", "caf", "cavsvideo", "cdg", "cdxl", "cine",
    "codec2", "codec2raw", "cri_pipe", "data", "daud", "dcstr", "dds_pipe", "derf", "dfa", "dfpwm",
    "dhav", "dirac", "dnxhd", "dpx_pipe", "dsf", "dsicin", "dss", "dts", "dtshd", "dv", "dvbsub",
    "dvbtxt", "dxa", "ea", "ea_cdata", "eac3", "epaf", "evc", "exr_pipe", "f32be", "f32le",
    "f64be", "f64le", "ffmetadata", "film_cpk", "filmstrip", "fits", "flac", "flic", "flv", "frm",
    "fsb", "fwse", "g722", "g723_1", "g726", "g726le", "g728", "g729", "gdv", "gem_pipe", "genh",
    "gif", "gif_pipe", "gsm", "gxf", "h261", "h263", "h264", "hca", "hcom", "hdr_pipe", "hevc",
    "hnm", "iamf", "ico", "idcin", "idf", "iff", "ifv", "ilbc", "image2", "image2pipe",
    "ingenient", "ipmovie", "ipu", "ircam", "iss", "iv8", "ivf", "ivr", "j2k_pipe", "jacosub",
    "jpeg_pipe", "jpegls_pipe", "jpegxl_anim", "jpegxl_pipe", "jv", "kux", "kvag", "laf", "lc3",
    "libgme", "libopenmpt", "live_flv", "lmlm4", "loas", "lrc", "luodat", "lvf", "lxf", "m4v",
    "matroska", "mca", "mcc", "mgsts", "microdvd", "mjpeg", "mjpeg_2000", "mlp", "mm", "mmf",
    "mods", "moflex", "mov", "mp3", "mpc", "mpc8", "mpeg", "mpegts", "mpegtsraw", "mpegvideo",
    "mpjpeg", "mpl2", "mpsub", "msf", "msnwctcp", "msp", "mtaf", "mtv", "mulaw", "musx", "mv",
    "mvi", "mxf", "mxg", "nc", "nistsphere", "nsp", "nsv", "nut", "nuv", "obu", "ogg", "oma",
    "osq", "paf", "pam_pipe", "pbm_pipe", "pcx_pipe", "pdv", "pfm_pipe", "pgm_pipe", "pgmyuv_pipe",
    "pgx_pipe", "phm_pipe", "photocd_pipe", "pictor_pipe", "pjs", "pmp", "png_pipe", "pp_bnk",
    "ppm_pipe", "psd_pipe", "psxstr", "pva", "pvf", "qcp", "qdraw_pipe", "qoa", "qoi_pipe", "r3d",
    "rawvideo", "rcwt", "realtext", "redspark", "rka", "rl2", "rm", "roq", "rpl", "rsd", "rso",
    "s16be", "s16le", "s24be", "s24le", "s32be", "s32le", "s337m", "s8", "sami", "sbc", "sbg",
    "scc", "scd", "sdns", "sdr2", "sds", "sdx", "ser", "sga", "sgi_pipe", "shn", "siff",
    "simbiosis_imx", "sln", "smjpeg", "smk", "smush", "sol", "sox", "spdif", "srt", "stl",
    "subviewer", "subviewer1", "sunrast_pipe", "sup", "svag", "svg_pipe", "svs", "swf", "tak",
    "tedcaptions", "thp", "tiertexseq", "tiff_pipe", "tmv", "truehd", "tta", "tty", "txd", "ty",
    "u16be", "u16le", "u24be", "u24le", "u32be", "u32le", "u8", "usm", "v210", "v210x", "vag",
    "vbn_pipe", "vc1", "vc1test", "vidc", "vividas", "vivo", "vmd", "voc", "vpk", "vplayer", "vqf",
    "vvc", "w64", "wady", "wav", "wavarc", "wc3movie", "webm_dash_manifest", "webp_pipe", "webvtt",
    "wsaud", "wsd", "wsvqa", "wtv", "wv", "wve", "xa", "xbin", "xbm_pipe", "xmd", "xmv",
    "xpm_pipe", "xvag", "xwd_pipe", "xwma", "yop", "yuv4mpegpipe",
];

/// The demuxers ffmpeg has that are not in [`DEMUXERS`].
pub const LEFT_OUT: &[&str] = &[
    // Open other files or URLs that the input names, or that its own name
    // leads to (`mlv` opens `<name minus 2 chars>00`..`99`, `vobsub` the
    // `.sub` beside the `.idx`).
    "concat", "hls", "dash", "imf", "mlv", "vobsub", "dvdvideo",
    // Network inputs.
    "rtp", "rtsp", "sdp", "sap",
    // Run scripts (not in the Ubuntu builds; here so a build with them is
    // still sorted).
    "avisynth", "vapoursynth",
    // Devices and generated input, not files. `lavfi`'s movie filter opens
    // any path.
    "alsa", "fbdev", "iec61883", "jack", "kmsgrab", "lavfi", "libcdio", "libdc1394", "openal",
    "oss", "pulse", "video4linux2", "x11grab",
];

/// [`DEMUXERS`] as ffmpeg's `format_whitelist` value.
fn format_whitelist() -> &'static str {
    static JOINED: OnceLock<String> = OnceLock::new();
    JOINED.get_or_init(|| DEMUXERS.join(","))
}

/// The arguments that open `path` as an input: the demuxer list, the `file`
/// protocol only, then `-i path`. Options for this input (`-ss`,
/// `-hwaccel`) may come before them; ffmpeg gathers input options until the
/// `-i`. Takes a `String` or an `OsString`, to fit how the caller builds its
/// arguments.
pub fn input_args<T: From<&'static str>>(path: T) -> [T; 6] {
    [
        T::from("-format_whitelist"),
        T::from(format_whitelist()),
        T::from("-protocol_whitelist"),
        T::from("file"),
        T::from("-i"),
        path,
    ]
}

/// A generated input (`-f lavfi`): for probing what ffmpeg can do, never for
/// a file.
pub fn generated_input_args(graph: &str) -> [&str; 4] {
    ["-f", "lavfi", "-i", graph]
}

/// ffmpeg, for async code. Each file goes in with [`input_args`].
pub fn ffmpeg() -> tokio::process::Command {
    tokio::process::Command::from(ffmpeg_blocking())
}

/// ffmpeg, for blocking code. Each file goes in with [`input_args`].
pub fn ffmpeg_blocking() -> std::process::Command {
    std::process::Command::new("ffmpeg")
}

/// ffprobe reading `path`, for async code; the caller adds what to show.
pub fn ffprobe(path: impl AsRef<OsStr>) -> tokio::process::Command {
    tokio::process::Command::from(ffprobe_blocking(path))
}

/// ffprobe reading `path`, for blocking code; the caller adds what to show.
/// ffprobe takes one input, so a second path added later is an error rather
/// than a way around the list.
pub fn ffprobe_blocking(path: impl AsRef<OsStr>) -> std::process::Command {
    let mut command = std::process::Command::new("ffprobe");
    command.args(input_args(OsString::from(path.as_ref())));
    command
}

/// Two blobs side by side as in a pool: under one uuid a Matroska with a
/// picture, a sound and a subtitle track, under another a concat list naming
/// it. Returns the pool directory, the blob and the list.
#[cfg(test)]
pub(crate) fn concat_list_beside_a_blob() -> (std::path::PathBuf, std::path::PathBuf, std::path::PathBuf) {
    let pool = std::env::temp_dir().join(format!("rag-ffmpeg-guard-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&pool).unwrap();
    let cues = pool.join("cues.srt");
    std::fs::write(&cues, "1\n00:00:00,000 --> 00:00:01,000\nthe other user's words\n\n").unwrap();
    let blob_uuid = uuid::Uuid::new_v4().to_string();
    let blob = pool.join(&blob_uuid);
    let made = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-loglevel", "error", "-y"])
        .args(["-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=1"])
        .args(["-f", "lavfi", "-i", "sine=duration=1"])
        .arg("-i")
        .arg(&cues)
        .args(["-c:v", "mpeg4", "-c:a", "pcm_s16le", "-c:s", "srt", "-f", "matroska"])
        .arg(&blob)
        .status()
        .unwrap();
    assert!(made.success());
    let list = pool.join(uuid::Uuid::new_v4().to_string());
    std::fs::write(&list, format!("ffconcat version 1.0\nfile {blob_uuid}\n")).unwrap();
    (pool, blob, list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn converts_to_wav(command: &mut std::process::Command) -> bool {
        command
            .args(["-hide_banner", "-loglevel", "error", "-f", "wav", "-"])
            .output()
            .is_ok_and(|output| output.status.success() && !output.stdout.is_empty())
    }

    #[test]
    fn a_concat_list_naming_another_blob_is_refused() {
        let (pool, victim, list) = concat_list_beside_a_blob();
        // Without the list the attack works: the fixture is the real thing.
        let mut bare = std::process::Command::new("ffmpeg");
        bare.arg("-i").arg(&list);
        assert!(converts_to_wav(&mut bare), "a bare -i follows the concat list");

        let mut guarded = ffmpeg_blocking();
        guarded.args(input_args(list.clone().into_os_string()));
        assert!(!converts_to_wav(&mut guarded), "the concat list is refused");
        let probed = ffprobe_blocking(&list).args(["-v", "error", "-show_format"]).output().unwrap();
        assert!(!probed.status.success(), "ffprobe refuses it too");

        // The blob it named still reads.
        let mut plain = ffmpeg_blocking();
        plain.args(input_args(victim.into_os_string()));
        assert!(converts_to_wav(&mut plain));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The chat's probe and audio cut, the subtitle transcript and the
    /// thumbnail, run on the concat list: none of them reads the blob it
    /// names (the conversion's test is in ffmpeg_worker).
    #[tokio::test]
    async fn the_media_helpers_refuse_a_concat_list() {
        use crate::workers::media_jobs::MediaJobClass;
        let (pool, victim, list) = concat_list_beside_a_blob();
        assert!(crate::common::media_probe::probe_media(&victim).await.is_some());
        assert!(crate::common::media_probe::probe_media(&list).await.is_none());
        let target = pool.join("out.flac");
        assert!(crate::common::transcription::extract_audio_for_transcription(
            &list,
            &target,
            None,
            MediaJobClass::Index,
        )
        .await
        .is_err());
        let subtitles = |path: PathBuf| async move {
            crate::common::subtitles::transcription_from_subtitles(&path, "a.mkv", MediaJobClass::Index)
                .await
                .map(|transcript| transcript.text)
        };
        assert_eq!(subtitles(victim.clone()).await.as_deref(), Some("the other user's words"));
        assert_eq!(subtitles(list.clone()).await, None);
        assert!(crate::api::files::generate_thumbnail_data(&victim, "mkv").await.is_some());
        assert!(crate::api::files::generate_thumbnail_data(&list, "mkv").await.is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn ordinary_media_still_opens() {
        let dir = std::env::temp_dir().join(format!("rag-ffmpeg-plain-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let make = |name: &str, input: &str, output: &[&str]| -> PathBuf {
            let path = dir.join(name);
            let made = std::process::Command::new("ffmpeg")
                .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", input])
                .args(output)
                .arg(&path)
                .status()
                .unwrap();
            assert!(made.success(), "{name}");
            path
        };
        // Blobs have no extension; ffmpeg goes by the bytes.
        let video = make("video", "testsrc=size=64x48:rate=5:duration=1", &["-c:v", "mpeg4", "-f", "mp4"]);
        let audio = make("audio", "sine=duration=1", &["-c:a", "libmp3lame", "-f", "mp3"]);
        let still = make("still", "color=red:s=16x16", &["-frames:v", "1", "-f", "image2", "-c:v", "png"]);
        // A file with an image extension (an `fs` backend's) may go to
        // image2 or jpeg_pipe, by version; it only has to open.
        let named = make("still.jpg", "color=red:s=16x16", &["-frames:v", "1"]);
        let subtitles = dir.join("cues");
        std::fs::write(&subtitles, "1\n00:00:00,000 --> 00:00:01,000\nhello\n\n").unwrap();
        for (path, format) in [
            (&video, "mov"),
            (&audio, "mp3"),
            (&still, "png_pipe"),
            (&named, ""),
            (&subtitles, "srt"),
        ] {
            let output = ffprobe_blocking(path)
                .args(["-v", "error", "-show_entries", "format=format_name", "-of", "csv=p=0"])
                .output()
                .unwrap();
            assert!(output.status.success(), "{}: {}", path.display(), String::from_utf8_lossy(&output.stderr));
            assert!(String::from_utf8_lossy(&output.stdout).contains(format), "{}", path.display());
        }
        let decoded = ffmpeg_blocking()
            .args(["-hide_banner", "-loglevel", "error"])
            .args(input_args(video.into_os_string()))
            .args(["-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"])
            .output()
            .unwrap();
        assert!(decoded.status.success() && !decoded.stdout.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_list_leaves_out_the_demuxers_that_open_other_files() {
        for name in LEFT_OUT {
            assert!(!DEMUXERS.contains(name), "{name} is both allowed and left out");
        }
        for name in ["concat", "hls", "dash", "imf", "mlv", "vobsub", "lavfi", "sdp", "rtsp"] {
            assert!(LEFT_OUT.contains(&name), "{name}");
        }
        assert!(!format_whitelist().split(',').any(|name| LEFT_OUT.contains(&name)));
    }

    /// Every demuxer the installed ffmpeg has is allowed or left out on
    /// purpose. A newer ffmpeg's demuxer is refused at run time already;
    /// this asks for the decision.
    #[test]
    fn every_installed_demuxer_is_sorted() {
        let output = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-demuxers"])
            .output()
            .unwrap();
        let listing = String::from_utf8_lossy(&output.stdout);
        let mut unsorted = Vec::new();
        // ` D  name  description` (6.x) or ` D d name  description` (8.x,
        // `d` for a device), after a ` --` / ` ---` rule.
        for line in listing.lines().skip_while(|line| !line.trim_start().starts_with("--")).skip(1) {
            let mut fields = line.split_whitespace();
            if fields.next().is_none_or(|flags| !flags.starts_with('D')) {
                continue;
            }
            let Some(mut name) = fields.next() else { continue };
            if name == "d" || name == "E" || name == "Ed" {
                name = fields.next().unwrap_or("");
            }
            let first = name.split(',').next().unwrap_or("");
            if !DEMUXERS.contains(&first) && !LEFT_OUT.contains(&first) {
                unsorted.push(name.to_string());
            }
        }
        assert!(
            unsorted.is_empty(),
            "ffmpeg has demuxers neither allowed nor left out (add each to DEMUXERS or LEFT_OUT): {unsorted:?}"
        );
    }

    /// No other code names ffmpeg or ffprobe, or writes an `-i`: each media
    /// command starts here and each file goes in through `input_args`.
    #[test]
    fn no_media_command_bypasses_the_input_guard() {
        use crate::common::source_scan::{production_lines, rust_sources};
        // Other tools whose input flag is also `-i`.
        const OTHER_TOOLS: &[(&str, &str)] = &[
            ("src/common/thumbnail.rs", "JxrDecApp"),
            ("src/workers/image_upscale_worker.rs", "realesrgan-ncnn-vulkan"),
        ];
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            if rel == "src/common/ffmpeg.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            let other_tool = OTHER_TOOLS.iter().any(|(file, _)| *file == rel);
            for (n, line) in production_lines(&text) {
                let names_program = line.contains("\"ffmpeg\"") || line.contains("\"ffprobe\"");
                let own_input = line.contains("\"-i\"") && !other_tool;
                if names_program || own_input {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
            if other_tool && text.contains("ffmpeg::") {
                found.push(format!("{rel}: builds ffmpeg commands beside another tool's -i"));
            }
        }
        assert!(found.is_empty(), "start ffmpeg/ffprobe from common::ffmpeg:\n{}", found.join("\n"));
    }
}
