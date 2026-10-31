// Made from apps/backend-rs/core/src/settings.rs by its test
// `the_frontend_types_are_generated_from_the_settings`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type Language = "ja" | "en";

export type AuditLevel = "off" | "write" | "all";

export type Permission = "Read" | "Write" | "Delete" | "Admin" | "Execute";

export type BackendType = "object" | "fs" | "gdrive";

export type StoragePool = { path: string, group: string, };

export type BackendConfig = { name: string, backend_type: BackendType, 
/**
 * The host folder (`fs`).
 */
path?: string | null, 
/**
 * The pools (`object`).
 */
storage_pools?: Array<StoragePool> | null, 
/**
 * The OAuth client (`gdrive`).
 */
google_client_id?: string | null, 
/**
 * The OAuth client's secret (`gdrive`).
 */
google_client_secret?: string | null, 
/**
 * The refresh token of the sign-in (`gdrive`).
 */
google_refresh_token?: string | null, 
/**
 * The folder mounted (`gdrive`); `root` when unset.
 */
google_root_folder_id?: string | null, 
/**
 * A shared drive to mount from (`gdrive`).
 */
google_shared_drive_id?: string | null, 
/**
 * Where the downloaded copies are kept (`gdrive`).
 */
google_cache_dir?: string | null, 
/**
 * For "gdrive": how many GiB the downloaded copies may take (10 when
 * unset); the least recently read go first.
 */
google_cache_max_gb?: number | null, 
/**
 * For "fs" and "gdrive", which keep no owner or ACL per entry: the owner
 * every entry has (default root, uid 0) and its group (default the
 * owner's uid).
 */
owner_uid?: number | null, owner_gid?: number | null, 
/**
 * For "fs" and "gdrive": the ACL every entry carries, uid (or "*") to
 * permissions. Unset, nobody but the owner and admins may see the
 * backend (`storage::backend_access`, security-review-2026-10-06.md
 * SR-17).
 */
acl?: { [key in string]: Array<Permission> } | null, };

export type ThinkingSupport = "toggle" | "always" | "none";

export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ThinkingWire = "reasoning_effort" | "chat_template_kwargs" | "disabled" | "between_tools";

export type AiEndpoint = { service: string, url: string, group: string, 
/**
 * The key the server at `url` asks for, on a row of any service:
 * Anthropic's `x-api-key` on an `anthropic` row, `Authorization: Bearer`
 * on every other (a cloud API, a llama-server started with `--api-key`,
 * an AI node's gateway). None: the calls carry no key. It goes to this
 * row's URL only ([`Self::api_key_to_send`], ai-backend-api-keys-2026-10-28.md).
 */
api_key?: string, 
/**
 * LLM rows: the one model this row serves (Ollama model name, or the
 * id an OpenAI-compatible server lists at `GET /models`).
 */
model?: string, 
/**
 * Stable identifier: what the assignments, the chat switcher and the
 * browser's saved choice name. The UI generates one on add; rows without
 * one (TOML) get a deterministic id from service, url and model
 * (`derive_row_id`). Every row has one once read.
 */
id?: string, 
/**
 * LLM rows: display name. Empty = `model @ group` (the group names the
 * backend the row runs on: gpu1, remote1, cloud, ...).
 */
label?: string, 
/**
 * LLM rows: sampling temperature as text. Absent = the default
 * (`DEFAULT_LLM_TEMPERATURE`); empty string = do not send the field
 * (reasoning models that reject it).
 */
temperature?: string, 
/**
 * LLM rows: the context window in tokens. An Ollama is asked for this
 * window (`num_ctx`); absent, for the model's own inside
 * `AI_OLLAMA_NUM_CTX_MIN`..`MAX`. A hosted API has nowhere to ask for it,
 * so this is the window its gauge counts against (llama-server's
 * `/props` still wins when it answers); absent, the chat hides its ring
 * rather than guess a share of an unknown window.
 */
context_length?: number, 
/**
 * LLM rows: whether the model takes images, for a server that cannot be
 * asked (a hosted API). Absent = what the server says; a server that
 * says nothing takes images on a row checked for captions only
 * (`LlmClient::image_capability`).
 */
images?: boolean, 
/**
 * LLM rows: whether what the chat's read tools return waits for the
 * user's click before it goes to this row's model
 * (security-review-fixes-2026-10-06.md SR-25). Absent = on for a row on
 * another node (`RowReach::OtherNode`), off otherwise.
 */
confirm_reads?: boolean, 
/**
 * LLM rows: how the model thinks (chat-features-2026-10-22.md T).
 * Absent (`auto`) = what its server says.
 */
thinking?: ThinkingSupport, 
/**
 * LLM rows: how deeply a thinking model thinks when the user has not
 * chosen. Absent = the server's default.
 */
thinking_level?: ThinkingLevel, 
/**
 * LLM rows: the depths the admin lets the user choose from
 * (chat-features-2026-10-22.md T, 10-24). Absent or empty = the user
 * does not choose and `thinking_level` is used. Kept shallow to deep
 * without repeats (`thinking::offered_levels`), and only the family's
 * (`LlmProvider::thinking_levels`).
 */
thinking_levels?: Array<ThinkingLevel>, 
/**
 * LLM rows of a family with more than one way to say it
 * (`LlmProvider::thinking_wires`); one of another family is dropped.
 * Absent = what the server shows, else the family's first.
 */
thinking_wire?: ThinkingWire, 
/**
 * LLM rows: how many calls the row takes at once (chat-features-2026-10-22.md
 * L). Absent = 1 for every family and group: the admin raises it for a
 * server known to take more.
 */
max_parallel?: number, 
/**
 * Whether the dashboard measures the row. Absent =
 * `ai_backends::benchmark_by_default` (off on a hosted API, which bills
 * each call).
 */
benchmark?: boolean, 
/**
 * `image-gen` rows: the most images one request may ask for. Absent =
 * [`DEFAULT_MAX_IMAGES`]. The admin's: the machine behind the row is
 * theirs to know.
 */
max_images?: number, 
/**
 * `image-gen` rows: the longest side, in pixels, of an image a request
 * may ask for and an engine may send back. Absent =
 * [`DEFAULT_MAX_IMAGE_SIDE`].
 */
max_image_side?: number, 
/**
 * `music-gen` rows: the longest piece, in seconds, a request may ask
 * for. Absent = [`DEFAULT_MAX_MUSIC_SECONDS`].
 */
max_duration?: number, 
/**
 * `image-gen` and `music-gen` rows: which engine, version and licence
 * the row's server runs, in the admin's words (FLUX.2 [klein] 4B,
 * Apache-2.0). Shown beside the row and to the admin who assigns it;
 * the licences of these engines differ in what may be done with their
 * output, and the backend cannot ask the server.
 */
license_note?: string, 
/**
 * `separation` rows: the models of the engine a user may ask for, by
 * their ids (`GET /api/ai/models`). Absent = the engine's first-listed
 * (its default) only. The admin's: the models differ much in what they
 * take of the GPU and the time, and the engine lists what it has, not
 * what it is meant to be asked for.
 */
allowed_models?: Array<string>, };

export type AiAssignments = { 
/**
 * The chat's model unless the user switches: one row, the model the
 * chat opens on (ai-chat-default-single-2026-10-26.md).
 */
chat?: string, 
/**
 * The rows the index captions with (the batch picks one whose group is
 * free). Empty: no captions.
 */
caption?: Array<string>, 
/**
 * Empty reads as unset: the chat's row.
 */
subtitle_translation?: Array<string>, };

export type ModelBundle = { 
/**
 * What names the bundle where a row's id goes. Not the id of any row,
 * nor of another bundle ([`check_model_bundles`]).
 */
id: string, 
/**
 * The name the model menu shows. Absent = the id.
 */
label?: string, 
/**
 * The ids of the rows of the endpoint table that serve it, in the order
 * they are tried: each an LLM row with a model.
 */
members: Array<string>, };

export type ToolPolicy = { providers: { [key in string]: boolean }, tools: { [key in string]: boolean }, };

export type Family = "llm" | "ai-worker" | "whisper" | "tts" | "separation" | "image-gen" | "music-gen" | "yue2-turbo" | "embedding";

export type RowField = "model" | "label" | "temperature" | "context_length" | "images" | "confirm_reads" | "thinking" | "thinking_level" | "thinking_levels" | "thinking_wire" | "max_parallel" | "benchmark" | "max_images" | "max_image_side" | "max_duration" | "license_note" | "allowed_models";

export type Purpose = "chat" | "caption" | "subtitle_translation";

export type ServiceTraits = { service: string, family: Family, 
/**
 * The fields a row of it takes; the others are dropped when a row is
 * read.
 */
fields: Array<RowField>, 
/**
 * The backend pulls a model the server does not have (Ollama).
 */
can_pull: boolean, 
/**
 * Switching its GPU group lets go of its model (`/api/ai/unload`, or
 * Ollama's `keep_alive: 0`).
 */
can_unload: boolean, 
/**
 * Measured unless the admin turns it off (a row on a hosted API is not,
 * whatever this says: it would be billed).
 */
benchmark_by_default: boolean, 
/**
 * What its rows can be assigned to.
 */
purposes: Array<Purpose>, 
/**
 * The group of a row whose admin left it blank.
 */
default_group: string, 
/**
 * The ways a row may say whether its model thinks, the default first;
 * empty for a family with one way.
 */
thinking_wires: Array<ThinkingWire>, 
/**
 * The depths its API takes, shallow to deep (`LlmProvider::thinking_levels`);
 * empty for a service that does not think.
 */
thinking_levels: Array<ThinkingLevel>, 
/**
 * What a new row's URL looks like (empty for an engine hosted
 * elsewhere, which has no port of the list).
 */
url_example: string, model_example?: string, };

export type ExternalServiceSwitches = { drawio: boolean, plantuml: boolean, mapTiles: boolean, soundfont: boolean, geocoding: boolean, 
/**
 * A torrent names its trackers, so this one has no URL: it is whether
 * the viewer may connect at all (security-review-fixes-2026-10-10.md SD-81).
 */
torrent: boolean, };

export type ExternalServices = { 
/**
 * The master switch.
 */
enabled: boolean, 
/**
 * Each feature's own switch under the master switch. One that is off
 * keeps its URL, so turning it on again is one click.
 */
services: ExternalServiceSwitches, 
/**
 * draw.io's embed editor origin.
 */
drawioUrl: string, 
/**
 * The PlantUML rendering endpoint; the encoded diagram is appended.
 */
plantumlUrl: string, 
/**
 * The raster tile template, with `{z}` / `{x}` / `{y}`.
 */
mapTileUrl: string, 
/**
 * The attribution HTML the tile provider requires.
 */
mapTileAttribution: string, 
/**
 * The base URL of the WebAudioFont instruments; `<preset>.js` is appended.
 */
soundfontUrl: string, 
/**
 * Nominatim's `reverse` endpoint. The server sends photo coordinates
 * there; the browser is not told it ([`Self::for_the_browser`]).
 */
geocodingUrl: string, };

export type Settings = { 
/**
 * Where the files are mounted.
 */
mount_point: string, 
/**
 * The port of the API (inside the container).
 */
api_port: number, 
/**
 * Sign-in with OIDC. Off is the development mode: every request is the
 * operator (`FS_NO_AUTH_UID`).
 */
auth_enabled: boolean, allow_sharing: boolean, allow_publishing: boolean, photo_explorer_enabled: boolean, photo_face_detection_enabled: boolean, photo_derivative_generation_enabled: boolean, photo_heic_high_quality_enabled: boolean, photo_similarity_detection_enabled: boolean, photo_semantic_search_enabled: boolean, photo_video_analysis_enabled: boolean, media_conversion_enabled: boolean, image_upscale_enabled: boolean, 
/**
 * The separation into stems (UVR's models), and so the dub, which
 * takes its instrumental from it. Off, neither is offered while a
 * separation row answers (`user_jobs::separation_offered`).
 */
audio_separation_enabled: boolean, 
/**
 * Whether users may switch the chat composer to "full access"
 * (chat-agent-upgrade-2026-09-20.md).
 */
ai_chat_full_access_enabled: boolean, 
/**
 * `run_code`: model-written Python in a throwaway container
 * (chat-code-execution-2026-09-24.md). Off unless an admin turns it on.
 */
code_sandbox_enabled: boolean, 
/**
 * The chat's yt-dlp tools (security-review-2026-10-06.md SR-4). Off
 * takes them out of the tool list; on, every call still waits for the
 * user's click.
 */
ai_chat_ytdlp_enabled: boolean, 
/**
 * Each user's own instructions to the chat, put into every turn's
 * system prompt below the rules (chat-features-2026-10-22.md D).
 */
ai_chat_custom_instructions_enabled: boolean, 
/**
 * The chat's `http_request` (chat-features-2026-10-22.md O): off until
 * an admin turns it on. Anything but a plain read, and a read after the
 * conversation has read something, waits for a click.
 */
ai_chat_http_request_enabled: boolean, 
/**
 * The hosts a read by `http_request` may go to without a click after
 * the conversation has read something (names separated by commas or
 * spaces; `*.example.com` for the names below it).
 */
ai_chat_http_allow_hosts: string, ai_processing_enabled: boolean, image_ai_processing_enabled: boolean, yomitoku_ocr_enabled: boolean, whisper_transcription_enabled: boolean, 
/**
 * Which operations of the mount are written to the audit log.
 */
audit_level: AuditLevel, 
/**
 * Where YomiToku runs: `auto`, `cpu` or `cuda:<n>`.
 */
ai_ocr_device: string, ai_index_max_image_pixels: number, ai_index_video_frame_interval_seconds: number, ai_index_batch_size: number, 
/**
 * The longest recording (minutes) that is split into stems: a longer one
 * is refused when the job is asked for (chat-features-2026-10-22.md U).
 */
separation_max_minutes: number, 
/**
 * What one user's files of the chat may come to in all: what they
 * attached or a tool made for a conversation, and the recordings waiting
 * to be sent (security-leftovers-fixes-2026-10-30.md 46b). 0 turns the
 * limit off.
 */
ai_chat_files_max_bytes_per_user: number, 
/**
 * How many chat turns run at once, in all (ai-router-2026-11-01.md A3):
 * a turn started past it is refused with `chat_busy`. A turn is the
 * whole of an answer, including a conversation's own turns and a
 * request that names no conversation. 0 turns the limit off.
 */
ai_chat_max_turns: number, 
/**
 * How many chat turns one user runs at once (refused with `chat_busy`
 * past it). 0 turns the limit off.
 */
ai_chat_max_turns_per_user: number, 
/**
 * How long a call waits for a free slot of a model row (the row's
 * `max_parallel`) before it fails. The slots go to the users in turn
 * (`llm_slots`), so a user with many calls does not hold up the rest.
 */
ai_llm_slot_wait_seconds: number, 
/**
 * How many read tools one reply of the model runs at once (ai-router-2026-11-01.md
 * A4): the calls that come in a row and only read (the tools of the
 * class `Read`, not the media tools) start together and their results
 * reach the model in the order they were called. Any other call ends
 * the run, and one that asks for a click is not in it. 1 runs them one
 * by one.
 */
ai_chat_max_parallel_reads: number, 
/**
 * How many sub-agents one `task` call runs at once, and so how many
 * `tasks` it may name.
 */
ai_chat_max_parallel_subagents: number, 
/**
 * What one user's jobs may hold for download at once: the outputs of the
 * ones that finished and the room the running ones were admitted for.
 * They go when downloaded or after a day. 0 turns the limit off.
 */
user_job_downloads_max_bytes_per_user: number, 
/**
 * The AI services: where each listens and which resource (group) it
 * occupies; a model row per model of the chat and the captions.
 * An AI service is there to take work when the table has a row for it
 * (AR-40): an empty table is a deployment with none.
 */
ai_endpoints: Array<AiEndpoint>, 
/**
 * The services the setup installed that the admin took out of the table
 * on purpose. A saved table lists the rows of the services installed
 * when it was saved; a service installed later has no row in it, and is
 * given its default row unless it is named here (`resolve_settings`).
 * The screen's save writes it.
 */
ai_services_declined: Array<string>, 
/**
 * Which LLM rows of `ai_endpoints` each use may run on, by row id: the
 * chat's default, the captions, the subtitles' translation. Unset uses
 * take their default row (`ai_backends::AiAssignments`).
 */
ai_assignments: AiAssignments, 
/**
 * Rows of `ai_endpoints` the admin declares to be one model, each under
 * a name (`llm_bundles`): the chat's model menu and the assignments'
 * chat can name a bundle where they name a row, and a turn runs on the
 * member that is up and has a free slot. A bundle's id is not a row's.
 */
ai_model_bundles: Array<ModelBundle>, 
/**
 * Which tools the chat may offer, by provider (`builtin:files`,
 * `builtin:web`, `mcp:<server>`) and by tool; the tool's own switch
 * beats its provider's (`tool_policy`). Not named = on. It only takes
 * tools out: the switches of the tools and an MCP server's `denyTools`
 * still decide first. The settings screen does not show it.
 */
ai_tool_policy: ToolPolicy, 
/**
 * The third-party hosts the web UI may contact, and the backend's
 * reverse geocoder.
 */
external_services: ExternalServices, photo_preview_max_edge: number, photo_preview_webp_quality: number, 
/**
 * The video preview's CRF, on libvpx-vp9's scale: larger is smaller and
 * blurrier.
 */
photo_preview_video_crf: number, default_language: Language, instance_name: string, 
/**
 * Empty = not configured (the OIDC rows).
 */
oidc_issuer_url: string, oidc_client_id: string, oidc_client_secret: string, oidc_redirect_url: string, 
/**
 * The native store with its pools, and the mounts of host folders and
 * Google Drive folders.
 */
backends: Array<BackendConfig>, };

export type Invalid = { "code": "at_least", min: number, } | { "code": "between", min: number, max: number, } | { "code": "required" } | { "code": "not_absolute" } | { "code": "malformed" } | { "code": "one_root_mount" } | { "code": "not_a_uid" } | { "code": "set_at_setup" } | { "code": "group_of_its_own" } | { "code": "id_taken" } | { "code": "not_an_llm_row" };

export type SettingError = { field: string, } & ({ "code": "at_least", min: number, } | { "code": "between", min: number, max: number, } | { "code": "required" } | { "code": "not_absolute" } | { "code": "malformed" } | { "code": "one_root_mount" } | { "code": "not_a_uid" } | { "code": "set_at_setup" } | { "code": "group_of_its_own" } | { "code": "id_taken" } | { "code": "not_an_llm_row" });

/** The services an endpoint row may name (`deploy/ai-services.json`). */
export const AI_ENDPOINT_SERVICES = ['ollama', 'openai', 'anthropic', 'whisper', 'yomitoku', 'face', 'clip', 'kokoro', 'separator', 'image-gen', 'music-gen', 'yue2-turbo', 'embedding'] as const;

export type AiServiceName = (typeof AI_ENDPOINT_SERVICES)[number];

/** What a row of each service takes, and what the backend does with it (`common::ai_backends::traits`). */
export const AI_SERVICE_TRAITS: ServiceTraits[] = [
  {
    "service": "ollama",
    "family": "llm",
    "fields": [
      "model",
      "label",
      "temperature",
      "context_length",
      "confirm_reads",
      "thinking",
      "thinking_level",
      "thinking_levels",
      "max_parallel",
      "benchmark"
    ],
    "can_pull": true,
    "can_unload": true,
    "benchmark_by_default": true,
    "purposes": [
      "chat",
      "caption",
      "subtitle_translation"
    ],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [
      "low",
      "medium",
      "high"
    ],
    "url_example": "http://127.0.0.1:11434",
    "model_example": "gemma4:e4b"
  },
  {
    "service": "openai",
    "family": "llm",
    "fields": [
      "model",
      "label",
      "temperature",
      "context_length",
      "images",
      "confirm_reads",
      "thinking",
      "thinking_level",
      "thinking_levels",
      "thinking_wire",
      "max_parallel",
      "benchmark"
    ],
    "can_pull": false,
    "can_unload": false,
    "benchmark_by_default": true,
    "purposes": [
      "chat",
      "caption",
      "subtitle_translation"
    ],
    "default_group": "cloud",
    "thinking_wires": [
      "reasoning_effort",
      "chat_template_kwargs"
    ],
    "thinking_levels": [
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh"
    ],
    "url_example": "http://127.0.0.1:8080/v1",
    "model_example": "gpt-5-mini / qwen3-vl-2b"
  },
  {
    "service": "anthropic",
    "family": "llm",
    "fields": [
      "model",
      "label",
      "context_length",
      "images",
      "confirm_reads",
      "thinking",
      "thinking_level",
      "thinking_levels",
      "thinking_wire",
      "max_parallel",
      "benchmark"
    ],
    "can_pull": false,
    "can_unload": false,
    "benchmark_by_default": true,
    "purposes": [
      "chat",
      "caption",
      "subtitle_translation"
    ],
    "default_group": "cloud",
    "thinking_wires": [
      "disabled",
      "between_tools"
    ],
    "thinking_levels": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ],
    "url_example": "https://api.anthropic.com",
    "model_example": "claude-sonnet-4-6"
  },
  {
    "service": "whisper",
    "family": "whisper",
    "fields": [
      "benchmark"
    ],
    "can_pull": false,
    "can_unload": true,
    "benchmark_by_default": true,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": "http://127.0.0.1:8604"
  },
  {
    "service": "yomitoku",
    "family": "ai-worker",
    "fields": [
      "benchmark"
    ],
    "can_pull": false,
    "can_unload": true,
    "benchmark_by_default": true,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": "http://127.0.0.1:8601"
  },
  {
    "service": "face",
    "family": "ai-worker",
    "fields": [
      "benchmark"
    ],
    "can_pull": false,
    "can_unload": true,
    "benchmark_by_default": true,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": "http://127.0.0.1:8602"
  },
  {
    "service": "clip",
    "family": "ai-worker",
    "fields": [
      "benchmark"
    ],
    "can_pull": false,
    "can_unload": true,
    "benchmark_by_default": true,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": "http://127.0.0.1:8603"
  },
  {
    "service": "kokoro",
    "family": "tts",
    "fields": [
      "benchmark"
    ],
    "can_pull": false,
    "can_unload": true,
    "benchmark_by_default": true,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": "http://127.0.0.1:8605"
  },
  {
    "service": "separator",
    "family": "separation",
    "fields": [
      "benchmark",
      "allowed_models"
    ],
    "can_pull": false,
    "can_unload": true,
    "benchmark_by_default": true,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": "http://127.0.0.1:8606"
  },
  {
    "service": "image-gen",
    "family": "image-gen",
    "fields": [
      "benchmark",
      "max_images",
      "max_image_side",
      "license_note"
    ],
    "can_pull": false,
    "can_unload": true,
    "benchmark_by_default": false,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": ""
  },
  {
    "service": "music-gen",
    "family": "music-gen",
    "fields": [
      "benchmark",
      "max_duration",
      "license_note"
    ],
    "can_pull": false,
    "can_unload": true,
    "benchmark_by_default": false,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": ""
  },
  {
    "service": "yue2-turbo",
    "family": "yue2-turbo",
    "fields": [
      "benchmark",
      "license_note"
    ],
    "can_pull": false,
    "can_unload": false,
    "benchmark_by_default": false,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": ""
  },
  {
    "service": "embedding",
    "family": "embedding",
    "fields": [
      "model",
      "max_parallel"
    ],
    "can_pull": false,
    "can_unload": false,
    "benchmark_by_default": false,
    "purposes": [],
    "default_group": "gpu1",
    "thinking_wires": [],
    "thinking_levels": [],
    "url_example": "http://127.0.0.1:6900"
  }
];

/** The rows the public shell configuration carries. */
export type PublicSettingKey = 'allow_sharing' | 'allow_publishing' | 'photo_explorer_enabled' | 'photo_derivative_generation_enabled' | 'photo_heic_high_quality_enabled' | 'media_conversion_enabled' | 'image_upscale_enabled' | 'ai_chat_full_access_enabled' | 'code_sandbox_enabled' | 'ai_processing_enabled' | 'external_services' | 'default_language' | 'instance_name';

export type PublicSettings = Pick<Settings, PublicSettingKey>;

/** The rows the setup page leaves out (it names them in `configured_secrets`). */
export type SecretSettingKey = 'ai_endpoints' | 'oidc_client_secret' | 'backends';

/** The rows the setup sets: the settings screen sends them back unchanged. */
export type BootSettingKey = 'mount_point' | 'api_port';

/** The public rows' defaults, for the page before the server has answered. */
export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  "ai_chat_full_access_enabled": true,
  "ai_processing_enabled": true,
  "allow_publishing": true,
  "allow_sharing": true,
  "code_sandbox_enabled": false,
  "default_language": "ja",
  "external_services": {
    "drawioUrl": "https://embed.diagrams.net",
    "enabled": true,
    "geocodingUrl": "",
    "mapTileAttribution": "&copy; <a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\" rel=\"noreferrer\">OpenStreetMap</a> contributors",
    "mapTileUrl": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    "plantumlUrl": "https://www.plantuml.com/plantuml/svg/",
    "services": {
      "drawio": true,
      "geocoding": true,
      "mapTiles": true,
      "plantuml": true,
      "soundfont": true,
      "torrent": true
    },
    "soundfontUrl": "https://surikov.github.io/webaudiofontdata/sound/"
  },
  "image_upscale_enabled": true,
  "instance_name": "RAG-System",
  "media_conversion_enabled": true,
  "photo_derivative_generation_enabled": true,
  "photo_explorer_enabled": true,
  "photo_heic_high_quality_enabled": true
};

/** The external services' defaults, the geocoder's URL included (the admin's form shows them). */
export const DEFAULT_EXTERNAL_SERVICES: ExternalServices = {
  "enabled": true,
  "services": {
    "drawio": true,
    "plantuml": true,
    "mapTiles": true,
    "soundfont": true,
    "geocoding": true,
    "torrent": true
  },
  "drawioUrl": "https://embed.diagrams.net",
  "plantumlUrl": "https://www.plantuml.com/plantuml/svg/",
  "mapTileUrl": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  "mapTileAttribution": "&copy; <a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\" rel=\"noreferrer\">OpenStreetMap</a> contributors",
  "soundfontUrl": "https://surikov.github.io/webaudiofontdata/sound/",
  "geocodingUrl": "https://nominatim.openstreetmap.org/reverse"
};

/** Every setting at its default, the native store in the setup's data directory: where tests start. */
export const EXAMPLE_SETTINGS: Settings = {
  "mount_point": "/mnt/rag",
  "api_port": 3000,
  "auth_enabled": false,
  "allow_sharing": true,
  "allow_publishing": true,
  "photo_explorer_enabled": true,
  "photo_face_detection_enabled": true,
  "photo_derivative_generation_enabled": true,
  "photo_heic_high_quality_enabled": true,
  "photo_similarity_detection_enabled": true,
  "photo_semantic_search_enabled": true,
  "photo_video_analysis_enabled": true,
  "media_conversion_enabled": true,
  "image_upscale_enabled": true,
  "audio_separation_enabled": true,
  "ai_chat_full_access_enabled": true,
  "code_sandbox_enabled": false,
  "ai_chat_ytdlp_enabled": true,
  "ai_chat_custom_instructions_enabled": true,
  "ai_chat_http_request_enabled": false,
  "ai_chat_http_allow_hosts": "",
  "ai_processing_enabled": true,
  "image_ai_processing_enabled": true,
  "yomitoku_ocr_enabled": true,
  "whisper_transcription_enabled": true,
  "audit_level": "write",
  "ai_ocr_device": "auto",
  "ai_index_max_image_pixels": 1572864,
  "ai_index_video_frame_interval_seconds": 60,
  "ai_index_batch_size": 128,
  "separation_max_minutes": 30,
  "ai_chat_files_max_bytes_per_user": 21474836480,
  "ai_chat_max_turns": 16,
  "ai_chat_max_turns_per_user": 3,
  "ai_llm_slot_wait_seconds": 600,
  "ai_chat_max_parallel_reads": 4,
  "ai_chat_max_parallel_subagents": 4,
  "user_job_downloads_max_bytes_per_user": 10737418240,
  "ai_endpoints": [
    {
      "service": "ollama",
      "url": "http://127.0.0.1:11434",
      "group": "gpu1",
      "model": "gemma4:e4b",
      "id": "6600b5867acd"
    },
    {
      "service": "whisper",
      "url": "http://127.0.0.1:8604",
      "group": "gpu1",
      "id": "bce95fa79616"
    },
    {
      "service": "yomitoku",
      "url": "http://127.0.0.1:8601",
      "group": "gpu1",
      "id": "16954c8e87b0"
    },
    {
      "service": "face",
      "url": "http://127.0.0.1:8602",
      "group": "gpu1",
      "id": "8af37bc659af"
    },
    {
      "service": "clip",
      "url": "http://127.0.0.1:8603",
      "group": "gpu1",
      "id": "cde8a458f3e0"
    },
    {
      "service": "kokoro",
      "url": "http://127.0.0.1:8605",
      "group": "gpu1",
      "id": "9d99f3eb0dff"
    },
    {
      "service": "separator",
      "url": "http://127.0.0.1:8606",
      "group": "gpu1",
      "id": "9371ce514788"
    }
  ],
  "ai_services_declined": [],
  "ai_assignments": {},
  "ai_model_bundles": [],
  "ai_tool_policy": {
    "providers": {},
    "tools": {}
  },
  "external_services": {
    "enabled": true,
    "services": {
      "drawio": true,
      "plantuml": true,
      "mapTiles": true,
      "soundfont": true,
      "geocoding": true,
      "torrent": true
    },
    "drawioUrl": "https://embed.diagrams.net",
    "plantumlUrl": "https://www.plantuml.com/plantuml/svg/",
    "mapTileUrl": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    "mapTileAttribution": "&copy; <a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\" rel=\"noreferrer\">OpenStreetMap</a> contributors",
    "soundfontUrl": "https://surikov.github.io/webaudiofontdata/sound/",
    "geocodingUrl": "https://nominatim.openstreetmap.org/reverse"
  },
  "photo_preview_max_edge": 1280,
  "photo_preview_webp_quality": 80,
  "photo_preview_video_crf": 63,
  "default_language": "ja",
  "instance_name": "RAG-System",
  "oidc_issuer_url": "",
  "oidc_client_id": "",
  "oidc_client_secret": "",
  "oidc_redirect_url": "",
  "backends": [
    {
      "name": "",
      "backend_type": "object",
      "storage_pools": [
        {
          "path": "/srv/rag-data/files",
          "group": "default"
        }
      ]
    }
  ]
};
