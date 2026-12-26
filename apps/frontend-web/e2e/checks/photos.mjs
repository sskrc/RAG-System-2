// node e2e/checks/photos.mjs <label> [test ...]
// Behaviour checks for the photos view on the mocked API (no screenshots of
// record: a PNG only when a check fails). APP must serve a build.
// Each test returns { ok, detail }; the run prints one line per test and
// writes out/<label>/photos.json.
import { launch, mockApi, evaluate, waitFor, sleep, click, byText, join, writeFileSync, mkdirSync, shot } from '../lib.mjs';
import { makeRoutes } from '../scenarios/photos.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const [, , label = 'photos', ...only] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';
const SHELL = { photo_explorer_enabled: true };

const tiles = (n) => `document.querySelectorAll('[data-photo-gallery-item]').length >= ${n}`;
const tile = (id) => `document.querySelector('[data-photo-gallery-item="${id}"][data-file-id]')`;
const tabBtn = (label) => `document.querySelector('.photo-tab[aria-label=${JSON.stringify(label)}]')`;
const key = async (cdp, k, code = k, vk = 0) => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
};
const ESC = (cdp) => key(cdp, 'Escape', 'Escape', 27);
const RIGHT = (cdp) => key(cdp, 'ArrowRight', 'ArrowRight', 39);
const url = (cdp) => evaluate(cdp, 'location.pathname + location.search');
const mouse = (cdp, type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, ...extra });
const center = (cdp, expr) => evaluate(cdp, `(() => { const el = (${expr}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);

const sse = (events) => ({ status: 200, contentType: 'text/event-stream', body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') });

/**
 * A route wrapper around the photo mocks.
 * - `events`: what the event stream sends once `release()` is called. Until
 *   then (and after) every connection gets an empty stream, which ends at once:
 *   the view reconnects every 1.5 s, and the first connection after the
 *   release carries the events.
 * - `override(url, request, body)`: answered before the mocks.
 * - counts requests by "METHOD path".
 */
const harness = ({ events = [], override = () => undefined, routeOpts = {} } = {}) => {
  const base = makeRoutes(routeOpts);
  const state = { released: false, sent: false, eventConnections: 0, counts: {} };
  const routes = async (u, request, body) => {
    const k = `${request.method} ${u.pathname}`;
    state.counts[k] = (state.counts[k] || 0) + 1;
    if (u.pathname === '/api/fs/photos/events') {
      state.eventConnections += 1;
      if (state.released && !state.sent) { state.sent = true; return sse(events); }
      return sse([]);
    }
    const r = await override(u, request, body, state);
    if (r !== undefined) return r;
    return base(u, request, body);
  };
  return { routes, state, release: () => { state.released = true; } };
};

const open = async (h, { path = '/photos', mobile = false } = {}) => {
  const cdp = await launch({ dir: OUT, mobile, width: 1440, height: 1000 });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
  await mockApi(cdp, { shell: SHELL, routes: h.routes });
  await cdp.send('Page.navigate', { url: APP + path });
  await sleep(2000);
  return cdp;
};

const asset = (id, o = {}) => ({ id, file_uuid: `00000000-0000-4000-8000-0000000006${String(id).padStart(2, '0')}`, ino: 600 + id, virtual_path: `/写真/2026/IMG_${String(id).padStart(4, '0')}.jpg`, filename: `IMG_${String(id).padStart(4, '0')}.jpg`, media_type: 'image', mime: 'image/jpeg', extension: 'jpg', size: 1000, width: 4000, height: 3000, derivative_status: 'ready', photo_index_status: 'done', thumbnail_url: `/api/fs/photos/assets/${id}/thumbnail?v=1`, ...o });

const TESTS = {
  // A photo deleted elsewhere leaves the timeline; the stream survives an empty answer (reconnects).
  'sse-delete': async () => {
    const h = harness({
      events: [{ type: 'asset_deleted', asset_id: 2, ino: 602, file_uuid: 'x', virtual_path: '/x', media_type: 'image' }],
      override: (u, r, body, state) => {
        // After the event, the server no longer has photo 2.
        if (state.sent && u.pathname === '/api/fs/photos/search') {
          return makeRoutes()(u, r, body).then((res) => { const d = JSON.parse(res.body); d.assets = d.assets.filter((a) => a.id !== 2); return { ...res, body: JSON.stringify(d) }; });
        }
        return undefined;
      },
    });
    const cdp = await open(h);
    try {
      if (!(await waitFor(cdp, tiles(12), 30000))) return { ok: false, detail: 'timeline not ready' };
      const before = await evaluate(cdp, `!!${tile(2)}`);
      h.release();
      const gone = await waitFor(cdp, `!${tile(2)}`, 15000);
      return { ok: before && gone, detail: { before, gone, connections: h.state.eventConnections } };
    } finally { cdp.close(); }
  },

  // A photo changed elsewhere shows its new name, from the event or from the list read again: every
  // connection of this harness ends at once, and the view reads the list again after each reopening
  // (usePhotoEventStream.ts), so the server's list has the new name too. The patch in place is
  // photoGallery.test.ts's to check (upsertPhotoAsset).
  'sse-change': async () => {
    const renamed1 = { filename: 'RENAMED.jpg', captured_at: '2026-10-12T00:15:00Z' };
    const h = harness({
      events: [{ type: 'asset_changed', asset_id: 1, ino: 601, file_uuid: 'x', virtual_path: '/x', media_type: 'image', status: 'ready', reason: 'renamed' }],
      override: (u, r, body, state) => {
        if (!state.sent) return undefined;
        if (u.pathname === '/api/fs/photos/assets/1') return { status: 200, body: JSON.stringify({ asset: asset(1, renamed1), faces: [] }) };
        if (u.pathname === '/api/fs/photos/search') {
          return makeRoutes()(u, r, body).then((res) => { const d = JSON.parse(res.body); d.assets = d.assets.map((a) => (a.id === 1 ? { ...a, ...renamed1 } : a)); return { ...res, body: JSON.stringify(d) }; });
        }
        return undefined;
      },
    });
    const cdp = await open(h);
    try {
      if (!(await waitFor(cdp, tiles(12), 30000))) return { ok: false, detail: 'timeline not ready' };
      h.release();
      const renamed = await waitFor(cdp, `${tile(1)}?.getAttribute('aria-label') === 'RENAMED.jpg'`, 15000);
      return { ok: renamed, detail: { renamed, detailReads: h.state.counts['GET /api/fs/photos/assets/1'] || 0 } };
    } finally { cdp.close(); }
  },

  // Opening a photo puts it in the URL; → steps; Escape closes it and takes the URL back.
  'lightbox': async () => {
    const h = harness();
    const cdp = await open(h);
    try {
      if (!(await waitFor(cdp, tiles(12), 30000))) return { ok: false, detail: 'timeline not ready' };
      await click(cdp, tile(1));
      const opened = await waitFor(cdp, `!!document.querySelector('.full-preview-card')`, 15000);
      const u1 = await url(cdp);
      await sleep(800);
      await RIGHT(cdp);
      await sleep(1500);
      const u2 = await url(cdp);
      await ESC(cdp);
      const closed = await waitFor(cdp, `!document.querySelector('.full-preview-card')`, 10000);
      await sleep(500);
      const u3 = await url(cdp);
      const ok = opened && /photo=1$/.test(u1) && /photo=\d+$/.test(u2) && u2 !== u1 && closed && !/photo=/.test(u3);
      return { ok, detail: { opened, u1, u2, closed, u3 } };
    } finally { cdp.close(); }
  },

  // A person opens on its own page (in the URL); Back returns to the people grid.
  'person-back': async () => {
    const h = harness();
    const cdp = await open(h);
    try {
      if (!(await waitFor(cdp, tiles(12), 30000))) return { ok: false, detail: 'timeline not ready' };
      await click(cdp, tabBtn('人物'));
      if (!(await waitFor(cdp, `!!document.querySelector('.people-grid-frame button[data-people-drop-kind=person][aria-label="Dave"]')`, 15000))) return { ok: false, detail: 'people grid' };
      await sleep(1000);
      await click(cdp, `document.querySelector('.people-grid-frame button[data-people-drop-kind=person][aria-label="Dave"]')`);
      const page = await waitFor(cdp, `!!document.querySelector('input.glass-input') && !document.querySelector('.people-grid-frame')`, 15000);
      const u1 = await url(cdp);
      const value = await evaluate(cdp, `document.querySelector('input.glass-input')?.value`);
      await evaluate(cdp, 'history.back(), 1');
      const back = await waitFor(cdp, `!!document.querySelector('.people-grid-frame')`, 15000);
      await sleep(500);
      const u2 = await url(cdp);
      const ok = page && /person=5/.test(u1) && value === 'Dave' && back && !/person=/.test(u2);
      return { ok, detail: { page, u1, value, back, u2 } };
    } finally { cdp.close(); }
  },

  // Typing a name is not overwritten when the people are read again (they were, on every reload).
  'draft-keep': async () => {
    const h = harness({ events: [{ type: 'people_changed', person_ids: [2], cluster_ids: [], reason: 'merged' }] });
    const cdp = await open(h, { path: '/photos?person=2' });
    try {
      if (!(await waitFor(cdp, `document.querySelector('input.glass-input')?.value === 'Bob'`, 30000))) return { ok: false, detail: 'person page' };
      await click(cdp, `document.querySelector('input.glass-input')`);
      await cdp.send('Input.insertText', { text: ' Smith' });
      const peopleReads = h.state.counts['GET /api/fs/photos/people'] || 0;
      h.release();
      const reread = await waitFor(cdp, `true`, 100) && (await (async () => { for (let i = 0; i < 40; i++) { if ((h.state.counts['GET /api/fs/photos/people'] || 0) > peopleReads) return true; await sleep(250); } return false; })());
      await sleep(1000);
      const value = await evaluate(cdp, `document.querySelector('input.glass-input')?.value`);
      return { ok: reread && value === 'Bob Smith', detail: { reread, value } };
    } finally { cdp.close(); }
  },

  // A person opened from the search comes back to the same results at once (PA-279). They are read
  // again behind the screen: with a person open the server leaves out the other photos' changes
  // (live-sync-photos-2026-12-15.md P2). So what must stay is every row loaded so far, over several
  // pages (one page only came back), and the query.
  'search-back': async () => {
    const PAGE = 4;
    const h = harness({
      override: async (u, r, body) => {
        if (u.pathname !== '/api/fs/photos/search') return undefined;
        const res = await makeRoutes()(u, r, body);
        const d = JSON.parse(res.body);
        const offset = Number(JSON.parse(r.postData || '{}').offset) || 0;
        const all = Array.from({ length: 12 }, (_, i) => asset(i + 1));
        d.assets = all.slice(offset, offset + PAGE);
        d.next_offset = Math.min(all.length, offset + PAGE);
        d.has_more = d.next_offset < all.length;
        return { ...res, body: JSON.stringify(d) };
      },
    });
    const cdp = await open(h);
    try {
      if (!(await waitFor(cdp, tiles(12), 30000))) return { ok: false, detail: 'timeline not ready' };
      await click(cdp, tabBtn('検索'));
      await waitFor(cdp, `!!document.querySelector('.photo-filter-grid input')`, 15000);
      await click(cdp, `document.querySelector('.photo-filter-grid input')`);
      await cdp.send('Input.insertText', { text: 'beach' });
      if (!(await waitFor(cdp, `!!document.querySelector('[class*=candidateTile]')`, 15000))) return { ok: false, detail: 'no candidates' };
      const count = `document.querySelectorAll('[data-photo-gallery-item]').length`;
      await waitFor(cdp, `${count} >= 12`, 8000);
      const found = await evaluate(cdp, count);
      await click(cdp, `document.querySelector('[class*=candidateTile]')`);
      const page = await waitFor(cdp, `!!document.querySelector('input.glass-input')`, 15000);
      await sleep(800);
      const before = h.state.counts['POST /api/fs/photos/search'] || 0;
      await evaluate(cdp, 'history.back(), 1');
      const back = await waitFor(cdp, `!!document.querySelector('[class*=candidateTile]')`, 15000);
      const shown = await evaluate(cdp, count);
      // The fewest rows at any moment: a list cut to its first page grows again as its end comes into view.
      await evaluate(cdp, `(() => { window.fewest = ${count}; const look = () => { window.fewest = Math.min(window.fewest, ${count}); requestAnimationFrame(look); }; look(); return 1; })()`);
      await sleep(1500);
      const fewest = await evaluate(cdp, 'window.fewest');
      const kept = await evaluate(cdp, count);
      const reads = (h.state.counts['POST /api/fs/photos/search'] || 0) - before;
      const query = await evaluate(cdp, `document.querySelector('.photo-filter-grid input')?.value`);
      return { ok: page && back && found === 12 && shown === found && fewest === found && kept === found && query === 'beach', detail: { page, back, found, shown, fewest, kept, reads, query } };
    } finally { cdp.close(); }
  },

  // Dropping one person on another makes a folder of the two and opens it.
  'people-drop': async () => {
    const h = harness();
    const cdp = await open(h);
    try {
      if (!(await waitFor(cdp, tiles(12), 30000))) return { ok: false, detail: 'timeline not ready' };
      await click(cdp, tabBtn('人物'));
      const cl = `document.querySelector('.people-grid-frame button[data-people-drop-kind=cluster][data-people-drop-id="12"]')`;
      const dave = `document.querySelector('.people-grid-frame button[data-people-drop-kind=person][aria-label="Dave"]')`;
      if (!(await waitFor(cdp, `!!(${cl}) && !!(${dave})`, 15000))) return { ok: false, detail: 'tiles' };
      await sleep(800);
      const a = await center(cdp, cl); const b = await center(cdp, dave);
      await mouse(cdp, 'mouseMoved', a.x, a.y);
      await mouse(cdp, 'mousePressed', a.x, a.y, { button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 12; i++) { await sleep(30); await mouse(cdp, 'mouseMoved', a.x + ((b.x - a.x) * i) / 12, a.y + ((b.y - a.y) * i) / 12, { button: 'left', buttons: 1 }); }
      const ghost = await evaluate(cdp, `!!document.querySelector('.people-drag-ghost')`);
      await mouse(cdp, 'mouseReleased', b.x, b.y, { button: 'left', buttons: 1, clickCount: 1 });
      const folder = await waitFor(cdp, `document.querySelector('[role=dialog][aria-modal=true]')?.getAttribute('aria-label') === '新しいグループ'`, 15000);
      const created = h.state.counts['POST /api/fs/photos/person-groups'] || 0;
      const materialized = h.state.counts['POST /api/fs/photos/people'] || 0;
      // Escape closes the innermost thing open: the delete question, then the
      // rename, then the folder (and takes its history entry back).
      await sleep(500);
      const inFolder = (label) => `document.querySelector('[role=dialog][aria-label="新しいグループ"] button[aria-label="${label}"]')`;
      await click(cdp, inFolder('削除'));
      const asked = await waitFor(cdp, `!!document.querySelector('[role=alertdialog]')`, 5000);
      await sleep(300);
      await ESC(cdp);
      const askGone = await waitFor(cdp, `!document.querySelector('[role=alertdialog]')`, 5000);
      await click(cdp, inFolder('名前変更'));
      const renaming = await waitFor(cdp, `!!document.querySelector('[role=dialog][aria-label="新しいグループ"] input')`, 5000);
      await sleep(300);
      await ESC(cdp);
      const renameGone = await waitFor(cdp, `!document.querySelector('[role=dialog][aria-label="新しいグループ"] input')`, 5000);
      const folderStays = await evaluate(cdp, `!!document.querySelector('[role=dialog][aria-label="新しいグループ"]')`);
      await sleep(300);
      await ESC(cdp);
      const closed = await waitFor(cdp, `!document.querySelector('[role=dialog][aria-modal=true]')`, 10000);
      return {
        ok: ghost && folder && created === 1 && materialized === 1 && asked && askGone && renaming && renameGone && folderStays && closed,
        detail: { ghost, folder, created, materialized, asked, askGone, renaming, renameGone, folderStays, closed },
      };
    } finally { cdp.close(); }
  },

  // A touch long-press drags; while it does, the page does not scroll under the finger.
  'people-touch-drag': async () => {
    const h = harness();
    const cdp = await open(h, { mobile: true });
    try {
      if (!(await waitFor(cdp, tiles(12), 30000))) return { ok: false, detail: 'timeline not ready' };
      await click(cdp, tabBtn('人物'));
      const dave = `document.querySelector('.people-grid-frame button[data-people-drop-kind=person][aria-label="Dave"]')`;
      if (!(await waitFor(cdp, `!!(${dave})`, 15000))) return { ok: false, detail: 'tiles' };
      await sleep(800);
      const a = await center(cdp, dave);
      const scrollBefore = await evaluate(cdp, `document.querySelector('main.photo-gallery-scroll')?.scrollTop ?? -1`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y }] });
      await sleep(450);
      const ghostShown = await evaluate(cdp, `!!document.querySelector('.people-drag-ghost')`);
      for (let i = 1; i <= 10; i++) { await sleep(40); await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x, y: a.y - i * 25 }] }); }
      const ghostMoved = await evaluate(cdp, `(() => { const g = document.querySelector('.people-drag-ghost'); return g ? Math.round(parseFloat(g.style.top)) : null; })()`);
      const scrollAfter = await evaluate(cdp, `document.querySelector('main.photo-gallery-scroll')?.scrollTop ?? -1`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(500);
      const ghostGone = await evaluate(cdp, `!document.querySelector('.people-drag-ghost')`);
      const ok = ghostShown && ghostMoved !== null && Math.abs(ghostMoved - (a.y - 250)) < 30 && scrollAfter === scrollBefore && ghostGone;
      return { ok, detail: { ghostShown, ghostMoved, expectedTop: Math.round(a.y - 250), scrollBefore, scrollAfter, ghostGone } };
    } finally { cdp.close(); }
  },

  // An error in an open folder shows inside the folder, not only under its backdrop.
  'folder-error': async () => {
    const h = harness({ override: (u, r) => (u.pathname === '/api/fs/photos/person-groups/1' && r.method === 'DELETE' ? { status: 500, body: JSON.stringify({ error: 'internal', message: 'database is locked' }) } : undefined) });
    const cdp = await open(h);
    try {
      if (!(await waitFor(cdp, tiles(12), 30000))) return { ok: false, detail: 'timeline not ready' };
      await click(cdp, tabBtn('人物'));
      await waitFor(cdp, `!!document.querySelector('button[aria-label="「家族」を開く"]')`, 15000);
      await click(cdp, `document.querySelector('button[aria-label="「家族」を開く"]')`);
      await waitFor(cdp, `!!document.querySelector('[role=dialog] button[aria-label="削除"]')`, 10000);
      await sleep(400);
      await click(cdp, `document.querySelector('[role=dialog] button[aria-label="削除"]')`);
      await waitFor(cdp, `!!document.querySelector('[role=alertdialog]')`, 10000);
      await sleep(400);
      await click(cdp, `[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.textContent.includes('削除'))`);
      const shown = await waitFor(cdp, `!!document.querySelector('[role=dialog] [role=alert]') && document.querySelector('[role=dialog] [role=alert]').textContent.includes('database is locked')`, 10000);
      return { ok: shown, detail: { shown } };
    } finally { cdp.close(); }
  },
};

const results = {};
for (const name of only.length ? only : Object.keys(TESTS)) {
  let r;
  try { r = await TESTS[name](); } catch (e) { r = { ok: false, detail: String(e).slice(0, 300) }; }
  results[name] = r;
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(r.detail)}`);
}
writeFileSync(join(OUT, 'photos.json'), JSON.stringify(results, null, 1));
process.exit(Object.values(results).every((r) => r.ok) ? 0 : 1);
