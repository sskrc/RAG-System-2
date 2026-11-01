//! The media's and the generation's tools, as the server's own app
//! (ai-router-2026-11-01.md B5): the downloads, the conversions, the engines of
//! the table (a picture, a song, the parts of a recording), and the reading of
//! what a recording says or a video shows.
//!
//! They are an app's tools, `MediaHost`, as the files' are (`fs_host.rs`): a
//! turn holds the app and asks it to run each call, and for a tool that starts
//! a job asks it twice (`Preview` makes the card, `Execute` runs it after the
//! click). The harness has none of them: when AI-Router carries the loop (C3)
//! they are its built-in tools, and this app goes.

use super::*;
use crate::common::ai_services::Family;
use crate::common::tool_policy::ToolProvider as P;

/// The settings that offer a tool of this app: what the admin switched on, and
/// whether an engine of the table answers (chat-features-2026-10-22.md N, R;
/// ai-feature-availability-2026-10-27.md).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum HostSwitch {
    PhotoExplorer,
    MediaConversion,
    ImageUpscale,
    /// A row of the endpoint table serves the use and the last liveness
    /// round did not find every such row down: no row, or none that
    /// answers, no tool.
    ImageGeneration,
    /// A `music-gen` row (YuE2 alone): `generate_music`.
    MusicGeneration,
    /// A YuE2-Turbo row: `generate_music_turbo`. The two music tools are
    /// offered each by its own engine, so one that is down leaves the other
    /// (yue2-music-backends-2026-10-29.md).
    MusicTurbo,
    /// The same, for the separation engine (UVR's models).
    Separation,
    /// The yt-dlp tools, which each send a request to a site the model
    /// picked (SR-4).
    YtDlp,
}

impl HostSwitch {
    pub(super) fn on(self, offer: &Offer) -> bool {
        match self {
            Self::PhotoExplorer => offer.settings.photo_explorer_enabled,
            Self::MediaConversion => offer.settings.media_conversion_enabled,
            Self::ImageUpscale => crate::services::user_jobs::upscale_served(offer.settings, offer.liveness),
            Self::ImageGeneration => offer.serves(Family::ImageGen),
            Self::MusicGeneration => offer.serves(Family::MusicGen),
            Self::MusicTurbo => offer.serves(Family::Yue2Turbo),
            Self::Separation => crate::services::user_jobs::separation_served(offer.settings, offer.liveness),
            Self::YtDlp => offer.settings.ai_chat_ytdlp_enabled,
        }
    }

    /// The model's error for a call of a tool that is switched off: a
    /// card made before the admin took the tool out does not run after.
    pub(super) fn off_error(self, tool: &str) -> ToolError {
        match self {
            Self::ImageGeneration | Self::MusicGeneration | Self::MusicTurbo => {
                ToolError::final_error(format!("{tool} のエンジンが設定されていないか、応答していません"))
            }
            Self::Separation => {
                ToolError::final_error(format!("{tool} は管理者が無効にしているか、エンジンが設定されていないか、応答していません"))
            }
            _ => disabled_error(tool),
        }
    }
}

impl From<HostSwitch> for Switch {
    fn from(switch: HostSwitch) -> Switch {
        macro_rules! of {
            ($variant:ident) => {
                Switch::new(|offer| HostSwitch::$variant.on(offer), |tool| HostSwitch::$variant.off_error(tool))
            };
        }
        match switch {
            HostSwitch::PhotoExplorer => of!(PhotoExplorer),
            HostSwitch::MediaConversion => of!(MediaConversion),
            HostSwitch::ImageUpscale => of!(ImageUpscale),
            HostSwitch::ImageGeneration => of!(ImageGeneration),
            HostSwitch::MusicGeneration => of!(MusicGeneration),
            HostSwitch::MusicTurbo => of!(MusicTurbo),
            HostSwitch::Separation => of!(Separation),
            HostSwitch::YtDlp => of!(YtDlp),
        }
    }
}

macro_rules! media_tools {
    ($($tool:ident),* $(,)?) => {
        /// The media's and the generation's tools, in the order the chat offers them.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub(super) enum MediaTool {
            $($tool),*
        }

        impl MediaTool {
            pub(super) const ALL: &'static [MediaTool] = &[$(MediaTool::$tool),*];
        }
    };
}

media_tools! {
    YtDlpSearch,
    YtDlpInfo,
    YtDlpDownload,
    YtDlpDownloadSearch,
    FfmpegConvert,
    ImageUpscale,
    GenerateImage,
    GenerateMusic,
    GenerateMusicTurbo,
    CoverMusic,
    SeparateAudio,
    MediaTranscript,
    VideoFrames,
}

impl MediaTool {
    pub(super) fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|tool| tool.name() == name)
    }

    pub(super) fn name(self) -> &'static str {
        self.spec().name
    }

    /// Why the tool is not to be offered or run now: the same question as a
    /// built-in tool's, in the three places it is asked.
    pub(super) fn refusal(self, offer: &Offer) -> Option<ToolError> {
        self.spec().refusal(offer, true)
    }

    pub(super) fn spec(self) -> ToolSpec {
        use self::Sources::{Dropped, Kept};
        use ToolClass::*;
        match self {
            MediaTool::YtDlpSearch => ToolSpec {
                job: Some(ToolJob::YtDlp),
                defer: true,
                guide: &["yt_dlp_search は search_source に ytsearch, nicosearch, nicosearchdate, gvsearch などの検索プレフィックスや、yt-dlp が解釈できる検索URLを指定できます。URL を既に持っている場合は yt_dlp_info / yt_dlp_download を使ってください。"],
                ..row("yt_dlp_search", P::Web, Outbound, HostSwitch::YtDlp, host_defs::yt_dlp_search, Detail::Args(&["query", "search_source", "limit"]), Dropped)
            },
            MediaTool::YtDlpInfo => ToolSpec {
                job: Some(ToolJob::YtDlp),
                defer: true,
                ..row("yt_dlp_info", P::Web, Outbound, HostSwitch::YtDlp, host_defs::yt_dlp_info, Detail::Args(&["url"]), Dropped)
            },
            MediaTool::YtDlpDownload => ToolSpec {
                shown_whole: true,
                job: Some(ToolJob::YtDlp),
                defer: true,
                ..row(
                    "yt_dlp_download",
                    P::Web,
                    Outbound,
                    HostSwitch::YtDlp,
                    host_defs::yt_dlp_download,
                    Detail::Args(&["url", "urls", "query", "queries", "search_source", "format", "target_format", "output_path", "limit"]),
                    Dropped,
                )
            },
            MediaTool::YtDlpDownloadSearch => ToolSpec {
                shown_whole: true,
                job: Some(ToolJob::YtDlp),
                defer: true,
                ..row(
                    "yt_dlp_download_search",
                    P::Web,
                    Outbound,
                    HostSwitch::YtDlp,
                    host_defs::yt_dlp_download_search,
                    Detail::Args(&["query", "queries", "search_source", "format", "target_format", "output_path", "limit"]),
                    Dropped,
                )
            },
            MediaTool::FfmpegConvert => ToolSpec {
                shown_whole: true,
                job: Some(ToolJob::Conversion),
                defer: true,
                ..row("ffmpeg_convert", P::Media, Outbound, HostSwitch::MediaConversion, host_defs::ffmpeg_convert, Detail::Args(&["source", "sources", "target_format", "quality", "advanced"]), Dropped)
            },
            MediaTool::ImageUpscale => ToolSpec {
                job: Some(ToolJob::Upscale),
                defer: true,
                guide: &[
                    "画像を高解像度化したい場合は image_upscale を使ってください。使える model_id は次の候補だけです: {image_upscale_models}",
                    "image_upscale の output_path は / から始まる仮想パスを指定できます。保存先を変えるときに使い、save_to_storage=true のときだけ有効です。ディレクトリを指定した場合は自動生成名で保存します。",
                ],
                ..row("image_upscale", P::Media, Outbound, HostSwitch::ImageUpscale, host_defs::image_upscale, Detail::Args(&["source", "output_path", "model_id", "save_to_storage"]), Dropped)
            },
            MediaTool::GenerateImage => ToolSpec {
                job: Some(ToolJob::Generation),
                defer: true,
                body: &["prompt", "negative_prompt", "negative"],
                guide: &["画像を作りたい (絵・イラスト・写真風の画像を描いてほしい) ときは generate_image を使ってください。prompt は生成エンジン向けの描写で、被写体・構図・画風・光を具体的に書きます。生成は数分かかることがあります。output=file (既定) は確認待ちになり、承認後にフォルダへ保存します。見せるだけで保存を頼まれていないときは output=chat にすると、確認なしにその場で作り、保存せずチャット欄に出せます (あとで save_chat_files で保存できます)。できた画像はどちらもチャット欄に出ます。"],
                ..row("generate_image", P::Generate, Outbound, HostSwitch::ImageGeneration, host_defs::generate_image, Detail::Args(&["prompt", "width", "height", "count", "title", "parent_path"]), Dropped)
            },
            MediaTool::GenerateMusic => ToolSpec {
                job: Some(ToolJob::Generation),
                defer: true,
                body: &["tags", "lyrics", "score"],
                guide: &[MUSIC_GUIDE, MUSIC_ALONE_GUIDE, super::music::EDIT_GUIDE],
                ..row("generate_music", P::Generate, Outbound, HostSwitch::MusicGeneration, host_defs::generate_music, Detail::Args(&["tags", "plan", "based_on", "score_path", "track", "only_score", "title", "parent_path"]), Dropped)
            },
            MediaTool::GenerateMusicTurbo => ToolSpec {
                job: Some(ToolJob::Generation),
                defer: true,
                body: &["tags", "lyrics", "score"],
                guide: &[MUSIC_GUIDE, MUSIC_TURBO_GUIDE, super::music::EDIT_GUIDE],
                ..row("generate_music_turbo", P::Generate, Outbound, HostSwitch::MusicTurbo, host_defs::generate_music_turbo, Detail::Args(&["tags", "plan", "based_on", "score_path", "track", "title", "parent_path"]), Dropped)
            },
            MediaTool::CoverMusic => ToolSpec {
                job: Some(ToolJob::Generation),
                defer: true,
                body: &["tags", "lyrics"],
                guide: &[super::music::COVER_GUIDE],
                ..row("cover_music", P::Generate, Outbound, HostSwitch::MusicTurbo, host_defs::cover_music, Detail::Args(&["source", "start", "end", "tags", "title", "parent_path"]), Dropped)
            },
            MediaTool::SeparateAudio => ToolSpec {
                job: Some(ToolJob::Separation),
                defer: true,
                guide: &["音声や動画のファイルから、声と伴奏 (モデルによってはドラム・ベースなど) を別々のファイルに分けたいときは separate_audio を使ってください。分けたファイルは元と同じフォルダに保存され、終わるとチャット欄で聴けます。確認待ちのあと、数分かかることがあります。"],
                ..row("separate_audio", P::Media, Outbound, HostSwitch::Separation, host_defs::separate_audio, Detail::Args(&["source", "model", "format"]), Dropped)
            },
            MediaTool::MediaTranscript => ToolSpec {
                heavy: true,
                guide: &["音声・動画の中身 (何を話しているか・要約・議事録・何分ごろの話か) は media_transcript で時刻付きの文字起こしを読んでください。長いものは start / end / query で必要な範囲だけ読みます。"],
                ..row(MEDIA_TRANSCRIPT_TOOL, P::Media, Read, Switch::ALWAYS, host_defs::media_transcript, Detail::Args(&["target", "start", "end", "query"]), Kept)
            },
            MediaTool::VideoFrames => ToolSpec {
                heavy: true,
                guide: &["動画の画面に何が映っているか確かめたいときは video_frames を使ってください。発話の時刻が分かっていれば timestamps に、映っている内容で探すなら query に入れます。答えにフレームの時刻を添えると、ユーザーが該当場面を開けます。"],
                ..row(VIDEO_FRAMES_TOOL, P::Media, Read, Switch::ALWAYS, host_defs::video_frames, Detail::Args(&["target", "timestamps", "start", "end", "count", "query"]), Kept)
            },
        }
    }
}

/// How either music tool is used.
const MUSIC_GUIDE: &str = "曲を作りたいときは generate_music か generate_music_turbo を使ってください。tags にジャンル・楽器・声・言語・テンポを英語の語で書き、lyrics に [Verse] [Chorus] などの見出しを付けた歌詞を書きます (曲の長さは歌詞の量で決まり、上限は約 6 分)。歌の無い曲 (インスト) は lyrics を省きます。ユーザーの楽譜 (.abc・MusicXML・MIDI) の旋律で歌い直すときは score_path にその path を渡し、plan を melody (伴奏は自由) か full (和音も残す) にします。生成は数分かかることがあります。output=file (既定) は確認待ちになり、承認後にフォルダへ曲と楽譜 (.abc) を保存します。聴かせるだけで保存を頼まれていないときは output=chat にすると、確認なしにその場で作り、保存せずチャット欄に出せます (あとで save_chat_files で保存できます)。できた曲はどちらもチャット欄で聴けます。";
/// When `generate_music` (YuE2 alone) is the one to use.
const MUSIC_ALONE_GUIDE: &str = "generate_music は YuE2 単体のエンジンで作ります。楽譜だけを先に作れ (only_score)、GPU を他の仕事と順番に使います。generate_music_turbo も出ているときは、楽譜だけ見せたいときにこちらを使います。";
/// When `generate_music_turbo` is the one to use.
const MUSIC_TURBO_GUIDE: &str = "generate_music_turbo は YuE2-Turbo で作ります。速く、並べて作れます。楽譜だけを作ることはできません。generate_music も出ているときは、急ぐときや何曲も続けて作るときにこちらを使います。";

/// The id by which this app's cards are run.
pub(super) const MEDIA_HOST_ID: &str = "media";

/// The media's tools of a turn: the turn's user, rows, message, language, the
/// folder the screen has open, and where a tool tells its progress on its card.
#[derive(Clone)]
pub(super) struct MediaHost {
    state: ServerChat,
    uid: u32,
    /// The rows the turn runs with: what a tool that shows the model a
    /// picture asks whether its row takes images. None for the app built for
    /// a click on a card, which looks at no picture.
    models: Option<TurnModels>,
    /// The message a tool files into (a picture it makes, a file it saves).
    turn: Option<TurnRecord>,
    language: super::language::Language,
    /// What a tool that names no folder takes (the open folder).
    selected_parent_path: String,
    /// The stream the conversation's own loop shows a running tool on (a
    /// task's child has none: its tools run without a progress line).
    progress: Option<mpsc::Sender<Value>>,
}

impl MediaHost {
    pub(super) fn for_turn(
        state: &ServerChat,
        uid: u32,
        models: &TurnModels,
        turn: Option<&TurnRecord>,
        language: super::language::Language,
        selected_parent_path: &str,
        progress: Option<mpsc::Sender<Value>>,
    ) -> Self {
        Self {
            state: state.clone(),
            uid,
            models: Some(models.clone()),
            turn: turn.cloned(),
            language,
            selected_parent_path: selected_parent_path.to_string(),
            progress,
        }
    }

    /// The app that runs a card after its click: no turn, and no row.
    pub(super) fn for_card(state: &ServerChat, uid: u32) -> Self {
        Self { state: state.clone(), uid, models: None, turn: None, language: Default::default(), selected_parent_path: "/".to_string(), progress: None }
    }

    fn models(&self) -> Result<TurnModels, ToolError> {
        models_of(&self.state, self.models.as_ref())
    }

    /// How a call of a tool that tells its progress does it: on its card in the
    /// conversation, or silently.
    fn progress(&self, call: &ToolCall) -> Progress {
        match &self.progress {
            Some(tx) => Progress::Tool { tx: tx.clone(), call_id: call.id.clone() },
            None => Progress::Silent,
        }
    }

    /// One call of a tool, as its result.
    async fn run_tool(&self, tool: MediaTool, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
        let selected_parent_path = self.selected_parent_path.as_str();
        let turn = self.turn.as_ref();
        let language = self.language;
        // The conversation the call runs in: where a `chat:<id>` is looked for.
        let session = turn.map(|turn| turn.session_id.as_str());
        let models = self.models()?;
        let models = &models;
        match tool {
            // A sub-agent reaches these here, with nowhere to report progress;
            // the conversation runs them in its loop (`AgentLoop`).
            MediaTool::MediaTranscript => Ok(media_transcript_impl(state, uid, call, step, session, self.progress(call)).await?),
            MediaTool::VideoFrames => Ok(video_frames_impl(state, uid, call, step, models, turn, language, self.progress(call)).await?),
            // Every yt-dlp call sends a request to a site the model picked, so
            // each one is a card, the lookups included: a URL can carry what the
            // model has read (security-review-2026-10-06.md SR-4).
            MediaTool::YtDlpSearch => {
                let query = query_text_from_value(&call.arguments);
                let search_source = field_str_any(&call.arguments, &["search_source", "source"]);
                let limit = as_usize(call.arguments.get("limit"), 5).clamp(1, 20);
                Ok(yt_dlp_search_pending(&call.id, step, &query, search_source, limit)?)
            }
            MediaTool::YtDlpInfo => {
                let url =
                    field_str(&call.arguments, "url").ok_or_else(|| "url is required".to_string())?;
                Ok(yt_dlp_info_pending(&call.id, step, url)?)
            }
            MediaTool::YtDlpDownload => Ok(yt_dlp_download_pending(&call.name, &call.id, step, &call.arguments, false, 5, selected_parent_path)?),
            MediaTool::YtDlpDownloadSearch => Ok(yt_dlp_download_pending(&call.name, &call.id, step, &call.arguments, true, 1, selected_parent_path)?),
            MediaTool::FfmpegConvert => {
                let sources = {
                    let mut out = parse_source_values(call.arguments.get("source"));
                    out.extend(parse_source_values(call.arguments.get("sources")));
                    out.extend(parse_source_values(call.arguments.get("files")));
                    out.sort();
                    out.dedup();
                    out
                };
                if sources.is_empty() {
                    return Err("ffmpeg source is required".to_string().into());
                }
                check_conversion_count(sources.len())?;
                // Files of the conversation: converted now, into the
                // conversation, with no card (nothing of the storage is written).
                if super::chat_file_jobs::all_chat_files(&sources)? {
                    let mut files = Vec::new();
                    for source in &sources {
                        files.push(super::chat_lookup::resolve(state, uid, session, super::chat_lookup::reference_id(source).unwrap_or(""))?);
                    }
                    let conversion = ffmpeg_conversion_from_args(&call.arguments)?;
                    return super::chat_file_jobs::make_in_chat(
                        state,
                        uid,
                        turn,
                        call,
                        step,
                        &files,
                        || crate::services::user_jobs::WorkRequest::Conversion(conversion.clone()),
                        "変換",
                    )
                    .await;
                }
                for source in &sources {
                    if !source.starts_with('/') {
                        return Err(
                            "ffmpeg source は / から始まるストレージ絶対 path で指定してください"
                                .to_string()
                                .into(),
                        );
                    }
                    // Refuse before a confirmation card asks the user to approve
                    // something that would fail (or, before this check, succeed
                    // in someone else's folder).
                    ensure_conversion_output_writable(state, uid, source).await?;
                }
                let conversion = ffmpeg_conversion_from_args(&call.arguments)?;
                let target_format = ffmpeg_conversion_label(&conversion);
                let mut pending_args = json!({
                    "source": sources.first().cloned().unwrap_or_default(),
                    "sources": sources,
                    "save_to_storage": true,
                });
                match &conversion {
                    crate::services::user_jobs::ConversionRequest::Preset { target_format, options } => {
                        pending_args["target_format"] = json!(target_format);
                        pending_args["quality"] =
                            json!(options.as_ref().and_then(|options| options.get("quality")).cloned().unwrap_or_default());
                        pending_args["options"] = json!(options.clone().unwrap_or_default());
                    }
                    crate::services::user_jobs::ConversionRequest::Advanced(advanced) => {
                        pending_args["advanced"] = json!(advanced);
                    }
                }
                let target = pending_args
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or("/")
                    .to_string();
                let (_, name) = virtual_parent_and_name(&target);
                // Every file, not the first: the card said "convert <one file>"
                // and the click converted all of them (SC-58).
                let summary = if sources.len() == 1 {
                    format!("ffmpeg 変換を開始します ({target_format}): {target}")
                } else {
                    format!(
                        "ffmpeg 変換を開始します ({target_format}、{} 件): {target} ほか {} 件",
                        sources.len(),
                        sources.len() - 1
                    )
                };
                let mut pending = pending_operation(
                    "ffmpeg_convert",
                    pending_args,
                    target,
                    name,
                    summary.clone(),
                    "ffmpeg 変換は確認待ち操作です。変換後のファイルは、それぞれ元と同じフォルダに書かれます。",
                );
                if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                    preview.insert("arguments".to_string(), Value::String(sources.join("\n")));
                    preview.insert("source_count".to_string(), json!(sources.len()));
                }
                Ok(ToolResult::pending(
                    &call.name, &call.id, step, summary, pending,
                ))
            }
            MediaTool::ImageUpscale => {
                let model_id = field_str_any(&call.arguments, &["model_id", "model"])
                    .map(str::to_string)
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(|| {
                        crate::common::image_upscale::default_image_upscale_model_id().to_string()
                    });
                if crate::common::image_upscale::image_upscale_model_spec(&model_id).is_none() {
                    return Err(ToolError::final_error("Unsupported image upscale model"));
                }

                let save_to_storage = as_bool(
                    call.arguments
                        .get("save_to_storage")
                        .or_else(|| call.arguments.get("saveToStorage")),
                )
                .unwrap_or(true);
                if !save_to_storage && field_str_any(&call.arguments, &["output_path"]).is_some() {
                    return Err(
                        "output_path は save_to_storage=true のときだけ指定できます".to_string()
                    .into());
                }
                // A file of the conversation: made now, into the conversation,
                // unless the call names a folder to save it in (a card).
                if let Some(id) = field_str_any(&call.arguments, &["source", "path", "file", "target"]).and_then(super::chat_lookup::reference_id) {
                    let file = super::chat_lookup::resolve(state, uid, session, id)?;
                    if !crate::common::image_upscale::is_image_upscale_supported_extension(&file.extension()) {
                        return Err(ToolError::final_error("Unsupported image file for high resolution"));
                    }
                    if field_str_any(&call.arguments, &["output_path"]).is_some() {
                        let default_parent = if selected_parent_path.trim().is_empty() { "/" } else { selected_parent_path };
                        return super::chat_file_jobs::upscale_pending(state, uid, turn, call, step, &file, &model_id, default_parent).await;
                    }
                    return super::chat_file_jobs::make_in_chat(
                        state,
                        uid,
                        turn,
                        call,
                        step,
                        std::slice::from_ref(&file),
                        || crate::services::user_jobs::WorkRequest::Upscale { model_id: Some(model_id.clone()) },
                        "高解像度化",
                    )
                    .await;
                }
                let (inode, source_uuid, source_path) =
                    resolve_image_upscale_source(state, uid, &call.arguments).await?;
                let source_name = inode.name.clone();
                let source_ext = crate::common::media_types::extension_lower(&source_name);
                if source_ext
                    .as_deref()
                    .map(crate::common::image_upscale::is_image_upscale_supported_extension)
                    != Some(true)
                {
                    return Err(ToolError::final_error("Unsupported image file for high resolution"));
                }

                let scale = crate::common::image_upscale::image_upscale_model_spec(&model_id)
                    .map(|spec| spec.scale);
                let source_parent_path = virtual_parent_and_name(&source_path).0;
                let default_parent_path =
                    if selected_parent_path.trim().is_empty() || selected_parent_path.trim() == "/" {
                        source_parent_path.as_str()
                    } else {
                        selected_parent_path
                    };
                if save_to_storage {
                    let destination = resolve_image_upscale_output_destination(
                        state,
                        uid,
                        default_parent_path,
                        &source_name,
                        &model_id,
                        &call.arguments,
                        true,
                    )
                    .await?;
                    let output_path = destination.output_path.clone();
                    let output_filename = destination.output_filename.clone();
                    let parent_path = destination.parent_path.clone();
                    let pending_args = json!({
                        "source": source_path.clone(),
                        "source_uuid": source_uuid.clone(),
                        "model_id": model_id.clone(),
                        "save_to_storage": true,
                        "parent_path": parent_path,
                        "output_path": output_path,
                    });
                    let summary = format!(
                        "画像高解像度化を開始します: {} / model={} / 保存先={}",
                        source_name, model_id, output_path
                    );
                    let pending = pending_operation(
                        "image_upscale",
                        pending_args,
                        output_path.clone(),
                        output_filename.clone(),
                        summary.clone(),
                        "画像高解像度化は確認待ち操作です。",
                    );
                    let mut result =
                        ToolResult::pending(&call.name, &call.id, step, summary.clone(), pending);
                    result.summary = Some(summary);
                    result.payload = ToolPayload::Job(JobPayload {
                        source_uuid: Some(source_uuid),
                        source_path: Some(source_path),
                        source_label: Some(source_name),
                        model_id: Some(model_id),
                        scale,
                        save_to_storage: Some(true),
                        target_format: Some(crate::common::image_upscale::IMAGE_UPSCALE_OUTPUT_FORMAT.to_string()),
                        ..Default::default()
                    });
                    return Ok(result);
                }
                let output_filename = image_upscale_output_filename(&source_name, &model_id);
                let pending_args = json!({
                    "source": source_path.clone(),
                    "source_uuid": source_uuid.clone(),
                    "model_id": model_id.clone(),
                    "save_to_storage": false,
                });
                let summary = format!(
                    "画像高解像度化を開始します: {} / model={} / save_to_storage=false / download={}",
                    source_name, model_id, output_filename
                );
                let pending = pending_operation(
                    "image_upscale",
                    pending_args,
                    output_filename.clone(),
                    output_filename.clone(),
                    summary.clone(),
                    "画像高解像度化は確認待ち操作です。",
                );
                let mut result =
                    ToolResult::pending(&call.name, &call.id, step, summary.clone(), pending);
                result.summary = Some(summary);
                result.payload = ToolPayload::Job(JobPayload {
                    source_uuid: Some(source_uuid),
                    source_path: Some(source_path),
                    source_label: Some(source_name),
                    model_id: Some(model_id),
                    scale,
                    save_to_storage: Some(false),
                    target_format: Some(crate::common::image_upscale::IMAGE_UPSCALE_OUTPUT_FORMAT.to_string()),
                    ..Default::default()
                });
                Ok(result)
            }
            MediaTool::SeparateAudio => Ok(super::separation::separation_pending(state, uid, call, step, turn).await?),
            MediaTool::GenerateImage | MediaTool::GenerateMusic | MediaTool::GenerateMusicTurbo | MediaTool::CoverMusic => {
                Ok(super::generation::generation_call(state, uid, tool, call, step, selected_parent_path, turn).await?)
            }

        }
    }
}

/// The run of a card of a tool of the media, after its click. The tools whose
/// calls are not cards have nothing to run.
async fn execute_media_operation(state: &ServerChat, uid: u32, tool: MediaTool, operation: &Value) -> Result<Value, ToolError> {
    match tool {
                MediaTool::FfmpegConvert => execute_ffmpeg_operation(state, uid, operation).await,
                MediaTool::ImageUpscale => execute_image_upscale_operation(state, uid, operation).await,
                MediaTool::SeparateAudio => super::separation::execute_separation_operation(state, uid, operation).await,
                MediaTool::GenerateImage | MediaTool::GenerateMusic | MediaTool::GenerateMusicTurbo | MediaTool::CoverMusic => {
                    super::generation::execute_generation_operation(state, uid, tool, operation).await
                }
                // What only waits on a program or a server stops with the turn
                // (the card clicked, or run at once under full access); a change
                // of files is not dropped half way (CS1).
                MediaTool::YtDlpInfo => unless_turn_stopped(async { Ok(execute_yt_dlp_info_operation(operation).await?) }).await,
                MediaTool::YtDlpSearch => unless_turn_stopped(async { Ok(execute_yt_dlp_search_operation(operation).await?) }).await,
                MediaTool::YtDlpDownload | MediaTool::YtDlpDownloadSearch => execute_yt_dlp_operation(state, uid, operation).await,

        MediaTool::MediaTranscript | MediaTool::VideoFrames => Err(ToolError::final_error(format!("unsupported operation kind: {}", tool.name()))),
    }
}

#[async_trait::async_trait]
impl HostTools for MediaHost {
    fn id(&self) -> &str {
        MEDIA_HOST_ID
    }

    fn in_process(&self) -> bool {
        true
    }

    fn tools(&self) -> Vec<HostToolSpec> {
        let settings = self.state.settings.current();
        let offer = Offer::new(&settings, &self.state.liveness, &[]);
        MediaTool::ALL.iter().copied().filter(|tool| tool.refusal(&offer).is_none()).map(|tool| host_spec_of(&tool.spec(), &offer)).collect()
    }

    async fn call(&self, call: HostToolCall) -> HostToolOutcome {
        let Some(tool) = MediaTool::named(&call.name) else {
            return HostToolOutcome::failed(format!("Unknown tool: {}", call.name), false);
        };
        let settings = self.state.settings.current();
        if let Some(refused) = tool.refusal(&Offer::new(&settings, &self.state.liveness, &[])) {
            return answer_of_error(refused);
        }
        match (call.phase, call.operation_ref.as_deref()) {
            // The click on a card: what the card pinned, run.
            (HostPhase::Execute, Some(reference)) => match operation_of(reference, &call.arguments) {
                Ok(operation) => match execute_media_operation(&self.state, self.uid, tool, &operation).await {
                    Ok(outcome) => HostToolOutcome::Done { content: String::new(), summary: None, sources: Vec::new(), images: Vec::new(), data: Some(outcome) },
                    Err(error) => answer_of_error(error),
                },
                Err(error) => answer_of_error(error),
            },
            _ => {
                let tool_call = ToolCall { id: call.call_id, name: call.name, arguments: call.arguments };
                match self.run_tool(tool, &tool_call, 0).await {
                    Ok(result) => answer_of(tool.name(), result),
                    Err(error) => answer_of_error(error),
                }
            }
        }
    }
}
