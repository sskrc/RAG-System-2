//! The chat server's own tools (chat-product-split-2026-11-07.md section 3, C3):
//! what a turn does with the sound and the pictures of the conversation's files,
//! what it makes (pictures, songs), and yt-dlp (`ytdlp`). Copied from AI-Router's
//! turn API (`router/src/turns/media.rs`, which stays until A1) and made the
//! chat's: they are built-in tools of the four steps of section 3 (their
//! providers `builtin:media`, `builtin:generate`, `builtin:web`), and the work of
//! the models is AI-Router's, asked through its public API alone
//! (`services::RouterSide`: `/v1/audio/transcriptions`, `/v1/images/generations`,
//! `/v1/jobs`). A conversion and the frames of a video are ffmpeg's,
//! run here as a converter (a user of its own, no network, the input as a
//! descriptor).
//!
//! - **Offered** only when every step lets it: the machine (the switch of its row:
//!   AI-Router says the turn's AI-Router token may use the service and it answers,
//!   `router_offers`; and [`Needs`]: the engine, the token's jobs, yt-dlp
//!   switched on, the child that copies pictures, the holder's room for what it
//!   makes), then the token, the short token and the request (`ToolSpec::refusal`
//!   with the turn's policy). A call is asked the same again when it runs, a
//!   card's too ([`ChatMedia::refusal`]).
//! - **Files.** A tool takes the conversation's file by `chat:<id>`, the holder's
//!   alone (`TurnFiles::input`), and what it makes is the holder's file, taken in
//!   from a file of the store's temporary directory without being read into
//!   memory (`TurnFiles::scratch`, `keep`), named to the model by `chat:<id>`, shown
//!   on its line (`generated`) and told in the turn's `files`.
//! - **Limits.** What a tool makes is held to the holder's room and one file's
//!   limit while it is written: ffmpeg is told (`-fs`) and watched, a job's output
//!   is refused past it as it comes. The media programs run a few at once
//!   (`Turns::media_run`) and for a time ([`FFMPEG_TIMEOUT`]); a job is waited for
//!   an hour (`services::JOB_TIMEOUT`). A stopped turn drops what runs: the
//!   programs are killed and AI-Router's job ends with the request.
//! - **What is said.** The model reads codes and the tools' own words: no address,
//!   and nothing of AI-Router's messages. Nothing of a file, a URL or a search's
//!   words is logged.

use super::ports::{ChatReach, Scratch, TurnFiles};
use super::services::{RouterFailure, RouterSide};
use super::Turns;
use crate::ai_chat::turns::files::{FileRecord, Kind};
use crate::common::arbiter::media::MediaJobClass;
use rag_core::ffmpeg::{conversion, CONVERSIONS};
use ai_contract::ai_services::ServiceKind;
use ai_harness::text::trim_text;
use ai_harness::tool_policy::ToolProvider as P;
use ai_harness::*;
use crate::services::router_jobs::{InputFile, JobFault, JobSink, OutputHead, Place, Progress};
use ai_contract::music::{MusicLength, MusicPlan, ScoreFormat};
use ai_router_client::engines::MusicEngine;
use ai_router_client::jobs::{JobKind, JobRequest};
use ai_router_client::services::ImageRequest;
use serde_json::{json, Value};
use super::cutout::def_cutout;
use super::make3d::{def_3d_hq, Engine, TRELLIS2, TRIPOSR};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// The id the server's own tools go by (the cards of yt-dlp name it).
pub const OWN: &str = "chat";

pub const TRANSCRIPT: &str = "media_transcript";
pub const VIEW: &str = "view_image";
pub const FRAMES: &str = "video_frames";
pub const CONVERT: &str = "ffmpeg_convert";
pub const UPSCALE: &str = "image_upscale";
pub const CUTOUT: &str = "image_remove_background";
pub const SEPARATE: &str = "separate_audio";
pub const IMAGE: &str = "generate_image";
pub const MUSIC: &str = "generate_music";
pub const MUSIC_TURBO: &str = "generate_music_turbo";
pub const MUSIC_ACE: &str = "generate_music_ace_step";
pub const COVER: &str = "cover_music";
pub const TRANSCRIBE: &str = "transcribe_music";
pub const MESH: &str = "generate_3d";
pub const MESH_HQ: &str = "generate_3d_hq";
pub const VIDEO: &str = "generate_video";
pub const SPEAK: &str = "speak";
pub const YT_INFO: &str = "yt_dlp_info";
pub const YT_SEARCH: &str = "yt_dlp_search";
pub const YT_DOWNLOAD: &str = "yt_dlp_download";
pub const YT_DOWNLOAD_SEARCH: &str = "yt_dlp_download_search";

/// How much of a transcript is told to the model.
const TRANSCRIPT_CHARS: usize = 16_000;
/// The most of a recording that is sent for its words (the bytes are held in memory
/// while they go).
const TRANSCRIPT_MAX_BYTES: u64 = 128 << 20;
/// The largest picture `view_image` opens.
const VIEW_MAX_BYTES: u64 = 32 << 20;
/// How long ffmpeg may take on a file, and how many frames one call cuts.
pub const FFMPEG_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const FRAMES_MAX: usize = 6;
const FRAME_EDGE: u32 = 1024;
/// How many pictures one call makes at most.
const PICTURES_MAX: u32 = 4;
/// How often a running program's output is looked at against its room.
pub const WATCH_EVERY: Duration = Duration::from_millis(200);

/// The engines (the endpoint table's services) a song is made by: the songs of
/// `generate_music` are `music-gen`'s, those of `generate_music_turbo` and the
/// covers YuE2-Turbo's, those of `generate_music_ace_step` ACE-Step's
/// (ace-step-music-tool-2026-12-12.md). A job names its engine so (`JobRequest::service`).
const MUSIC_GEN: &str = "music-gen";
const YUE2_TURBO: &str = "yue2-turbo";
const ACE_STEP: &str = "ace-step";

/// The kind of the chat's file a conversion makes. The formats a conversion
/// makes, their types and the muxer ffmpeg writes each with (the output is a
/// descriptor, which has no extension to pick one by) are the foundations' one
/// table (`rag_core::ffmpeg::CONVERSIONS`, the copy of AI-Router's
/// `output_format_args`, repo-split-2026-11-02.md).
fn kind_made(made: rag_core::ffmpeg::Made) -> Kind {
    use rag_core::ffmpeg::Made as Of;
    match made {
        Of::Video => Kind::Video,
        Of::Audio => Kind::Audio,
        Of::Image => Kind::Image,
    }
}

// ------------------------------------------------------------------ definitions

fn target_schema(extra: Value, required: &[&str]) -> Value {
    let mut properties = json!({"target": {"type": "string", "description": "chat:<id> の形のファイル。"}});
    if let (Some(base), Some(more)) = (properties.as_object_mut(), extra.as_object()) {
        base.extend(more.clone());
    }
    let mut required: Vec<&str> = required.to_vec();
    if !required.contains(&"target") {
        required.insert(0, "target");
    }
    object_schema(properties, &required)
}

fn def_transcript(_: &Offer) -> ToolDef {
    tool_def(TRANSCRIPT, "音声や動画の文字起こしをします。時刻つきの本文を返します。target に chat:<id> を渡します。", target_schema(json!({}), &[]))
}

fn def_view(_: &Offer) -> ToolDef {
    tool_def(VIEW, "画像を開いて、モデルに見せます (画像を読めるモデルだけ)。target に chat:<id> を渡します。", target_schema(json!({}), &[]))
}

fn def_frames(_: &Offer) -> ToolDef {
    tool_def(
        FRAMES,
        "動画の指定した時刻のフレームを画像として切り出し、モデルに見せます (画像を読めるモデルだけ)。画像のファイルも作ります。",
        target_schema(json!({"times": {"type": "array", "items": {"type": "number"}, "description": "切り出す時刻 (秒)。最大 6 つ。"}}), &["times"]),
    )
}

fn def_convert(_: &Offer) -> ToolDef {
    tool_def(
        CONVERT,
        "音声・動画・画像を別の形式に変換し、新しいファイルを作ります。作ったファイルは chat:<id> で返ります。",
        target_schema(json!({"format": {"type": "string", "enum": CONVERSIONS.iter().map(|conversion| conversion.name).collect::<Vec<_>>(), "description": "変換先の形式。"}}), &["format"]),
    )
}

/// `image_upscale`'s definition: the models AI-Router said (`GET /v1/engines`,
/// `upscale.models`), with the scale and the words its upscaler gives each, the
/// first being its default. Not said: the field without the list.
fn def_upscale(offer: &Offer) -> ToolDef {
    let models = offer.liveness.upscale_models();
    let mut description = "画像を高解像度化し、新しいファイルを作ります。作ったファイルは chat:<id> で返ります。".to_string();
    let mut model = json!({"type": "string", "description": "高解像度化のモデルの id (省略すると先頭のモデル)。"});
    if let Some(first) = models.first() {
        let each: Vec<String> = models
            .iter()
            .map(|model| {
                let words = [model.label.trim(), model.description.trim()].into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join("、");
                format!("{} ({} 倍{})", model.id, model.scale, if words.is_empty() { String::new() } else { format!("、{}", trim_text(&words, 80)) })
            })
            .collect();
        description.push_str(&format!("モデル (upscale_model) は次から選べます: {}。省略すると {} です。", each.join("。"), first.id));
        model["enum"] = json!(models.iter().map(|model| model.id.as_str()).collect::<Vec<_>>());
    }
    tool_def(UPSCALE, &description, target_schema(json!({"upscale_model": model}), &[]))
}

/// What an upscale asks AI-Router (`params` of an `upscale` job): the model the
/// call named, one AI-Router said (`upscale.models`) before anything is asked (a
/// call out of them is the model's to correct). Nothing said: as given, for
/// AI-Router to judge.
fn upscale_params(models: &[ai_router_client::engines::UpscaleModel], args: &Value) -> Result<Value, Failure> {
    let Some(value) = args.get("upscale_model").filter(|value| !value.is_null()) else {
        return Ok(json!({}));
    };
    let Some(id) = value.as_str().map(str::trim).filter(|id| !id.is_empty()) else {
        return Err(Failure::retryable("upscale_model はモデルの id (文字列) です"));
    };
    if !models.is_empty() && !models.iter().any(|model| model.id == id) {
        let ids: Vec<&str> = models.iter().map(|model| model.id.as_str()).collect();
        return Err(Failure::retryable(format!("upscale_model は {} のどれかです", ids.join("・"))));
    }
    Ok(json!({"upscale_model": id}))
}

/// `separate_audio`'s definition: the models AI-Router said (`GET /v1/engines`,
/// `separation.models`) and the stems each makes, the first being its default.
/// Not said: the fields without the lists (AI-Router holds the call).
fn def_separate(offer: &Offer) -> ToolDef {
    let models = offer.liveness.separation_models();
    let mut description = "音声や動画の音を、声と伴奏などの音源に分け、音源ごとのファイルを作ります。作ったファイルは chat:<id> で返ります。".to_string();
    let mut model = json!({"type": "string", "description": "分けるモデルの id (省略すると先頭のモデル)。"});
    let mut stems = json!({"type": "array", "items": {"type": "string"}, "description": "取り出す音源の名前 (省略すると、そのモデルの全部)。選んだモデルが作るものだけ。"});
    if let Some(first) = models.first() {
        let each: Vec<String> = models.iter().map(|model| format!("{} ({})", model.id, model.stems.join("・"))).collect();
        description.push_str(&format!(
            "モデルごとに分けられる音源が違います: {}。省略すると {} です。ドラム・ベース・ギター・ピアノなどを分けたいときは、それを作るモデルを separation_model で選んでください。",
            each.join("、"),
            first.id
        ));
        model["enum"] = json!(models.iter().map(|model| model.id.as_str()).collect::<Vec<_>>());
        let mut names: Vec<&str> = models.iter().flat_map(|model| model.stems.iter().map(String::as_str)).collect();
        names.sort_unstable();
        names.dedup();
        stems["items"]["enum"] = json!(names);
    }
    tool_def(SEPARATE, &description, target_schema(json!({"separation_model": model, "stems": stems}), &[]))
}

/// What a separation asks AI-Router (`params` of a `separation` job): the model
/// the call named and the stems it named, held to what AI-Router said each model
/// makes before anything is asked (a call out of them is the model's to correct).
/// Nothing said of the models: the fields as given, for AI-Router to judge.
fn separation_params(models: &[ai_contract::engine::SeparationModel], args: &Value) -> Result<Value, Failure> {
    let given = |key: &str| args.get(key).filter(|value| !value.is_null());
    let mut params = serde_json::Map::new();
    let named = match given("separation_model") {
        Some(value) => {
            let Some(id) = value.as_str().map(str::trim).filter(|id| !id.is_empty()) else {
                return Err(Failure::retryable("separation_model はモデルの id (文字列) です"));
            };
            params.insert("separation_model".to_string(), json!(id));
            Some(id)
        }
        None => None,
    };
    let stems = match given("stems") {
        Some(value) => {
            let Some(list) = value.as_array().and_then(|list| list.iter().map(|stem| stem.as_str().map(str::trim)).collect::<Option<Vec<_>>>()) else {
                return Err(Failure::retryable("stems は音源の名前の配列です"));
            };
            params.insert("stems".to_string(), json!(list));
            Some(list)
        }
        None => None,
    };
    if models.is_empty() {
        return Ok(Value::Object(params));
    }
    let ids = || models.iter().map(|model| model.id.as_str()).collect::<Vec<_>>().join("・");
    let model = match named {
        Some(id) => models.iter().find(|model| model.id == id).ok_or_else(|| Failure::retryable(format!("separation_model は {} のどれかです", ids())))?,
        None => &models[0],
    };
    if let Some(stems) = stems {
        let missing: Vec<&str> = stems.iter().copied().filter(|stem| !model.stems.iter().any(|made| made == stem)).collect();
        if !missing.is_empty() {
            let makes: Vec<String> = models.iter().filter(|other| missing.iter().all(|stem| other.stems.iter().any(|made| made == stem))).map(|other| other.id.clone()).collect();
            let hint = if makes.is_empty() { String::new() } else { format!("。{} を作るモデルは {}", missing.join("・"), makes.join("・")) };
            return Err(Failure::retryable(format!("モデル {} が作る音源は {} です{hint}", model.id, model.stems.join("・"))));
        }
    }
    Ok(Value::Object(params))
}

/// The largest input picture AI-Router takes for `generate_image` (`/v1/images/edits`).
const PICTURE_INPUT_MAX_BYTES: u64 = 64 << 20;

fn def_image(_: &Offer) -> ToolDef {
    tool_def(
        IMAGE,
        "画像を生成し、画像のファイルを作ります。image に会話の画像 (chat:<id>) を渡すと、その画像を元に作ります (img2img・画像の変換)。画像を元に作れない生成機械のときは断られます。そのときは黙って文字の説明だけで作り直さず、利用者にそう伝えてください。作ったファイルは chat:<id> で返ります。",
        object_schema(
            json!({
                "prompt": {"type": "string", "description": "作りたい画像の説明。image を渡すときは、元の画像をどう変えるか。"},
                "image": {"type": "string", "description": "元にする画像の chat:<id> (省略すると、文字の説明だけから作る)。"},
                "strength": {"type": "number", "exclusiveMinimum": 0, "maximum": 1, "description": "image からどれだけ離れてよいか (0 より大きく 1 以下。1 は新しく描く)。省略すると生成機械の既定。image を渡すときだけ。"},
                "negative_prompt": {"type": "string", "description": "入れたくないもの (省略可)。"},
                "n": {"type": "integer", "minimum": 1, "maximum": PICTURES_MAX, "description": "枚数 (省略すると 1)。"},
                "size": {"type": "string", "description": "大きさ。`幅x高さ` (例: 1024x1024)。省略可。"},
            }),
            &["prompt"],
        ),
    )
}

fn music_output_property() -> Value {
    json!({
        "type": "string",
        "enum": ["audio", "score", "both"],
        "description": "作るもの。既定は audio (音声のみ・ABC 楽譜なし)。楽譜だけ要るときは score、音声と ABC 楽譜の両方が要るときは both。",
    })
}

/// The fewest seconds a piece of `engine` may be: what it said (`min_seconds`; ACE-Step's is 10).
fn music_shortest(engine: &MusicEngine) -> u64 {
    u64::from(engine.capabilities.min_seconds)
}

/// Whether a song tool of `engine` offers a score (`output`): not where the engine said it makes none
/// (ACE-Step), where a plan or a score would be refused.
fn offers_score(engine: Option<&MusicEngine>) -> bool {
    engine.is_none_or(|engine| engine.capabilities.scores())
}

/// The longest a piece of `engine` may be: its own longest, cut to the rows'.
fn music_limit(engine: &MusicEngine) -> u64 {
    u64::from(engine.limit_seconds.min(engine.capabilities.max_seconds))
}

/// The qualities a piece of `engine` may be asked for (`quality`): the steps it said it takes
/// (`qualities`, AI-Router v0.14.0, music-chat-quality-2026-12-14.md); none where it said none
/// or nothing was said, and then the field is not offered.
fn music_qualities(engine: Option<&MusicEngine>) -> Vec<Value> {
    engine.map(|engine| engine.capabilities.qualities.iter().filter_map(|quality| serde_json::to_value(quality).ok()).collect()).unwrap_or_default()
}

fn quality_property(qualities: Vec<Value>) -> Value {
    json!({
        "type": "string",
        "enum": qualities,
        "description": "仕上がりと時間の釣り合い。draft は速さ優先 (試しに聴く)、standard はいつもの作り方、high は時間をかけて音を良くする。省くと standard と同じ。",
    })
}

/// Whether `quality` is one `engine` said it takes: one it did not is the model's to mend,
/// said before AI-Router is asked (which would refuse it, `quality_not_supported`).
fn check_quality(engine: Option<&MusicEngine>, args: &Value) -> Result<(), Failure> {
    let Some(quality) = args.get("quality").filter(|value| !value.is_null()) else { return Ok(()) };
    let qualities = music_qualities(engine);
    if qualities.contains(quality) {
        return Ok(());
    }
    if qualities.is_empty() {
        return Err(Failure::retryable("このエンジンは quality を受けません。quality を省いて呼び直してください。"));
    }
    let names: Vec<&str> = qualities.iter().filter_map(Value::as_str).collect();
    Err(Failure::retryable(format!("quality は {} のどれかを渡すか、省いてください。", names.join("・"))))
}

/// A song tool's fields, and whether `duration` is required: `duration` as the
/// engine AI-Router said decides a piece's length (music-duration-cap-2026-11-22.md).
/// It is asked for where the seconds make the length, may be given where they
/// stop it, and is not offered where the lyrics alone make it or nothing was said.
fn music_properties(engine: Option<&MusicEngine>) -> (Value, bool) {
    let mut properties = json!({
        "tags": {"type": "string", "description": "曲の雰囲気やジャンルを表す語 (英語、コンマ区切り)。"},
        "lyrics": {"type": "string", "description": "歌詞 (省略すると、歌なしの曲)。"},
    });
    if let (true, Some(fields)) = (offers_score(engine), properties.as_object_mut()) {
        fields.insert("output".to_string(), music_output_property());
    }
    let qualities = music_qualities(engine);
    if let (false, Some(fields)) = (qualities.is_empty(), properties.as_object_mut()) {
        fields.insert("quality".to_string(), quality_property(qualities));
    }
    let duration = engine.and_then(|engine| {
        let limit = music_limit(engine);
        let shortest = music_shortest(engine);
        // Left out, AI-Router sends none and the engine goes to its own longest (not cut to the rows').
        let longest = engine.capabilities.max_seconds;
        let description = match engine.capabilities.length {
            MusicLength::Duration => format!("長さ (秒、{shortest}〜{limit})。"),
            MusicLength::Capped => format!(
                "長さの上限 (秒、{shortest}〜{limit})。長さは歌詞と楽譜で決まり、ここに達したらそこで止めます。歌詞が短ければ早く終わります。長くしたいなら歌詞の節を増やしてください。省くとエンジンの最長 ({longest} 秒) まで。"
            ),
            MusicLength::Lyrics => return None,
        };
        Some((json!({"type": "integer", "minimum": shortest, "maximum": limit, "description": description}), engine.capabilities.length == MusicLength::Duration))
    });
    let required = duration.as_ref().is_some_and(|(_, required)| *required);
    if let (Some((duration, _)), Some(fields)) = (duration, properties.as_object_mut()) {
        fields.insert("duration".to_string(), duration);
    }
    (properties, required)
}

/// What a song tool says of a piece's length, after its own words.
fn music_description(words: &str, engine: Option<&MusicEngine>) -> String {
    match engine.map(|engine| engine.capabilities.length) {
        Some(MusicLength::Lyrics) => format!("{words}長さは歌詞と楽譜で決まり、秒では指定できません (長くしたいなら歌詞の節を増やす)。"),
        _ => words.to_string(),
    }
}

/// A song tool's definition, with `extra` fields: what the engine of the kind `service`
/// takes (`music_properties`).
fn music_def(offer: &Offer, name: &str, service: &str, words: &str, extra: Value) -> ToolDef {
    let engine = offer.liveness.music_engine(service);
    let (mut properties, required) = music_properties(engine);
    if let (Some(fields), Value::Object(extra)) = (properties.as_object_mut(), extra) {
        fields.extend(extra);
    }
    let required: &[&str] = if required { &["tags", "duration"] } else { &["tags"] };
    tool_def(name, &music_description(words, engine), object_schema(properties, required))
}

fn def_music(offer: &Offer) -> ToolDef {
    music_def(offer, MUSIC, MUSIC_GEN, "曲を作ります。既定では音声のみ (ABC 楽譜なし) で、必要に応じて ABC 楽譜のみや両方を選べます。作ったファイルは chat:<id> で返ります。", json!({}))
}

fn def_music_turbo(offer: &Offer) -> ToolDef {
    let extra = json!({
        "candidates": {"type": "integer", "minimum": 1, "maximum": 2, "description": "作る本数 (1 か 2。省略すると 1)。"},
        "seed": {"type": "integer", "minimum": 0, "description": "同じ曲を作り直すときの種 (省略可)。"},
    });
    music_def(offer, MUSIC_TURBO, YUE2_TURBO, "YuE2-Turbo で曲を作ります。2 本作って選ぶこともできます。既定では音声のみ (ABC 楽譜なし) で、必要に応じて ABC 楽譜のみや両方を選べます。作ったファイルは chat:<id> で返ります。", extra)
}

/// ACE-Step 1.5's songs (`ace-step`, ace-step-music-tool-2026-12-12.md): of the seconds asked, an
/// instrumental without lyrics, no score.
fn def_music_ace(offer: &Offer) -> ToolDef {
    music_def(offer, MUSIC_ACE, ACE_STEP, "ACE-Step 1.5 で曲を作ります。長さを秒 (duration) で指定します。歌詞を省くと歌なしの曲になります。楽譜は作りません。作ったファイルは chat:<id> で返ります。", json!({}))
}

/// Whether `duration` fits the engine AI-Router said (`music_properties`): one that
/// does not is the model's to mend, said before AI-Router is asked (whose refusal
/// is final). Nothing said of the engine is AI-Router's to judge.
fn check_duration(engine: Option<&MusicEngine>, args: &Value) -> Result<(), Failure> {
    let Some(engine) = engine else { return Ok(()) };
    let (shortest, limit) = (music_shortest(engine), music_limit(engine));
    let range = || Failure::retryable(format!("duration は {shortest}〜{limit} の整数 (秒) で渡してください。"));
    match (engine.capabilities.length, args.get("duration").filter(|value| !value.is_null())) {
        (MusicLength::Lyrics, Some(_)) => Err(Failure::retryable("このエンジンは長さを歌詞と楽譜で決めるので、duration を受けません。duration を省いて呼び直してください (長くしたいなら歌詞の節を増やす)。")),
        (MusicLength::Duration, None) => Err(Failure::retryable(format!("このエンジンには長さ duration ({shortest}〜{limit} 秒) が要ります。"))),
        (_, Some(seconds)) => match seconds.as_u64() {
            Some(seconds) if (shortest..=limit).contains(&seconds) => Ok(()),
            _ => Err(range()),
        },
        _ => Ok(()),
    }
}

fn def_cover(offer: &Offer) -> ToolDef {
    let output = json!({
        "type": "string",
        "enum": ["audio", "both"],
        "description": "作るもの。既定は audio (音声のみ)。カバーの音声と ABC 楽譜の両方が要るときは both。",
    });
    // `transcribe_music` is named only where it is offered (YuE2-Turbo alone has none).
    let score_alone = if transcribes(offer.liveness.music_engine(MUSIC_GEN)) { "録音から楽譜だけが要るときは、このツールでなく transcribe_music を使います。" } else { "" };
    let description = format!("音声や動画の旋律を元に、歌詞とスタイルを入れ替えたカバーを作ります。既定では音声のみで、ABC 楽譜も要るときは output を both にします。{score_alone}作ったファイルは chat:<id> で返ります。");
    let mut properties = json!({"tags": {"type": "string"}, "lyrics": {"type": "string"}, "output": output});
    let qualities = music_qualities(cover_engine(offer.liveness));
    if let (false, Some(fields)) = (qualities.is_empty(), properties.as_object_mut()) {
        fields.insert("quality".to_string(), quality_property(qualities));
    }
    tool_def(COVER, &description, target_schema(properties, &["tags", "lyrics"]))
}

/// The engine a cover goes to: YuE2-Turbo's where AI-Router has one, else `music-gen`'s (`run`).
fn cover_engine(reach: &dyn ai_harness::Reachability) -> Option<&MusicEngine> {
    reach.music_engine(YUE2_TURBO).or_else(|| reach.music_engine(MUSIC_GEN))
}

/// Whether the engine of `music-gen` AI-Router said transcribes a recording into
/// a score without making a sound (issue #16: `cover` with `only_score`): it takes
/// a recording and makes scores. YuE2-Turbo has no such way (`only_score_not_supported`).
fn transcribes(engine: Option<&MusicEngine>) -> bool {
    engine.is_some_and(|engine| !engine.is_turbo() && engine.capabilities.audio_input && engine.capabilities.scores())
}

/// The plans a transcription may be asked for: the engine's, but `off` (a score
/// is what it makes). Not said: both.
fn transcription_plans(engine: Option<&MusicEngine>) -> Vec<MusicPlan> {
    let said = engine.map(|engine| engine.capabilities.plans.clone()).unwrap_or_else(|| vec![MusicPlan::Melody, MusicPlan::Full]);
    said.into_iter().filter(|plan| *plan != MusicPlan::Off).collect()
}

/// The forms a transcription may be written as (`format`): ABC, the protocol's own, with those the
/// engine of `music-gen` said besides it (`score_formats`, AI-Router v0.15.0,
/// music-chat-transcribe-formats-2026-12-14.md), in the protocol's order. Nothing said: none, and
/// `format` is not offered (ABC is what it writes).
fn transcription_formats(engine: Option<&MusicEngine>) -> Vec<ScoreFormat> {
    let said = engine.map(|engine| engine.capabilities.score_formats.as_slice()).unwrap_or_default();
    if said.is_empty() {
        return Vec::new();
    }
    ScoreFormat::ALL.into_iter().filter(|format| *format == ScoreFormat::Abc || said.contains(format)).collect()
}

/// The form a transcription is written in when the model names none: MIDI where the engine
/// writes it (the user's ask of 2026-12-15, chat-transcribe-default-midi-2026-12-15.md), else ABC.
fn default_transcription_format(formats: &[ScoreFormat]) -> ScoreFormat {
    if formats.contains(&ScoreFormat::Midi) { ScoreFormat::Midi } else { ScoreFormat::Abc }
}

/// What a form of a transcription writes, for `format`'s description.
fn score_format_words(format: ScoreFormat) -> &'static str {
    match format {
        ScoreFormat::Abc => "abc は ABC 楽譜 (score-1.abc、画面で譜面になる)",
        ScoreFormat::Json => "json は音符・拍・調・コード・構成の JSON (score-1.json)",
        ScoreFormat::Midi => "midi は MIDI (score-1.mid)",
        ScoreFormat::All => "all はその 3 つ全部",
    }
}

fn def_transcribe(offer: &Offer) -> ToolDef {
    let engine = offer.liveness.music_engine(MUSIC_GEN);
    let plans: Vec<&str> = transcription_plans(engine).into_iter().map(MusicPlan::as_str).collect();
    let mut properties = serde_json::Map::new();
    if !plans.is_empty() {
        let default = if plans.contains(&MusicPlan::Full.as_str()) { "省くと full。" } else { "省くとエンジンの既定。" };
        properties.insert("plan".to_string(), json!({"type": "string", "enum": plans, "description": format!("melody は旋律だけ (コード記号なし)、full は旋律とコード記号。{default}")}));
    }
    let formats = transcription_formats(engine);
    if !formats.is_empty() {
        let words: Vec<&str> = formats.iter().map(|format| score_format_words(*format)).collect();
        let names: Vec<&str> = formats.iter().map(|format| format.as_str()).collect();
        let default = default_transcription_format(&formats).as_str();
        properties.insert("format".to_string(), json!({"type": "string", "enum": names, "description": format!("楽譜の形。{}。省くと {default}。", words.join("、"))}));
    }
    // What SheetSage2 hears is a lead sheet: the model was found telling a "full transcription"
    // (chat-transcribe-music-lead-sheet-only-2026-12-14.md).
    let written = match default_transcription_format(&formats) {
        _ if formats.is_empty() => "ABC 楽譜 (score-1.abc) だけを作ります",
        ScoreFormat::Midi => "楽譜だけを作ります (既定は MIDI score-1.mid。format で ABC 楽譜・JSON も)",
        _ => "楽譜だけを作ります (既定は ABC 楽譜 score-1.abc。format で JSON・MIDI も)",
    };
    let description = format!(
        "音声や動画の曲を採譜して、{written}。音は作りません。譜になるのは歌の旋律と、歌の無いところの主な楽器の旋律 (2 声)、コード記号・調・構成・拍までで、ベース・伴奏の和音・ドラムなどのパートは譜になりません (パートごとの採譜はできません)。使うのは先頭の 10 分です。歌詞の文字起こしではありません (言葉が要るなら media_transcript)。作った楽譜は chat:<id> で返ります。"
    );
    tool_def(TRANSCRIBE, &description, target_schema(Value::Object(properties), &[]))
}

/// What a transcription asks AI-Router (`params` of a `cover`): a score alone,
/// with the plan the model gave, which must be one the engine takes. None given: `full`
/// (melody and chords, what a transcription made before) where the engine takes it, since a
/// recording's own default is `melody` since AI-Router v0.14.0 (YuE2's for covers,
/// music-chat-quality-2026-12-14.md); else the engine's own.
///
/// A `format` other than ABC is `score_format` (AI-Router v0.15.0), one the engine said
/// ([`transcription_formats`]); ABC is the protocol's own way and is not sent. None given:
/// [`default_transcription_format`] (MIDI where the engine writes it).
fn transcription_params(engine: Option<&MusicEngine>, args: &Value) -> Result<Value, Failure> {
    let mut params = json!({"only_score": true});
    let plans = transcription_plans(engine);
    match args.get("plan").filter(|plan| !plan.is_null()) {
        None if plans.contains(&MusicPlan::Full) => params["plan"] = json!(MusicPlan::Full.as_str()),
        None => {}
        Some(plan) => {
            let Some(plan) = plan.as_str().and_then(MusicPlan::parse).filter(|plan| plans.contains(plan)) else {
                let names: Vec<&str> = plans.iter().map(|plan| plan.as_str()).collect();
                return Err(Failure::retryable(format!("plan は {} のどれかを渡すか、省いてください。", names.join("・"))));
            };
            params["plan"] = json!(plan.as_str());
        }
    }
    let formats = transcription_formats(engine);
    match args.get("format").filter(|format| !format.is_null()) {
        None => match default_transcription_format(&formats) {
            ScoreFormat::Abc => {}
            format => params["score_format"] = json!(format.as_str()),
        },
        Some(format) => match format.as_str().and_then(ScoreFormat::parse) {
            Some(ScoreFormat::Abc) => {}
            Some(format) if formats.contains(&format) => params["score_format"] = json!(format.as_str()),
            _ if formats.is_empty() => return Err(Failure::retryable("このエンジンは ABC 楽譜だけを作ります。format を省いて呼び直してください。")),
            _ => {
                let names: Vec<&str> = formats.iter().map(|format| format.as_str()).collect();
                return Err(Failure::retryable(format!("format は {} のどれかを渡すか、省いてください。", names.join("・"))));
            }
        },
    }
    Ok(params)
}

fn def_3d(_: &Offer) -> ToolDef {
    tool_def(
        MESH,
        "画像 1 枚から 3D モデルを作り、ファイルを作ります。作ったファイルは chat:<id> で返ります。入力の画像は 1 枚で、物体が中央にあり、背景が単純なものがよく仕上がります。背景が透明な PNG なら背景の除去は要りません (remove_background を false にしてよい)。時間と GPU を使います。",
        target_schema(
            json!({
                "format": {"type": "string", "enum": ["glb", "obj"], "description": "出力の形式 (省略すると glb)。"},
                "mc_resolution": {"type": "integer", "minimum": 32, "maximum": 320, "description": "メッシュの細かさ (省略すると 256)。大きいほど細かく、時間とメモリを使う。"},
                "remove_background": {"type": "boolean", "description": "背景を取り除くか (省略すると true)。"},
            }),
            &[],
        ),
    )
}

fn def_video(_: &Offer) -> ToolDef {
    tool_def(
        VIDEO,
        "言葉 (と画像 1 枚) から、映像と音声のある動画を作り、ファイルを作ります。作るのに数分から十分以上かかり、その間 GPU を占有するので、実行の前に必ず利用者の確認があります (確認のあとに結果が届きます)。作ったファイルは chat:<id> で返ります。動画の重みのライセンス (MiniMax H3 Community License) による地域の制限と、公開するときの AI 生成の明示は、使う側の責任です。",
        object_schema(
            json!({
                "prompt": {"type": "string", "description": "作りたい動画の説明。"},
                "target": {"type": "string", "description": "動画の元にする画像の chat:<id> (省略すると、言葉だけから作る)。"},
                "steps": {"type": "integer", "enum": [4, 6], "description": "手順の数 (省略すると 4)。多いほどきれいで、時間がかかる。"},
                "frames": {"type": "integer", "enum": [56, 73, 90, 107, 124], "description": "コマ数。24 コマで 1 秒 (省略すると 56)。"},
                "res": {"type": "string", "enum": ["640x352", "704x384", "864x480", "1056x576", "1344x768"], "description": "大きさ (省略すると 864x480)。"},
                "seed": {"type": "integer", "minimum": 0, "description": "同じ動画を作り直すときの種 (省略可)。"},
            }),
            &["prompt"],
        ),
    )
}

fn def_speak(_: &Offer) -> ToolDef {
    tool_def(
        SPEAK,
        "文を声に出して読み、音声 (WAV) のファイルを作ります。text は 1 字から 1,000 字まで (長い文は文の切れ目で分けて何度か呼ぶ)。voice は声の id (`voicevox.<数>`・`coeiroink.<数>` など)。省略すると AI-Router の既定の声で読みます。声は 100 を超えることがあるのでここには載せません。id が分からなければ省略するか、利用者に聞いてください。使えない id は断られます。VOICEVOX・COEIROINK の声は、キャラクターごとの利用規約とクレジット表記を、使う側が守ってください。作ったファイルは chat:<id> で返ります。",
        object_schema(
            json!({
                "text": {"type": "string", "minLength": 1, "maxLength": 1000, "description": "読む文 (1 字から 1,000 字)。"},
                "voice": {"type": "string", "description": "声の id (例: voicevox.3)。省略すると AI-Router の既定の声。"},
                "speed": {"type": "number", "minimum": 0.5, "maximum": 2.0, "description": "話す速さ (省略すると 1.0)。"},
            }),
            &["text"],
        ),
    )
}

fn def_yt_info(_: &Offer) -> ToolDef {
    tool_def(YT_INFO, "動画のページ (YouTube など) のタイトル・投稿者・長さ・説明を調べます。url に公開の http/https の URL を渡します。", object_schema(json!({"url": {"type": "string"}}), &["url"]))
}

fn search_properties() -> Value {
    json!({
        "query": {"type": "string", "description": "検索語。"},
        "search_source": {"type": "string", "enum": super::ytdlp::SEARCH_PREFIXES, "description": "検索するサイト (省略すると ytsearch)。"},
    })
}

fn def_yt_search(_: &Offer) -> ToolDef {
    let mut properties = search_properties();
    if let Some(fields) = properties.as_object_mut() {
        fields.insert("limit".to_string(), json!({"type": "integer", "minimum": 1, "maximum": 20, "description": "件数 (1 から 20、省略すると 5)。"}));
    }
    tool_def(YT_SEARCH, "動画サイトの検索で、動画を探します。", object_schema(properties, &["query"]))
}

fn kind_property() -> Value {
    json!({"type": "string", "enum": ["video", "audio"], "description": "音声だけなら audio。省略すると video。"})
}

fn def_yt_download(_: &Offer) -> ToolDef {
    tool_def(
        YT_DOWNLOAD,
        "動画 (または音声だけ) をダウンロードして、ファイルを作ります。作ったファイルは chat:<id> で返ります。",
        object_schema(json!({"url": {"type": "string"}, "kind": kind_property()}), &["url"]),
    )
}

fn def_yt_download_search(_: &Offer) -> ToolDef {
    let mut properties = search_properties();
    if let Some(fields) = properties.as_object_mut() {
        fields.insert("kind".to_string(), kind_property());
    }
    tool_def(YT_DOWNLOAD_SEARCH, "動画サイトを検索し、最初に見つかった動画 (または音声だけ) をダウンロードして、ファイルを作ります。作ったファイルは chat:<id> で返ります。", object_schema(properties, &["query"]))
}

// ------------------------------------------------------------------ the table

/// The error of a tool whose AI-Router service the turn's AI-Router token may not
/// use now (a card made before, clicked after).
fn not_on_router(tool: &str) -> ToolError {
    ToolError::final_error(format!("{tool} は、この会話の AI-Router では今使えません"))
}

const WHISPER: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::Whisper), not_on_router);
const UPSCALER: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::Upscale), not_on_router);
const CUTTER: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::BackgroundRemoval), not_on_router);
const SEPARATION: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::Separation), not_on_router);
const IMAGE_GEN: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::ImageGen), not_on_router);
const SONGS: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::Music), not_on_router);
const MESHES: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::MeshGen), not_on_router);
/// TRELLIS.2 is offered only when AI-Router said what its engines take (`mesh-gen.trellis2`):
/// the pipelines and the texture sizes the tool's fields are made of.
const MESHES_HQ: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::MeshGen) && offer.liveness.mesh_engines().is_some_and(|mesh| mesh.trellis2.is_some()), not_on_router);
const VIDEOS: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::VideoGen), not_on_router);
const SPEECH: Switch = Switch::new(|offer| router_offers(offer, ServiceKind::Tts), not_on_router);

/// What a tool needs of the machine and of AI-Router besides the switch of its
/// row (which says AI-Router's service) and the policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Needs {
    /// AI-Router: the service it calls (what its row's switch asks of AI-Router),
    /// the engine (`music-gen`, `yue2-turbo`) when one makes it, and the token's
    /// jobs (`POST /v1/jobs`) when it runs as one, and whether the engine of
    /// `music-gen` must have said it makes a score of a recording ([`transcribes`]).
    Router { service: ServiceKind, engine: Option<&'static str>, jobs: bool, transcribes: bool },
    /// ffmpeg, run here as a confined converter.
    Ffmpeg,
    /// The child that makes the copy of a picture a model is shown.
    Pictures,
    /// yt-dlp, switched on by the operator (`[turns] yt_dlp`), run as a confined converter.
    YtDlp,
}

/// One of the server's own tools: its row for the loop, what it needs, and
/// whether it makes files (not offered to a holder with no room).
pub struct Tool {
    pub spec: ToolSpec,
    pub needs: Needs,
    pub makes_files: bool,
}

/// The server's own tools, in the order they are offered.
pub fn table() -> Vec<Tool> {
    use ToolClass::*;
    let read = |name, provider, switch: Switch, definition: fn(&Offer) -> ToolDef, args: &'static [&'static str]| ToolSpec { heavy: true, ..row(name, provider, Read, switch, definition, Detail::Args(args), Sources::Dropped) };
    let make = |name, provider, switch: Switch, definition: fn(&Offer) -> ToolDef, args: &'static [&'static str], job: ToolJob| ToolSpec {
        heavy: true,
        shown_whole: true,
        job: Some(job),
        ..row(name, provider, Bookkeeping, switch, definition, Detail::Args(args), Sources::Dropped)
    };
    // yt-dlp sends the model's URL or words to a site: the cards of `outbound_approval`.
    let outbound = |name, definition: fn(&Offer) -> ToolDef, args: &'static [&'static str]| ToolSpec {
        heavy: true,
        shown_whole: true,
        job: Some(ToolJob::YtDlp),
        ..row(name, P::Web, Outbound, Switch::ALWAYS, definition, Detail::Args(args), Sources::Dropped)
    };
    // A job that holds the GPU for up to ten minutes and more (a video) is a card every
    // time (`approval_of`), as yt-dlp's are: the call is `Outbound`, and what it starts is
    // a generation. A song or a 3D model of a few minutes is not (`approval_of`).
    let heavy = |name, provider, switch: Switch, definition: fn(&Offer) -> ToolDef, args: &'static [&'static str]| ToolSpec {
        heavy: true,
        shown_whole: true,
        job: Some(ToolJob::Generation),
        ..row(name, provider, Outbound, switch, definition, Detail::Args(args), Sources::Dropped)
    };
    let router = |service, engine, jobs| Needs::Router { service, engine, jobs, transcribes: false };
    // A tool given one of the conversation's files makes a file of it: a read of it.
    let reading = |spec: ToolSpec| ToolSpec { reads_args: &["target"], ..spec };
    vec![
        Tool { spec: read(TRANSCRIPT, P::Media, WHISPER, def_transcript, &["target"]), needs: router(ServiceKind::Whisper, None, false), makes_files: false },
        Tool { spec: read(VIEW, P::Media, Switch::ALWAYS, def_view, &["target"]), needs: Needs::Pictures, makes_files: false },
        Tool { spec: read(FRAMES, P::Media, Switch::ALWAYS, def_frames, &["target"]), needs: Needs::Ffmpeg, makes_files: true },
        Tool { spec: reading(make(CONVERT, P::Media, Switch::ALWAYS, def_convert, &["target", "format"], ToolJob::Conversion)), needs: Needs::Ffmpeg, makes_files: true },
        Tool { spec: reading(make(UPSCALE, P::Media, UPSCALER, def_upscale, &["target"], ToolJob::Upscale)), needs: router(ServiceKind::Upscale, None, true), makes_files: true },
        // The picture with its background taken away comes back in the answer: not a job.
        Tool { spec: reading(make(CUTOUT, P::Media, CUTTER, def_cutout, &["target"], ToolJob::Generation)), needs: router(ServiceKind::BackgroundRemoval, None, false), makes_files: true },
        Tool { spec: reading(make(SEPARATE, P::Media, SEPARATION, def_separate, &["target"], ToolJob::Separation)), needs: router(ServiceKind::Separation, None, true), makes_files: true },
        // The pictures come back in the answer: not a job.
        Tool { spec: make(IMAGE, P::Generate, IMAGE_GEN, def_image, &["prompt"], ToolJob::Generation), needs: router(ServiceKind::ImageGen, None, false), makes_files: true },
        Tool { spec: make(MUSIC, P::Generate, SONGS, def_music, &["tags"], ToolJob::Generation), needs: router(ServiceKind::Music, Some(MUSIC_GEN), true), makes_files: true },
        Tool { spec: make(MUSIC_TURBO, P::Generate, SONGS, def_music_turbo, &["tags"], ToolJob::Generation), needs: router(ServiceKind::Music, Some(YUE2_TURBO), true), makes_files: true },
        Tool { spec: make(MUSIC_ACE, P::Generate, SONGS, def_music_ace, &["tags"], ToolJob::Generation), needs: router(ServiceKind::Music, Some(ACE_STEP), true), makes_files: true },
        Tool { spec: reading(make(COVER, P::Generate, SONGS, def_cover, &["target", "tags"], ToolJob::Generation)), needs: router(ServiceKind::Music, None, true), makes_files: true },
        // A score alone, of a recording: a `cover` of `music-gen` with `only_score` (issue #16).
        Tool { spec: reading(make(TRANSCRIBE, P::Generate, SONGS, def_transcribe, &["target"], ToolJob::Generation)), needs: Needs::Router { service: ServiceKind::Music, engine: Some(MUSIC_GEN), jobs: true, transcribes: true }, makes_files: true },
        // The model and the video are jobs, one file each; the sound comes back in the answer.
        // Each 3D tool names its engine: with both in AI-Router's table, a job that names none goes to either.
        Tool { spec: reading(make(MESH, P::Generate, MESHES, def_3d, &["target"], ToolJob::Generation)), needs: router(ServiceKind::MeshGen, Some(TRIPOSR), true), makes_files: true },
        Tool { spec: reading(make(MESH_HQ, P::Generate, MESHES_HQ, def_3d_hq, &["target"], ToolJob::Generation)), needs: router(ServiceKind::MeshGen, Some(TRELLIS2), true), makes_files: true },
        Tool { spec: reading(heavy(VIDEO, P::Generate, VIDEOS, def_video, &["prompt"])), needs: router(ServiceKind::VideoGen, None, true), makes_files: true },
        Tool { spec: make(SPEAK, P::Generate, SPEECH, def_speak, &["text"], ToolJob::Generation), needs: router(ServiceKind::Tts, None, false), makes_files: true },
        Tool { spec: outbound(YT_INFO, def_yt_info, &["url"]), needs: Needs::YtDlp, makes_files: false },
        Tool { spec: outbound(YT_SEARCH, def_yt_search, &["query"]), needs: Needs::YtDlp, makes_files: false },
        Tool { spec: outbound(YT_DOWNLOAD, def_yt_download, &["url"]), needs: Needs::YtDlp, makes_files: true },
        Tool { spec: outbound(YT_DOWNLOAD_SEARCH, def_yt_download_search, &["query"]), needs: Needs::YtDlp, makes_files: true },
    ]
}

/// The rows of every tool of the server's own (`ToolIndex`), whatever a turn is
/// offered: a turn's `builtin` names them by these, and the policy keeps a call
/// from running.
pub fn specs() -> Vec<ToolSpec> {
    table().into_iter().map(|tool| tool.spec).collect()
}

/// Whether a tool `policy` lets a turn be offered calls one of AI-Router's
/// services: then what AI-Router said the turn's AI-Router token may use is read.
pub fn asks_router(policy: &ai_harness::tool_policy::ToolPolicy) -> bool {
    table().iter().any(|tool| matches!(tool.needs, Needs::Router { .. }) && policy.allows(tool.spec.provider.key(), tool.spec.name))
}

/// Whether a tool `policy` lets a turn be offered calls AI-Router's service
/// `kind` (`/v1/capabilities` says the services a token's tools call).
pub fn calls(policy: &ai_harness::tool_policy::ToolPolicy, kind: ServiceKind) -> bool {
    table().iter().any(|tool| matches!(tool.needs, Needs::Router { service, .. } if service == kind) && policy.allows(tool.spec.provider.key(), tool.spec.name))
}

/// Whether `name` is one of the server's own tools: a caller's tool may not take
/// the name, whether or not a turn offers it.
pub fn is_own(name: &str) -> bool {
    table().iter().any(|tool| tool.spec.name == name)
}

/// When a call of `name` is a card: a video holds the GPU for minutes to more than ten
/// (a card every time). A song and a 3D model are not: TRELLIS.2's (`generate_3d_hq`)
/// takes about a minute at its default and 4 to 5 at `1024_cascade` (and about 3 more
/// to load a cold engine), and the turn's stop ends it within half a minute (AI-Router's
/// trellis2.md), as a song's (github-issues-12-18-2026-11-30.md, B3). And yt-dlp sends the model's URL or words to a site, as `http_request` and
/// `web_search` do. A lookup or a search is a card
/// once the conversation has read something (what it read may be in the URL or
/// the words), a download is a card every time (ai-router-security-review-2026-11-01.md
/// RS-1). The other tools work on the conversation's own files and AI-Router's
/// services, held by the policy and the limits, and are not cards.
fn approval_of(name: &str) -> HostApproval {
    match name {
        VIDEO => HostApproval::Always,
        YT_INFO | YT_SEARCH => HostApproval::AfterRead,
        YT_DOWNLOAD | YT_DOWNLOAD_SEARCH => HostApproval::Always,
        _ => HostApproval::None,
    }
}

/// The function that makes the card of a call of `name`: one for each tool that
/// has a card (`approval_of`), each made the way every card is (`card::preview`).
fn card_of(name: &str) -> Option<fn(&HostToolCall) -> HostToolOutcome> {
    match name {
        YT_INFO | YT_SEARCH | YT_DOWNLOAD | YT_DOWNLOAD_SEARCH => Some(super::ytdlp::card),
        VIDEO => Some(super::video::card),
        _ => None,
    }
}

// ------------------------------------------------------------------ a turn's

/// The server's own tools, for one turn: its files, what the machine and AI-Router
/// offer it, and its settings (the policy the token and the request left).
pub struct ChatMedia {
    pub(super) turns: Arc<Turns>,
    pub(super) files: Arc<TurnFiles>,
    reach: Arc<ChatReach>,
    settings: Arc<TurnSettings>,
    progress: Option<tokio::sync::mpsc::Sender<Value>>,
}

/// Why a tool did not do what it was asked, and whether another try may.
pub struct Failure {
    pub message: String,
    pub retryable: bool,
}

impl Failure {
    pub fn retryable(message: impl Into<String>) -> Self {
        Self { message: message.into(), retryable: true }
    }

    pub fn fatal(message: impl Into<String>) -> Self {
        Self { message: message.into(), retryable: false }
    }

    fn router(failure: RouterFailure) -> Self {
        Self { message: failure.told(), retryable: failure.temporary }
    }

    fn kept(error: crate::ai_chat::turns::files::FileError) -> Self {
        Self::fatal(format!("作ったファイルを置けませんでした ({})", error.code()))
    }
}

/// What a tool did: what the model reads, the pictures it is shown, and the files
/// made (shown on the call's line).
pub struct Made {
    pub content: String,
    pub images: Vec<String>,
    pub kept: Vec<FileRecord>,
}

/// What was not put in the holder's files of what a tool made, and why (the tool's
/// own words, as a [`Failure`] has them).
pub struct Unplaced {
    pub count: usize,
    pub why: String,
}

/// What AI-Router says of a job that is done all the same, in the chat's own
/// words (`ai_contract`'s `warnings` are codes: `truncated`, `score_unreadable`).
/// A code that is not known is only counted: AI-Router's sentences are not passed on.
fn warning_words(warnings: &[String]) -> Vec<String> {
    let mut words = Vec::new();
    let mut unknown = 0;
    for code in warnings {
        match code.as_str() {
            "truncated" => words.push("注意: できたものが、エンジンの長さの上限で途中で切れています (曲なら、歌詞や長さを減らさないと全部は入りません)。".to_string()),
            "score_unreadable" => words.push("注意: 楽譜が読めなかったので、楽譜は付いていないか、開けません。音声はできています。".to_string()),
            _ => unknown += 1,
        }
    }
    if unknown > 0 {
        words.push(format!("注意: AI-Router は、作ったものについて、ほかに {unknown} 件の注意を付けました。"));
    }
    words
}

/// What the model is told of files that are on the user's screen already
/// (`generated` on the call's line: a picture drawn, a sound or a video played, any
/// other file kept to save). The answer's own words do not draw `chat:<id>`.
const ON_SCREEN: &str = "これらのファイルは、もう利用者の画面 (チャット欄) に出ています (画像は表示、音声と動画は再生、ほかはファイルとして保存できます)。見せるためにファイル提示のツール (present_files など) を呼んだり、作り直したりする必要はありません。答えの本文に chat:<id> を書いても画面には出ないので、書かなくて構いません。何を作ったかを、言葉で伝えてください。";

impl Made {
    pub(super) fn said(content: impl Into<String>) -> Self {
        Self { content: content.into(), images: Vec::new(), kept: Vec::new() }
    }

    /// The files made, as the model reads them, that they are on the screen, and
    /// what AI-Router said of what it made (a song cut at its limit), in the chat's
    /// words (`warning_words`): AI-Router's own sentences are not passed on (what a
    /// tool tells the model of AI-Router is its codes alone).
    pub(super) fn of_files(kept: Vec<FileRecord>, warnings: &[String]) -> Self {
        Self::of_files_and_lost(kept, warnings, None)
    }

    /// [`Self::of_files`], and the files that were not put in as well, when some
    /// were: a call that made files and kept some is not a failure (the model
    /// would make them again, and the ones kept are on the screen).
    pub(super) fn of_files_and_lost(kept: Vec<FileRecord>, warnings: &[String], lost: Option<Unplaced>) -> Self {
        let mut lines = vec!["作ったファイル:".to_string()];
        lines.extend(kept.iter().map(|record| format!("- {} ({}, {} bytes) {}", Value::from(record.name.as_str()), record.mime, record.bytes, reference(&record.id))));
        if let Some(lost) = lost {
            lines.push(format!("注意: ほかの {} 件は置けませんでした ({})。上のファイルはできています。足りない分が要るときだけ、その分を作ってください。", lost.count, lost.why));
        }
        lines.extend(warning_words(warnings));
        if !kept.is_empty() {
            lines.push(ON_SCREEN.to_string());
        }
        Self { content: lines.join("\n"), images: Vec::new(), kept }
    }
}

impl ChatMedia {
    pub fn new(turns: Arc<Turns>, files: Arc<TurnFiles>, reach: Arc<ChatReach>, settings: Arc<TurnSettings>) -> Self {
        Self { turns, files, reach, settings, progress: None }
    }

    pub fn with_progress(
        turns: Arc<Turns>,
        files: Arc<TurnFiles>,
        reach: Arc<ChatReach>,
        settings: Arc<TurnSettings>,
        progress: Option<tokio::sync::mpsc::Sender<Value>>,
    ) -> Self {
        Self { turns, files, reach, settings, progress }
    }

    pub(super) fn emit_progress(&self, call_id: &str, message: &str) {
        if let Some(tx) = &self.progress {
            let _ = tx.try_send(serde_json::json!({
                "type": "tool_progress",
                "call_id": call_id,
                "message": message,
            }));
        }
    }

    pub(super) fn progress_target<'a>(&'a self, call_id: &'a str) -> Option<(&'a tokio::sync::mpsc::Sender<Value>, &'a str)> {
        self.progress.as_ref().map(|tx| (tx, call_id))
    }

    /// What AI-Router last said its TRELLIS.2 engines take (`mesh-gen.trellis2`).
    pub(super) fn trellis2_engines(&self) -> Option<&ai_router_client::engines::Trellis2Engines> {
        self.reach.mesh.as_ref().and_then(|mesh| mesh.trellis2.as_ref())
    }

    /// What AI-Router last said a background removal takes (`background-removal`).
    pub(super) fn background_removal(&self) -> Option<&ai_router_client::engines::BackgroundRemovalEngines> {
        self.reach.background_removal.as_ref()
    }

    pub(super) fn router(&self) -> Result<&RouterSide, Failure> {
        self.reach.router.as_deref().ok_or_else(|| Failure::fatal("この会話には AI-Router がありません"))
    }

    /// Whether the machine and AI-Router have what `tool` needs, besides its switch.
    fn has(&self, tool: &Tool) -> bool {
        let needs = match tool.needs {
            Needs::Router { engine, jobs, transcribes: scores, .. } => {
                self.reach.router.as_ref().is_some_and(|router| engine.is_none_or(|engine| router.engine_answers(engine)) && (!jobs || router.runs_jobs()))
                    && (!scores || transcribes(self.reach.music_engine(MUSIC_GEN)))
            }
            // A program that reads what it is given, or fetches from anywhere, runs only
            // where it can be confined (`Turns::confines_children`).
            Needs::Ffmpeg => self.turns.confines_children,
            Needs::Pictures => self.turns.sees_pictures,
            Needs::YtDlp => self.turns.config.yt_dlp && self.turns.confines_children,
        };
        needs && (!tool.makes_files || self.files.room_for_one() > 0)
    }

    /// Why `tool` is not offered now and does not run: the switch of its row and
    /// the turn's policy (`ToolSpec::refusal`), then what it needs. None: it is.
    fn refusal(&self, tool: &Tool) -> Option<String> {
        let offer = Offer::new(&self.settings, self.reach.as_ref(), &[]);
        if let Some(refused) = tool.spec.refusal(&offer, true) {
            return Some(refused.message);
        }
        (!self.has(tool)).then(|| format!("{} は、この会話では今使えません", tool.spec.name))
    }

    /// The names of the tools a turn is offered, in the table's order.
    pub fn offered(&self) -> Vec<&'static str> {
        table().into_iter().filter(|tool| self.refusal(tool).is_none()).map(|tool| tool.spec.name).collect()
    }

    /// The app's id, whose media places a run takes (every user's runs together).
    pub(super) fn token(&self) -> &str {
        crate::ai_chat::turns::caller::APP_ID
    }

    /// The holder's file `target` names, of one of `kinds`.
    pub(super) fn input_of(&self, target: &str, kinds: &[Kind]) -> Result<(FileRecord, std::path::PathBuf), Failure> {
        let id = bare_id(target);
        if id.is_empty() {
            return Err(Failure::retryable("target に chat:<id> を渡してください"));
        }
        let shown = trim_text(id, 80);
        let (record, path) = self.files.input(id).ok_or_else(|| {
            let candidates = self.files.candidates(kinds);
            // The ids are long and copied by hand: what the model may take from is told, not guessed at.
            Failure::retryable(if candidates.is_empty() { format!("chat:{shown} が見つかりません") } else { format!("chat:{shown} が見つかりません。id は一文字も変えずに写してください。このツールに渡せる、新しい順のファイル:\n{}", candidates.join("\n")) })
        })?;
        if !kinds.contains(&record.kind) {
            return Err(Failure::fatal(format!("chat:{shown} は、このツールが扱う種類のファイルではありません")));
        }
        Ok((record, path))
    }

    /// A file the tool wrote into `scratch`, kept as the holder's.
    pub(super) async fn keep(&self, scratch: Scratch, name: &str, mime: &str, kind: Kind) -> Result<FileRecord, Failure> {
        self.files.keep(scratch, name, mime, kind).await.map_err(Failure::kept)
    }

    pub(super) fn scratch(&self) -> Result<Scratch, Failure> {
        self.files.scratch().map_err(|_| Failure::fatal("作業の置き場がありません"))
    }

    async fn transcript(&self, args: &Value) -> Result<Made, Failure> {
        let (record, path) = self.input_of(field_str(args, "target").unwrap_or_default(), &[Kind::Audio, Kind::Video])?;
        let router = self.router()?;
        let made = self.transcribe(router, &record, &path).await?;
        let clock = |seconds: f64| format!("{:02}:{:02}", seconds.max(0.0) as u64 / 60, seconds.max(0.0) as u64 % 60);
        let lines: Vec<String> = made.segments.iter().map(|part| format!("[{}] {}", clock(part.start), part.text.trim())).collect();
        let body = if lines.is_empty() { made.text.trim().to_string() } else { lines.join("\n") };
        Ok(Made::said(trim_text(&body, TRANSCRIPT_CHARS)))
    }

    /// The words of a recording, asked of AI-Router as the bytes of a recording
    /// (it keeps no file of the chat's): the sound of the file alone, cut as 16 kHz
    /// mono FLAC where ffmpeg may run (a film is not sent whole), the file as it is
    /// where it may not, and then only up to [`TRANSCRIPT_MAX_BYTES`].
    async fn transcribe(&self, router: &RouterSide, record: &FileRecord, path: &Path) -> Result<ai_router_client::services::Transcription, Failure> {
        let too_large = || Failure::fatal("音声が大きすぎて文字起こしできません");
        let (name, bytes) = if self.turns.confines_children {
            let scratch = self.scratch()?;
            {
                let _run = self.turns.media_run(self.token()).await;
                let after = ["-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000"].map(String::from);
                // The scratch is only a place to cut it: the holder's room is not what this is held to.
                run_ffmpeg(path, &[], &after, &["-f", "flac"], scratch.path(), TRANSCRIPT_MAX_BYTES, MediaJobClass::ConvertMedia).await?;
            }
            ("audio.flac", tokio::fs::read(scratch.path()).await.map_err(|_| Failure::fatal("音声を読めません"))?)
        } else {
            if record.bytes > TRANSCRIPT_MAX_BYTES {
                return Err(too_large());
            }
            (record.name.as_str(), tokio::fs::read(path).await.map_err(|_| Failure::fatal("音声を読めません"))?)
        };
        router.transcribe(name, bytes).await.map_err(Failure::router)
    }

    /// A picture, opened for the model: the copy the child makes of it, upright and
    /// no larger than a model is shown, never the bytes as they were sent (SC-25).
    async fn view(&self, args: &Value) -> Result<Made, Failure> {
        use base64::Engine;
        let target = field_str(args, "target").unwrap_or_default();
        let (record, _) = self.input_of(target, &[Kind::Image])?;
        let (_, bytes) = self.files.read_input(&record.id, VIEW_MAX_BYTES).await.map_err(|_| Failure::fatal("画像が大きすぎるか、読めません"))?;
        let copy = self.turns.pictures.copy_bytes(bytes, &record.mime).await.map_err(|_| Failure::retryable("画像を開けませんでした"))?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&copy.bytes);
        Ok(Made { content: format!("画像を開きました: {} ({}, {} bytes)", Value::from(record.name.as_str()), record.mime, record.bytes), images: vec![encoded], kept: Vec::new() })
    }

    async fn convert(&self, args: &Value) -> Result<Made, Failure> {
        let format = field_str(args, "format").unwrap_or_default().trim().to_ascii_lowercase();
        let Some(target) = conversion(&format) else {
            return Err(Failure::retryable(format!("形式は {} のどれかです", CONVERSIONS.iter().map(|conversion| conversion.name).collect::<Vec<_>>().join(", "))));
        };
        let kind = kind_made(target.made);
        let (record, path) = self.input_of(field_str(args, "target").unwrap_or_default(), &[Kind::Audio, Kind::Video, Kind::Image])?;
        // A picture ffmpeg does not read (JPEG XR, HEIF, a float DDS, …) is made
        // the whole PNG its high-quality view is made of first, as the explorer's
        // conversion does (browser-unreadable-images-hdr-2026-12-01.md).
        let decoded = match full_png_of(&record) {
            Some(extension) => {
                let decoded = self.scratch()?;
                let (from, to) = (path.clone(), decoded.path().to_path_buf());
                tokio::task::spawn_blocking(move || crate::services::photo_derivatives::write_full_png(&from, &extension, &to))
                    .await
                    .map_err(|_| Failure::fatal("画像を読めませんでした"))?
                    .map_err(|error| Failure::fatal(format!("画像を読めませんでした: {error}")))?;
                Some(decoded)
            }
            None => None,
        };
        let path = decoded.as_ref().map_or(path, |decoded| decoded.path().to_path_buf());
        let scratch = self.scratch()?;
        {
            let _run = self.turns.media_run(self.token()).await;
            run_ffmpeg(&path, &[], &conversion_args(kind), target.muxer, scratch.path(), scratch.cap(), if kind == Kind::Image { MediaJobClass::ConvertImage } else { MediaJobClass::ConvertMedia }).await?;
        }
        let stem = record.name.rsplit_once('.').map_or(record.name.as_str(), |(stem, _)| stem);
        let kept = self.keep(scratch, &format!("{stem}.{format}"), target.mime, kind).await?;
        Ok(Made::of_files(vec![kept], &[]))
    }

    /// Frames of a video at the times asked, as JPEG files of the holder's, and the
    /// same pictures for the model to be shown.
    async fn frames(&self, args: &Value) -> Result<Made, Failure> {
        let times: Vec<f64> = args.get("times").and_then(Value::as_array).map(|times| times.iter().filter_map(Value::as_f64).filter(|time| time.is_finite() && *time >= 0.0).collect()).unwrap_or_default();
        if times.is_empty() || times.len() > FRAMES_MAX {
            return Err(Failure::retryable(format!("times は 0 秒以上の時刻を 1 から {FRAMES_MAX} 個")));
        }
        let (_, path) = self.input_of(field_str(args, "target").unwrap_or_default(), &[Kind::Video])?;
        let _run = self.turns.media_run(self.token()).await;
        let total = times.len();
        let (mut lines, mut shown, mut kept) = (vec!["切り出したフレーム:".to_string()], Vec::new(), Vec::new());
        for time in times {
            match self.frame(&path, time).await {
                Ok((encoded, record)) => {
                    shown.push(encoded);
                    lines.push(format!("- {time:.1} 秒 ({} bytes) {}", record.bytes, reference(&record.id)));
                    kept.push(record);
                }
                // The frames cut are on the screen: told, not an error (the model would cut them again).
                Err(failure) if !kept.is_empty() => {
                    lines.push(format!("注意: ほかの {} 件は切り出せませんでした ({})。上のフレームはできています。", total - kept.len(), failure.message));
                    break;
                }
                Err(failure) => return Err(failure),
            }
        }
        lines.push(ON_SCREEN.to_string());
        Ok(Made { content: lines.join("\n"), images: shown, kept })
    }

    /// The frame of the video at `path` at `time` seconds: the picture the model is
    /// shown (base64) and the file of the holder's.
    async fn frame(&self, path: &Path, time: f64) -> Result<(String, FileRecord), Failure> {
        use base64::Engine;
        let scratch = self.scratch()?;
        let before = vec!["-ss".to_string(), format!("{time:.3}")];
        let after = vec!["-frames:v".to_string(), "1".to_string(), "-an".to_string(), "-sn".to_string(), "-dn".to_string(), "-vf".to_string(), format!("scale='min({FRAME_EDGE},iw)':-2")];
        run_ffmpeg(path, &before, &after, &["-f", "image2pipe", "-c:v", "mjpeg"], scratch.path(), scratch.cap(), MediaJobClass::ConvertMedia).await?;
        let bytes = tokio::fs::read(scratch.path()).await.map_err(|_| Failure::fatal("フレームを読めません"))?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let record = self.keep(scratch, &format!("frame-{time:.1}s.jpg"), "image/jpeg", Kind::Image).await?;
        Ok((encoded, record))
    }

    /// Pictures made from the prompt (`POST /v1/images/generations`), and from the
    /// conversation's picture `image` when there is one (`POST /v1/images/edits`, only
    /// an engine that takes an input picture: never made from the prompt alone in its
    /// place, github-issues-19-30-2026-12-04.md #25), kept as the holder's files.
    async fn pictures(&self, args: &Value, call_id: &str) -> Result<Made, Failure> {
        let prompt = field_str(args, "prompt").unwrap_or_default().trim().to_string();
        if prompt.is_empty() {
            return Err(Failure::retryable("prompt が要ります"));
        }
        let size = match field_str(args, "size").map(str::trim).filter(|size| !size.is_empty()) {
            None => None,
            Some(size) => Some(size.split_once(['x', 'X']).and_then(|(width, height)| Some((width.trim().parse::<u32>().ok()?, height.trim().parse::<u32>().ok()?))).ok_or_else(|| Failure::retryable("size は `幅x高さ` (例: 1024x1024) です"))?),
        };
        let mut request = ImageRequest::new(&prompt);
        request.count = args.get("n").and_then(Value::as_u64).unwrap_or(1).clamp(1, u64::from(PICTURES_MAX)) as u32;
        request.size = size;
        request.negative_prompt = field_str(args, "negative_prompt").map(str::trim).filter(|text| !text.is_empty());
        if let Some(target) = field_str(args, "image").map(str::trim).filter(|target| !target.is_empty()) {
            let (record, path) = self.input_of(target, &[Kind::Image])?;
            if record.bytes > PICTURE_INPUT_MAX_BYTES {
                return Err(Failure::fatal("元の画像が大きすぎます (64 MiB まで)"));
            }
            let bytes = tokio::fs::read(&path).await.map_err(|_| Failure::fatal("元の画像を読めません"))?;
            request.picture = Some(ai_router_client::services::Upload::bytes(&record.name, bytes));
            request.strength = match args.get("strength").filter(|value| !value.is_null()) {
                None => None,
                Some(value) => Some(value.as_f64().filter(|strength| *strength > 0.0 && *strength <= 1.0).ok_or_else(|| Failure::retryable("strength は 0 より大きく 1 以下の数です"))? as f32),
            };
        } else if args.get("strength").is_some_and(|value| !value.is_null()) {
            return Err(Failure::retryable("strength は image を渡すときだけ使えます"));
        }
        self.emit_progress(call_id, "画像生成中");
        let made = self.router()?.pictures(&request).await.map_err(|failure| match failure.code.as_str() {
            "image_input_not_supported" => Failure::fatal(
                "この画像生成の機械は、画像を元に作れません (文字の説明だけから作ります)。黙って文字の説明だけで作り直さず、画像を元にできないことを利用者に伝えてください",
            ),
            _ => Failure::router(failure),
        })?;
        let total = made.len();
        let mut kept = Vec::new();
        let mut lost = None;
        for (at, bytes) in made.iter().enumerate() {
            match self.files.keep_bytes(bytes, &format!("generated-{}.png", at + 1), "image/png", Kind::Image).await {
                Ok(record) => kept.push(record),
                // The pictures kept are on the screen: told, not an error (the model would make them again).
                Err(error) if !kept.is_empty() => {
                    lost = Some(Unplaced { count: total - kept.len(), why: Failure::kept(error).message });
                    break;
                }
                Err(error) => return Err(Failure::kept(error)),
            }
        }
        // What the model is shown of them, as of a picture the user gave: the copy the
        // child makes (the model sees what it made, and has no reason to make it again to
        // see it). A row that reads no picture is sent none (the loop's).
        let mut shown = Vec::new();
        if self.turns.sees_pictures {
            use base64::Engine;
            for bytes in made.iter().take(kept.len()) {
                if let Ok(copy) = self.turns.pictures.copy_bytes(bytes.clone(), "image/png").await {
                    shown.push(base64::engine::general_purpose::STANDARD.encode(&copy.bytes));
                }
            }
        }
        let mut made = Made::of_files_and_lost(kept, &[], lost);
        made.images = shown;
        Ok(made)
    }

    /// A job of AI-Router's (`POST /v1/jobs`), on the holder's file `target` when it
    /// takes one, waited for; what it made is taken into the holder's files and
    /// AI-Router's copies are removed.
    pub(super) async fn job(&self, kind: JobKind, target: Option<&str>, engine: Option<&str>, params: Value, inputs: &[Kind], call_id: &str) -> Result<Made, Failure> {
        self.job_filtered(kind, target, engine, params, inputs, OutputFilter::All, call_id).await
    }

    /// `engine`: the kind of engine as AI-Router's table names it (`music-gen`, `ace-step`), whose rows alone make it.
    async fn job_filtered(&self, kind: JobKind, target: Option<&str>, engine: Option<&str>, params: Value, inputs: &[Kind], filter: OutputFilter, call_id: &str) -> Result<Made, Failure> {
        let router = self.router()?;
        let input = match target {
            Some(target) => Some(self.input_of(target, inputs)?),
            None => None,
        };
        // The upscaler is given a PNG of the picture whatever its format (HEIF, JPEG
        // XR, a float DDS, which AI-Router does not read), as the explorer's upscale
        // gives it (`user_jobs::upscale`).
        let png = match (&input, kind) {
            (Some((record, path)), JobKind::Upscale) => {
                let png = self.scratch()?;
                let (from, name, to) = (path.clone(), record.name.clone(), png.path().to_path_buf());
                tokio::task::spawn_blocking(move || crate::services::user_jobs::upscale::write_png_for_router(&from, &name, &to))
                    .await
                    .map_err(|_| Failure::fatal("画像を読めませんでした"))?
                    .map_err(|error| Failure::fatal(format!("画像を読めませんでした: {error}")))?;
                Some(png)
            }
            _ => None,
        };
        let sent = match (&png, &input) {
            (Some(png), _) => Some(InputFile { path: png.path(), filename: "input.png", content_type: "image/png" }),
            (None, Some((record, path))) => Some(input_file(record, path)),
            (None, None) => None,
        };
        let mut request = JobRequest::new(kind);
        request.service = engine.map(str::to_string);
        request.params = params;
        let mut outputs = ChatOutputs::new(self, filter, self.progress_target(call_id));
        let done = router.run_job(request, sent, &mut outputs).await.map_err(Failure::router)?;
        let (kept, lost) = self.take_outputs(outputs).await?;
        Ok(Made::of_files_and_lost(kept, &done.warnings, lost))
    }

    /// The outputs of a job that is done, each already written into a file of the
    /// holder's as it came (held to the holder's room: [`ChatOutputs`]), now kept as
    /// the holder's. One that cannot be kept after others were is told as lost, not
    /// an error: the ones kept are the holder's and on the screen, and the job may
    /// have been minutes of the GPU.
    async fn take_outputs(&self, outputs: ChatOutputs<'_>) -> Result<(Vec<FileRecord>, Option<Unplaced>), Failure> {
        let (filter, seen) = (outputs.filter, outputs.seen);
        let selected = outputs.into_kept();
        if selected.is_empty() && seen > 0 {
            return Err(Failure::retryable(filter.empty_message()));
        }
        let total = selected.len();
        let mut kept = Vec::new();
        for (scratch, head) in selected {
            match self.keep(scratch, &head.name, &head.content_type, kind_of(&head.content_type)).await {
                Ok(record) => kept.push(record),
                Err(failure) if !kept.is_empty() => {
                    let count = total - kept.len();
                    return Ok((kept, Some(Unplaced { count, why: failure.message })));
                }
                Err(failure) => return Err(failure),
            }
        }
        Ok((kept, None))
    }

    async fn run(&self, tool: &Tool, args: &Value, call_id: &str) -> Result<Made, Failure> {
        let target = field_str(args, "target");
        let some = |keys: &[&str]| {
            let mut params = serde_json::Map::new();
            for key in keys {
                if let Some(value) = args.get(*key).filter(|value| !value.is_null()) {
                    params.insert(key.to_string(), value.clone());
                }
            }
            Value::Object(params)
        };
        let target = || target.ok_or_else(|| Failure::retryable("target に chat:<id> を渡してください"));
        match tool.spec.name {
            TRANSCRIPT => self.transcript(args).await,
            VIEW => self.view(args).await,
            FRAMES => self.frames(args).await,
            CONVERT => self.convert(args).await,
            IMAGE => self.pictures(args, call_id).await,
            UPSCALE => {
                let params = upscale_params(self.reach.upscale_models(), args)?;
                self.job(JobKind::Upscale, Some(target()?), None, params, &[Kind::Image], call_id).await
            }
            CUTOUT => self.remove_background(args).await,
            SEPARATE => {
                let params = separation_params(self.reach.separation_models(), args)?;
                self.job(JobKind::Separation, Some(target()?), None, params, &[Kind::Audio, Kind::Video], call_id).await
            }
            MUSIC => {
                check_duration(self.reach.music_engine(MUSIC_GEN), args)?;
                check_quality(self.reach.music_engine(MUSIC_GEN), args)?;
                let output = MusicOutput::parse(args)?;
                let mut params = some(&["tags", "lyrics", "duration", "quality"]);
                output.apply_params(&mut params, true);
                self.job_filtered(JobKind::Music, None, Some(MUSIC_GEN), params, &[], output.filter(), call_id).await
            }
            MUSIC_TURBO => {
                check_duration(self.reach.music_engine(YUE2_TURBO), args)?;
                let output = MusicOutput::parse(args)?;
                let mut params = some(&["tags", "lyrics", "duration", "candidates", "seed"]);
                output.apply_params(&mut params, false);
                self.job_filtered(JobKind::Music, None, Some(YUE2_TURBO), params, &[], output.filter(), call_id).await
            }
            // ACE-Step makes no score: no plan is sent (it would be refused), and the sound is what comes back.
            MUSIC_ACE => {
                check_duration(self.reach.music_engine(ACE_STEP), args)?;
                check_quality(self.reach.music_engine(ACE_STEP), args)?;
                self.job_filtered(JobKind::Music, None, Some(ACE_STEP), some(&["tags", "lyrics", "duration", "quality"]), &[], OutputFilter::AudioOnly, call_id).await
            }
            COVER => {
                let output = MusicOutput::parse(args)?;
                if output == MusicOutput::Score {
                    return Err(Failure::retryable(if transcribes(self.reach.music_engine(MUSIC_GEN)) {
                        "cover_music は楽譜だけを作りません。録音から楽譜だけが要るなら transcribe_music を、カバーの音声と楽譜の両方なら output に both を渡してください。"
                    } else {
                        "cover_music は楽譜だけを作りません。カバーの音声と楽譜の両方なら output に both を渡してください。"
                    }));
                }
                let engine = if self.router()?.engine_answers(YUE2_TURBO) { YUE2_TURBO } else { MUSIC_GEN };
                check_quality(self.reach.music_engine(engine), args)?;
                self.job_filtered(JobKind::Cover, Some(target()?), Some(engine), some(&["tags", "lyrics", "quality"]), &[Kind::Audio, Kind::Video], output.filter(), call_id).await
            }
            TRANSCRIBE => {
                // Always `music-gen`'s: YuE2-Turbo, which a cover would go to, makes no score alone.
                let params = transcription_params(self.reach.music_engine(MUSIC_GEN), args)?;
                self.job_filtered(JobKind::Cover, Some(target()?), Some(MUSIC_GEN), params, &[Kind::Audio, Kind::Video], OutputFilter::ScoreOnly, call_id).await
            }
            MESH => self.make_3d(args, call_id, Engine::Triposr).await,
            MESH_HQ => self.make_3d(args, call_id, Engine::Trellis2).await,
            VIDEO => self.make_video(args, call_id).await,
            SPEAK => self.speak(args).await,
            YT_INFO => self.yt_info(args).await,
            YT_SEARCH => self.yt_search(args).await,
            YT_DOWNLOAD => self.yt_download(args).await,
            YT_DOWNLOAD_SEARCH => self.yt_download_search(args).await,
            _ => Err(Failure::fatal("Unknown tool")),
        }
    }
}

/// What a job reads, as the request's input: the conversation's file, streamed
/// from the disk. A type AI-Router could not read as one is sent as bytes.
/// The extension of a picture of the conversation that ffmpeg does not read
/// (`media_types`' `full_png`: it is decoded first), or `None`.
fn full_png_of(record: &FileRecord) -> Option<String> {
    let extension = crate::common::media_types::extension_lower(&record.name)?;
    (record.kind == Kind::Image && crate::common::media_types::ext_info(&extension).is_some_and(|row| row.full_png)).then_some(extension)
}

pub(super) fn input_file<'a>(record: &'a FileRecord, path: &'a Path) -> InputFile<'a> {
    let plain = record.mime.contains('/') && record.mime.chars().all(|c| c.is_ascii_graphic());
    InputFile { path, filename: &record.name, content_type: if plain { &record.mime } else { "application/octet-stream" } }
}

/// Where a job's outputs go in a turn: each an output the filter lets in, written
/// as it comes into a file of the holder's room (`TurnFiles::scratch`), kept as the
/// holder's once the job is over (`ChatMedia::take_outputs`). A job that does not
/// end well drops them, with the files.
pub(super) struct ChatOutputs<'a> {
    media: &'a ChatMedia,
    filter: OutputFilter,
    progress: Option<(&'a tokio::sync::mpsc::Sender<Value>, &'a str)>,
    /// The outputs the job announced, the ones left out too.
    seen: usize,
    kept: Vec<(Scratch, OutputHead)>,
}

impl<'a> ChatOutputs<'a> {
    pub(super) fn new(media: &'a ChatMedia, filter: OutputFilter, progress: Option<(&'a tokio::sync::mpsc::Sender<Value>, &'a str)>) -> Self {
        Self { media, filter, progress, seen: 0, kept: Vec::new() }
    }

    /// What was written, with how each was announced.
    pub(super) fn into_kept(self) -> Vec<(Scratch, OutputHead)> {
        self.kept
    }
}

impl JobSink for ChatOutputs<'_> {
    fn progress(&mut self, update: &Progress) {
        if let Some((tx, call_id)) = self.progress {
            let _ = tx.try_send(super::services::job_progress_event(call_id, update));
        }
    }

    fn open(&mut self, head: &OutputHead) -> Result<Option<Place>, JobFault> {
        self.seen += 1;
        if !self.filter.allows(head) || self.kept.len() >= super::services::JOB_OUTPUTS_MAX {
            return Ok(None);
        }
        let scratch = self.media.scratch().map_err(|_| JobFault::Refused("no_room_to_write".to_string()))?;
        let file = rag_core::converter::create_output(scratch.path()).map_err(|_| JobFault::Disk)?;
        let place = Place { file, path: scratch.path().to_path_buf(), cap: scratch.cap(), shape: None };
        self.kept.push((scratch, head.clone()));
        Ok(Some(place))
    }
}

/// Which outputs of a job are kept: all, audio only, or the score only ([`is_score_output`]).
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum OutputFilter {
    All,
    AudioOnly,
    ScoreOnly,
}

impl OutputFilter {
    fn allows(self, output: &OutputHead) -> bool {
        match self {
            Self::All => true,
            Self::AudioOnly => !is_score_output(output),
            Self::ScoreOnly => is_score_output(output),
        }
    }

    fn empty_message(self) -> &'static str {
        match self {
            Self::ScoreOnly => "楽譜を作れませんでした",
            Self::AudioOnly => "音声を作れませんでした",
            Self::All => "ファイルを作れませんでした",
        }
    }
}

/// Whether an output of a song's job is its score: ABC, or the notes of a recording as JSON or
/// MIDI (`score-1.json`・`score-1.mid`, AI-Router v0.15.0, music-chat-transcribe-formats-2026-12-14.md),
/// by its name or its type. A song's job makes no other JSON, and its sound is not MIDI.
fn is_score_output(output: &OutputHead) -> bool {
    let name = output.name.to_ascii_lowercase();
    let mime = output.content_type.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
    [".abc", ".json", ".mid", ".midi"].iter().any(|ext| name.ends_with(ext)) || mime == "text/vnd.abc" || mime == "application/json" || is_midi(&mime)
}

/// Whether a type is MIDI's: `audio/*`, but notes, not a sound.
fn is_midi(mime: &str) -> bool {
    let mime = mime.split(';').next().unwrap_or_default().trim();
    ["audio/midi", "audio/x-midi", "audio/mid"].iter().any(|midi| mime.eq_ignore_ascii_case(midi))
}

/// Requested output mode for music generation: audio only by default, or score / both.
#[derive(Clone, Copy, PartialEq, Eq)]
enum MusicOutput {
    Audio,
    Score,
    Both,
}

impl MusicOutput {
    fn parse(args: &Value) -> Result<Self, Failure> {
        match args.get("output").and_then(Value::as_str).map(str::trim) {
            None | Some("audio") => Ok(Self::Audio),
            Some("score") => Ok(Self::Score),
            Some("both") => Ok(Self::Both),
            Some(_) => Err(Failure::retryable("output は audio・score・both のいずれかを指定してください")),
        }
    }

    fn filter(self) -> OutputFilter {
        match self {
            Self::Audio => OutputFilter::AudioOnly,
            Self::Score => OutputFilter::ScoreOnly,
            Self::Both => OutputFilter::All,
        }
    }

    fn apply_params(self, params: &mut Value, supports_only_score: bool) {
        let Some(map) = params.as_object_mut() else { return };
        match self {
            Self::Audio => {
                map.insert("plan".to_string(), json!("off"));
            }
            Self::Score => {
                if supports_only_score {
                    map.insert("only_score".to_string(), json!(true));
                } else {
                    map.insert("plan".to_string(), json!("full"));
                }
            }
            Self::Both => {
                map.insert("plan".to_string(), json!("full"));
            }
        }
    }
}

/// What a conversion to a file of `kind` keeps of its input: a sound from a video
/// is its sound track; a still from a video is its first frame.
fn conversion_args(kind: Kind) -> Vec<String> {
    match kind {
        Kind::Audio => ["-vn", "-sn", "-dn"].map(String::from).to_vec(),
        Kind::Image => ["-frames:v", "1", "-an", "-sn", "-dn"].map(String::from).to_vec(),
        _ => Vec::new(),
    }
}

/// One run of ffmpeg on `input` into the file at `dest` (`format`: its muxer), as
/// a converter: a user of its own and no network (the server runs as root), the
/// output a descriptor, and the input a descriptor read through the input guard of
/// the converters (`Converter::ffmpeg_input`: the demuxers that open no other file
/// or address, and the `fd` protocol alone), so a file that names another file
/// (a concat list, a playlist) reads nothing of it. It starts from `common::ffmpeg`
/// (the guard `ffmpeg::no_media_command_bypasses_the_input_guard` of rag-core) and
/// takes its place among the media programs of the machine (`Converter::run_media`:
/// `class`, as the thumbnails and the previews do) (ai-chat-move-back-c6-2026-11-20.md).
/// It is told to stop writing at `cap` (`-fs`), and killed if it writes past it
/// all the same; what reached the cap is cut, and refused.
pub async fn run_ffmpeg(input: &Path, before: &[String], after: &[String], format: &[&str], dest: &Path, cap: u64, class: MediaJobClass) -> Result<(), Failure> {
    let fail = |what: &str| {
        tracing::warn!(what, "ffmpeg did not make the file a tool asked for");
        Failure::retryable("変換に失敗しました")
    };
    let file = crate::common::converter::create_output(dest).map_err(|_| fail("create"))?;
    let mut command = crate::common::ffmpeg::ffmpeg();
    command.args(["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin"]);
    command.args(before);
    command.ffmpeg_input(input);
    command.args(after);
    command.args(["-fs".to_string(), cap.to_string()]);
    command.ffmpeg_output(&file, format);
    let watched = dest.to_path_buf();
    let ran = run_watched(command.run_media(FFMPEG_TIMEOUT, class), move || file_bytes(&watched) > cap).await;
    match ran {
        Ok(output) if output.status.success() => {}
        Err(Ended::PastItsRoom) => return Err(Failure::fatal("作ったファイルが大きすぎます")),
        Ok(_) => return Err(fail("exit")),
        Err(Ended::Run(_)) => return Err(fail("run")),
    }
    match file_bytes(dest) {
        0 => Err(fail("empty")),
        bytes if bytes >= cap => Err(Failure::fatal("作ったファイルが大きすぎます")),
        _ => Ok(()),
    }
}

/// The kind of a file by its type, as AI-Router said it. MIDI is a document: as a sound it would
/// be offered to a transcription, a cover or a transcript, which hear only sounds.
fn kind_of(mime: &str) -> Kind {
    if is_midi(mime) {
        return Kind::Document;
    }
    match mime.split('/').next().unwrap_or_default() {
        "image" => Kind::Image,
        "audio" => Kind::Audio,
        "video" => Kind::Video,
        "text" => Kind::Text,
        _ => Kind::Document,
    }
}

/// How large the file at `path` is now (0 when there is none).
pub fn file_bytes(path: &Path) -> u64 {
    std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
}

/// Why a watched run of a program did not end by itself.
#[derive(Debug)]
pub enum Ended {
    /// It did not start, was killed at its time, or wrote past what it may print.
    Run(crate::common::process::RunError),
    /// What it wrote passed its room: it was killed.
    PastItsRoom,
}

/// A run of a program (`run`: a converter's), with what it writes looked at every
/// [`WATCH_EVERY`]: when `over` says it is past its room, the run is dropped, which
/// kills the program and its group. The program is told its limits as well (ffmpeg's
/// `-fs`, yt-dlp's `--max-filesize`); this is what holds one that does not keep to
/// them, so the disk is not filled by a file that was made to.
pub async fn run_watched<F>(run: F, over: impl Fn() -> bool) -> Result<std::process::Output, Ended>
where
    F: std::future::Future<Output = Result<std::process::Output, crate::common::process::RunError>>,
{
    tokio::pin!(run);
    let mut ticks = tokio::time::interval(WATCH_EVERY);
    loop {
        tokio::select! {
            ran = &mut run => return ran.map_err(Ended::Run),
            _ = ticks.tick() => {
                if over() {
                    return Err(Ended::PastItsRoom);
                }
            }
        }
    }
}

#[async_trait::async_trait]
impl HostTools for ChatMedia {
    fn id(&self) -> &str {
        OWN
    }

    fn in_process(&self) -> bool {
        true
    }

    fn tools(&self) -> Vec<HostToolSpec> {
        let offer = Offer::new(&self.settings, self.reach.as_ref(), &[]);
        table()
            .into_iter()
            .filter(|tool| self.refusal(tool).is_none())
            .map(|tool| {
                let definition = (tool.spec.definition)(&offer);
                let approval = approval_of(tool.spec.name);
                HostToolSpec {
                    // What a call brings in is in the conversation: a read of the
                    // conversation's file, or what a site said of its videos.
                    reads: tool.spec.class == ToolClass::Read || matches!(tool.spec.name, YT_INFO | YT_SEARCH),
                    approval,
                    preview: approval != HostApproval::None,
                    ..HostToolSpec::new(definition.name, definition.description, definition.parameters)
                }
            })
            .collect()
    }

    async fn call(&self, call: HostToolCall) -> HostToolOutcome {
        let Some(tool) = table().into_iter().find(|tool| tool.spec.name == call.name) else {
            return HostToolOutcome::failed(format!("Unknown tool: {}", trim_text(&call.name, 64)), false);
        };
        // The switch, the policy and what it needs again, now: a tool the turn does
        // not offer, or no longer offers (a card clicked later), does not run.
        if let Some(refused) = self.refusal(&tool) {
            return HostToolOutcome::failed(refused, false);
        }
        if call.phase == HostPhase::Preview {
            return match card_of(tool.spec.name) {
                Some(card) => card(&call),
                None => HostToolOutcome::failed(format!("{} には確認のカードがありません", tool.spec.name), false),
            };
        }
        match self.run(&tool, &call.arguments, &call.call_id).await {
            Ok(made) => {
                let generated: Vec<Value> = made.kept.iter().map(|record| json!({"id": record.id, "name": record.name, "mime": record.mime, "size": record.bytes, "kind": record.kind.as_str()})).collect();
                let data = (!generated.is_empty()).then(|| json!({"generated": generated}));
                HostToolOutcome::Done { content: made.content, summary: None, sources: Vec::new(), images: made.images, data, files: Vec::new() }
            }
            Err(failure) => HostToolOutcome::failed(failure.message, failure.retryable),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_contract::ai_services::Family;
    use crate::common::converter::Converter;
    use crate::common::process::RunError;
    use std::time::Instant;

    /// A program that writes past its room is killed while it writes, though it
    /// would not stop by itself; one that runs past its time is killed at it.
    #[tokio::test]
    async fn a_program_is_held_to_its_room_and_its_time() {
        let dir = crate::ai_chat::turns::db::test_dir();
        let path = dir.join("out");
        let file = crate::common::converter::create_output(&path).unwrap();
        // bash: dash takes one digit of a descriptor's number.
        let mut writer = Converter::new("/bin/bash");
        let fd = writer.output(&file);
        writer.args(["-c".to_string(), format!("exec >&{fd}; while :; do printf 0123456789abcdef; done")]);
        let (started, watched) = (Instant::now(), path.clone());
        let ended = run_watched(writer.run(Duration::from_secs(60)), move || file_bytes(&watched) > 64 * 1024).await;
        assert!(matches!(ended, Err(Ended::PastItsRoom)), "{ended:?}");
        assert!(started.elapsed() < Duration::from_secs(10));
        let size = file_bytes(&path);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(file_bytes(&path), size, "it was killed, and writes no more");

        let mut sleeper = Converter::new("/bin/sh");
        sleeper.args(["-c", "sleep 30"]);
        let started = Instant::now();
        let ended = run_watched(sleeper.run(Duration::from_millis(300)), || false).await;
        assert!(matches!(ended, Err(Ended::Run(RunError::TimedOut(_)))), "{ended:?}");
        assert!(started.elapsed() < Duration::from_secs(10));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Whether the host has ffmpeg (the tests that run it say so when it has not).
    fn has_ffmpeg() -> bool {
        let found = std::process::Command::new("ffmpeg").arg("-version").output().is_ok_and(|output| output.status.success());
        if !found {
            crate::common::converter::skipped("ffmpeg is not on this host");
        }
        found
    }

    /// A conversation's file is read by ffmpeg through the converters' input guard
    /// (`Converter::ffmpeg_input`): a concat list that names a file beside it reads
    /// nothing of it, though the file itself converts.
    #[tokio::test]
    async fn ffmpeg_reads_a_file_through_the_input_guard() {
        if !has_ffmpeg() {
            return;
        }
        let (pool, blob, list) = crate::common::ffmpeg::concat_list_beside_a_blob();
        let wav: &[&str] = &["-f", "wav"];
        let whole = run_ffmpeg(&blob, &[], &conversion_args(Kind::Audio), wav, &pool.join("whole.wav"), 64 << 20, MediaJobClass::ConvertMedia).await;
        assert!(whole.is_ok(), "the file itself converts");
        let through = run_ffmpeg(&list, &[], &conversion_args(Kind::Audio), wav, &pool.join("through.wav"), 64 << 20, MediaJobClass::ConvertMedia).await;
        assert!(through.is_err(), "the list was read through to the file it names");
        assert_eq!(file_bytes(&pool.join("through.wav")), 0, "nothing of the file it names was written");
        std::fs::remove_dir_all(pool).unwrap();
    }

    /// Every format a conversion makes is written by `run_ffmpeg` through a
    /// descriptor, by the muxer of its row of the foundations' table
    /// (`CONVERSIONS`, the copy of AI-Router's `output_format_args`, whose own
    /// test of the same name the foundations keep too), with what the tool keeps of
    /// its input, and reads back as a file.
    #[tokio::test]
    async fn every_conversion_target_is_written_through_a_descriptor() {
        if !has_ffmpeg() {
            return;
        }
        let dir = crate::ai_chat::turns::db::test_dir();
        let source = dir.join("source.mp4");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y"])
            .args(["-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=1"])
            .args(["-f", "lavfi", "-i", "sine=duration=1"])
            .args(["-c:v", "mpeg4", "-c:a", "aac", "-f", "mp4"])
            .arg(&source)
            .status()
            .unwrap();
        assert!(made.success());
        for row in CONVERSIONS {
            let name = row.name;
            let target = dir.join(format!("out.{name}"));
            run_ffmpeg(&source, &[], &conversion_args(kind_made(row.made)), row.muxer, &target, 64 << 20, MediaJobClass::ConvertMedia).await.unwrap_or_else(|failure| panic!("{name}: {}", failure.message));
            let probed = std::process::Command::new("ffprobe").args(["-v", "error", "-show_entries", "format=format_name", "-of", "csv=p=0"]).arg(&target).output().unwrap();
            assert!(probed.status.success() && !String::from_utf8_lossy(&probed.stdout).trim().is_empty(), "{name}: {}", String::from_utf8_lossy(&probed.stderr));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Every tool of the server's own is a built-in tool of a provider of its own
    /// kind, and heavy; one that makes files says the job of its line; a
    /// tool given the conversation's file counts it as read; the cards are yt-dlp's and the video's.
    #[test]
    fn the_table_says_what_each_tool_is() {
        let tools = table();
        assert_eq!(tools.len(), 21);
        for tool in &tools {
            let spec = &tool.spec;
            assert!(spec.heavy, "{}", spec.name);
            assert!(ai_harness::Tool::named(spec.name).is_none(), "{} is not the harness's", spec.name);
            let takes_a_file = (spec.definition)(&Offer::new(&TurnSettings::default(), &ai_harness::testing::AllUp::default(), &[])).parameters["properties"].get("target").is_some();
            assert_eq!(takes_a_file, spec.class == ToolClass::Read || !spec.reads_args.is_empty(), "{}: a file it is given is read", spec.name);
            assert_eq!(approval_of(spec.name) != HostApproval::None, spec.class == ToolClass::Outbound, "{}", spec.name);
            assert_eq!(card_of(spec.name).is_some(), approval_of(spec.name) != HostApproval::None, "{}: a tool with a card has the function that makes it", spec.name);
            assert_eq!(spec.job.is_some(), spec.class != ToolClass::Read, "{}", spec.name);
        }
        assert!(is_own("media_transcript") && is_own("yt_dlp_download_search") && !is_own("web_search"));
    }

    /// The service a tool of AI-Router's is said to call (`Needs::Router`, which
    /// `/v1/capabilities` lists) is the one its row's switch asks AI-Router of.
    #[test]
    fn a_tool_calls_the_service_its_switch_asks_for() {
        struct Only(ServiceKind);
        impl ai_harness::Reachability for Only {
            fn deployment(&self) -> &dyn ai_harness::Deployment {
                static MACHINE: std::sync::OnceLock<ai_harness::FixedDeployment> = std::sync::OnceLock::new();
                MACHINE.get_or_init(Default::default)
            }
            fn router_service(&self, kind: ServiceKind) -> Option<bool> {
                Some(kind == self.0)
            }
            fn mesh_engines(&self) -> Option<&ai_router_client::engines::MeshEngines> {
                static SAID: std::sync::OnceLock<ai_router_client::engines::MeshEngines> = std::sync::OnceLock::new();
                (self.0 == ServiceKind::MeshGen).then(|| SAID.get_or_init(|| ai_router_client::engines::MeshEngines { trellis2: Some(Default::default()), ..Default::default() }))
            }
        }
        let settings = TurnSettings::default();
        for tool in table() {
            let Needs::Router { service, .. } = tool.needs else { continue };
            for kind in ServiceKind::ALL {
                let only = Only(kind);
                assert_eq!(tool.spec.switch.on(&Offer::new(&settings, &only, &[])), kind == service, "{} and {kind:?}", tool.spec.name);
            }
        }
    }

    /// A machine whose AI-Router says `mesh-gen` is up, and what it said of the mesh engines.
    struct Meshes(Option<ai_router_client::engines::MeshEngines>);
    impl ai_harness::Reachability for Meshes {
        fn deployment(&self) -> &dyn ai_harness::Deployment {
            static MACHINE: std::sync::OnceLock<ai_harness::FixedDeployment> = std::sync::OnceLock::new();
            MACHINE.get_or_init(Default::default)
        }
        fn router_service(&self, kind: ServiceKind) -> Option<bool> {
            Some(kind == ServiceKind::MeshGen)
        }
        fn mesh_engines(&self) -> Option<&ai_router_client::engines::MeshEngines> {
            self.0.as_ref()
        }
    }

    /// Each 3D tool names its engine, is offered only while a row of it answers
    /// (`Needs::Router`'s engine), and TRELLIS.2's only once AI-Router said what its
    /// engines take; its fields are what was said (issue #18).
    #[test]
    fn each_3d_tool_names_its_engine_and_trellis2_is_described_by_what_was_said() {
        let row = |name: &str| table().into_iter().find(|tool| tool.spec.name == name).unwrap();
        assert!(matches!(row(MESH).needs, Needs::Router { service: ServiceKind::MeshGen, engine: Some("triposr"), jobs: true, .. }));
        assert!(matches!(row(MESH_HQ).needs, Needs::Router { service: ServiceKind::MeshGen, engine: Some("trellis2"), jobs: true, .. }));
        assert_eq!(approval_of(MESH_HQ), HostApproval::None, "a few minutes, stopped with the turn: no card (B3)");
        let settings = TurnSettings::default();
        let trellis2 = ai_router_client::engines::Trellis2Engines {
            formats: vec!["glb".to_string()],
            pipelines: vec!["512".to_string(), "1024_cascade".to_string()],
            texture_sizes: vec![1024, 2048],
            ..Default::default()
        };
        let said = Meshes(Some(ai_router_client::engines::MeshEngines { trellis2: Some(trellis2), ..Default::default() }));
        let triposr_only = Meshes(Some(ai_router_client::engines::MeshEngines { formats: vec!["glb".to_string()], min_mc_resolution: 32, max_mc_resolution: 320, trellis2: None }));
        for (reach, offered) in [(&said, true), (&triposr_only, false), (&Meshes(None), false)] {
            let offer = Offer::new(&settings, reach, &[]);
            assert_eq!(row(MESH_HQ).spec.switch.on(&offer), offered, "{:?}", reach.0);
            assert!(row(MESH).spec.switch.on(&offer), "TripoSR's switch asks only for the service");
        }
        let parameters = def_3d_hq(&Offer::new(&settings, &said, &[])).parameters;
        assert_eq!(parameters["properties"]["format"]["enum"], json!(["glb"]));
        assert_eq!(parameters["properties"]["pipeline"]["enum"], json!(["512", "1024_cascade"]));
        assert_eq!(parameters["properties"]["texture_size"]["enum"], json!([1024, 2048]));
        assert_eq!(parameters["properties"]["seed"]["maximum"], json!(2_147_483_647u64));
        assert_eq!(parameters["required"], json!(["target"]));
        assert!(parameters["properties"].get("mc_resolution").is_none());
    }

    /// A machine whose AI-Router said these upscale models.
    struct Upscalers(Vec<ai_router_client::engines::UpscaleModel>);
    impl ai_harness::Reachability for Upscalers {
        fn deployment(&self) -> &dyn ai_harness::Deployment {
            static MACHINE: std::sync::OnceLock<ai_harness::FixedDeployment> = std::sync::OnceLock::new();
            MACHINE.get_or_init(Default::default)
        }
        fn upscale_models(&self) -> &[ai_router_client::engines::UpscaleModel] {
            &self.0
        }
    }

    /// `image_upscale` names the models AI-Router said, their scale and words, and
    /// sends the one asked for, held to them (chat-http-image-context-separation-2026-11-30.md, U1).
    #[test]
    fn an_upscale_names_the_models_ai_router_said_and_sends_the_one_asked_for() {
        let model = |id: &str, scale: u32, label: &str| ai_router_client::engines::UpscaleModel { id: id.to_string(), scale, label: label.to_string(), description: String::new() };
        let models = vec![model("realesrgan-x4plus", 4, "写真"), model("realesrgan-x4plus-anime", 4, "イラスト")];
        let settings = TurnSettings::default();
        let definition = def_upscale(&Offer::new(&settings, &Upscalers(models.clone()), &[]));
        assert_eq!(definition.parameters["properties"]["upscale_model"]["enum"], json!(["realesrgan-x4plus", "realesrgan-x4plus-anime"]));
        assert!(definition.description.contains("realesrgan-x4plus-anime (4 倍、イラスト)") && definition.description.contains("省略すると realesrgan-x4plus"), "{}", definition.description);
        assert!(def_upscale(&Offer::new(&settings, &Upscalers(Vec::new()), &[])).parameters["properties"]["upscale_model"].get("enum").is_none());
        assert_eq!(upscale_params(&models, &json!({"target": "chat:a"})).ok(), Some(json!({})), "AI-Router's default");
        assert_eq!(upscale_params(&models, &json!({"upscale_model": " realesrgan-x4plus-anime "})).ok(), Some(json!({"upscale_model": "realesrgan-x4plus-anime"})));
        for bad in [json!({"upscale_model": "waifu"}), json!({"upscale_model": 2}), json!({"upscale_model": ""})] {
            assert!(upscale_params(&models, &bad).err().is_some_and(|failure| failure.retryable), "{bad}");
        }
        assert_eq!(upscale_params(&[], &json!({"upscale_model": "x"})).ok(), Some(json!({"upscale_model": "x"})), "nothing said: AI-Router judges");
    }

    /// A machine whose AI-Router said these separation models.
    struct Separators(Vec<ai_contract::engine::SeparationModel>);
    impl ai_harness::Reachability for Separators {
        fn deployment(&self) -> &dyn ai_harness::Deployment {
            static MACHINE: std::sync::OnceLock<ai_harness::FixedDeployment> = std::sync::OnceLock::new();
            MACHINE.get_or_init(Default::default)
        }
        fn separation_models(&self) -> &[ai_contract::engine::SeparationModel] {
            &self.0
        }
    }

    fn separators() -> Vec<ai_contract::engine::SeparationModel> {
        let model = |id: &str, stems: &[&str]| ai_contract::engine::SeparationModel { id: id.to_string(), label: None, stems: stems.iter().map(|stem| stem.to_string()).collect() };
        vec![model("UVR-MDX-NET-Inst_HQ_3", &["vocals", "instrumental"]), model("htdemucs", &["vocals", "drums", "bass", "other"]), model("htdemucs_6s", &["vocals", "drums", "bass", "guitar", "piano", "other"])]
    }

    /// `separate_audio` names the models AI-Router said and what each makes, and
    /// sends the model it was asked for: before, it sent the stems alone, so every
    /// separation was the first model's vocals and instrumental
    /// (chat-http-image-context-separation-2026-11-30.md, S1).
    #[test]
    fn a_separation_names_the_models_ai_router_said_and_sends_the_one_asked_for() {
        let settings = TurnSettings::default();
        let said = Separators(separators());
        let definition = def_separate(&Offer::new(&settings, &said, &[]));
        let parameters = &definition.parameters["properties"];
        assert_eq!(parameters["separation_model"]["enum"], json!(["UVR-MDX-NET-Inst_HQ_3", "htdemucs", "htdemucs_6s"]));
        assert_eq!(parameters["stems"]["items"]["enum"], json!(["bass", "drums", "guitar", "instrumental", "other", "piano", "vocals"]));
        assert!(definition.description.contains("htdemucs (vocals・drums・bass・other)") && definition.description.contains("省略すると UVR-MDX-NET-Inst_HQ_3"), "{}", definition.description);
        // Nothing said: the fields without the lists.
        let unsaid = def_separate(&Offer::new(&settings, &Separators(Vec::new()), &[]));
        assert!(unsaid.parameters["properties"]["separation_model"].get("enum").is_none());

        let models = separators();
        let ok = |args: Value| separation_params(&models, &args).unwrap_or_else(|failure| panic!("{args}: {}", failure.message));
        assert_eq!(ok(json!({"target": "chat:a"})), json!({}), "AI-Router's default model and all its stems");
        assert_eq!(ok(json!({"separation_model": "htdemucs", "stems": ["drums", " bass "]})), json!({"separation_model": "htdemucs", "stems": ["drums", "bass"]}));
        assert_eq!(ok(json!({"stems": ["vocals"]})), json!({"stems": ["vocals"]}), "the default model makes vocals");
        let refused = separation_params(&models, &json!({"stems": ["drums"]})).err().unwrap();
        assert!(refused.retryable && refused.message.contains("htdemucs・htdemucs_6s"), "the model is told which models make drums: {}", refused.message);
        for bad in [json!({"separation_model": "nope"}), json!({"separation_model": 3}), json!({"separation_model": "htdemucs", "stems": ["piano"]}), json!({"stems": "vocals"}), json!({"stems": [1]})] {
            assert!(separation_params(&models, &bad).err().is_some_and(|failure| failure.retryable), "{bad}");
        }
        // Nothing said of the models: the fields as given, for AI-Router to judge.
        assert_eq!(separation_params(&[], &json!({"separation_model": "x", "stems": ["y"]})).ok(), Some(json!({"separation_model": "x", "stems": ["y"]})));
    }

    /// A machine whose AI-Router said one music engine.
    struct Says(MusicEngine);
    impl ai_harness::Reachability for Says {
        fn deployment(&self) -> &dyn ai_harness::Deployment {
            static MACHINE: std::sync::OnceLock<ai_harness::FixedDeployment> = std::sync::OnceLock::new();
            MACHINE.get_or_init(Default::default)
        }
        fn music_engine(&self, service: &str) -> Option<&MusicEngine> {
            (service == self.0.service).then_some(&self.0)
        }
    }

    /// An engine of the kind AI-Router's table names after `family` (`music-gen`, `yue2-turbo`).
    fn engine(family: Family, length: MusicLength, max_seconds: u32, limit_seconds: u32) -> MusicEngine {
        let capabilities = ai_contract::music::MusicCapabilities { length, max_seconds, ..ai_contract::music::MusicCapabilities::yue2_turbo() };
        let service = match family {
            Family::Yue2Turbo => YUE2_TURBO,
            _ => MUSIC_GEN,
        };
        MusicEngine { service: service.to_string(), family, capabilities, limit_seconds }
    }

    /// ACE-Step as its server says itself: seconds make the length, 10 at the fewest, no score.
    fn ace_step(limit_seconds: u32) -> MusicEngine {
        let capabilities = ai_contract::music::MusicCapabilities {
            length: MusicLength::Duration,
            max_seconds: 240,
            min_seconds: 10,
            score: None,
            plans: Vec::new(),
            instrumental: true,
            audio_input: false,
            qualities: Vec::new(),
            score_formats: Vec::new(),
        };
        MusicEngine { service: ACE_STEP.to_string(), family: Family::MusicGen, capabilities, limit_seconds }
    }

    /// ACE-Step's tool (ace-step-music-tool-2026-12-12.md): a song of the kind `ace-step` alone, its
    /// `duration` required within its own fewest seconds, and no score offered.
    #[test]
    fn the_ace_step_tool_asks_for_seconds_and_offers_no_score() {
        let settings = TurnSettings::default();
        let reach = Says(ace_step(120));
        let parameters = def_music_ace(&Offer::new(&settings, &reach, &[])).parameters;
        assert_eq!(parameters["properties"]["duration"]["minimum"], json!(10));
        assert_eq!(parameters["properties"]["duration"]["maximum"], json!(120), "the row's limit, below the engine's");
        assert_eq!(parameters["required"], json!(["tags", "duration"]));
        assert!(parameters["properties"].get("output").is_none(), "no score: {parameters}");
        // Another kind's engine is not ACE-Step's: nothing said, nothing described.
        let other = Says(engine(Family::MusicGen, MusicLength::Duration, 60, 60));
        assert!(def_music_ace(&Offer::new(&settings, &other, &[])).parameters["properties"].get("duration").is_none());
        let ace = ace_step(120);
        assert!(check_duration(Some(&ace), &json!({"duration": 9})).err().is_some_and(|failure| failure.retryable));
        assert!(check_duration(Some(&ace), &json!({"duration": 10})).is_ok());
        assert!(check_duration(Some(&ace), &json!({})).err().is_some_and(|failure| failure.message.contains("10〜120")));
        let tool = table().into_iter().find(|tool| tool.spec.name == MUSIC_ACE).expect("the tool is in the table");
        assert!(matches!(tool.needs, Needs::Router { service: ServiceKind::Music, engine: Some("ace-step"), jobs: true, .. }), "offered only where AI-Router has an ace-step row");
        assert!(tool.makes_files);
    }

    /// `quality` is offered where the engine AI-Router said the steps it takes (`qualities`,
    /// music-chat-quality-2026-12-14.md), as those steps; a step it did not say is the model's to
    /// mend; where it said none, or a cover goes to YuE2-Turbo, it is not offered.
    #[test]
    fn a_song_tool_offers_the_qualities_its_engine_says() {
        let settings = TurnSettings::default();
        let schema = |reach: &dyn ai_harness::Reachability, definition: fn(&Offer) -> ToolDef| definition(&Offer::new(&settings, reach, &[])).parameters;
        let mut yue2 = engine(Family::MusicGen, MusicLength::Capped, 300, 300);
        assert!(schema(&Says(yue2.clone()), def_music)["properties"].get("quality").is_none(), "said none, offered none");
        assert!(check_quality(Some(&yue2), &json!({"quality": "high"})).err().is_some_and(|failure| failure.retryable));
        yue2.capabilities.qualities = vec![ai_contract::music::MusicQuality::Draft, ai_contract::music::MusicQuality::High];
        let parameters = schema(&Says(yue2.clone()), def_music);
        assert_eq!(parameters["properties"]["quality"]["enum"], json!(["draft", "high"]));
        assert_eq!(parameters["required"], json!(["tags"]), "never required");
        assert!(check_quality(Some(&yue2), &json!({"quality": "high"})).is_ok());
        assert!(check_quality(Some(&yue2), &json!({})).is_ok() && check_quality(Some(&yue2), &json!({"quality": null})).is_ok());
        assert!(check_quality(Some(&yue2), &json!({"quality": "standard"})).err().is_some_and(|failure| failure.message.contains("draft・high")));
        assert_eq!(schema(&Says(yue2.clone()), def_cover)["properties"]["quality"]["enum"], json!(["draft", "high"]), "a cover of music-gen's");
        let mut turbo = engine(Family::Yue2Turbo, MusicLength::Lyrics, 360, 360);
        assert!(schema(&Says(turbo.clone()), def_music_turbo)["properties"].get("quality").is_none());
        assert!(schema(&Says(turbo.clone()), def_cover)["properties"].get("quality").is_none(), "a cover of YuE2-Turbo's");
        turbo.capabilities.qualities = Vec::new();
        assert!(check_quality(Some(&turbo), &json!({"quality": "draft"})).err().is_some_and(|failure| failure.message.contains("省いて")));
        let mut ace = ace_step(120);
        ace.capabilities.qualities = vec![ai_contract::music::MusicQuality::Standard];
        assert_eq!(schema(&Says(ace), def_music_ace)["properties"]["quality"]["enum"], json!(["standard"]));
        assert!(schema(&ai_harness::testing::AllUp::default(), def_music)["properties"].get("quality").is_none(), "not said is not offered");
    }

    /// `duration` is what the engine AI-Router said takes (music-duration-cap-2026-11-22.md):
    /// required within its seconds where they make the length, may be given where
    /// they stop it, and not offered where the lyrics make it or nothing was said.
    #[test]
    fn a_song_tool_describes_duration_as_its_engine_takes_it() {
        let settings = TurnSettings::default();
        let schema = |reach: &dyn ai_harness::Reachability, definition: fn(&Offer) -> ToolDef| definition(&Offer::new(&settings, reach, &[])).parameters;
        let capped = Says(engine(Family::MusicGen, MusicLength::Capped, 300, 120));
        let parameters = schema(&capped, def_music);
        assert_eq!(parameters["properties"]["duration"]["maximum"], 120, "the rows' longest, not the engine's");
        assert_eq!(parameters["properties"]["duration"]["minimum"], 5);
        assert_eq!(parameters["required"], json!(["tags"]));
        assert!(parameters["properties"]["duration"]["description"].as_str().is_some_and(|words| words.contains("最長 (300 秒)")), "left out, the engine's own longest");
        let timed = Says(engine(Family::MusicGen, MusicLength::Duration, 60, 120));
        let parameters = schema(&timed, def_music);
        assert_eq!(parameters["properties"]["duration"]["maximum"], 60, "the engine's longest, under the rows'");
        assert_eq!(parameters["required"], json!(["tags", "duration"]));
        let turbo = Says(engine(Family::Yue2Turbo, MusicLength::Lyrics, 360, 120));
        let definition = def_music_turbo(&Offer::new(&settings, &turbo, &[]));
        assert!(definition.parameters["properties"].get("duration").is_none());
        assert!(definition.parameters["properties"].get("candidates").is_some() && definition.parameters["properties"].get("seed").is_some());
        assert!(definition.description.contains("歌詞"), "{}", definition.description);
        let unsaid = ai_harness::testing::AllUp::default();
        assert!(schema(&unsaid, def_music)["properties"].get("duration").is_none(), "not said is not offered");
        assert!(schema(&capped, def_music_turbo)["properties"].get("duration").is_none(), "another family's engine says nothing of this one");
    }

    /// A `duration` the engine does not take is the model's to mend before AI-Router is asked.
    #[test]
    fn a_duration_the_engine_does_not_take_is_retried_before_the_router() {
        let fails = |engine: &MusicEngine, args: Value| check_duration(Some(engine), &args).err().map(|failure| (failure.retryable, failure.message));
        let lyrics = engine(Family::MusicGen, MusicLength::Lyrics, 300, 300);
        assert!(fails(&lyrics, json!({"tags": "edm", "duration": 60})).is_some_and(|(retryable, _)| retryable));
        assert_eq!(fails(&lyrics, json!({"tags": "edm", "duration": null})), None);
        let capped = engine(Family::MusicGen, MusicLength::Capped, 300, 120);
        assert_eq!(fails(&capped, json!({"tags": "edm"})), None, "the engine's longest");
        assert_eq!(fails(&capped, json!({"tags": "edm", "duration": 120})), None);
        for bad in [json!(4), json!(121), json!(30.5), json!("30")] {
            assert!(fails(&capped, json!({"tags": "edm", "duration": bad})).is_some_and(|(retryable, message)| retryable && message.contains("5〜120")), "{bad}");
        }
        let timed = engine(Family::MusicGen, MusicLength::Duration, 300, 120);
        assert!(fails(&timed, json!({"tags": "edm"})).is_some_and(|(retryable, _)| retryable));
        assert_eq!(fails(&timed, json!({"tags": "edm", "duration": 30})), None);
        assert!(check_duration(None, &json!({"duration": 9999})).is_ok(), "nothing said: AI-Router judges");
    }

    /// A score alone of a recording (issue #16) is offered only where the engine of
    /// `music-gen` said it takes a recording and makes scores; YuE2-Turbo has no
    /// such way, and what was not said is not offered.
    #[test]
    fn a_transcription_is_offered_where_music_gen_said_it_takes_a_recording_and_makes_scores() {
        let yue2 = engine(Family::MusicGen, MusicLength::Capped, 300, 300);
        assert!(transcribes(Some(&yue2)));
        assert!(!transcribes(None));
        assert!(!transcribes(Some(&engine(Family::Yue2Turbo, MusicLength::Lyrics, 360, 360))));
        let mut deaf = yue2.clone();
        deaf.capabilities.audio_input = false;
        assert!(!transcribes(Some(&deaf)));
        let mut unscored = yue2.clone();
        unscored.capabilities.score = None;
        assert!(!transcribes(Some(&unscored)));
        let tool = table().into_iter().find(|tool| tool.spec.name == TRANSCRIBE).expect("in the table");
        assert!(matches!(tool.needs, Needs::Router { service: ServiceKind::Music, engine: Some(MUSIC_GEN), jobs: true, transcribes: true }));
        assert!(table().iter().filter(|tool| tool.spec.name != TRANSCRIBE).all(|tool| !matches!(tool.needs, Needs::Router { transcribes: true, .. })));
    }

    /// What a transcription asks: `only_score` and no words, with a plan the engine
    /// takes (never `off`), and the plans offered are the engine's.
    #[test]
    fn a_transcription_asks_a_score_alone_with_a_plan_the_engine_takes() {
        let mut melody_only = engine(Family::MusicGen, MusicLength::Capped, 300, 300);
        melody_only.capabilities.plans = vec![MusicPlan::Melody, MusicPlan::Off];
        let params = |args: Value| transcription_params(Some(&melody_only), &args).map_err(|failure| failure.retryable);
        assert_eq!(params(json!({"target": "chat:1"})), Ok(json!({"only_score": true})));
        assert_eq!(params(json!({"target": "chat:1", "plan": null})), Ok(json!({"only_score": true})));
        assert_eq!(params(json!({"target": "chat:1", "plan": "melody"})), Ok(json!({"only_score": true, "plan": "melody"})));
        for bad in [json!("off"), json!("full"), json!("chords"), json!(1)] {
            assert_eq!(params(json!({"target": "chat:1", "plan": bad})), Err(true), "{bad}");
        }
        assert_eq!(transcription_params(None, &json!({"plan": "full"})).ok(), Some(json!({"only_score": true, "plan": "full"})), "nothing said: melody and full");
        // None given: full where the engine takes it (a recording's own default is melody since
        // AI-Router v0.14.0, which would drop the chords), else the engine's own.
        let yue2 = engine(Family::MusicGen, MusicLength::Capped, 300, 300);
        assert_eq!(transcription_params(Some(&yue2), &json!({"target": "chat:1"})).ok(), Some(json!({"only_score": true, "plan": "full"})));
        assert_eq!(transcription_params(None, &json!({"plan": null})).ok(), Some(json!({"only_score": true, "plan": "full"})));
        let settings = TurnSettings::default();
        let described = def_transcribe(&Offer::new(&settings, &Says(yue2), &[])).parameters;
        assert!(described["properties"]["plan"]["description"].as_str().is_some_and(|words| words.contains("省くと full")), "{described}");
        let settings = TurnSettings::default();
        let parameters = def_transcribe(&Offer::new(&settings, &Says(melody_only.clone()), &[])).parameters;
        assert_eq!(parameters["properties"]["plan"]["enum"], json!(["melody"]));
        assert_eq!(parameters["required"], json!(["target"]));
        assert!(parameters["properties"].get("tags").is_none() && parameters["properties"].get("lyrics").is_none());
        let cover = |reach: &dyn ai_harness::Reachability| def_cover(&Offer::new(&settings, reach, &[])).description;
        assert!(cover(&Says(melody_only)).contains(TRANSCRIBE));
        assert!(!cover(&Says(engine(Family::Yue2Turbo, MusicLength::Lyrics, 360, 360))).contains(TRANSCRIBE), "not named where it is not offered");
        assert_eq!(def_cover(&Offer::new(&settings, &Says(engine(Family::MusicGen, MusicLength::Capped, 300, 300)), &[])).parameters["properties"]["output"]["enum"], json!(["audio", "both"]));
    }

    /// A transcription's `format` (music-chat-transcribe-formats-2026-12-14.md): ABC and the forms
    /// the engine said, in the protocol's order; ABC is not sent, the others are `score_format`;
    /// one not said is the model's to mend. An engine that said none is offered no `format`.
    #[test]
    fn a_transcription_is_written_in_the_forms_its_engine_says() {
        let mut yue2 = engine(Family::MusicGen, MusicLength::Capped, 300, 300);
        yue2.capabilities.score_formats = vec![ScoreFormat::All, ScoreFormat::Abc, ScoreFormat::Json, ScoreFormat::Midi];
        assert_eq!(transcription_formats(Some(&yue2)), ScoreFormat::ALL.to_vec());
        let params = |engine: &MusicEngine, args: Value| transcription_params(Some(engine), &args).map_err(|failure| (failure.retryable, failure.message));
        assert_eq!(params(&yue2, json!({"format": "midi"})), Ok(json!({"only_score": true, "plan": "full", "score_format": "midi"})));
        assert_eq!(params(&yue2, json!({"plan": "melody", "format": "all"})), Ok(json!({"only_score": true, "plan": "melody", "score_format": "all"})));
        assert_eq!(params(&yue2, json!({"format": "abc"})), Ok(json!({"only_score": true, "plan": "full"})), "ABC: the protocol's own way");
        // Not named: MIDI where the engine writes it (chat-transcribe-default-midi-2026-12-15.md).
        assert_eq!(params(&yue2, json!({"format": null})), Ok(json!({"only_score": true, "plan": "full", "score_format": "midi"})));
        assert_eq!(params(&yue2, json!({})), Ok(json!({"only_score": true, "plan": "full", "score_format": "midi"})));
        for bad in [json!("pdf"), json!(1)] {
            assert!(params(&yue2, json!({"format": bad})).is_err_and(|(retryable, message)| retryable && message.contains("abc・json・midi・all")), "{bad}");
        }
        let mut json_only = yue2.clone();
        json_only.capabilities.score_formats = vec![ScoreFormat::Json];
        assert_eq!(transcription_formats(Some(&json_only)), vec![ScoreFormat::Abc, ScoreFormat::Json]);
        assert!(params(&json_only, json!({"format": "midi"})).is_err_and(|(retryable, _)| retryable));
        assert_eq!(params(&json_only, json!({})), Ok(json!({"only_score": true, "plan": "full"})), "no MIDI: ABC");
        let abc_only = engine(Family::MusicGen, MusicLength::Capped, 300, 300);
        assert!(transcription_formats(Some(&abc_only)).is_empty() && transcription_formats(None).is_empty());
        assert!(params(&abc_only, json!({"format": "json"})).is_err_and(|(retryable, message)| retryable && message.contains("省いて")));
        assert_eq!(params(&abc_only, json!({"format": "abc"})), Ok(json!({"only_score": true, "plan": "full"})));
        assert_eq!(params(&abc_only, json!({})), Ok(json!({"only_score": true, "plan": "full"})));
        let settings = TurnSettings::default();
        let described = def_transcribe(&Offer::new(&settings, &Says(yue2), &[]));
        assert_eq!(described.parameters["properties"]["format"]["enum"], json!(["abc", "json", "midi", "all"]));
        assert!(described.parameters["properties"]["format"]["description"].as_str().is_some_and(|words| words.contains("score-1.mid") && words.contains("省くと midi")));
        assert!(described.description.contains("既定は MIDI"), "{}", described.description);
        let plain = def_transcribe(&Offer::new(&settings, &Says(abc_only), &[]));
        assert!(plain.parameters["properties"].get("format").is_none(), "not said is not offered");
        // Neither says more than a lead sheet (chat-transcribe-music-lead-sheet-only-2026-12-14.md).
        for definition in [&described, &plain] {
            assert!(definition.description.contains("2 声") && definition.description.contains("ベース") && definition.description.contains("ドラム"), "{}", definition.description);
        }
    }

    /// A transcription's JSON and MIDI are its score, not its sound; MIDI is kept as a document,
    /// which no transcription, cover or transcript hears.
    #[test]
    fn the_notes_of_a_transcription_are_its_score_and_midi_is_no_sound() {
        let head = |name: &str, content_type: &str| OutputHead { index: 0, name: name.to_string(), filename: name.to_string(), content_type: content_type.to_string(), bytes: None };
        for (name, content_type) in [("score-1.abc", "text/vnd.abc"), ("score-1.json", "application/json"), ("score-1.mid", "audio/midi"), ("x", "audio/x-midi; charset=binary"), ("SCORE-1.MID", "application/octet-stream")] {
            let output = head(name, content_type);
            assert!(OutputFilter::ScoreOnly.allows(&output) && !OutputFilter::AudioOnly.allows(&output), "{name} {content_type}");
        }
        let music = head("music-1.wav", "audio/wav");
        assert!(!OutputFilter::ScoreOnly.allows(&music) && OutputFilter::AudioOnly.allows(&music));
        assert!(kind_of("audio/midi") == Kind::Document && kind_of("audio/x-midi") == Kind::Document);
        assert!(kind_of("audio/wav") == Kind::Audio && kind_of("application/json") == Kind::Document && kind_of("text/vnd.abc") == Kind::Text);
    }
}
