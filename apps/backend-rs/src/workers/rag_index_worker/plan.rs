//! What indexing a file takes, decided in one place
//! (architecture-review-stage-results-2026-10-17.md AR-44). Phase 1 spawns the plan's
//! stages; phase 2 builds the file's units by its class from what the
//! stages reported, and runs no model itself. The two used to classify the
//! file each their own way ("Classification must mirror process_ingestion"),
//! and phase 2 ran the models itself when it found no result.

use super::*;
use crate::common::settings::Settings;

/// What a file is to the index.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FileClass {
    Image,
    Text,
    Document,
    Video,
    Audio,
    /// Indexed by its name and path only.
    Other,
}

impl FileClass {
    /// The class a file's name decides on its own: images, text and
    /// documents. Audio and video also need the media metadata (plain
    /// extension mapping does not know every audio format).
    fn by_name(filename: &str) -> Option<Self> {
        if media_types::media_kind_for_name(filename) == Some("image") {
            return Some(Self::Image);
        }
        let ext = file_ext_lower(filename);
        if is_text_extension(&ext) {
            return Some(Self::Text);
        }
        if is_document_extension(&ext) {
            return Some(Self::Document);
        }
        None
    }

    /// The class of a file its name did not decide, from its media
    /// metadata. A name with no extension that is not audio or video is
    /// read as text.
    fn by_media(filename: &str, media_metadata: Option<&Value>) -> Self {
        match media_kind_for_filename(filename, media_metadata).as_deref() {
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
            Self::Text | Self::Document | Self::Other => None,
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
    /// The media metadata read to classify the file, when it was.
    pub(super) media_metadata: Option<Value>,
}

impl IndexPlan {
    pub(super) async fn for_file(backend: &BackendClient, file_uuid: &str, filename: &str, settings: &Settings) -> Self {
        let (class, media_metadata) = match FileClass::by_name(filename) {
            Some(class) => (class, None),
            None => {
                let media_metadata = match backend.get_media_metadata(file_uuid).await {
                    Ok(value) => value,
                    Err(error) => {
                        tracing::warn!(filename, %error, "the media metadata could not be read to classify the file");
                        None
                    }
                };
                (FileClass::by_media(filename, media_metadata.as_ref()), media_metadata)
            }
        };
        Self { class, stages: stages_for(class, settings), media_metadata }
    }
}

/// The model stages a file of `class` takes under `settings`.
pub(super) fn stages_for(class: FileClass, settings: &Settings) -> Vec<Stage> {
    let mut stages = Vec::new();
    match class {
        FileClass::Image => {
            if settings.image_ai_processing_enabled {
                stages.push(Stage::Caption);
            }
            if settings.yomitoku_ocr_enabled {
                stages.push(Stage::Ocr);
            }
        }
        FileClass::Video => {
            if settings.image_ai_processing_enabled {
                stages.push(Stage::Caption);
            }
            // Even with whisper off: the child still reads a subtitle track,
            // which needs no model (PA-92).
            stages.push(Stage::Transcription);
        }
        FileClass::Audio => {
            if settings.whisper_transcription_enabled {
                stages.push(Stage::Transcription);
            }
        }
        FileClass::Text | FileClass::Document | FileClass::Other => {}
    }
    stages
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_classed_once_by_its_name_then_its_media() {
        assert_eq!(FileClass::by_name("a.JPG"), Some(FileClass::Image));
        assert_eq!(FileClass::by_name("notes.md"), Some(FileClass::Text));
        assert_eq!(FileClass::by_name("paper.pdf"), Some(FileClass::Document));
        assert_eq!(FileClass::by_name("talk.m4a"), None);
        let video = serde_json::json!({"media_type": "video"});
        assert_eq!(FileClass::by_media("clip", Some(&video)), FileClass::Video, "a video with no extension");
        assert_eq!(FileClass::by_media("README", None), FileClass::Text);
        assert_eq!(FileClass::by_media("talk.m4a", None), FileClass::Audio);
        assert_eq!(FileClass::by_media("a.bin", None), FileClass::Other);
    }

    #[test]
    fn the_settings_decide_the_stages() {
        let mut settings = Settings {
            image_ai_processing_enabled: true,
            yomitoku_ocr_enabled: true,
            whisper_transcription_enabled: false,
            ..Settings::default()
        };
        assert_eq!(stages_for(FileClass::Image, &settings), [Stage::Caption, Stage::Ocr]);
        assert_eq!(stages_for(FileClass::Video, &settings), [Stage::Caption, Stage::Transcription], "subtitles need no model");
        assert!(stages_for(FileClass::Audio, &settings).is_empty());
        assert!(stages_for(FileClass::Text, &settings).is_empty());
        settings.image_ai_processing_enabled = false;
        assert_eq!(stages_for(FileClass::Image, &settings), [Stage::Ocr]);
    }
}
