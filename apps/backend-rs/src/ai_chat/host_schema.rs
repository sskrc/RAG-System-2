//! The definitions of the tools of the server's own apps (the files', the
//! media's): what the model is given of each, one function a row
//! (`FileTool::spec`, `MediaTool::spec`).

use super::*;

pub const TARGET_OR_CHAT_FILE: &str = "ファイルの / から始まる path、またはこの会話のファイル (利用者の添付・AI が作ったもの) の chat:<id>";
pub const YT_DLP_OUTPUT_PATH_DESCRIPTION: &str = "既存のフォルダの path (その中へ保存) か、ファイル名まで含めた path。省くと選択中のフォルダ。無いフォルダは先に create_directory で作る";

/// The definitions, one function a row.
pub mod host_defs {
    use super::*;
    pub fn search_rag(_: &Offer) -> ToolDef {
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

    pub fn search_files(_: &Offer) -> ToolDef {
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

    pub fn list_files(_: &Offer) -> ToolDef {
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

    pub fn read_file(_: &Offer) -> ToolDef {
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

    pub fn open_original_file(_: &Offer) -> ToolDef {
        tool_def(
            "open_original_file",
            "元ファイルを確認します。画像ならモデル入力に画像を直接添付します(非対応モデルでは説明テキストを返します)。検索でヒットした画像が要求に合うかの確認にも使えます。",
            object_schema(
                json!({
                    "target": {"type": "string", "description": TARGET_OR_CHAT_FILE},
                    "query": {"type": "string"},
                    "max_chars": {"type": "integer", "minimum": 1, "maximum": 16000},
                }),
                &["target"],
            ),
        )
    }

    pub fn inspect_file(_: &Offer) -> ToolDef {
        tool_def(
            "inspect_file",
            "ファイルやディレクトリのメタデータを返します。",
            object_schema(json!({"target": {"type": "string", "description": TARGET_OR_CHAT_FILE}}), &["target"]),
        )
    }

    pub fn edit_file_replace(_: &Offer) -> ToolDef {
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

    pub fn edit_file_lines(_: &Offer) -> ToolDef {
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
    pub fn write_file(_: &Offer) -> ToolDef {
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

    pub fn move_file(_: &Offer) -> ToolDef {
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

    pub fn delete_file(_: &Offer) -> ToolDef {
        tool_def(
            "delete_file",
            "削除の確認待ち操作を作成します。",
            object_schema(json!({"target": {"type": "string"}}), &["target"]),
        )
    }

    pub fn create_directory(_: &Offer) -> ToolDef {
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

    pub fn photo_search(_: &Offer) -> ToolDef {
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

    /// The advanced settings are `services::user_jobs::AdvancedConversion`,
    /// field for field; the containers are this server's ffmpeg's.
    pub fn ffmpeg_convert(_: &Offer) -> ToolDef {
        let containers = crate::common::ffmpeg_capabilities::snapshot()
            .map(|answer| answer.containers.iter().map(|spec| spec.id).collect::<Vec<_>>().join(", "))
            .unwrap_or_default();
        let stream = json!({
            "type": "object",
            "properties": {
                "mode": {"type": "string", "enum": ["keep", "copy", "drop", "encode"]},
                "encoder": {"type": "string", "description": "mode=encode のときの ffmpeg のエンコーダ名 (libx264・libx265・libsvtav1・libvpx-vp9・aac・libopus・libmp3lame・flac・mov_text など)"},
            },
            "required": ["mode"],
        });
        tool_def(
            "ffmpeg_convert",
            &format!(
                "ffmpeg 変換の確認待ち操作を作成します。1 回に 20 件まで。target_format (+quality) か advanced のどちらか 1 つを指定します。source / sources にこの会話のファイルの chat:<id> だけを渡したときは、確認なしにその場で変換し、できたファイルは会話のファイルになります (path と混ぜることはできません)。\
                 advanced はコンテナとストリームごとの扱い・解像度・ビットレート・切り出しを指定する詳細モードで、container に使えるのは次だけです: {containers}"
            ),
            object_schema(
                json!({
                    "source": {"type": "string", "description": TARGET_OR_CHAT_FILE},
                    "sources": {"type": "array", "items": {"type": "string"}, "description": "source を複数渡すとき (path か chat:<id>)"},
                    "target_format": {"type": "string"},
                    "quality": {"type": "string", "enum": ["high", "medium", "low"]},
                    "advanced": {
                        "type": "object",
                        "properties": {
                            "container": {"type": "string"},
                            "video": stream,
                            "audio": stream,
                            "subtitle": stream,
                            "crf": {"type": "integer", "minimum": 0, "maximum": 63},
                            "video_bitrate_kbps": {"type": "integer", "minimum": 1},
                            "width": {"type": "integer", "minimum": 16, "maximum": 8192},
                            "height": {"type": "integer", "minimum": 16, "maximum": 8192},
                            "fps": {"type": "number", "minimum": 1, "maximum": 240},
                            "audio_bitrate_kbps": {"type": "integer", "minimum": 8, "maximum": 1536},
                            "sample_rate": {"type": "integer"},
                            "channels": {"type": "integer", "minimum": 1, "maximum": 8},
                            "all_tracks": {"type": "boolean"},
                            "exclude_streams": {"type": "array", "items": {"type": "integer", "minimum": 0}},
                            "drop_metadata": {"type": "boolean"},
                            "start_seconds": {"type": "number", "minimum": 0},
                            "end_seconds": {"type": "number", "minimum": 0},
                        },
                        "required": ["container"],
                    },
                }),
                &[],
            ),
        )
    }

    /// One source and one destination on offer; the handler still reads
    /// `path` and `parent_path`.
    pub fn image_upscale(_: &Offer) -> ToolDef {
        tool_def(
            "image_upscale",
            &format!(
                "画像高解像度化の確認待ち操作を作成します。source には / から始まるファイル path か、この会話の画像ファイルの chat:<id> を指定してください。chat:<id> を渡して output_path を省くと、確認なしにその場で作り、できた画像は会話のファイルになります (フォルダに保存するときは output_path を指定します)。model_id は次の候補だけを使えます: {}。output_path で保存先ファイルまたはディレクトリを指定できます。ディレクトリを指定した場合は自動生成名の PNG として保存します。save_to_storage=false にするとダウンロード専用になります。ユーザーの承認後に実行されます。",
                rag_core::image_upscale::image_upscale_model_catalog()
            ),
            object_schema(
                json!({
                    "source": {"type": "string", "description": TARGET_OR_CHAT_FILE},
                    "model_id": {"type": "string"},
                    "output_path": {"type": "string"},
                    "save_to_storage": {"type": "boolean"},
                }),
                &["source"],
            ),
        )
    }

    /// What the rows of the endpoint table allow (the most any of them
    /// does), said in the definition so the model asks for what can be made
    /// (the call is cut to it anyway).
    pub fn generate_image(offer: &Offer) -> ToolDef {
        let row = rag_core::config::widest_row(&offer.settings.family_rows(rag_core::ai_services::Family::ImageGen));
        let (side, count) = row.as_ref().map_or((1024, 4), |row| (row.image_side_limit(), row.image_count_limit()));
        tool_def(
            "generate_image",
            &format!(
                "prompt の描写から画像を作ります。既定 (output=file) では確認待ち操作を作成し、承認後に保存先のフォルダへ PNG で保存します。output=chat なら確認なしにその場で作り、保存せずチャット欄に出します。どちらも、できた画像はチャット欄に出ます。生成は数分かかることがあります。\
                 大きさは長辺 {side} px まで、枚数は {count} 枚までで、超えた分は上限に切られます。"
            ),
            object_schema(
                json!({
                    "prompt": {"type": "string", "description": "作りたい画像の描写 (4000 字まで)"},
                    "negative_prompt": {"type": "string", "description": "入れたくないもの"},
                    "width": {"type": "integer", "minimum": 64, "maximum": side, "description": "横の px (16 の倍数に切られる)"},
                    "height": {"type": "integer", "minimum": 64, "maximum": side, "description": "縦の px (16 の倍数に切られる)"},
                    "count": {"type": "integer", "minimum": 1, "maximum": count},
                    "seed": {"type": "integer", "minimum": 0},
                    "title": {"type": "string", "description": "ファイル名のもとになる題。省くと prompt の最初の語"},
                    "parent_path": {"type": "string", "description": "保存先のフォルダの path。省くと選択中のフォルダ (output=file のとき)"},
                    "output": {"type": "string", "enum": ["file", "chat"], "description": "file (既定) = 確認のあとフォルダに保存する。chat = 確認なしに作り、保存せずチャット欄に出す (あとで save_chat_files で保存できる)"},
                }),
                &["prompt"],
            ),
        )
    }

    /// The models are the rows' allowed ones when their admin listed them.
    pub fn separate_audio(offer: &Offer) -> ToolDef {
        let mut ids: Vec<String> = Vec::new();
        for id in offer.settings.family_rows(rag_core::ai_services::Family::Separation).into_iter().filter_map(|row| row.allowed_models).flatten() {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        let models = if ids.is_empty() { String::new() } else { format!("使える model: {}。", ids.join(", ")) };
        tool_def(
            "separate_audio",
            &format!(
                "音源分離の確認待ち操作を作成します。source (/ から始まる音声か動画のファイルの path) の音を、声・伴奏などのファイルに分け、元と同じフォルダに保存します。source にこの会話の音声・動画の chat:<id> を渡したときは、確認なしにその場で分け、できたファイルは会話のファイルになります。{models}model を省くと既定のモデルです。\
                 長い録音は断られます。ユーザーの承認後に実行されます。"
            ),
            object_schema(
                json!({
                    "source": {"type": "string", "description": TARGET_OR_CHAT_FILE},
                    "model": {"type": "string", "description": "分け方のモデル。省くと既定"},
                    "format": {"type": "string", "enum": ["flac", "wav", "mp3"], "description": "出力の形式。省くと flac"},
                }),
                &["source"],
            ),
        )
    }

    pub fn save_chat_files(_: &Offer) -> ToolDef {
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
    pub fn list_chat_files(_: &Offer) -> ToolDef {
        tool_def(
            "list_chat_files",
            "この会話のファイル (利用者が添付したものと、AI が作ったもの) を、名前・種類・大きさ・誰が作ったか・chat:<id> で一覧します。chat:<id> は read_file・inspect_file・open_original_file・image_upscale・ffmpeg_convert・separate_audio・media_transcript・video_frames・run_code の input_files に、path の代わりに渡せます。ストレージのファイルは list_files / search_files で探します。",
            object_schema(json!({}), &[]),
        )
    }

    pub fn generate_music(offer: &Offer) -> ToolDef {
        let capabilities = crate::ai_chat::music::capabilities_of(offer.settings, offer.liveness, rag_core::ai_services::Family::MusicGen);
        let row = rag_core::config::widest_row(&offer.settings.family_rows(rag_core::ai_services::Family::MusicGen));
        music_tool("generate_music", "YuE2 単体のエンジン", &capabilities, row.as_ref(), false)
    }

    /// YuE2-Turbo: YuE2's songs and scores, no score alone.
    pub fn generate_music_turbo(_: &Offer) -> ToolDef {
        let capabilities = rag_core::ai_service_client::music::MusicCapabilities::yue2_turbo();
        music_tool("generate_music_turbo", "YuE2-Turbo", &capabilities, None, true)
    }

    /// A cover of the user's recording on YuE2-Turbo.
    pub fn cover_music(_: &Offer) -> ToolDef {
        tool_def(
            "cover_music",
            "YuE2-Turbo で、source (/ から始まる音声か動画のファイルの path) の曲を、tags のスタイルと lyrics の歌詞で歌い直します。元の旋律を楽譜に書き起こしてから作り、元の歌い手の声や伴奏は残りません。長さは約 6 分までで、長い曲は start・end で範囲を選びます。既定 (output=file) では確認待ち操作を作成し、承認後に曲と旋律の楽譜 (.abc) を保存先のフォルダへ保存します。output=chat なら確認なしにその場で作り、チャット欄に出します。数分かかることがあります。",
            object_schema(
                json!({
                    "source": {"type": "string", "description": "元の曲 (音声か動画のファイル) の path"},
                    "start": {"type": "string", "description": "使う範囲の始め (秒か 1:23 の形)。省くと最初から"},
                    "end": {"type": "string", "description": "使う範囲の終わり。省くと約 6 分か曲の終わりまで"},
                    "tags": {"type": "string", "description": "新しいスタイル: ジャンル・楽器・声・言語・テンポを英語の語で (2000 字まで)"},
                    "lyrics": {"type": "string", "description": "歌う歌詞 ([Verse] [Chorus] などの見出し付き、16000 字まで)。必須"},
                    "seed": {"type": "integer", "minimum": 0},
                    "title": {"type": "string", "description": "ファイル名のもとになる題。省くと tags の最初の語"},
                    "parent_path": {"type": "string", "description": "保存先のフォルダの path。省くと選択中のフォルダ (output=file のとき)"},
                    "output": {"type": "string", "enum": ["file", "chat"], "description": "file (既定) = 確認のあとフォルダに保存する。chat = 確認なしに作り、保存せずチャット欄に出す"},
                }),
                &["source", "tags", "lyrics"],
            ),
        )
    }

    /// A music tool cut to what its engine makes: a length or none, scores
    /// or none, a score alone where it can be made.
    fn music_tool(
        name: &str,
        engine: &str,
        capabilities: &rag_core::ai_service_client::music::MusicCapabilities,
        row: Option<&rag_core::config::AiEndpoint>,
        turbo: bool,
    ) -> ToolDef {
        use rag_core::ai_service_client::music::MusicLength;
        let by_length = capabilities.length == MusicLength::Duration;
        let longest = row.map_or(capabilities.max_seconds, |row| row.music_seconds_limit().min(capabilities.max_seconds));
        let length = if by_length {
            format!("長さは {longest} 秒までで、超えた分は上限に切られます。")
        } else {
            format!("長さは歌詞の量で決まります (最大約 {} 分)。", capabilities.max_seconds / 60)
        };
        // An engine of scores makes an instrumental through its score
        // (`user_jobs::music`), one without of its own or not at all.
        let lyrics = if capabilities.instrumental || capabilities.scores() {
            "歌詞 ([Verse] [Chorus] などの見出し付き、16000 字まで)。省くか空にすると歌の無い曲"
        } else {
            "歌詞 ([Verse] [Chorus] などの見出し付き、16000 字まで)。このエンジンは歌詞が要ります"
        };
        let mut properties = json!({
            "tags": {"type": "string", "description": "スタイル: ジャンル・楽器・声・言語・テンポを英語の語で (2000 字まで)。based_on のときは省くと元のもの"},
            "lyrics": {"type": "string", "description": lyrics},
            "seed": {"type": "integer", "minimum": 0},
            "title": {"type": "string", "description": "ファイル名のもとになる題。省くと tags の最初の語"},
            "parent_path": {"type": "string", "description": "保存先のフォルダの path。省くと選択中のフォルダ (output=file のとき)"},
            "output": {"type": "string", "enum": ["file", "chat"], "description": "file (既定) = 確認のあとフォルダに保存する。chat = 確認なしに作り、保存せずチャット欄に出す (あとで save_chat_files で保存できる)"},
        });
        let fields = properties.as_object_mut().expect("an object");
        if by_length {
            fields.insert("duration".to_string(), json!({"type": "integer", "minimum": 5, "maximum": longest, "description": "秒"}));
        }
        if capabilities.scores() {
            fields.insert(
                "plan".to_string(),
                json!({"type": "string", "enum": ["full", "melody", "off"], "description": "楽譜の扱い。full (既定) = 旋律と和音の楽譜を書いてから作る、melody = 旋律だけの楽譜で伴奏は自由、off = 楽譜を書かずに作る (楽譜は残らない)"}),
            );
            fields.insert(
                "score".to_string(),
                json!({"type": "string", "description": "従わせる楽譜 (YuE2 の ABC の方言、64000 字まで)。前の結果の楽譜を書き換えて渡す。和音の記号があれば plan の既定は full、無ければ melody"}),
            );
            fields.insert(
                "score_path".to_string(),
                json!({"type": "string", "description": "従わせる楽譜のファイルの path (.abc。MusicXML の .musicxml・.xml・.mxl と MIDI の .mid は旋律を楽譜にして使う)。score の代わり。lyrics を省くと、ファイルに歌詞があればそれを歌う"}),
            );
            fields.insert("track".to_string(), json!({"type": "integer", "minimum": 0, "description": "MIDI のときに旋律にするトラックの番号 (0 から)。省くと旋律らしいトラックを選ぶ"}));
            fields.insert(
                "based_on".to_string(),
                json!({"type": "string", "description": "手直しの元の楽譜: 前に作った .abc の path、またはチャット欄のファイルの id。違いを確認のカードと結果に出し、省いた tags・lyrics・seed・score は元のものを使う"}),
            );
            if !turbo {
                fields.insert("only_score".to_string(), json!({"type": "boolean", "description": "true なら楽譜 (.abc) だけを作り、音は作らない (速い)。曲にする前に旋律と和音を見せたいとき"}));
            }
        }
        if turbo {
            fields.insert(
                "candidates".to_string(),
                json!({"type": "integer", "minimum": 1, "maximum": 2, "description": "1 (既定) か 2。2 なら seed の違う 2 曲を同時に作り、ユーザーが選べる (名前に -1・-2)。歌の無い曲では使えない"}),
            );
        }
        tool_def(
            name,
            &format!(
                "{engine}で、tags と lyrics から曲を作ります。{length}既定 (output=file) では確認待ち操作を作成し、承認後に保存先のフォルダへ保存します。output=chat なら確認なしにその場で作り、保存せずチャット欄に出します。どちらも、できた曲はチャット欄で聴けます。生成は数分かかることがあります。{}",
                if capabilities.scores() { "曲と一緒に楽譜 (.abc) ができ、結果に全文が返ります。" } else { "" }
            ),
            object_schema(properties, &[]),
        )
    }

    /// `paths` only: the handler also reads `path` / `target` / `targets` and
    /// `description` for `note`, which the schema listed side by side with
    /// nothing to say they were the same.
    pub fn present_files(_: &Offer) -> ToolDef {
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

    pub fn yt_dlp_search(_: &Offer) -> ToolDef {
        tool_def(
            "yt_dlp_search",
            "yt-dlp で動画候補を検索する確認待ち操作を作成します。ユーザーの承認後に検索し、候補が返ります。search_source に ytsearch, nicosearch, nicosearchdate, gvsearch などの検索プレフィックス、または yt-dlp が解釈できる検索URLを指定できます。未指定なら YouTube の ytsearch を使います。",
            object_schema(
                json!({
                    "query": {"type": "string"},
                    "search_source": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 20},
                }),
                &[],
            ),
        )
    }

    pub fn yt_dlp_info(_: &Offer) -> ToolDef {
        tool_def(
            "yt_dlp_info",
            "URL のメディア情報を取得する確認待ち操作を作成します。ユーザーの承認後に情報が返ります。",
            object_schema(json!({"url": {"type": "string"}}), &["url"]),
        )
    }

    pub fn yt_dlp_download(_: &Offer) -> ToolDef {
        tool_def(
            "yt_dlp_download",
            "動画/音声のダウンロード確認待ち操作を作成します。URL がある場合は url/urls を使い、検索語から取得したい場合は query/queries と search_source を組み合わせます。search_source には ytsearch, nicosearch, nicosearchdate などの検索プレフィックスを指定できます。",
            object_schema(
                json!({
                    "url": {"type": "string"},
                    "urls": {"type": "array", "items": {"type": "string"}},
                    "query": {"type": "string"},
                    "queries": {"type": "array", "items": {"type": "string"}},
                    "search_source": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 20},
                    "format": {"type": "string", "enum": ["best", "audio", "video"]},
                    "target_format": {"type": "string"},
                    "output_path": {"type": "string", "description": YT_DLP_OUTPUT_PATH_DESCRIPTION},
                }),
                &[],
            ),
        )
    }

    pub fn yt_dlp_download_search(_: &Offer) -> ToolDef {
        tool_def(
            "yt_dlp_download_search",
            "検索語から直接ダウンロードする確認待ち操作を作成します。search_source に ytsearch, nicosearch, nicosearchdate などの検索プレフィックスを指定できます。",
            object_schema(
                json!({
                    "query": {"type": "string"},
                    "queries": {"type": "array", "items": {"type": "string"}},
                    "search_source": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 20},
                    "format": {"type": "string", "enum": ["best", "audio", "video"]},
                    "target_format": {"type": "string"},
                    "output_path": {"type": "string", "description": YT_DLP_OUTPUT_PATH_DESCRIPTION},
                }),
                &[],
            ),
        )
    }

    /// `media_transcript` and `video_frames` (chat-media-input-2026-09-25.md)
    /// are always offered: reading a stored transcript needs nothing but the
    /// RDB, and ffmpeg is part of every install. When whisper cannot run, the
    /// tool says so for the files that have no transcript yet.
    pub fn media_transcript(_: &Offer) -> ToolDef {
        let target_description = "音声・動画ファイルの / から始まる path、またはこの会話の音声・動画の chat:<id>";
        let clock = "秒数 (83.5) か 分:秒 / 時:分:秒 の文字列 (\"1:23\", \"1:02:03\")";
        tool_def(
            MEDIA_TRANSCRIPT_TOOL,
            "音声・動画の文字起こしを時刻付き ([分:秒–分:秒] 発話) で返します。\
保存済みの文字起こしがあればそれを読み、無ければ埋め込み字幕か Whisper でその場で作ります (長い動画は数分かかります)。\
start / end で範囲を、query で語を含む区間 (前後 1 区間付き) を絞れます。長いものは途中で切れて続きの start が返るので、必要な範囲だけ読み進めてください。\
要約・議事録・「何分ごろに何を話したか」の質問に使い、画面に何が映っているかは video_frames で確かめてください。",
            object_schema(
                json!({
                    "target": {"type": "string", "description": target_description},
                    "start": {"type": "string", "description": format!("読み始める時刻。{clock}")},
                    "end": {"type": "string", "description": format!("読み終える時刻。{clock}")},
                    "query": {"type": "string", "description": "この語を含む区間だけ返す (空白区切りはいずれか)"},
                    "max_chars": {"type": "integer", "minimum": 500, "maximum": 32000},
                }),
                &["target"],
            ),
        )
    }

    pub fn video_frames(_: &Offer) -> ToolDef {
        let target_description = "音声・動画ファイルの / から始まる path、またはこの会話の音声・動画の chat:<id>";
        let clock = "秒数 (83.5) か 分:秒 / 時:分:秒 の文字列 (\"1:23\", \"1:02:03\")";
        tool_def(
            VIDEO_FRAMES_TOOL,
            "動画から指定した時刻のフレーム (静止画) を取り出してモデル入力に添付し、ユーザーの画面にも表示します。\
時刻の決め方は 3 通り: timestamps で直接指定 (media_transcript で見つけた発話の時刻など) / start・end・count で範囲を均等に / query で「ホワイトボード」「海」など映っている内容に近い場面を探す (索引済みのストレージの動画のみ)。\
1 枚ごとに多くのトークンを使うので、必要な場面だけを少なく取ってください。",
            object_schema(
                json!({
                    "target": {"type": "string", "description": target_description},
                    "timestamps": {"type": "array", "items": {"type": "string"}, "description": format!("取り出す時刻の一覧。{clock}")},
                    "start": {"type": "string", "description": "範囲の始まり (count で均等に取るとき)"},
                    "end": {"type": "string", "description": "範囲の終わり"},
                    "count": {"type": "integer", "minimum": 1, "maximum": 32, "description": "start/end または query で選ぶ枚数 (既定 4)"},
                    "query": {"type": "string", "description": "映っている内容で場面を探す自然言語"},
                }),
                &["target"],
            ),
        )
    }

    pub fn grep_files(_: &Offer) -> ToolDef {
        grep_tool_definition()
    }
}

/// Every row's definition, whatever the switches say (the tests of the
/// schemas).
#[cfg(test)]
pub fn all_definitions(state: &ChatContext) -> Vec<ToolDef> {
    let settings = state.settings.current();
    let offer = Offer::new(&settings, &state.liveness, &[]);
    let files = FileTool::ALL.iter().map(|tool| (tool.spec().definition)(&offer));
    let media = MediaTool::ALL.iter().map(|tool| (tool.spec().definition)(&offer));
    files.chain(media).chain(Tool::ALL.iter().map(|tool| (tool.spec().definition)(&offer))).collect()
}

