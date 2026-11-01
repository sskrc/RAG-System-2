//! The chat's music tools (yue2-music-backends-2026-10-29.md): `generate_music`
//! on a `music-gen` engine (YuE2 alone) and `generate_music_turbo` on
//! YuE2-Turbo, two tools the model picks between, each offered while its
//! engine answers.
//!
//! What is here is what the two share before the job (`generation` runs
//! it): the call read into an ask, an edit's score and what it inherits
//! from the one it is based on (its record: the words, the seed), and the
//! difference the edit makes, in words for the card and for the model. The
//! scores are read by the one reader of YuE2's dialect (`music_score`).

use super::*;
use crate::common::ai_service_client::music::{MusicCapabilities, MusicPlan};
use crate::common::ai_services::Family;
use crate::common::music_score::{self, Comparison, Score};
use crate::services::user_jobs::generation::{CoverRequest, MusicAsk};
use crate::services::user_jobs::music::ScoreRecord;
use super::generation::number;

/// The most bytes of a score file a call reads.
const SCORE_FILE_MAX_BYTES: u64 = 256 * 1024;

/// The family of a music tool's engine.
pub(super) fn family_of(tool: MediaTool) -> Option<Family> {
    match tool {
        MediaTool::GenerateMusic => Some(Family::MusicGen),
        MediaTool::GenerateMusicTurbo | MediaTool::CoverMusic => Some(Family::Yue2Turbo),
        _ => None,
    }
}

/// What the engines of `family` make, as the liveness round found the first
/// that said: the tool is described by it. YuE2's when none has said yet (a
/// row not asked yet counts as up); the job is cut by its engine's own.
pub(super) fn capabilities_of(settings: &crate::common::settings::Settings, liveness: &dyn Reachability, family: Family) -> MusicCapabilities {
    settings
        .family_rows(family)
        .iter()
        .find_map(|row| liveness.music_capabilities(&row.service, &row.url))
        .unwrap_or_else(MusicCapabilities::yue2_turbo)
}

/// A call read: the ask, and for an edit the difference it makes.
pub(super) struct MusicCall {
    pub(super) ask: MusicAsk,
    /// What the edit changes against the score it is based on, and what a
    /// score file's making changed, in words.
    pub(super) edit: Option<String>,
}

/// The recording a `cover_music` call covers: its path, or at a card's
/// click (`pinned`) the file the card pinned, which must still be there for
/// the user; a sound or a video; the part of it (`start`, `end`).
pub(super) async fn cover_source(state: &ChatContext, uid: u32, args: &Value, pinned: bool) -> Result<CoverRequest, ToolError> {
    let (inode, path) = if pinned {
        let (inode, _, path) = super::tools::resolve_pinned_image_upscale_source(state, uid, args).await?;
        (inode, path)
    } else {
        let path = field_str(args, "source").ok_or_else(|| ToolError::from("source is required".to_string()))?;
        if !path.starts_with('/') {
            return Err("source は / から始まるストレージ絶対 path で指定してください".to_string().into());
        }
        let path = normalize_virtual_path(path);
        (resolve_inode_by_path(state, &path, uid).await?, path)
    };
    if inode.kind == FileKind::Directory {
        return Err("source はファイルである必要があります".to_string().into());
    }
    let sound = crate::common::media_types::extension_lower(&inode.name)
        .and_then(|extension| crate::common::media_types::conversion_extensions_map().get(&extension).cloned())
        .is_some_and(|kind| kind == "audio" || kind == "video");
    if !sound {
        return Err(ToolError::final_error("カバーにできるのは、音声か動画のファイルです"));
    }
    let clock = |key: &str| args.get(key).and_then(super::media::parse_clock);
    Ok(CoverRequest { source: inode, path, start: clock("start"), end: clock("end") })
}

/// A file the call names: one of the user's (`/...`) or one the chat keeps
/// (its id), at most `max_bytes`. Its bytes, its name, and where it is.
async fn read_named(state: &ChatContext, uid: u32, reference: &str, max_bytes: u64) -> Result<(Vec<u8>, String, String), ToolError> {
    let reference = reference.trim();
    let (path, name, place) = if reference.starts_with('/') {
        let path = normalize_virtual_path(reference);
        let inode = resolve_inode_by_path(state, &path, uid).await?;
        if inode.kind == FileKind::Directory {
            return Err(ToolError::final_error(format!("楽譜はファイルで指定してください: {path}")));
        }
        if inode.size > max_bytes {
            return Err(ToolError::final_error(format!("楽譜のファイルが大きすぎます: {path}")));
        }
        let read = state.app.files.read(&inode).map_err(|error| error.to_string())?;
        (read.path().to_path_buf(), inode.name.clone(), path)
    } else {
        // Only the user's own conversations' files are found.
        let Some((session_id, row)) = state.app.ai_chat_store.get_attachment(reference, uid).map_err(|error| error.to_string())? else {
            return Err(ToolError::final_error(format!("その楽譜はありません: {reference} (ファイルの path か、チャット欄のファイルの id を渡します)")));
        };
        if row.size as u64 > max_bytes {
            return Err(ToolError::final_error("楽譜のファイルが大きすぎます"));
        }
        let path = state
            .app.storage
            .ai_chat_attachment_paths(&session_id, &row.id)
            .into_iter()
            .find(|path| path.exists())
            .ok_or_else(|| ToolError::from("ファイルの実体が見つかりません".to_string()))?;
        (path, row.name.clone(), reference.to_string())
    };
    let bytes = tokio::fs::read(&path).await.map_err(|error| error.to_string())?;
    if bytes.len() as u64 > max_bytes {
        return Err(ToolError::final_error("楽譜のファイルが大きすぎます"));
    }
    Ok((bytes, name, place))
}

/// A score file the call names (an edit's `based_on`): YuE2's dialect as
/// text, and where it is.
async fn read_score(state: &ChatContext, uid: u32, reference: &str) -> Result<(String, String), ToolError> {
    let (bytes, _, place) = read_named(state, uid, reference, SCORE_FILE_MAX_BYTES).await?;
    Ok((String::from_utf8(bytes).map_err(|_| ToolError::final_error("楽譜が UTF-8 の文字ではありません"))?, place))
}

/// A score a song is made of (`score_path`): YuE2's dialect as it is, or a
/// MusicXML or MIDI file's melody made one (`music_score::import_*`), with
/// what the making changed and the file's words, as a draft.
struct ScoreSource {
    text: String,
    place: String,
    lyrics_draft: Option<String>,
    notes: Vec<String>,
}

async fn read_score_source(state: &ChatContext, uid: u32, reference: &str, track: Option<usize>) -> Result<ScoreSource, ToolError> {
    let (bytes, name, place) = read_named(state, uid, reference, music_score::MAX_IMPORT_BYTES as u64).await?;
    let extension = crate::common::media_types::extension_lower(&name).unwrap_or_default();
    let imported = match extension.as_str() {
        "musicxml" | "xml" | "mxl" => music_score::import_musicxml(&bytes),
        "mid" | "midi" => music_score::import_midi(&bytes, track),
        _ => {
            if bytes.len() as u64 > SCORE_FILE_MAX_BYTES {
                return Err(ToolError::final_error("楽譜のファイルが大きすぎます"));
            }
            let text = String::from_utf8(bytes).map_err(|_| ToolError::final_error("楽譜が UTF-8 の文字ではありません"))?;
            return Ok(ScoreSource { text, place, lyrics_draft: None, notes: Vec::new() });
        }
    }
    .map_err(|problems| {
        let shown: Vec<String> = problems.iter().take(5).map(ToString::to_string).collect();
        ToolError::final_error(format!("{name} を YuE2 の楽譜にできませんでした:\n{}", shown.join("\n")))
    })?;
    let mut notes: Vec<String> = imported.warnings.iter().map(|warning| format!("{name} から楽譜にするとき: {warning}")).collect();
    notes.insert(0, format!("{name} の {} を旋律にしました", imported.source_part));
    Ok(ScoreSource { text: imported.abc, place, lyrics_draft: imported.lyrics_draft, notes })
}

/// A score read for its music, or why it is not YuE2's dialect.
fn score_of(text: &str) -> Result<Score, ToolError> {
    music_score::parse(text).map_err(|problems| {
        let shown: Vec<String> = problems.iter().take(8).map(ToString::to_string).collect();
        ToolError::from(format!("楽譜が YuE2 の ABC の方言として読めません。直してから呼んでください:\n{}", shown.join("\n")))
    })
}

/// The call's ask: what it says, and for an edit (`based_on`) what it does
/// not say taken from the score it is based on — the style, the words, the
/// seed and the score itself.
pub(super) async fn music_call(state: &ChatContext, uid: u32, tool: MediaTool, args: &Value) -> Result<MusicCall, ToolError> {
    let family = family_of(tool).ok_or_else(|| ToolError::from("not a music tool".to_string()))?;
    if tool == MediaTool::CoverMusic {
        // A cover sings the recording's melody: the words and the style are
        // the call's, nothing is inherited.
        let tags = field_str(args, "tags").ok_or_else(|| ToolError::from("tags is required".to_string()))?.to_string();
        let lyrics = field_str(args, "lyrics").filter(|text| !text.trim().is_empty()).map(str::to_string).ok_or_else(|| {
            ToolError::from("lyrics is required: 元の歌詞は media_transcript で聞き取れます。見出し ([Verse] [Chorus]) を付けて渡してください".to_string())
        })?;
        let ask = MusicAsk {
            family,
            tags,
            lyrics: Some(lyrics),
            duration: None,
            seed: number(args, "seed").and_then(|seed| u32::try_from(seed).ok()),
            plan: Some(MusicPlan::Melody),
            score: None,
            only_score: false,
            source: None,
            candidates: 1,
        };
        return Ok(MusicCall { ask, edit: None });
    }
    let base = match field_str(args, "based_on") {
        Some(reference) => Some(read_score(state, uid, reference).await?),
        None => None,
    };
    let record = base.as_ref().and_then(|(text, _)| ScoreRecord::read(text));
    let mut notes = Vec::new();
    let mut lyrics_draft = None;
    let given = match (field_str(args, "score").filter(|text| !text.trim().is_empty()), field_str(args, "score_path")) {
        (Some(text), _) => Some((text.to_string(), None)),
        (None, Some(path)) => {
            let track = number(args, "track").and_then(|track| usize::try_from(track).ok());
            let source = read_score_source(state, uid, path, track).await?;
            notes = source.notes;
            lyrics_draft = source.lyrics_draft;
            Some((source.text, Some(source.place)))
        }
        (None, None) => None,
    };
    let given_is_new = given.is_some();
    let (score, source) = match given.or_else(|| base.as_ref().map(|(text, path)| (text.clone(), Some(path.clone())))) {
        Some((text, source)) => (Some(text), source),
        None => (None, None),
    };
    let read = score.as_deref().map(score_of).transpose()?;
    let tags = field_str(args, "tags")
        .map(str::to_string)
        .or_else(|| record.as_ref().map(|record| record.tags.clone()).filter(|tags| !tags.is_empty()))
        .ok_or_else(|| ToolError::from("tags is required".to_string()))?;
    // A call that says `lyrics` says it (an empty one is an instrumental);
    // one that does not keeps the base's.
    // A score file's own words are sung when the call says none.
    let lyrics = match args.get("lyrics") {
        Some(_) => field_str(args, "lyrics").map(str::to_string),
        None => match lyrics_draft {
            Some(draft) => {
                notes.push("歌詞は元のファイルのものを使います".to_string());
                Some(draft)
            }
            None => record.as_ref().and_then(|record| record.lyrics.clone()),
        },
    };
    let seed = number(args, "seed").and_then(|seed| u32::try_from(seed).ok()).or_else(|| record.as_ref().map(|record| record.seed));
    // A score with chords is followed with them, one without for its melody.
    let plan = field_str(args, "plan")
        .and_then(MusicPlan::parse)
        .or_else(|| read.as_ref().map(|score| if score.summary().has_chords { MusicPlan::Full } else { MusicPlan::Melody }));
    let edit = match (&base, &read) {
        (Some((base_text, _)), Some(new)) => {
            let before = score_of(base_text)?;
            let mut words = vec![difference(&music_score::compare(&before, new))];
            if let Some(record) = &record {
                if record.tags != tags {
                    words.push(format!("スタイル: {} → {}", record.tags, tags));
                }
                if record.lyrics.as_deref().map(str::trim) != lyrics.as_deref().map(str::trim) {
                    words.push("歌詞: 変わった".to_string());
                }
            }
            if !given_is_new {
                words.insert(0, "楽譜はそのまま".to_string());
            }
            Some(words.join(" / "))
        }
        _ => None,
    };
    let edit = match (edit, notes.is_empty()) {
        (edit, true) => edit,
        (Some(edit), false) => Some(format!("{edit} / {}", notes.join(" / "))),
        (None, false) => Some(notes.join(" / ")),
    };
    let ask = MusicAsk {
        family,
        tags,
        lyrics,
        duration: number(args, "duration").map(|value| u32::try_from(value).unwrap_or(u32::MAX)),
        seed,
        plan,
        score,
        only_score: args.get("only_score").and_then(Value::as_bool).unwrap_or(false),
        source,
        candidates: number(args, "candidates").map_or(1, |count| u8::try_from(count).unwrap_or(u8::MAX)),
    };
    Ok(MusicCall { ask, edit })
}

/// Bar ranges as words: `5〜8`, `12`.
fn bars(ranges: &[(u32, u32)]) -> String {
    ranges.iter().map(|(from, to)| if from == to { from.to_string() } else { format!("{from}〜{to}") }).collect::<Vec<_>>().join("・")
}

/// What an edit changed, as the card and the model are told.
pub(super) fn difference(comparison: &Comparison) -> String {
    let mut words = Vec::new();
    let voice = |name: &str, changes: &music_score::VoiceChanges| {
        if changes.same {
            return format!("{name}: 同じ");
        }
        let mut what = Vec::new();
        if changes.pitch_changes > 0 {
            what.push(format!("音の高さ {}", changes.pitch_changes));
        }
        if changes.rhythm_changes > 0 {
            what.push(format!("リズム {}", changes.rhythm_changes));
        }
        if changes.added_notes > 0 {
            what.push(format!("足した音 {}", changes.added_notes));
        }
        if changes.removed_notes > 0 {
            what.push(format!("消した音 {}", changes.removed_notes));
        }
        let mut place = Vec::new();
        if !changes.changed_bars.is_empty() {
            place.push(format!("{} 小節", bars(&changes.changed_bars)));
        }
        if !changes.removed_bars.is_empty() {
            place.push(format!("元の {} 小節を削除", bars(&changes.removed_bars)));
        }
        format!("{name}: {}で{}", place.join("・"), what.join("・"))
    };
    words.push(voice("歌の旋律", &comparison.vocal));
    if !comparison.ins.same {
        words.push(voice("楽器の旋律", &comparison.ins));
    }
    if comparison.chords.same {
        words.push("和音: 同じ".to_string());
    } else {
        words.push(format!("和音: {} 小節の {} か所", bars(&comparison.chords.changed_bars), comparison.chords.changed));
    }
    if comparison.tempo.0 != comparison.tempo.1 {
        words.push(format!("テンポ: {} → {}", comparison.tempo.0, comparison.tempo.1));
    }
    if comparison.key.0 != comparison.key.1 {
        words.push(format!("調: {} → {}", comparison.key.0, comparison.key.1));
    }
    if comparison.meter.0 != comparison.meter.1 {
        words.push(format!("拍子: {} → {}", comparison.meter.0, comparison.meter.1));
    }
    if comparison.bars.0 != comparison.bars.1 {
        words.push(format!("小節: {} → {}", comparison.bars.0, comparison.bars.1));
    }
    if comparison.sections.0 != comparison.sections.1 {
        words.push(format!("区切り: {} → {}", comparison.sections.0.join(","), comparison.sections.1.join(",")));
    }
    words.join(" / ")
}

/// The most of a score the model is given back: an engine's is a few
/// thousand tokens (YuE2 plans at most 4,096), well within this.
const SCORE_SHOWN_MAX_CHARS: usize = 64_000;

/// The scores a finished job made, each with its file's name: from the
/// folder they went into, or the job's own directory when it was kept for
/// the chat.
pub(super) async fn job_scores(state: &ChatContext, job: &crate::services::user_jobs::UserJob) -> Vec<(String, String)> {
    let mut scores = Vec::new();
    for (index, output) in job.outputs.iter().enumerate().filter(|(_, output)| output.name.ends_with(".abc")) {
        let path = match &output.uuid {
            Some(uuid) => {
                let Some(inode) = state.app.metadata.get_inode_by_uuid(uuid).ok().flatten() else { continue };
                let Ok(read) = state.app.files.read(&inode) else { continue };
                read.path().to_path_buf()
            }
            None => match state.app.user_jobs.download(&job.id, index) {
                Some((path, _)) => path,
                None => continue,
            },
        };
        if let Ok(text) = tokio::fs::read_to_string(path).await {
            scores.push((output.name.clone(), text.chars().take(SCORE_SHOWN_MAX_CHARS).collect()));
        }
    }
    scores
}

/// What the model is told of a music job beyond its files: what the job
/// warned of, and each score, read by the dialect's reader.
pub(super) fn music_lines(scores: &[(String, String)], job: &crate::services::user_jobs::UserJob) -> Vec<String> {
    let mut lines = Vec::new();
    for warning in &job.warnings {
        lines.push(match warning.as_str() {
            "truncated" => "曲がエンジンの上限 (約 6 分) で切れています。最後まで入れるには歌詞を短くしてください。".to_string(),
            "score_unreadable" => "エンジンの楽譜に、YuE2 の ABC の方言として読めない所があります (そのまま保存しています)。".to_string(),
            "candidate_failed" => "2 曲のうち 1 曲はエンジンが作れませんでした。できた方だけを出しています。".to_string(),
            other => format!("注意: {other}"),
        });
    }
    for (name, score) in scores {
        let (_, tune) = music_score::split_preamble(score);
        let heading = if scores.len() > 1 { format!("{name} の楽譜") } else { "楽譜".to_string() };
        match music_score::parse(tune) {
            Ok(read) => {
                let summary = read.summary();
                let sections: Vec<String> = summary
                    .sections
                    .iter()
                    .map(|section| format!("{} ({} 小節)", section.name.as_deref().unwrap_or("前置き"), section.bars))
                    .collect();
                lines.push(format!(
                    "{heading} (YuE2 の ABC の方言): {} 小節・{}・{}・{} BPM・約 {} 秒。区切り: {}。和音: {}",
                    summary.bars,
                    summary.key,
                    summary.meter,
                    summary.tempo_bpm,
                    summary.nominal_seconds.round(),
                    sections.join(", "),
                    if summary.chords.is_empty() { "なし".to_string() } else { summary.chords.join(" ") },
                ));
            }
            Err(_) => lines.push(format!("{heading}:")),
        }
        lines.push(format!("```abc\n{}\n```", tune.trim_end()));
    }
    lines
}

/// How a cover is made, for its tool's guide.
pub(super) const COVER_GUIDE: &str = "ユーザーが持っている曲 (音声か動画のファイル) を別のスタイル・別の歌詞で歌い直したいときは cover_music を使います。YuE2-Turbo が元の旋律を楽譜に書き起こし (SheetSage2)、その旋律で新しく作ります。元の歌い手の声や伴奏は残りません。lyrics は必須で、[Verse] [Chorus] などの見出しを付けます。元の歌詞を使うなら、先に media_transcript で聞き取り (伴奏が強いときは separate_audio で声を分けてから)、見出しを付けて整えます。長い曲は start・end で約 6 分までの範囲を選びます。できた曲の楽譜は旋律だけで、generate_music / generate_music_turbo の based_on に渡して手直しできます。元の曲の権利はユーザーが確かめるものです。";

/// How an edit is made, for both tools' guides (the official skill's
/// rules, in short): what the model writes into `score`.
pub(super) const EDIT_GUIDE: &str = "曲を直してほしいと言われたら、結果に返った楽譜 (YuE2 の ABC の方言) を書き換えて score に入れ、based_on に元の .abc の path (チャット欄のものはファイルの id) を渡します。省いた tags・lyrics・seed は元のものを使います。\
先に守るもの (歌の旋律の音の高さとリズム・歌詞・構成) を決め、それ以外だけを変えます。方言の決まり: V: Vocal と V: Ins の 2 声はどちらも単旋律。和音の記号 (\"Am7\" など、C・Dm7・G7・Fmaj7・Bdim のような普通の記号) は Vocal の音の前に書く。長さの倍数は L: の単位の 1・2・3・4・6・8・12・16・24・32・48 だけで、それ以外はタイ (C8-C2) で表す。小節は拍子をちょうど満たす。三連符・装飾音・音の積み重ね・繰り返し記号・スラー・w: の歌詞は使えない。区切りは % verse のような注釈で、区切りを足す・消す・並べ替えるときは lyrics の見出しも合わせる。楽器や雰囲気を変えるときは tags にも書く。\
結果の違い (旋律・和音・テンポなど) を見て、思った変更になっているか確かめてください。毎回、曲は最初から作り直され、声や歌い方も変わることをユーザーに伝えてください。既存の曲の旋律を記憶から楽譜に書き起こさないでください。";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::ai_service_client::mock::SAMPLE_SCORE;

    /// The difference says what changed and where, in words.
    #[test]
    fn an_edit_is_said_in_words() {
        let before = music_score::parse(SAMPLE_SCORE).unwrap();
        let reharmonized = SAMPLE_SCORE.replace("\"G\"D4F4G8", "\"G7\"D4F4G8").replace("Q:1/4=96", "Q:1/4=80");
        let after = music_score::parse(&reharmonized).unwrap();
        let words = difference(&music_score::compare(&before, &after));
        assert!(words.contains("歌の旋律: 同じ"), "{words}");
        assert!(words.contains("和音: 2 小節の 1 か所"), "{words}");
        assert!(words.contains("テンポ: 96 → 80"), "{words}");
        let moved = SAMPLE_SCORE.replace("\"C\"C4E4G4E4", "\"C\"D4E4G4E4");
        let words = difference(&music_score::compare(&before, &music_score::parse(&moved).unwrap()));
        assert!(words.contains("歌の旋律: 1 小節で音の高さ 1"), "{words}");
    }
}
