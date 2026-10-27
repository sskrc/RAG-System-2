// API mocks + scenarios for the photo screens (/photos): every tab in a populated
// state, the modals, the filter-bar menus and pickers, and the people
// workspace's folder / drag / merge flows. Fixed data only (no Date.now /
// random); the page's Date and Math.random are frozen by screens.mjs.
//
// Shapes follow the frontend readers in src/components/Photos/:
//   GET  /api/fs/photos/people                      PhotoPerson[]
//   GET  /api/fs/photos/face-clusters?limit&offset  { clusters, next_offset, has_more }
//   GET  /api/fs/photos/person-groups               PersonGroup[] (PeopleWorkspace)
//   POST /api/fs/photos/person-groups               new PersonGroup (drop a person on a person)
//   GET  /api/fs/photos/similarity/groups           { groups, next_offset, has_more }
//   GET  /api/fs/photos/cameras                     PhotoCameraOption[]
//   GET  /api/fs/photos/summary                     { asset_count }
//   POST /api/fs/photos/search                      { assets, resolved_people, search_meta, next_offset, has_more }
//                                                   (also a person's / cluster's / place's photos: person_groups, cluster_ids, place_labels)
//   GET  /api/fs/photos/assets/:id                  { asset, faces }
//   GET  /api/fs/photos/places                      { places, geo_assets, geo_asset_total, pending_geocode }
//   GET  /api/fs/photos/albums?limit                { albums }
//   GET  /api/fs/photos/albums/:id?limit&offset     { album, assets, next_offset, has_more }
//   GET  /api/fs/photos/albums/:id/shares           ShareListing[]
//   POST /api/fs/photos/people/:id/merge            held (the merge modal's busy card)
//   GET  /api/fs/photos/events                      SSE, held open
//
// `pending_geocode` stays 0: above it PlacesView polls every 10 s.
// A list "has more" only where the scenario wants the loading-more state; the
// follow-up page is then held, so the spinner / button stays as it is.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { click, waitFor, evaluate, byText, sleep, boxOf, key } from '../lib.mjs';

const SAMPLES = join(new URL('.', import.meta.url).pathname, '..', 'samples');
const bytes = new Map();
const sample = (f) => { if (!bytes.has(f)) bytes.set(f, readFileSync(join(SAMPLES, f))); return bytes.get(f); };
const typeOf = (f) => (f.endsWith('.jpg') ? 'image/jpeg' : 'image/png');
const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });

// --- assets ---------------------------------------------------------------

const THUMB = {};
const asset = (id, filename, thumb, o = {}) => {
  THUMB[id] = thumb;
  const ext = filename.split('.').pop().toLowerCase();
  const video = ext === 'mp4' || ext === 'mov';
  return {
    id,
    file_uuid: `00000000-0000-4000-8000-0000000006${String(id).padStart(2, '0')}`,
    ino: 600 + id,
    virtual_path: `/写真/2026/${filename}`,
    filename,
    media_type: video ? 'video' : 'image',
    mime: video ? 'video/mp4' : ext === 'png' ? 'image/png' : 'image/jpeg',
    extension: ext,
    size: 2_400_000 + id * 1000,
    width: 4000,
    height: 3000,
    captured_at: null,
    modified_at: null,
    camera_make: 'Canon',
    camera_model: 'EOS R6',
    has_faces: false,
    face_count: 0,
    photo_index_status: 'done',
    derivative_status: 'ready',
    derivative_error: null,
    thumbnail_url: `/api/fs/photos/assets/${id}/thumbnail?v=1`,
    ...o,
  };
};
const TOKYO = { gps_lat: 35.6812, gps_lon: 139.7671, place_label: '東京都千代田区' };
const GINZA = { gps_lat: 35.6717, gps_lon: 139.765, place_label: '東京都中央区' };
const OSAKA = { gps_lat: 34.7025, gps_lon: 135.4959, place_label: '大阪府大阪市' };
const KYOTO = { gps_lat: 35.0116, gps_lon: 135.7681, place_label: '京都府京都市' };

const A = Object.fromEntries([
  asset(1, 'IMG_0001.jpg', 'photo-a.png', { captured_at: '2026-10-12T00:15:00Z', has_faces: true, face_count: 2, ...TOKYO }),
  asset(2, 'IMG_0002.jpg', 'photo-b.png', { captured_at: '2026-10-12T00:16:00Z', width: 3000, height: 4000, ...TOKYO }),
  asset(3, 'VID_0003.mp4', 'photo-c.jpg', { captured_at: '2026-10-12T01:00:00Z', duration_ms: 83_000, ...GINZA }),
  asset(4, 'IMG_0004.png', 'art.png', { captured_at: '2026-10-12T02:30:00Z' }),
  asset(5, 'IMG_0005.jpg', 'photo-c.jpg', { captured_at: '2026-10-05T03:00:00Z', has_faces: true, face_count: 1, ...OSAKA }),
  asset(6, 'IMG_0006.heic', 'photo-a.png', { captured_at: '2026-10-05T03:05:00Z', derivative_status: 'pending' }),
  asset(7, 'IMG_0007.jpg', 'photo-b.png', { captured_at: '2026-10-05T03:10:00Z', derivative_status: 'error', derivative_error: 'ffmpeg exited with status 1' }),
  asset(8, 'VID_0008.mov', 'photo-a.png', { captured_at: '2026-09-21T05:00:00Z', duration_ms: 3_725_000, ...KYOTO }),
  asset(9, 'VID_0009.mp4', 'photo-b.png', { captured_at: '2026-09-21T05:30:00Z', duration_ms: null }),
  asset(10, 'IMG_0010.png', 'photo.png', { captured_at: '2026-09-21T06:00:00Z', width: 64, height: 48 }),
  asset(11, 'scan_0011.jpg', 'photo-c.jpg', { modified_at: 1_757_000_000, camera_make: null, camera_model: null }),
  asset(12, 'IMG_0012.jpg', 'art.png', { camera_make: null, camera_model: null }),
].map((a) => [a.id, a]));
const pick = (...ids) => ids.map((id) => A[id]);
const TIMELINE = pick(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12);

// --- people ---------------------------------------------------------------

const person = (id, name, face, o = {}) => ({
  id, display_name: name, is_unnamed: false, aliases: [], primary_cluster_id: null, representative_face_id: face,
  cluster_ids: [], cluster_keys: [], asset_count: 5, face_count: 5, ...o,
});
const PEOPLE = [
  person(1, 'Alice', 101, { aliases: ['アリス'], primary_cluster_id: 11, cluster_ids: [11, 15], cluster_keys: ['c-0011', 'c-0015'], asset_count: 42, face_count: 57 }),
  person(2, 'Bob', 102, { asset_count: 18, face_count: 20 }),
  person(3, '山田 花子', 103, { asset_count: 9, face_count: 9 }),
  person(4, 'Carol', 104, { asset_count: 7, face_count: 8 }),
  person(5, 'Dave', 105, { asset_count: 6, face_count: 6 }),
  person(6, 'c-0016', 106, { is_unnamed: true, cluster_ids: [16], cluster_keys: ['c-0016'], asset_count: 4, face_count: 4 }),
  person(7, 'Eve (とても長い名前の人物 — 省略記号で切れるかどうか)', null, { asset_count: 1, face_count: 1 }),
];
const cluster = (id, face, o = {}) => ({
  id, cluster_key: `c-00${id}`, representative_asset_id: 1, representative_face_id: face, face_count: 6, asset_count: 5,
  status: 'active', person_id: null, person_name: null, ...o,
});
const CLUSTERS = [
  cluster(11, 101, { person_id: 1, person_name: 'Alice', face_count: 40 }),
  cluster(15, 107, { person_id: 1, person_name: 'Alice', face_count: 17 }),
  cluster(16, 106, { person_id: 6, person_name: null }),
  cluster(12, 112, { face_count: 12, asset_count: 2 }),
  cluster(13, 113, { face_count: 3, asset_count: 3 }),
  cluster(14, null, { face_count: 2, asset_count: 2 }),
];
// Root folders: 家族 (3 members), 同僚 (1), 空のグループ (empty); 子どもたち is
// 家族's child, so the overview does not draw it.
const GROUPS = [
  { id: 1, name: '家族', description: '親族', parent_group_ids: [], child_group_ids: [3], members: [1, 2, 3] },
  { id: 2, name: '同僚', description: null, parent_group_ids: [], child_group_ids: [], members: [4] },
  { id: 3, name: '子どもたち', description: null, parent_group_ids: [1], child_group_ids: [], members: [] },
  { id: 4, name: '空のグループ', description: null, parent_group_ids: [], child_group_ids: [], members: [] },
];
// Dropping unnamed cluster 12 on Dave: the cluster becomes person 20 first
// (materializeClusterAsPerson), then the two make a new folder.
const NEW_PERSON = person(20, 'c-0012', 112, { is_unnamed: true, primary_cluster_id: 12, cluster_ids: [12], cluster_keys: ['c-0012'], asset_count: 2, face_count: 12 });
const NEW_GROUP = { id: 9, name: '新しいグループ', description: null, parent_group_ids: [], child_group_ids: [], members: [20, 5] };

// --- similarity / albums / places / cameras -------------------------------

const SIMILAR = [
  { id: 1, reason: 'near_duplicate', score: 0.97, status: 'pending', representative_asset_id: 1, items: [{ asset: A[1], score: 1, rank: 0 }, { asset: A[2], score: 0.97, rank: 1 }, { asset: A[4], score: 0.95, rank: 2 }] },
  { id: 2, reason: 'burst', score: 0.88, status: 'pending', representative_asset_id: 5, items: [{ asset: A[5], score: 1, rank: 0 }, { asset: A[6], score: 0.9, rank: 1 }, { asset: A[7], score: 0.88, rank: 2 }] },
  { id: 3, reason: 'same_scene', score: null, status: 'pending', representative_asset_id: 8, items: [{ asset: A[8], score: null, rank: 0 }, { asset: A[9], score: null, rank: 1 }] },
];

const album = (id, title, cover, count, o = {}) => ({
  id, owner_uid: 1000, title, description: null, cover_asset_id: cover ? cover.id : null, cover_asset: cover,
  item_count: count, created_at: 1_759_000_000 + id, updated_at: 1_760_000_000 + id, ...o,
});
const ALBUMS = [
  album(1, '夏休み 2026', A[1], 24, { description: '海と山の写真。\n2 行目の説明。' }),
  album(2, '動画まとめ', A[3], 3),
  album(3, '空のアルバム', null, 0),
  album(4, 'とても長いアルバムの名前が折り返されるかどうかを確かめるためのアルバム', A[2], 1),
];
// ShareListing (api/shares.rs) of an album.
const albumShare = (token, extra) => ({
  token, handle: `h-${token}`, has_password: false, expires_at: null, created_at: 1_760_000_000, created_by: 1000,
  allow_write: false, allow_photo_mode: true, kind: 'album', photo_album_id: 1, title: '北海道旅行 2026', ...extra,
});
const SHARES = [
  albumShare('Xq3vN8sLk2PzR5tW', { has_password: true, expires_at: 1_792_540_800 }),
  albumShare('Hj7TbR4mWc9YeA2s', { created_at: 1_760_100_000 }),
];

const CAMERAS = [
  { key: 'canon|eos r6', label: 'Canon EOS R6', search_text: 'canon eos r6', asset_count: 64 },
  { key: 'apple|iphone 15 pro', label: 'Apple iPhone 15 Pro', search_text: 'apple iphone 15 pro', asset_count: 41 },
  { key: 'sony|ilce-7m4', label: 'SONY ILCE-7M4', search_text: 'sony ilce-7m4', asset_count: 23 },
];

// The markers get a URL of their own (same bytes): PhotoMap draws them twice
// in one go (fit, then moveend), and a load shared with the place cards'
// covers could be cancelled under them.
const geo = (a) => ({ id: a.id, lat: a.gps_lat, lon: a.gps_lon, media_type: a.media_type, captured_at: a.captured_at, place_label: a.place_label, thumbnail_url: `${a.thumbnail_url}&map=1` });
const PLACES = {
  places: [
    { key: 'tokyo-chiyoda', label: '東京都千代田区', display_label: '東京駅', labels: ['東京都千代田区'], asset_count: 5, lat: 35.6812, lon: 139.7671, date_from: '2024-05-01T00:00:00Z', date_to: '2026-10-12T00:00:00Z', cover: A[1] },
    { key: 'tokyo-chuo', label: '東京都中央区', display_label: '銀座', labels: ['東京都中央区'], asset_count: 2, lat: 35.6717, lon: 139.765, date_from: '2026-10-12T00:00:00Z', date_to: '2026-10-12T00:00:00Z', cover: A[3] },
    { key: 'osaka', label: '大阪府大阪市', display_label: null, asset_count: 3, lat: 34.7025, lon: 135.4959, date_from: '2026-10-05T00:00:00Z', date_to: '2026-10-05T00:00:00Z', cover: A[5] },
    { key: 'kyoto', label: '京都府京都市', display_label: '清水寺', asset_count: 1, lat: 35.0116, lon: 135.7681, date_from: null, date_to: null, cover: A[8] },
    { key: 'raw', label: '+35.68+139.69/', display_label: null, asset_count: 1, lat: null, lon: null, date_from: '2025-03-03T00:00:00Z', date_to: null, cover: null },
  ],
  geo_assets: [A[1], A[2], A[3], A[5], A[8]].map(geo),
  geo_asset_total: 5,
  pending_geocode: 0,
};

const SEARCH_HITS = [{ ...A[3], match_frame_ms: 42_000 }, { ...A[8], match_frame_ms: 3_605_000 }, A[1], A[5], A[9]];

// --- routes ---------------------------------------------------------------

const EMPTY = { people: [], clusters: [], groups: [], similar: [], cameras: [], timeline: [], albums: [], places: { places: [], geo_assets: [], geo_asset_total: 0, pending_geocode: 0 }, summary: 0 };

/**
 * opts:
 *   timelineMore / personMore  first page says has_more; the next page is held (spinner)
 *   empty                      every list empty
 *   holdGroups                 the person groups never answer (the people view's loading badge)
 *   peopleError                the people list fails (the header's error banner)
 */
export const makeRoutes = (opts = {}) => {
  const d = opts.empty ? EMPTY : { people: PEOPLE, clusters: CLUSTERS, groups: GROUPS, similar: SIMILAR, cameras: CAMERAS, timeline: TIMELINE, albums: ALBUMS, places: PLACES, summary: 128 };
  const fresh = () => ({ newGroup: false, newPerson: false });
  let state = fresh();
  const page = (assets, offset, more) => (offset > 0 && more ? 'hold' : json({ assets: offset > 0 ? [] : assets, next_offset: offset + assets.length, has_more: !!more && offset === 0 }));
  return async (url, request, body) => {
    const p = url.pathname; let m;
    // A fresh page asks for the shell config first: forget what the last page did.
    if (p === '/api/v1/public/config/shell') { state = fresh(); return undefined; }
    if (!p.startsWith('/api/fs/photos')) return undefined;
    const method = request.method;
    let req = {};
    if (body) { try { req = JSON.parse(body); } catch { /* */ } }
    const offset = Number(req.offset || url.searchParams.get('offset') || 0);

    if ((m = p.match(/^\/api\/fs\/photos\/assets\/(\d+)\/thumbnail$/))) { const f = THUMB[m[1]] || 'photo.png'; return { body: sample(f), contentType: typeOf(f) }; }
    if ((m = p.match(/^\/api\/fs\/photos\/faces\/(\d+)\/thumbnail$/))) { const f = `face${(Number(m[1]) % 3) + 1}.png`; return { body: sample(f), contentType: 'image/png' }; }
    if (p === '/api/fs/photos/events') return 'hold';
    if (p === '/api/fs/photos/summary') return json({ asset_count: d.summary });
    if (p === '/api/fs/photos/cameras') return json(d.cameras);
    // An API error is `{ error: <code>, message }`; the banner shows `message`.
    if (p === '/api/fs/photos/people' && method === 'GET') return opts.peopleError ? json({ error: 'internal', message: 'database is locked' }, 500) : json(state.newPerson ? [...d.people, NEW_PERSON] : d.people);
    if (p === '/api/fs/photos/people' && method === 'POST') { state.newPerson = true; return json(NEW_PERSON); }
    if (p === '/api/fs/photos/face-clusters') {
      const list = state.newPerson ? d.clusters.map((c) => (c.id === 12 ? { ...c, person_id: 20 } : c)) : d.clusters;
      return json({ clusters: list, next_offset: list.length, has_more: false });
    }
    if (p === '/api/fs/photos/similarity/groups') return json({ groups: d.similar, next_offset: d.similar.length, has_more: false });
    if (p === '/api/fs/photos/person-groups' && method === 'GET') return opts.holdGroups ? 'hold' : json(state.newGroup ? [...d.groups, NEW_GROUP] : d.groups);
    if (p === '/api/fs/photos/person-groups' && method === 'POST') { state.newGroup = true; return json(NEW_GROUP); }
    if ((m = p.match(/^\/api\/fs\/photos\/people\/(\d+)\/merge$/))) return 'hold';
    if (p === '/api/fs/photos/search' && method === 'POST') {
      if (req.query) return json({ assets: offset > 0 ? [] : SEARCH_HITS, resolved_people: [PEOPLE[0], PEOPLE[5], PEOPLE[6]], cluster_keys: [], next_offset: SEARCH_HITS.length, has_more: false, search_meta: { retrievers: { clip: 0, text: 3, lexical: 2 }, degraded: ['clip'] } });
      // The filter is the server's MediaFilter: a person's page (and the
      // person filter) sends person_groups, a face cluster's page cluster_ids,
      // a place opened from the list place_labels.
      if (req.person_groups?.length) return page(pick(1, 2, 3, 5, 8, 10), offset, opts.personMore);
      if (req.cluster_ids?.length) return page(pick(4, 10), offset, false);
      if (req.place_labels?.length) return page(pick(1, 2, 3, 5, 8), offset, true);
      let list = d.timeline;
      if (req.media_type === 'video') list = list.filter((a) => a.media_type === 'video');
      if (req.gps_bounds) list = list.filter((a) => a.gps_lat != null);
      return page(list, offset, opts.timelineMore);
    }
    if ((m = p.match(/^\/api\/fs\/photos\/assets\/(\d+)$/))) { const a = A[m[1]]; return a ? json({ asset: a, faces: [] }) : json({ error: 'not_found' }, 404); }
    if (p === '/api/fs/photos/places') return json(d.places);
    if (p === '/api/fs/photos/albums' && method === 'GET') return json({ albums: d.albums, next_offset: d.albums.length, has_more: false });
    if ((m = p.match(/^\/api\/fs\/photos\/albums\/(\d+)\/shares$/)) && method === 'GET') return json(SHARES);
    if ((m = p.match(/^\/api\/fs\/photos\/albums\/(\d+)$/)) && method === 'GET') {
      const al = d.albums.find((x) => x.id === Number(m[1]));
      if (!al) return json({ error: 'not_found' }, 404);
      if (offset > 0) return 'hold';
      const items = pick(1, 2, 3, 4, 5, 8, 9, 10);
      return json({ album: al, assets: items, next_offset: items.length, has_more: true });
    }
    return json({ error: 'not_found' }, 404);
  };
};

// --- interaction helpers --------------------------------------------------

const SHELL = { photo_explorer_enabled: true };
const tiles = (n) => `document.querySelectorAll('[data-photo-gallery-item]').length >= ${n}`;
const tabBtn = (label) => `document.querySelector('.photo-tab[aria-label=${JSON.stringify(label)}]')`;
const btn = (text) => byText(text, 'button');
const sel = (css) => `document.querySelector(${JSON.stringify(css)})`;
const must = async (cdp, expr, what, timeout = 15000) => { if (!(await waitFor(cdp, expr, timeout))) throw new Error(`not reached: ${what}`); };
/** Every <img> that has a src has finished (loaded or failed); lazy thumbnails get their src from an IntersectionObserver a frame later. */
const imagesSettled = async (cdp) => { await sleep(300); await must(cdp, `[...document.images].every((i) => !i.getAttribute('src') || i.complete)`, 'images loaded'); };
const openTab = async (cdp, label, ready) => { await click(cdp, tabBtn(label)); if (ready) await must(cdp, ready, `${label} tab`); await imagesSettled(cdp); };
const mouse = (cdp, type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, ...extra });
/** Move the pointer off everything that has a :hover rule, so the capture does not depend on where the last click was. */
const park = (cdp) => mouse(cdp, 'mouseMoved', 1430, 990);
const rect = (cdp, expr) => evaluate(cdp, `(() => { const el = (${expr}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
/** Press on `fromExpr`, move to (x, y) in steps with the button held; release only when asked. */
const drag = async (cdp, fromExpr, to, { release = false, steps = 12 } = {}) => {
  const a = await boxOf(cdp, fromExpr); if (!a) throw new Error('no drag source');
  const b = typeof to === 'string' ? await rect(cdp, to) : to; if (!b) throw new Error('no drag target');
  await mouse(cdp, 'mouseMoved', a.x, a.y);
  await mouse(cdp, 'mousePressed', a.x, a.y, { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i++) { await sleep(30); await mouse(cdp, 'mouseMoved', a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps, { button: 'left', buttons: 1 }); }
  if (release) await mouse(cdp, 'mouseReleased', b.x, b.y, { button: 'left', buttons: 1, clickCount: 1 });
};
/** Wait until the element has finished its entrance (framer-motion: every ancestor opaque, no transform left, box unchanged over three reads), then click it. */
const clickSettled = async (cdp, expr, opts) => {
  let last = null; let same = 0;
  for (let i = 0; i < 60 && same < 2; i++) {
    const r = await evaluate(cdp, `(() => { const el = (${expr}); if (!el) return null;
      for (let e = el; e && e !== document.body; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.opacity !== '1' || (cs.transform !== 'none' && e.style.transform)) return 'moving'; }
      const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round).join(','); })()`);
    if (r && r !== 'moving' && r === last) same++; else same = 0;
    last = r; await sleep(100);
  }
  return click(cdp, expr, opts);
};
const typeInto = async (cdp, expr, text) => { await click(cdp, expr); await cdp.send('Input.insertText', { text }); };
const CTRL = 2;
const searchTab = (cdp) => openTab(cdp, '検索', `!!document.querySelector('.photo-filter-grid') && ${tiles(12)}`);
const pickDay = async (cdp, pickerLabel, dayLabel) => {
  await click(cdp, `document.querySelector('button[aria-label=${JSON.stringify(pickerLabel)}]')`);
  await must(cdp, `!!document.querySelector('.photo-calendar-day')`, 'calendar open');
  await click(cdp, `document.querySelector('.photo-calendar-day[aria-label=${JSON.stringify(dayLabel)}]')`);
  await must(cdp, `!document.querySelector('.photo-calendar-day')`, 'calendar closed');
};
const openPicker = async (cdp, pickerLabel) => {
  await click(cdp, `document.querySelector('button[aria-label=${JSON.stringify(pickerLabel)}]')`);
  await must(cdp, `!!document.querySelector('.photo-calendar-day')`, 'calendar open');
};
const zoomOut = async (cdp, until) => { await click(cdp, `document.querySelector('button[aria-label="表示範囲を広げる"]')`); await must(cdp, until, 'calendar zoomed out'); };
const peopleTab = (cdp) => openTab(cdp, '人物', `document.querySelectorAll('button[data-people-drop-kind=group]').length >= 3 && document.querySelectorAll('button[data-people-drop-kind=cluster]').length >= 3`);
const openFolder = async (cdp, name) => {
  await click(cdp, `document.querySelector('button[aria-label=${JSON.stringify(`「${name}」を開く`)}]')`);
  await must(cdp, `!!document.querySelector('.modal-sheet .people-member-grid button')`, 'folder open');
  await imagesSettled(cdp);
};
const clusterTile = (id) => `document.querySelector('.people-grid-frame button[data-people-drop-kind=cluster][data-people-drop-id="${id}"]')`;
const personTile = (name) => `document.querySelector('.people-grid-frame button[data-people-drop-kind=person][aria-label=${JSON.stringify(name)}]')`;

// Every act starts and ends with the thumbnails settled. Rarely (a few in a
// hundred page loads, not reproducible in isolation) the thumbnails mounted by
// an interaction all fail without their request reaching the mock, or a held
// request fails; the tiles then draw fallback icons. The checks below turn
// that into an error, and screens.mjs retries the scenario once.
const base = ({ act, ...o }) => ({
  path: '/photos', shell: SHELL, ready: tiles(12), ...o,
  act: async (cdp) => {
    await imagesSettled(cdp);
    // Any photo / face thumbnail that fails from here on means a different
    // picture (a fallback icon, a hidden marker): fail so the harness retries.
    await evaluate(cdp, `(() => { window.__phImgErrors = []; document.addEventListener('error', (e) => { const src = e.target && e.target.getAttribute && e.target.getAttribute('src'); if (src && src.includes('/api/fs/photos/')) window.__phImgErrors.push(src); }, true); return true; })()`);
    if (act) await act(cdp);
    await imagesSettled(cdp);
    // Then hold still for 2 s: a held request that fails late (an error banner)
    // or a thumbnail that errors now would change the capture, so retry instead.
    const snap = `document.querySelectorAll('*').length + '|' + document.body.innerText`;
    const before = await evaluate(cdp, snap);
    await sleep(2000);
    const after = await evaluate(cdp, snap);
    const failed = await evaluate(cdp, 'window.__phImgErrors');
    if (failed.length) throw new Error(`thumbnail failed to load: ${failed.join(' ')}`);
    if (before !== after) throw new Error(`page still changing after the act: ${before.split('|')[0]} -> ${after.split('|')[0]} elements`);
  },
});
const routes = makeRoutes();

export const photoScenarios = {
  // Timeline: four date groups (one from modified_at, one "unknown date"),
  // videos with and without a duration, a preview still generating and one
  // that failed, and the next page loading under the last row.
  'ph-timeline': base({
    routes: makeRoutes({ timelineMore: true }),
    ready: `${tiles(12)} && !!document.querySelector('.photo-gallery-scroll > div > div > .animate-spin')`,
    act: park,
  }),

  // Ctrl+click two photos: check marks on the tiles, PhotoSelectionToolbar.
  'ph-selection': base({
    routes,
    act: async (cdp) => {
      await click(cdp, sel('[data-photo-gallery-item="1"]'), { modifiers: CTRL });
      await click(cdp, sel('[data-photo-gallery-item="3"]'), { modifiers: CTRL });
      await must(cdp, `document.querySelectorAll('[aria-pressed=true][data-photo-gallery-item]').length === 2 && !!document.querySelector('button[aria-label="2件をアルバムに追加"]')`, 'selection toolbar');
      await park(cdp);
    },
  }),

  // The selection's "add to album" opens AlbumPickerModal over the timeline.
  'ph-album-picker': base({
    routes,
    act: async (cdp) => {
      await click(cdp, sel('[data-photo-gallery-item="2"]'), { modifiers: CTRL });
      await click(cdp, sel('[data-photo-gallery-item="8"]'), { modifiers: CTRL });
      await clickSettled(cdp, sel('button[aria-label="2件をアルバムに追加"]'));
      await must(cdp, `!!document.querySelector('[role=dialog][aria-label="アルバムに追加"]') && ${byText('動画まとめ', 'strong')} != null`, 'album picker');
      await park(cdp);
    },
  }),

  // Album list (photo cover, video cover, no cover, long title) with the "new album" form open.
  'ph-albums': base({
    routes,
    act: async (cdp) => {
      await openTab(cdp, 'アルバム', `document.querySelectorAll('.albums-grid > button').length === 4`);
      await click(cdp, btn('新しいアルバム'));
      await must(cdp, `!!document.querySelector('.albums-section input[placeholder]')`, 'create form');
      await park(cdp);
    },
  }),

  // Album detail in edit mode, one photo selected (set-cover + remove toolbar), "load more" under the grid.
  'ph-album-detail': base({
    path: '/photos?album=1',
    routes,
    ready: `document.querySelectorAll('.albums-section [data-file-id]').length >= 8`,
    act: async (cdp) => {
      await click(cdp, btn('編集'));
      await must(cdp, `!!document.querySelector('.albums-detail-card textarea')`, 'edit form');
      await click(cdp, sel('.albums-section [data-file-id="3"]'), { modifiers: CTRL });
      await must(cdp, `!!document.querySelector('button[aria-label="カバーに設定"]')`, 'album selection toolbar');
      await park(cdp);
    },
  }),

  // AlbumShareModal: two existing links (password + expiry, open-ended) and the create form with a password and 7d.
  'ph-album-share': base({
    path: '/photos?album=1',
    routes,
    ready: `document.querySelectorAll('.albums-section [data-file-id]').length >= 8`,
    act: async (cdp) => {
      await click(cdp, btn('共有'));
      await must(cdp, `document.querySelectorAll('[role=dialog][aria-label="アルバムを共有"] a[href^="/share/"]').length === 2`, 'share modal');
      await click(cdp, btn('リンクを作成'));
      await must(cdp, `!!document.querySelector('[role=dialog][aria-label="アルバムを共有"] input[type=checkbox]')`, 'share form');
      await click(cdp, sel('[role=dialog][aria-label="アルバムを共有"] input[type=checkbox]'));
      await click(cdp, btn('7d'));
      await must(cdp, `!!document.querySelector('[role=dialog] input[type=password]') && ${btn('7d')}.className.includes('ui-primary-action')`, 'share options');
      await park(cdp);
    },
  }),

  // People overview: three root folders (one empty), people outside folders
  // (named, unnamed, no face, long name) and unnamed face clusters.
  'ph-people': base({ routes, act: async (cdp) => { await peopleTab(cdp); await park(cdp); } }),

  // A folder sheet, with one member being dragged out of it ("release outside" hint, accent border).
  'ph-people-folder': base({
    routes,
    act: async (cdp) => {
      await peopleTab(cdp);
      await openFolder(cdp, '家族');
      await drag(cdp, `document.querySelector('.modal-sheet .people-member-grid button[aria-label="Bob"]')`, { x: 140, y: 620 });
      await must(cdp, `!!document.querySelector('.people-drag-ghost') && ${byText('離すとグループの外へ移動', 'div')} != null`, 'drag out hint');
    },
  }),

  // Folder rename field open, and the delete confirmation over the sheet.
  'ph-people-folder-edit': base({
    routes,
    act: async (cdp) => {
      await peopleTab(cdp);
      await openFolder(cdp, '家族');
      await click(cdp, sel('.modal-sheet button[aria-label="名前変更"]'));
      await must(cdp, `!!document.querySelector('.modal-sheet input[aria-label="名前"]')`, 'rename field');
      await click(cdp, sel('.modal-sheet button[aria-label="削除"]'));
      await must(cdp, `!!document.querySelector('[role=alertdialog] #people-group-delete-title')`, 'delete confirm');
      await park(cdp);
    },
  }),

  // An unnamed face tile held over a person: the drop-target ring and folder
  // badge, the dragged tile faded, the ghost under the pointer. (A person
  // outside the folders can only be dropped on a folder: `visiblePeople.map(renderPersonTile)`
  // hands the map index in as `sourceGroupId`, so the face tiles carry this flow.)
  'ph-people-drag': base({
    routes,
    act: async (cdp) => {
      await peopleTab(cdp);
      await drag(cdp, clusterTile(13), personTile('Dave'));
      await must(cdp, `!!document.querySelector('.people-drag-ghost') && !!document.querySelector('.people-grid-frame button[aria-label="Dave"] > span > svg.lucide-folder')`, 'drop target');
    },
  }),

  // Dropping a face on a person makes a folder of the two: the face becomes a
  // person, the new folder opens, and the "created" notice sits behind it.
  // The notice clears itself after 3.2 s; that one timer is disabled here so
  // the capture still has it.
  'ph-people-merged': base({
    routes,
    act: async (cdp) => {
      await peopleTab(cdp);
      await evaluate(cdp, `(() => { const st = window.setTimeout; window.setTimeout = (fn, ms, ...a) => (ms === 3200 ? 0 : st(fn, ms, ...a)); return true; })()`);
      await drag(cdp, clusterTile(12), personTile('Dave'), { release: true });
      await must(cdp, `!!document.querySelector('[role=dialog][aria-label="新しいグループ"] .people-member-grid') && document.querySelector('.people-section').textContent.includes('のグループを作成しました')`, 'new folder + notice');
      await imagesSettled(cdp);
      await park(cdp);
    },
  }),

  // A person's page: name field, stat chips, photos, the next page loading.
  'ph-person': base({
    path: '/photos?person=1',
    routes: makeRoutes({ personMore: true }),
    ready: `${tiles(6)} && document.querySelector('.photo-view-scroll input')?.value === 'Alice' && !!document.querySelector('.photo-person-grid + div > .animate-spin')`,
    act: async (cdp) => {
      await click(cdp, sel('.photo-view-scroll input'));
      await key(cdp, 'End', { keyCode: 35 });
      await cdp.send('Input.insertText', { text: ' Smith' });
      await must(cdp, `document.querySelector('.photo-view-scroll input').value === 'Alice Smith' && !${btn('保存')}.disabled`, 'name edited');
      await park(cdp);
    },
  }),

  // PersonMergeModal with its candidates; one picked and waiting on the server (busy card, the rest disabled).
  'ph-person-merge': base({
    path: '/photos?person=1',
    routes,
    ready: `${tiles(6)} && document.querySelector('.photo-view-scroll input')?.value === 'Alice'`,
    act: async (cdp) => {
      await click(cdp, btn('別の人物とまとめる'));
      await must(cdp, `document.querySelectorAll('.merge-card-grid > button').length === 6`, 'merge modal');
      await click(cdp, sel('.merge-card-grid > button[aria-label="Bob"]'));
      await must(cdp, `!!document.querySelector('.merge-card-grid > button[aria-label="Bob"] .animate-spin')`, 'merge busy');
      await park(cdp);
    },
  }),

  // An unnamed face cluster's page and its "assign to a person" modal, searched down to nothing.
  'ph-cluster': base({
    path: '/photos?cluster=12',
    routes,
    ready: `${tiles(2)} && !!document.querySelector('.photo-view-scroll input[placeholder]')`,
    act: async (cdp) => {
      await click(cdp, btn('登録済みの人物から選ぶ'));
      await must(cdp, `document.querySelectorAll('.merge-card-grid > button').length === 7`, 'assign modal');
      await typeInto(cdp, `document.querySelector('input[placeholder="人物を検索"]')`, 'zzz');
      await must(cdp, `${byText('一致する人物がいません', 'div')} != null`, 'empty candidates');
      await park(cdp);
    },
  }),

  // Search results: people candidates, the "semantic search down" banner, match-time badges on videos.
  'ph-search': base({
    routes,
    act: async (cdp) => {
      await searchTab(cdp);
      await typeInto(cdp, `document.querySelector('.photo-filter-grid input[placeholder^="写真を検索"]')`, '海');
      await must(cdp, `!!document.querySelector('.photo-candidate-grid button') && !!document.querySelector('.photo-match-badge') && !!document.querySelector('[role=status]')`, 'search results');
      await park(cdp);
    },
  }),

  // Filter bar menus: the person picker with two people chosen (any/all switch) and the camera suggestions.
  'ph-search-menus': base({
    routes,
    act: async (cdp) => {
      await searchTab(cdp);
      await click(cdp, sel('.photo-filter-grid button[aria-haspopup=listbox]'));
      await must(cdp, `document.querySelectorAll('.photo-picker-option').length === 8`, 'person picker');
      await click(cdp, sel('.photo-picker-option[aria-selected] [title="Alice"]'));
      await click(cdp, `document.querySelector('.photo-picker-option [title="Bob"]')`);
      await must(cdp, `document.querySelectorAll('.photo-picker-option.is-selected').length === 2 && !!document.querySelector('[role=listbox] button[aria-pressed=true]')`, 'two people');
      // The clicks scrolled the list to the option; show its top (the any/all switch).
      await evaluate(cdp, `document.querySelector('[role=listbox]').scrollTop = 0`);
      // focus() rather than a click: a pointerdown outside would close the picker.
      await evaluate(cdp, `document.querySelector('.photo-filter-grid input[placeholder="カメラ"]').focus()`);
      await must(cdp, `${byText('Apple iPhone 15 Pro', 'span')} != null`, 'camera suggestions');
      await park(cdp);
    },
  }),

  // Date picker, day view: a range set (from 10/5), the "to" picker open on its
  // selected 10/20 with the days before the start disabled and today ringed.
  'ph-date-days': base({
    routes,
    act: async (cdp) => {
      await searchTab(cdp);
      await pickDay(cdp, '開始日', '2026年10月5日');
      await pickDay(cdp, '終了日', '2026年10月20日');
      await openPicker(cdp, '終了日');
      await must(cdp, `!!document.querySelector('.photo-calendar-day.is-selected') && !!document.querySelector('.photo-calendar-day:disabled')`, 'range in calendar');
      await park(cdp);
    },
  }),

  // Date picker, month view (selected month highlighted).
  'ph-date-months': base({
    routes,
    act: async (cdp) => {
      await searchTab(cdp);
      await pickDay(cdp, '開始日', '2026年10月5日');
      await openPicker(cdp, '開始日');
      await zoomOut(cdp, `!document.querySelector('.photo-calendar-day') && ${btn('10月')} != null`);
      await park(cdp);
    },
  }),

  // Date picker, year view (twelve years, the selected one highlighted, header disabled).
  'ph-date-years': base({
    routes,
    act: async (cdp) => {
      await searchTab(cdp);
      await pickDay(cdp, '開始日', '2026年10月5日');
      await openPicker(cdp, '開始日');
      await zoomOut(cdp, `${btn('10月')} != null`);
      await zoomOut(cdp, `${btn('2016')} != null`);
      await park(cdp);
    },
  }),

  // MapAreaPicker reopened after an area was applied: the box drawn, "clear", the count pill;
  // behind it the filter bar's map button is active and the clear-filters button shows.
  'ph-map-picker': base({
    routes,
    act: async (cdp) => {
      await searchTab(cdp);
      await click(cdp, sel('.photo-filter-grid button[title="地図で範囲を指定"]'));
      await must(cdp, `!!document.querySelector(':is(.photo-map-picker, .photo-map-skin).leaflet-container') && ${byText('この範囲に5枚', 'div')} != null`, 'map picker');
      await click(cdp, `[...document.querySelectorAll('.map-picker-footer button')].find((b) => b.textContent.includes('この表示範囲で絞り込む'))`);
      await must(cdp, `!document.querySelector(':is(.photo-map-picker, .photo-map-skin)') && document.querySelector('.photo-filter-grid button[aria-pressed=true]') != null`, 'area applied');
      await click(cdp, sel('.photo-filter-grid button[aria-pressed=true]'));
      await must(cdp, `!!document.querySelector(':is(.photo-map-picker, .photo-map-skin) path') && ${btn('範囲をクリア')} != null`, 'map picker with box');
      await park(cdp);
    },
  }),

  // Similar groups behind DuplicateDeleteModal; one photo un-kept, so both card states show.
  'ph-duplicates': base({
    routes,
    act: async (cdp) => {
      await openTab(cdp, '類似', `document.querySelectorAll('[data-photo-gallery-item]').length === 8`);
      await click(cdp, btn('重複削除'));
      await must(cdp, `document.querySelectorAll('.dup-modal-grid > button').length === 3`, 'duplicate modal');
      await click(cdp, sel('.dup-modal-grid > button[title="IMG_0002.jpg"]'));
      await must(cdp, `document.querySelectorAll('.dup-modal-grid > button[aria-pressed=false]').length === 1`, 'one un-kept');
      await park(cdp);
    },
  }),

  // Places: map with clustered markers and the count pill, place cards (a grouped one, a video cover, no cover, raw label).
  'ph-places': base({
    routes,
    act: async (cdp) => {
      await openTab(cdp, '場所', `document.querySelectorAll('.places-list-grid > button').length === 4 && document.querySelectorAll('.photo-map-marker').length >= 2`);
      await park(cdp);
    },
  }),

  // One place opened: its photos and "load more".
  'ph-place-detail': base({
    routes,
    act: async (cdp) => {
      await openTab(cdp, '場所', `document.querySelectorAll('.places-list-grid > button').length === 4`);
      await click(cdp, sel('.places-list-grid > button[aria-label^="東京駅"]'));
      await must(cdp, `document.querySelectorAll('.places-grid [data-photo-gallery-item]').length === 5 && ${btn('さらに読み込む')} != null`, 'place photos');
      await park(cdp);
    },
  }),

  // Nothing indexed yet: the timeline's EmptyState, under the header's error
  // banner (the people list failed to load).
  'ph-empty': base({
    routes: makeRoutes({ empty: true, peopleError: true }),
    ready: `${byText('まだ写真がインデックスされていません', 'div')} != null && ${byText('database is locked', 'div')} != null`,
    act: park,
  }),

  // The people view with nobody in it, while the folders are still loading (spinner badge).
  'ph-people-empty': base({
    routes: makeRoutes({ empty: true, holdGroups: true }),
    ready: `${byText('まだ写真がインデックスされていません', 'div')} != null`,
    act: async (cdp) => {
      await openTab(cdp, '人物', `!!document.querySelector('.people-empty') && !!document.querySelector('.people-busy-badge')`);
      await park(cdp);
    },
  }),
};
