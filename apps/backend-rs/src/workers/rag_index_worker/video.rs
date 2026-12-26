//! Video frame extraction and the captions built from those frames.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

/// The long edge of a frame the vision model is asked to describe
/// (`indexable_image_of` still holds it to the pixel limit).
const CAPTION_FRAME_EDGE: u32 = 1536;

/// The moments the photo index says are worth describing, or `None` when it
/// has no opinion yet.
///
/// The vision model is the expensive half of indexing a video — seconds per
/// frame against milliseconds for an embedding — so it follows the cheap half
/// rather than sampling blind. When the photo index has not reached this file
/// yet the caller spaces the moments evenly, and records that it did
/// ([`FrameSource::Interval`]): the reconcile pass has the video described
/// again once the scenes are there (architecture-review-video-frames-2026-10-18.md).
pub(super) async fn scene_frame_timestamps(
    backend: &BackendClient,
    file_uuid: &str,
) -> Option<Vec<f64>> {
    let value = backend
        .get_json(&format!("photos/assets/by-file/{file_uuid}/caption-frames"))
        .await
        .ok()
        .flatten()?;
    let frames: Vec<f64> = value
        .get("frames")?
        .as_array()?
        .iter()
        .filter_map(serde_json::Value::as_i64)
        .map(|ms| ms as f64 / 1000.0)
        .collect();
    (!frames.is_empty()).then_some(frames)
}

/// The moments to describe when the photo index has no scenes: one every
/// `interval_seconds` at most, at most as many as a video is captioned
/// (`video_extract::spaced_times_ms`). A three-hour recording used to mean
/// 180 captions at several seconds each; content search no longer rests on
/// these captions, so a video only needs enough of them to be described in
/// words.
pub(super) fn interval_frame_timestamps(duration_seconds: Option<f64>, interval_seconds: u64) -> Vec<f64> {
    crate::common::video_extract::spaced_times_ms(
        duration_seconds.map(|seconds| (seconds * 1000.0).round() as i64),
        crate::common::video_frames::max_caption_frames(),
        interval_seconds.max(1) as i64 * 1000,
    )
    .into_iter()
    .map(|ms| ms as f64 / 1000.0)
    .collect()
}

pub(super) fn format_frame_timestamp(timestamp_seconds: f64) -> String {
    let total_seconds = timestamp_seconds.max(0.0).round() as u64;
    let hours = total_seconds / 3600;
    let minutes = (total_seconds % 3600) / 60;
    let seconds = total_seconds % 60;
    if hours > 0 {
        format!("{hours:02}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes:02}:{seconds:02}")
    }
}

pub(super) async fn build_video_frame_caption_units(
    backend: &BackendClient,
    video_path: &Path,
    file_uuid: &str,
    filename: &str,
    path: Option<&str>,
    task_id: &str,
    remote_flags: &RemoteFlags,
    media_metadata: Option<&Value>,
    caption_selection: &CaptionModelSelection,
) -> (Vec<IndexUnit>, FrameSource, bool) {
    let duration_seconds = crate::common::video_extract::duration_seconds(video_path).await;
    // Ask the photo index where the scenes are. It already embedded every
    // keyframe, so it knows; sampling at a fixed interval both misses short
    // scenes and describes the same long one over and over.
    let (timestamps, frame_source) = match scene_frame_timestamps(backend, file_uuid).await {
        Some(scenes) => (scenes, FrameSource::Scenes),
        None => (
            interval_frame_timestamps(duration_seconds, remote_flags.settings.ai_index_video_frame_interval_seconds),
            FrameSource::Interval,
        ),
    };
    let Some(model) = caption_selection.model.as_ref() else {
        return (Vec::new(), frame_source, false);
    };
    let mut units = Vec::with_capacity(timestamps.len());

    for (frame_index, timestamp_seconds) in timestamps.into_iter().enumerate() {
        // The router asked the window back: the video is left, and the batch
        // takes it up again under the next window.
        if must_stop(remote_flags) {
            return (units, frame_source, true);
        }
        let frame_started_at = Instant::now();
        let frame_bytes = match crate::common::video_extract::frame_at(
            video_path,
            timestamp_seconds,
            duration_seconds,
            CAPTION_FRAME_EDGE,
            crate::common::arbiter::media::MediaJobClass::Index,
        )
        .await
        {
            Ok(bytes) => bytes,
            Err(error) => {
                log_index_event(
                        backend,
                        "VIDEO_FRAME",
                        Some(file_uuid),
                        Some(filename),
                        path,
                        Some(task_id),
                        Some("extract"),
                        1,
                        Some(&format!(
                            "frame_index={frame_index}; frame_seconds={timestamp_seconds:.3}; error={error}"
                        )),
                    )
                    .await;
                continue;
            }
        };

        let (frame_bytes, prepared) =
            indexable_image_of(frame_bytes, remote_flags.settings.ai_index_max_image_pixels).await;
        let (caption_bytes, preprocessing_warning) = match prepared {
            Ok(bytes) => (bytes, None),
            Err(error) => (
                frame_bytes,
                Some(format!("video frame preprocessing failed: {error}")),
            ),
        };
        let formatted_timestamp = format_frame_timestamp(timestamp_seconds);
        let context = format!(
            "{}; media=video; frame_timestamp={formatted_timestamp}; frame_seconds={timestamp_seconds:.3}",
            build_image_analysis_context(filename, media_metadata)
        );
        let caption = match analyze_image(
            remote_flags,
            model,
            &caption_bytes,
            &context,
            remote_flags.settings.default_language,
        )
        .await
        {
            Ok(caption) => normalize_whitespace(&caption),
            Err(error) => {
                log_index_event(
                    backend,
                    "VIDEO_FRAME",
                    Some(file_uuid),
                    Some(filename),
                    path,
                    Some(task_id),
                    Some("caption"),
                    1,
                    Some(&format!(
                        "frame_index={frame_index}; frame_seconds={timestamp_seconds:.3}; duration_ms={}; error={error}",
                        elapsed_ms(&frame_started_at)
                    )),
                )
                .await;
                continue;
            }
        };

        let mut warnings = caption_selection.warnings.clone();
        if let Some(warning) = preprocessing_warning {
            warnings.push(warning);
        }
        let mut metadata = Map::new();
        metadata.insert("caption_text".to_string(), Value::String(caption.clone()));
        metadata.insert(
            "caption_provider".to_string(),
            Value::String("ai-router".to_string()),
        );
        metadata.insert(
            "caption_model".to_string(),
            Value::String(remote_flags.active_caption.as_ref().map_or_else(|| model.to_string(), |active| active.model.clone())),
        );
        metadata.insert(
            "caption_device".to_string(),
            Value::String("remote".to_string()),
        );
        metadata.insert(
            "caption_warnings".to_string(),
            Value::Array(warnings.into_iter().map(Value::String).collect()),
        );
        metadata.insert("frame_index".to_string(), Value::from(frame_index as u64));
        metadata.insert(
            "frame_ms".to_string(),
            Value::from((timestamp_seconds * 1000.0).round() as u64),
        );
        metadata.insert("frame_seconds".to_string(), Value::from(timestamp_seconds));
        metadata.insert("frame_source".to_string(), Value::String(frame_source.as_str().to_string()));
        if let Some(duration_seconds) = duration_seconds {
            metadata.insert(
                "video_duration_seconds".to_string(),
                Value::from(duration_seconds),
            );
        }

        let heading = match remote_flags.settings.default_language {
            crate::common::language::Language::Ja => format!("## 動画フレームキャプション ({formatted_timestamp})"),
            crate::common::language::Language::En => format!("## Video Frame Caption ({formatted_timestamp})"),
        };
        units.push(IndexUnit {
            unit_type: "video_frame_caption".to_string(),
            modality: "video".to_string(),
            source_text: caption.clone(),
            display_text: format!("{heading}\n{caption}"),
            summary: caption.chars().take(500).collect(),
            search_text: format!("frame: {formatted_timestamp}\n{caption}"),
            search_role: "caption".to_string(),
            metadata,
        });

        log_index_event(
            backend,
            "VIDEO_FRAME",
            Some(file_uuid),
            Some(filename),
            path,
            Some(task_id),
            Some("caption"),
            0,
            Some(&format!(
                "frame_index={frame_index}; frame_seconds={timestamp_seconds:.3}; duration_ms={}; provider=ai-router; model={model}; caption_chars={}",
                elapsed_ms(&frame_started_at),
                caption.chars().count()
            )),
        )
        .await;
    }

    (units, frame_source, false)
}
