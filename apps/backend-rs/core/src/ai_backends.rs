//! What a use of the AI is assigned to: the setting `ai_assignments` holds the
//! `id` of a model as AI-Router lists it (`services::assignments` reads it
//! against the router's answer). Which services a router has and what its rows
//! are is the router's; this crate only holds what the admin chose here.

use serde::{Deserialize, Serialize};

/// What a model can be assigned to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum Purpose {
    Chat,
    Caption,
    SubtitleTranslation,
}

impl Purpose {
    pub const ALL: [Purpose; 3] = [Purpose::Chat, Purpose::Caption, Purpose::SubtitleTranslation];
}

/// What each use goes to, by row id: the chat's one default row, and the
/// rows the captions and the subtitles' translation may run on (the backend
/// picks one of them for each piece of work). Unset
/// is the default, one row: the first LLM row for the chat, and the chat's
/// row for the captions and the subtitles' translation. The captions' default leaves out a row on a hosted API: the
/// index sends every image and video frame, and an API bills each (none is
/// sent there unless the admin assigns it). The subtitles' default keeps only
/// a row on this machine: a transcript is sent to another node or a hosted
/// API only where the admin assigned that row to it. An id that names no row of the
/// table, or a row that cannot serve the use, is passed over.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS), ts(optional_fields))]
#[serde(default, deny_unknown_fields)]
pub struct AiAssignments {
    /// The chat's model unless the user switches: one row, the model the
    /// chat opens on (ai-chat-default-single-2026-10-26.md).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat: Option<String>,
    /// The rows the index captions with (the batch picks one whose group is
    /// free). Empty: no captions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caption: Option<Vec<String>>,
    /// Empty reads as unset: the chat's row.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle_translation: Option<Vec<String>>,
}

impl AiAssignments {
    /// The ids the setting holds for `purpose`.
    pub fn assigned(&self, purpose: Purpose) -> Option<Vec<String>> {
        match purpose {
            Purpose::Chat => self.chat.clone().map(|id| vec![id]),
            Purpose::Caption => self.caption.clone(),
            Purpose::SubtitleTranslation => self.subtitle_translation.clone(),
        }
    }

    /// The setting as the backend reads it: ids trimmed, blanks and
    /// repeats dropped; a blank chat and an empty list of the subtitles are
    /// unset (only the captions can be turned off).
    pub fn normalized(self) -> Self {
        let ids = |ids: Option<Vec<String>>| {
            ids.map(|ids| {
                let mut kept: Vec<String> = Vec::new();
                for id in ids.into_iter().map(|id| id.trim().to_string()).filter(|id| !id.is_empty()) {
                    if !kept.contains(&id) {
                        kept.push(id);
                    }
                }
                kept
            })
        };
        let some = |ids: Option<Vec<String>>| ids.filter(|ids| !ids.is_empty());
        Self {
            chat: self.chat.map(|id| id.trim().to_string()).filter(|id| !id.is_empty()),
            caption: ids(self.caption),
            subtitle_translation: some(ids(self.subtitle_translation)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_setting_is_read_trimmed_without_blanks_and_repeats() {
        let read = AiAssignments {
            chat: Some("  ".into()),
            caption: Some(vec![" a ".into(), "".into(), "a".into(), "b".into()]),
            subtitle_translation: Some(vec![]),
        }
        .normalized();
        assert_eq!(read.chat, None, "a blank chat is unset");
        assert_eq!(read.caption, Some(vec!["a".to_string(), "b".to_string()]));
        assert_eq!(read.subtitle_translation, None, "an empty list of the subtitles is unset");
        assert_eq!(AiAssignments { caption: Some(vec![]), ..Default::default() }.normalized().caption, Some(vec![]), "only the captions can be turned off");
    }

    #[test]
    fn what_is_assigned_is_by_use() {
        let all = AiAssignments { chat: Some("c".into()), caption: Some(vec!["x".into()]), subtitle_translation: None };
        assert_eq!(all.assigned(Purpose::Chat), Some(vec!["c".to_string()]));
        assert_eq!(all.assigned(Purpose::Caption), Some(vec!["x".to_string()]));
        assert_eq!(all.assigned(Purpose::SubtitleTranslation), None);
    }
}
