//! The definitions of the files' tools: what the model is given of each, one
//! function a tool (`FileTool::definition`).

use super::*;

pub const TARGET_OR_CHAT_FILE: &str = "ファイルの / から始まる path、またはこの会話のファイル (利用者の添付・AI が作ったもの) の chat:<id>";

/// The definitions, one function a row.
pub mod host_defs {
    use super::*;
    pub fn search_rag() -> ToolDef {
        tool_def(
            "search_rag",
            "一般ファイル向けのRAGベクトル検索です。文書本文、OCR、文字起こし、画像を含む横断検索に使います。写真・動画だけを対象に人物・カメラ・場所・撮影日時と画像内容を複合検索する場合は photo_search を使ってください。ファイル名やpathだけを探す場合は search_files を使ってください。",
            object_schema(
                json!({
                    "query": {"type": "string"},
                    // rag_search.rs MAX_RAG_QUERIES (security-review-2026-10-06.md SR-75).
                    "queries": {"type": "array", "items": {"type": "string"}, "maxItems": 8},
                    "query_match": {"type": "string", "enum": ["any", "all"]},
                    "top_k": {"type": "integer", "minimum": 1, "maximum": 10},
                }),
                &[],
            ),
        )
    }

    pub fn search_files() -> ToolDef {
        tool_def(
            "search_files",
            "ファイル名や path を検索します。",
            object_schema(
                json!({
                    "query": {"type": "string"},
                    "max_results": {"type": "integer", "minimum": 1, "maximum": 25},
                    "max_scan_dirs": {"type": "integer", "minimum": 1, "maximum": 5000},
                    "max_depth": {"type": "integer", "minimum": 0, "maximum": 64},
                    "exact_name": {"type": "boolean"},
                    "include_dirs": {"type": "boolean"},
                }),
                &["query"],
            ),
        )
    }

    pub fn list_files() -> ToolDef {
        tool_def(
            "list_files",
            "ディレクトリを一覧します。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "max_entries": {"type": "integer", "minimum": 1, "maximum": 200},
                }),
                &[],
            ),
        )
    }

    pub fn read_file() -> ToolDef {
        tool_def(
            "read_file",
            "テキストファイルを読みます。start_line / end_line (または start_line + limit) で行範囲を指定すると、その範囲を行番号付き (「番号| 内容」) で返します。大きいファイルは範囲で読み、grep_files の行番号をそのまま渡せます。行頭の番号は表示用でファイルの内容ではありません。",
            object_schema(
                json!({
                    "target": {"type": "string", "description": TARGET_OR_CHAT_FILE},
                    "query": {"type": "string"},
                    "start_line": {"type": "integer", "minimum": 1, "description": "1-based。指定すると行番号付きで返す"},
                    "end_line": {"type": "integer", "minimum": 1},
                    "limit": {"type": "integer", "minimum": 1, "description": "start_line から読む行数 (end_line の代わり)"},
                    "line_numbers": {"type": "boolean", "description": "範囲指定なしでも行番号を付ける"},
                    "max_chars": {"type": "integer", "minimum": 1, "maximum": 16000},
                }),
                &["target"],
            ),
        )
    }

    pub fn open_original_file() -> ToolDef {
        tool_def(
            "open_original_file",
            "元ファイルを確認します。画像ならモデル入力に画像を直接添付します(非対応モデルでは説明テキストを返します)。PDF・PowerPoint・Word・Excel などの文書は、頁 (スライド) を画像にして、各頁の文字と一緒に添付します (既定は最初の 3 頁、pages で選べば 1 回に 6 頁まで。画像は文脈を多く使うので、要る頁だけを見てください)。図・表・レイアウトを確かめるときに使います。検索でヒットした画像が要求に合うかの確認にも使えます。",
            object_schema(
                json!({
                    "target": {"type": "string", "description": TARGET_OR_CHAT_FILE},
                    "query": {"type": "string"},
                    "pages": {"type": "string", "description": "文書の見る頁 (例 \"3\" か \"3-6\")。省くと 1 頁目から"},
                    "max_chars": {"type": "integer", "minimum": 1, "maximum": 16000},
                }),
                &["target"],
            ),
        )
    }

    pub fn view_file() -> ToolDef {
        tool_def(
            "view_file",
            "ファイルの見た目を、このアプリのビューアで描いた画像にして見ます (文書の頁・図面・3D モデル・基板・医用画像など。音声は全体の波形とスペクトログラム)。頁 (page) と場所 (region、全体の画像の幅・高さに対する比率) を選べ、選んだ場所はその大きさに合わせて高い解像度で描き直します。まず全体を見て、細かい字や部分は region で見てください。1 回に返す画像は 1 枚です。中身の文字が要るときは read_file / open_original_file を使います。",
            object_schema(
                json!({
                    "target": {"type": "string", "description": TARGET_OR_CHAT_FILE},
                    "page": {"type": "integer", "minimum": 1, "description": "見る頁 (1 から)。文書と、頁のあるビューア (DICOM は枚) で使う。省くと 1 頁目"},
                    "region": {
                        "type": "object",
                        "description": "見る場所。region を付けずに見た全体の画像 (文書は頁全体) の幅・高さに対する比率 (0〜1)。2 回目の拡大も全体に対して書く。例: 右下の 4 分の 1 は {\"x\": 0.5, \"y\": 0.5, \"width\": 0.5, \"height\": 0.5}。省くと全体",
                        "properties": {
                            "x": {"type": "number", "minimum": 0, "maximum": 1},
                            "y": {"type": "number", "minimum": 0, "maximum": 1},
                            "width": {"type": "number", "minimum": 0, "maximum": 1},
                            "height": {"type": "number", "minimum": 0, "maximum": 1},
                        },
                        "required": ["x", "y", "width", "height"],
                    },
                    "view": {"type": "string", "description": "向き。3D は front・back・left・right・top・bottom・iso、基板は top・bottom。向きを変えられるビューアだけが使う"},
                    "seconds": {"type": "number", "minimum": 0, "description": "時刻 (秒)。時間のあるビューア (音の解析など) で使う"},
                    "query": {"type": "string", "description": "画像を受けないモデルのとき、見た目を言葉にするモデルへの観点"},
                }),
                &["target"],
            ),
        )
    }

    pub fn inspect_file() -> ToolDef {
        tool_def(
            "inspect_file",
            "ファイルやディレクトリのメタデータを返します。",
            object_schema(json!({"target": {"type": "string", "description": TARGET_OR_CHAT_FILE}}), &["target"]),
        )
    }

    pub fn edit_file_replace() -> ToolDef {
        tool_def(
            "edit_file_replace",
            "検索置換でファイルを編集します。事前に read_file で対象を読んでいる必要があります。search には read_file の内容にある文字列を指定してください。インデント・行頭行末の空白・空白の並びの違いは自動で吸収され、それでも見つからないときは近い箇所をヒントとして返します。複数箇所に一致すると失敗するので、前後の行を含めて一意にするか replace_all=true を指定してください。複数箇所を一度に直すときは patch (<<<<<<< SEARCH / ======= / >>>>>>> REPLACE のブロック列) を使えます。oldString と old は search、newString と new は replace、diff は patch、replaceAll は replace_all の別名です。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "search": {"type": "string"},
                    "replace": {"type": "string"},
                    "oldString": {"type": "string"},
                    "newString": {"type": "string"},
                    "old": {"type": "string"},
                    "new": {"type": "string"},
                    "patch": {"type": "string"},
                    "diff": {"type": "string"},
                    "replace_all": {"type": "boolean"},
                    "replaceAll": {"type": "boolean"},
                }),
                &["target"],
            ),
        )
    }

    pub fn edit_file_lines() -> ToolDef {
        tool_def(
            "edit_file_lines",
            "行番号指定による編集の確認待ち操作を作成します。事前に read_file で対象を読んでいる必要があります。行番号ズレを防ぐため expected_text に置換対象範囲の現内容を渡すことを推奨します。start は start_line、end は end_line、new_content は replacement の別名です。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "start_line": {"type": "integer", "minimum": 1},
                    "end_line": {"type": "integer", "minimum": 1},
                    "start": {"type": "integer", "minimum": 1},
                    "end": {"type": "integer", "minimum": 1},
                    "replacement": {"type": "string"},
                    "new_content": {"type": "string"},
                    "expected_text": {"type": "string"},
                }),
                &["target"],
            ),
        )
    }

    /// `target` is the only location argument on purpose: `target` +
    /// `filename` side by side was read as folder + name, which the tool
    /// did not do (ai-chat-write-file-args-2026-09-27.md). The pair is
    /// still accepted, just not offered.
    pub fn write_file() -> ToolDef {
        tool_def(
            "write_file",
            "テキストファイルを 1 つ作成する確認待ち操作を作成します。target にはファイル名まで含めた / から始まる完全な path を指定します (例: /サイト/index.html)。保存先フォルダが無ければ先に create_directory で作成してください。ファイルを複数作るときはファイルごとに呼びます。既存ファイル全体を上書きする場合は overwrite=true の明示と事前の read_file が必要です。部分的な変更には edit_file_replace を使ってください。",
            object_schema(
                json!({
                    "target": {"type": "string", "description": "作成するファイルの完全な path。フォルダではなくファイル名まで含める (例: /サイト/index.html)"},
                    "content": {"type": "string"},
                    "overwrite": {"type": "boolean", "description": "既存ファイルを丸ごと置き換えるときだけ true"},
                }),
                &["target", "content"],
            ),
        )
    }

    pub fn move_file() -> ToolDef {
        tool_def(
            "move_file",
            "移動/リネームの確認待ち操作を作成します。destination に既存のフォルダを指定するとその中へ移動し、new_name で名前も変えられます。まだ無いフォルダへ移すときは先に create_directory で作成してください。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "destination": {"type": "string", "description": "既存のフォルダの path (その中へ移動)、またはファイル名まで含めた移動先の path"},
                    "new_name": {"type": "string", "description": "新しい名前だけ (フォルダは含めない)"},
                }),
                &["target"],
            ),
        )
    }

    pub fn delete_file() -> ToolDef {
        tool_def(
            "delete_file",
            "削除の確認待ち操作を作成します。",
            object_schema(json!({"target": {"type": "string"}}), &["target"]),
        )
    }

    pub fn create_directory() -> ToolDef {
        tool_def(
            "create_directory",
            "フォルダ作成の確認待ち操作を作成します。target に作成するフォルダの / から始まる path を指定します。途中のフォルダが無ければまとめて作成します。既にある場合は何もしません。",
            object_schema(
                json!({
                    "target": {"type": "string", "description": "作成するフォルダの path (例: /写真/2026/旅行)"},
                }),
                &["target"],
            ),
        )
    }

    pub fn photo_search() -> ToolDef {
        tool_def(
            "photo_search",
            "写真・動画の統合検索です。query/queries は画像そのもののベクトル・キャプション・OCR・ファイル名の字句索引を同時に引いて順位を統合し、人物、カメラ、場所の部分一致、撮影日時、種類 (画像・動画) で絞り込みます。異なるカテゴリ間は常にANDです。同じカテゴリの複数値は各 *_match の any(OR)/all(AND)で指定します。人物名候補の部分一致解決もこのツール内で行います。一般文書など画像以外のRAG検索には search_rag を使ってください。",
            // One name per filter. The handler still reads the old aliases
            // (person, camera_model, location, from, dir_prefix, ...) so a model
            // that reaches for one is not refused, but listing them all cost
            // every request ~100 tokens for nothing (chat-prompt-fixed-overhead-2026-09-29.md).
            object_schema(
                json!({
                    "query": {"type": "string", "description": "画像内容を探す自然言語。カメラ・人物・場所・日時は専用引数に分ける"},
                    // rag_search.rs MAX_RAG_QUERIES (security-review-2026-10-06.md SR-86).
                    "queries": {"type": "array", "items": {"type": "string"}, "maxItems": 8, "description": "複数の画像内容条件"},
                    "query_match": {"type": "string", "enum": ["any", "all"], "description": "queries内をOR(any)またはAND(all)で照合"},
                    "people": {"type": "array", "items": {"type": "string"}},
                    "people_match": {"type": "string", "enum": ["any", "all"]},
                    "cameras": {"type": "array", "items": {"type": "string"}},
                    "camera_match": {"type": "string", "enum": ["any", "all"]},
                    "places": {"type": "array", "items": {"type": "string"}},
                    "place_match": {"type": "string", "enum": ["any", "all"]},
                    "date_from": {"type": "string"},
                    "date_to": {"type": "string"},
                    "media_type": {"type": "string", "enum": ["image", "video"]},
                    "dir_prefixes": {"type": "array", "items": {"type": "string"}},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 80},
                }),
                &[],
            ),
        )
    }

    pub fn save_chat_files() -> ToolDef {
        tool_def(
            "save_chat_files",
            "この会話のファイル (利用者の添付と、AI が作ったもの。generate_image / generate_music を output=chat で作ったものを含む) を、フォルダに保存する確認待ち操作を作成します。ids に、list_chat_files や結果に書かれたファイルの id (chat:<id> でも可) を入れます。同じ名前があれば番号を付けた別の名前で保存します。ユーザーの承認後に実行されます。",
            object_schema(
                json!({
                    "ids": {"type": "array", "items": {"type": "string"}, "description": "保存するファイルの id (list_chat_files や生成の結果に書かれている)"},
                    "parent_path": {"type": "string", "description": "保存先のフォルダの path。省くと選択中のフォルダ"},
                }),
                &["ids"],
            ),
        )
    }

    /// The conversation's files, with the id a tool takes in a path's place.
    pub fn list_chat_files() -> ToolDef {
        tool_def(
            "list_chat_files",
            "この会話のファイル (利用者が添付したものと、AI が作ったもの) を、名前・種類・大きさ・誰が作ったか・chat:<id> で一覧します。chat:<id> は read_file・inspect_file・open_original_file・view_file・image_upscale・ffmpeg_convert・separate_audio・media_transcript・video_frames・run_code の input_files に、path の代わりに渡せます。ストレージのファイルは list_files / search_files で探します。",
            object_schema(json!({}), &[]),
        )
    }

    /// `paths` only: the handler also reads `path` / `target` / `targets` and
    /// `description` for `note`, which the schema listed side by side with
    /// nothing to say they were the same.
    pub fn present_files() -> ToolDef {
        tool_def(
        "present_files",
        "ユーザーに見せるべき成果物・候補・確認対象のファイルカードを提示します。検索結果を機械的に出すのではなく、AI が提示すべきと判断したファイルだけに使ってください。",
        object_schema(
            json!({
                "paths": {"type": "array", "items": {"type": "string"}, "description": "提示するファイルの / から始まる path。1 つでも配列にする"},
                "note": {"type": "string", "description": "提示するファイル全体への短い一言 (任意)。カードの上に 1 回だけ表示される。各ファイルの説明ではなく、回答本文と同じことは書かない"},
            }),
            &["paths"],
        ),
    )
    }

    pub fn copy_to_chat() -> ToolDef {
        tool_def(
            "copy_to_chat",
            "フォルダのファイルを、この会話のファイル (chat:<id>) にします。run_code の input_files や、メディアの道具など、chat:<id> を受け取る道具にフォルダのファイルを渡すために使います。写しを渡すだけで、元のファイルは変わりません。読むだけなら read_file を使ってください。",
            object_schema(
                json!({
                    "targets": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": super::super::chat_turn_files::MAX_HANDED_FILES, "description": "会話に渡すファイルの / から始まる path"},
                }),
                &["targets"],
            ),
        )
    }

    pub fn grep_files() -> ToolDef {
        grep_tool_definition()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The definition of every tool of the files.
    fn definitions() -> Vec<ToolDef> {
        FileTool::ALL.iter().map(|tool| tool.definition()).collect()
    }

    /// The handler reads the aliases; the schema offers one name per filter,
    /// and nothing about the labels removed on 2026-09-21.
    #[test]
    fn photo_search_offers_one_name_per_filter() {
        let tools = definitions();
        let photo = tools.iter().find(|tool| tool.name == "photo_search").expect("photo_search");
        let properties = photo.parameters["properties"].as_object().expect("properties");
        for alias in ["person", "person_name", "person_names", "person_match", "camera", "camera_model", "place", "location", "from", "to", "dir_prefix"] {
            assert!(!properties.contains_key(alias), "{alias}");
        }
        for name in ["people", "cameras", "places", "date_from", "date_to", "dir_prefixes", "media_type"] {
            assert!(properties.contains_key(name), "{name}");
        }
        assert!(!photo.description.contains("ラベル"), "{}", photo.description);
    }

    #[test]
    fn write_file_offers_one_location_argument() {
        let tools = definitions();
        let write = tools.iter().find(|tool| tool.name == "write_file").expect("write_file");
        let properties = write.parameters["properties"].as_object().expect("properties");
        assert!(properties.contains_key("target"));
        assert!(!properties.contains_key("filename"), "{properties:?}");
        assert_eq!(write.parameters["required"], json!(["target", "content"]));
        let described = properties["target"]["description"].as_str().unwrap_or("");
        assert!(described.contains("ファイル名まで"), "{described}");
    }

    fn properties_of<'a>(tools: &'a [ToolDef], name: &str) -> &'a serde_json::Map<String, Value> {
        tools
            .iter()
            .find(|tool| tool.name == name)
            .unwrap_or_else(|| panic!("{name}"))
            .parameters["properties"]
            .as_object()
            .expect("properties")
    }

    /// One destination per tool: a folder and a name side
    /// by side, undescribed, is the shape that broke `write_file`. The
    /// handlers still read `path` / `parent_path` / `targets`. `source_uuid`
    /// is no argument at all: files are named by path only
    /// (doc-code-mismatches-2026-10-06.md).
    #[test]
    fn save_and_present_tools_offer_one_location_argument() {
        let tools = definitions();
        let present = properties_of(&tools, "present_files");
        let mut names = present.keys().map(String::as_str).collect::<Vec<_>>();
        names.sort_unstable();
        assert_eq!(names, ["note", "paths"]);
    }

    /// The edit tools keep the argument names other harnesses use
    /// (chat-prompt-fixed-overhead-2026-09-29.md), but the description says
    /// which argument each alias stands for, so it cannot be read as a second
    /// one to combine. One sentence per tool, not one per argument: that is
    /// about half the characters.
    #[test]
    fn edit_tool_aliases_say_what_they_alias() {
        let tools = definitions();
        for (tool, sentence, pairs) in [
            (
                "edit_file_replace",
                "oldString と old は search、newString と new は replace、diff は patch、replaceAll は replace_all の別名です。",
                &[("oldString", "search"), ("old", "search"), ("newString", "replace"), ("new", "replace"), ("diff", "patch"), ("replaceAll", "replace_all")][..],
            ),
            (
                "edit_file_lines",
                "start は start_line、end は end_line、new_content は replacement の別名です。",
                &[("start", "start_line"), ("end", "end_line"), ("new_content", "replacement")][..],
            ),
        ] {
            let def = tools.iter().find(|def| def.name == tool).expect(tool);
            assert!(def.description.contains(sentence), "{tool}: {}", def.description);
            let properties = properties_of(&tools, tool);
            for (alias, canonical) in pairs {
                assert!(properties.contains_key(*alias) && properties.contains_key(*canonical), "{tool}: {alias} / {canonical}");
            }
        }
    }
}
