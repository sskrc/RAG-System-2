//! Which language the assistant answers in.
//!
//! The prompts used to end with a hard-coded "返答は自然な日本語で簡潔に。"
//! while the rest of the app has a complete ja/en catalog and a per-user
//! language switch, so an English UI got Japanese answers.
//!
//! Only the *instruction* is swapped, not the whole prompt: the tool rules are
//! long, load-bearing and validated against the models in use, and maintaining
//! two translations of them would let the two drift apart silently. Models
//! follow an explicit output-language directive regardless of the language the
//! surrounding instructions are written in.

/// Language the reply is asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum ReplyLanguage {
    #[default]
    Ja,
    En,
}

impl ReplyLanguage {
    /// Parse a BCP-47-ish tag (`en`, `en-US`, `ja_JP`); unknown tags are `None`
    /// so the caller can fall through to the next source.
    pub(super) fn from_tag(tag: &str) -> Option<Self> {
        let primary = tag
            .trim()
            .split(['-', '_'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        match primary.as_str() {
            "ja" => Some(Self::Ja),
            "en" => Some(Self::En),
            _ => None,
        }
    }

    /// First understood language in an `Accept-Language` header, in the order
    /// the client listed them. Quality values are ignored: browsers already
    /// emit the list in preference order, and honouring `q=` would only change
    /// the answer for hand-written headers.
    pub(super) fn from_accept_language(header: &str) -> Option<Self> {
        header
            .split(',')
            .filter_map(|part| Self::from_tag(part.split(';').next().unwrap_or_default()))
            .next()
    }

    /// The line appended to the system prompt.
    pub(super) fn reply_instruction(self) -> &'static str {
        match self {
            Self::Ja => "返答は自然な日本語で簡潔に。",
            Self::En => "Reply in natural English, concisely. Write every user-facing sentence in English even though these instructions are in Japanese.",
        }
    }

    /// How to phrase a refusal/constraint back to the user, used inside tool
    /// feedback where the old text said "ユーザーに日本語で説明してください".
    pub(super) fn explain_instruction(self) -> &'static str {
        match self {
            Self::Ja => "制約をユーザーに日本語で説明してください",
            Self::En => "explain the constraint to the user in English",
        }
    }

    /// The tag a pending card keeps, so what runs once it is approved
    /// speaks the language of the turn that made it.
    pub(super) fn tag(self) -> &'static str {
        match self {
            Self::Ja => "ja",
            Self::En => "en",
        }
    }

    /// What a vision model is asked about an image in a chat turn: a short
    /// description in the reply language, with the text in the image. The
    /// one place the instruction is written; the attachment, the read tool,
    /// the video frames and both API families used to carry their own
    /// Japanese copy of it (AR-35).
    pub(super) fn image_description_prompt(self, context: &str) -> String {
        let context = crate::common::text::trim_text(context, 400);
        match self {
            Self::Ja => format!(
                "この画像を日本語で簡潔に説明してください。必要なら画像内テキストもできるだけ抽出してください。質問の文脈: {context}"
            ),
            Self::En => format!(
                "Describe this image concisely in English. If it contains text, extract as much of it as you can. Context of the question: {context}"
            ),
        }
    }

    /// The whole of `direct_system_prompt`'s language clause.
    pub(super) fn direct_reply_instruction(self) -> &'static str {
        match self {
            Self::Ja => "挨拶、雑談、一般説明、確認に自然な日本語で簡潔に答えてください。",
            Self::En => "Answer greetings, small talk, general explanations and confirmations in natural English, concisely. Write every user-facing sentence in English even though these instructions are in Japanese.",
        }
    }
}

/// Resolve the reply language for one turn.
///
/// Explicit request field first (the UI's live i18n language, which is what
/// the user is actually reading), then `Accept-Language`, then the instance
/// default (`FS_DEFAULT_LANGUAGE`), then Japanese.
pub(super) fn resolve_reply_language(
    requested: Option<&str>,
    accept_language: Option<&str>,
    instance_default: &str,
) -> ReplyLanguage {
    requested
        .and_then(ReplyLanguage::from_tag)
        .or_else(|| accept_language.and_then(ReplyLanguage::from_accept_language))
        .or_else(|| ReplyLanguage::from_tag(instance_default))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_are_matched_on_the_primary_subtag() {
        assert_eq!(ReplyLanguage::from_tag("en-US"), Some(ReplyLanguage::En));
        assert_eq!(ReplyLanguage::from_tag("ja_JP"), Some(ReplyLanguage::Ja));
        assert_eq!(ReplyLanguage::from_tag(" EN "), Some(ReplyLanguage::En));
        assert_eq!(ReplyLanguage::from_tag("fr"), None);
        assert_eq!(ReplyLanguage::from_tag(""), None);
    }

    #[test]
    fn accept_language_takes_the_first_understood_entry() {
        assert_eq!(
            ReplyLanguage::from_accept_language("fr-CA,fr;q=0.9,en;q=0.8"),
            Some(ReplyLanguage::En)
        );
        assert_eq!(ReplyLanguage::from_accept_language("de,it"), None);
    }

    #[test]
    fn request_field_wins_then_header_then_instance_default() {
        assert_eq!(
            resolve_reply_language(Some("en"), Some("ja"), "ja"),
            ReplyLanguage::En
        );
        assert_eq!(
            resolve_reply_language(None, Some("en-GB,en"), "ja"),
            ReplyLanguage::En
        );
        assert_eq!(resolve_reply_language(None, None, "en"), ReplyLanguage::En);
        // Unknown values fall through rather than picking the wrong language.
        assert_eq!(
            resolve_reply_language(Some("fr"), Some("de"), "xx"),
            ReplyLanguage::Ja
        );
    }
}
