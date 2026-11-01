//! What a turn takes of the server's storage before it runs: the folder the
//! screen has open, and a place a question's answer names.

use super::*;

/// The folder the screen has open, and the line that tells the model of the
/// file selected: `"/"` and no line when none is, or the user cannot see it.
pub(super) fn selected_folder(state: &ServerChat, uid: u32, request: &ChatRequest) -> (String, Option<String>) {
    let mut folder = "/".to_string();
    let mut note = None;
    let selected_uuid = request.selected_file_uuid.as_deref().map(str::trim).unwrap_or("");
    if selected_uuid.is_empty() {
        return (folder, note);
    }
    if let Ok(Some(inode)) = state.app.metadata.get_inode_by_uuid(selected_uuid) {
        if check_visible(&state.app, &inode, uid) {
            if let Ok(path) = state.app.metadata.full_path(inode.id) {
                folder = if inode.kind == FileKind::Directory { normalize_virtual_path(&path) } else { virtual_parent_and_name(&path).0 };
                note = Some(format!("選択中のファイルpath: {path}"));
            }
        }
    }
    (folder, note)
}

/// `place` against storage: the path as `uid` sees it, of the kind the
/// question asks for.
pub(super) fn place_in_storage(state: &ServerChat, uid: u32, path: &str, pick: Option<Pick>, language: language::Language) -> Result<String, String> {
    let en = language == language::Language::En;
    let inode = lookup_path(state, path, uid).map_err(|_| if en { "not found" } else { "見つかりません" }.to_string())?;
    let folder = inode.kind == FileKind::Directory;
    match (pick, folder) {
        (Some(Pick::Folder), false) => Err(if en { "not a folder" } else { "フォルダではありません" }.to_string()),
        (Some(Pick::File), true) => Err(if en { "not a file" } else { "ファイルではありません" }.to_string()),
        _ => Ok(normalize_virtual_path(path)),
    }
}

#[cfg(test)]
mod place_tests {
    use super::*;

    /// A question that asks for a place takes the path of a folder (or a
    /// file) the user can see, looked up again; anything else is the path
    /// with why it was not taken.
    #[test]
    fn a_place_is_looked_up_again_as_the_user() {
        let questions = parse_questions(&json!({"questions": [
            {"question": "保存先は？", "header": "保存先", "pick": "directory", "options": ["/a"]},
            {"question": "どのファイル？", "pick": "file"},
            {"question": "形式は？", "options": ["mp4"]},
        ]}))
        .unwrap();
        assert_eq!((questions[0].pick, questions[0].options.len()), (Some(Pick::Folder), 0), "a place has no choices");
        assert_eq!(questions[1].pick, Some(Pick::File));
        let state = crate::api::test_support::test_chat();
        let place = |path: &str, pick: Option<Pick>| place_in_storage(&state, 1000, path, pick, language::Language::Ja);
        let answers = checked_answers(
            &questions,
            &[
                QuestionAnswer { path: " / ".into(), ..Default::default() },
                QuestionAnswer { path: "/".into(), ..Default::default() },
                QuestionAnswer { selected: vec!["mp4".into()], path: "/".into(), ..Default::default() },
            ],
            &place,
        );
        assert_eq!(answers[0], json!({"question": "保存先は？", "path": "/"}));
        assert_eq!(answers[1], json!({"question": "どのファイル？", "path": "/", "path_error": "ファイルではありません"}));
        assert_eq!(answers[2], json!({"question": "形式は？", "selected": ["mp4"]}), "a choice question takes no place");
        let missing = checked_answers(&questions[..1], &[QuestionAnswer { path: "/no-such-folder".into(), ..Default::default() }], &place);
        assert_eq!(missing[0]["path_error"], "見つかりません");
        assert_eq!(answer_note(&questions, &answers, language::Language::Ja), "[直前の質問への回答]\n1. 保存先: /\n2. /\n3. mp4");
    }
}
