//! What indexing a file takes, decided in one place
//! (architecture-review-stage-results-2026-10-17.md AR-44). Phase 1 spawns the plan's
//! stages; phase 2 builds the file's units by its class from what the
//! stages reported, and runs no model itself. The two used to classify the
//! file each their own way ("Classification must mirror process_ingestion"),
//! and phase 2 ran the models itself when it found no result.

use super::*;
use crate::workers::rag_index_state::RagStage;

/// What a file is to the index.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FileClass {
    Image,
    Text,
    Document,
    Video,
    Audio,
    /// FM and chip music a viewer plays as data (`media_types::Kind::Song`):
    /// not audio, so no transcription; indexed by its name and, where the
    /// server reads them, its title, composer and memo.
    Song,
    /// Indexed by its name and path only.
    Other,
}

impl FileClass {
    /// The class a file's row (`media_types`) decides on its own: images
    /// of the gallery, text and documents. Audio and video also need the
    /// media metadata.
    fn by_row(row: Option<&media_types::ExtInfo>) -> Option<Self> {
        let row = row?;
        match row.kind {
            media_types::Kind::Image if row.photo => Some(Self::Image),
            media_types::Kind::Text => Some(Self::Text),
            media_types::Kind::Document => Some(Self::Document),
            media_types::Kind::Song => Some(Self::Song),
            _ => None,
        }
    }

    /// The class of a file its row did not decide, from its media
    /// metadata. A name with no extension that is not audio or video is
    /// read as text.
    fn by_media(filename: &str, row: Option<&media_types::ExtInfo>, media_metadata: Option<&Value>) -> Self {
        match media_kind_for(row, media_metadata).as_deref() {
            Some("video") => Self::Video,
            Some("audio") => Self::Audio,
            _ if file_ext_lower(filename).is_empty() => Self::Text,
            _ => Self::Other,
        }
    }

    /// What a child of a file of this class is told it reads.
    pub(super) fn stage_media(self) -> Option<StageMedia> {
        match self {
            Self::Image => Some(StageMedia::Image),
            Self::Video => Some(StageMedia::Video),
            Self::Audio => Some(StageMedia::Audio),
            Self::Text | Self::Document | Self::Song | Self::Other => None,
        }
    }

    /// The media kind the media units are built with.
    pub(super) fn media_kind(self) -> Option<&'static str> {
        match self {
            Self::Video => Some("video"),
            Self::Audio => Some("audio"),
            _ => None,
        }
    }
}

/// A file's class and the model stages the settings turn on for it.
pub(super) struct IndexPlan {
    pub(super) class: FileClass,
    pub(super) stages: Vec<Stage>,
    /// The stages the switches ask for that no row serves: left out, and
    /// recorded so that a row added later brings the file back.
    pub(super) unserved: Vec<Stage>,
    /// The media metadata read to classify the file, when it was.
    pub(super) media_metadata: Option<Value>,
}

impl IndexPlan {
    pub(super) async fn for_file(backend: &BackendClient, file_uuid: &str, filename: &str, stages: &[RagStage]) -> Self {
        let row = file_row(backend, file_uuid, filename).await;
        let (class, media_metadata) = match FileClass::by_row(row) {
            Some(class) => (class, None),
            None => {
                let media_metadata = match backend.get_media_metadata(file_uuid).await {
                    Ok(value) => value,
                    Err(error) => {
                        tracing::warn!(filename, %error, "the media metadata could not be read to classify the file");
                        None
                    }
                };
                (FileClass::by_media(filename, row, media_metadata.as_ref()), media_metadata)
            }
        };
        Self { class, stages: stages_for(class, stages), unserved: unserved_for(class, stages), media_metadata }
    }
}

/// The file's row: by its extension, and for an extension two types share
/// (`.ts`) by its first bytes, read from the backend.
async fn file_row(backend: &BackendClient, file_uuid: &str, filename: &str) -> Option<&'static media_types::ExtInfo> {
    let ext = file_ext_lower(filename);
    let needed = media_types::head_needed(&ext);
    if needed == 0 {
        return media_types::ext_info(&ext);
    }
    let head = match backend.get_bytes_prefix(&format!("files/{file_uuid}"), Duration::from_secs(30), needed).await {
        Ok(Some((bytes, _, _))) => bytes,
        Ok(None) => Vec::new(),
        Err(error) => {
            tracing::warn!(filename, %error, "the file's first bytes could not be read to classify it");
            Vec::new()
        }
    };
    media_types::classify(&ext, &head)
}

/// The model stages a file of `class` may take.
fn takes(class: FileClass) -> &'static [Stage] {
    match class {
        FileClass::Image => &[Stage::Caption, Stage::Ocr],
        FileClass::Video => &[Stage::Caption, Stage::Transcription],
        FileClass::Audio => &[Stage::Transcription],
        FileClass::Text | FileClass::Document | FileClass::Song | FileClass::Other => &[],
    }
}

/// The model stages a file of `class` takes: those the switches ask for and
/// a row serves (ai-feature-availability-2026-10-27.md). A stage with no row
/// is not queued: its work would wait for a server nobody set up.
pub(super) fn stages_for(class: FileClass, stages: &[RagStage]) -> Vec<Stage> {
    takes(class)
        .iter()
        .copied()
        .filter(|&stage| {
            stages.iter().any(|rag| rag.stage == stage && rag.served)
                // Even with whisper off or without a row: the child still
                // reads a subtitle track, which needs no model (PA-92).
                || (class == FileClass::Video && stage == Stage::Transcription)
        })
        .collect()
}

/// The model stages a file of `class` is asked for that no row serves.
pub(super) fn unserved_for(class: FileClass, stages: &[RagStage]) -> Vec<Stage> {
    takes(class).iter().copied().filter(|&stage| stages.iter().any(|rag| rag.stage == stage && !rag.served)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_classed_once_by_its_name_then_its_media() {
        let row = media_types::ext_info;
        assert_eq!(FileClass::by_row(row("JPG")), Some(FileClass::Image));
        assert_eq!(FileClass::by_row(row("md")), Some(FileClass::Text));
        assert_eq!(FileClass::by_row(row("ts")), Some(FileClass::Text), "TypeScript, by its name");
        assert_eq!(FileClass::by_row(row("pdf")), Some(FileClass::Document));
        assert_eq!(FileClass::by_row(row("m4a")), None);
        // A song is not audio: no transcription, and its media metadata is not asked for.
        for extension in ["vgm", "s98", "m26", "nsf"] {
            assert_eq!(FileClass::by_row(row(extension)), Some(FileClass::Song), "{extension}");
        }
        assert!(stages_for(FileClass::Song, &[RagStage { stage: Stage::Transcription, served: true }]).is_empty());
        assert_eq!(FileClass::Song.stage_media().map(|_| ()), None);
        assert_eq!(FileClass::Song.media_kind(), None);
        // `.m` is a song by its first bytes only; by its name it is not even read as text.
        assert_eq!(FileClass::by_row(row("m")), None);
        let video = serde_json::json!({"media_type": "video"});
        assert_eq!(FileClass::by_media("clip", None, Some(&video)), FileClass::Video, "a video with no extension");
        assert_eq!(FileClass::by_media("README", None, None), FileClass::Text);
        assert_eq!(FileClass::by_media("talk.m4a", row("m4a"), None), FileClass::Audio);
        assert_eq!(FileClass::by_media("a.bin", None, None), FileClass::Other);
        // A transport stream named `.ts`, by its first bytes.
        let mut stream = vec![0u8; media_types::head_needed("ts")];
        stream.iter_mut().step_by(188).for_each(|byte| *byte = 0x47);
        let sniffed = media_types::classify("ts", &stream);
        assert_eq!(FileClass::by_row(sniffed), None);
        assert_eq!(FileClass::by_media("rec.ts", sniffed, None), FileClass::Video);
    }

    #[test]
    fn the_switches_and_the_rows_decide_the_stages() {
        let rag = |stage, served| RagStage { stage, served };
        let all = [rag(Stage::Caption, true), rag(Stage::Ocr, true)];
        assert_eq!(stages_for(FileClass::Image, &all), [Stage::Caption, Stage::Ocr]);
        assert_eq!(stages_for(FileClass::Video, &all), [Stage::Caption, Stage::Transcription], "subtitles need no model");
        assert!(stages_for(FileClass::Audio, &all).is_empty(), "whisper is not asked for");
        assert!(stages_for(FileClass::Text, &all).is_empty());
        assert!(unserved_for(FileClass::Image, &all).is_empty());
        assert_eq!(stages_for(FileClass::Image, &all[1..]), [Stage::Ocr], "captions are not asked for");

        // Asked for, with no row: not queued, and recorded.
        let rowless = [rag(Stage::Caption, false), rag(Stage::Ocr, true), rag(Stage::Transcription, false)];
        assert_eq!(stages_for(FileClass::Image, &rowless), [Stage::Ocr]);
        assert_eq!(unserved_for(FileClass::Image, &rowless), [Stage::Caption]);
        assert!(stages_for(FileClass::Audio, &rowless).is_empty());
        assert_eq!(unserved_for(FileClass::Audio, &rowless), [Stage::Transcription]);
        assert_eq!(stages_for(FileClass::Video, &rowless), [Stage::Transcription], "its subtitles are still read");
        assert_eq!(unserved_for(FileClass::Video, &rowless), [Stage::Caption, Stage::Transcription]);
    }
}
