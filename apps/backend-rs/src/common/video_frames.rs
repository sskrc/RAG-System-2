//! Which frames of a video are worth keeping.
//!
//! A video used to be represented in the vector index by one frame at its
//! midpoint, which is a coin flip: measured on the dev library, searching
//! every keyframe instead changes the top result for half of the queries,
//! and the midpoint frame scores a median 0.028 below the best frame in the
//! same video. So every keyframe is embedded.
//!
//! Two things then have to be decided, and both are here because both are
//! pure arithmetic worth testing on its own:
//!
//! * **before the GPU** — how many keyframes to even decode, which only
//!   matters for pathological encodings (one 4.9-minute file in the dev
//!   library is nearly all-intra and yields 8,810 keyframes);
//! * **after the GPU** — which of the embedded frames to store, by dropping
//!   each frame that looks like the last one kept.

/// Frames closer together than this carry the same picture, so keeping both
/// costs a point and buys nothing. Expressed as frames per second *of video*.
///
/// This is deliberately **not** a cap on how many frames a video may have:
/// a long video keeps getting more frames, which is the point. It only
/// refuses a density that the encoder, not the content, produced.
pub const DEFAULT_KEYFRAME_MAX_FPS: f64 = 2.0;

/// Cosine above which a frame is considered a repeat of the last one kept.
///
/// 0.90 halved the index in the published measurement without costing recall
/// (it slightly improved R@10), and on the dev library it takes 15,790
/// keyframes down to 847.
pub const FRAME_DEDUPE_COSINE: f32 = 0.90;

/// Pick which of the extracted keyframes to send to the encoder.
///
/// `timestamps_ms` must be sorted. Returns the indices to keep. `max_fps` of
/// zero or less disables the thinning entirely.
pub fn thin_by_rate(timestamps_ms: &[i64], max_fps: f64) -> Vec<usize> {
    if timestamps_ms.is_empty() {
        return Vec::new();
    }
    // NaN disables the thinning too.
    if max_fps.is_nan() || max_fps <= 0.0 {
        return (0..timestamps_ms.len()).collect();
    }
    let min_gap_ms = (1000.0 / max_fps).round() as i64;
    let mut kept = vec![0usize];
    let mut last = timestamps_ms[0];
    for (index, timestamp) in timestamps_ms.iter().enumerate().skip(1) {
        if timestamp - last >= min_gap_ms {
            kept.push(index);
            last = *timestamp;
        }
    }
    kept
}

/// Drop frames that look like the previous kept frame.
///
/// Greedy and streaming against the last survivor rather than all-pairs: a
/// video is a sequence, and the thing being removed is a run of frames
/// showing the same shot. Comparing against every earlier frame would also
/// remove a shot the video returns to, which is exactly the frame a search
/// for that shot needs.
///
/// The vectors are already L2-normalised by the encoder, so the dot product
/// is the cosine. The first frame is always kept.
pub fn dedupe_frames(
    frames: Vec<(i64, Vec<f32>)>,
    threshold: f32,
) -> Vec<(i64, Vec<f32>)> {
    let mut kept: Vec<(i64, Vec<f32>)> = Vec::new();
    for (frame_ms, embedding) in frames {
        if embedding.is_empty() {
            continue;
        }
        if let Some((_, last)) = kept.last() {
            if last.len() == embedding.len() {
                let cosine: f32 = last.iter().zip(&embedding).map(|(a, b)| a * b).sum();
                if cosine > threshold {
                    continue;
                }
            }
        }
        kept.push((frame_ms, embedding));
    }
    kept
}

/// Cosine below which two kept frames are treated as different scenes.
///
/// Looser than [`FRAME_DEDUPE_COSINE`] on purpose: the stored frames have
/// already had near-repeats removed, so "different enough to store" and
/// "different enough to be worth describing in prose" are different
/// questions, and the second one is the coarser of the two.
pub const SCENE_COSINE: f32 = 0.75;

/// Where the moments a video's captions describe came from
/// (architecture-review-video-frames-2026-10-18.md). The RAG index asks the
/// photo index for the scenes first and spaces the moments evenly when it has
/// none yet; captions from an even spacing are described again once the
/// scenes are there (the reconcile pass finds them, `rag_index_state.frames`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrameSource {
    /// The scenes of the photo index's frame vectors ([`caption_timestamps`]).
    Scenes,
    /// An even spacing over the video (`common::video_extract::spaced_times_ms`).
    Interval,
}

impl FrameSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Scenes => "scenes",
            Self::Interval => "interval",
        }
    }
}

impl rusqlite::ToSql for FrameSource {
    fn to_sql(&self) -> rusqlite::Result<rusqlite::types::ToSqlOutput<'_>> {
        Ok(self.as_str().into())
    }
}

impl rusqlite::types::FromSql for FrameSource {
    fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        match value.as_str()? {
            "scenes" => Ok(Self::Scenes),
            "interval" => Ok(Self::Interval),
            other => Err(rusqlite::types::FromSqlError::Other(format!("unknown frame source {other:?}").into())),
        }
    }
}

/// How many frames of a video a vision model is asked to describe.
///
/// The old behaviour was one per minute with no ceiling, so the cost of
/// indexing a video grew without bound: a three-hour recording meant 180
/// captions, each several seconds of GPU. Content search no longer depends on
/// those captions — the frame vectors carry it — so this only has to be
/// enough to describe a video in words, and a dozen scenes does that.
pub const DEFAULT_MAX_CAPTION_FRAMES: usize = 12;

/// How many of a video's frames are captioned at most
/// (`AI_INDEX_VIDEO_MAX_CAPTION_FRAMES`): the index captions them, and the
/// photo search lays out the same moments.
pub fn max_caption_frames() -> usize {
    crate::common::env::env_optional_usize("AI_INDEX_VIDEO_MAX_CAPTION_FRAMES")
        .unwrap_or(DEFAULT_MAX_CAPTION_FRAMES)
        .max(1)
}

/// Which moments of a video are worth describing in prose.
///
/// `frames` are the stored per-moment vectors, oldest first. Scenes are cut
/// where the picture stops resembling the current scene's opening frame, and
/// when there are more scenes than `max`, the longest-running ones win:
/// a shot the video spends a minute on says more about it than a cutaway.
///
/// Returns timestamps in milliseconds, in order.
pub fn caption_timestamps(
    frames: &[(i64, Vec<f32>)],
    threshold: f32,
    max: usize,
) -> Vec<i64> {
    if frames.is_empty() || max == 0 {
        return Vec::new();
    }
    // (start index, opening vector)
    let mut scenes: Vec<usize> = vec![0];
    for (index, (_, embedding)) in frames.iter().enumerate().skip(1) {
        let opening = &frames[*scenes.last().unwrap_or(&0)].1;
        if opening.len() != embedding.len() {
            scenes.push(index);
            continue;
        }
        let cosine: f32 = opening.iter().zip(embedding).map(|(a, b)| a * b).sum();
        if cosine < threshold {
            scenes.push(index);
        }
    }

    if scenes.len() <= max {
        return scenes.iter().map(|index| frames[*index].0).collect();
    }

    // Rank by how long the scene lasts, keep the top `max`, then put them
    // back in time order so the captions read as a walk through the video.
    let end_ms = frames.last().map(|(ms, _)| *ms).unwrap_or(0);
    let mut ranked: Vec<(i64, usize)> = scenes
        .iter()
        .enumerate()
        .map(|(position, index)| {
            let start = frames[*index].0;
            let next = scenes
                .get(position + 1)
                .map(|next| frames[*next].0)
                .unwrap_or(end_ms);
            (next - start, *index)
        })
        .collect();
    ranked.sort_by_key(|(gap, _)| std::cmp::Reverse(*gap));
    ranked.truncate(max);
    let mut kept: Vec<i64> = ranked.into_iter().map(|(_, index)| frames[index].0).collect();
    kept.sort_unstable();
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(values: &[f32]) -> Vec<f32> {
        let norm: f32 = values.iter().map(|v| v * v).sum::<f32>().sqrt();
        values.iter().map(|v| v / norm).collect()
    }

    #[test]
    fn a_normal_keyframe_rate_is_left_alone() {
        // Keyframes every 5 seconds: nothing to thin.
        let stamps: Vec<i64> = (0..10).map(|i| i * 5_000).collect();
        assert_eq!(thin_by_rate(&stamps, 2.0).len(), stamps.len());
    }

    #[test]
    fn an_all_intra_encoding_is_thinned_to_the_rate_not_to_a_count() {
        // 30 fps of keyframes for 10 seconds.
        let stamps: Vec<i64> = (0..300).map(|i| i * 33).collect();
        let kept = thin_by_rate(&stamps, 2.0);
        // ~2 per second of video, and the length still grows with duration.
        assert!((19..=21).contains(&kept.len()), "{}", kept.len());
        let longer: Vec<i64> = (0..600).map(|i| i * 33).collect();
        assert!(thin_by_rate(&longer, 2.0).len() > kept.len());
    }

    #[test]
    fn thinning_can_be_turned_off() {
        let stamps: Vec<i64> = (0..300).map(|i| i * 33).collect();
        assert_eq!(thin_by_rate(&stamps, 0.0).len(), 300);
    }

    #[test]
    fn a_held_shot_collapses_to_one_frame() {
        let same = unit(&[1.0, 0.0, 0.0]);
        let frames: Vec<(i64, Vec<f32>)> = (0..5).map(|i| (i * 1000, same.clone())).collect();
        let kept = dedupe_frames(frames, FRAME_DEDUPE_COSINE);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].0, 0);
    }

    #[test]
    fn a_cut_to_a_new_shot_is_kept() {
        let a = unit(&[1.0, 0.0, 0.0]);
        let b = unit(&[0.0, 1.0, 0.0]);
        let frames = vec![
            (0, a.clone()),
            (1000, a.clone()),
            (2000, b.clone()),
            (3000, b.clone()),
            (4000, a.clone()),
        ];
        let kept = dedupe_frames(frames, FRAME_DEDUPE_COSINE);
        // The return to the first shot survives: comparing only against the
        // previous survivor is what keeps it.
        assert_eq!(
            kept.iter().map(|(ms, _)| *ms).collect::<Vec<_>>(),
            vec![0, 2000, 4000]
        );
    }

    #[test]
    fn scenes_are_cut_where_the_picture_changes() {
        let a = unit(&[1.0, 0.0, 0.0]);
        let b = unit(&[0.0, 1.0, 0.0]);
        let frames = vec![
            (0, a.clone()),
            (1_000, a.clone()),
            (2_000, b.clone()),
            (3_000, b.clone()),
        ];
        assert_eq!(caption_timestamps(&frames, SCENE_COSINE, 12), vec![0, 2_000]);
    }

    #[test]
    fn the_longest_scenes_win_when_there_are_too_many() {
        let axes: Vec<Vec<f32>> = (0..4)
            .map(|i| {
                let mut v = vec![0.0_f32; 4];
                v[i] = 1.0;
                v
            })
            .collect();
        // Scene starts at 0 (lasts 1s), 1000 (lasts 10s), 11000 (lasts 1s),
        // 12000 (lasts 9s).
        let frames = vec![
            (0, axes[0].clone()),
            (1_000, axes[1].clone()),
            (11_000, axes[2].clone()),
            (12_000, axes[3].clone()),
            (21_000, axes[3].clone()),
        ];
        let kept = caption_timestamps(&frames, SCENE_COSINE, 2);
        assert_eq!(kept, vec![1_000, 12_000]);
    }

    #[test]
    fn a_video_with_nothing_stored_asks_for_no_captions() {
        assert!(caption_timestamps(&[], SCENE_COSINE, 12).is_empty());
        let frames = vec![(0, unit(&[1.0, 0.0]))];
        assert!(caption_timestamps(&frames, SCENE_COSINE, 0).is_empty());
    }

    #[test]
    fn the_result_is_in_time_order_whatever_the_ranking_said() {
        let axes: Vec<Vec<f32>> = (0..3)
            .map(|i| {
                let mut v = vec![0.0_f32; 3];
                v[i] = 1.0;
                v
            })
            .collect();
        let frames = vec![
            (0, axes[0].clone()),
            (5_000, axes[1].clone()),
            (6_000, axes[2].clone()),
            (20_000, axes[2].clone()),
        ];
        let kept = caption_timestamps(&frames, SCENE_COSINE, 2);
        assert!(kept.windows(2).all(|pair| pair[0] < pair[1]), "{kept:?}");
    }

    #[test]
    fn empty_vectors_are_dropped_rather_than_stored() {
        let frames = vec![(0, Vec::new()), (1000, unit(&[1.0, 0.0]))];
        let kept = dedupe_frames(frames, FRAME_DEDUPE_COSINE);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].0, 1000);
    }
}
