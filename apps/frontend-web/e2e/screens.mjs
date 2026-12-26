// node e2e/screens.mjs <label> [scenario ...]
// Serves nothing itself: APP (default http://127.0.0.1:28899) must already serve a build.
// Writes out/<label>/<scenario>.<theme>.json (every element's full computed
// style, keyed by its place in the tree) and .png, for compare.mjs.
import { launch, mockApi, makeInodes, evaluate, waitFor, sleep, shot, dblclick, click, byText, join, readFileSync, writeFileSync, mkdirSync } from './lib.mjs';
import { MEASURE, report } from './design.mjs';
import { dashboardRoutes, dashboardShell } from './scenarios/dashboard.mjs';
import { adminScenarios } from './scenarios/admin.mjs';
import { chatScenarios } from './scenarios/chat.mjs';
import { photoScenarios } from './scenarios/photos.mjs';
import { explorerScenarios } from './scenarios/explorer.mjs';
import { miscScenarios } from './scenarios/misc.mjs';
import { viewerScenariosA } from './scenarios/viewers-a.mjs';
import { viewerScenariosB } from './scenarios/viewers-b.mjs';
import { viewerScenariosC } from './scenarios/viewers-c.mjs';

const HERE = new URL('.', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const [, , label, ...only] = process.argv;
if (!label) {
  console.error('usage: node e2e/screens.mjs <label> [scenario ...]   (node e2e/screens.mjs --list for the names)');
  process.exit(2);
}
const OUT = join(HERE, 'out', label);
const APP = process.env.APP || 'http://127.0.0.1:28899';
const FIXED_NOW = Date.UTC(2026, 9, 13, 3, 0, 0);

const FREEZE = `(() => {
  const FIXED = ${FIXED_NOW}; const RealDate = Date;
  class FrozenDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(FIXED); } static now() { return FIXED; } }
  FrozenDate.UTC = RealDate.UTC; FrozenDate.parse = RealDate.parse;
  window.Date = FrozenDate;
  Math.random = (() => { let s = 42; return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; })();
})();`;

/** In-page capture: interned values, one record per element keyed by structural path. */
const CAPTURE = `(() => {
  for (const a of document.getAnimations()) { try { a.pause(); a.currentTime = 0; } catch (e) {} }
  const vals = []; const vIdx = new Map();
  const iv = (s) => { let i = vIdx.get(s); if (i === undefined) { i = vals.length; vals.push(s); vIdx.set(s, i); } return i; };
  const recs = []; const rIdx = new Map();
  const ir = (s) => { let i = rIdx.get(s); if (i === undefined) { i = recs.length; recs.push(s); rIdx.set(s, i); } return i; };
  const keyOf = (el) => { const parts = []; let e = el; while (e && e.parentElement) { const p = e.parentElement; let i = 1; for (let s = e.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === e.tagName) i++; parts.unshift(e.tagName.toLowerCase() + i); e = p; } return parts.join('/'); };
  const els = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'LINK') continue;
    // Monaco's own DOM varies run to run (tokenizer progress, rendered lines) and only Monaco's CSS styles it.
    if (el.closest('.monaco-editor')) continue;
    const cs = getComputedStyle(el);
    const ids = [];
    for (let i = 0; i < cs.length; i++) { const n = cs[i]; ids.push(iv(n), iv(cs.getPropertyValue(n))); }
    els.push([keyOf(el), ir(ids.join(',')), (typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '')).slice(0, 120)]);
  }
  return JSON.stringify({ url: location.href, theme: document.documentElement.dataset.theme, w: innerWidth, vals, recs, els });
})()`;

const md = `# 見出し

本文の段落です。インラインの数式 $E = mc^2$ と、別行の数式:

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

| 列 A | 列 B |
| --- | --- |
| 1 | 2 |

\`\`\`ts
const x: number = 1;
\`\`\`

> 引用

- [ ] やること
- [x] 済んだこと
`;
const ts = `export function add(a: number, b: number): number {\n  // comment\n  return a + b;\n}\n`;
const excalidraw = JSON.stringify({ type: 'excalidraw', version: 2, source: 'test', elements: [{ id: 'a', type: 'rectangle', x: 10, y: 10, width: 120, height: 80, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false }], appState: { viewBackgroundColor: '#ffffff' }, files: {} });
const x3d = `<?xml version="1.0" encoding="UTF-8"?>\n<X3D profile="Interchange" version="3.3"><Scene><Shape><Appearance><Material diffuseColor="0.8 0.2 0.2"/></Appearance><Box size="2 2 2"/></Shape></Scene></X3D>\n`;
const csv = 'name,value\nalpha,1\nbeta,2\n';

const rootFiles = makeInodes([
  { name: 'Documents', kind: 'Directory', mime: 'inode/directory' },
  { name: 'notes.md', body: md, mime: 'text/markdown' },
  { name: 'main.ts', body: ts, mime: 'text/plain' },
  { name: 'drawing.excalidraw', body: excalidraw, mime: 'application/json' },
  { name: 'scene.x3d', body: x3d, mime: 'model/x3d+xml' },
  { name: 'scan.dcm', path: S('test.dcm'), mime: 'application/dicom' },
  { name: 'photo.png', path: S('photo.png') },
  { name: 'data.csv', body: csv, mime: 'text/csv' },
  { name: 'tone.mp3', path: S('tone-a.mp3') },
  { name: 'score.musicxml', path: S('score.musicxml'), mime: 'application/vnd.recordare.musicxml+xml' },
]);

const openPreview = (name, ready) => async (cdp) => {
  await waitFor(cdp, `!!(${byText(name)})`, 30000);
  await dblclick(cdp, byText(name));
  if (!(await waitFor(cdp, `!!document.querySelector('.full-preview-card')`, 20000))) throw new Error('preview did not open');
  if (ready && !(await waitFor(cdp, ready, 90000))) throw new Error('content not ready: ' + ready);
};

const photoAsset = (id, day) => ({ id, file_uuid: `00000000-0000-4000-8000-00000000050${id}`, ino: 500 + id, virtual_path: `/p${id}.png`, filename: `p${id}.png`, media_type: 'image', mime: 'image/png', extension: 'png', size: 1000,
  width: 96, height: 96, captured_at: `2026-09-${String(day).padStart(2, '0')}T10:00:00Z`, derivative_status: 'ready', photo_index_status: 'done', thumbnail_url: `/api/fs/photos/assets/${id}/thumbnail?v=1` });
const photos = [photoAsset(1, 10), photoAsset(2, 11), photoAsset(3, 12)];
const person = (id, name, face, count) => ({ id, display_name: name, is_unnamed: false, aliases: [], primary_cluster_id: null, representative_face_id: face, cluster_ids: [], cluster_keys: [], asset_count: count, face_count: count });
const people = [person(1, 'Alice', 101, 2), person(2, 'Bob', 102, 1)];
const photoRoutes = async (url, request) => {
  const p = url.pathname; let m;
  if (!p.startsWith('/api/fs/photos')) return undefined;
  const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
  if (p === '/api/fs/photos/people') return json(people);
  if (p === '/api/fs/photos/face-clusters') return json({ clusters: [], has_more: false });
  if (p === '/api/fs/photos/person-groups') return json([]);
  if (p === '/api/fs/photos/similarity/groups') return json({ groups: [], has_more: false });
  if (p === '/api/fs/photos/cameras') return json([]);
  if (p === '/api/fs/photos/summary') return json({ asset_count: photos.length });
  if (p === '/api/fs/photos/search') return json({ assets: photos, has_more: false, next_offset: photos.length });
  if (p === '/api/fs/photos/assets' && request.method === 'POST') return json({ assets: photos, has_more: false });
  if (p === '/api/fs/photos/events') return 'hold';
  if (p === '/api/fs/photos/places') return json({ places: [], geo_asset_total: 3, pending_geocode: 0, geo_assets: [
    { id: 1, lat: 35.681, lon: 139.767, media_type: 'image', captured_at: '2026-09-10T10:00:00Z', place_label: '東京', thumbnail_url: '/api/fs/photos/assets/1/thumbnail?v=1' },
    { id: 2, lat: 35.682, lon: 139.768, media_type: 'image', captured_at: '2026-09-11T10:00:00Z', place_label: '東京', thumbnail_url: '/api/fs/photos/assets/2/thumbnail?v=1' },
    { id: 3, lat: 34.702, lon: 135.495, media_type: 'image', captured_at: '2026-09-12T10:00:00Z', place_label: '大阪', thumbnail_url: '/api/fs/photos/assets/3/thumbnail?v=1' },
  ] });
  if ((m = p.match(/^\/api\/fs\/photos\/assets\/(\d+)\/thumbnail$/))) return { body: readFileSync(S(`face${(Number(m[1]) % 3) + 1}.png`)), contentType: 'image/png' };
  if ((m = p.match(/^\/api\/fs\/photos\/faces\/(\d+)\/thumbnail$/))) return { body: readFileSync(S(`face${(Number(m[1]) % 3) + 1}.png`)), contentType: 'image/png' };
  if ((m = p.match(/^\/api\/fs\/photos\/assets\/(\d+)$/))) { const a = photos.find((x) => x.id === Number(m[1])); return a ? json({ asset: a, faces: [] }) : json({ error: 'nf' }, 404); }
  return json({ error: 'not_found' }, 404);
};

const SCENARIOS = {
  explorer: { path: '/', ready: `!!(${byText('notes.md')})` },
  'explorer-mobile': { path: '/', mobile: true, ready: `!!(${byText('notes.md')})` },
  markdown: { path: '/', act: async (cdp) => {
    await openPreview('notes.md', `!!document.querySelector('.full-preview-card .monaco-editor')`)(cdp);
    await click(cdp, `[...document.querySelectorAll('.full-preview-card button')].find((b) => b.textContent.trim() === '分割')`);
    if (!(await waitFor(cdp, `!!document.querySelector('.full-preview-card .katex')`, 30000))) throw new Error('no katex');
  } },
  code: { path: '/', act: openPreview('main.ts', `!!document.querySelector('.full-preview-card .monaco-editor, .full-preview-card .vw-code, .full-preview-card pre')`) },
  excalidraw: { path: '/', act: openPreview('drawing.excalidraw', `!!document.querySelector('.full-preview-card .excalidraw')`) },
  x3d: { path: '/', act: openPreview('scene.x3d', `!!document.querySelector('.full-preview-card iframe')`) },
  dicom: { path: '/', act: openPreview('scan.dcm', `!!document.querySelector('.full-preview-card canvas')`) },
  image: { path: '/', act: openPreview('photo.png', `!!document.querySelector('.full-preview-card img')`) },
  audio: { path: '/', act: openPreview('tone.mp3', `!!document.querySelector('.full-preview-card audio, .full-preview-card canvas')`) },
  score: { path: '/', act: openPreview('score.musicxml', `!!document.querySelector('.full-preview-card svg')`) },
  photos: { path: '/photos', shell: { photo_explorer_enabled: true }, routes: photoRoutes, ready: `document.querySelectorAll('[data-photo-gallery-item]').length >= 3` },
  people: { path: '/photos', shell: { photo_explorer_enabled: true }, routes: photoRoutes, ready: `document.querySelectorAll('[data-photo-gallery-item]').length >= 3`,
    act: async (cdp) => { await click(cdp, `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '人物')`); await waitFor(cdp, `document.querySelectorAll('button[data-people-drop-kind=person]').length >= 2`, 15000); } },
  places: { path: '/photos', shell: { photo_explorer_enabled: true }, routes: photoRoutes, ready: `document.querySelectorAll('[data-photo-gallery-item]').length >= 3`,
    act: async (cdp) => { await click(cdp, `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '場所')`); await waitFor(cdp, `!!document.querySelector('.leaflet-container')`, 15000); } },
  dashboard: { path: '/dashboard', user: { is_admin: true }, shell: dashboardShell, routes: dashboardRoutes },
  settings: { path: '/settings', user: { is_admin: true } },
  logs: { path: '/logs', user: { is_admin: true } },
  ...adminScenarios,
  ...chatScenarios,
  ...photoScenarios,
  ...explorerScenarios,
  ...miscScenarios,
  ...viewerScenariosA,
  ...viewerScenariosB,
  ...viewerScenariosC,
};

if (label === '--list') {
  console.log(Object.keys(SCENARIOS).join('\n'));
  process.exit(0);
}
// VIEW=820x1180: the scenes at another size (a touch screen under 1200px), for
// the widths between the phone (*-mobile) and the desktop.
const view = process.env.VIEW?.split('x').map(Number);
const themes = (process.env.THEMES || 'dark,light').split(',');
mkdirSync(OUT, { recursive: true });
const names = only.length ? only : Object.keys(SCENARIOS);
const summary = {};
for (const name of names) {
  const sc = SCENARIOS[name];
  if (!sc) {
    summary[name] = { error: 'no such scenario' };
    console.log(`${name}: ERROR no such scenario (node e2e/screens.mjs --list)`);
    continue;
  }
  for (const theme of themes) for (let attempt = 1; attempt <= 2; attempt++) {
    const cdp = await launch({ dir: OUT, mobile: !!sc.mobile, width: 1440, height: 1000 });
    try {
      if (view) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: view[0], height: view[1], deviceScaleFactor: 1, mobile: view[0] < 1200 });
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: view[0] < 1200, maxTouchPoints: 5 });
      }
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `${FREEZE}\ntry { localStorage.setItem('rag-theme', ${JSON.stringify(theme)}); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      if (sc.init) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: sc.init });
      await mockApi(cdp, { inodesByParent: sc.inodesByParent || { 1: rootFiles }, archives: sc.archives || {}, appRoutes: sc.appRoutes || (() => undefined), shell: sc.shell || {}, user: sc.user || {}, routes: sc.routes || (() => undefined) });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      await sleep(2500);
      if (sc.ready && !(await waitFor(cdp, sc.ready, 40000))) throw new Error('not ready: ' + sc.ready);
      if (sc.act) await sc.act(cdp);
      // settle: DOM stops growing, transitions finish
      let last = -1;
      for (let i = 0; i < 30; i++) { const n = await evaluate(cdp, 'document.querySelectorAll("*").length'); if (n === last) break; last = n; await sleep(700); }
      await sleep(1500);
      const json = await evaluate(cdp, CAPTURE);
      writeFileSync(join(OUT, `${name}.${theme}.json`), json);
      await shot(cdp, `${name}.${theme}`);
      const d = JSON.parse(json);
      const design = report(JSON.parse(await evaluate(cdp, MEASURE)));
      summary[`${name}.${theme}`] = { elements: d.els.length, theme: d.theme, design, errors: cdp.errors().slice(0, 3) };
      console.log(`${name}.${theme}: ${d.els.length} elements (theme ${d.theme})${attempt > 1 ? ' (retry)' : ''}`);
      for (const line of design) console.log(`    ${line}`);
      cdp.close();
      break;
    } catch (e) {
      summary[`${name}.${theme}`] = { error: String(e).slice(0, 300), errors: cdp.errors().slice(0, 3) };
      console.log(`${name}.${theme}: ERROR ${String(e).slice(0, 200)}`);
      try { await shot(cdp, `${name}.${theme}.error`); } catch { /* */ }
      cdp.close();
    }
  }
}
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));

