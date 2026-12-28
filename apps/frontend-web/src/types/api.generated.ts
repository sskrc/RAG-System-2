// Made from the API's answer types (apps/backend-rs/src/api/response_types.rs)
// by its test `the_frontend_types_are_generated_from_the_answers`. Not to be
// edited: run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

import type { Purpose } from './settings.generated';
import type { MediaJobSnapshot } from './mediaArbiter.generated';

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
lang: string, 
/**
 * The character and the style of a voice of the VOICEVOX/COEIROINK wrapper (`ずんだもん`,
 * `ノーマル`; `name` is both), and the character's id at its engine (what its pictures and
 * terms are found by). The router writes them for the wrapper's voices only: a protocol
 * engine's are not taken (sskrc/ai-router#23 D).
 */
speaker?: string | null, style?: string | null, speaker_uuid?: string | null, };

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

export type ScoreProblemCode = "header" | "structure" | "token" | "duration" | "tie" | "pitch" | "rest" | "chord" | "key" | "meter";

export type ScoreVoice = "Vocal" | "Ins";

export type SkippedItem = { ino: number, 
/**
 * `None` for an item the caller does not see, which answers as one that
 * is not there does.
 */
name: string | null, reason: SkipReason, };

export type SkipReason = "name_taken" | "denied" | "into_itself" | "other";

export type ArchiveContents = { entries: Array<ArchiveEntry>, truncated: boolean, };

export type ArchiveEntry = { name: string, size: number, is_dir: boolean, last_modified: string | null, 
/**
 * The entry's content needs a password. Only ZIP sets it: its name, size
 * and date are still listed from the central directory, but extracting
 * it is refused.
 */
encrypted?: boolean, };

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
expires_at: number | null, created_at: number, created_by: number, allow_write: boolean, allow_photo_mode: boolean, } & ({ "kind": "tree", inode_id: number, inode_name: string, } | { "kind": "album", photo_album_id: number, title: string, } | { "kind": "chat", session_id: string, title: string, });

export type ShareListingTarget = { "kind": "tree", inode_id: number, inode_name: string, } | { "kind": "album", photo_album_id: number, title: string, } | { "kind": "chat", session_id: string, title: string, };

export type MusicCapabilities = { length: MusicLength, 
/**
 * The longest piece, in seconds.
 */
max_seconds: number, 
/**
 * The shortest piece it makes when asked for seconds (`length` `duration`
 * or `capped`); an engine that does not say it makes the protocol's
 * shortest, [`MUSIC_MIN_SECONDS`] (ACE-Step's is 10:
 * ace-step-music-gen-2026-12-12.md).
 */
min_seconds: number, score: ScoreDialect | null, 
/**
 * The plans it takes; none when it makes no scores.
 */
plans: Array<MusicPlan>, 
/**
 * It makes an instrumental when given no lyrics.
 */
instrumental: boolean, 
/**
 * It takes a recording to make a song of (a cover): the recording is
 * transcribed and the piece follows its score.
 */
audio_input: boolean, 
/**
 * The qualities it may be asked for; none (an engine that does not say):
 * it is asked none, and the field is not sent to it.
 */
qualities: Array<MusicQuality>, 
/**
 * What it writes a score of a recording as besides the protocol's own ABC (`GET
 * /api/ai/transcribe`'s `formats`); AI-Router fills it, an engine that has no such way has
 * none. Read loosely: a format it does not know is dropped.
 */
score_formats: Array<ScoreFormat>, };

export type MusicLength = "duration" | "lyrics" | "capped";

export type MusicPlan = "full" | "melody" | "off";

export type MusicQuality = "draft" | "standard" | "high";

export type ScoreFormat = "abc" | "json" | "midi" | "all";

export type ScoreDialect = "abc-yue2";

export type ServiceHealth = { 
/**
 * Stable within one answer.
 */
id: string, 
/**
 * `office`, `qdrant`, `ai-router` or `ai-chat`.
 */
service: string, 
/**
 * `infra` or `ai`.
 */
kind: string, url: string, state: Reach, latency_ms?: number, error?: string, version?: string, 
/**
 * When it was last asked (ms since the epoch); none before.
 */
checked_at?: number, 
/**
 * When its state last changed.
 */
changed_at?: number, 
/**
 * What the target said of itself: AI-Router's status.
 */
detail: unknown, };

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

export type QueueStatus = { queues: Array<QueueCounts>, running: Array<RunningTaskView>, next_pending: Array<PendingTaskView>, failed: Array<FailedTaskView>, resources: QueueResources | null, };

export type QueueResources = { media: MediaJobSnapshot, };

export type PerformanceStats = { latency_us: number, seq_read_mbps: number, seq_write_mbps: number, rand_read_iops: number, };

export type PoolStats = { path: string, 
/**
 * The pools of a group hold the same files (mirrors).
 */
group: string, 
/**
 * Its disk is not there, or another one is in its place: it is neither
 * read nor written, and the sizes are 0.
 */
offline: boolean, 
/**
 * Its place in the order the pools in use are read, 0 first; `None` when
 * it is offline.
 */
read_rank: number | null, total_bytes: number, available_bytes: number, used_bytes: number, 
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

export type Reach = "unknown" | "up" | "down" | "disabled";

export type AssignableModel = { 
/**
 * What a request names: the row's id.
 */
id: string, label: string, 
/**
 * Whether it answers now. `unavailable` is never listed.
 */
state: 'up' | 'down' | 'unknown' | 'unavailable', 
/**
 * A row on a hosted API: what is sent to it leaves the network and is
 * billed.
 */
external: boolean, 
/**
 * A row's model.
 */
model?: string, 
/**
 * Whether it takes images, as far as the router says.
 */
images?: boolean, 
/**
 * The uses it can serve: the captions need a model that is not said not to
 * read images.
 */
purposes: Array<Purpose>, };

export type PurposeRows = { purpose: Purpose, models: Array<string>, 
/**
 * The admin assigned it; otherwise the models are its default.
 */
assigned: boolean, };

export type PinnedSetting = { key: string, env: string, };

export type AiRouterServiceStatus = { 
/**
 * `llm`, `embedding`, `whisper`, `ocr`, `faces`, `clip`, `tts`,
 * `separation`, `upscale`, `image-gen`, `music`, `search`.
 */
kind: string, 
/**
 * `unavailable`: the token may use no row of it.
 */
state: 'up' | 'down' | 'unknown' | 'unavailable', rows: number, up: number, };

export type EmbeddingIndexStatus = { 
/**
 * `compatible`: the router's embedding is the index's. `unrecorded`: the
 * index holds no vectors yet. `changed`: it is another model, the index
 * and the search do not use it, and the administrator has to index again.
 */
state: 'compatible' | 'unrecorded' | 'changed', 
/**
 * The model of the vectors the index holds.
 */
recorded_model?: string, 
/**
 * The model the router's embedding answers with.
 */
router_model?: string, };

export type AiRouterStatus = { 
/**
 * An address and a token are set. Without them nothing is offered.
 */
configured: boolean, 
/**
 * What the last round found: `up`, `down`, `unknown` (not asked yet) or
 * `disabled` (not set).
 */
reach: Reach, 
/**
 * Why it was not reached: no address of it, which is the operator's.
 */
error?: string, 
/**
 * When it was last asked (ms since the epoch).
 */
checked_at?: number, version?: string, 
/**
 * The name of the token the router knows this app by.
 */
token_name?: string, 
/**
 * Whether the token may use a hosted API (what is sent to it leaves the network).
 */
external_providers?: boolean, 
/**
 * What the token can use, by kind of work. Empty before the router first answered.
 */
services: Array<AiRouterServiceStatus>, 
/**
 * Whether the router's embedding is the model the index holds
 * (`services::index_router`). The handler of the screen sets it: it is
 * the backend's record, not the router's.
 */
embedding?: EmbeddingIndexStatus, };

export type AiBackendsReport = { 
/**
 * Where each purpose goes now, the defaults applied: ids of `models`.
 */
purposes: Array<PurposeRows>, 
/**
 * What a purpose can be assigned: AI-Router's LLM rows and bundles, as the
 * token may use them and as the router last said (ai-router-2026-11-01.md
 * C5a). Empty until the router has answered, or when it cannot be reached
 * (`router`): the screen shows what is saved.
 */
models: Array<AssignableModel>, 
/**
 * The settings the environment sets: what the screen saves for them is
 * replaced by the environment's value at the next start.
 */
pinned: Array<PinnedSetting>, 
/**
 * AI-Router, and what its token can use: the AI the app offers is what
 * this says (ai-router-2026-11-01.md C1).
 */
router: AiRouterStatus, };

export type McpServerState = "connected" | "failed" | "pending";

export type McpFailureCode = "invalid" | "blocked" | "not_started" | "unreachable" | "timeout" | "unauthorized" | "protocol";

export type McpServerStatus = { name: string, state: McpServerState, tool_count: number, 
/**
 * What the sweep said when it failed, as it said it (the screen's "詳しく").
 */
error?: string, 
/**
 * Why it failed (absent where the failure carried none).
 */
code?: McpFailureCode, };

export type ConnectionState = "up" | "down" | "refused" | "unknown";

export type ConnectionStatus = { name: string, state: ConnectionState, model_count: number, checked_at_ms?: number, };

export type ChatEngineStatus = { 
/**
 * The turn engine is running (false: it could not start, the chat has no turns).
 */
engine: boolean, 
/**
 * The MCP servers are switched on.
 */
mcp_enabled: boolean, mcp_servers: Array<McpServerStatus>, connections: Array<ConnectionStatus>, };
