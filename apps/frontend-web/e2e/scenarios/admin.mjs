// API mocks for the admin screens: /settings (personal + full runtime config
// form), the EnableSmbModal opened from it, the first-run SetupWizard, and
// /logs. Fixed values only (no Date.now / random) so two captures match.
//
// Shapes follow the frontend readers and the backend handlers:
//   GET /api/fs/config            api/config.rs get_config (full config, secrets included, backends as an array)
//   GET /api/fs/smb/status        Settings.tsx refreshSmbStatus ({ enabled, username, provisioned, share })
//   GET /api/fs/photos/index-settings  Settings.tsx loadPhotoSettings (only when its dialog opens)
//   setup mode                    bootstrap/setup.rs setup_router: shell + fs/config are 404 setup_required,
//                                 status/defaults answer, everything else is 503 setup_in_progress
//   GET /api/fs/logs?limit=50     common/audit.rs AuditEntry (timestamp is a serde SystemTime)
//   GET /api/fs/logs/events       SSE, held open (nothing new arrives)
//
// `/api/fs/system/speed-test` (UserProvider runSpeedTest) needs care: the page
// shows bytes / wall-clock time, and its fallback, navigator.connection.downlink,
// is salted per browser launch (1.3 to 1.6 seen). The mock answers after a
// fixed 2.6 s with 3,600 bytes, so the rate is about 5.8k-11.7k bit/s (headers or not) for any
// duration between 2.6 s and the page's 5 s abort, and toFixed(2) prints
// "0.01 Mbps" every time.

import { click, evaluate, key, waitFor, sleep } from '../lib.mjs';

const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });

// --- /settings ------------------------------------------------------------

// One of each backend type, so the form draws the object store's pool list
// and BackendAccessFields twice (fs with ACL rows, gdrive with none).
const backends = [
  {
    name: 'Default',
    backend_type: 'object',
    storage_pools: [
      { path: '/srv/rag-data/nvme0', group: 'fast' },
      { path: '/srv/rag-data/nvme1', group: 'fast' },
      { path: '/srv/rag-data/hdd0', group: 'archive' },
    ],
  },
  {
    name: 'shared',
    backend_type: 'fs',
    path: '/srv/shared/projects',
    owner_uid: 1000,
    owner_gid: 1000,
    acl: { 1001: ['Read', 'Write', 'Execute'], '*': ['Read'] },
  },
  {
    name: 'drive',
    backend_type: 'gdrive',
    google_client_id: '123456789012-abcdefghijklmnop.apps.googleusercontent.com',
    google_client_secret: 'GOCSPX-fixture-client-secret',
    google_refresh_token: '1//0e-fixture-refresh-token',
    google_root_folder_id: 'root',
    google_shared_drive_id: '',
    google_cache_dir: '/var/cache/rag-system/gdrive',
    owner_uid: 1000,
    owner_gid: 100,
    acl: null,
  },
];

// Every kind of endpoint row: an Ollama LLM (assigned the chat and the captions), an
// OpenAI-compatible one (key, temperature, context length, confirm reads),
// an Anthropic one, and the four batch services on two GPU groups. Every row
// has an id: the AI backends section finds each row's state by it.
const aiEndpoints = [
  { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', model: 'gemma4:e4b', id: 'llm-gemma4' },
  { service: 'openai', url: 'https://api.openai.com/v1', group: 'cloud', model: 'gpt-5-mini', id: 'llm-openai', label: 'OpenAI (cloud)',
    api_key: 'sk-fixture-0000', temperature: '0.2', context_length: 128000, confirm_reads: true },
  { service: 'anthropic', url: 'https://api.anthropic.com', group: 'cloud', model: 'claude-sonnet-5-5', id: 'llm-claude', label: 'Claude Sonnet',
    api_key: 'sk-ant-fixture', thinking: 'always', thinking_level: 'medium' },
  { service: 'whisper', url: 'http://127.0.0.1:8604', group: 'gpu1', id: 'svc-whisper' },
  { service: 'yomitoku', url: 'http://127.0.0.1:8601', group: 'gpu1', id: 'svc-yomitoku' },
  { service: 'face', url: 'http://127.0.0.1:8602', group: 'gpu2', id: 'svc-face' },
  { service: 'clip', url: 'http://127.0.0.1:8603', group: 'gpu2', id: 'svc-clip' },
  { service: 'kokoro', url: 'http://127.0.0.1:8605', group: 'gpu1', id: 'svc-kokoro' },
  { service: 'image-gen', url: 'http://192.168.5.4:9001/image-gen', group: 'remote1', id: 'svc-imagegen', max_images: 4, max_image_side: 1024, license_note: 'FLUX.2 [klein] 4B, Apache-2.0' },
  { service: 'music-gen', url: 'http://192.168.5.4:9001/music-gen', group: 'remote1', id: 'svc-musicgen', max_duration: 180 },
];

// GET /api/fs/config/ai-backends (api/ai_backends.rs AiBackendsReport): what the
// backend knows about each saved row (the liveness sweep's copy, the server's
// answers) and where each use goes. One row of each state: reachable and
// loaded, a hosted API, one that cannot be reached.
const rowState = (id, service, reach, liveness, loaded, auto, benchmark_default = true, benchmark = undefined) =>
  ({ id, service, reach, liveness, ...(loaded === null ? {} : { loaded }), benchmark_default, ...(auto ? { auto } : {}), ...(benchmark ? { benchmark } : {}) });
const routerModel = (id, label, state, external, patch) =>
  ({ id, label, kind: 'row', state, external, purposes: patch.images === false ? ['chat', 'subtitle_translation'] : ['chat', 'caption', 'subtitle_translation'], ...patch });
const item = (key, patch) => ({ key, enabled: true, status: 'complete', ...patch });
const aiBackendsStatus = {
  rows: [
    rowState('llm-gemma4', 'ollama', 'this_machine', 'up', true, { images: true, context_length: 32768, thinking: 'toggle', thinking_wire: null }, true,
      item('llm:llm-gemma4', { metric_value: 41.8, metric_label: 'tok/s' })),
    rowState('llm-openai', 'openai', 'hosted_api', 'down', null, { images: null, context_length: null, thinking: 'none', thinking_wire: null }, false,
      item('llm:llm-openai', { status: 'error', error: 'connection refused' })),
    rowState('llm-claude', 'anthropic', 'hosted_api', 'up', null, { images: null, context_length: null, thinking: 'always', thinking_wire: null }, false,
      item('llm:llm-claude', { reason: 'off' })),
    rowState('svc-whisper', 'whisper', 'this_machine', 'up', false, undefined, true, item('whisper', { metric_value: 18.5, metric_label: '× realtime' })),
    rowState('svc-yomitoku', 'yomitoku', 'this_machine', 'up', false, undefined, true, item('yomitoku', { metric_value: 2.4, metric_label: 'pages/s' })),
    rowState('svc-face', 'face', 'this_machine', 'up', false, undefined, true, item('face_detection', { metric_value: 31.2, metric_label: 'images/s' })),
    rowState('svc-clip', 'clip', 'this_machine', 'down', false, undefined, true, item('photo_embedding', { status: 'error', error: 'connection refused' })),
    rowState('svc-kokoro', 'kokoro', 'this_machine', 'up', false, undefined, true, item('kokoro:svc-kokoro', { status: 'running' })),
    rowState('svc-imagegen', 'image-gen', 'other_node', 'up', false, undefined, false, item('image-gen:svc-imagegen', { reason: 'off' })),
    rowState('svc-musicgen', 'music-gen', 'other_node', 'unknown', null, undefined, false),
  ],
  // AI-Router's models (what a use is assigned): its LLM rows, then its bundles.
  // Not the app's table above: the ids happen to be the same in this fixture.
  models: [
    routerModel('llm-gemma4', 'gemma4:e4b', 'up', false, { model: 'gemma4:e4b', images: true }),
    routerModel('llm-openai', 'OpenAI (cloud)', 'down', true, { model: 'gpt-5-mini' }),
    routerModel('llm-claude', 'Claude Sonnet', 'up', true, { model: 'claude-sonnet-5-5' }),
    routerModel('cloud-pair', 'クラウドの 2 行', 'up', false, { kind: 'bundle', rows: 2, up: 1 }),
  ],
  purposes: [
    { purpose: 'chat', models: ['llm-gemma4'], assigned: true },
    { purpose: 'caption', models: ['llm-gemma4'], assigned: true },
    { purpose: 'subtitle_translation', models: ['llm-gemma4'], assigned: false },
  ],
  pinned: [],
  router: { configured: true, reach: 'up', version: '0.1.0', token_name: 'rag-system', external_providers: true, services: [{ kind: 'llm', state: 'up', rows: 3, up: 2 }] },
};

// Mixed destinations: a self-hosted draw.io (non-default host), defaults,
// a blanked soundfont URL ("no destination") and geocoding switched off.
const externalServices = {
  enabled: true,
  services: { drawio: true, plantuml: true, mapTiles: true, soundfont: true, geocoding: false, torrent: true },
  drawioUrl: 'https://drawio.lab.example.org',
  plantumlUrl: 'https://www.plantuml.com/plantuml/svg/',
  mapTileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  mapTileAttribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
  soundfontUrl: '',
  geocodingUrl: 'https://nominatim.openstreetmap.org/reverse',
};

const runtimeConfig = {
  mount_point: '/mnt/rag',
  auth_enabled: true,
  allow_sharing: true,
  allow_publishing: false,
  photo_explorer_enabled: true,
  photo_face_detection_enabled: true,
  photo_derivative_generation_enabled: true,
  photo_heic_high_quality_enabled: false,
  photo_similarity_detection_enabled: true,
  photo_semantic_search_enabled: true,
  photo_video_analysis_enabled: false,
  media_conversion_enabled: true,
  image_upscale_enabled: false,
  audio_separation_enabled: true,
  ai_chat_full_access_enabled: true,
  code_sandbox_enabled: false,
  ai_chat_ytdlp_enabled: true,
  api_port: 3000,
  ai_processing_enabled: true,
  image_ai_processing_enabled: true,
  yomitoku_ocr_enabled: true,
  whisper_transcription_enabled: false,
  audit_level: 'write',
  // Not auto/cpu, so the OCR device menu carries a third, file-set option.
  ai_ocr_device: 'cuda:1',
  ai_index_require_idle: true,
  ai_index_idle_grace_seconds: 30,
  ai_index_max_image_pixels: 1572864,
  ai_index_video_frame_interval_seconds: 60,
  ai_index_batch_size: 128,
  ai_endpoints: aiEndpoints,
  ai_assignments: { chat: 'llm-gemma4', caption: ['llm-gemma4'] },
  external_services: externalServices,
  ai_chat_provider: 'ollama',
  ai_caption_provider: 'ollama',
  ollama_chat_model: 'gemma4:e4b',
  ollama_vision_model: '',
  openai_chat_model: '',
  openai_vision_model: '',
  openai_temperature: '0.2',
  photo_preview_max_edge: 1280,
  photo_preview_webp_quality: 80,
  photo_preview_video_crf: 40,
  default_language: 'ja',
  instance_name: 'RAG-System Lab',
  // auth on, so the OIDC grid under the security section renders too.
  oidc_issuer_url: 'https://auth.lab.example.org/realms/rag',
  oidc_client_id: 'rag-system',
  oidc_client_secret: 'oidc-fixture-secret',
  oidc_redirect_url: 'http://127.0.0.1:28899/api/auth/callback',
  backends,
};

const smbStatus = { enabled: true, username: 'tester', provisioned: false, share: 'rag' };

const photoIndexSettings = {
  mode: 'blacklist',
  extensions: [
    { extension: 'jpg', media_type: 'image', asset_count: 1824, enabled: true },
    { extension: 'heic', media_type: 'image', asset_count: 412, enabled: true },
    { extension: 'png', media_type: 'image', asset_count: 97, enabled: false },
    { extension: 'mp4', media_type: 'video', asset_count: 63, enabled: true },
  ],
  directories: [
    { path: '/', parent_path: null, name: '', depth: 0, asset_count: 2396, enabled: true },
    { path: '/Photos', parent_path: '/', name: 'Photos', depth: 1, asset_count: 2201, enabled: true },
    { path: '/Photos/2026', parent_path: '/Photos', name: '2026', depth: 2, asset_count: 1340, enabled: true },
    { path: '/Screenshots', parent_path: '/', name: 'Screenshots', depth: 1, asset_count: 195, enabled: false },
  ],
};

// The sidebar reads the shell config; keep it in step with the admin config.
const settingsShell = { instance_name: 'RAG-System Lab', photo_explorer_enabled: true, allow_publishing: false, has_object_backend: true };

const settingsRoutes = async (url) => {
  const p = url.pathname;
  if (p === '/api/fs/config') return json(runtimeConfig);
  if (p === '/api/fs/config/ai-backends') return json(aiBackendsStatus);
  if (p === '/api/fs/smb/status') return json(smbStatus);
  if (p === '/api/fs/photos/index-settings') return json(photoIndexSettings);
  if (p === '/api/fs/system/speed-test') {
    await sleep(2600);
    return { status: 206, body: Buffer.alloc(3600, 0x61), contentType: 'application/octet-stream',
      headers: [{ name: 'Content-Range', value: 'bytes 0-3599/104857600' }, { name: 'Accept-Ranges', value: 'bytes' }] };
  }
  return undefined;
};

// Ready once the admin form has drawn its last section (the submit button),
// the gdrive backend's fields, the SMB card, and the speed test has answered.
const settingsReady = `/\\d Mbps/.test(document.body.innerText) && !!document.querySelector('form') && document.querySelectorAll('input[placeholder="/var/cache/rag-system/gdrive"]').length === 1 && [...document.querySelectorAll('button')].some((b) => b.textContent.includes('SMB'))`;

// --- setup wizard ---------------------------------------------------------

// What /api/setup/defaults sends (bootstrap/setup.rs get_setup_defaults): the
// settings with the secrets taken out (an endpoint's key sent as '', backends
// without the Google secrets) and the names of the rows that had one.
const setupDefaults = {
  mount_point: '/mnt/rag',
  auth_enabled: true,
  allow_sharing: true,
  allow_publishing: true,
  photo_explorer_enabled: true,
  photo_face_detection_enabled: true,
  photo_derivative_generation_enabled: true,
  photo_heic_high_quality_enabled: true,
  photo_similarity_detection_enabled: true,
  photo_semantic_search_enabled: true,
  photo_video_analysis_enabled: true,
  media_conversion_enabled: true,
  image_upscale_enabled: true,
  audio_separation_enabled: true,
  ai_chat_full_access_enabled: true,
  code_sandbox_enabled: false,
  ai_chat_ytdlp_enabled: true,
  api_port: 3000,
  ai_processing_enabled: true,
  image_ai_processing_enabled: true,
  yomitoku_ocr_enabled: true,
  whisper_transcription_enabled: true,
  ai_chat_provider: 'ollama',
  ai_caption_provider: 'ollama',
  ai_embedding_provider: 'llama_cpp',
  ai_embedding_model: 'multilingual-e5-large',
  ai_embedding_device: 'auto',
  ai_ocr_device: 'auto',
  ai_index_require_idle: true,
  ai_index_idle_grace_seconds: 30,
  ai_index_max_image_pixels: 1572864,
  ai_index_video_frame_interval_seconds: 60,
  ollama_chat_model: 'gemma4:e4b',
  ollama_vision_model: '',
  openai_chat_model: '',
  openai_vision_model: '',
  openai_temperature: '0.2',
  photo_preview_max_edge: 1280,
  photo_preview_webp_quality: 80,
  photo_preview_video_crf: 63,
  default_language: 'ja',
  instance_name: 'RAG-System',
  audit_level: 'write',
  oidc_issuer_url: 'https://auth.lab.example.org/realms/rag',
  oidc_client_id: 'rag-system',
  oidc_client_secret: '',
  oidc_redirect_url: 'http://127.0.0.1:28899/api/auth/callback',
  backends: [
    { name: 'Default', backend_type: 'object',
      storage_pools: [{ path: '/srv/rag-data/files', group: 'default' }, { path: '/srv/rag-data/files2', group: 'default' }] },
    { name: 'home', backend_type: 'fs', path: '/home/shared', owner_uid: 1000, owner_gid: 1000, acl: { '*': ['Read'] } },
  ],
  ai_endpoints: aiEndpoints.map((row) => (row.api_key ? { ...row, api_key: '' } : row)),
  ai_assignments: { chat: 'llm-gemma4', caption: ['llm-gemma4'] },
  external_services: externalServices,
  configured_secrets: ['ai_endpoints', 'oidc_client_secret'],
};

const setupRoutes = async (url, request) => {
  const p = url.pathname;
  if (p === '/api/v1/public/config/shell' || p === '/api/fs/config') return json({ error: 'setup_required' }, 404);
  if (p === '/api/setup/status') return json({ status: 'setup_required', setup_token_file: '/etc/rag-system/setup-token' });
  if (p === '/api/setup/defaults') return json(setupDefaults);
  if (p.startsWith('/api/v1/public/branding/')) return json({ error: 'not_found' }, 404);
  // The setup server's fallback for every other route.
  if (request.method === 'GET') return json({ error: 'setup_in_progress' }, 503);
  return undefined;
};

const setupReady = `!!document.querySelector('#setup-token') && !!document.querySelector('form button[type=submit]') && !!document.querySelector('input[name=mount_point]')`;

// --- /logs ----------------------------------------------------------------

// 2026-10-13 12:00:00 JST (03:00Z, the page's frozen "now") and back.
const T0 = Date.UTC(2026, 9, 13, 3, 0, 0) / 1000;
const ts = (agoSeconds, nanos = 0) => ({ secs_since_epoch: T0 - agoSeconds, nanos_since_epoch: nanos });
const entry = (id, ago, uid, action, path, status = 0, detail = null) => ({ id, timestamp: ts(ago, (id * 7919) % 1000000000), uid, gid: uid === 0 ? 0 : 1000, action, path, status, detail });

// Newest first, as GET /logs returns them. Covers each chip tone (info /
// warning / success / danger), services from `detail`, FUSE's lower-case
// names, long action names that ellipsize, a long path, and errno statuses.
const logs = [
  entry(1012, 4, 1000, 'UPLOAD', '/Photos/2026/10/IMG_2041.HEIC'),
  entry(1011, 9, 0, 'START', '/Videos/lecture-03.mkv', 0, 'service=FFMPEG; Job ID: 7f3a, Format: mp4'),
  entry(1010, 21, 1000, 'write', '/Documents/report-final.md'),
  entry(1009, 38, 1001, 'DELETE', '/Shared/old-drafts/draft-v1.docx'),
  entry(1008, 55, 0, 'UPSERT_DONE', '/Documents/papers/attention-is-all-you-need.pdf', 0, 'service=AI_index; chunks=42'),
  entry(1007, 73, 1000, 'rename', '/Documents/projects/rag-system/notes/2026-10-12-meeting-minutes-with-a-rather-long-file-name.md'),
  entry(1006, 96, 0, 'ERROR', '/Photos/2026/09/broken.jpg', 5, 'service=IMAGE_UPSCALE; Job ID: 19c2; Duration ms: 812; Error: decode failed'),
  entry(1005, 130, 1001, 'open', '/Shared/projects/plan.xlsx', 13),
  entry(1004, 181, 0, 'STOP', '/Videos/lecture-03.mp4', 0, 'service=FFMPEG; Job 7f3a registered as backend id Some(5521)'),
  entry(1003, 240, 1000, 'Config Update', '/api/fs/config'),
  entry(1002, 362, 1000, 'WebDAV MOVE', '/Music/album/track01.flac', 2),
  entry(1001, 600, 1000, 'LOOKUP', '/'),
];

const logsRoutes = async (url) => {
  const p = url.pathname;
  if (p === '/api/fs/logs') return json(url.searchParams.get('since_id') ? [] : logs);
  if (p === '/api/fs/logs/events') return 'hold';
  return undefined;
};

const logsReady = `document.querySelectorAll('.ui-list-scroll .ui-list-row').length >= ${logs.length}`;

// --- scenarios ------------------------------------------------------------

export const adminScenarios = {
  settings: { path: '/settings', user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady },
  'settings-smb': {
    path: '/settings', user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady,
    act: async (cdp) => {
      await click(cdp, `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'SMBアクセスを有効化' || b.textContent.trim() === 'Enable SMB access')`);
      if (!(await waitFor(cdp, `!!document.querySelector('[role=dialog][aria-modal=true] input[type=password]')`, 15000))) throw new Error('SMB modal did not open');
    },
  },
  // The AI backends section with its three model rows open (W, T, X).
  'settings-ai-backends': {
    path: '/settings', user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady,
    act: async (cdp) => {
      for (const name of ['gemma4:e4b', 'OpenAI (cloud)', 'Claude Sonnet', '読み上げ', '画像生成', '音楽生成']) {
        const toggle = `[...document.querySelectorAll('section')].find((s) => s.querySelector('[id$=-name]')?.textContent.trim() === ${JSON.stringify(name)})?.querySelector('button[aria-expanded]')`;
        await evaluate(cdp, `(${toggle})?.scrollIntoView({ block: 'center', behavior: 'instant' })`);
        await sleep(500);
        await click(cdp, toggle);
        if (!(await waitFor(cdp, `(${toggle})?.getAttribute('aria-expanded') === 'true'`, 10000))) throw new Error(`row ${name} did not open`);
      }
    },
  },
  // The AI backends rows closed: the list read as a table (name, connection, model, benchmark).
  'settings-ai-backends-rows': {
    path: '/settings', user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady,
    act: async (cdp) => {
      await evaluate(cdp, `[...document.querySelectorAll('h4')].find((h) => h.textContent.trim() === 'どこで何が動いているか' || h.textContent.trim() === 'Where things run')?.scrollIntoView({ block: 'start', behavior: 'instant' })`);
      await sleep(500);
    },
  },
  // The rows sorted by connection: reachable first, the heading marked.
  'settings-ai-backends-sorted': {
    path: '/settings', user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady,
    act: async (cdp) => {
      await evaluate(cdp, `[...document.querySelectorAll('h4')].find((h) => h.textContent.trim() === 'どこで何が動いているか' || h.textContent.trim() === 'Where things run')?.scrollIntoView({ block: 'start', behavior: 'instant' })`);
      const sortBy = `[...document.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent.trim() === '接続' || b.textContent.trim() === 'Connection')`;
      await click(cdp, sortBy);
      if (!(await waitFor(cdp, `(${sortBy})?.getAttribute('aria-pressed') === 'true'`, 10000))) throw new Error('did not sort');
      await evaluate(cdp, `[...document.querySelectorAll('h4')].find((h) => h.textContent.trim() === 'どこで何が動いているか' || h.textContent.trim() === 'Where things run')?.scrollIntoView({ block: 'start', behavior: 'instant' })`);
      await sleep(500);
    },
  },
  // "何に使うか": the three uses, one dropdown each. The chat takes one row
  // (ai-chat-default-single-2026-10-26.md); a second row is added to the
  // subtitles', and the captions' list is left open
  // (ai-purpose-assignments-2026-10-26.md).
  'settings-ai-usage': {
    path: '/settings', user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady,
    act: async (cdp) => {
      const option = (label) => `[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.trim().startsWith(${JSON.stringify(label)}))`;
      await evaluate(cdp, `document.getElementById('ai-usage-chat')?.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await sleep(300);
      await click(cdp, `document.getElementById('ai-usage-subtitle_translation')`);
      if (!(await waitFor(cdp, `!!(${option('Claude Sonnet')})`, 10000))) throw new Error('the subtitles list did not open');
      await click(cdp, option('gemma4:e4b'));
      await click(cdp, option('Claude Sonnet'));
      if (!(await waitFor(cdp, `document.getElementById('ai-usage-subtitle_translation')?.textContent.includes('、')`, 10000))) throw new Error('the second row was not added');
      // A list of several stays open after a pick; Escape closes it.
      await key(cdp, 'Escape', { code: 'Escape', keyCode: 27 });
      if (!(await waitFor(cdp, `!document.querySelector('[role=listbox]')`, 10000))) throw new Error('the subtitles list did not close');
      await click(cdp, `document.getElementById('ai-usage-caption')`);
      if (!(await waitFor(cdp, `document.querySelectorAll('[role=listbox][aria-multiselectable=true]').length === 1`, 10000))) throw new Error('the captions list did not open');
      await evaluate(cdp, `document.getElementById('ai-usage-chat')?.scrollIntoView({ block: 'start', behavior: 'instant' })`);
      await sleep(500);
    },
  },
  // F5 (ai-router-2026-11-01.md): the chat's default is a bundle of two rows,
  // one of AI-Router's (C5a); the chat's list, opened, offers the bundle after
  // the rows.
  'settings-ai-usage-bundle': {
    path: '/settings', user: { is_admin: true }, shell: settingsShell, ready: settingsReady,
    routes: async (url, request) => {
      if (url.pathname === '/api/fs/config') {
        return json({
          ...runtimeConfig,
          ai_assignments: { chat: 'cloud-pair', caption: ['llm-gemma4'] },
        });
      }
      return settingsRoutes(url, request);
    },
    act: async (cdp) => {
      await evaluate(cdp, `document.getElementById('ai-usage-chat')?.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await sleep(300);
      if (!(await evaluate(cdp, `document.getElementById('ai-usage-chat')?.textContent.includes('クラウドの 2 行')`))) throw new Error('the bundle is not the chat default');
      await click(cdp, `document.getElementById('ai-usage-chat')`);
      if (!(await waitFor(cdp, `[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.includes('束'))`, 10000))) throw new Error('the chat list has no bundle');
      await sleep(500);
    },
  },
  // C5a: AI-Router cannot be reached. The uses show what is saved, a model id
  // the app has no list for as it is, and the screen says why.
  'settings-ai-usage-away': {
    path: '/settings', user: { is_admin: true }, shell: settingsShell, ready: settingsReady,
    routes: async (url, request) => {
      if (url.pathname === '/api/fs/config') {
        return json({ ...runtimeConfig, ai_assignments: { chat: 'llm-gemma4', caption: ['an-old-row-id'] } });
      }
      if (url.pathname === '/api/fs/config/ai-backends') {
        return json({ ...aiBackendsStatus, models: [], purposes: [], router: { configured: true, reach: 'down', error: 'AI-Router did not answer', services: [] } });
      }
      return settingsRoutes(url, request);
    },
    act: async (cdp) => {
      await evaluate(cdp, `document.getElementById('ai-usage-chat')?.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await sleep(300);
      if (!(await evaluate(cdp, `document.getElementById('ai-usage-chat')?.textContent.includes('llm-gemma4') && document.getElementById('ai-usage-caption')?.textContent.includes('an-old-row-id')`))) throw new Error('the saved ids are not shown');
      if (!(await evaluate(cdp, `!!document.querySelector('[role=note]')?.textContent.includes('AI-Router')`))) throw new Error('the screen does not say AI-Router cannot be reached');
      await sleep(300);
    },
  },
  // Saved from the middle of the form: the bar stays at the bottom of the
  // screen and says the settings were saved, without the button.
  'settings-saved': {
    path: '/settings', user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady,
    act: async (cdp) => {
      await evaluate(cdp, `[...document.querySelectorAll('h4')].find((h) => h.textContent.trim() === 'どこで何が動いているか' || h.textContent.trim() === 'Where things run')?.scrollIntoView({ block: 'start', behavior: 'instant' })`);
      await sleep(300);
      // The button is there only while something is unsaved, and goes once it is saved.
      await evaluate(cdp, `document.querySelector('input[name=media_conversion_enabled]').click()`);
      if (!(await waitFor(cdp, `!!document.querySelector('form button[type=submit]')`, 5000))) throw new Error('no save button after a change');
      await evaluate(cdp, `document.querySelector('form button[type=submit]').click()`);
      if (!(await waitFor(cdp, `!!document.querySelector('form [role=status]')`, 10000))) throw new Error('no save result');
      if (await evaluate(cdp, `!!document.querySelector('form button[type=submit]')`)) throw new Error('the save button stayed after the save');
      await sleep(300);
    },
  },
  'settings-saved-mobile': {
    path: '/settings', mobile: true, user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady,
    act: async (cdp) => {
      await evaluate(cdp, `[...document.querySelectorAll('h4')].find((h) => h.textContent.trim() === 'どこで何が動いているか' || h.textContent.trim() === 'Where things run')?.scrollIntoView({ block: 'start', behavior: 'instant' })`);
      await sleep(300);
      // The button is there only while something is unsaved, and goes once it is saved.
      await evaluate(cdp, `document.querySelector('input[name=media_conversion_enabled]').click()`);
      if (!(await waitFor(cdp, `!!document.querySelector('form button[type=submit]')`, 5000))) throw new Error('no save button after a change');
      await evaluate(cdp, `document.querySelector('form button[type=submit]').click()`);
      if (!(await waitFor(cdp, `!!document.querySelector('form [role=status]')`, 10000))) throw new Error('no save result');
      if (await evaluate(cdp, `!!document.querySelector('form button[type=submit]')`)) throw new Error('the save button stayed after the save');
      await sleep(300);
    },
  },
  'settings-ai-backends-rows-mobile': {
    path: '/settings', mobile: true, user: { is_admin: true }, shell: settingsShell, routes: settingsRoutes, ready: settingsReady,
    act: async (cdp) => {
      await evaluate(cdp, `[...document.querySelectorAll('h4')].find((h) => h.textContent.trim() === 'どこで何が動いているか' || h.textContent.trim() === 'Where things run')?.scrollIntoView({ block: 'start', behavior: 'instant' })`);
      await sleep(500);
    },
  },
  setup: { path: '/', routes: setupRoutes, ready: setupReady },
  logs: { path: '/logs', user: { is_admin: true }, routes: logsRoutes, ready: logsReady },
};
