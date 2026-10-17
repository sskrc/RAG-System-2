//! Video frame extraction and the captions built from those frames.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

/// A header read, and one seeked frame. Killed past these rather than
/// holding the index worker (and, for the frame, a media-job slot) for as
/// long as a pathological file takes (security-review-fixes-2026-10-06.md SR-71).
const VIDEO_PROBE_LIMIT: Duration = Duration::from_secs(60);
const VIDEO_FRAME_LIMIT: Duration = Duration::from_secs(120);

pub(super) async fn video_duration_seconds(path: &Path) -> Result<Option<f64>, String> {
    // Through the converter launcher, which empties the environment as
    // `contained` does (security-review-2026-10-06.md SR-38, SR-44).
    let mut command = crate::common::ffmpeg::ffprobe(path);
    command.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
    ]);
    let output = command
        .run(VIDEO_PROBE_LIMIT)
        .await
        .map_err(|error| format!("ffprobe {error}"))?;

    if !output.status.success() {
        return Ok(None);
    }

    Ok(String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|duration| duration.is_finite() && *duration > 0.0))
}

/// The moments the photo index says are worth describing, or `None` when it
/// has no opinion yet.
///
/// The vision model is the expensive half of indexing a video — seconds per
/// frame against milliseconds for an embedding — so it follows the cheap half
/// rather than sampling blind. When the photo index has not reached this file
/// yet the caller falls back to the interval, capped.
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

pub(super) fn video_frame_timestamps(duration_seconds: Option<f64>, interval_seconds: u64) -> Vec<f64> {
    let Some(duration) =
        duration_seconds.filter(|duration| duration.is_finite() && *duration > 0.0)
    else {
        return vec![0.0];
    };

    let interval = interval_seconds.max(1) as f64;
    let first = if duration >= VIDEO_FIRST_FRAME_SECONDS {
        VIDEO_FIRST_FRAME_SECONDS
    } else {
        0.0
    };
    let mut timestamps = vec![first];
    let mut timestamp = first + interval;
    while timestamp < duration {
        timestamps.push(timestamp);
        timestamp += interval;
    }
    // The interval used to run to the end of the file with no ceiling, so a
    // three-hour recording meant 180 captions at several seconds each. Content
    // search no longer rests on these captions, so a video only needs enough
    // of them to be described in words; the rest was cost without a reader.
    let max = crate::common::env::env_optional_usize("AI_INDEX_VIDEO_MAX_CAPTION_FRAMES")
        .unwrap_or(crate::common::video_frames::DEFAULT_MAX_CAPTION_FRAMES)
        .max(1);
    if timestamps.len() > max {
        let step = timestamps.len() as f64 / max as f64;
        timestamps = (0..max)
            .map(|index| timestamps[((index as f64 * step) as usize).min(timestamps.len() - 1)])
            .collect();
    }
    timestamps
}

pub(super) async fn extract_video_frame(
    path: &Path,
    timestamp_seconds: f64,
    duration_seconds: Option<f64>,
) -> Result<Vec<u8>, String> {
    // A container reported as exactly 5 seconds may not have a decodable frame
    // at its exclusive end boundary. Keep the logical timestamp at 5 seconds
    // while seeking a fraction before the boundary in that one edge case.
    let seek_seconds = duration_seconds
        .filter(|duration| *duration <= timestamp_seconds)
        .map(|duration| (duration - 0.001).max(0.0))
        .unwrap_or(timestamp_seconds);
    let timestamp = format!("{seek_seconds:.3}");
    // Indexing is the lowest media-job class: it yields to the conversion tool
    // and to the upload pipeline's thumbnails/previews.
    let _permit = crate::common::media_jobs::acquire(
        crate::common::media_jobs::MediaJobClass::Index,
    )
    .await;
    let mut command = crate::common::ffmpeg::ffmpeg();
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", &timestamp])
        .ffmpeg_input(path)
        .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
    // The slot is held until ffmpeg is gone (common::process).
    let output = command
        .run(VIDEO_FRAME_LIMIT)
        .await
        .map_err(|error| format!("ffmpeg {error}"))?;

    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return if stderr.is_empty() {
            Err("ffmpeg failed to extract a video frame".to_string())
        } else {
            Err(format!("ffmpeg failed to extract a video frame: {stderr}"))
        };
    }

    Ok(output.stdout)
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
    ollama_client: &AiServices,
    video_path: &Path,
    file_uuid: &str,
    filename: &str,
    path: Option<&str>,
    task_id: &str,
    remote_flags: &RemoteFlags,
    media_metadata: Option<&Value>,
    caption_selection: &CaptionModelSelection,
) -> Vec<IndexUnit> {
    let Some(model) = caption_selection.model.as_ref() else {
        return Vec::new();
    };

    let duration_seconds = match video_duration_seconds(video_path).await {
        Ok(duration) => duration,
        Err(error) => {
            log_index_event(
                backend,
                "VIDEO_FRAME",
                Some(file_uuid),
                Some(filename),
                path,
                Some(task_id),
                Some("probe"),
                1,
                Some(&error),
            )
            .await;
            None
        }
    };
    // Ask the photo index where the scenes are. It already embedded every
    // keyframe, so it knows; sampling at a fixed interval both misses short
    // scenes and describes the same long one over and over.
    let timestamps = match scene_frame_timestamps(backend, file_uuid).await {
        Some(scenes) => scenes,
        None => video_frame_timestamps(
            duration_seconds,
            remote_flags.ai_index_video_frame_interval_seconds,
        ),
    };
    let mut units = Vec::with_capacity(timestamps.len());

    for (frame_index, timestamp_seconds) in timestamps.into_iter().enumerate() {
        pause_for_interactive_gpu(backend, ollama_client, remote_flags).await;
        let frame_started_at = Instant::now();
        let frame_bytes = match extract_video_frame(video_path, timestamp_seconds, duration_seconds)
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

        let (caption_bytes, preprocessing_warning) = match prepare_indexable_image_bytes(
            &frame_bytes,
            remote_flags.ai_index_max_image_pixels,
        ) {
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
            ollama_client,
            remote_flags,
            model,
            &caption_bytes,
            &context,
            remote_flags.default_language,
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
            Value::String("ollama".to_string()),
        );
        metadata.insert(
            "caption_model".to_string(),
            Value::String(model.to_string()),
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
        metadata.insert(
            "video_frame_interval_seconds".to_string(),
            Value::from(remote_flags.ai_index_video_frame_interval_seconds),
        );
        if let Some(duration_seconds) = duration_seconds {
            metadata.insert(
                "video_duration_seconds".to_string(),
                Value::from(duration_seconds),
            );
        }

        let heading = match remote_flags.default_language {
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
                "frame_index={frame_index}; frame_seconds={timestamp_seconds:.3}; duration_ms={}; provider=ollama; model={model}; caption_chars={}",
                elapsed_ms(&frame_started_at),
                caption.chars().count()
            )),
        )
        .await;
    }

    units
}
