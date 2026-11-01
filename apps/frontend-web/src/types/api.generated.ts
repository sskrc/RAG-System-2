// Made from the API's answer types (apps/backend-rs/src/api/response_types.rs)
// by its test `the_frontend_types_are_generated_from_the_answers`. Not to be
// edited: run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

import type { ArbiterSnapshot } from '@rag-system/ai-types/arbiter';
import type { Reach } from '@rag-system/ai-types/aiApi';

export type PhotoAsset = { id: number, file_uuid: string, ino: number, virtual_path: string, filename: string, media_type: string, mime: string | null, extension: string, size: number, width: number | null, height: number | null, duration_ms: number | null, captured_at: string | null, modified_at: number | null, gps_lat: number | null, gps_lon: number | null, gps_alt: number | null, place_label: string | null, full_address: string | null, postal_code: string | null, camera_make: string | null, camera_model: string | null, lens_model: string | null, iso: string | null, f_number: string | null, exposure_time: string | null, focal_length: string | null, orientation: string | null, face_count: number, photo_index_status: string, last_indexed_at: number | null, last_error: string | null, derivative_status: string, derivative_error: string | null, derivative_updated_at: number | null, };

export type PhotoAssetResponse = { thumbnail_url: string, content_url: string, preview_url: string, high_quality_url: string | null, 
/**
 * For a video found by its picture: the moment that matched. Absent for
 * a still, and absent when the match came from text rather than from the
 * image vectors, because only those carry a timestamp.
 */
match_frame_ms?: number, id: number, file_uuid: string, ino: number, virtual_path: string, filename: string, media_type: string, mime: string | null, extension: string, size: number, width: number | null, height: number | null, duration_ms: number | null, captured_at: string | null, modified_at: number | null, gps_lat: number | null, gps_lon: number | null, gps_alt: number | null, place_label: string | null, full_address: string | null, postal_code: string | null, camera_make: string | null, camera_model: string | null, lens_model: string | null, iso: string | null, f_number: string | null, exposure_time: string | null, focal_length: string | null, orientation: string | null, face_count: number, photo_index_status: string, last_indexed_at: number | null, last_error: string | null, derivative_status: string, derivative_error: string | null, derivative_updated_at: number | null, };

export type ManualStatus = "none" | "moved" | "confirmed" | "ignored" | "not_a_face";

export type PhotoAssetFace = { id: number, asset_id: number, frame_ms: number | null, cluster_id: number | null, cluster_key: string | null, effective_cluster_id: number | null, effective_cluster_key: string | null, person_id: number | null, person_name: string | null, person_is_unnamed: boolean, detector_face_id: string | null, bbox_x: number, bbox_y: number, bbox_w: number, bbox_h: number, confidence: number | null, embedding_model: string | null, manual_cluster_id: number | null, manual_status: ManualStatus, 
/**
 * Whether it counts in its cluster and person (`ManualStatus::counted`,
 * read from the table's generated column): the screens filter on it.
 */
counted: boolean, created_at: number, updated_at: number, };

export type PhotoAssetDetailResponse = { asset: PhotoAssetResponse, faces: Array<PhotoAssetFace>, };

export type PhotoPerson = { id: number, display_name: string, is_unnamed: boolean, normalized_name: string, aliases: Array<string>, primary_cluster_id: number | null, representative_face_id: number | null, cluster_ids: Array<number>, asset_count: number, face_count: number, created_at: number, updated_at: number, };

export type PhotoPersonGroup = { id: number, name: string, description: string | null, parent_group_ids: Array<number>, child_group_ids: Array<number>, members: Array<number>, created_at: number, updated_at: number, };

export type PhotoFaceCluster = { id: number, cluster_key: string, representative_asset_id: number | null, representative_face_id: number | null, embedding_model: string | null, face_count: number, asset_count: number, status: string, person_id: number | null, person_name: string | null, created_at: number, updated_at: number, };

export type FaceClusterPage<T> = { clusters: Array<T>, next_offset: number, has_more: boolean, };

export type CreatePersonRequest = { display_name: string, is_unnamed?: boolean, aliases?: Array<string>, cluster_ids?: Array<number>, };

export type PatchPersonRequest = { display_name?: string, aliases?: Array<string>, primary_cluster_id?: number, cluster_ids?: Array<number>, };

export type MergePersonRequest = { target_person_id: number, };

export type AssignClusterRequest = { person_id: number, 
/**
 * Make it the person's primary cluster (the one that shows them).
 */
primary?: boolean, };

export type FaceMoveRequest = { target_cluster_id?: number, };

export type CreatePersonGroupRequest = { name: string, description?: string, parent_group_ids?: Array<number>, members?: Array<number>, exclusive_members?: boolean, };

export type PatchPersonGroupRequest = { name?: string, description?: string, parent_group_ids?: Array<number>, members?: Array<number>, exclusive_members?: boolean, };

export type MovePeopleToPersonGroupRequest = { person_ids?: Array<number>, };

export type StoryboardLayout = { 
/**
 * The `content_version` of the file it was made from.
 */
content_version: number, 
/**
 * The frame `k` is the moment `k × interval_ms`.
 */
interval_ms: number, 
/**
 * Frames in the picture; 0 records that the video has none to make
 * (an unknown length, a type that turned out not to be video, a
 * failure), so it is not tried again until the content changes.
 */
count: number, 
/**
 * Frames per row; the frame `k` is at column `k % columns`, row `k / columns`.
 */
columns: number, frame_width: number, frame_height: number, };

export type SpeechEngine = { available: boolean, about: EngineAbout | null, voices: Array<Voice>, };

export type EngineAbout = { engine: string, version: string | null, model: string | null, license: string | null, 
/**
 * What the screens must show for it (a training set's attribution).
 */
credits: Array<Credit>, };

export type Credit = { text: string, 
/**
 * Only an `http(s)://` link is kept.
 */
url: string | null, };

export type Voice = { id: string, name: string, 
/**
 * The language's primary tag (`ja`, `en`).
 */
lang: string, };

export type ScoreRenderRequest = { 
/**
 * The score's text; the lines before `X:` (a score's request) are skipped.
 */
abc: string, };

export type ScoreRender = { 
/**
 * MusicXML 4.0 (P1 the vocal melody with its chords, P2 the
 * instrumental one); `None` when the text is not a score of the dialect.
 */
musicxml: string | null, summary: ScoreSummary | null, 
/**
 * Why it is not (at most fifty, each where it is); empty when it is.
 */
problems: Array<ScoreProblem>, };

export type ScoreSummary = { sections: Array<ScoreSectionSummary>, bars: number, 
/**
 * The header's key (`C`, `F#m`).
 */
key: string, 
/**
 * The header's meter (`4/4`).
 */
meter: string, tempo_bpm: number, 
/**
 * The chord symbols, each once, in the order they are first used.
 */
chords: Array<string>, 
/**
 * The length the score asks for at its tempo; the model may sing it a
 * little longer or shorter.
 */
nominal_seconds: number, 
/**
 * Sounding notes, tied tokens counted once.
 */
vocal_notes: number, ins_notes: number, has_chords: boolean, };

export type ScoreSectionSummary = { 
/**
 * `None` for bars before the first comment.
 */
name: string | null, bars: number, };

export type ScoreProblem = { code: ScoreProblemCode, voice: ScoreVoice | null, 
/**
 * The voice's measure, from 1.
 */
bar: number | null, 
/**
 * The line of the text given, from 1 (the lines before `X:` count).
 */
line: number | null, message: string, };

export type ScoreProblemCode = "header" | "structure" | "token" | "duration" | "tie" | "pitch" | "rest" | "chord" | "key" | "meter" | "transform" | "import";

export type ScoreVoice = "Vocal" | "Ins";

export type ShareListing = { 
/**
 * The link's secret: to its creator (and an admin) only. Everyone else
 * who may revoke it uses `handle`; the token acts with the creator's
 * rights, which can reach further than the reader's own.
 */
token: string | null, 
/**
 * An opaque name for the share that `DELETE /shares/:id` takes.
 */
handle: string, has_password: boolean, 
/**
 * Seconds since the epoch.
 */
expires_at: number | null, created_at: number, created_by: number, allow_write: boolean, allow_photo_mode: boolean, } & ({ "kind": "tree", inode_id: number, inode_name: string, } | { "kind": "album", photo_album_id: number, title: string, });

export type ShareListingTarget = { "kind": "tree", inode_id: number, inode_name: string, } | { "kind": "album", photo_album_id: number, title: string, };

export type MusicCapabilities = { length: MusicLength, 
/**
 * The longest piece, in seconds.
 */
max_seconds: number, score: ScoreDialect | null, 
/**
 * The plans it takes; none when it makes no scores.
 */
plans: Array<MusicPlan>, 
/**
 * It makes an instrumental when given no lyrics.
 */
instrumental: boolean, };

export type MusicLength = "duration" | "lyrics";

export type MusicPlan = "full" | "melody" | "off";

export type ScoreDialect = "abc-yue2";

export type ServiceHealth = { 
/**
 * Stable within one answer: the service, numbered when it has several
 * servers.
 */
id: string, 
/**
 * The table's service (`ollama`, `yomitoku`, ...) or `office`,
 * `qdrant`, `embedding`.
 */
service: string, 
/**
 * `infra` or `ai`.
 */
kind: string, 
/**
 * An AI endpoint's group.
 */
group?: string, url: string, state: Reach, latency_ms?: number, error?: string, version?: string, 
/**
 * An AI service running an inference: healthy, just occupied, so a long
 * transcription does not read as an outage.
 */
busy?: boolean, 
/**
 * An LLM server: the models the table lists on it (one row per model,
 * one probe per server).
 */
models?: Array<string>, 
/**
 * An LLM server that says which models it holds in memory (Ollama's
 * `/api/ps`): those.
 */
resident?: Array<string>, 
/**
 * An AI service: whether its model is in memory (the status's `loaded`).
 */
loaded?: boolean, 
/**
 * When it was last asked (ms since the epoch); none before.
 */
checked_at?: number, 
/**
 * When its state last changed.
 */
changed_at?: number, 
/**
 * An AI service's own status (`ocr`, `face`): the dashboard's model lines.
 */
detail: unknown, 
/**
 * A music engine: what it makes (`music-gen`'s `GET /api/ai/music`,
 * YuE2-Turbo's fixed), what the chat's tools are cut to.
 */
music?: MusicCapabilities, };

export type BuildVersion = { 
/**
 * The workspace's version in Cargo.toml (`0.1.0`), raised by hand.
 */
version: string, 
/**
 * The commit, 40 hex digits; none for a build from a tree with neither
 * git nor the setup's record of it.
 */
commit: string | null, 
/**
 * When the commit was made (RFC 3339, the committer's offset).
 */
committed_at: string | null, 
/**
 * The backend's sources differed from the commit (changes not yet
 * committed were built in).
 */
dirty: boolean, };

export type ServiceHealthReply = { core: BuildVersion, 
/**
 * When the last round finished (ms since the epoch); none before the first.
 */
checked_at: number | null, services: Array<ServiceHealth>, };

export type QueueCounts = { queue: string, 
/**
 * Ready to be claimed.
 */
pending: number, 
/**
 * Pending, but not before its retry time.
 */
deferred: number, running: number, failed: number, 
/**
 * Waiting for its children.
 */
waiting: number, oldest_pending_seconds: number | null, 
/**
 * An internal pipeline's queue (the index, its re-pathing and deletion,
 * the photo index): its tasks are not a model's work, whatever the
 * monitor shows of the GPU. Every queue of a kind but a model stage
 * (`TaskKind`); one this build does not know is a model's.
 */
internal: boolean, };

export type RunningTaskView = { id: string, queue: string, task_type: string, payload: unknown, claimed_by: string | null, attempts: number, running_seconds: number | null, lease_remaining_seconds: number | null, };

export type PendingTaskView = { id: string, queue: string, task_type: string, payload: unknown, };

export type FailedTaskView = { id: string, queue: string, task_type: string, payload: unknown, attempts: number, last_error: string | null, age_seconds: number, };

export type QueueStatus = { queues: Array<QueueCounts>, running: Array<RunningTaskView>, next_pending: Array<PendingTaskView>, failed: Array<FailedTaskView>, resources: ArbiterSnapshot | null, };

export type PerformanceStats = { latency_us: number, seq_read_mbps: number, seq_write_mbps: number, rand_read_iops: number, };

export type PoolStats = { path: string, group: string, total_bytes: number, available_bytes: number, used_bytes: number, 
/**
 * The last measure of the pool, when it was measured.
 */
performance: PerformanceStats | null, };

export type FuseBenchmark = { measured_at: number, latency_us: number, seq_read_mbps: number, seq_write_mbps: number, rand_read_iops: number, };

export type HistogramSnapshot = { 
/**
 * How many waits (holds, checkpoints) were timed.
 */
acquisitions: number, total_ms: number, max_ms: number, 
/**
 * None before the first.
 */
p50_ms_at_most: number | null, p90_ms_at_most: number | null, p99_ms_at_most: number | null, };

export type WriterHoldSite = { at: string, count: number, total_ms: number, max_ms: number, };

export type WriterHoldSnapshot = { longest_in_total: Array<WriterHoldSite>, 
/**
 * How many waits (holds, checkpoints) were timed.
 */
acquisitions: number, total_ms: number, max_ms: number, 
/**
 * None before the first.
 */
p50_ms_at_most: number | null, p90_ms_at_most: number | null, p99_ms_at_most: number | null, };

export type CpuStats = { model: string, };

export type MemoryStats = { total_bytes: number, available_bytes: number, used_bytes: number, };

export type StorageStats = { pools: Array<PoolStats>, 
/**
 * The mount's last measure, when it was measured.
 */
fuse_performance: FuseBenchmark | null, };

export type DatabaseStats = { writer_wait: HistogramSnapshot, writer_hold: WriterHoldSnapshot, checkpoint: HistogramSnapshot, };

export type HostStats = { os: string, uptime_seconds: number, };

export type MountStats = { mount_point: string, };

export type SystemStats = { cpu: CpuStats, memory: MemoryStats, storage: StorageStats, database: DatabaseStats, system: HostStats, config: MountStats, };

export type UsageNode = { name: string, 
/**
 * `directory`, `file`, `denied` (nameless) or `error`.
 */
kind: string, size: number, children?: Array<UsageNode>, };
