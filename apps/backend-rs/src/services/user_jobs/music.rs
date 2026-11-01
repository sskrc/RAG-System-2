//! A piece of music, and its score, as a user's job
//! (yue2-music-backends-2026-10-29.md).
//!
//! The engine is the row's: a `music-gen` engine (YuE2 alone, or another of
//! the protocol) or a YuE2-Turbo server. What the request may ask is what the
//! engine said it makes ([`MusicCapabilities`]): a length or none, a score or
//! none. The work asks AI-Router for a `music` job (or a `cover`, for a
//! recording) on the router's row of that engine
//! (file-jobs-on-ai-router-2026-11-01.md), follows it to its end, and takes
//! the song and its score from the router's store to the job's outputs: the
//! song named by the container the engine made, the score as the engine wrote
//! it, read by the dialect's reader (`music_score`) and headed by how it was
//! made ([`ScoreRecord`]).

// Dead since the chat's generation and music tools moved to AI-Router (chat-on-ai-router-2026-11-01.md):
// what only they asked for. The explorer's jobs ask the router themselves (`router_job`, `image_job`).
// To be taken out with the rest of what the chat no longer starts (a follow-up of C3).
#![allow(dead_code)]

use super::router_job::{Expect, OutputCheck, Remote};
use super::{JobKind, JobRun, StartError};
use crate::common::ai_service_client::heavy::{MUSIC_LYRICS_MAX_CHARS, MUSIC_OUTPUT_MAX_BYTES, MUSIC_TAGS_MAX_CHARS, SCORE_MAX_CHARS, SCORE_OUTPUT_MAX_BYTES};
use crate::common::ai_service_client::music::{MusicAskWire, MusicCapabilities, MusicLength, MusicPlan};
use crate::common::ai_service_client::OutputShape;
use crate::common::ai_services::Family;
use ai_router_client::jobs::{Job, JobKind as RouterKind, JobRequest};
use ai_router_client::RouterClient;
use serde_json::{json, Value};

/// The length asked of an engine that makes a length, when none is.
const DEFAULT_SECONDS: u32 = 60;

/// What a score file says of how it was made: `%` comments before its `X:`
/// line, which ABC leaves outside the tune. A later edit starts from them
/// (the words, the seed), and they are dropped before a score is sent.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ScoreRecord {
    /// The service of the row that made it (`music-gen`, `yue2-turbo`).
    pub engine: String,
    pub tags: String,
    pub lyrics: Option<String>,
    pub seed: u32,
    pub plan: Option<MusicPlan>,
    /// Where its melody came from (a cover's recording, a score file).
    pub source: Option<String>,
}

/// The mark of a record's lines.
const RECORD_MARK: &str = "% rag-music ";

/// The words an instrumental's score is planned with: its sections and no
/// sung words (the official skill's `instrumental.py`).
const INSTRUMENTAL_PLANNING_LYRICS: &str = "[Intro]\n\n[Verse]\n\n[Chorus]\n\n[Outro]\n";

/// The style of an instrumental, as the official skill words it: it starts
/// with `Instrumental` and says there is no voice.
fn instrumental_style(tags: &str) -> String {
    let mut style = tags.trim().trim_end_matches(['.', ',']).to_string();
    if !style.to_ascii_lowercase().starts_with("instrumental") {
        style = format!("Instrumental, {style}");
    }
    for condition in ["no vocals", "no singing", "no choir", "no spoken words"] {
        if !style.to_ascii_lowercase().contains(condition) {
            style.push_str(", ");
            style.push_str(condition);
        }
    }
    style.push('.');
    style
}

/// A score with its vocal melody moved to `Ins`, and the words it is sung
/// with: its section tags only (the official skill's instrumental).
fn instrumental_of(tune: &str) -> Result<(String, String, MusicPlan), String> {
    let (moved, _) = crate::common::music_score::instrumentalize(tune)
        .map_err(|problems| problems.iter().take(8).map(ToString::to_string).collect::<Vec<_>>().join("\n"))?;
    let read = crate::common::music_score::parse(&moved).map_err(|problems| problems.iter().take(8).map(ToString::to_string).collect::<Vec<_>>().join("\n"))?;
    let plan = if read.summary().has_chords { MusicPlan::Full } else { MusicPlan::Melody };
    Ok((moved, read.section_tags(), plan))
}

impl ScoreRecord {
    /// The record as the lines before `X:`; one line per lyric line.
    pub fn preamble(&self) -> String {
        let one_line = |text: &str| text.replace(['\r', '\n'], " ");
        let mut lines = vec![format!("{RECORD_MARK}engine: {}", one_line(&self.engine)), format!("{RECORD_MARK}tags: {}", one_line(&self.tags))];
        lines.push(format!("{RECORD_MARK}seed: {}", self.seed));
        if let Some(plan) = self.plan {
            lines.push(format!("{RECORD_MARK}plan: {}", plan.as_str()));
        }
        if let Some(source) = &self.source {
            lines.push(format!("{RECORD_MARK}source: {}", one_line(source)));
        }
        for line in self.lyrics.iter().flat_map(|lyrics| lyrics.lines()) {
            lines.push(format!("{RECORD_MARK}lyrics: {line}").trim_end().to_string());
        }
        lines.join("\n") + "\n"
    }

    /// The record a score file was headed with; `None` for a score with
    /// none (one written by hand, or by another program).
    pub fn read(text: &str) -> Option<Self> {
        let (preamble, _) = crate::common::music_score::split_preamble(text);
        let mut record = Self::default();
        let mut lyrics: Vec<&str> = Vec::new();
        let mut found = false;
        for line in preamble.lines() {
            let Some(rest) = line.strip_prefix(RECORD_MARK) else { continue };
            let (key, value) = rest.split_once(':').map_or((rest, ""), |(key, value)| (key, value.strip_prefix(' ').unwrap_or(value)));
            found = true;
            match key {
                "engine" => record.engine = value.to_string(),
                "tags" => record.tags = value.to_string(),
                "seed" => record.seed = value.trim().parse().unwrap_or(0),
                "plan" => record.plan = MusicPlan::parse(value),
                "source" => record.source = Some(value.to_string()),
                "lyrics" => lyrics.push(value),
                _ => {}
            }
        }
        record.lyrics = (!lyrics.is_empty()).then(|| lyrics.join("\n"));
        found.then_some(record)
    }
}

/// The tune of `text` without what precedes its `X:` line, checked as the
/// dialect: what an engine is sent. The problems in words when it is not
/// one (at most a few, for the model to fix).
pub fn tune_to_send(text: &str) -> Result<String, String> {
    let (_, tune) = crate::common::music_score::split_preamble(text);
    match crate::common::music_score::parse(tune) {
        Ok(score) => Ok(score.text().to_string()),
        Err(problems) => Err(problems.iter().take(8).map(ToString::to_string).collect::<Vec<_>>().join("\n")),
    }
}

/// What one output of the job is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Part {
    /// The song's sound, named by the container the engine made.
    Audio,
    /// Its score, as text.
    Score,
}

/// What the user asked for, cut to the engine.
#[derive(Debug, Clone, PartialEq)]
pub struct MusicPlanned {
    pub wire: MusicAskWire,
    /// The seconds asked of an engine that makes a length.
    pub seconds: Option<u32>,
    /// The length asked was not used: the engine's follows its lyrics, or
    /// it was cut to the row's.
    pub length_changed: bool,
    /// An instrumental, which has no sung words.
    pub instrumental: bool,
    /// An instrumental the engine does not make of its own and has no score
    /// for yet: its score is planned first, its vocal melody moved to `Ins`,
    /// and the song made of that (two jobs).
    pub instrumental_plan: bool,
    /// Each output: which song it is of, and which part.
    parts: Vec<(usize, Part)>,
}

impl MusicPlanned {
    /// The file names under `stem`, in the order of the outputs: each song
    /// (`.flac` stands for the container the engine makes until it is in)
    /// and its score; `stem-1`, `stem-2` for a pair.
    pub fn names(&self, stem: &str) -> Vec<String> {
        let pair = self.wire.candidates > 1;
        self.parts
            .iter()
            .map(|(song, part)| {
                let stem = if pair { format!("{stem}-{}", song + 1) } else { stem.to_string() };
                match part {
                    Part::Audio => format!("{stem}.flac"),
                    Part::Score => format!("{stem}.abc"),
                }
            })
            .collect()
    }

    /// The same, as `candidates` songs (YuE2-Turbo's `n`): a pair is a song
    /// on YuE2-Turbo, not a cover, an instrumental planned first or a score
    /// alone.
    pub fn with_candidates(mut self, candidates: u8, turbo: bool, cover: bool) -> Result<Self, StartError> {
        if candidates <= 1 {
            return Ok(self);
        }
        if candidates > crate::common::ai_service_client::yue2_turbo::MAX_CANDIDATES || !turbo {
            return Err(StartError::BadRequest("Two songs at once are made by YuE2-Turbo only".to_string()));
        }
        if cover || self.instrumental_plan || self.wire.only_score {
            return Err(StartError::BadRequest("Two songs at once are made of lyrics or a score, not of a recording, an instrumental planned first or a score alone".to_string()));
        }
        let one: Vec<Part> = self.parts.iter().map(|(_, part)| *part).collect();
        self.parts = (0..usize::from(candidates)).flat_map(|song| one.iter().map(move |part| (song, *part))).collect();
        self.wire.candidates = candidates;
        Ok(self)
    }
}

/// What the request may ask an engine that makes `capabilities`, and what
/// it is cut to: an error says what the engine does not make.
#[allow(clippy::too_many_arguments)]
pub fn cut_to_engine(
    capabilities: &MusicCapabilities,
    limit_seconds: u32,
    turbo: bool,
    tags: &str,
    lyrics: Option<&str>,
    duration: Option<u32>,
    seed: Option<u32>,
    plan: Option<MusicPlan>,
    score: Option<&str>,
    only_score: bool,
) -> Result<MusicPlanned, StartError> {
    let tags = tags.trim();
    if tags.is_empty() {
        return Err(StartError::BadRequest("The tags are empty".to_string()));
    }
    if tags.chars().count() > MUSIC_TAGS_MAX_CHARS {
        return Err(StartError::BadRequest(format!("The tags are at most {MUSIC_TAGS_MAX_CHARS} characters")));
    }
    let lyrics = lyrics.map(str::trim).filter(|text| !text.is_empty());
    if lyrics.is_some_and(|text| text.chars().count() > MUSIC_LYRICS_MAX_CHARS) {
        return Err(StartError::BadRequest(format!("The lyrics are at most {MUSIC_LYRICS_MAX_CHARS} characters")));
    }
    // An engine that makes no instrumental of its own makes one through its
    // score, when it makes scores.
    let lyrics_none = lyrics.is_none();
    let instrumental = lyrics_none && !capabilities.instrumental;
    if instrumental && !capabilities.scores() {
        return Err(StartError::BadRequest("This engine makes songs from lyrics: give lyrics with section tags ([Verse], [Chorus])".to_string()));
    }
    let (seconds, length_changed) = match capabilities.length {
        MusicLength::Duration => {
            let limit = limit_seconds.min(capabilities.max_seconds);
            let asked = duration.unwrap_or(DEFAULT_SECONDS.min(limit));
            let cut = asked.clamp(crate::common::config::MIN_MUSIC_SECONDS, limit);
            (Some(cut), cut != asked)
        }
        MusicLength::Lyrics => (None, duration.is_some()),
    };
    let score = match score.map(str::trim).filter(|text| !text.is_empty()) {
        Some(text) => Some(tune_to_send(text).map_err(|problems| StartError::BadRequest(format!("The score is not YuE2's ABC dialect:\n{problems}")))?),
        None => None,
    };
    let score = score.as_deref();
    let plan = if capabilities.scores() {
        let plan = plan.unwrap_or(if score.is_some() { MusicPlan::Melody } else { MusicPlan::Full });
        if !capabilities.plans.contains(&plan) {
            return Err(StartError::BadRequest(format!("This engine takes no plan {}", plan.as_str())));
        }
        Some(plan)
    } else {
        if plan.is_some() || score.is_some() || only_score {
            return Err(StartError::BadRequest("This engine makes no scores".to_string()));
        }
        None
    };
    if score.is_some() && plan == Some(MusicPlan::Off) {
        return Err(StartError::BadRequest("A score is followed with the plan full or melody, not off".to_string()));
    }
    // YuE2 follows a melody plan without chord symbols, and does not drop
    // them itself (the official guide): a score followed for its melody is
    // sent without them, both voices kept. (An instrumental's plan is its
    // moved score's, below.)
    let stripped = match (score, plan) {
        (Some(text), Some(MusicPlan::Melody)) if !instrumental => Some(
            crate::common::music_score::strip_chords(text, None)
                .map_err(|problems| StartError::BadRequest(format!("The score's chords could not be taken out: {}", problems.iter().take(3).map(ToString::to_string).collect::<Vec<_>>().join("; "))))?,
        ),
        _ => None,
    };
    let score = stripped.as_deref().or(score);
    if score.is_some_and(|text| text.chars().count() > SCORE_MAX_CHARS) {
        return Err(StartError::BadRequest(format!("A score is at most {SCORE_MAX_CHARS} characters")));
    }
    if only_score {
        if turbo {
            return Err(StartError::BadRequest("YuE2-Turbo makes no score alone".to_string()));
        }
        if score.is_some() || plan == Some(MusicPlan::Off) {
            return Err(StartError::BadRequest("A score alone is written by the engine, with the plan full or melody".to_string()));
        }
    }
    if instrumental && plan == Some(MusicPlan::Off) {
        return Err(StartError::BadRequest("An instrumental is made through its score: use the plan full or melody".to_string()));
    }
    // An instrumental of a given score is moved now and made in one job.
    let (tags, lyrics, score, plan, instrumental_plan) = match (instrumental, score) {
        (true, Some(given)) => {
            let (moved, sections, plan) = instrumental_of(given).map_err(|why| StartError::BadRequest(format!("The score's melody could not be moved to the instrument: {why}")))?;
            (instrumental_style(tags), Some(sections), Some(moved), Some(plan), false)
        }
        (true, None) => (instrumental_style(tags), None, None, plan, true),
        (false, score) => (tags.to_string(), lyrics.map(str::to_string), score.map(str::to_string), plan, false),
    };
    let mut parts = Vec::new();
    if !only_score {
        parts.push((0, Part::Audio));
    }
    if plan.is_some_and(|plan| plan != MusicPlan::Off) {
        parts.push((0, Part::Score));
    }
    let wire = MusicAskWire { tags, lyrics, duration: seconds, seed: seed.unwrap_or_else(rand::random), plan, score, only_score, candidates: 1 };
    Ok(MusicPlanned { wire, seconds, length_changed, instrumental: lyrics_none, instrumental_plan, parts })
}

/// The most bytes a piece of `seconds` may be: 192 kHz, stereo, 32 bit,
/// two seconds over, and a megabyte; never past the protocol's limit.
pub(super) fn music_bytes_limit(seconds: u32) -> u64 {
    ((u64::from(seconds) + 2) * 192_000 * 2 * 4 + (1 << 20)).min(MUSIC_OUTPUT_MAX_BYTES)
}

/// The recording a cover is made of, held by the job (SR-93), and the part
/// of it used.
pub struct CoverInput {
    pub read: crate::storage::local_read::LocalRead,
    pub start: f64,
    pub seconds: f64,
}

/// What a cover's recording is sent as: 24 kHz mono FLAC, the form Turbo's
/// SheetSage2 reads any input as, so nothing it would use is lost and an
/// hour stays within Turbo's 40 MiB.
const COVER_RATE: u32 = 24_000;

pub struct MusicWork {
    /// The service of the row it is made on (`music-gen`, `yue2-turbo`), the
    /// engine the score's record names.
    service: String,
    turbo: bool,
    router: RouterClient,
    /// The family of engine the router is asked to make it on (it picks the row).
    family: Family,
    /// A cover's recording.
    cover: Option<CoverInput>,
    /// What heads the score it writes.
    record: ScoreRecord,
    capabilities: MusicCapabilities,
    wire: MusicAskWire,
    /// See [`MusicPlanned::instrumental_plan`].
    instrumental_plan: bool,
    parts: Vec<(usize, Part)>,
    /// A chat turn waits for this job: the router is asked in the chat's class.
    beside_turn: bool,
}

/// What a family of engine is called in a score's record and a job's description:
/// the name of its service in the endpoint table.
fn engine_name(family: Family) -> &'static str {
    match family {
        Family::Yue2Turbo => "yue2-turbo",
        _ => "music-gen",
    }
}

/// The router's parameters of a `music` job for `wire`.
fn music_params(wire: &MusicAskWire) -> Value {
    let mut params = json!({"tags": wire.tags, "seed": wire.seed});
    if let Some(lyrics) = &wire.lyrics {
        params["lyrics"] = json!(lyrics);
    }
    if let Some(seconds) = wire.duration {
        params["duration"] = json!(seconds);
    }
    if let Some(plan) = wire.plan {
        params["plan"] = json!(plan.as_str());
    }
    if let Some(score) = &wire.score {
        params["score"] = json!(score);
    }
    if wire.only_score {
        params["only_score"] = json!(true);
    }
    if wire.candidates > 1 {
        params["candidates"] = json!(wire.candidates);
    }
    params
}

/// The router's output of song `number` (from 1): `music-<n>.<ext>` (`audio`)
/// or `score-<n>.abc`; the extension of an audio, which names its container.
fn output_of(job: &Job, number: usize, audio: bool) -> Option<(&ai_router_client::jobs::JobOutput, &str)> {
    let prefix = format!("{}-{number}.", if audio { "music" } else { "score" });
    job.outputs.iter().find_map(|output| output.name.strip_prefix(&prefix).map(|extension| (output, extension)))
}

impl MusicWork {
    pub fn new(planned: &MusicPlanned, capabilities: MusicCapabilities, family: Family, router: RouterClient) -> Self {
        let wire = planned.wire.clone();
        let (service, turbo) = (engine_name(family).to_string(), family == Family::Yue2Turbo);
        // An instrumental's record has no words (what it was sent are its
        // section tags).
        let record = ScoreRecord {
            engine: service.clone(),
            tags: wire.tags.clone(),
            lyrics: if planned.instrumental { None } else { wire.lyrics.clone() },
            seed: wire.seed,
            plan: wire.plan,
            source: None,
        };
        Self { service, turbo, router, family, cover: None, record, capabilities, wire, instrumental_plan: planned.instrumental_plan, parts: planned.parts.clone(), beside_turn: false }
    }

    /// A cover of `input`'s recording.
    pub fn with_cover(mut self, input: CoverInput) -> Self {
        self.cover = Some(input);
        self
    }

    /// Where the melody came from, as the score's record says it.
    pub fn with_source(mut self, source: String) -> Self {
        self.record.source = Some(source);
        self
    }

    /// Ask the router in the chat's class: a turn waits for this job.
    pub fn beside_turn(mut self) -> Self {
        self.beside_turn = true;
        self
    }

    pub(super) fn kind(&self) -> JobKind {
        JobKind::MusicGeneration
    }

    /// The longest the song may be: what was asked of an engine that makes a
    /// length, the engine's longest otherwise.
    fn max_seconds(&self) -> u32 {
        self.wire.duration.unwrap_or(self.capabilities.max_seconds)
    }

    /// What its outputs may take on the data disk at the most, and a
    /// cover's recording as it is sent.
    pub(super) fn expected_bytes(&self) -> u64 {
        let cover = self.cover.as_ref().map_or(0, |cover| (cover.seconds * f64::from(COVER_RATE) * 2.0) as u64 + (1 << 20));
        self.parts.iter().fold(cover, |total, (_, part)| {
            total.saturating_add(match part {
                Part::Audio => music_bytes_limit(self.max_seconds()),
                Part::Score => SCORE_OUTPUT_MAX_BYTES,
            })
        })
    }

    /// What its start row says of it (not the words, which are the user's).
    pub(super) fn describe(&self) -> String {
        let length = self.wire.duration.map_or_else(|| "length from the lyrics".to_string(), |seconds| format!("{seconds} s"));
        let plan = self.wire.plan.map_or("no score", MusicPlan::as_str);
        format!("Service: {}, {length}, plan {plan}{}", self.service, if self.wire.only_score { ", score only" } else { "" })
    }

    fn request(&self, kind: RouterKind, params: Value) -> JobRequest {
        let mut request = JobRequest::new(kind);
        request.engine = Some(self.family);
        request.params = params;
        request
    }

    async fn on_router(&self, run: &JobRun, remote: &Remote<'_>) -> Result<(), String> {
        run.running("starting");
        let wire = if self.instrumental_plan {
            let wire = self.instrumental_song(run, remote).await?;
            if wire.only_score {
                // The moved score is what was asked.
                let path = run.outputs().first().ok_or("no output for the score")?;
                return self.write_score(run, path, wire.score.as_deref().unwrap_or_default(), wire.seed).await;
            }
            wire
        } else {
            self.wire.clone()
        };
        let (from, span) = if self.instrumental_plan { (50.0, 45.0) } else { (0.0, 95.0) };
        let request = match &self.cover {
            Some(cover) => {
                let audio = self.cover_audio(cover, run).await?;
                run.stage("sending");
                let stored = remote.upload(&audio, "cover.flac").await;
                let _ = std::fs::remove_file(&audio);
                // A cover is sung to the melody that is transcribed from the
                // recording: the words and the style, and the seed.
                let mut request = self.request(RouterKind::Cover, json!({"tags": wire.tags, "lyrics": wire.lyrics, "seed": wire.seed}));
                request.input_file_id = Some(stored?.id);
                request
            }
            None => self.request(RouterKind::Music, music_params(&wire)),
        };
        run.stage(if self.instrumental_plan { "generating (2/2)" } else { "generating" });
        let job = remote.job(request, from, span).await?;
        run.stage("receiving");
        self.fetch_songs(remote, &wire, &job, run).await
    }

    /// A cover's part of its recording as the FLAC the router is sent, made
    /// by ffmpeg at the media gate: the router is never given the user's file.
    async fn cover_audio(&self, cover: &CoverInput, run: &JobRun) -> Result<std::path::PathBuf, String> {
        use crate::common::arbiter::media::{self, MediaJobClass};
        let _permit = tokio::select! {
            permit = media::acquire(MediaJobClass::ConvertMedia) => permit,
            _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
        };
        run.stage("extracting");
        let flac = run.dir().join("cover.flac");
        let file = crate::common::converter::create_output(&flac).map_err(|error| format!("could not create the sound: {error}"))?;
        let mut cmd = crate::common::ffmpeg::ffmpeg();
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin"]);
        cmd.args(["-ss", &format!("{:.3}", cover.start), "-t", &format!("{:.3}", cover.seconds)]);
        cmd.ffmpeg_input(cover.read.path());
        cmd.args(["-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", &COVER_RATE.to_string(), "-c:a", "flac"]);
        cmd.arg("-progress").arg("pipe:1");
        let format = crate::common::ffmpeg::output_format_args("flac").ok_or("no output format for flac")?;
        cmd.ffmpeg_output(&file, format);
        cmd.stdout(std::process::Stdio::piped());
        cmd.stderr(std::process::Stdio::piped());
        let (status, stderr) = super::conversion::execute_ffmpeg(run, cmd, cover.seconds, super::conversion::conversion_time_limit(cover.seconds), flac.parent())
            .await
            .map_err(|error| error.to_string())?;
        if run.cancel().is_cancelled() {
            return Err("cancelled".to_string());
        }
        if !status.success() {
            let reason = super::conversion_advanced::failure_reason(&stderr).unwrap_or_default();
            return Err(if reason.contains("matches no streams") { "The file has no audio track".to_string() } else { format!("FFMPEG exited with {status}: {reason}") });
        }
        Ok(flac)
    }

    /// The first job of an instrumental: its score planned with its sections
    /// for words (a score alone where the engine makes one; YuE2-Turbo makes
    /// a song, whose sound is left), the vocal melody moved to `Ins`. What
    /// the song is then made of.
    async fn instrumental_song(&self, run: &JobRun, remote: &Remote<'_>) -> Result<MusicAskWire, String> {
        let planning = MusicAskWire {
            lyrics: Some(INSTRUMENTAL_PLANNING_LYRICS.to_string()),
            plan: Some(self.wire.plan.unwrap_or(MusicPlan::Full)),
            score: None,
            only_score: !self.turbo,
            ..self.wire.clone()
        };
        run.stage("planning the score (1/2)");
        let job = remote.job(self.request(RouterKind::Music, music_params(&planning)), 0.0, 45.0).await?;
        let (output, _) = output_of(&job, 1, false).ok_or("the engine planned no score")?;
        let path = run.dir().join("plan.abc");
        remote.fetch(output, Expect::new(OutputShape::Score, SCORE_OUTPUT_MAX_BYTES), &path).await?;
        let score = tokio::fs::read_to_string(&path).await.map_err(|_| "the planned score is not text".to_string());
        let _ = std::fs::remove_file(&path);
        let score = score?;
        let (_, tune) = crate::common::music_score::split_preamble(&score);
        let (moved, sections, plan) = instrumental_of(tune).map_err(|why| format!("the planned score's melody could not be moved to the instrument: {why}"))?;
        run.progress(50.0);
        Ok(MusicAskWire { lyrics: Some(sections), plan: Some(plan), score: Some(moved), ..self.wire.clone() })
    }

    /// `text` (a score as the engine wrote it, or as it was moved) written to
    /// `path` under its record (its song's `seed`); told when the dialect's
    /// reader refuses it.
    async fn write_score(&self, run: &JobRun, path: &std::path::Path, text: &str, seed: u32) -> Result<(), String> {
        // Kept as written, read or not: it is told when the dialect's
        // reader refuses it, not mended.
        let (_, tune) = crate::common::music_score::split_preamble(text);
        if crate::common::music_score::parse(tune).is_err() {
            run.warn("score_unreadable");
        }
        let headed = format!("{}{tune}", ScoreRecord { seed, ..self.record.clone() }.preamble());
        tokio::fs::write(path, headed.as_bytes()).await.map_err(|error| format!("failed to write the score: {error}"))
    }

    /// The songs' sounds and scores to the job's outputs. A song of a pair
    /// the engine did not make leaves its outputs out, and is told.
    async fn fetch_songs(&self, remote: &Remote<'_>, wire: &MusicAskWire, job: &Job, run: &JobRun) -> Result<(), String> {
        for warning in &job.warnings {
            // The router's word for a pair with a song that failed is the app's.
            run.warn(if warning == "partial_failed" { "candidate_failed" } else { warning });
        }
        for (place, ((index, part), path)) in self.parts.iter().zip(run.outputs()).enumerate() {
            let number = index + 1;
            let audio = output_of(job, number, true);
            let score = output_of(job, number, false);
            if audio.is_none() && score.is_none() {
                run.forgo_output(place);
                run.warn("candidate_failed");
                continue;
            }
            // A pair's second song is sung from the seed after the first.
            let seed = wire.seed.wrapping_add(*index as u32);
            match part {
                Part::Audio => {
                    let (output, extension) = audio.ok_or("the engine did not make the music")?;
                    let expect = Expect { shape: OutputShape::Audio, max_bytes: music_bytes_limit(self.max_seconds()), check: OutputCheck::Sound { max_seconds: self.max_seconds() } };
                    remote.fetch(output, expect, path).await?;
                    // The container the engine made names the file.
                    let extension = match extension {
                        "wav" | "flac" | "mp3" | "ogg" => extension,
                        _ => return Err("the engine made music in a container that is not taken".to_string()),
                    };
                    run.name_output(place, extension)?;
                }
                Part::Score => {
                    let (output, _) = score.ok_or("the engine did not make the score")?;
                    let from = run.dir().join(format!("score-{number}.fetched"));
                    remote.fetch(output, Expect::new(OutputShape::Score, SCORE_OUTPUT_MAX_BYTES), &from).await?;
                    let text = tokio::fs::read_to_string(&from).await.map_err(|_| "the engine's score is not text".to_string());
                    let _ = std::fs::remove_file(&from);
                    self.write_score(run, path, &text?, seed).await?;
                }
            }
        }
        Ok(())
    }
}

super::router_job::runs_on_router!(MusicWork);

#[cfg(test)]
mod tests {
    use super::super::fake_router::{Behavior, FakeRouter};
    use super::super::{JobState, Output, UserJobManager, Work, USER_JOBS_WORK_KIND};
    use super::*;
    use crate::common::ai_service_client::mock::timed_music;
    use crate::common::config::AiEndpoint;
    use std::sync::Arc;
    use std::time::Duration;

    async fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while !done() {
            assert!(std::time::Instant::now() < deadline, "{what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    fn row(service: &str, url: &str, key: Option<&str>) -> AiEndpoint {
        AiEndpoint {
            api_key: key.map(str::to_string),
            ..AiEndpoint::new(service, url, &format!("test-{}", uuid::Uuid::new_v4().simple()))
        }
    }

    fn yue2() -> MusicCapabilities {
        serde_json::from_value(crate::common::ai_service_client::mock::yue2_music()).unwrap()
    }

    fn plan_of(capabilities: &MusicCapabilities, row: &AiEndpoint, turbo: bool, lyrics: Option<&str>, duration: Option<u32>, plan: Option<MusicPlan>, only_score: bool) -> Result<MusicPlanned, StartError> {
        cut_to_engine(capabilities, row.music_seconds_limit(), turbo, "piano pop", lyrics, duration, Some(5), plan, None, only_score)
    }

    /// What is asked is cut to what the engine makes: no length to YuE2,
    /// whose length follows its lyrics; a length within the row's to one
    /// that makes it; a score only where scores are made.
    #[test]
    fn the_ask_is_cut_to_the_engine() {
        let row = AiEndpoint { max_duration: Some(90), ..AiEndpoint::new("music-gen", "http://10.0.0.1:1", "g") };
        let lyrics = Some("[Verse]\nla");
        let song = plan_of(&yue2(), &row, false, lyrics, Some(30), None, false).unwrap();
        assert_eq!((song.wire.duration, song.length_changed, song.wire.plan), (None, true, Some(MusicPlan::Full)));
        assert_eq!(song.names("song"), ["song.flac", "song.abc"]);
        let off = plan_of(&yue2(), &row, false, lyrics, None, Some(MusicPlan::Off), false).unwrap();
        assert_eq!(off.names("song"), ["song.flac"], "no plan, no score");
        let only = plan_of(&yue2(), &row, false, lyrics, None, None, true).unwrap();
        assert_eq!(only.names("song"), ["song.abc"]);
        assert!(plan_of(&yue2(), &row, true, lyrics, None, None, true).is_err(), "Turbo makes no score alone");
        let instrumental = plan_of(&yue2(), &row, false, None, None, None, false).unwrap();
        assert!(instrumental.instrumental_plan, "YuE2 makes an instrumental through its score");
        assert!(instrumental.wire.tags.starts_with("Instrumental, piano pop, no vocals"), "{}", instrumental.wire.tags);
        assert!(plan_of(&yue2(), &row, false, None, None, Some(MusicPlan::Off), false).is_err());

        let timed: MusicCapabilities = serde_json::from_value(timed_music()).unwrap();
        let piece = plan_of(&timed, &row, false, None, Some(300), None, false).unwrap();
        assert_eq!((piece.wire.duration, piece.length_changed, piece.wire.plan), (Some(90), true, None));
        assert_eq!(piece.names("song"), ["song.flac"]);
        assert!(plan_of(&timed, &row, false, None, None, Some(MusicPlan::Full), false).is_err(), "no scores there");
        assert_eq!(plan_of(&timed, &row, false, None, None, None, false).unwrap().wire.duration, Some(60));
        let sample = crate::common::ai_service_client::mock::SAMPLE_SCORE;
        let given = cut_to_engine(&yue2(), row.music_seconds_limit(), false, "x", lyrics, None, None, None, Some(sample), false).unwrap();
        assert_eq!(given.wire.plan, Some(MusicPlan::Melody), "a score given is followed for its melody by default");
        assert_eq!(given.wire.score.as_deref().map(str::trim_end), Some(crate::common::ai_service_client::mock::SAMPLE_MELODY.trim_end()), "sent without its chords");
        let full = cut_to_engine(&yue2(), row.music_seconds_limit(), false, "x", lyrics, None, None, Some(MusicPlan::Full), Some(sample), false).unwrap();
        assert_eq!(full.wire.score.as_deref().map(str::trim_end), Some(sample.trim_end()), "kept with the plan full");
        assert!(cut_to_engine(&yue2(), row.music_seconds_limit(), false, "x", lyrics, None, None, Some(MusicPlan::Off), Some(sample), false).is_err());
    }

    /// A record goes before `X:` and is read back, the lyrics line by line;
    /// a score without one has none; the tune sent leaves it out.
    #[test]
    fn a_record_heads_the_score_and_is_read_back() {
        use crate::common::ai_service_client::mock::SAMPLE_SCORE;
        let record = ScoreRecord {
            engine: "yue2-turbo".to_string(),
            tags: "piano\npop".to_string(),
            lyrics: Some("[Verse]\nla la\n\n[Chorus]\nhey".to_string()),
            seed: 42,
            plan: Some(MusicPlan::Melody),
            source: Some("/music/a.mp3".to_string()),
        };
        let file = format!("{}{SAMPLE_SCORE}", record.preamble());
        let read = ScoreRecord::read(&file).unwrap();
        assert_eq!(read, ScoreRecord { tags: "piano pop".to_string(), ..record });
        assert_eq!(ScoreRecord::read(SAMPLE_SCORE), None);
        assert_eq!(tune_to_send(&file).unwrap(), SAMPLE_SCORE);
        let wrong = tune_to_send("X:1\nT:\nM:4/4\n").unwrap_err();
        assert!(!wrong.is_empty());
    }

    async fn run_job(work: MusicWork, names: Vec<String>) -> (Arc<UserJobManager>, super::super::UserJob) {
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let job = manager.start(7, None, Work::Music(Box::new(work)), Output { names, parent_ino: crate::common::metadata::ROOT_INODE, save: false }).unwrap();
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let ended = manager.get(&job.id, 7, false).unwrap();
        (manager, ended)
    }

    fn work_of(planned: &MusicPlanned, capabilities: MusicCapabilities, service: &str, turbo: bool, router: &FakeRouter) -> MusicWork {
        let family = if turbo { Family::Yue2Turbo } else { Family::MusicGen };
        assert_eq!(engine_name(family), service);
        MusicWork::new(planned, capabilities, family, router.client())
    }

    fn clear(job: &str) {
        let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(job));
    }

    /// A song of YuE2 alone comes back as the router's file and its score,
    /// headed by how it was made; what was asked is the router's `music` job
    /// of the parameters the plan cut, in a user's job's class; the router's job
    /// and the files it made are taken out of its store.
    #[tokio::test]
    async fn a_song_and_its_score_come_back_from_the_router() {
        let router = FakeRouter::start().await;
        let row = row("music-gen", "http://10.0.0.1:1", None);
        let planned = plan_of(&yue2(), &row, false, Some("[Verse]\nla"), None, None, false).unwrap();
        let (manager, ended) = run_job(work_of(&planned, yue2(), "music-gen", false, &router), planned.names("song")).await;
        assert_eq!(ended.state, JobState::Completed, "{:?}", ended.error);
        assert_eq!(ended.outputs.iter().map(|output| output.name.as_str()).collect::<Vec<_>>(), ["song.wav", "song.abc"]);
        let (score, _) = manager.download(&ended.id, 1).unwrap();
        let score = std::fs::read_to_string(score).unwrap();
        assert!(score.starts_with("% rag-music engine: music-gen\n"), "{score}");
        let record = ScoreRecord::read(&score).unwrap();
        assert_eq!((record.seed, record.lyrics.as_deref()), (5, Some("[Verse]\nla")));
        assert!(crate::common::music_score::parse(&score).is_ok(), "the fake's score is the dialect");
        assert!(ended.warnings.is_empty());
        let asked = router.last("jobs").unwrap();
        assert_eq!(asked.class.as_deref(), Some("user_job"));
        assert_eq!(asked.body["kind"], "music");
        let params = &asked.body["params"];
        assert_eq!((params["duration"].is_null(), params["plan"].as_str(), params["seed"].as_u64(), params["tags"].as_str()), (true, Some("full"), Some(5), Some("piano pop")));
        assert!(asked.body["model"].is_null(), "the router has not said what it has: it takes the first");
        until("the router's job and its files were never taken out", || router.jobs() == 0 && router.files() == 0).await;
        clear(&ended.id);
    }

    /// A song of YuE2-Turbo: the router is asked for the row of that engine,
    /// and the plan's `full` goes with it.
    #[tokio::test]
    async fn a_song_of_turbo_is_asked_of_the_router() {
        let router = FakeRouter::start().await;
        let row = row("yue2-turbo", "http://10.0.0.1:1", Some("a-key-of-sixteen-chars"));
        let capabilities = MusicCapabilities::yue2_turbo();
        let planned = plan_of(&capabilities, &row, true, Some("[Verse]\nla"), None, None, false).unwrap();
        let (_, ended) = run_job(work_of(&planned, capabilities, "yue2-turbo", true, &router), planned.names("song")).await;
        assert_eq!(ended.state, JobState::Completed, "{:?}", ended.error);
        assert_eq!(router.last("jobs").unwrap().body["params"]["plan"], "full");
        clear(&ended.id);
    }

    /// A cancel deletes the router's job, and leaves nothing.
    #[tokio::test]
    async fn a_cancel_deletes_the_routers_job() {
        let router = FakeRouter::start().await;
        router.set(Behavior { polls_to_finish: 1_000, ..Behavior::default() });
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let row = row("music-gen", "http://10.0.0.1:1", None);
        let planned = plan_of(&yue2(), &row, false, Some("[Verse]\nla"), None, None, false).unwrap();
        let output = Output { names: planned.names("song"), parent_ino: crate::common::metadata::ROOT_INODE, save: false };
        let job = manager.start(7, None, Work::Music(Box::new(work_of(&planned, yue2(), "music-gen", false, &router))), output).unwrap();
        until("the router never got the job", || !router.calls("jobs").is_empty()).await;
        manager.cancel(&job.id);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        assert_eq!(manager.get(&job.id, 7, false).unwrap().state, JobState::Cancelled);
        until("the router's job was never deleted", || router.jobs() == 0).await;
        assert_eq!(router.deleted_jobs().len(), 1);
        clear(&job.id);
    }

    /// A song cut at the engine's limit is kept and told, in the router's
    /// word; a score that is not the dialect is not sent.
    #[tokio::test]
    async fn what_the_engine_made_is_kept_and_told() {
        let router = FakeRouter::start().await;
        router.set(Behavior { warnings: vec!["truncated"], ..Behavior::default() });
        let row = row("music-gen", "http://10.0.0.1:1", None);
        let given = "X:1\nnot the dialect";
        assert!(matches!(cut_to_engine(&yue2(), row.music_seconds_limit(), false, "x", Some("[Verse]\nla"), None, None, None, Some(given), false), Err(StartError::BadRequest(_))));
        let planned = plan_of(&yue2(), &row, false, Some("[Verse]\nla"), None, None, false).unwrap();
        let (_, ended) = run_job(work_of(&planned, yue2(), "music-gen", false, &router), planned.names("song")).await;
        assert_eq!(ended.state, JobState::Completed, "{:?}", ended.error);
        assert_eq!(ended.warnings, ["truncated"]);
        clear(&ended.id);
    }

    /// An instrumental on YuE2: its score planned with section tags for
    /// words (a score alone on YuE2 alone, a song on Turbo), the vocal
    /// melody moved to `Ins`, then the song made of that score: two jobs of
    /// the router's. Given a score, it is moved first and made in one job.
    #[tokio::test]
    async fn an_instrumental_is_made_through_its_score() {
        use crate::common::ai_service_client::mock::SAMPLE_SCORE;
        let router = FakeRouter::start().await;
        let row_alone = row("music-gen", "http://10.0.0.1:1", None);
        let planned = plan_of(&yue2(), &row_alone, false, None, None, None, false).unwrap();
        let (manager, ended) = run_job(work_of(&planned, yue2(), "music-gen", false, &router), planned.names("song")).await;
        assert_eq!(ended.state, JobState::Completed, "{:?}", ended.error);
        let asked = router.calls("jobs");
        assert_eq!(asked.len(), 2);
        assert_eq!(asked[0].body["params"]["only_score"], true, "YuE2 alone plans with a score alone");
        let sent = &asked[1].body["params"];
        assert_eq!(sent["lyrics"], "[Verse]\n\n[Chorus]\n", "the moved score's sections are its words");
        let moved = crate::common::music_score::parse(sent["score"].as_str().unwrap()).unwrap().summary();
        assert_eq!((moved.vocal_notes, moved.ins_notes > 0), (0, true), "the vocal melody is the instrument's");
        let (score, _) = manager.download(&ended.id, 1).unwrap();
        assert_eq!(ScoreRecord::read(&std::fs::read_to_string(score).unwrap()).unwrap().lyrics, None);
        clear(&ended.id);

        let router = FakeRouter::start().await;
        let row_turbo = row("yue2-turbo", "http://10.0.0.1:1", Some("a-key-of-sixteen-chars"));
        let capabilities = MusicCapabilities::yue2_turbo();
        let planned = plan_of(&capabilities, &row_turbo, true, None, None, None, false).unwrap();
        let (_, ended) = run_job(work_of(&planned, capabilities, "yue2-turbo", true, &router), planned.names("song")).await;
        assert_eq!(ended.state, JobState::Completed, "{:?}", ended.error);
        let asked = router.calls("jobs");
        assert_eq!(asked.len(), 2, "Turbo plans by making a song, then makes the instrumental");
        assert!(asked[0].body["params"]["only_score"].is_null() && asked[1].body["params"]["score"].as_str().is_some());
        clear(&ended.id);

        let given = cut_to_engine(&yue2(), row_alone.music_seconds_limit(), false, "piano", None, None, Some(1), None, Some(SAMPLE_SCORE), false).unwrap();
        assert!(!given.instrumental_plan);
        assert_eq!(given.wire.lyrics.as_deref(), Some("[Verse]\n\n[Chorus]\n"));
        assert_eq!(given.wire.plan, Some(MusicPlan::Full), "the chords are kept");
    }

    /// A pair on YuE2-Turbo: two songs from the seed and the next, each with
    /// its score and its own seed in the record; a pair only there, of
    /// lyrics or a score. One of the two failed leaves the other, told.
    #[tokio::test]
    async fn a_pair_is_two_songs_and_one_may_fail() {
        use crate::common::ai_service_client::mock::{wav_bytes, SAMPLE_SCORE};
        let router = FakeRouter::start().await;
        let row_turbo = row("yue2-turbo", "http://10.0.0.1:1", Some("a-key-of-sixteen-chars"));
        let capabilities = MusicCapabilities::yue2_turbo();
        let lyrics = Some("[Verse]\nla");
        let pair = plan_of(&capabilities, &row_turbo, true, lyrics, None, None, false).unwrap().with_candidates(2, true, false).unwrap();
        assert_eq!(pair.names("song"), ["song-1.flac", "song-1.abc", "song-2.flac", "song-2.abc"]);
        let alone = AiEndpoint::new("music-gen", "http://10.0.0.1:1", "g");
        assert!(plan_of(&yue2(), &alone, false, lyrics, None, None, false).unwrap().with_candidates(2, false, false).is_err());
        assert!(plan_of(&capabilities, &row_turbo, true, None, None, None, false).unwrap().with_candidates(2, true, false).is_err(), "not an instrumental planned first");
        assert!(plan_of(&capabilities, &row_turbo, true, lyrics, None, None, false).unwrap().with_candidates(2, true, true).is_err(), "not a cover");
        let song = |number: usize| {
            [
                (format!("music-{number}.wav"), "audio/wav".to_string(), wav_bytes(72_000)),
                (format!("score-{number}.abc"), "text/vnd.abc".to_string(), SAMPLE_SCORE.as_bytes().to_vec()),
            ]
        };
        router.set(Behavior { outputs: Some(song(1).into_iter().chain(song(2)).collect()), ..Behavior::default() });
        let (manager, ended) = run_job(work_of(&pair, capabilities.clone(), "yue2-turbo", true, &router), pair.names("song")).await;
        assert_eq!(ended.state, JobState::Completed, "{:?}", ended.error);
        assert_eq!(router.last("jobs").unwrap().body["params"]["candidates"], 2);
        assert_eq!(ended.outputs.iter().map(|output| output.name.as_str()).collect::<Vec<_>>(), ["song-1.wav", "song-1.abc", "song-2.wav", "song-2.abc"]);
        let (second, _) = manager.download(&ended.id, 3).unwrap();
        assert_eq!(ScoreRecord::read(&std::fs::read_to_string(second).unwrap()).unwrap().seed, 6, "the second is sung from the next seed");
        clear(&ended.id);

        router.set(Behavior { outputs: Some(song(1).into_iter().collect()), warnings: vec!["partial_failed"], ..Behavior::default() });
        let (_, ended) = run_job(work_of(&pair, capabilities, "yue2-turbo", true, &router), pair.names("song")).await;
        assert_eq!(ended.state, JobState::Completed, "{:?}", ended.error);
        assert_eq!(ended.outputs.iter().map(|output| output.name.as_str()).collect::<Vec<_>>(), ["song-1.wav", "song-1.abc"]);
        assert_eq!(ended.warnings, ["candidate_failed"]);
        clear(&ended.id);
    }

    /// A cover of a recording: the part asked is made a FLAC by ffmpeg and
    /// put in the router's store (never the user's file), and the router is
    /// asked for a `cover` of it with the words, the style and the seed.
    #[tokio::test]
    async fn a_cover_is_sent_as_a_flac_made_from_the_recording() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let router = FakeRouter::start().await;
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-cover-test").unwrap();
        let recording = dir.path().join("song.wav");
        std::fs::write(&recording, crate::common::ai_service_client::mock::wav_bytes(48_000)).unwrap();
        let row = row("yue2-turbo", "http://10.0.0.1:1", Some("a-key-of-sixteen-chars"));
        let capabilities = MusicCapabilities::yue2_turbo();
        let planned = plan_of(&capabilities, &row, true, Some("[Verse]\nla"), None, Some(MusicPlan::Melody), false).unwrap();
        let cover = CoverInput { read: crate::storage::local_read::LocalRead::at(recording), start: 0.0, seconds: 2.0 };
        let work = work_of(&planned, capabilities, "yue2-turbo", true, &router).with_cover(cover);
        let (_, ended) = run_job(work, planned.names("song")).await;
        assert_eq!(ended.state, JobState::Completed, "{:?}", ended.error);
        let uploaded = router.uploads();
        assert_eq!(uploaded.len(), 1);
        assert!(uploaded[0].starts_with(b"fLaC"), "the router is given FLAC");
        let asked = router.last("jobs").unwrap();
        assert_eq!(asked.body["kind"], "cover");
        assert!(asked.body["input"]["file_id"].as_str().is_some());
        assert_eq!(asked.body["params"]["lyrics"], "[Verse]\nla");
        assert!(asked.body["params"]["plan"].is_null(), "a cover follows the melody of the recording");
        until("the input was never taken out of the router", || router.files() == 0).await;
        clear(&ended.id);
    }

    /// A job that fails on the router fails, with the router's reason in words.
    #[tokio::test]
    async fn a_failure_on_the_router_says_why() {
        let router = FakeRouter::start().await;
        router.set(Behavior { fail_code: Some("engine_failed"), ..Behavior::default() });
        let row = row("yue2-turbo", "http://10.0.0.1:1", Some("a-key-of-sixteen-chars"));
        let capabilities = MusicCapabilities::yue2_turbo();
        let planned = plan_of(&capabilities, &row, true, Some("[Verse]\nla"), None, None, false).unwrap();
        let (_, ended) = run_job(work_of(&planned, capabilities, "yue2-turbo", true, &router), planned.names("song")).await;
        assert_eq!(ended.state, JobState::Failed);
        assert_eq!(ended.error.as_deref(), Some("The AI engine failed"));
        until("the router's job was never taken out", || router.jobs() == 0).await;
    }
}
