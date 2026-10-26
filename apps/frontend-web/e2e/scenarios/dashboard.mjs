// API mocks for the admin dashboard (/dashboard): every card in its populated state.
// Fixed values only (no Date.now / random) so two captures are identical.
// Shapes follow the backend handlers: api/system.rs (stats, disk-usage),
// api/service_health.rs (services), ai_chat/status_payload.rs (ai/status),
// stores/task_queue_store.rs (tasks/status).

const GiB = 1024 ** 3;
const TiB = 1024 ** 4;
const MiB = 1024 ** 2;

// Shell overrides: lib.mjs's defaultShell turns publishing off, which would
// replace the published-pages list with its "disabled" note.
export const dashboardShell = { allow_publishing: true, allow_sharing: true, has_object_backend: true, ai_processing_enabled: true };

const pool = (path, group, total, used, performance) => ({ path, group, total_bytes: total, available_bytes: total - used, used_bytes: used, performance });

const systemStats = {
  cpu: { model: 'AMD Ryzen 9 7950X 16-Core Processor' },
  memory: { total_bytes: 64 * GiB, available_bytes: 25 * GiB, used_bytes: 39 * GiB },
  storage: {
    // pools[0] carries the "fastest" badge; the card sorts by path for display.
    pools: [
      pool('/srv/rag-data/nvme0', 'fast', 2 * TiB, Math.round(0.42 * 2 * TiB), { latency_us: 84, seq_read_mbps: 3124.6, seq_write_mbps: 2650.3, rand_read_iops: 412345.7 }),
      pool('/srv/rag-data/nvme1', 'fast', 2 * TiB, Math.round(0.41 * 2 * TiB), { latency_us: 91, seq_read_mbps: 3010.2, seq_write_mbps: 2588.9, rand_read_iops: 398120.4 }),
      pool('/srv/rag-data/hdd0', 'archive', 8 * TiB, Math.round(0.93 * 8 * TiB), { latency_us: 6120, seq_read_mbps: 241.8, seq_write_mbps: 228.4, rand_read_iops: 182.6 }),
      pool('/srv/rag-data/hdd1', 'archive', 8 * TiB, Math.round(0.76 * 8 * TiB), null),
    ],
    fuse_performance: { latency_us: 152, seq_read_mbps: 2210.4, seq_write_mbps: 1580.9, rand_read_iops: 98210.0, measured_at: 1790812800 },
  },
  database: {
    writer_wait: { acquisitions: 18234, total_ms: 9120, max_ms: 210, p50_ms_at_most: 1, p90_ms_at_most: 2, p99_ms_at_most: 16 },
    writer_hold: { acquisitions: 18234, total_ms: 20510, max_ms: 380, p50_ms_at_most: 2, p90_ms_at_most: 4, p99_ms_at_most: 32,
      longest_in_total: [{ at: 'src/stores/photo_store/assets.rs:212', count: 830, total_ms: 6400, max_ms: 380 }] },
    checkpoint: { acquisitions: 412, total_ms: 15656, max_ms: 120, p50_ms_at_most: 32, p90_ms_at_most: 64, p99_ms_at_most: 128 },
  },
  system: { os: 'Ubuntu 24.04.3 LTS', uptime_seconds: 1_123_456 },
  config: { mount_point: '/mnt/rag' },
};

const benchmarkItems = [
  { key: 'llm:chat-gemma', label: 'Gemma 4 E4B @ gpu1', enabled: true, status: 'operational', binary: null, backend: 'cuda',
    duration_ms: 1840, metric_label: 'tokens/sec', metric_value: 72.4, detail: 'http://127.0.0.1:11434 · prompt "Hi" · think=false', error: null },
  { key: 'rag_embedding', label: null, enabled: true, status: 'operational', binary: '/opt/rag/prebuilt-binaries/llama.cpp/cuda-modern/llama-server', backend: 'cuda-modern',
    duration_ms: 42, metric_label: null, metric_value: null, detail: 'unique sentence (2nd request) · 1024 dims', error: null },
  { key: 'yomitoku', label: null, enabled: true, status: 'running', binary: null, backend: 'cuda',
    detail: 'benchmarks/ocr-sample.png', error: null },
  { key: 'face_detection', label: null, enabled: true, status: 'operational', binary: null, backend: 'cpu',
    duration_ms: 712, detail: 'benchmarks/faces.jpg · det_size 640', error: null },
  { key: 'whisper', label: null, enabled: true, status: 'error', binary: '/opt/rag/prebuilt-binaries/whisper.cpp/vulkan/whisper-cli', backend: 'vulkan',
    duration_ms: 30512, detail: 'benchmarks/speech-ja.wav · model ggml-large-v3-turbo.bin', error: 'whisper-cli exited with status 1: failed to initialize Vulkan device' },
  { key: 'photo_embedding', label: null, enabled: true, status: 'pending', binary: null, backend: null, detail: 'model ViT-L-14 · 8 queries (2nd request)', error: null },
  { key: 'image_upscale', label: null, enabled: false, status: 'disabled', binary: null, backend: null, detail: 'benchmarks/upscale.jpg · model realesrgan-x4plus', error: null },
];

const aiStatus = {
  status: 'online',
  qdrant: { status: 'operational', available: true, base_url: 'http://127.0.0.1:6333', error: null, latency_ms: 3, monitored_by: 'Rust' },
  ai_worker: {
    status: 'operational', available: true, error: null, worker_status: 'ready', base_url: 'http://127.0.0.1:8601', latency_ms: 14, monitored_by: 'Rust',
    ocr: { provider: 'yomitoku', configured_device: 'auto', actual_device: 'cuda:0', device: 'cuda:0', loaded: true, supported_devices: ['cpu', 'cuda'], status: 'ready', error: null },
    face: { provider: 'insightface', backend: 'onnxruntime', device: 'cuda:0', loaded: false, execution_provider: 'CUDAExecutionProvider', execution_providers: ['CUDAExecutionProvider', 'CPUExecutionProvider'], ctx_id: 0, det_size: 640, error: null },
  },
  benchmarks: { status: 'running', items: benchmarkItems },
  models: {
    chat: { provider: 'ollama', model: 'gemma4:e4b', base_url: 'http://127.0.0.1:11434', id: 'chat-gemma', label: 'Gemma 4 E4B', group: 'gpu1', available: [] },
    caption: {
      provider: 'ollama', model: 'qwen3-vl:8b', base_url: 'http://127.0.0.1:11434',
      selected: [
        { id: 'cap-qwen', label: 'Qwen3-VL 8B', provider: 'ollama', model: 'qwen3-vl:8b', url: 'http://127.0.0.1:11434', group: 'gpu1' },
        { id: 'cap-llama', label: 'llama-server', provider: 'openai', model: 'gemma-3-12b-it', url: 'http://192.168.5.4:8080/v1', group: 'gpu2' },
      ],
    },
    embedding: { provider: 'llama.cpp', device: 'cuda-modern', model: 'bge-m3-Q8_0.gguf', binary: 'cuda-modern/llama-server' },
    ocr: { provider: 'disabled', model: 'none' },
    transcription: { provider: 'whisper.cpp', device: 'vulkan', model: 'ggml-large-v3-turbo.bin', binary: 'vulkan/whisper-cli' },
  },
  mcp: { status: 'disabled' },
  photo: { status: 'enabled' },
  ollama: { status: 'operational', available: true, base_url: 'http://127.0.0.1:11434', version: '0.12.6', latency_ms: 7, monitored_by: 'Rust', error: null },
  openai: null,
  chat_backend: { status: 'operational', available: true, base_url: 'http://127.0.0.1:11434', version: '0.12.6', latency_ms: 7, monitored_by: 'Rust', error: null,
    provider: 'ollama', model: 'gemma4:e4b', id: 'chat-gemma', label: 'Gemma 4 E4B' },
  resource_policy: { runtime: 'local', backend: 'cuda-modern', preferred_backends: ['cuda-modern', 'cuda-legacy', 'hip', 'openvino', 'vulkan', 'cpu'], note: '' },
};

// Topology children: infra (dependency rows) and ai (important rows) with one
// failing service, one busy service and one not configured.
const services = {
  services: [
    { id: 'core', service: 'core', kind: 'core', status: 'operational', available: true, version: '0.42.0' },
    { id: 'office', service: 'office', kind: 'infra', url: 'http://127.0.0.1:28080', status: 'operational', available: true, latency_ms: 18 },
    { id: 'qdrant', service: 'qdrant', kind: 'infra', url: 'http://127.0.0.1:6333', status: 'operational', available: true, latency_ms: 3 },
    { id: 'embedding', service: 'embedding', kind: 'infra', url: 'http://127.0.0.1:6900', status: 'operational', available: true, latency_ms: 5 },
    { id: 'ollama', service: 'ollama', kind: 'ai', group: 'gpu1', url: 'http://127.0.0.1:11434', status: 'operational', available: true, latency_ms: 7, version: '0.12.6',
      models: ['gemma4:e4b', 'qwen3-vl:8b'] },
    { id: 'openai', service: 'openai', kind: 'ai', group: 'gpu2', url: 'http://192.168.5.4:8080/v1', status: 'operational', available: true, latency_ms: 22,
      models: ['gemma-3-12b-it'] },
    { id: 'yomitoku', service: 'yomitoku', kind: 'ai', group: 'gpu1', url: 'http://127.0.0.1:8601', status: 'operational', available: true, latency_ms: 14, busy: true },
    { id: 'face', service: 'face', kind: 'ai', group: 'gpu1', url: 'http://127.0.0.1:8602', status: 'operational', available: true, latency_ms: 11, busy: false },
    { id: 'clip', service: 'clip', kind: 'ai', group: 'gpu1', url: 'http://127.0.0.1:8603', status: 'http_503', available: false, latency_ms: 9, error: 'HTTP 503 Service Unavailable' },
    { id: 'whisper', service: 'whisper', kind: 'ai', group: 'gpu2', url: 'http://127.0.0.1:8604', status: 'down', available: false, latency_ms: 2001,
      error: 'connection refused (os error 111)' },
  ],
};

const officeStatus = { status: 'operational', error: null };

// Queue monitor: a running model queue holding the GPU slot, a model queue
// waiting for that slot, an internal pipeline running, a queued one with a
// failure, and an idle queue.
const task = (id, queue, task_type, path, extra = {}) => ({ id, queue, task_type, payload: { path }, ...extra });
const tasksStatus = {
  queues: [
    { queue: 'ollama', pending: 37, deferred: 2, running: 1, failed: 0, waiting: 0, oldest_pending_seconds: 1520, internal: false },
    { queue: 'yomitoku', pending: 12, deferred: 0, running: 1, failed: 1, waiting: 0, oldest_pending_seconds: 610, internal: false },
    { queue: 'rag_index', pending: 148, deferred: 0, running: 2, failed: 0, waiting: 6, oldest_pending_seconds: 3725, internal: true },
    { queue: 'photo_index', pending: 9, deferred: 0, running: 0, failed: 2, waiting: 0, oldest_pending_seconds: 95, internal: true },
    { queue: 'whisper', pending: 0, deferred: 0, running: 0, failed: 0, waiting: 0, oldest_pending_seconds: null, internal: false },
  ],
  running: [
    task('t-0101', 'ollama', 'caption', '/写真/2026/09/IMG_4821.HEIC', { claimed_by: 'worker-gpu1-a', attempts: 1, running_seconds: 48, lease_remaining_seconds: 252 }),
    task('t-0102', 'yomitoku', 'ocr', '/書類/請求書_2026-09.pdf', { claimed_by: 'worker-gpu1-b', attempts: 2, running_seconds: 312, lease_remaining_seconds: 88 }),
    task('t-0103', 'rag_index', 'index_file', '/プロジェクト/設計書/アーキテクチャ概要.md', { claimed_by: 'rag-index-1', attempts: 1, running_seconds: 4 }),
    task('t-0104', 'rag_index', 'index_file', '/研究/論文/transformer-survey-2026.pdf', { claimed_by: 'rag-index-2', attempts: 1, running_seconds: 3790 }),
  ],
  next_pending: [
    task('t-0201', 'ollama', 'caption', '/写真/2026/09/IMG_4822.HEIC'),
    task('t-0202', 'ollama', 'caption', '/写真/2026/09/IMG_4823.HEIC'),
    task('t-0203', 'yomitoku', 'ocr', '/書類/見積書_A-1029.pdf'),
    task('t-0204', 'rag_index', 'index_file', '/プロジェクト/議事録/2026-10-06.md'),
    task('t-0205', 'rag_index', 'index_file', '/プロジェクト/議事録/2026-10-13.md'),
    task('t-0206', 'photo_index', 'photo_index', '/写真/2026/10/DSC00412.ARW'),
  ],
  failed: [
    task('t-0301', 'yomitoku', 'ocr', '/書類/スキャン_破損.pdf', { attempts: 3, last_error: 'PDF page 4: invalid xref table', age_seconds: 1830 }),
    task('t-0302', 'photo_index', 'photo_index', '/写真/2026/08/VID_0012.MOV', { attempts: 3, last_error: 'ffmpeg exited with status 1: moov atom not found', age_seconds: 7260 }),
    task('t-0303', 'photo_index', 'photo_index', '/写真/2026/08/IMG_0099.JPG', { attempts: 3, last_error: 'image decode failed: unexpected EOF', age_seconds: 7300 }),
  ],
  slots: [
    { group: 'gpu1', holder: 'worker-gpu1-a', slot: 0, yielded: false, expires_in_seconds: 27 },
  ],
  chat_priority_active: false,
};

const pages = [
  { slug: 'team-handbook', inode_id: 1201, is_dir: true, owner_uid: 1000, has_password: true, expires_at: 1798675200 },
  { slug: 'release-notes-2026', inode_id: 1202, is_dir: false, owner_uid: 1000, has_password: false, expires_at: null },
];

// ShareListing (api/shares.rs): the caller's own links.
const share = (token, extra) => ({
  token, handle: `h-${token.slice(0, 6)}`, has_password: false, expires_at: null, created_at: 1790812800, created_by: 1000,
  allow_write: false, allow_photo_mode: false, ...extra,
});
const shares = [
  share('k3f9a2b7c1d4e8f0a6b5c3d2', { kind: 'tree', inode_id: 1301, inode_name: '設計資料_2026Q3.pdf', expires_at: 1793491200 }),
  share('p8q2r6s0t4u1v5w9x3y7z2a6', { kind: 'album', photo_album_id: 4, title: '北海道旅行 2026', has_password: true, created_at: 1789603200, allow_photo_mode: true }),
];

// Disk-usage tree (api/system.rs UsageNode): directories with nested files of
// several types so the treemap shows colours, nesting and a grouped tile.
const f = (name, size) => ({ name, kind: 'file', size });
const d = (name, children) => ({ name, kind: 'directory', size: children.reduce((s, c) => s + c.size, 0), children });
const diskUsage = d('/', [
  d('動画', [
    f('結婚式_2025.mp4', 18.4 * GiB), f('運動会_2026.mov', 9.7 * GiB), f('旅行ダイジェスト.mkv', 6.2 * GiB),
    d('素材', [f('drone_0012.mp4', 3.1 * GiB), f('drone_0013.mp4', 2.6 * GiB), f('bgm.wav', 0.4 * GiB)]),
  ]),
  d('写真', [
    d('2026', [f('IMG_4821.HEIC', 0.9 * GiB), f('DSC00412.ARW', 3.4 * GiB), f('panorama.jpg', 1.2 * GiB), f('scan_001.png', 0.6 * GiB)]),
    d('2025', [f('album.zip', 7.8 * GiB), f('IMG_0001.jpg', 0.3 * GiB)]),
    f('cover.psd', 1.9 * GiB),
  ]),
  d('プロジェクト', [
    d('backend', [f('main.rs', 0.2 * GiB), f('target.tar', 2.4 * GiB)]),
    d('frontend', [f('app.tsx', 0.15 * GiB), f('node_modules.7z', 1.6 * GiB)]),
    f('設計書.pdf', 0.35 * GiB),
  ]),
  d('アーカイブ', [f('backup_2025-12.zip', 12.5 * GiB), f('backup_2026-06.rar', 8.9 * GiB)]),
  d('音楽', [f('live_2026.wav', 2.2 * GiB), f('playlist.mp3', 0.8 * GiB)]),
  f('installer.exe', 1.4 * GiB),
  f('notes.md', 4 * MiB), f('todo.txt', 1 * MiB), f('config.json', 2 * MiB),
]);
// Integer sizes, as the backend sends.
const roundSizes = (n) => { n.size = Math.round(n.size); if (n.children) n.children.forEach(roundSizes); return n; };
roundSizes(diskUsage);
// Directory sizes recomputed from rounded children.
const resum = (n) => { if (n.children) { n.children.forEach(resum); n.size = n.children.reduce((s, c) => s + c.size, 0); } return n; };
resum(diskUsage);

const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });

export const dashboardRoutes = async (url, request) => {
  const p = url.pathname;
  if (request.method !== 'GET') return undefined;
  switch (p) {
    case '/api/fs/system/stats': return json(systemStats);
    case '/api/fs/ai/status': return json(aiStatus);
    case '/api/fs/system/services': return json(services);
    case '/api/fs/system/office-status': return json(officeStatus);
    case '/api/fs/system/disk-usage': return json(diskUsage);
    case '/api/fs/tasks/status': return json(tasksStatus);
    // Left open: a closed stream makes EventSource reconnect and the card
    // flags the core API as "SSE Disconnected". The first status comes from
    // tasks/status above.
    case '/api/fs/tasks/events': return 'hold';
    case '/api/fs/pages': return json(pages);
    case '/api/fs/shares': return json(shares);
    default: return undefined;
  }
};
