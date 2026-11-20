//! `generate_video`: a video (with its sound) made of words, and of a picture of the
//! conversation's when one is given, by AI-Router's `video` job (HyperFlow;
//! new-backends-2026-11-15.md section 3, C1 and C3).
//!
//! It holds the GPU for minutes (ten and more), so **a call is a card every time**
//! (`media::approval_of`: `HostApproval::Always`), and the card is this tool's own
//! function ([`card`]) made the way every card is (`card::preview`). Nothing is
//! asked of AI-Router before the click: the card is made of the arguments alone
//! (no file looked up, no request sent), and the job is made by [`ChatMedia::make_video`],
//! which only the approved card (or a key the user and the operator allowed:
//! "always allow" is `generate_video`, this tool alone) reaches.
//!
//! - **What is shown is what is asked.** The card and the job read the arguments by
//!   the same function ([`Ask::parse`]): the words of the prompt are made one line
//!   with the control and invisible characters taken out (what the user reads is the
//!   text that is sent), a value that AI-Router would refuse (its documented values,
//!   `ai-router.md` "動画 (video)") is refused as the call, before a click is asked,
//!   and the values left out are filled with AI-Router's defaults and sent, so the
//!   card says the length, the size and the steps that are made.
//! - **The turn waits** for the job as `generate_music` does (`services::JOB_POLL`,
//!   `JOB_TIMEOUT` an hour; a stopped turn drops the job). A call is not timed by the
//!   turn (`HostEntry::ask`: the server's own tools wait on what they wait on), and
//!   a turn has no length of its own, so the twelve minutes or so of the longest
//!   video are held by nothing but the hour. There is no tool that fetches a job later.
//! - **What is told.** AI-Router's codes become sentences ([`explain`]); the
//!   engine's words are not in them.
//! - **The license** of the engine's weights (MiniMax H3 Community License: regions,
//!   the mark "AI generated" on what is published) is the caller's and the
//!   operator's: AI-Router does not judge it and neither does this tool; the tool's
//!   description says so to the model.

use super::card::{preview, Card};
use super::media::{ChatMedia, Failure, Made, VIDEO};
use super::services::RouterFailure;
use crate::ai_chat::turns::files::Kind;
use ai_harness::text::{normalize_whitespace, trim_text};
use ai_harness::*;
use ai_router_client::jobs::{JobKind, JobRequest};
use serde_json::{json, Value};

/// The kind of this tool's card.
pub const KIND: &str = "generate_video";

/// What AI-Router takes of a `video` job (`ai-router.md` "動画 (video)": it checks
/// them when the job is asked for and refuses with `invalid_*` before any queue).
/// The tool's definition (`media::def_video`) says the same values.
const PROMPT_MAX_CHARS: usize = 2_000;
const STEPS: [u64; 2] = [4, 6];
const STEPS_DEFAULT: u64 = 4;
const FRAMES: [u64; 5] = [56, 73, 90, 107, 124];
const FRAMES_DEFAULT: u64 = 56;
const FPS: f64 = 24.0;
const RESOLUTIONS: [&str; 5] = ["640x352", "704x384", "864x480", "1056x576", "1344x768"];
const RESOLUTION_DEFAULT: &str = "864x480";
const SEED_MAX: u64 = 2_147_483_647;

/// How much of the prompt and of the picture's id the card's line shows (the card
/// shows the arguments whole under it, and says when the line is a part).
const SHOWN_PROMPT_CHARS: usize = 200;
const SHOWN_ID_CHARS: usize = 40;

/// What a call of `generate_video` asks for, read once for the card and the job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Ask {
    /// The prompt as it is sent and shown: one line, no control or invisible character.
    pub prompt: String,
    /// The conversation's picture (`chat:<id>`) the video starts from, if one is given.
    pub target: Option<String>,
    pub steps: u64,
    pub frames: u64,
    pub res: &'static str,
    pub seed: Option<u64>,
}

/// Whether `c` draws nothing (or a blank that is no space) or changes what the eye
/// reads: the bidi marks, the zero-width characters, the tags, the fillers (Hangul,
/// Khmer, the combining grapheme joiner, the braille blank) and the variation
/// selectors. A prompt of nothing else has no word and is refused. They are taken out of what the card shows
/// (and so of what is sent), so a prompt cannot read one way on the card and
/// another to the engine.
fn invisible(c: char) -> bool {
    matches!(
        c as u32,
        0x00AD | 0x034F | 0x061C | 0x115F | 0x1160 | 0x17B4 | 0x17B5 | 0x180E | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x206F | 0x2800 | 0x3164
            | 0xFE00..=0xFE0F | 0xFEFF | 0xFFA0 | 0xFFF9..=0xFFFB | 0xE0000..=0xE007F | 0xE0100..=0xE01EF
    )
}

/// `text` as one line: every kind of space, and every control character, is one
/// space; the invisible characters are gone.
fn one_line(text: &str) -> String {
    let spaced: String = text.chars().filter(|c| !invisible(*c)).map(|c| if c.is_whitespace() || c.is_control() { ' ' } else { c }).collect();
    normalize_whitespace(&spaced)
}

/// The integer in `key` of the call: none when it is left out (or null); a value that
/// is not a whole number is the call's mistake, not a thing to guess at.
fn whole(args: &Value, key: &str) -> Result<Option<u64>, Failure> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value.as_u64().map(Some).ok_or_else(|| Failure::retryable(format!("{key} は整数です"))),
    }
}

impl Ask {
    pub(super) fn parse(args: &Value) -> Result<Self, Failure> {
        let prompt = one_line(args.get("prompt").and_then(Value::as_str).unwrap_or_default());
        if prompt.is_empty() {
            return Err(Failure::retryable("prompt (作りたい動画の説明) が要ります"));
        }
        if prompt.chars().count() > PROMPT_MAX_CHARS {
            return Err(Failure::retryable(format!("prompt は {PROMPT_MAX_CHARS} 字までです")));
        }
        let target = match args.get("target") {
            None | Some(Value::Null) => None,
            Some(Value::String(text)) => Some(one_line(text)).filter(|text| !text.is_empty()),
            Some(_) => return Err(Failure::retryable("target は chat:<id> の文字列です (画像を使わないなら書かないでください)")),
        };
        let steps = whole(args, "steps")?.unwrap_or(STEPS_DEFAULT);
        if !STEPS.contains(&steps) {
            return Err(Failure::retryable("steps は 4 か 6 です"));
        }
        let frames = whole(args, "frames")?.unwrap_or(FRAMES_DEFAULT);
        if !FRAMES.contains(&frames) {
            return Err(Failure::retryable("frames は 56・73・90・107・124 のどれかです (24 コマで 1 秒)"));
        }
        let res = match args.get("res") {
            None | Some(Value::Null) => RESOLUTION_DEFAULT,
            Some(Value::String(text)) => RESOLUTIONS.iter().copied().find(|known| *known == text.trim()).ok_or_else(|| Failure::retryable("res は 640x352・704x384・864x480・1056x576・1344x768 のどれかです"))?,
            Some(_) => return Err(Failure::retryable("res は 864x480 のような文字列です")),
        };
        let seed = whole(args, "seed")?;
        if seed.is_some_and(|seed| seed > SEED_MAX) {
            return Err(Failure::retryable(format!("seed は 0 から {SEED_MAX} の整数です")));
        }
        Ok(Self { prompt, target, steps, frames, res, seed })
    }

    /// The seconds the video lasts.
    fn seconds(&self) -> f64 {
        self.frames as f64 / FPS
    }

    /// The `params` of the job: all of what the card says, so a default that
    /// AI-Router might change is not made another length than the user was shown.
    /// The arguments of the call as the card shows them and the click runs: the
    /// `params` and the picture, all cleaned (`one_line`), so what is read under the
    /// card's line is what is sent.
    fn arguments(&self) -> Value {
        let mut arguments = self.params();
        if let (Some(target), Some(fields)) = (&self.target, arguments.as_object_mut()) {
            fields.insert("target".to_string(), json!(target));
        }
        arguments
    }

    fn params(&self) -> Value {
        let mut params = json!({"prompt": self.prompt, "steps": self.steps, "frames": self.frames, "res": self.res});
        if let (Some(seed), Some(fields)) = (self.seed, params.as_object_mut()) {
            fields.insert("seed".to_string(), json!(seed));
        }
        params
    }
}

impl ChatMedia {
    /// A video of the prompt (and of the picture `target` names, when it is given).
    /// Asked of AI-Router only here, when the call runs: the click of the card, or
    /// the key the user allowed, has been given (the loop makes a card of every call).
    ///
    /// The one file the job made is looked at before anything of it is taken in
    /// (as `make_3d` does): AI-Router's answer is not taken on trust, and a job that
    /// made another number of files, or a file that is no WebM, keeps nothing.
    pub(super) async fn make_video(&self, args: &Value, call_id: &str) -> Result<Made, Failure> {
        let ask = Ask::parse(args)?;
        let input = match ask.target.as_deref() {
            Some(target) => Some(self.input_of(target, &[Kind::Image])?),
            None => None,
        };
        let router = self.router()?;
        let lent = match &input {
            Some((record, path)) => Some(router.lend(&record.name, path, record.bytes).await.map_err(|failure| explain(&failure))?),
            None => None,
        };
        let mut request = JobRequest::new(JobKind::Video);
        request.input_file_id = lent.as_ref().map(|lent| lent.id.clone());
        request.params = ask.params();
        // The job is its lease's until the video is taken: a turn stopped meanwhile
        // drops the lease (the job and its output are removed) and the lent picture.
        let (job, lease) = router.run_job_with_progress(request, self.progress_target(call_id)).await.map_err(|failure| explain(&failure))?;
        drop(lent);
        let [output] = job.outputs.as_slice() else {
            tracing::warn!(outputs = job.outputs.len(), "a video job made other than one file");
            return Err(Failure::fatal(NOT_A_VIDEO));
        };
        if output.mime_type != WEBM {
            tracing::warn!("a video job made a file of another type");
            return Err(Failure::fatal(NOT_A_VIDEO));
        }
        let scratch = self.scratch()?;
        if output.bytes > scratch.cap() {
            return Err(Failure::fatal("できた動画が大きすぎて、置き場に入りません"));
        }
        router.fetch(&output.file_id, &scratch).await.map_err(|failure| explain(&failure))?;
        let kept = self.keep(scratch, "video.webm", WEBM, Kind::Video).await?;
        drop(lease);
        Ok(Made::of_files(vec![kept], &job.warnings))
    }
}

const WEBM: &str = "video/webm";
const NOT_A_VIDEO: &str = "AI-Router が返したものが動画 (WebM) の 1 ファイルではありませんでした";

/// What a code of AI-Router's means for a video, in the words the model and the user
/// read, with the code after it. A code that is not one of the video's keeps the
/// words every tool's failure of AI-Router has (`RouterFailure::told`). Never the
/// engine's own text: AI-Router does not pass it, and nothing here adds it.
fn explain(failure: &RouterFailure) -> Failure {
    let code = failure.code.as_str();
    let (what, retry) = match code {
        "invalid_prompt" => ("prompt を AI-Router が受け付けませんでした (空か、長すぎます)", true),
        "invalid_steps" => ("steps は 4 か 6 です", true),
        "invalid_frames" => ("この AI-Router が作れる長さを超えています。frames を小さくしてください (56・73・90・107・124)", true),
        "invalid_res" => ("res は 640x352・704x384・864x480・1056x576・1344x768 のどれかです", true),
        "invalid_seed" => ("seed は 0 から 2147483647 の整数です", true),
        "out_of_memory" => ("動画エンジンのメモリが足りませんでした。res を小さく、frames を少なくして、頼み直してください", true),
        "engine_failed" => ("動画エンジンが動画を作れませんでした", false),
        "model_down" => ("動画エンジンが今は動いていません", true),
        "model_busy" => ("動画エンジンが混み合っていて、順番が来ませんでした", true),
        "unsupported_image" => ("元の画像の形式を使えません。PNG か JPEG の画像にしてください", false),
        "unreadable_image" => ("元の画像を読めませんでした", false),
        "image_too_large" => ("元の画像が大きすぎます。小さくしてください", false),
        "conversion_failed" => ("元の画像を動画エンジンに渡せる形にできませんでした", false),
        "files_full" => ("AI-Router の置き場がいっぱいで、動画を置けませんでした", true),
        "file_too_large" => ("できた動画が AI-Router の 1 ファイルの上限に収まりませんでした", false),
        "job_timed_out" => ("動画が 1 時間待っても終わりませんでした。AI-Router の側の仕事は取り消しました", false),
        "service_not_allowed" => ("この会話の AI-Router のトークンは、動画を使えません", false),
        "restarted" => ("AI-Router が止まったので、動画は作られませんでした", true),
        _ => return Failure { message: failure.told(), retryable: failure.temporary },
    };
    Failure { message: format!("動画を作れませんでした: {what} ({code})"), retryable: retry }
}

/// The card of a call of `generate_video` (`Preview`). It says what the call asks of
/// the engine in words (the length, the size, the number of steps, the picture when
/// there is one, the prompt) and shows the arguments as they were sent. A call that
/// AI-Router would refuse is the call's failure, before any click is asked of the
/// user. It asks AI-Router for nothing.
pub fn card(call: &HostToolCall) -> HostToolOutcome {
    debug_assert_eq!(call.name, VIDEO);
    let ask = match Ask::parse(&call.arguments) {
        Ok(ask) => ask,
        Err(failure) => return HostToolOutcome::failed(failure.message, failure.retryable),
    };
    let shown = trim_text(&ask.prompt, SHOWN_PROMPT_CHARS);
    let cut = ask.prompt.chars().count().saturating_sub(shown.chars().count());
    let image = ask.target.as_deref().map(|target| format!("・元の画像 chat:{}", trim_text(&one_line(ai_harness::bare_id(target)), SHOWN_ID_CHARS))).unwrap_or_default();
    let seed = ask.seed.map(|seed| format!("・種 {seed}")).unwrap_or_default();
    let part = if cut > 0 { format!("(説明は先頭の {} 字だけ。全文は下の引数)", shown.chars().count()) } else { String::new() };
    // What is shown under the line, and what the click runs, is the cleaned arguments.
    let shown_call = HostToolCall { arguments: ask.arguments(), ..call.clone() };
    preview(
        &shown_call,
        Card {
            kind: KIND,
            target: shown.clone(),
            scope: None,
            summary: format!("この動画を作ります (長さ 約 {:.1} 秒・大きさ {}・手順 {} 回{image}{seed}。GPU を使います){part}: {shown}", ask.seconds(), ask.res, ask.steps),
            caution: "動画を作る間、GPU を数分から十分以上使います。頼んでいないものなら却下してください。作る間、同じトークンの他の会話も待たされることがあります。",
            outside_data: false,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(args: Value) -> Ask {
        Ask::parse(&args).unwrap_or_else(|failure| panic!("{}", failure.message))
    }

    #[test]
    fn a_prompt_is_one_line_of_what_is_seen() {
        let ask = parsed(json!({"prompt": "  灯台の\n朝\u{202E}の\u{200B}光\u{0000}\t海 "}));
        assert_eq!(ask.prompt, "灯台の 朝の光 海", "the control and the invisible characters do not stay");
        assert_eq!((ask.steps, ask.frames, ask.res, ask.seed, ask.target.as_deref()), (4, 56, "864x480", None, None), "AI-Router's defaults, said");
        assert_eq!(ask.params(), json!({"prompt": "灯台の 朝の光 海", "steps": 4, "frames": 56, "res": "864x480"}));
    }

    #[test]
    fn what_ai_router_would_refuse_is_refused_here() {
        let refused = |args: Value| Ask::parse(&args).err().map(|failure| (failure.message, failure.retryable));
        assert!(refused(json!({})).is_some() && refused(json!({"prompt": " \n\u{200B} "})).is_some(), "no words");
        assert!(refused(json!({"prompt": "a".repeat(2_001)})).is_some() && refused(json!({"prompt": "a".repeat(2_000)})).is_none());
        for bad in [json!({"steps": 5}), json!({"steps": "4"}), json!({"frames": 60}), json!({"frames": 56.5}), json!({"res": "100x100"}), json!({"res": 864}), json!({"seed": -1}), json!({"seed": 2_147_483_648u64}), json!({"target": 3}), json!({"target": ["chat:a"]})] {
            let mut args = bad.clone();
            args["prompt"] = json!("灯台");
            let (_, retryable) = refused(args).unwrap_or_else(|| panic!("{bad} was taken"));
            assert!(retryable, "{bad}: the model may ask again with another");
        }
        let all = parsed(json!({"prompt": "x", "steps": 6, "frames": 124, "res": "1344x768", "seed": 2_147_483_647u64, "target": " chat:file_1 "}));
        assert_eq!(all.params(), json!({"prompt": "x", "steps": 6, "frames": 124, "res": "1344x768", "seed": 2_147_483_647u64}));
        assert_eq!(all.target.as_deref(), Some("chat:file_1"));
        assert!((all.seconds() - 124.0 / 24.0).abs() < 1e-9);
    }

    #[test]
    fn a_code_is_a_sentence_with_the_code_after_it() {
        let explained = explain(&RouterFailure { code: "out_of_memory".to_string(), temporary: false });
        assert!(explained.message.contains("res を小さく") && explained.message.contains("(out_of_memory)") && explained.retryable, "{}", explained.message);
        let unknown = explain(&RouterFailure { code: "something_new".to_string(), temporary: true });
        assert_eq!((unknown.message.as_str(), unknown.retryable), ("AI-Router でできませんでした (something_new)", true), "a code that is not the video's is said as it was");
    }

    #[test]
    fn what_cannot_be_seen_is_not_a_prompt() {
        for blank in ["\u{3164}", "\u{2800}\u{FFA0}", "\u{115F}\u{1160}", "\u{17B4}\u{17B5}", "\u{034F}", "\u{FE0F}\u{E0100}", " \u{200B}\n"] {
            assert!(Ask::parse(&json!({"prompt": blank})).is_err(), "{blank:?} has no word");
        }
        assert_eq!(parsed(json!({"prompt": "灯\u{3164}台\u{FE0F}"})).prompt, "灯台");
        assert_eq!(parsed(json!({"prompt": "x", "target": ""})).target, None, "an empty target is none");
        assert_eq!(parsed(json!({"prompt": "x", "target": "  "})).target, None);
        assert_eq!(parsed(json!({"prompt": "x", "target": "chat:a\u{202E}b"})).target.as_deref(), Some("chat:ab"));
        let ask = parsed(json!({"prompt": "a\u{202E}b", "target": "chat:f", "seed": 3}));
        assert_eq!(ask.arguments(), json!({"prompt": "ab", "steps": 4, "frames": 56, "res": "864x480", "seed": 3, "target": "chat:f"}));
    }
}
