//! What a conversion's advanced mode may write: one file, in a container
//! named here (ffmpeg-advanced-conversion-mode-2026-10-23.md).
//!
//! The output goes to the one descriptor the job opened
//! (`Converter::ffmpeg_output`), so a muxer that opens files of its own
//! (hls's playlist and segments, image2's numbered pictures, tee) cannot be
//! offered: it would write beside the job's file, or nowhere. ffmpeg does not
//! say which muxers do (`-h muxer=` shows no such flag), so, as with the
//! inputs' `DEMUXERS`, it is a table: every muxer of the ffmpeg builds we run
//! is in [`CONTAINERS`] or in [`LEFT_OUT`], and a test names one that is in
//! neither. A muxer missing from both (a newer ffmpeg's) is not offered.

/// A container the advanced mode writes, by the extension it is written with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContainerSpec {
    /// What a request names it by, and the output's extension.
    pub id: &'static str,
    /// The muxer (`-f`): a descriptor has no extension to pick it by.
    pub muxer: &'static str,
    pub label: &'static str,
    pub video: bool,
    pub audio: bool,
    pub subtitle: bool,
    /// One picture: the first frame is written (`-frames:v 1`).
    pub still: bool,
    /// The video encoder it is written with, for a muxer that takes any
    /// picture and is named by the encoder's (`image2pipe`).
    pub video_encoder: Option<&'static str>,
}

const fn media(id: &'static str, muxer: &'static str, label: &'static str, video: bool, audio: bool, subtitle: bool) -> ContainerSpec {
    ContainerSpec { id, muxer, label, video, audio, subtitle, still: false, video_encoder: None }
}

const fn audio(id: &'static str, muxer: &'static str, label: &'static str) -> ContainerSpec {
    media(id, muxer, label, false, true, false)
}

const fn subtitles(id: &'static str, muxer: &'static str, label: &'static str) -> ContainerSpec {
    media(id, muxer, label, false, false, true)
}

const fn moving_picture(id: &'static str, muxer: &'static str, label: &'static str) -> ContainerSpec {
    media(id, muxer, label, true, false, false)
}

const fn still(id: &'static str, label: &'static str, encoder: &'static str) -> ContainerSpec {
    ContainerSpec {
        id,
        muxer: "image2pipe",
        label,
        video: true,
        audio: false,
        subtitle: false,
        still: true,
        video_encoder: Some(encoder),
    }
}

/// The containers, by id.
pub const CONTAINERS: &[ContainerSpec] = &[
    media("3g2", "3g2", "3GPP2", true, true, true),
    media("3gp", "3gp", "3GPP", true, true, true),
    audio("aac", "adts", "AAC (ADTS)"),
    audio("ac3", "ac3", "Dolby Digital (AC-3)"),
    audio("aiff", "aiff", "AIFF"),
    audio("amr", "amr", "AMR"),
    moving_picture("apng", "apng", "Animated PNG"),
    subtitles("ass", "ass", "Advanced SubStation Alpha (ASS)"),
    audio("au", "au", "Sun AU"),
    media("avi", "avi", "AVI", true, true, false),
    moving_picture("avif", "avif", "AVIF"),
    still("bmp", "BMP", "bmp"),
    audio("caf", "caf", "Core Audio (CAF)"),
    audio("eac3", "eac3", "Dolby Digital Plus (E-AC-3)"),
    still("exr", "OpenEXR", "exr"),
    audio("flac", "flac", "FLAC"),
    media("flv", "flv", "Flash Video (FLV)", true, true, false),
    moving_picture("gif", "gif", "GIF"),
    ContainerSpec { still: true, ..moving_picture("ico", "ico", "Windows icon (ICO)") },
    still("jpg", "JPEG", "mjpeg"),
    still("jxl", "JPEG XL", "libjxl"),
    subtitles("lrc", "lrc", "LRC lyrics"),
    audio("m4a", "ipod", "MPEG-4 audio (M4A)"),
    media("mka", "matroska", "Matroska audio (MKA)", false, true, true),
    media("mkv", "matroska", "Matroska (MKV)", true, true, true),
    media("mov", "mov", "QuickTime (MOV)", true, true, true),
    audio("mp2", "mp2", "MPEG audio layer 2 (MP2)"),
    audio("mp3", "mp3", "MP3"),
    media("mp4", "mp4", "MPEG-4 (MP4)", true, true, true),
    media("mpg", "mpeg", "MPEG program stream (MPG)", true, true, false),
    media("mxf", "mxf", "MXF", true, true, false),
    media("nut", "nut", "NUT", true, true, true),
    audio("oga", "oga", "Ogg audio (OGA)"),
    media("ogg", "ogg", "Ogg", true, true, false),
    media("ogv", "ogv", "Ogg video (OGV)", true, true, false),
    audio("opus", "opus", "Opus"),
    still("png", "PNG", "png"),
    still("ppm", "PPM", "ppm"),
    still("qoi", "QOI", "qoi"),
    audio("spx", "spx", "Speex"),
    subtitles("srt", "srt", "SubRip (SRT)"),
    still("tga", "Targa (TGA)", "targa"),
    still("tif", "TIFF", "tiff"),
    media("ts", "mpegts", "MPEG transport stream (TS)", true, true, true),
    audio("tta", "tta", "True Audio (TTA)"),
    subtitles("ttml", "ttml", "TTML"),
    media("vob", "vob", "DVD video object (VOB)", true, true, true),
    subtitles("vtt", "webvtt", "WebVTT"),
    audio("w64", "w64", "Sony Wave64"),
    audio("wav", "wav", "WAV"),
    media("webm", "webm", "WebM", true, true, true),
    moving_picture("webp", "webp", "WebP"),
    media("wmv", "asf", "Windows Media (ASF/WMV)", true, true, false),
    audio("wv", "wv", "WavPack"),
];

/// The muxers ffmpeg has that are in no [`CONTAINERS`] row: each by the
/// first of its names (`sdl,sdl2` is `sdl`).
#[cfg(test)]
pub const LEFT_OUT: &[&str] = &[
    // Write more than one file, or a playlist naming others, or hand the
    // packets on to other muxers.
    "dash", "fifo", "fifo_test", "hds", "hls", "image2", "ismv", "segment", "smoothstreaming",
    "stream_segment", "tee", "webm_chunk", "webm_dash_manifest",
    // Send to the network.
    "rtp", "rtp_mpegts", "rtsp", "sap",
    // Play on a device.
    "alsa", "caca", "fbdev", "opengl", "oss", "pulse", "sdl", "video4linux2", "xv",
    // Write no media: checksums, timestamps, metadata, fingerprints.
    "chromaprint", "crc", "ffmetadata", "framecrc", "framehash", "framemd5", "hash", "md5",
    "mkvtimestamp_v2", "null", "streamhash", "uncodedframecrc",
    // A bare stream with no container to keep its timing or its parameters.
    "a64", "ac4", "adx", "aea", "alaw", "apv", "aptx", "aptx_hd", "avs2", "avs3", "bit",
    "cavsvideo", "codec2", "codec2raw", "data", "daud", "dfpwm", "dirac", "dnxhd", "dts", "evc",
    "f32be", "f32le", "f64be", "f64le", "g722", "g723_1", "g726", "g726le", "gsm", "h261", "h263",
    "h264", "hevc", "iamf", "ilbc", "ivf", "latm", "lc3", "m4v", "mjpeg", "mlp", "mpeg1video",
    "mpeg2video", "mpjpeg", "mulaw", "obu", "rawvideo", "s16be", "s16le", "s24be", "s24le",
    "s32be", "s32le", "s8", "sbc", "smjpeg", "truehd", "u16be", "u16le", "u24be", "u24le", "u32be",
    "u32le", "u8", "vc1", "vc1test", "vvc", "yuv4mpegpipe",
    // Subtitle formats for broadcast or old players, which need their own
    // frame rates or bitmaps.
    "jacosub", "mcc", "microdvd", "rcwt", "scc", "sup",
    // One player's or one device's format, with fixed parameters it checks
    // (DV's frame sizes, DVD/VCD's rates) or that nothing here reads.
    "alp", "amv", "apm", "argo_asf", "argo_cvg", "asf_stream", "ast", "avm2", "dv", "dvd", "f4v",
    "film_cpk", "filmstrip", "fits", "gxf", "ircam", "kvag", "mmf", "mxf_d10", "mxf_opatom", "oma",
    "psp", "rm", "roq", "rso", "sox", "spdif", "svcd", "swf", "vcd", "vidc", "voc", "wsaud", "wtv",
];

/// The muxers named in a `ffmpeg -muxers` listing (the first of each line's
/// names), after its legend.
pub fn listed_muxers(listing: &str) -> Vec<&str> {
    // ` E  name  description` (6.x) or ` E d name …` / `  E name …` (8.x),
    // after a ` --` rule; the legend before it has ` E = Muxing supported`.
    listing
        .lines()
        .skip_while(|line| !line.trim_start().starts_with("--"))
        .skip(1)
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let flags = fields.next()?;
            if !flags.contains('E') {
                return None;
            }
            let mut name = fields.next()?;
            if name == "d" {
                name = fields.next()?;
            }
            name.split(',').next()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ids_are_sorted_and_name_a_kind_of_stream() {
        let mut ids: Vec<&str> = CONTAINERS.iter().map(|spec| spec.id).collect();
        let listed = ids.clone();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids, listed, "the ids are sorted, each once");
        for spec in CONTAINERS {
            assert!(spec.video || spec.audio || spec.subtitle, "{} holds nothing", spec.id);
            assert!(spec.id.chars().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit()), "{}", spec.id);
            assert_eq!(spec.muxer == "image2pipe", spec.video_encoder.is_some(), "{}", spec.id);
            assert!(!LEFT_OUT.contains(&spec.muxer), "{} is both offered and left out", spec.muxer);
        }
    }

    #[test]
    fn the_listing_is_read_after_its_legend() {
        let listing = " D. = Demuxing supported\n .E = Muxing supported\n --\n  E 3g2             3GP2\n D  aac             raw ADTS\n  E sdl,sdl2        SDL2 output device\n E d alsa          ALSA\n";
        assert_eq!(listed_muxers(listing), vec!["3g2", "sdl", "alsa"]);
        assert!(listed_muxers("").is_empty());
    }

    /// Every muxer the installed ffmpeg has is offered or left out on
    /// purpose; one in neither (a newer ffmpeg's) asks for the decision.
    #[test]
    fn every_installed_muxer_is_sorted() {
        let Ok(output) = std::process::Command::new("ffmpeg").args(["-hide_banner", "-muxers"]).output() else {
            crate::common::converter::skipped("no ffmpeg");
            return;
        };
        let listing = String::from_utf8_lossy(&output.stdout);
        let unsorted: Vec<&str> = listed_muxers(&listing)
            .into_iter()
            .filter(|name| !LEFT_OUT.contains(name) && !CONTAINERS.iter().any(|spec| spec.muxer == *name))
            .collect();
        assert!(unsorted.is_empty(), "ffmpeg has muxers neither offered nor left out (add each to CONTAINERS or LEFT_OUT): {unsorted:?}");
    }
}
