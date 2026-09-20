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
    if !(max_fps > 0.0) {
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
    fn empty_vectors_are_dropped_rather_than_stored() {
        let frames = vec![(0, Vec::new()), (1000, unit(&[1.0, 0.0]))];
        let kept = dedupe_frames(frames, FRAME_DEDUPE_COSINE);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].0, 1000);
    }
}
