// Made from apps/backend-rs/core/src/settings.rs by its test
// `the_frontend_types_are_generated_from_the_settings`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type Purpose = "chat" | "caption" | "subtitle_translation" | "prompt_suggestion";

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
subtitle_translation?: Array<string>, 
/**
 * The rows that guess the user's next message after an answer. Unset is
 * the subtitles' default (a row on this machine: the conversation is not
 * sent out unasked). Empty: no suggestions.
 */
prompt_suggestion?: Array<string>, };

export type ToolPolicy = { providers: { [key in string]: boolean }, tools: { [key in string]: boolean }, };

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
 * Whether the chat's reads (list, read, search, view a file) on a model
 * AI-Router runs here wait for the user's click. On by default: the row
 * may sit on another of AI-Router's machines (SR-25). An external API's
 * rows, through AI-Router or not, keep their own `confirm_reads`
 * (github-issues-19-30-2026-12-04.md, Issue #24).
 */
ai_chat_confirm_router_reads: boolean, 
/**
 * Each user's own instructions to the chat, put into every turn's
 * system prompt below the rules (chat-features-2026-10-22.md D).
 */
ai_chat_custom_instructions_enabled: boolean, 
/**
 * What the chat remembers of each user across conversations: the model
 * keeps and forgets notes with its tools, every turn carries them, and
 * the user sees and removes them (chat-design-memory-schedule-2026-11-23.md M1).
 */
ai_chat_memory_enabled: boolean, 
/**
 * The chat's schedules: a request the server sends in a conversation of
 * the user's at the times the user set, with nobody at the screen
 * (chat-design-memory-schedule-2026-11-23.md S1). Off, none runs and none
 * is made.
 */
ai_chat_schedules_enabled: boolean, 
/**
 * The chat's own tools that the turn engine in this process runs
 * (ai-chat-move-back-2026-11-20.md C2). `run_code`: the model's Python in
 * a container, when the sandbox broker on this machine says it can start
 * a run. On, as it was on the chat server (the installer then sets the broker up).
 */
ai_chat_code_sandbox: boolean, 
/**
 * `http_request`: the model's own requests to public sites. Off until
 * the operator turns it on.
 */
ai_chat_http_request: boolean, 
/**
 * The hosts a read of `http_request` may reach unasked after something
 * was read (names, and `*.name` of two labels or more), separated by a
 * comma or a space.
 */
ai_chat_http_allow_hosts: string, 
/**
 * Whether the chat offers the `browser_*` tools and the live view of its
 * browser (a Chromium for each user, on this server).
 */
ai_chat_browser: boolean, 
/**
 * How long a turn waits for the app's own tool (the files') to answer.
 */
ai_chat_host_call_seconds: number, 
/**
 * How many read tools one reply of the model runs at once (1 to 16), and
 * how many sub-agents one `task` call runs at once (1 to 8).
 */
ai_chat_parallel_reads: number, ai_chat_parallel_subagents: number, 
/**
 * yt-dlp for the model (`yt_dlp_info`, `yt_dlp_search`, `yt_dlp_download`):
 * a call sends a request to a site the model picked. Off until the
 * operator turns it on. `ai_chat_yt_dlp_program`: the program (absolute);
 * empty is `yt-dlp`, then `python3 -m yt_dlp`.
 */
ai_chat_yt_dlp: boolean, ai_chat_yt_dlp_program: string, 
/**
 * How many runs of the media programs (ffmpeg, yt-dlp) the chat's tools
 * make at once on this machine, and for one user.
 */
ai_chat_media_runs: number, ai_chat_media_runs_per_user: number, 
/**
 * The machine's own SearXNG for `web_search`; empty goes through
 * AI-Router's search. `ai_chat_web_search` false: no `web_search` at all.
 */
ai_chat_searxng_url: string, ai_chat_web_search: boolean, ai_chat_searxng_user_agent: string, ai_chat_searxng_timeout_seconds: number, 
/**
 * The external MCP servers as the JSON of an MCP client's `mcpServers`
 * (`{"docs": {"command": "...", "args": ["--stdio"]}}`). A definition may
 * carry a key in its `env`, so the row is a secret. The screen for it is
 * the admin's (C4); here it is read.
 */
ai_chat_mcp_servers: string, ai_chat_connections: string, 
/**
 * Which of those servers the chat may use; empty is all of them.
 */
ai_chat_mcp_enabled: Array<string>, ai_chat_mcp_idle_seconds: number, ai_chat_mcp_timeout_seconds: number, ai_chat_mcp_cache_seconds: number, 
/**
 * The directories (absolute) the MCP servers are told of as their roots.
 */
ai_chat_mcp_roots: Array<string>, 
/**
 * The most steps of a turn (0 is no limit) and of a sub-agent.
 */
ai_chat_agent_max_steps: number, ai_chat_subagent_max_steps: number, 
/**
 * `run_code`'s sandbox: the broker's socket (absolute) and what a run asks
 * of it (within the broker's own maximum).
 */
ai_chat_sandbox_broker: string, ai_chat_sandbox_timeout_seconds: number, ai_chat_sandbox_memory_mb: number, ai_chat_sandbox_concurrent: number, ai_chat_sandbox_concurrent_per_user: number, 
/**
 * The files the turn engine keeps for a conversation's tools: the whole
 * store (MiB), one file (MiB) and how long a file is kept (seconds).
 */
ai_chat_engine_files_total_mb: number, ai_chat_engine_file_max_mb: number, ai_chat_engine_files_ttl_seconds: number, 
/**
 * The call mode's full-duplex dialogue (`GET /api/fs/ai/chat/sessions/:id/dialogue`,
 * voice-call-dialogue-2026-11-21.md): when AI-Router serves the `dialogue` kind (haru-server's
 * Haru-4B), the call talks to that model directly; off, or with no such row, the call is the
 * transcription, chat and speech one. The rest is the model's card (the upstream
 * `render_card`'s fields; a text is at most 1,000 characters). `ai_chat_dialogue_voice`: a
 * voice of the engine's configuration, empty for its default.
 */
ai_chat_dialogue_enabled: boolean, ai_chat_dialogue_persona: string, ai_chat_dialogue_name: string, ai_chat_dialogue_gender: string, ai_chat_dialogue_backchannel: string, ai_chat_dialogue_relationship: string, ai_chat_dialogue_situation: string, ai_chat_dialogue_voice: string, ai_processing_enabled: boolean, image_ai_processing_enabled: boolean, yomitoku_ocr_enabled: boolean, whisper_transcription_enabled: boolean, 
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
 * Whether Collabora's AI assistant is answered by AI-Router, as the user who
 * opened the document (chat-attachments-documents-office-2026-11-29.md D2). The
 * office server's own switch (`ai.enabled`) is written by the setup from the same name.
 */
ai_office_enabled: boolean, 
/**
 * The row Collabora's assistant is answered by. Empty: the chat's own when it is
 * not known not to call tools, else a row that says it calls them.
 */
ai_office_model: string, 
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
 * The chat's browser (a Chromium for each user, on this server:
 * browser-server-chromium-2026-11-29.md): one that no one used or watched
 * for this many minutes is stopped (its profile, the user's logins, stays).
 */
browser_idle_minutes: number, 
/**
 * How many users' browsers run at once: one more stops the one used least lately.
 */
browser_max_running: number, 
/**
 * The memory one user's browser may hold (MiB, its cgroup's `memory.max`).
 */
browser_memory_mb: number, 
/**
 * What one user's jobs may hold for download at once: the outputs of the
 * ones that finished and the room the running ones were admitted for.
 * They go when downloaded or after a day. 0 turns the limit off.
 */
user_job_downloads_max_bytes_per_user: number, 
/**
 * Where AI-Router is, the server the AI features are asked of
 * (ai-router-2026-11-01.md C1): empty is none. What the app offers of the
 * AI follows the router's answer to what its token may use
 * (`GET /v1/capabilities`): with none set, or none that answers, the
 * files go on and the AI features are not offered.
 */
ai_router_url: string, 
/**
 * The token the app asks AI-Router with (`air_...`). What the token may
 * use is the router's to say, and to change.
 */
ai_router_token: string, 
/**
 * The token the index workers ask AI-Router with (`air_...`): one of its own, that may use only what the
 * indexing calls (the models, the embeddings, the captions, the OCR, the faces, the CLIP and Whisper) and none
 * of the router's tools. A worker is a process of the least-trusted uid that reads the files; the token of
 * the chat is more than it needs (ai-router-security-review-2026-11-01.md RS-12). Empty: the workers ask
 * no router, and the index waits; they never fall back to `ai_router_token`, which may use the chat's
 * tools and the MCP servers (ai-router-finishing-2026-11-01.md).
 */
ai_router_worker_token: string, 
/**
 * Whether `ai_router_url` may be an `http://` address of another machine. Not by
 * default: the token (`air_...`) and what the users send the AI would cross the
 * network unencrypted. For a closed network the operator trusts; a loopback
 * address needs no such word (ai-router-security-review-2026-11-01.md RS-10).
 */
ai_router_allow_plaintext: boolean, 
/**
 * Which LLM rows of `ai_endpoints` each use may run on, by row id: the
 * chat's default, the captions, the subtitles' translation. Unset uses
 * take their default row (`ai_backends::AiAssignments`).
 */
ai_assignments: AiAssignments, 
/**
 * Which tools the chat may offer, by provider (the app's own classes
 * `app:files` and `app:photos`, the chat server's `builtin:web` and
 * `mcp:<server>`) and by tool; the tool's own switch beats its
 * provider's (`tool_policy`). Not named = on. It only takes tools out:
 * the switches of the tools and the chat server's token still decide
 * first. The settings screen does not show it.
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

export type Invalid = { "code": "at_least", min: number, } | { "code": "between", min: number, max: number, } | { "code": "required" } | { "code": "not_absolute" } | { "code": "malformed" } | { "code": "one_root_mount" } | { "code": "not_a_uid" } | { "code": "set_at_setup" } | { "code": "host_pattern", entry: string, } | { "code": "plaintext_off_machine" } | { "code": "issuer_unanswered" };

export type SettingError = { field: string, } & ({ "code": "at_least", min: number, } | { "code": "between", min: number, max: number, } | { "code": "required" } | { "code": "not_absolute" } | { "code": "malformed" } | { "code": "one_root_mount" } | { "code": "not_a_uid" } | { "code": "set_at_setup" } | { "code": "host_pattern", entry: string, } | { "code": "plaintext_off_machine" } | { "code": "issuer_unanswered" });

/** The rows the public shell configuration carries. */
export type PublicSettingKey = 'allow_sharing' | 'allow_publishing' | 'photo_explorer_enabled' | 'photo_derivative_generation_enabled' | 'photo_heic_high_quality_enabled' | 'media_conversion_enabled' | 'image_upscale_enabled' | 'ai_chat_full_access_enabled' | 'ai_processing_enabled' | 'external_services' | 'default_language' | 'instance_name';

export type PublicSettings = Pick<Settings, PublicSettingKey>;

/** The rows the setup page leaves out, or shows part of (it names them in `configured_secrets` when it holds more). */
export type SecretSettingKey = 'ai_chat_mcp_servers' | 'ai_chat_connections' | 'ai_router_token' | 'ai_router_worker_token' | 'oidc_client_secret' | 'backends';

/** The rows the setup sets: the settings screen sends them back unchanged. */
export type BootSettingKey = 'mount_point' | 'api_port';

/** The public rows' defaults, for the page before the server has answered. */
export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  "ai_chat_full_access_enabled": true,
  "ai_processing_enabled": true,
  "allow_publishing": true,
  "allow_sharing": true,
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
  "ai_chat_confirm_router_reads": true,
  "ai_chat_custom_instructions_enabled": true,
  "ai_chat_memory_enabled": true,
  "ai_chat_schedules_enabled": true,
  "ai_chat_code_sandbox": true,
  "ai_chat_http_request": false,
  "ai_chat_http_allow_hosts": "",
  "ai_chat_browser": true,
  "ai_chat_host_call_seconds": 600,
  "ai_chat_parallel_reads": 4,
  "ai_chat_parallel_subagents": 4,
  "ai_chat_yt_dlp": false,
  "ai_chat_yt_dlp_program": "",
  "ai_chat_media_runs": 2,
  "ai_chat_media_runs_per_user": 1,
  "ai_chat_searxng_url": "",
  "ai_chat_web_search": true,
  "ai_chat_searxng_user_agent": "rag-system-search/1",
  "ai_chat_searxng_timeout_seconds": 20,
  "ai_chat_mcp_servers": "",
  "ai_chat_connections": "",
  "ai_chat_mcp_enabled": [],
  "ai_chat_mcp_idle_seconds": 300,
  "ai_chat_mcp_timeout_seconds": 20,
  "ai_chat_mcp_cache_seconds": 60,
  "ai_chat_mcp_roots": [],
  "ai_chat_agent_max_steps": 40,
  "ai_chat_subagent_max_steps": 12,
  "ai_chat_sandbox_broker": "/run/rag-sandbox-broker.sock",
  "ai_chat_sandbox_timeout_seconds": 30,
  "ai_chat_sandbox_memory_mb": 1024,
  "ai_chat_sandbox_concurrent": 2,
  "ai_chat_sandbox_concurrent_per_user": 1,
  "ai_chat_engine_files_total_mb": 10240,
  "ai_chat_engine_file_max_mb": 5120,
  "ai_chat_engine_files_ttl_seconds": 86400,
  "ai_chat_dialogue_enabled": true,
  "ai_chat_dialogue_persona": "20歳の大学2年生。明るく好奇心旺盛で、カフェ巡りと音楽が好き。最近は料理にも凝っている。普段はフランクで親しみやすく、友達とは冗談も言い合う。相手の話をよく聞き、気になったことはすぐ質問する。自分の体験や意見も積極的に話し、話題が途切れたら自分から新しい話題を振る。",
  "ai_chat_dialogue_name": "ハル",
  "ai_chat_dialogue_gender": "female",
  "ai_chat_dialogue_backchannel": "mid",
  "ai_chat_dialogue_relationship": "相手とは仲の良い友達。",
  "ai_chat_dialogue_situation": "電話で気軽に雑談している。話題は決めず、お互いに質問や相槌、ツッコミを交えながら自然に会話を続ける。",
  "ai_chat_dialogue_voice": "",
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
  "ai_office_enabled": true,
  "ai_office_model": "",
  "ai_chat_max_turns": 16,
  "ai_chat_max_turns_per_user": 3,
  "browser_idle_minutes": 10,
  "browser_max_running": 4,
  "browser_memory_mb": 2048,
  "user_job_downloads_max_bytes_per_user": 10737418240,
  "ai_router_url": "",
  "ai_router_token": "",
  "ai_router_worker_token": "",
  "ai_router_allow_plaintext": false,
  "ai_assignments": {},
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
