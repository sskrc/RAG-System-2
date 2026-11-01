// Made from apps/backend-rs/src/services/user_jobs/conversion_advanced.rs by the test
// `the_frontend_types_are_generated_from_the_advanced_conversion` (user_jobs/mod.rs). Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type StreamPlan = { "mode": "keep" } | { "mode": "copy" } | { "mode": "drop" } | { "mode": "encode", encoder: string, };

export type AdvancedConversion = { 
/**
 * A container's id (its extension): `mkv`, `mp4`, `flac`, `png`…
 */
container: string, video: StreamPlan, audio: StreamPlan, subtitle: StreamPlan, 
/**
 * Constant quality; not with a bitrate.
 */
crf?: number, video_bitrate_kbps?: number, 
/**
 * The other side follows the picture's shape when one is left out.
 */
width?: number, height?: number, fps?: number, audio_bitrate_kbps?: number, sample_rate?: number, channels?: number, 
/**
 * Every stream of the kinds kept, not ffmpeg's one of each.
 */
all_tracks: boolean, 
/**
 * The source's streams (by index) left out; every other stream of the
 * kinds kept is written.
 */
exclude_streams: Array<number>, 
/**
 * The title, the tags and the chapters are not carried over.
 */
drop_metadata: boolean, start_seconds?: number, end_seconds?: number, };

export type ContainerOption = { id: string, label: string, video: boolean, audio: boolean, subtitle: boolean, still: boolean, 
/**
 * The video encoder it is always written with.
 */
video_encoder?: string, };

export type EncoderKind = "video" | "audio" | "subtitle";

export type EncoderOption = { name: string, kind: EncoderKind, description: string, hardware: boolean, };

export type AdvancedLimits = { min_dimension: number, max_dimension: number, max_fps: number, max_crf: number, max_video_bitrate_kbps: number, min_audio_bitrate_kbps: number, max_audio_bitrate_kbps: number, max_channels: number, sample_rates: Array<number>, max_excluded_streams: number, };

export type AdvancedCapabilities = { containers: Array<ContainerOption>, encoders: Array<EncoderOption>, limits: AdvancedLimits, };
