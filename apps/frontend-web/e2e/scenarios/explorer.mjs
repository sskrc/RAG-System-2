// Explorer scenarios: the file explorer (src/components/FileExplorer/) put into
// populated states — sidebars, menus, modals, preview chrome — so computed
// styles can be compared before and after a CSS refactor.
//
// Every scenario carries its own `inodesByParent` (run-ex.mjs passes
// `sc.inodesByParent || { 1: rootFiles }` to mockApi) and its own `routes`.
// Fixed data only: the page's Date and Math.random are frozen by screens.mjs.
//
// Endpoints answered here (shapes from the frontend readers):
//   GET  /api/fs/files/<uuid>/thumbnail          Thumbnail.tsx (Object storage only; FileSystem disables it)
//   GET  /api/fs/ai/summary/<uuid>?mode=preview|full   useSidebarFileDetails / useAiIndexModal (AiIndexReport)
//   GET  /api/fs/files/<uuid>/summary/events     SSE while the summary is queued — held open
//   GET  /api/fs/files/<id>/shares               ShareSection (Share[])
//   POST /api/fs/files/<id>/shares               ShareSection create → { token }
//   GET  /api/fs/pages?inode_id=<id>             FileDetailsSidebar / PublishSection (Published[])
//   POST /api/fs/pages                           PublishSection create
//   GET  /api/fs/files/<id>/link-status          FileDetailsSidebar ({ inherited_shared, inherited_published })
//   POST /api/fs/files/<id>/rename               useFileOperations — 409 → RenameModal conflict
//   POST /api/fs/fs/directories                  useFileOperations — 409 → ConflictModal
//   GET  /api/fs/jobs/capabilities               ConversionModal, ImageUpscaleModal, SeparationModal
//   GET  /api/fs/jobs/separation/models          SeparationModal (opts.separation)
//   GET  /api/fs/photos/assets/by-file/<uuid>    FullPreviewOverlay → MediaInfoSheet (PreviewPhotoDetail)
//   GET  /api/fs/photos/assets/<id>/preview      the photo's ready preview derivative
//   GET  /api/fs/photos/faces/<id>/thumbnail     MediaInfoSheet people chips
//   GET  /api/fs/files/<uuid>/metadata/ocr       ZoomablePreviewImage long-press OCR
// Rich metadata (/files/<uuid>/metadata/rich) comes from each inode's `rich`.
//
// Not reached:
//   - ShareSection's create form / success card in the sidebar: only ShareModal passes
//     initialShowCreateForm, and nothing in the sidebar sets it (the modal variant is covered).
//   - PublishSection outside PublishModal (nothing renders it elsewhere).
//   - FileContextMenu's "詳細" item: only below the WIDE breakpoint, where a right click
//     needs a mouse; on the phone a long press is the selection gesture instead.
// Selectors use global classes, data-* attributes, aria-label/title and text only,
// never inline styles: the refactor being compared moves inline styles into CSS modules.

import {
  clickAt as rawClickAt, tapAt, waitFor, evaluate, key, byText, byLabel, sleep, boxOf,
  makeInodes, readFileSync, join,
} from '../lib.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const uuidOf = (id) => `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const OBJ = { storage_mode: 'Object' };

// --- data -----------------------------------------------------------------

const html = '<!doctype html>\n<html><head><meta charset="utf-8"><title>Company</title></head><body><h1>Company</h1></body></html>\n';
const ts = 'export function add(a: number, b: number): number {\n  // comment\n  return a + b;\n}\n';
const md = '# 議事録\n\n- 決定事項\n- 次回までの宿題\n';
const csv = 'name,value\nalpha,1\nbeta,2\n';

const photoRich = {
  ImageWidth: 1024, ImageHeight: 768, Make: 'FUJIFILM', Model: 'X-T5', LensModel: 'XF16-55mmF2.8 R LM WR',
  ExposureTime: '1/250', FNumber: '5.6', ISO: '200', FocalLength: '23.0 mm', GPSLatitude: '35.6812', GPSLongitude: '139.7671',
  Software: 'Digital Camera X-T5 Ver2.10', DateTimeOriginal: '2026:09:21 17:42:10',
};
const audioRich = {
  format: { format_name: 'mp3', duration: '6.000000', bit_rate: '64000', tags: { title: '夕方のテーマ', artist: 'Test Ensemble', album: 'Fixtures Vol.1', track: '3/12', date: '2026' } },
  streams: [{ index: 0, codec_type: 'audio', codec_name: 'mp3', codec_long_name: 'MP3 (MPEG audio layer 3)', sample_rate: '44100', channels: 2, bit_rate: '64000' }],
};
const videoRich = {
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '2.000000', bit_rate: '236000', tags: { title: 'テスト動画' } },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', codec_long_name: 'H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10', width: 320, height: 240, avg_frame_rate: '30/1', bit_rate: '200000', pix_fmt: 'yuv420p' },
    { index: 1, codec_type: 'audio', codec_name: 'aac', codec_long_name: 'AAC (Advanced Audio Coding)', sample_rate: '48000', channels: 2, bit_rate: '36000', bits_per_raw_sample: '16' },
  ],
};

// Root listing (sorted view: Documents, Projects, art.png, clip.mp4, data.csv,
// index.html, main.ts, notes.md, photo.jpg, scan-002.png, scan-003.png,
// score.musicxml, tone.mp3). Object storage, so thumbnails load and the ACL
// ("制限事項") section shows.
const rootFiles = makeInodes([
  { id: 100, name: 'Documents', kind: 'Directory', mime: 'inode/directory',
    extra: { ...OBJ, acl: { entries: { 1001: ['Read', 'Write'], '*': ['Read'] }, inherit: true, inherit_owner: false } } },
  { id: 101, name: 'Projects', kind: 'Directory', mime: 'inode/directory', extra: OBJ },
  { id: 102, name: 'index.html', body: html, mime: 'text/html', extra: OBJ },
  { id: 103, name: 'main.ts', body: ts, mime: 'text/plain', extra: OBJ },
  { id: 104, name: 'notes.md', body: md, mime: 'text/markdown', extra: OBJ },
  { id: 105, name: 'photo.jpg', path: S('photo-c.jpg'), rich: photoRich,
    extra: { ...OBJ, acl: { entries: { 1001: ['Read'], 1002: ['Read', 'Write', 'Delete'] }, inherit: false, inherit_owner: true } } },
  { id: 106, name: 'art.png', path: S('art.png'), extra: OBJ },
  { id: 107, name: 'tone.mp3', path: S('tone-a.mp3'), rich: audioRich, extra: OBJ },
  { id: 108, name: 'clip.mp4', path: S('video-a.mp4'), rich: videoRich, extra: OBJ },
  { id: 109, name: 'score.musicxml', path: S('score.musicxml'), mime: 'application/vnd.recordare.musicxml+xml', extra: OBJ },
  { id: 110, name: 'data.csv', body: csv, mime: 'text/csv', extra: OBJ },
  { id: 111, name: 'scan-002.png', path: S('photo-a.png'), extra: OBJ },
  { id: 112, name: 'scan-003.png', path: S('photo-b.png'), extra: OBJ },
]);
const documentsFiles = makeInodes([
  { id: 200, name: 'Reports', kind: 'Directory', mime: 'inode/directory', extra: OBJ },
  { id: 201, name: 'summary.txt', body: 'summary\n', mime: 'text/plain', extra: OBJ },
], { parent: 100 });
const reportsFiles = makeInodes([
  { id: 300, name: '2026', kind: 'Directory', mime: 'inode/directory', extra: OBJ },
  { id: 301, name: 'q3.csv', body: csv, mime: 'text/csv', extra: OBJ },
], { parent: 200 });
const projectsFiles = makeInodes([
  { id: 400, name: 'site', kind: 'Directory', mime: 'inode/directory', extra: OBJ },
], { parent: 101 });
const tree = { 1: rootFiles, 100: documentsFiles, 200: reportsFiles, 300: [], 101: projectsFiles, 400: [] };

const T0 = 1790000000; // 2026-09-21T13:33:20Z, fixed
// ShareListing (api/shares.rs): the token for the creator only, `handle` for
// everyone who may revoke, the target by kind.
const share = (ino, name, extra) => ({
  token: null, handle: '', has_password: false, expires_at: null, created_at: T0, created_by: 1000,
  allow_write: false, allow_photo_mode: false, kind: 'tree', inode_id: ino, inode_name: name, ...extra,
});
const shares = {
  105: [
    share(105, 'report-final.pdf', { token: 'a1b2c3d4e5f60718', handle: 'h-105-1', has_password: true, expires_at: T0 + 30 * 86400 }),
    share(105, 'report-final.pdf', { token: 'f0e1d2c3b4a59687', handle: 'h-105-2', created_at: T0 + 3600 }),
    share(105, 'report-final.pdf', { handle: 'h-105-3', expires_at: T0 + 7 * 86400, created_at: T0 + 7200, created_by: 2000 }),
  ],
  100: [
    share(100, 'Documents', { token: '9a8b7c6d5e4f3a2b', handle: 'h-100-1', has_password: true, expires_at: T0 + 7 * 86400, allow_write: true, allow_photo_mode: true }),
    share(100, 'Documents', { token: '1122334455667788', handle: 'h-100-2', created_at: T0 + 60, allow_photo_mode: true }),
  ],
};
const pages = {
  102: [
    { slug: 'company-site', inode_id: 102, is_dir: false, owner_uid: 1000, has_password: true, expires_at: T0 + 14 * 86400 },
    { slug: 'landing', inode_id: 102, is_dir: false, owner_uid: 1000, has_password: false, expires_at: null },
  ],
};
const linkStatus = { 102: { inherited_shared: true, inherited_published: false } };

// unit_type and search_role are codes the frontend names from its catalogs
// (sidebar.aiIndexUnitTypes / aiIndexSearchRoles), as the indexer writes them.
const unit = (i, type, modality, role, extra) => ({
  point_id: `00000000-0000-4000-9000-00000000000${i}`, unit_index: i, unit_type: type, modality, search_role: role,
  filename: 'photo.jpg', path: '/photo.jpg', payload_keys: ['file_uuid', 'unit_type', 'modality'], payload: { file_uuid: uuidOf(105), width: 1024, height: 768 }, ...extra,
});
const photoReport = {
  summary: '夕方の港の写真。手前に係留された漁船、奥に倉庫と街灯が並ぶ。',
  file_uuid: uuidOf(105), filename: 'photo.jpg', path: '/photo.jpg', collection: 'rag_files', schema_version: 3, point_count: 3,
  counts: { unit_types: { image_caption: 1, image_ocr: 1, metadata: 1 }, search_roles: { caption: 1, ocr: 1, metadata: 1 }, modalities: { image: 2, text: 1 } },
  index_shape: { storage: 'dense_vector + payload' },
  units: [
    unit(0, 'image_caption', 'image', 'caption', {
      caption_text: '夕方の港の写真。手前に係留された漁船、奥に倉庫と街灯が並ぶ。\n空は橙色で、水面に街灯の光が映っている。\n人物は写っていない。',
      caption_provider: 'ollama', caption_model: 'qwen2.5vl:7b', caption_device: 'cuda:0', search_text: '港 漁船 倉庫 街灯 夕方' }),
    unit(1, 'image_ocr', 'image', 'ocr', { ocr_text: '第三埠頭\n関係者以外立入禁止', ocr_provider: 'yomitoku', ocr_device: 'cuda:0', ocr_chunk: 0 }),
    unit(2, 'metadata', 'text', 'metadata', { display_text: 'FUJIFILM X-T5 / 23.0 mm / f/5.6 / 1/250 / ISO 200', custom_fields: { camera: 'FUJIFILM X-T5', iso: 200 } }),
  ],
};

const photoDetail = {
  asset: {
    size: 40525, mime: 'image/jpeg', media_type: 'image', width: 1024, height: 768, captured_at: '2026-09-21T08:42:10Z', modified_at: T0,
    gps_lat: 35.6812, gps_lon: 139.7671, gps_alt: 38.2, place_label: '東京都千代田区', full_address: '丸の内一丁目, 千代田区, 東京都, 100-0005, 日本', postal_code: '100-0005',
    camera_make: 'FUJIFILM', camera_model: 'X-T5', lens_model: 'XF16-55mmF2.8 R LM WR', iso: '200', f_number: '5.6', exposure_time: '1/250', focal_length: '23 mm',
    orientation: '1', photo_index_status: 'done', derivative_status: 'ready', face_count: 3, has_faces: true,
    preview_url: '/api/fs/photos/assets/7/preview?v=1', thumbnail_url: '/api/fs/photos/assets/7/thumbnail?v=1', high_quality_url: null,
  },
  faces: [
    { id: 101, person_id: 1, person_name: 'Alice', person_is_unnamed: false, effective_cluster_id: 11, bbox_x: 0.12, bbox_y: 0.2, bbox_w: 0.12, bbox_h: 0.16, confidence: 0.98, manual_status: 'auto', counted: true },
    { id: 102, person_id: 2, person_name: 'Bob', person_is_unnamed: false, effective_cluster_id: 12, bbox_x: 0.42, bbox_y: 0.22, bbox_w: 0.11, bbox_h: 0.15, confidence: 0.95, manual_status: 'auto', counted: true },
    { id: 103, person_id: null, person_name: null, person_is_unnamed: true, effective_cluster_id: null, bbox_x: 0.7, bbox_y: 0.25, bbox_w: 0.1, bbox_h: 0.14, confidence: 0.81, manual_status: 'auto', counted: true },
  ],
};
const photoOcr = {
  coordinate_space: 'normalized', image_size: { width: 1024, height: 768 }, text: '第三埠頭\n関係者以外立入禁止\n営業時間 10:00-19:00',
  layout: {
    paragraphs: [
      { box: [0.3, 0.38, 0.7, 0.62], contents: '第三埠頭\n関係者以外立入禁止', order: 0 },
      { box: [0.06, 0.08, 0.42, 0.18], contents: '営業時間 10:00-19:00', order: 1 },
    ],
    tables: [{ box: [0.55, 0.7, 0.95, 0.92], order: 2, cells: [
      { box: [0.55, 0.7, 0.75, 0.81], contents: '平日', row: 1, col: 1 },
      { box: [0.75, 0.7, 0.95, 0.81], contents: '10:00', row: 1, col: 2 },
      { box: [0.55, 0.81, 0.75, 0.92], contents: '休日', row: 2, col: 1 },
      { box: [0.75, 0.81, 0.95, 0.92], contents: '休業', row: 2, col: 2 },
    ] }],
    figures: [{ box: [0.05, 0.7, 0.3, 0.95], order: 3, paragraphs: [] }],
  },
};

const conversionCaps = {
  extensions: { mp4: 'video', mov: 'video', webm: 'video', mkv: 'video', mp3: 'audio', wav: 'audio', flac: 'audio', ogg: 'audio', png: 'image', jpg: 'image', jpeg: 'image', webp: 'image' },
  formats: { video: ['mp4', 'webm', 'mkv', 'mov', 'gif'], audio: ['mp3', 'wav', 'flac', 'ogg', 'm4a'], image: ['png', 'jpg', 'webp', 'avif'] },
  // The advanced mode's choices (a few of what a real ffmpeg offers).
  advanced: {
    containers: [
      { id: 'mkv', label: 'Matroska (MKV)', video: true, audio: true, subtitle: true, still: false },
      { id: 'mp3', label: 'MP3', video: false, audio: true, subtitle: false, still: false },
      { id: 'mp4', label: 'MPEG-4 (MP4)', video: true, audio: true, subtitle: true, still: false },
      { id: 'png', label: 'PNG', video: true, audio: false, subtitle: false, still: true, video_encoder: 'png' },
      { id: 'webm', label: 'WebM', video: true, audio: true, subtitle: true, still: false },
    ],
    encoders: [
      { name: 'libx264', kind: 'video', description: 'libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10', hardware: false },
      { name: 'h264_nvenc', kind: 'video', description: 'NVIDIA NVENC H.264 encoder (codec h264)', hardware: true },
      { name: 'libsvtav1', kind: 'video', description: 'SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)', hardware: false },
      { name: 'png', kind: 'video', description: 'PNG (Portable Network Graphics) image', hardware: false },
      { name: 'aac', kind: 'audio', description: 'AAC (Advanced Audio Coding)', hardware: false },
      { name: 'libopus', kind: 'audio', description: 'libopus Opus (codec opus)', hardware: false },
      { name: 'mov_text', kind: 'subtitle', description: '3GPP Timed Text subtitle', hardware: false },
    ],
    limits: {
      min_dimension: 16, max_dimension: 8192, max_fps: 240, max_crf: 63, max_video_bitrate_kbps: 500000,
      min_audio_bitrate_kbps: 8, max_audio_bitrate_kbps: 1536, max_channels: 8,
      sample_rates: [8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000], max_excluded_streams: 64,
    },
  },
};
const upscaleCaps = {
  default_model_id: 'realesrgan-x4plus', output_format: 'png', supported_input_extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'],
  models: [
    { id: 'realesrgan-x4plus', scale: 4, label: 'Real-ESRGAN x4plus', description: '写真向け。ノイズを抑えつつ 4 倍にします。' },
    { id: 'realesrgan-x4plus-anime', scale: 4, label: 'Real-ESRGAN x4plus anime', description: 'イラスト・アニメ向け。線をくっきり保ちます。' },
    { id: 'realesrgan-x2plus', scale: 2, label: 'Real-ESRGAN x2plus', description: '2 倍。処理が速く、元の質感を残します。' },
  ],
};

const separationCaps = { extensions: ['mp3', 'wav', 'flac', 'mp4', 'mov'], formats: ['flac', 'wav', 'mp3'], max_minutes: 30 };
const separationModels = [
  { id: 'UVR-MDX-NET-Inst_HQ_3', label: 'UVR-MDX-NET Inst HQ 3', stems: ['vocals', 'instrumental'] },
  { id: 'htdemucs', label: 'Demucs htdemucs', stems: ['vocals', 'drums', 'bass', 'other'] },
];

const THUMBS = { 105: 'photo-c.jpg', 106: 'art.png', 108: 'photo-a.png', 111: 'photo-a.png', 112: 'photo-b.png' };
const idOfUuid = (u) => Number(u.slice(-12));

/**
 * Routes shared by every scenario. `opts`:
 *   summary: 'report' | 'queued' | 'hold'   (default 'report' for photo.jpg, queued otherwise)
 *   holdRich: true                          leave /metadata/rich requests open
 */
const exRoutes = (opts = {}) => async (url, request) => {
  const p = url.pathname; const method = request.method; let m;
  if ((m = p.match(/^\/api\/fs\/files\/([^/]+)\/thumbnail$/))) {
    const f = THUMBS[idOfUuid(m[1])];
    return f ? { body: readFileSync(S(f)), contentType: f.endsWith('.jpg') ? 'image/jpeg' : 'image/png' } : json({ error: 'not_found' }, 404);
  }
  if (opts.holdRich && /^\/api\/fs\/files\/[^/]+\/metadata\/rich$/.test(p)) return 'hold';
  if ((m = p.match(/^\/api\/fs\/ai\/summary\/([^/]+)$/))) {
    if (opts.summary === 'hold') return 'hold';
    if (idOfUuid(m[1]) === 105 && opts.summary !== 'queued') return json(photoReport);
    return json({ summary: '', units: [], point_count: 0 });
  }
  if (/^\/api\/fs\/files\/[^/]+\/summary\/events$/.test(p)) return 'hold';
  if ((m = p.match(/^\/api\/fs\/files\/(\d+)\/shares$/))) {
    if (method === 'POST') return json({ token: '5f4e3d2c1b0a9988', handle: 'h-new' });
    return json(shares[m[1]] || []);
  }
  if (p === '/api/fs/pages') {
    if (method === 'POST') return json({ slug: 'company-site', inode_id: 102 });
    return json(pages[url.searchParams.get('inode_id')] || []);
  }
  if ((m = p.match(/^\/api\/fs\/files\/(\d+)\/link-status$/))) return json(linkStatus[m[1]] || { inherited_shared: false, inherited_published: false });
  if (/^\/api\/fs\/files\/\d+\/rename$/.test(p) && method === 'POST') return json({ error: 'name_conflict', message: 'already exists' }, 409);
  if (p === '/api/fs/fs/directories' && method === 'POST') return json({ error: 'already_exists' }, 409);
  if (p === '/api/fs/jobs/capabilities') return json({ conversion: conversionCaps, upscale: upscaleCaps, separation: opts.separation ? separationCaps : null, dubbing: false, subtitle_translation: false });
  if (p === '/api/fs/jobs/separation/models' && opts.separation) return json(separationModels);
  if ((m = p.match(/^\/api\/fs\/photos\/assets\/by-file\/([^/]+)$/))) return idOfUuid(m[1]) === 105 ? json(photoDetail) : json({ error: 'not_found' }, 404);
  if (/^\/api\/fs\/photos\/assets\/\d+\/(preview|thumbnail)$/.test(p)) return { body: readFileSync(S('photo-c.jpg')), contentType: 'image/jpeg' };
  if ((m = p.match(/^\/api\/fs\/photos\/faces\/(\d+)\/thumbnail$/))) return { body: readFileSync(S(`face${(Number(m[1]) % 3) + 1}.png`)), contentType: 'image/png' };
  if ((m = p.match(/^\/api\/fs\/files\/([^/]+)\/metadata\/ocr$/))) return idOfUuid(m[1]) === 105 ? json(photoOcr) : { status: 204, body: '' };
  if (/^\/api\/fs\/files\/[^/]+\/corrections$/.test(p)) return json({ state: opts.corrected ? 'in_use' : 'none', reusable: false, editable: true });
  if (p === '/api/fs/photos/events' || p === '/api/fs/photos/assets/events') return 'hold';
  return undefined;
};

// --- page helpers ---------------------------------------------------------

/** The preview of photo.jpg after a long press on its middle: the OCR panel. */
const openOcrPanel = async (cdp) => {
  await openPreview(cdp, 'photo.jpg', `!!document.querySelector('.full-preview-card img') && ${imagesLoaded}`);
  await sleep(800);
  const b = await stableBox(cdp, `document.querySelector('.full-preview-scroll-section--media img')`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: b.x, y: b.y, button: 'left', clickCount: 1 });
  await sleep(900);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
  await must(cdp, `${hasText('.full-preview-card', '関係者以外立入禁止')} && ${hasText('.full-preview-card', 'テキストをコピー')}`, 'ocr panel');
};

/** Center of the element once it has stopped moving (sidebars slide, modals scale in). */
const stableBox = async (cdp, elExpr) => {
  let prev = null;
  for (let i = 0; i < 80; i++) { // up to ~10 s: a list re-render can drop the element for a moment
    const b = await boxOf(cdp, elExpr);
    if (b && prev && b.x === prev.x && b.y === prev.y && b.w === prev.w && b.h === prev.h) return b;
    prev = b; await sleep(120);
  }
  if (!prev) throw new Error('no element: ' + elExpr.slice(0, 120));
  return prev;
};
/**
 * Tap a fixed-position control (the mobile toolbar) until `cond` holds. No
 * scrollIntoView (it shifts the phone's visual viewport), and the control must be
 * inside the viewport and still for three polls: the toolbar slides up from below
 * the screen, and two equal polls can both catch it before the slide starts.
 */
const tapFixedUntil = async (cdp, elExpr, cond, what) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    let b = null; let same = 0;
    for (let i = 0; i < 40 && same < 2; i++) {
      const n = await evaluate(cdp, `(() => { const el = (${elExpr}); if (!el) return null; const r = el.getBoundingClientRect(); if (r.bottom > innerHeight || r.top < 0) return null; return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      same = n && b && n.x === b.x && n.y === b.y ? same + 1 : 0;
      b = n; await sleep(120);
    }
    if (!b) throw new Error('no element in view: ' + elExpr.slice(0, 120));
    await tapAt(cdp, b.x, b.y);
    if (await waitFor(cdp, cond, 4000)) return;
  }
  throw new Error(`not reached: ${what}`);
};
const tap = async (cdp, elExpr) => { const b = await stableBox(cdp, elExpr); await tapAt(cdp, b.x, b.y); return b; };
/**
 * Select a file row on the phone with a mouse click (the row's onClick, the same
 * handler a tap ends in), then park the pointer in a corner so no row stays
 * hovered. A touch tap here was flaky: a latency spike stretched its 60 ms press
 * past the rows' 500 ms long-press timer and switched on selection mode (outside
 * it) or started a drag (inside it).
 */
const clickRowPhone = async (cdp, name) => {
  await click(cdp, byText(name));
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
};
const click = async (cdp, elExpr, opts) => { const b = await stableBox(cdp, elExpr); await rawClickAt(cdp, b.x, b.y, opts); return b; };
/**
 * Double click with the two clicks sent back to back. The rows detect a double
 * click themselves (two clicks within 300 ms by event time), which awaiting each
 * CDP round trip on a loaded machine can miss.
 */
const dblclick = async (cdp, elExpr) => {
  const { x, y } = await stableBox(cdp, elExpr);
  const ev = (type, clickCount) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await Promise.all([ev('mousePressed', 1), ev('mouseReleased', 1), ev('mousePressed', 2), ev('mouseReleased', 2)]);
};

const imagesLoaded = `[...document.images].every((i) => i.complete)`;
const rowsReady = `!!(${byText('photo.jpg')}) && ${imagesLoaded}`;
/** A visible leaf element with exactly this text inside `scope` (a CSS selector). */
const inScope = (scope, text, sel = '*') => `[...document.querySelectorAll(${JSON.stringify(`${scope} ${sel}`)})].filter((e) => e.getClientRects().length).find((e) => e.textContent.trim() === ${JSON.stringify(text)} && (${JSON.stringify(sel)} !== '*' || e.children.length === 0))`;
const button = (text, scope = 'body') => `[...document.querySelectorAll(${JSON.stringify(`${scope} button`)})].filter((e) => e.getClientRects().length).find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
/** `scope` (a CSS selector) is on screen and its rendered text contains `text`. */
const hasText = (scope, text) => `[...document.querySelectorAll(${JSON.stringify(scope)})].some((e) => e.getClientRects().length && e.innerText.includes(${JSON.stringify(text)}))`;
const must = async (cdp, expr, what, timeout = 20000) => { if (!(await waitFor(cdp, expr, timeout))) throw new Error(`not reached: ${what}`); };
/** Focus an input, select what it holds and type over it (real key input, so React sees it). */
const typeInto = async (cdp, elExpr, text) => {
  const ok = await evaluate(cdp, `(() => { const el = (${elExpr}); if (!el) return false; el.focus(); el.select?.(); return true; })()`);
  if (!ok) throw new Error('no input: ' + elExpr.slice(0, 100));
  await cdp.send('Input.insertText', { text });
};
const SIDEBAR = '.sidebar-info';
/** Single-click a row and wait for the details sidebar (opens 300 ms later). */
const selectRow = async (cdp, name) => {
  const open = `!!document.querySelector(${JSON.stringify(SIDEBAR)}) && !!(${inScope(SIDEBAR, name)})`;
  // Now and then the 300 ms activation timer is cancelled by something settling
  // just after load and the row stays selected without a sidebar; clicking the
  // row again (seconds later, so never a double click) opens it.
  for (let i = 0; i < 3 && !(await waitFor(cdp, open, i ? 5000 : 0)); i++) {
    await click(cdp, byText(name));
    if (await waitFor(cdp, open, 5000)) break;
  }
  await must(cdp, open, `sidebar for ${name}`);
  await sleep(800); // the sidebar slides in; let it land before clicking inside it
};
/** Click until `cond` holds (a click that lands mid-animation can miss). */
const clickUntil = async (cdp, elExpr, cond, what) => {
  for (let i = 0; i < 3; i++) {
    await click(cdp, elExpr);
    if (await waitFor(cdp, cond, 3000)) return;
  }
  throw new Error(`not reached: ${what}`);
};
/** Wait for a modal to appear and finish its entrance animation. */
const modalUp = async (cdp, expr, what) => { await must(cdp, expr, what); await sleep(700); };
const CTRL = 2;
const toGrid = async (cdp) => {
  await click(cdp, `document.querySelector('svg.lucide-layout-grid')?.closest('button, div')`);
  await must(cdp, `!!document.querySelector('.file-grid')`, 'grid view');
};
const openOptions = async (cdp) => {
  await click(cdp, byLabel('その他のオプション'));
  await must(cdp, `!!document.querySelector('${SIDEBAR} .ui-menu-row')`, 'options menu');
};
/** WebSocket that never connects: the collaborative editor stays on "接続中…" instead of cycling reconnects. */
const stubWebSocket = (cdp) => evaluate(cdp, `(() => { class WS { constructor(u) { this.url = u; this.readyState = 0; } send() {} close() {} addEventListener() {} removeEventListener() {} }
  WS.CONNECTING = 0; WS.OPEN = 1; WS.CLOSING = 2; WS.CLOSED = 3; window.WebSocket = WS; return true; })()`);
/**
 * Focus the Monaco editor and type at the end of the document. Ctrl+End rather
 * than "the first .view-line, then End": Monaco recycles line nodes, so the first
 * one in the DOM was not always line 1 and the edit (cursor, indent guides) moved.
 */
const editDocEnd = async (cdp) => {
  // Clicked by its rect, without the scrollIntoView the other clicks do: that
  // scrolls Monaco's overflow-hidden container behind its back, Monaco snaps it
  // back and re-creates line nodes in an order that depends on timing.
  const at = await evaluate(cdp, `(() => { const r = document.querySelector('.full-preview-card .monaco-editor .view-lines').getBoundingClientRect(); return { x: r.x + 40, y: r.y + 8 }; })()`);
  await rawClickAt(cdp, at.x, at.y);
  await key(cdp, 'End', { code: 'End', keyCode: 35, modifiers: CTRL }); // lib's key() has no key code for End
  await cdp.send('Input.insertText', { text: '- edited' });
};
const openPreview = async (cdp, name, ready) => {
  await dblclick(cdp, byText(name));
  await must(cdp, `!!document.querySelector('.full-preview-card')`, 'preview open');
  if (ready) await must(cdp, ready, 'preview content', 60000);
  await sleep(800); // the card springs in
};
const MODAL = '.modal-content--nested';

const base = (extra = {}) => ({ path: '/', inodesByParent: tree, ready: rowsReady, ...extra });
const AI = { ai_processing_enabled: true };

// --- scenarios ------------------------------------------------------------

export const explorerScenarios = {
  // Root list: thumbnails (images and a video poster with its badge), folders first.
  'ex-list': base({ routes: exRoutes() }),

  // Toolbar: the "新規作成" menu open.
  'ex-create-menu': base({ routes: exRoutes(), act: async (cdp) => {
    await click(cdp, byLabel('新規作成'));
    await must(cdp, `!!(${button('フォルダ')})`, 'create menu');
  } }),

  // Toolbar: the upload menu open.
  'ex-upload-menu': base({ routes: exRoutes(), act: async (cdp) => {
    await click(cdp, byLabel('アップロード'));
    await must(cdp, `!!(${button('フォルダ')})`, 'upload menu');
  } }),

  // Grid view with the new-file draft tile.
  'ex-grid-draft': base({ routes: exRoutes(), act: async (cdp) => {
    await toGrid(cdp);
    await must(cdp, imagesLoaded, 'grid thumbnails');
    await click(cdp, byLabel('新規作成'));
    await click(cdp, button('ファイル'));
    await must(cdp, `!!document.querySelector('.file-grid-preview.is-file')`, 'draft tile');
  } }),

  // List view, six media files ctrl-selected: multi-select sidebar ("他 1 件", ZIP, batch convert).
  'ex-list-multi': base({ shell: { media_conversion_enabled: true }, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'art.png');
    for (const n of ['clip.mp4', 'photo.jpg', 'scan-002.png', 'scan-003.png', 'tone.mp3']) { await click(cdp, byText(n), { modifiers: CTRL }); await sleep(150); }
    await must(cdp, `!!(${inScope(SIDEBAR, '6 個の項目を選択中')}) && !!(${button('メディア変換', SIDEBAR)})`, 'multi-select sidebar');
  } }),

  // Grid view, the same six files selected: the tiles keep the whole width (the grid shows no details panel).
  'ex-grid-multi': base({ shell: { media_conversion_enabled: true }, routes: exRoutes(), act: async (cdp) => {
    await toGrid(cdp);
    await must(cdp, imagesLoaded, 'grid thumbnails');
    await click(cdp, byText('art.png'));
    for (const n of ['clip.mp4', 'photo.jpg', 'scan-002.png', 'scan-003.png', 'tone.mp3']) { await click(cdp, byText(n), { modifiers: CTRL }); await sleep(150); }
    await must(cdp, `document.querySelectorAll('[role=listbox] [aria-selected=true]').length === 6`, 'six tiles selected');
    await sleep(700);
    if (await evaluate(cdp, `!!document.querySelector(${JSON.stringify(SIDEBAR)})`)) throw new Error('details panel in the grid');
  } }),

  // A nested folder (ルート > Documents > Reports > 2026): breadcrumbs and the empty list.
  'ex-nested-empty': { path: `/?dir=${uuidOf(300)}`, inodesByParent: tree, routes: exRoutes(),
    ready: `${hasText('.explorer-crumb', 'Reports')} && ${hasText('.main-content-area', 'このフォルダにはファイルがありません。')}` },

  // The same empty folder in grid view.
  'ex-nested-empty-grid': { path: `/?dir=${uuidOf(300)}`, inodesByParent: tree, routes: exRoutes(),
    ready: `${hasText('.explorer-crumb', 'Reports')} && ${hasText('.main-content-area', 'このフォルダにはファイルがありません。')}`,
    act: async (cdp) => { await toGrid(cdp); await must(cdp, `!!document.querySelector('.file-grid-empty')`, 'grid empty'); } },

  // Right-click menu on a file (desktop: rename / delete / share).
  'ex-context-menu': base({ routes: exRoutes(), act: async (cdp) => {
    await click(cdp, byText('index.html'), { button: 'right' });
    await must(cdp, `!!(${byLabel('index.htmlの操作')})`, 'context menu');
  } }),

  // Sidebar for a photo: EXIF rows, ACL (制限事項), share links with badges, AI index ready.
  'ex-sidebar-photo': base({ shell: AI, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'photo.jpg');
    await must(cdp, `!!(${inScope(SIDEBAR, 'FUJIFILM X-T5')}) && !!(${inScope(SIDEBAR, 'インデックス完了')}) && !!(${inScope(SIDEBAR, '他のユーザーのリンク')}) && ${imagesLoaded}`, 'photo sidebar');
  } }),

  // Sidebar while rich metadata and the AI summary are still loading.
  'ex-sidebar-loading': base({ shell: AI, routes: exRoutes({ holdRich: true, summary: 'hold' }), act: async (cdp) => {
    await selectRow(cdp, 'tone.mp3');
    await must(cdp, `!!(${inScope(SIDEBAR, 'メタデータを読み込み中...')}) || !![...document.querySelectorAll('${SIDEBAR} span')].find((s) => /読み込み中/.test(s.textContent))`, 'loading rows');
  } }),

  // Sidebar for a video: codec / resolution / fps rows, AI index queued.
  'ex-sidebar-video': base({ shell: AI, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'clip.mp4');
    await must(cdp, `!!(${inScope(SIDEBAR, '320 x 240')}) && !![...document.querySelectorAll('${SIDEBAR} div')].find((d) => d.children.length === 0 && d.textContent.trim() === 'インデックス待機中')`, 'video sidebar');
  } }),

  // Sidebar for an HTML file: web-published list with badges and the "other options" menu open.
  'ex-sidebar-html': base({ shell: { allow_publishing: true }, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'index.html');
    await must(cdp, `!!(${inScope(SIDEBAR, 'COMPANY-SI')})`, 'published list');
    await openOptions(cdp);
    await must(cdp, `!!(${button('Webとして公開', SIDEBAR)}) && !![...document.querySelectorAll('${SIDEBAR} div')].find((d) => /継承|共有|公開/.test(d.textContent) && d.querySelector('svg.lucide-link-2'))`, 'options with inherited row');
  } }),

  // Sidebar for a folder: ACL entries + inherit-owner row, folder share links (write / photo badges).
  'ex-sidebar-folder': base({ routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'Documents');
    await must(cdp, `${hasText(SIDEBAR, '所有者を継承')} && ${hasText(SIDEBAR, '1122334455')}`, 'folder sidebar');
  } }),

  // Rename modal showing the name-conflict error (409).
  'ex-rename-conflict': base({ routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'main.ts');
    await click(cdp, `document.querySelector('${SIDEBAR} button[title="名前変更"]')`);
    await modalUp(cdp, `!!document.querySelector('${MODAL} input')`, 'rename modal');
    await typeInto(cdp, `document.querySelector('${MODAL} input')`, 'notes.md');
    await click(cdp, `document.querySelector('${MODAL} button[type=submit]')`);
    await must(cdp, `!!document.querySelector('${MODAL} input[aria-invalid=true]')`, 'conflict error');
  } }),

  // Move modal: folder tree opened two levels (Documents > Reports > 2026), Reports selected.
  'ex-move': base({ routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'photo.jpg');
    await click(cdp, `document.querySelector('${SIDEBAR} button[title="移動"]')`);
    await modalUp(cdp, `!!(${inScope(MODAL, 'Documents')})`, 'move tree');
    await click(cdp, inScope(MODAL, 'Documents'));
    await must(cdp, `!!(${inScope(MODAL, 'Reports')})`, 'Documents opened');
    await click(cdp, inScope(MODAL, 'Reports'));
    await must(cdp, `!!(${inScope(MODAL, '2026')})`, 'Reports opened');
  } }),

  // A move that left some behind: which, and why (feature-gaps-2026-12-28.md 18).
  'ex-left-out': base({ routes: async (url, request) => (url.pathname === '/api/fs/files/batch-move'
    ? json({ moved_count: 1, skipped: [
      { ino: 1, name: 'photo.jpg', reason: 'name_taken' }, { ino: 2, name: '長い名前の議事録-2026-10-13-最終版-確認済み-配布用.md', reason: 'denied' },
      { ino: 3, name: null, reason: 'other' }] })
    : exRoutes()(url, request)), act: async (cdp) => {
    await selectRow(cdp, 'photo.jpg');
    await click(cdp, `document.querySelector('${SIDEBAR} button[title="移動"]')`);
    await modalUp(cdp, `!!(${inScope(MODAL, 'Documents')})`, 'move tree');
    await click(cdp, inScope(MODAL, 'Documents'));
    await click(cdp, `[...document.querySelectorAll('${MODAL} button')].find((b) => b.textContent.trim() === 'ここに移動')`);
    await must(cdp, `document.body.innerText.includes('同じ名前のものが移動先にあります')`, 'what was left out');
    await sleep(500);
  } }),

  // Share modal for a folder: create form with password on (its field shows), write allowed, 7 days.
  'ex-share-modal-dir': base({ routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'Documents');
    await click(cdp, `document.querySelector('${SIDEBAR} button[title="共有"]')`);
    await modalUp(cdp, `!!(${inScope(MODAL, '書き込みを許可')})`, 'folder share form');
    await clickUntil(cdp, `document.querySelectorAll('${MODAL} label.switch')[0]`, `!!document.querySelector('${MODAL} input[placeholder^="オプション"]')`, 'password field');
    await sleep(500);
    await clickUntil(cdp, `document.querySelectorAll('${MODAL} label.switch')[1]`, `document.querySelectorAll('${MODAL} label.switch input:checked').length === 2`, 'write allowed');
    await click(cdp, `[...document.querySelectorAll('${MODAL} button')].find((b) => b.textContent.trim() === '7d')`);
  } }),

  // Share modal after creating a link: the success card with the URL.
  'ex-share-created': base({ routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'photo.jpg');
    await click(cdp, `document.querySelector('${SIDEBAR} button[title="共有"]')`);
    await modalUp(cdp, `!!(${button('共有リンクを作成', MODAL)})`, 'share form');
    await click(cdp, button('共有リンクを作成', MODAL));
    await must(cdp, `!!(${inScope(MODAL, 'リンクを作成しました')})`, 'share created');
  } }),

  // Publish modal (PublishSection in the modal): slug form, password on.
  'ex-publish-modal': base({ shell: { allow_publishing: true }, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'index.html');
    await openOptions(cdp);
    await click(cdp, button('Webとして公開', SIDEBAR));
    await modalUp(cdp, `!!(${button('公開', MODAL)})`, 'publish form');
    await clickUntil(cdp, `document.querySelector('${MODAL} label.switch')`, `!!document.querySelector('${MODAL} label.switch input:checked')`, 'password on');
    await sleep(500);
    await click(cdp, `[...document.querySelectorAll('${MODAL} button')].find((b) => b.textContent.trim() === '30d')`);
  } }),

  // MediaInfoSheet's face actions menu (mode 'menu'), from a person chip.
  'ex-preview-face-menu': base({ routes: exRoutes(), act: async (cdp) => {
    await openPreview(cdp, 'photo.jpg', `!!document.querySelector('.full-preview-card img') && ${imagesLoaded}`);
    await clickUntil(cdp, `document.querySelector('.full-preview-header button[aria-label="情報"]')`,
      `(document.querySelector('.full-preview-scroll-page')?.scrollTop || 0) > 0`, 'info page scroll');
    await must(cdp, `!!(${byText('Alice')}) && ${imagesLoaded}`, 'media info');
    await clickUntil(cdp, `[...document.querySelectorAll('button.media-info-person-chip')].find((b) => b.textContent.includes('Alice'))`,
      `!!document.querySelector('[role="menu"]')`, 'face menu');
  } }),

  // Publish modal after publishing: the success card.
  'ex-publish-created': base({ shell: { allow_publishing: true }, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'index.html');
    await openOptions(cdp);
    await click(cdp, button('Webとして公開', SIDEBAR));
    await modalUp(cdp, `!!(${button('公開', MODAL)})`, 'publish form');
    await click(cdp, button('公開', MODAL));
    await must(cdp, `!!(${inScope(MODAL, '公開を作成しました')})`, 'publish created');
  } }),

  // ACL editor for a folder as admin: recursive on, owner changed (the recursive-owner row shows).
  'ex-acl-editor': base({ user: { is_admin: true }, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'Documents');
    await click(cdp, byLabel('ACLを編集'));
    await modalUp(cdp, `!!document.getElementById('recursive-acl')`, 'acl editor');
    await clickUntil(cdp, `document.getElementById('recursive-acl')`, `document.getElementById('recursive-acl').checked`, 'recursive on');
    await typeInto(cdp, `[...document.querySelectorAll('.modal-content input')].find((i) => i.type !== 'checkbox')`, '1001');
    await must(cdp, `!!document.getElementById('recursive-owner')`, 'recursive owner row');
  } }),

  // ACL editor's new-user row: a name typed, Write picked on the same row (no Add step).
  'ex-acl-new-user': base({ routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'Documents');
    await click(cdp, byLabel('ACLを編集'));
    await modalUp(cdp, `!!(${byLabel('新しいユーザー')})`, 'acl editor');
    await typeInto(cdp, byLabel('新しいユーザー'), 'alice');
    const write = `[...document.querySelectorAll('.modal-content label')].filter((l) => l.textContent.trim() === '書込').at(-1)`;
    await clickUntil(cdp, write, `${write}.querySelector('input').checked`, 'write on');
  } }),

  // Conflict modal: creating a folder whose name exists (409).
  'ex-conflict': base({ routes: exRoutes(), act: async (cdp) => {
    await click(cdp, byLabel('新規作成'));
    await click(cdp, button('フォルダ'));
    await must(cdp, `!!document.querySelector('[data-file-create-row] input')`, 'draft row');
    await typeInto(cdp, `document.querySelector('[data-file-create-row] input')`, 'Documents');
    await key(cdp, 'Enter');
    await must(cdp, `!!(${button('置換する')})`, 'conflict modal');
  } }),

  // Conversion modal for a video (formats from the capabilities).
  'ex-conversion': base({ shell: { media_conversion_enabled: true }, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'clip.mp4');
    await openOptions(cdp);
    await click(cdp, button('メディア変換', SIDEBAR));
    await must(cdp, `!!document.querySelector('.modal-sheet') && !!(${button('保存', '.modal-sheet')})`, 'conversion modal');
  } }),

  // The conversion modal's advanced mode: the container, the video encoded
  // with a named encoder, the settings and the clip's two tracks.
  'ex-conversion-advanced': base({ shell: { media_conversion_enabled: true }, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'clip.mp4');
    await openOptions(cdp);
    await click(cdp, button('メディア変換', SIDEBAR));
    await modalUp(cdp, `!!(${byLabel('詳細設定 (コンテナ・コーデック・解像度・切り出し)')})`, 'advanced toggle');
    await click(cdp, byLabel('詳細設定 (コンテナ・コーデック・解像度・切り出し)'));
    await must(cdp, `!!(${byLabel('映像の扱い')})`, 'advanced fields');
    await click(cdp, byLabel('映像の扱い'));
    await click(cdp, byText('エンコード', '.ui-select-menu .ui-text-ellipsis'));
    await must(cdp, `!!(${byLabel('映像のエンコーダ')}) && !!(${byText('#1 音声 aac')})`, 'encoder and tracks');
  } }),

  // Upscale modal for a photo (three models, default chip).
  'ex-upscale': base({ shell: { image_upscale_enabled: true }, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'photo.jpg');
    await openOptions(cdp);
    await click(cdp, button('高解像度化', SIDEBAR));
    await must(cdp, `!!(${byText('Real-ESRGAN x2plus')})`, 'upscale modal');
  } }),

  // Separation modal for a recording (two models, the stems each makes, the formats).
  'ex-separation': base({ routes: exRoutes({ separation: true }), act: async (cdp) => {
    await selectRow(cdp, 'tone.mp3');
    await openOptions(cdp);
    await click(cdp, button('音を分ける', SIDEBAR));
    await must(cdp, `!!(${byText('Demucs htdemucs')}) && !!(${byText('ボーカル / ドラム / ベース / その他 に分けます')})`, 'separation modal');
  } }),

  // AI index modal: full report, first point expanded.
  'ex-ai-index': base({ shell: AI, routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'photo.jpg');
    await must(cdp, `!!(${byLabel('全チャンクを表示')})`, 'index ready');
    await click(cdp, byLabel('全チャンクを表示'));
    await modalUp(cdp, `!!(${inScope(MODAL, '1. 画像キャプション')})`, 'ai index modal');
    await click(cdp, inScope(MODAL, '1. 画像キャプション'));
    await must(cdp, `!!(${inScope(MODAL, '保存済みQdrant payload')})`, 'unit expanded');
  } }),

  // Utaformatix modal for a MusicXML score.
  'ex-utaformatix': base({ routes: exRoutes(), act: async (cdp) => {
    await selectRow(cdp, 'score.musicxml');
    await openOptions(cdp);
    await click(cdp, button('Utaformatixで変換', SIDEBAR));
    await must(cdp, `!!(${byText('フォーマット変換')})`, 'utaformatix modal');
  } }),

  // An edited text file being closed: the unsaved-changes dialog over the editor,
  // whose header shows the save button with its unsaved dot. Markdown rather than
  // TypeScript: Monaco's code-action light bulb shows up for a .ts file only when
  // the TS worker answers in time, so it came and went between captures.
  'ex-close-confirm': base({ routes: exRoutes(), act: async (cdp) => {
    await stubWebSocket(cdp);
    await openPreview(cdp, 'notes.md', `!!document.querySelector('.full-preview-card .monaco-editor .view-lines')`);
    await editDocEnd(cdp);
    await must(cdp, `!!(${button('変更を保存', '.full-preview-card')})`, 'dirty');
    await sleep(500);
    await click(cdp, `document.querySelector('.full-preview-header button[aria-label="閉じる"]')`);
    await must(cdp, `!!(${button('保存して閉じる')})`, 'close confirm');
  } }),

  // "保存して閉じる" with the save failing: the dialog's failure note (unrouted writes fail; alert stubbed).
  'ex-close-save-failed': base({ routes: exRoutes(), act: async (cdp) => {
    await stubWebSocket(cdp);
    await evaluate(cdp, 'window.alert = () => {}; true');
    await openPreview(cdp, 'notes.md', `!!document.querySelector('.full-preview-card .monaco-editor .view-lines')`);
    await editDocEnd(cdp);
    await must(cdp, `!!(${button('変更を保存', '.full-preview-card')})`, 'dirty');
    await sleep(500);
    await click(cdp, `document.querySelector('.full-preview-header button[aria-label="閉じる"]')`);
    await modalUp(cdp, `!!(${button('保存して閉じる')})`, 'close confirm');
    await click(cdp, button('保存して閉じる'));
    await must(cdp, hasText('.modal-content', '保存できませんでした'), 'save failed note');
    // The clicked button is disabled while saving and enabled again afterwards;
    // whether it then counts as :hover / :focus-visible was left to timing. Click
    // the dialog's title (focus leaves the button by pointer, so no focus ring)
    // and park the pointer over the backdrop.
    await click(cdp, inScope('.modal-content', '未保存の変更'));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
  } }),

  // Image preview scrolled to its info page: MediaInfoSheet with camera, location and people.
  'ex-preview-info': base({ routes: exRoutes(), act: async (cdp) => {
    await openPreview(cdp, 'photo.jpg', `!!document.querySelector('.full-preview-card img') && ${imagesLoaded}`);
    // The button toggles media/info, so it is clicked again only if the page did not start scrolling.
    await clickUntil(cdp, `document.querySelector('.full-preview-header button[aria-label="情報"]')`,
      `(document.querySelector('.full-preview-scroll-page')?.scrollTop || 0) > 0`, 'info page scroll');
    await must(cdp, `!!(${byText('Alice')}) && ${imagesLoaded}`, 'media info');
    await must(cdp, `(() => { const s = document.querySelector('.full-preview-scroll-page'); return s && Math.abs(s.scrollTop - s.clientHeight) < 2; })()`, 'scrolled to info');
  } }),

  // Image preview after a long press: OCR regions and the OCR panel.
  'ex-preview-ocr': base({ routes: exRoutes(), act: async (cdp) => {
    await openOcrPanel(cdp);
  } }),

  // ... its text corrected before.
  'ex-preview-ocr-corrected': base({ routes: exRoutes({ corrected: true }), act: async (cdp) => {
    await openOcrPanel(cdp);
    await must(cdp, `!!(${byText('元に戻す')})`, 'the way back');
  } }),
  // ... and the block picked being corrected.
  'ex-preview-ocr-correct': base({ routes: exRoutes({ corrected: true }), act: async (cdp) => {
    await openOcrPanel(cdp);
    await clickUntil(cdp, byText('直す'), `!!document.querySelector('.full-preview-card textarea')`, 'the field');
  } }),

  // --- phone (390 px touch) ---

  // Long press: touch selection mode with row checkboxes, two files selected.
  'ex-mobile-multiselect': base({ mobile: true, routes: exRoutes(), act: async (cdp) => {
    const b = await stableBox(cdp, byText('art.png'));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x, y: b.y, id: 1 }] });
    await sleep(800);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await must(cdp, `!!document.querySelector('[data-file-check]')`, 'selection mode');
    await sleep(400);
    await clickRowPhone(cdp, 'photo.jpg');
    await must(cdp, `!![...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() === '2')`, 'two selected');
  } }),

  // Search row with the sort menu open (phone).
  'ex-mobile-sort': base({ mobile: true, routes: exRoutes(), act: async (cdp) => {
    await tap(cdp, `document.querySelector('.explorer-sort-button')`);
    await must(cdp, `!!document.querySelector('.explorer-sort-menu')`, 'sort menu');
  } }),

  // Details sheet on a phone (from the toolbar's info button).
  'ex-mobile-details': base({ mobile: true, routes: exRoutes(), act: async (cdp) => {
    await clickRowPhone(cdp, 'photo.jpg');
    await must(cdp, `!!(${byLabel('情報')})`, 'mobile toolbar');
    await tapFixedUntil(cdp, byLabel('情報'), `!!document.querySelector('.mobile-full-sidebar')`, 'mobile details sheet');
    await must(cdp, `!!(${inScope('.mobile-full-sidebar', 'FUJIFILM X-T5')}) && ${imagesLoaded}`, 'mobile details');
  } }),

  // A row swiped left: the delete action revealed.
  'ex-mobile-swipe': base({ mobile: true, routes: exRoutes(), act: async (cdp) => {
    const b = await stableBox(cdp, byText('data.csv'));
    const x0 = 300, y = b.y;
    // Moves are sent one at a time a frame apart: batching touch events with the
    // touchStart (tried, to dodge the 500 ms long-press timer under load) never opened the swipe.
    const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x == null ? [] : [{ x, y, id: 1 }] });
    await touch('touchStart', x0);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', x0 - i * 14); await sleep(16); }
    await sleep(50);
    await touch('touchEnd');
    await must(cdp, `!!document.querySelector('[data-swipe-open=true]')`, 'swipe open');
  } }),

  // Touch drag in selection mode: long press to select, then hold the selected row
  // until the drag starts (timer-driven, so CDP latency cannot turn it into a sweep);
  // the finger is still down at capture, so the drag ghost is on screen.
  'ex-mobile-drag': base({ mobile: true, routes: exRoutes(), act: async (cdp) => {
    const b = await stableBox(cdp, byText('notes.md'));
    const x = 220, y = b.y;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await sleep(800);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await must(cdp, `!!document.querySelector('[data-file-check]')`, 'selection mode');
    await sleep(600);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await sleep(900);
    for (let i = 1; i <= 5; i++) { await sleep(30); await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + i * 4, y: y + i * 8, id: 1 }] }); }
    // By computed style, not inline style: the refactor moves these declarations into a CSS module.
    await must(cdp, `!![...document.querySelectorAll('div')].find((d) => { const cs = getComputedStyle(d); return cs.position === 'fixed' && cs.zIndex === '1200' && d.querySelector('svg.lucide-move'); })`, 'drag ghost');
  } }),
};
