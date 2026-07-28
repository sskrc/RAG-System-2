use super::*;

pub(super) fn tool_def_schema(
    name: &str,
    description: &str,
    parameters: Value,
    _kind: ToolKind,
    _mcp: Option<McpToolMapping>,
) -> ToolDef {
    ToolDef {
        name: name.to_string(),
        description: description.to_string(),
        parameters,
    }
}

pub(super) fn object_schema(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

pub(super) fn base_tool_definitions(state: &Arc<ApiState>) -> Vec<ToolDef> {
    let photo_tools_enabled = photo_explorer_enabled(state);
    let media_conversion_tools_enabled = media_conversion_enabled(state);
    let image_upscale_tools_enabled = image_upscale_enabled(state);
    let image_upscale_models = crate::common::image_upscale::image_upscale_model_catalog();

    let mut tools = vec![
        tool_def_schema(
            "search_rag",
            "RAG/本文/画像内容/OCR/被写体など曖昧な内容検索をします。人物名や『写っている画像』のような依頼にも使います。ファイル名や path だけを探す場合は search_files を使ってください。",
            object_schema(
                json!({
                    "query": {"type": "string"},
                    "queries": {"type": "array", "items": {"type": "string"}},
                    "query_match": {"type": "string", "enum": ["any", "all"]},
                    "top_k": {"type": "integer", "minimum": 1, "maximum": 10},
                }),
                &[],
            ),
            ToolKind::SearchRag,
            None,
        ),
        tool_def_schema(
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
            ToolKind::SearchFiles,
            None,
        ),
        tool_def_schema(
            "list_files",
            "ディレクトリを一覧します。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "max_entries": {"type": "integer", "minimum": 1, "maximum": 200},
                }),
                &[],
            ),
            ToolKind::ListFiles,
            None,
        ),
        tool_def_schema(
            "read_file",
            "テキストファイルを読みます。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "query": {"type": "string"},
                    "max_chars": {"type": "integer", "minimum": 1, "maximum": 16000},
                }),
                &["target"],
            ),
            ToolKind::ReadFile,
            None,
        ),
        tool_def_schema(
            "open_original_file",
            "元ファイルを確認します。画像ならモデル入力に画像を直接添付します(非対応モデルでは説明テキストを返します)。検索でヒットした画像が要求に合うかの確認にも使えます。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "query": {"type": "string"},
                    "max_chars": {"type": "integer", "minimum": 1, "maximum": 16000},
                }),
                &["target"],
            ),
            ToolKind::OpenOriginalFile,
            None,
        ),
        tool_def_schema(
            "inspect_file",
            "ファイルやディレクトリのメタデータを返します。",
            object_schema(json!({"target": {"type": "string"}}), &["target"]),
            ToolKind::InspectFile,
            None,
        ),
        tool_def_schema(
            "edit_file_replace",
            "検索置換による編集の確認待ち操作を作成します。事前に read_file で対象を読んでいる必要があります。search には read_file の内容と完全一致する文字列を指定してください。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "search": {"type": "string"},
                    "replace": {"type": "string"},
                    "old": {"type": "string"},
                    "new": {"type": "string"},
                    "patch": {"type": "string"},
                    "diff": {"type": "string"},
                    "replace_all": {"type": "boolean"},
                }),
                &["target"],
            ),
            ToolKind::EditFileReplace,
            None,
        ),
        tool_def_schema(
            "edit_file_lines",
            "行番号指定による編集の確認待ち操作を作成します。事前に read_file で対象を読んでいる必要があります。行番号ズレを防ぐため expected_text に置換対象範囲の現内容を渡すことを推奨します。",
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
            ToolKind::EditFileLines,
            None,
        ),
        tool_def_schema(
            "write_file",
            "新規ファイル作成の確認待ち操作を作成します。既存ファイル全体を上書きする場合は overwrite=true の明示と事前の read_file が必要です。部分的な変更には edit_file_replace を使ってください。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "filename": {"type": "string"},
                    "content": {"type": "string"},
                    "overwrite": {"type": "boolean"},
                }),
                &["content"],
            ),
            ToolKind::WriteFile,
            None,
        ),
        tool_def_schema(
            "move_file",
            "移動/リネームの確認待ち操作を作成します。",
            object_schema(
                json!({
                    "target": {"type": "string"},
                    "destination": {"type": "string"},
                    "new_name": {"type": "string"},
                }),
                &["target"],
            ),
            ToolKind::MoveFile,
            None,
        ),
        tool_def_schema(
            "delete_file",
            "削除の確認待ち操作を作成します。",
            object_schema(json!({"target": {"type": "string"}}), &["target"]),
            ToolKind::DeleteFile,
            None,
        ),
        tool_def_schema(
            "yt_dlp_search",
            "yt-dlp で動画候補を検索します。search_source に ytsearch, nicosearch, nicosearchdate, gvsearch などの検索プレフィックス、または yt-dlp が解釈できる検索URLを指定できます。未指定なら YouTube の ytsearch を使います。",
            object_schema(
                json!({
                    "query": {"type": "string"},
                    "search_source": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 20},
                }),
                &[],
            ),
            ToolKind::YtDlpSearch,
            None,
        ),
        tool_def_schema(
            "yt_dlp_info",
            "URL のメディア情報を返します。",
            object_schema(json!({"url": {"type": "string"}}), &["url"]),
            ToolKind::YtDlpInfo,
            None,
        ),
        tool_def_schema(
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
                    "path": {"type": "string"},
                    "output_path": {"type": "string"},
                    "parent_path": {"type": "string"},
                }),
                &[],
            ),
            ToolKind::YtDlpDownload,
            None,
        ),
        tool_def_schema(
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
                    "path": {"type": "string"},
                    "output_path": {"type": "string"},
                    "parent_path": {"type": "string"},
                }),
                &[],
            ),
            ToolKind::YtDlpDownloadSearch,
            None,
        ),
        ];

    if photo_tools_enabled {
        tools.push(tool_def_schema(
            "media_search",
            "画像・動画の共通RDBメタデータ検索です。カメラ、場所、撮影日などのメディアメタデータ条件が明示された場合だけ使えます。被写体・画像内容・曖昧な写真検索だけなら search_rag または search_files を使ってください。登録人物/顔には photo_search を使ってください。",
            object_schema(
                json!({
                    "query": {"type": "string"},
                    "queries": {"type": "array", "items": {"type": "string"}},
                    "query_match": {"type": "string", "enum": ["any", "all"]},
                    "camera": {"type": "string"},
                    "cameras": {"type": "array", "items": {"type": "string"}},
                    "camera_model": {"type": "string"},
                    "camera_match": {"type": "string", "enum": ["any", "all"]},
                    "place": {"type": "string"},
                    "places": {"type": "array", "items": {"type": "string"}},
                    "location": {"type": "string"},
                    "place_match": {"type": "string", "enum": ["any", "all"]},
                    "date_from": {"type": "string"},
                    "date_to": {"type": "string"},
                    "from": {"type": "string"},
                    "to": {"type": "string"},
                    "media_type": {"type": "string"},
                    "dir_prefix": {"type": "string"},
                    "dir_prefixes": {"type": "array", "items": {"type": "string"}},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 80},
                }),
                &[],
            ),
            ToolKind::MediaSearch,
            None,
        ));
        tools.push(tool_def_schema(
            "photo_search",
            "Photo Explorer の登録人物/顔を条件に画像・動画を検索します。顔DBが必要なので person または people は必須です。被写体の見た目だけを探す場合は search_rag を使ってください。",
            object_schema(
                json!({
                    "person": {"type": "string"},
                    "people": {"type": "array", "items": {"type": "string"}},
                    "person_name": {"type": "string"},
                    "person_names": {"type": "array", "items": {"type": "string"}},
                    "people_match": {"type": "string", "enum": ["any", "all"]},
                    "person_match": {"type": "string", "enum": ["any", "all"]},
                    "query": {"type": "string"},
                    "queries": {"type": "array", "items": {"type": "string"}},
                    "query_match": {"type": "string", "enum": ["any", "all"]},
                    "camera": {"type": "string"},
                    "cameras": {"type": "array", "items": {"type": "string"}},
                    "camera_model": {"type": "string"},
                    "camera_match": {"type": "string", "enum": ["any", "all"]},
                    "place": {"type": "string"},
                    "places": {"type": "array", "items": {"type": "string"}},
                    "location": {"type": "string"},
                    "place_match": {"type": "string", "enum": ["any", "all"]},
                    "date_from": {"type": "string"},
                    "date_to": {"type": "string"},
                    "from": {"type": "string"},
                    "to": {"type": "string"},
                    "media_type": {"type": "string"},
                    "dir_prefix": {"type": "string"},
                    "dir_prefixes": {"type": "array", "items": {"type": "string"}},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 80},
                }),
                &[],
            ),
            ToolKind::PhotoSearch,
            None,
        ));
        tools.push(tool_def_schema(
            "photo_people",
            "Photo Explorer に登録済みの人物/顔の名前候補を確認します。photo_search の person/people 条件に渡す名前を確認したい場合だけ使ってください。",
            object_schema(
                json!({
                    "query": {"type": "string"},
                    "name": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 80},
                }),
                &[],
            ),
            ToolKind::PhotoPeople,
            None,
        ));
    }

    if media_conversion_tools_enabled {
        tools.push(tool_def_schema(
            "ffmpeg_convert",
            "ffmpeg 変換の確認待ち操作を作成します。",
            object_schema(
                json!({
                    "source": {"type": "string"},
                    "sources": {"type": "array", "items": {"type": "string"}},
                    "target_format": {"type": "string"},
                    "quality": {"type": "string", "enum": ["high", "medium", "low"]},
                }),
                &["target_format"],
            ),
            ToolKind::FfmpegConvert,
            None,
        ));
    }

    if image_upscale_tools_enabled {
        let image_upscale_description = format!(
            "画像高解像度化の確認待ち操作を作成します。source には uuid:... 形式の UUID か / から始まるファイル path を指定してください。model_id は次の候補だけを使えます: {}。output_path で保存先ファイルまたはディレクトリを指定できます。ディレクトリを指定した場合は自動生成名の PNG として保存します。save_to_storage=false にするとダウンロード専用になります。ユーザーの承認後に実行されます。",
            image_upscale_models
        );
        tools.push(tool_def_schema(
            "image_upscale",
            &image_upscale_description,
            object_schema(
                json!({
                    "source": {"type": "string"},
                    "source_uuid": {"type": "string"},
                    "path": {"type": "string"},
                    "model_id": {"type": "string"},
                    "output_path": {"type": "string"},
                    "parent_path": {"type": "string"},
                    "save_to_storage": {"type": "boolean"},
                }),
                &["source"],
            ),
            ToolKind::ImageUpscale,
            None,
        ));
    }

    tools.push(tool_def_schema(
        "present_files",
        "ユーザーに見せるべき成果物・候補・確認対象のファイルカードを提示します。検索結果を機械的に出すのではなく、AI が提示すべきと判断したファイルだけに使ってください。",
        object_schema(
            json!({
                "path": {"type": "string"},
                "paths": {"type": "array", "items": {"type": "string"}},
                "target": {"type": "string"},
                "targets": {"type": "array", "items": {"type": "string"}},
                "note": {"type": "string"},
                "description": {"type": "string"},
            }),
            &[],
        ),
        ToolKind::PresentFiles,
        None,
    ));

    tools
}

pub(super) async fn build_tool_definitions(state: &Arc<ApiState>) -> Vec<ToolDef> {
    let mut tools = base_tool_definitions(state);
    if searxng_mcp_enabled() {
        tools.push(searxng_tool_definition());
    }
    let mut seen_names = tools
        .iter()
        .map(|tool| tool.name.clone())
        .collect::<HashSet<_>>();
    let mcp_tools = mcp_host().tool_definitions().await;
    for tool in mcp_tools {
        let name = tool
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if name.is_empty() || seen_names.contains(&name) {
            continue;
        }
        let description = tool
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let parameters = tool
            .get("parameters")
            .cloned()
            .unwrap_or_else(|| json!({"type":"object","properties":{}}));
        tools.push(ToolDef {
            name: name.clone(),
            description,
            parameters,
        });
        seen_names.insert(name);
    }
    let _ = state;
    tools
}

pub(super) fn native_tool_schema(tools: &[ToolDef]) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            json!({
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                }
            })
        })
        .collect()
}
