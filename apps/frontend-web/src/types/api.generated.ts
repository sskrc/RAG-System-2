// Made from the API's answer types (apps/backend-rs/src/api/response_types.rs)
// by its test `the_frontend_types_are_generated_from_the_answers`. Not to be
// edited: run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

import type { ArbiterSnapshot } from './arbiter.generated';
import type { Purpose, ThinkingLevel, ThinkingSupport, ThinkingWire } from './settings.generated';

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

export type Reach = "unknown" | "up" | "down" | "disabled";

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

export type ChatModelKind = "row" | "bundle";

export type ChatModelRow = { id: string, label: string, 
/**
 * A bundle's entry takes the kind's name, `bundle`, for its provider.
 */
provider: string, 
/**
 * A bundle's: its first available member's model.
 */
model: string, 
/**
 * A bundle's: empty (its members are on groups of their own).
 */
group: string, kind: ChatModelKind, 
/**
 * A bundle's members, by row id, in the order they are tried; empty
 * for a row.
 */
members: Array<string>, 
/**
 * Checked for the RAG index's captions.
 */
caption: boolean, chat_default: boolean, 
/**
 * Whether the row's server answered the last round; null is not asked
 * yet. A row whose server was found down is not listed at all
 * (`chat_model_rows`).
 */
reachable: boolean | null, 
/**
 * How the model thinks (chat-features-2026-10-22.md T): the row's own
 * setting, else what its server said. The chat offers "off" for a
 * `toggle` row only; null is not asked yet.
 */
thinking: ThinkingSupport | null, 
/**
 * The depths the user may choose from on this row (the admin's list,
 * where a depth is sent at all); empty = the user does not choose.
 */
thinking_levels: Array<ThinkingLevel>, 
/**
 * The row's own depth, when it is one of `thinking_levels`: the chat
 * checks it until the user picks one. Null: the server's default, or
 * not one of the choices.
 */
thinking_level: ThinkingLevel | null, 
/**
 * Whether the model takes images (its server, else the row); null is
 * not asked yet.
 */
images: boolean | null, 
/**
 * The window the admin wrote on the row, in tokens (the gauge's own
 * answer is the server's, while the call runs); null where none is
 * written. A bundle's: the shortest of its members', null when one of
 * them has none.
 */
context_length: number | null, 
/**
 * Where the row's server is: an admin's only (SR-51).
 */
url?: string, };

export type ChatModelState = { provider: string, model: string, 
/**
 * Where the default row's server is: the admin's.
 */
base_url?: string, id?: string, label?: string, group?: string, available: Array<ChatModelRow>, };

export type CaptionModelRow = { id: string, label: string, provider: string, model: string, url: string, group: string, };

export type CaptionModelState = { provider: string, model: string, base_url?: string, selected: Array<CaptionModelRow>, };

export type NativeModelState = { provider: string, model: string, device?: string, binary?: string, };

export type AiModels = { chat: ChatModelState, caption?: CaptionModelState, embedding?: NativeModelState, ocr?: NativeModelState, transcription?: NativeModelState, };

export type FeatureState = { status: string, };

export type WebSearchState = { enabled: boolean, url: string, };

export type ResourcePolicy = { runtime: string, backend: string, preferred_backends: Array<string>, note: string, };

export type StartupBenchmarkItem = { key: string, 
/**
 * Display name when the key is not one the dashboard knows: the LLM
 * items are one per model row, so the row names itself here rather
 * than the frontend keeping a table of ids.
 */
label?: string, enabled: boolean, status: string, binary?: string, backend?: string, duration_ms?: number, metric_label?: string, metric_value?: number, detail?: string, error?: string, 
/**
 * Why the row has no figure when that is not a failure: `off` (the
 * admin switched its benchmark off, `AiEndpoint::benchmark`) or
 * `no_speed` (it answered and said no speed).
 */
reason?: string, 
/**
 * The row is on a hosted API and measured: each run is billed.
 */
billed?: boolean, };

export type StartupBenchmarksSnapshot = { status: string, items: Array<StartupBenchmarkItem>, };

export type AiStatus = { 
/**
 * `online`.
 */
status: string, models: AiModels, 
/**
 * The MCP host's own report (security-review-2026-10-06.md SR-24).
 */
mcp: unknown, photo: FeatureState, 
/**
 * Whether the composer's microphone can be used: voice input is on and
 * the whisper service was not found down (chat-media-input-2026-10-24.md).
 * Whether the page is a secure context is the browser's to say.
 */
voice_input: boolean, 
/**
 * Whether answers can be read aloud: a `tts` row answers. With
 * `voice_input`, what opens the spoken conversation
 * (ai-feature-availability-2026-10-27.md).
 */
speech_output: boolean, 
/**
 * The built-in tools the chat is given now, in the table's order: the
 * sections of "what the chat can do" (an engine that does not answer
 * takes its tool off both).
 */
tools: Array<string>, benchmarks?: StartupBenchmarksSnapshot, web_search?: WebSearchState, resource_policy?: ResourcePolicy, };

export type VoiceTranscript = { text: string, 
/**
 * The language whisper heard, as it names it (`ja`, `en`); empty when it did not say.
 */
language: string, };

export type ChatPreferences = { 
/**
 * Empty: none.
 */
custom_instructions: string, 
/**
 * Off: the admin took the feature out, and no turn uses them.
 */
enabled: boolean, max_chars: number, 
/**
 * What the model is given for them, after the rules (empty for none).
 */
prompt_section: string, };

export type ChatPreferencesUpdate = { custom_instructions: string, };

export type RowReach = "this_machine" | "other_node" | "hosted_api";

export type AutoAnswers = { 
/**
 * Whether the model takes images; none when the server does not say.
 */
images: boolean | null, context_length: number | null, 
/**
 * How the model thinks; `unsupported` when the server says nothing of it.
 */
thinking: ThinkingSupport, 
/**
 * The way the server is told, when it shows which.
 */
thinking_wire: ThinkingWire | null, };

export type AiBackendRow = { id: string, service: string, 
/**
 * Where its server is, as its URL tells: a hosted API bills each call
 * and is sent less (SR-25).
 */
reach: RowReach, 
/**
 * What the last background round found of its server.
 */
liveness: Reach, latency_ms?: number, error?: string, busy?: boolean, 
/**
 * Whether its model is in memory, where the server says.
 */
loaded?: boolean, 
/**
 * Whether the dashboard measures it when the admin has not said (the
 * row's `benchmark`).
 */
benchmark_default: boolean, 
/**
 * What the row's server said of its model, as the liveness round last
 * asked it (an LLM row; none before it was asked): the screen shows it
 * beside the fields left to the server.
 */
auto?: AutoAnswers, 
/**
 * What the dashboard's benchmark last found of the row: a figure, why
 * there is none (`reason`, `error`), or whether a run is billed. None
 * before the first round, and for a service the benchmark has no item for.
 */
benchmark?: StartupBenchmarkItem, };

export type PurposeRows = { purpose: Purpose, rows: Array<string>, 
/**
 * The admin assigned it; otherwise the rows are its default.
 */
assigned: boolean, };

export type PinnedSetting = { key: string, env: string, };

export type AiBackendsReport = { 
/**
 * Each row of the endpoint table, in its order.
 */
rows: Array<AiBackendRow>, 
/**
 * Where each purpose goes now, the defaults applied.
 */
purposes: Array<PurposeRows>, 
/**
 * The settings the environment sets: what the screen saves for them is
 * replaced by the environment's value at the next start.
 */
pinned: Array<PinnedSetting>, };

export type ChatSession = { id: string, title: string, title_overridden: boolean, model_id: string | null, pinned: boolean, last_prompt_tokens: number | null, last_context_length: number | null, created_at: number, updated_at: number, message_count: number, 
/**
 * First line of the newest visible message, for the list's subtitle.
 */
preview: string | null, };

export type MessageRole = "user" | "assistant" | "system";

export type MessageStatus = "complete" | "streaming" | "stopped" | "error";

export type ChatAttachmentRow = { id: string, position: number, kind: string, name: string, mime: string, size: number, truncated: boolean, 
/**
 * The opening of a text attachment, for the chip in the bubble.
 */
preview: string | null, };

export type MessageView = { id: string, seq: number, role: MessageRole, content: string, 
/**
 * How long the thinking was (0 when there was none). Its text comes
 * from `details?part=thinking`.
 */
thinking_chars: number, 
/**
 * The thinking's last line, for the folded card.
 */
thinking_tail: string | null, 
/**
 * The trace, its long strings cut (see [`abridge_trace`]).
 */
tool_trace: Array<Record<string, unknown>> | null, sources: Array<Record<string, unknown>> | null, presented_files: Array<Record<string, unknown>> | null, todos: Array<Record<string, unknown>> | null, status: MessageStatus, created_at: number, updated_at: number, 
/**
 * The endpoint-table row that answered (an assistant message); under a
 * bundle, the member that took the turn.
 */
row_id?: string, attachments: Array<ChatAttachmentRow>, };

export type SessionDetailResponse = { 
/**
 * Oldest first. The newest page, or the page before `before`.
 */
messages: Array<MessageView>, 
/**
 * Older messages remain: ask again with `before` = the first one's id.
 */
has_more: boolean, id: string, title: string, title_overridden: boolean, model_id: string | null, pinned: boolean, last_prompt_tokens: number | null, last_context_length: number | null, created_at: number, updated_at: number, message_count: number, 
/**
 * First line of the newest visible message, for the list's subtitle.
 */
preview: string | null, };

export type MessageDetails = { 
/**
 * `part=thinking`: the first `MAX_THINKING_CHARS` the server kept;
 * `thinking_chars` says how long it was in all.
 */
thinking?: string, thinking_chars?: number, 
/**
 * `part=trace`.
 */
tool_trace: Array<Record<string, unknown>>, };
