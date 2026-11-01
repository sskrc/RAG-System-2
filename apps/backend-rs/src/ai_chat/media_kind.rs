//! Whether a file is audio or video: what the conversation's files and the
//! recordings uploaded ahead are told apart by.

use super::*;
use crate::common::media_probe::{probe_media, MediaProbe};
use crate::common::transcription::transcription_from_stored;
use crate::stores::media_metadata::ContentFingerprint;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum MediaKind {
    Audio,
    Video,
}

impl MediaKind {
    fn label(self) -> &'static str {
        match self {
            MediaKind::Audio => "音声",
            MediaKind::Video => "動画",
        }
    }
}

/// Audio or video, from the MIME type when there is one and the extension
/// otherwise.
pub(super) fn media_kind_of(name: &str, mime: Option<&str>) -> Option<MediaKind> {
    let mime = mime.unwrap_or("").trim().to_ascii_lowercase();
    if mime.starts_with("video/") {
        return Some(MediaKind::Video);
    }
    if mime.starts_with("audio/") {
        return Some(MediaKind::Audio);
    }
    // What it may be: a `.ts` may be a transport stream. ffprobe decides
    // (`media_kind_from_probe`).
    match crate::common::media_types::ext_rows(&file_ext_lower(name)).find_map(crate::common::media_types::ExtInfo::av_kind)? {
        crate::common::media_types::Kind::Video => Some(MediaKind::Video),
        _ => Some(MediaKind::Audio),
    }
}

/// Audio or video by what ffprobe found in the file: a video stream (not
/// cover art), else an audio stream. `None` when it found neither, or could
/// not read the file as media at all.
pub(super) fn media_kind_from_probe(probe: Option<&MediaProbe>) -> Option<MediaKind> {
    let probe = probe?;
    if probe.has_video() {
        Some(MediaKind::Video)
    } else if probe.audio_codec.is_some() {
        Some(MediaKind::Audio)
    } else {
        None
    }
}

/// `M:SS`, or `H:MM:SS` from an hour on.
pub(super) fn format_clock(seconds: f64) -> String {
    let total = seconds.max(0.0).floor() as u64;
    let (hours, minutes, secs) = (total / 3600, (total / 60) % 60, total % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{secs:02}")
    } else {
        format!("{minutes}:{secs:02}")
    }
}

pub(super) fn describe_media(kind: MediaKind, probe: Option<&MediaProbe>) -> String {
    let Some(probe) = probe else {
        return kind.label().to_string();
    };
    let mut parts = vec![kind.label().to_string()];
    if let Some(duration) = probe.duration {
        parts.push(format!("長さ {}", format_clock(duration)));
    }
    if let Some((width, height, codec)) = probe.video.as_ref() {
        parts.push(format!("{width}x{height} {codec}"));
    }
    if let Some(codec) = probe.audio_codec.as_deref() {
        parts.push(format!("音声 {codec}"));
    } else if kind == MediaKind::Video {
        parts.push("音声なし".to_string());
    }
    parts.join(" / ")
}

fn chapter_lines(probe: Option<&MediaProbe>, limit: usize) -> Vec<String> {
    let Some(probe) = probe else {
        return Vec::new();
    };
    let mut lines: Vec<String> = probe
        .chapters
        .iter()
        .take(limit)
        .map(|chapter| {
            let title = if chapter.title.is_empty() {
                "(無題)"
            } else {
                chapter.title.as_str()
            };
            format!("- {} {title}", format_clock(chapter.start))
        })
        .collect();
    if probe.chapters.len() > limit {
        lines.push(format!("- … ほか {} 件", probe.chapters.len() - limit));
    }
    lines
}

/// What `open_original_file` (and `read_file`) say about an audio / video
/// file instead of its bytes read as text, which is what they used to return.
pub(super) async fn media_overview(
    state: &ServerChat,
    inode: &Inode,
    local_path: &Path,
    display_path: &str,
) -> Option<String> {
    // The extension only says it may be: `.ts` is TypeScript as often as an
    // MPEG transport stream, `go.mod` and a device tree's `.dts` are text.
    // It is media when ffprobe finds a stream to play (PA-198).
    media_kind_of(&inode.name, None)?;
    let probe = probe_media(local_path).await;
    let kind = media_kind_from_probe(probe.as_ref())?;
    let mut lines = vec![format!("{display_path}: {}", describe_media(kind, probe.as_ref()))];
    let chapters = chapter_lines(probe.as_ref(), 20);
    if !chapters.is_empty() {
        lines.push("チャプター:".to_string());
        lines.extend(chapters);
    }
    let fingerprint = ContentFingerprint::of(inode);
    let uuid = inode.file_uuid.as_str();
    let transcript = state
        .app.media_metadata_store
        .get_fresh_transcription_by_uuid(uuid, fingerprint)
        .ok()
        .flatten()
        .and_then(|stored| crate::stores::media_metadata::transcription_payload(Some(&stored)))
        .and_then(|payload| transcription_from_stored(&payload));
    match transcript {
        Some(transcript) => {
            lines.push(format!(
                "文字起こし: 保存済み ({} 区間 / {} 字)。冒頭: {}",
                transcript.chunks.len(),
                transcript.text.chars().count(),
                trim_text(&normalize_whitespace(&transcript.text), 300)
            ));
        }
        None => lines.push(
            "文字起こし: まだありません (media_transcript を呼ぶとその場で作ります)".to_string(),
        ),
    }
    if kind == MediaKind::Video {
        let captions = state
            .app.media_metadata_store
            .get_fresh_frame_captions_by_uuid(uuid, fingerprint)
            .ok()
            .flatten()
            .map(|captions| captions.units);
        let caption_lines: Vec<String> = captions
            .as_ref()
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|unit| {
                let seconds = unit
                    .pointer("/metadata/frame_seconds")
                    .and_then(Value::as_f64)?;
                let text = unit
                    .get("source_text")
                    .and_then(Value::as_str)
                    .or_else(|| unit.pointer("/metadata/caption_text").and_then(Value::as_str))?;
                Some(format!("- {} {}", format_clock(seconds), trim_text(text.trim(), 120)))
            })
            .take(12)
            .collect();
        if !caption_lines.is_empty() {
            lines.push("場面の説明 (インデックスのフレームキャプション):".to_string());
            lines.extend(caption_lines);
        }
    }
    lines.push(String::new());
    lines.push("この録音・動画の中身は、AI-Router のツール (media_transcript・video_frames) には、会話のファイル (chat:<id>) として渡したときだけ読めます。ストレージのこのファイルの発話は、保存済みの文字起こしだけが読めます。".to_string());
    Some(lines.join("\n"))
}

/// The sidecar that held an attachment's transcript, beside its bytes: a file
/// that was staged before words were no longer made at the upload still has
/// one, and moves with it.
pub(super) fn transcript_sidecar(media_path: &Path) -> PathBuf {
    let mut name = media_path.as_os_str().to_owned();
    name.push(".transcript.json");
    PathBuf::from(name)
}
