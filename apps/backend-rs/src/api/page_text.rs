//! The words of the pages the server writes itself, in each language
//! (architecture-review-language-2026-10-17.md): a published page's password
//! form and folder listing, and the preview text of a share's page. The
//! app's own screens are translated by the frontend's catalogs; these are
//! served before any of it loads, or to a crawler that runs none of it.

use crate::common::language::Language;

pub(crate) struct PageText {
    pub password_required: &'static str,
    pub page_is_protected: &'static str,
    pub password: &'static str,
    pub unlock: &'static str,
    pub verification_failed: &'static str,
    pub network_error: &'static str,
    pub index_of: &'static str,
    pub name: &'static str,
    pub kind: &'static str,
    pub folder: &'static str,
    pub file: &'static str,
    pub shared_photo_album: &'static str,
    pub photo_gallery: &'static str,
    pub shared_folder: &'static str,
    pub shared_file: &'static str,
    pub shared_chat: &'static str,
    pub share: &'static str,
}

const JA: PageText = PageText {
    password_required: "パスワードが必要です",
    page_is_protected: "この公開ページは保護されています。",
    password: "パスワード",
    unlock: "解除",
    verification_failed: "認証に失敗しました",
    network_error: "ネットワークエラー",
    index_of: "フォルダの中身",
    name: "名前",
    kind: "種類",
    folder: "フォルダ",
    file: "ファイル",
    shared_photo_album: "共有写真アルバム",
    photo_gallery: "写真ギャラリー",
    shared_folder: "共有フォルダ",
    shared_file: "共有ファイル",
    shared_chat: "共有された AI チャット",
    share: "共有",
};

const EN: PageText = PageText {
    password_required: "Password Required",
    page_is_protected: "This published page is protected.",
    password: "Password",
    unlock: "Unlock",
    verification_failed: "Verification failed",
    network_error: "Network error",
    index_of: "Index of",
    name: "Name",
    kind: "Type",
    folder: "Folder",
    file: "File",
    shared_photo_album: "Shared photo album",
    photo_gallery: "Photo gallery",
    shared_folder: "Shared folder",
    shared_file: "Shared file",
    shared_chat: "Shared AI chat",
    share: "Share",
};

pub(crate) fn page_text(language: Language) -> &'static PageText {
    match language {
        Language::Ja => &JA,
        Language::En => &EN,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AR-35: the API answers with codes the frontend translates, and the
    /// pages the server writes take their words from this table. A sentence
    /// in a handler is a language the catalogs do not reach; Japanese is the
    /// one that shows, so the test looks for it. The prefectures of
    /// `photos/places.rs` are data the geocoder answers with, not words for
    /// the reader.
    #[test]
    fn the_api_writes_its_words_here_only() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let japanese = regex::Regex::new(r#""[^"]*[\p{Hiragana}\p{Katakana}\p{Han}][^"]*""#).unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            if !rel.starts_with("src/api/") || rel == "src/api/page_text.rs" || rel == "src/api/photos/places.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                if !line.trim_start().starts_with("//") && japanese.is_match(line) {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "words in the API; answer with a code, or add a row here:\n{}", found.join("\n"));
    }

    #[test]
    fn every_language_has_every_word() {
        for language in [Language::Ja, Language::En] {
            let text = page_text(language);
            for word in [
                text.password_required,
                text.page_is_protected,
                text.password,
                text.unlock,
                text.verification_failed,
                text.network_error,
                text.index_of,
                text.name,
                text.kind,
                text.folder,
                text.file,
                text.shared_photo_album,
                text.photo_gallery,
                text.shared_folder,
                text.shared_file,
                text.shared_chat,
                text.share,
            ] {
                assert!(!word.trim().is_empty(), "{language:?}");
            }
        }
    }
}
