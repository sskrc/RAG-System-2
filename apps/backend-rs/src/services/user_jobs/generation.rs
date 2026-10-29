//! Starting a generation: images from a prompt, music from tags and lyrics
//! (and its score), on an engine of the asked family
//! (chat-features-2026-10-22.md N, R; yue2-music-backends-2026-10-29.md).
//!
//! What the user's job is, `remote_ai` runs. What is here is what comes
//! before it, and the API and the chat both ask for it: the row the use
//! goes to (no row, no generation), the request cut to the row's limits, the
//! folder the files go into (the user's to write), and the names they will
//! have there.

use super::music::{cut_to_engine, MusicWork};
use super::remote_ai::{ExpectedOutput, OutputCheck, RemoteAiWork, RemoteStart};
use super::{Output, StartError, UserJob, Work};
use crate::common::ai_service_client::heavy::IMAGE_OUTPUT_MAX_BYTES;
use crate::common::ai_service_client::music::{MusicEngine, MusicPlan};
use crate::common::ai_service_client::{ImageRequest, OutputShape};
use crate::common::ai_services::Family;
use crate::common::config::AiEndpoint;
use std::time::Duration;

/// The protocol's text limits (docs/ai-service-protocols.md).
pub const PROMPT_MAX_CHARS: usize = 4_000;
/// How long a music engine not asked yet by the liveness round may take to
/// say what it makes.
const CAPABILITIES_TIMEOUT: Duration = Duration::from_secs(10);
/// The most bytes a picture of `width` x `height` may be: its pixels at 16
/// bits of four channels, which no PNG of that size is larger than but for
/// its headers, and a megabyte over. A bound of what was asked for, not the
/// protocol's 64 MiB, so the disk floor is asked for what could be written.
fn picture_bytes_limit(width: u32, height: u32) -> u64 {
    (u64::from(width) * u64::from(height) * 8 + (1 << 20)).min(IMAGE_OUTPUT_MAX_BYTES)
}

/// The longest stem a file name gets from the user's words.
const NAME_STEM_MAX_CHARS: usize = 40;

#[derive(Debug, Clone, PartialEq)]
pub struct ImageAsk {
    pub prompt: String,
    pub negative: Option<String>,
    pub width: u32,
    pub height: u32,
    pub count: u32,
    pub seed: Option<u32>,
    pub steps: Option<u32>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MusicAsk {
    /// The engine's family: `MusicGen` (YuE2 alone, or another engine of the
    /// protocol) or `Yue2Turbo`, the chat's two tools.
    pub family: Family,
    pub tags: String,
    /// None: an instrumental.
    pub lyrics: Option<String>,
    /// Seconds, for an engine that makes the length it is asked.
    pub duration: Option<u32>,
    /// None: the backend picks one (YuE2-Turbo's own default is one fixed
    /// value, which would make the same song again).
    pub seed: Option<u32>,
    pub plan: Option<MusicPlan>,
    /// A score to follow instead of one the engine writes.
    pub score: Option<String>,
    /// Only the score, no sound.
    pub only_score: bool,
    /// Where the score came from (a file, the score an edit is based on),
    /// for the record the made score is headed with.
    pub source: Option<String>,
    /// Songs from one request: 2 is a pair to choose from (YuE2-Turbo).
    pub candidates: u8,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Ask {
    Image(ImageAsk),
    Music(MusicAsk),
}

/// Where the made files go.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Destination {
    /// Into the folder with this inode, one by one when they are made.
    Folder(u64),
    /// Kept as the job's own files, for the caller to take (the chat files
    /// them under the conversation, chat-generation-output-2026-10-25.md):
    /// nothing is written to the user's storage.
    Kept,
}

/// A recording a song is a cover of (YuE2-Turbo's covers): its melody is
/// transcribed and sung with new words in a new style.
pub struct CoverRequest {
    pub source: std::sync::Arc<crate::common::inode::Inode>,
    /// Its path, for the score's record.
    pub path: String,
    /// The part of it used, in seconds; from its start, and up to the
    /// engine's longest piece, by default.
    pub start: Option<f64>,
    pub end: Option<f64>,
}

pub struct GenerationRequest {
    pub ask: Ask,
    /// A music ask that covers a recording.
    pub cover: Option<CoverRequest>,
    pub destination: Destination,
    /// What the file names are made of (a title the user or the model
    /// gave); the prompt's first words when none.
    pub stem: Option<String>,
    /// A chat tool waits for the job inside its turn (see
    /// `RemoteAiWork::beside_turn`).
    pub beside_turn: bool,
}

/// What was asked, as it was cut to the row: the caller tells the user when
/// it is not what they asked.
#[derive(Debug, Clone, PartialEq)]
pub enum Fitted {
    Image { width: u32, height: u32, count: u32, changed: bool },
    /// `seconds` none: the length follows the lyrics (and `changed` says a
    /// length was asked and not used).
    Music { seconds: Option<u32>, changed: bool },
}

pub struct Started {
    pub job: UserJob,
    pub fitted: Fitted,
}

/// `ask` cut to what `row` allows: the longest side and the count at the
/// row's limits, the picture's shape kept, both sides a multiple of 16 and
/// at least 64.
pub fn fit_image(ask: &ImageAsk, row: &AiEndpoint) -> ImageAsk {
    let limit = row.image_side_limit();
    let side = |value: u32| (value.clamp(crate::common::config::MIN_IMAGE_SIDE, crate::common::config::MAX_IMAGE_SIDE_BOUND) / 16 * 16).max(crate::common::config::MIN_IMAGE_SIDE);
    let (mut width, mut height) = (side(ask.width), side(ask.height));
    let longest = width.max(height);
    if longest > limit {
        // Proportionally, so a wide picture stays wide.
        let shrink = |value: u32| ((u64::from(value) * u64::from(limit) / u64::from(longest)) as u32 / 16 * 16).max(crate::common::config::MIN_IMAGE_SIDE);
        (width, height) = (shrink(width), shrink(height));
    }
    ImageAsk { width, height, count: ask.count.clamp(1, row.image_count_limit()), ..ask.clone() }
}

/// Whether `row` makes what `ask` asks for without cutting it.
fn takes_whole(ask: &Ask, row: &AiEndpoint) -> bool {
    match ask {
        Ask::Image(ask) => ask.count <= row.image_count_limit() && ask.width.max(ask.height) <= row.image_side_limit(),
        Ask::Music(ask) => ask.duration.is_none_or(|seconds| seconds <= row.music_seconds_limit()),
    }
}

/// A piece of a file name from the user's words: letters and digits as they
/// are, any run of the rest one `-`, at most [`NAME_STEM_MAX_CHARS`]; the
/// fallback when nothing is left.
pub fn name_stem(text: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut pending_dash = false;
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            out.push(ch);
            if out.chars().count() >= NAME_STEM_MAX_CHARS {
                break;
            }
        } else {
            pending_dash = true;
        }
    }
    if out.is_empty() {
        fallback.to_string()
    } else {
        out
    }
}

/// The names of `count` pictures under `stem`: `stem.png`, or
/// `stem-1.png`, `stem-2.png`, ...
fn image_names(stem: &str, count: u32) -> Vec<String> {
    if count == 1 {
        vec![format!("{stem}.png")]
    } else {
        (1..=count).map(|index| format!("{stem}-{index}.png")).collect()
    }
}

/// The first of `stem`, `stem (2)`, `stem (3)`, ... whose names are all
/// free in the folder: a generation does not land next to the files of
/// another with the same words, mixing the two.
fn free_names(
    app: &crate::services::context::AppContext,
    parent_ino: u64,
    stem: &str,
    names_of: impl Fn(&str) -> Vec<String>,
) -> Result<Vec<String>, StartError> {
    for attempt in 1..=99u32 {
        let candidate = if attempt == 1 { stem.to_string() } else { format!("{stem} ({attempt})") };
        let names = names_of(&candidate);
        let mut taken = false;
        for name in &names {
            if app.metadata.lookup(parent_ino, name).map_err(|error| StartError::Failed(error.to_string()))?.is_some() {
                taken = true;
                break;
            }
        }
        if !taken {
            return Ok(names);
        }
    }
    Err(StartError::BadRequest("The folder already has many files of that name; give another title".to_string()))
}

/// The names the files take at `destination`: free ones in a folder, the
/// plain ones when the job keeps them (they are in its own directory).
fn names_in(
    app: &crate::services::context::AppContext,
    destination: Destination,
    stem: &str,
    names_of: impl Fn(&str) -> Vec<String>,
) -> Result<Vec<String>, StartError> {
    match destination {
        Destination::Folder(parent_ino) => free_names(app, parent_ino, stem, names_of),
        Destination::Kept => Ok(names_of(stem)),
    }
}

fn too_long(what: &str, max: usize) -> StartError {
    StartError::BadRequest(format!("{what} is at most {max} characters"))
}

/// Start the generation `request` asks for, for `uid`, on the engine of one
/// of the rows of its family (`services::row_choice`). The files go into the folder one by one when they
/// are made (`UserJobManager::finish`).
pub async fn start_generation(
    app: &crate::services::context::AppContext,
    uid: u32,
    request: GenerationRequest,
) -> Result<Started, StartError> {
    let settings = app.settings.current();
    let rows = settings.family_rows(match &request.ask {
        Ask::Image(_) => Family::ImageGen,
        Ask::Music(ask) => ask.family,
    });
    if rows.is_empty() {
        return Err(StartError::Disabled);
    }
    // A row that takes the request whole first; else any, and it is cut to
    // the row's limits.
    let whole: Vec<AiEndpoint> = rows.iter().filter(|row| takes_whole(&request.ask, row)).cloned().collect();
    let candidates = if whole.is_empty() { rows } else { whole };
    let (row, row_use) = app.row_choice.pick(&app.liveness, &candidates).map(|(row, used)| (row.clone(), used)).ok_or(StartError::Disabled)?;

    if let Destination::Folder(parent_ino) = request.destination {
        let parent = app
            .metadata
            .get_inode(parent_ino)
            .map_err(|error| StartError::Failed(error.to_string()))?
            .ok_or(StartError::NotFound("Output folder not found"))?;
        if parent.kind != crate::common::inode::FileKind::Directory {
            return Err(StartError::BadRequest("The destination is not a folder".to_string()));
        }
        app.files.policy().require_write(&parent, uid).map_err(|_| StartError::Denied)?;
    }

    let (start, expect, names, fitted) = match &request.ask {
        Ask::Image(ask) => {
            if ask.prompt.trim().is_empty() {
                return Err(StartError::BadRequest("The prompt is empty".to_string()));
            }
            if ask.prompt.chars().count() > PROMPT_MAX_CHARS {
                return Err(too_long("The prompt", PROMPT_MAX_CHARS));
            }
            if ask.negative.as_ref().is_some_and(|text| text.chars().count() > PROMPT_MAX_CHARS) {
                return Err(too_long("The negative prompt", PROMPT_MAX_CHARS));
            }
            let fit = fit_image(ask, &row);
            let changed = (fit.width, fit.height, fit.count) != (ask.width, ask.height, ask.count);
            let stem = name_stem(request.stem.as_deref().unwrap_or(&ask.prompt), "image");
            let names = names_in(app, request.destination, &stem, |stem| image_names(stem, fit.count))?;
            let expect = (0..fit.count)
                .map(|_| ExpectedOutput {
                    check: OutputCheck::Picture { max_side: row.image_side_limit() },
                    ..ExpectedOutput::new(None, OutputShape::Png, picture_bytes_limit(fit.width, fit.height))
                })
                .collect();
            let fitted = Fitted::Image { width: fit.width, height: fit.height, count: fit.count, changed };
            let wire = ImageRequest {
                prompt: fit.prompt.trim().to_string(),
                negative: fit.negative.filter(|text| !text.trim().is_empty()),
                width: fit.width,
                height: fit.height,
                count: fit.count,
                seed: fit.seed,
                steps: fit.steps,
            };
            (RemoteStart::Image(wire), expect, names, fitted)
        }
        Ask::Music(ask) => {
            let engine = MusicEngine::for_row(app.clients.ai.clone(), &row).ok_or_else(|| StartError::Failed("the row makes no music".to_string()))?;
            let capabilities = match app.liveness.music_capabilities(&row.service, &row.url) {
                Some(capabilities) => capabilities,
                None => engine
                    .capabilities(CAPABILITIES_TIMEOUT)
                    .await
                    .map_err(|error| StartError::Failed(format!("The music engine did not say what it makes: {error}")))?,
            };
            let cover = match request.cover {
                Some(cover) => Some(cover_input(app, uid, cover, engine.is_turbo(), capabilities.max_seconds).await?),
                None => None,
            };
            if cover.is_some() && ask.lyrics.as_deref().is_none_or(|lyrics| lyrics.trim().is_empty()) {
                return Err(StartError::BadRequest("A cover is sung: give lyrics with section tags ([Verse], [Chorus])".to_string()));
            }
            let planned = cut_to_engine(
                &capabilities,
                &row,
                engine.is_turbo(),
                &ask.tags,
                ask.lyrics.as_deref(),
                ask.duration,
                ask.seed,
                // A cover follows the transcribed melody, its accompaniment
                // free (Turbo's covers are `cot: melody`).
                if cover.is_some() { Some(MusicPlan::Melody) } else { ask.plan },
                ask.score.as_deref(),
                ask.only_score,
            )?
            .with_candidates(ask.candidates, engine.is_turbo(), cover.is_some())?;
            let stem = name_stem(request.stem.as_deref().unwrap_or(&ask.tags), "music");
            let names = names_in(app, request.destination, &stem, |stem| planned.names(stem))?;
            let fitted = Fitted::Music { seconds: planned.seconds, changed: planned.length_changed };
            let mut work = MusicWork::new(&planned, capabilities, row, settings.ai_endpoints.clone(), app.clients.clone(), Some(row_use));
            if let Some(source) = &ask.source {
                work = work.with_source(source.clone());
            }
            if let Some((input, path)) = cover {
                work = work.with_cover(input).with_source(path);
            }
            if request.beside_turn {
                work = work.beside_turn();
            }
            let job = app.user_jobs.start(uid, None, Work::Music(Box::new(work)), output_of(request.destination, names))?;
            return Ok(Started { job, fitted });
        }
    };
    let mut work = RemoteAiWork::new(start, expect, row, settings.ai_endpoints.clone(), app.clients.clone()).map_err(StartError::Failed)?.counting(row_use);
    if request.beside_turn {
        work = work.beside_turn();
    }
    let job = app.user_jobs.start(uid, None, Work::RemoteAi(Box::new(work)), output_of(request.destination, names))?;
    Ok(Started { job, fitted })
}

/// The recording of a cover, checked and held: the user's to see, a sound or
/// a video, its part within the engine's longest piece.
async fn cover_input(
    app: &crate::services::context::AppContext,
    uid: u32,
    cover: CoverRequest,
    turbo: bool,
    max_seconds: u32,
) -> Result<(super::music::CoverInput, String), StartError> {
    if !turbo {
        return Err(StartError::BadRequest("Only YuE2-Turbo makes covers of a recording".to_string()));
    }
    let source = cover.source;
    if !crate::services::access::check_visible(app, &source, uid) || source.kind != crate::common::inode::FileKind::File {
        return Err(StartError::NotFound("Source file not found"));
    }
    // Opened now and held by the job (SR-93).
    let read = app.files.read(&source).map_err(|_| StartError::NotFound("Physical file not found"))?;
    let extension = crate::common::media_types::extension_lower(&source.name).unwrap_or_default();
    let media_type = crate::common::media_types::conversion_media_type_at(&extension, read.path()).await;
    if !matches!(media_type, Some("audio" | "video")) {
        return Err(StartError::Unsupported("A cover is made of a sound or a video's sound".to_string()));
    }
    let length = crate::common::media_probe::probe_media(read.path())
        .await
        .and_then(|probe| probe.duration)
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
        .ok_or_else(|| StartError::Unsupported("The length of the sound could not be read".to_string()))?;
    let start = cover.start.unwrap_or(0.0).max(0.0);
    let longest = f64::from(max_seconds);
    let end = cover.end.unwrap_or((start + longest).min(length)).min(length);
    if end <= start {
        return Err(StartError::BadRequest(format!("The part to cover is empty: the sound is {} s long", length.round())));
    }
    if end - start > longest + 0.5 {
        return Err(StartError::BadRequest(format!(
            "The part to cover is {} s; the engine sings at most {} s: choose start and end",
            (end - start).round(),
            max_seconds
        )));
    }
    Ok((super::music::CoverInput { read, start, seconds: end - start }, cover.path))
}

/// Where the files of `names` go.
fn output_of(destination: Destination, names: Vec<String>) -> Output {
    match destination {
        Destination::Folder(parent_ino) => Output { names, parent_ino, save: true },
        Destination::Kept => Output { names, parent_ino: 0, save: false },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(side: u32, count: u32, seconds: u32) -> AiEndpoint {
        AiEndpoint {
            max_image_side: Some(side),
            max_images: Some(count),
            max_duration: Some(seconds),
            ..AiEndpoint::new("image-gen", "http://10.0.0.5:9000", "remote1")
        }
    }

    fn ask(width: u32, height: u32, count: u32) -> ImageAsk {
        ImageAsk { prompt: "a lighthouse".to_string(), negative: None, width, height, count, seed: Some(7), steps: None }
    }

    /// The size is cut to the row's longest side with the shape kept, the
    /// count to its count; what is within stays as it is.
    #[test]
    fn a_picture_is_cut_to_the_rows_limits() {
        let row = row(1024, 4, 60);
        let same = fit_image(&ask(1024, 768, 2), &row);
        assert_eq!((same.width, same.height, same.count), (1024, 768, 2));
        let wide = fit_image(&ask(2048, 1024, 9), &row);
        assert_eq!((wide.width, wide.height, wide.count), (1024, 512, 4));
        let odd = fit_image(&ask(1000, 700, 1), &row);
        assert_eq!((odd.width, odd.height), (992, 688), "a multiple of 16");
        let tiny = fit_image(&ask(10, 5000, 0), &row);
        assert_eq!((tiny.width, tiny.height, tiny.count), (64, 1024, 1));
        assert_eq!(tiny.seed, Some(7), "what is not a limit is kept");
    }

    /// What the disk floor is asked for is what could be written for what
    /// was asked, never more than the protocol's limit.
    #[test]
    fn the_bytes_a_generation_may_write_follow_what_was_asked() {
        use crate::common::ai_service_client::heavy::MUSIC_OUTPUT_MAX_BYTES;
        use crate::services::user_jobs::music::music_bytes_limit;
        assert_eq!(picture_bytes_limit(1024, 1024), 1024 * 1024 * 8 + (1 << 20));
        assert_eq!(picture_bytes_limit(4096, 4096), IMAGE_OUTPUT_MAX_BYTES);
        assert!(music_bytes_limit(30) < music_bytes_limit(120));
        assert_eq!(music_bytes_limit(600), MUSIC_OUTPUT_MAX_BYTES);
    }

    #[test]
    fn a_name_comes_from_the_words_and_not_from_the_path() {
        assert_eq!(name_stem("a lighthouse at dawn", "image"), "a-lighthouse-at-dawn");
        assert_eq!(name_stem("朝の灯台、霧", "image"), "朝の灯台-霧");
        assert_eq!(name_stem("../../etc/passwd", "image"), "etc-passwd");
        assert_eq!(name_stem("  !!  ", "image"), "image");
        assert_eq!(name_stem(&"x".repeat(100), "image").chars().count(), NAME_STEM_MAX_CHARS);
        assert_eq!(image_names("a", 1), ["a.png"]);
        assert_eq!(image_names("a", 3), ["a-1.png", "a-2.png", "a-3.png"]);
    }
}
