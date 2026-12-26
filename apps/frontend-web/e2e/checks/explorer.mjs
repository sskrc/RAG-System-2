// node e2e/checks/explorer.mjs <label> [test ...]
// Behaviour checks for the file explorer on the mocked API (APP serves a build).
import { launch, mockApi, makeInodes, evaluate, waitFor, sleep, click, dblclick, byText, join, writeFileSync, mkdirSync } from '../lib.mjs';
import { miscScenarios } from '../scenarios/misc.mjs';

const HERE = new URL('..', import.meta.url).pathname;
const S = (f) => join(HERE, 'samples', f);
const [, , label = 'explorer', ...only] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';

const root = makeInodes([
  { id: 100, name: 'Documents', kind: 'Directory', mime: 'inode/directory' },
  { id: 101, name: 'alpha.txt', body: 'alpha\n', mime: 'text/plain' },
  { id: 102, name: 'beta.txt', body: 'beta beta\n', mime: 'text/plain' },
  { id: 103, name: 'gamma.png', path: S('photo-a.png'), mime: 'image/png' },
  { id: 104, name: 'delta.md', body: '# delta\n', mime: 'text/markdown' },
]);
const docs = makeInodes([
  { id: 200, name: 'inner.txt', body: 'inner\n', mime: 'text/plain' },
  { id: 201, name: 'sub', kind: 'Directory', mime: 'inode/directory' },
], { parent: 100 });
const UUID = (id) => `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;

const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const key = async (cdp, k, code, vk, modifiers = 0, text) => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  if (text) await cdp.send('Input.dispatchKeyEvent', { type: 'char', text, key: k, code, modifiers });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
const K = {
  down: (cdp, m = 0) => key(cdp, 'ArrowDown', 'ArrowDown', 40, m),
  up: (cdp, m = 0) => key(cdp, 'ArrowUp', 'ArrowUp', 38, m),
  right: (cdp, m = 0) => key(cdp, 'ArrowRight', 'ArrowRight', 39, m),
  home: (cdp, m = 0) => key(cdp, 'Home', 'Home', 36, m),
  end: (cdp, m = 0) => key(cdp, 'End', 'End', 35, m),
  enter: (cdp, m = 0) => key(cdp, 'Enter', 'Enter', 13, m),
  esc: (cdp) => key(cdp, 'Escape', 'Escape', 27),
  del: (cdp, m = 0) => key(cdp, 'Delete', 'Delete', 46, m),
  ctrl: (cdp, letter) => key(cdp, letter, `Key${letter.toUpperCase()}`, letter.toUpperCase().charCodeAt(0), 2),
};
const SHIFT = 8; const CTRL = 2;

/** Names of the rows in screen order, and which are selected. */
const rows = `[...document.querySelectorAll('[role=listbox] [data-file-id]')].map((e) => e.querySelector('.file-name, [class*=name]')?.textContent?.trim() || e.textContent.trim())`;
const selectedIds = `[...document.querySelectorAll('[role=listbox] [data-file-id][aria-selected=true]')].map((e) => Number(e.dataset.fileId)).sort((a, b) => a - b)`;
const rowOf = (id) => `document.querySelector('[role=listbox] [data-file-id="${id}"]')`;
const query = `Object.fromEntries(new URL(location.href).searchParams)`;
const previewOpen = `!!document.querySelector('.full-preview-card')`;
const previewTitle = `[...document.querySelectorAll('.full-preview-card .full-preview-title')].map((e) => e.textContent).pop() || null`;
const sidebarOpen = `!!document.querySelector('.sidebar-info')`;

/** Fake the fs-events EventSource: window.__fsEmit(event) delivers to the explorer. */
const FAKE_FS_EVENTS = `(() => {
  const Real = window.EventSource;
  window.__fsSources = [];
  window.__fsEmit = (event) => { for (const s of window.__fsSources) if (!s.closed && s.onmessage) s.onmessage({ data: JSON.stringify(event) }); };
  window.EventSource = function (url, init) {
    if (String(url).includes('/fs/events')) {
      const s = { url: String(url), closed: false, onmessage: null, onerror: null, close() { this.closed = true; }, addEventListener() {}, removeEventListener() {} };
      window.__fsSources.push(s);
      return s;
    }
    return new Real(url, init);
  };
  window.EventSource.CONNECTING = 0; window.EventSource.OPEN = 1; window.EventSource.CLOSED = 2;
})();`;

const harness = (extra = () => undefined) => {
  const calls = [];
  const routes = async (url, request) => {
    const k = `${request.method} ${url.pathname}`;
    if (request.method !== 'GET') calls.push({ k, body: request.postData || '' });
    const r = await extra(url, request);
    if (r !== undefined) return r;
    if (/\/photos\/assets\/by-file\//.test(url.pathname)) return json({ error: 'not_found' }, 404);
    if (/\/metadata\/ocr$/.test(url.pathname)) return { status: 204, body: '' };
    if (url.pathname === '/api/fs/files/batch-move' || url.pathname === '/api/fs/files/batch-copy') return json({ ok: true, results: [] });
    return undefined;
  };
  return { routes, calls };
};

const open = async (h, { path = '/', mobile = false, inodes = { 1: root, 100: docs } } = {}) => {
  const cdp = await launch({ dir: OUT, mobile, width: mobile ? 390 : 1440, height: mobile ? 844 : 1000 });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}\n${FAKE_FS_EVENTS}` });
  await mockApi(cdp, { inodesByParent: inodes, routes: h.routes });
  await cdp.send('Page.navigate', { url: APP + path });
  await sleep(1500);
  return cdp;
};
const ready = async (cdp, name = 'alpha.txt') => {
  if (!(await waitFor(cdp, `!!(${byText(name)})`, 30000))) throw new Error(`list not ready (${name})`);
  await sleep(500);
};
const focusList = (cdp) => evaluate(cdp, `(document.querySelector('[role=group][tabindex="0"]')?.focus(), true)`);

const TESTS = {
  // Click selects at once; the details open after the double-click window; double-click opens the preview and the URL says so; Escape closes it and the URL goes back.
  'click-and-preview': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      await click(cdp, rowOf(101));
      const selected = await evaluate(cdp, selectedIds);
      const sidebarEarly = await evaluate(cdp, sidebarOpen);
      await sleep(700);
      const sidebarLater = await evaluate(cdp, sidebarOpen);
      const urlAfterClick = await evaluate(cdp, query);
      await dblclick(cdp, rowOf(102));
      const opened = await waitFor(cdp, previewOpen, 10000);
      await sleep(800);
      const urlOpen = await evaluate(cdp, query);
      await K.esc(cdp);
      const closed = await waitFor(cdp, `!${previewOpen}`, 8000);
      await sleep(500);
      const urlClosed = await evaluate(cdp, query);
      const ok = selected.join() === '101' && !sidebarEarly && sidebarLater && urlAfterClick.file === UUID(101)
        && opened && urlOpen.file === UUID(102) && urlOpen.preview === '1' && closed && !urlClosed.preview && urlClosed.file === UUID(102);
      return { ok, detail: { selected, sidebarEarly, sidebarLater, urlAfterClick, opened, urlOpen, closed, urlClosed } };
    } finally { cdp.close(); }
  },

  // With the details panel open, a click on another row changes what it shows at once, as an arrow does: the same panel stays, never closing for the double-click window.
  // The grid shows no panel: a click, Alt+Enter or a multi-selection there leave the tiles as wide as they were.
  'sidebar-switch': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      await click(cdp, rowOf(101));
      const opened = await waitFor(cdp, `${sidebarOpen} && document.querySelector('.sidebar-info').textContent.includes('alpha.txt')`, 3000);
      await sleep(800);
      // Every frame: the panel is the same element and fully shown. A panel that
      // slides out and back in is the same element too (framer-motion re-enters
      // an exiting child), so its opacity is what tells.
      await evaluate(cdp, `(() => {
        const aside = document.querySelector('.sidebar-info');
        window.__asideKept = true;
        const sample = () => {
          const now = document.querySelector('.sidebar-info');
          if (now !== aside || Number(getComputedStyle(aside).opacity) < 0.99) window.__asideKept = false;
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        return true;
      })()`);
      await click(cdp, rowOf(102));
      const switched = await waitFor(cdp, `document.querySelector('.sidebar-info')?.textContent.includes('beta.txt')`, 250);
      await sleep(700);
      const kept = await evaluate(cdp, 'window.__asideKept');

      await click(cdp, `document.querySelector('svg.lucide-layout-grid')?.closest('button, div')`);
      const grid = await waitFor(cdp, `!!document.querySelector('.file-grid')`, 3000);
      await sleep(700);
      const gridHidden = !(await evaluate(cdp, sidebarOpen));
      await click(cdp, rowOf(103));
      await sleep(700);
      const gridClick = !(await evaluate(cdp, sidebarOpen));
      await focusList(cdp);
      await key(cdp, 'Enter', 'Enter', 13, 1);
      await sleep(500);
      const gridAltEnter = !(await evaluate(cdp, sidebarOpen));
      await click(cdp, rowOf(104), { modifiers: CTRL });
      await sleep(500);
      const gridMulti = !(await evaluate(cdp, sidebarOpen)) && (await evaluate(cdp, selectedIds)).join() === '103,104';
      // Back in the list, the selection made in the grid has its panel.
      await click(cdp, `document.querySelector('svg.lucide-list')?.closest('button, div')`);
      const listAgain = await waitFor(cdp, `!document.querySelector('.file-grid') && ${sidebarOpen}`, 3000);
      const ok = opened && switched && kept && grid && gridHidden && gridClick && gridAltEnter && gridMulti && listAgain;
      return { ok, detail: { opened, switched, kept, grid, gridHidden, gridClick, gridAltEnter, gridMulti, listAgain } };
    } finally { cdp.close(); }
  },

  // Switching between a file whose details overflow the panel and one whose details fit: the panel's body never gives
  // width to a scrollbar (the centred name stays put on every frame), and the overlay thumb stays down -- even under a
  // resting pointer -- until the pointer moves or the body is scrolled.
  'sidebar-scrollbar': async () => {
    const inodes = { 1: makeInodes([
      { id: 101, name: 'alpha.txt', body: 'alpha\n', mime: 'text/plain' },
      { id: 102, name: 'photo.png', path: S('photo-a.png'), mime: 'image/png', rich: {
        ImageWidth: 1024, ImageHeight: 768, Make: 'FUJIFILM', Model: 'X-T5', LensModel: 'XF16-55mmF2.8 R LM WR',
        ExposureTime: '1/250', FNumber: '5.6', ISO: '200', FocalLength: '23.0 mm', GPSLatitude: '35.6812', GPSLongitude: '139.7671',
        Software: 'Digital Camera X-T5 Ver2.10', DateTimeOriginal: '2026:09:21 17:42:10',
      } },
    ]) };
    const cdp = await open(harness(), { inodes }); try {
      await ready(cdp);
      const body = `document.querySelector('.sidebar-info-body')`;
      const shows = (name) => waitFor(cdp, `${body}?.textContent.includes('${name}') && !${body}.textContent.includes('メタデータを読み込み中')`, 5000);
      await click(cdp, rowOf(102));
      await shows('photo.png'); await sleep(800);
      const tall = await evaluate(cdp, `${body}.scrollHeight`);
      await click(cdp, rowOf(101));
      await shows('alpha.txt'); await sleep(800);
      const short = await evaluate(cdp, `${body}.scrollHeight`);
      // A viewport in which the photo's details overflow and the text file's fit.
      const { inner, client } = await evaluate(cdp, `({ inner: innerHeight, client: ${body}.clientHeight })`);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: Math.round(inner + (tall + short) / 2 - client), deviceScaleFactor: 1, mobile: false });
      await sleep(500);
      const fits = await evaluate(cdp, `({ short: ${body}.scrollHeight <= ${body}.clientHeight })`);
      await evaluate(cdp, `(() => {
        window.__lefts = new Set(); window.__gutters = new Set(); window.__thumbSeen = false;
        const sample = () => {
          const b = document.querySelector('.sidebar-info-body');
          const name = document.querySelector('.sidebar-info h4');
          if (b && name) {
            // The text itself, which is centred: the h4 is as wide as the body whatever the body's width.
            const range = document.createRange(); range.selectNodeContents(name);
            window.__lefts.add(Math.round((range.getBoundingClientRect().left + range.getBoundingClientRect().right) / 2 - b.getBoundingClientRect().left));
            window.__gutters.add(b.offsetWidth - b.clientWidth);
          }
          if (document.querySelector('.ui-oscroll-thumb.is-visible') && !window.__thumbSeen) window.__thumbSeen = window.__phase || true;
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        return true;
      })()`);
      // With the pointer on the list.
      await click(cdp, rowOf(102)); await shows('photo.png'); await sleep(500);
      await click(cdp, rowOf(101)); await shows('alpha.txt'); await sleep(500);
      // With the pointer resting on the panel, switching from the keyboard.
      await evaluate(cdp, `(window.__phase = 'hover', true)`);
      const panel = await evaluate(cdp, `(() => { const r = ${body}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 40 }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panel.x, y: panel.y });
      await sleep(300);
      await focusList(cdp);
      await K.down(cdp); await shows('photo.png'); await sleep(500);
      await K.up(cdp); await shows('alpha.txt'); await sleep(500);
      await K.down(cdp); await shows('photo.png'); await sleep(500);
      const sampled = await evaluate(cdp, `({ lefts: [...window.__lefts], gutters: [...window.__gutters], thumbSeen: window.__thumbSeen })`);
      // The pointer moving over the overflowing panel brings the thumb up.
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panel.x + 5, y: panel.y + 5 });
      const thumbOnMove = await waitFor(cdp, `!!document.querySelector('.ui-oscroll-thumb.is-visible')`, 1000);
      const ok = fits.short && tall > short && sampled.lefts.length === 1 && sampled.gutters.join() === '0' && !sampled.thumbSeen && thumbOnMove;
      return { ok, detail: { tall, short, fits, sampled, thumbOnMove } };
    } finally { cdp.close(); }
  },

  // The list's overlay bar, once a scroll brings it up, sits flush against the list's right edge as the native bar did.
  'list-scrollbar-edge': async () => {
    const many = makeInodes(Array.from({ length: 60 }, (_, i) => ({ id: 300 + i, name: `file-${String(i).padStart(2, '0')}.txt`, body: 'x\n', mime: 'text/plain' })));
    const cdp = await open(harness(), { inodes: { 1: many } }); try {
      await ready(cdp, 'file-00.txt');
      const list = `document.querySelector('.ui-list-scroll')`;
      await evaluate(cdp, `(${list}.scrollTop = 200, true)`);
      const shown = await waitFor(cdp, `!!document.querySelector('.ui-oscroll-thumb.is-visible')`, 2000);
      const edges = await evaluate(cdp, `({ list: ${list}.getBoundingClientRect().right, bar: document.querySelector('.ui-oscroll-thumb-bar').getBoundingClientRect().right })`);
      return { ok: shown && Math.abs(edges.list - edges.bar) < 0.5, detail: { shown, edges } };
    } finally { cdp.close(); }
  },

  // Ctrl-click adds and removes, Shift-click takes the range, the sidebar summarises several.
  'multi-select': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      await click(cdp, rowOf(101));
      await click(cdp, rowOf(103), { modifiers: CTRL });
      const two = await evaluate(cdp, selectedIds);
      await click(cdp, rowOf(101), { modifiers: CTRL });
      const one = await evaluate(cdp, selectedIds);
      await sleep(400); // two clicks on one row within 300 ms are a double click, which opens the file
      await click(cdp, rowOf(101));
      await click(cdp, rowOf(104), { modifiers: SHIFT });
      const range = await evaluate(cdp, selectedIds);
      const order = await evaluate(cdp, rows);
      const sidebar = await waitFor(cdp, sidebarOpen, 3000);
      const ok = two.join() === '101,103' && one.join() === '103' && range.length >= 3 && sidebar;
      return { ok, detail: { two, one, range, order, sidebar } };
    } finally { cdp.close(); }
  },

  // Arrow keys move the selection, Shift extends, Home/End jump, Ctrl+A takes all, Delete asks.
  'keyboard': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      await click(cdp, rowOf(101));
      await focusList(cdp);
      await K.down(cdp);
      const afterDown = await evaluate(cdp, selectedIds);
      await K.down(cdp, SHIFT);
      const extended = await evaluate(cdp, selectedIds);
      await K.end(cdp);
      const end = await evaluate(cdp, selectedIds);
      await K.home(cdp);
      const home = await evaluate(cdp, selectedIds);
      await K.ctrl(cdp, 'a');
      const all = await evaluate(cdp, selectedIds);
      await K.del(cdp);
      const asked = await waitFor(cdp, `!!document.querySelector('[role=dialog], [role=alertdialog]')`, 5000);
      await K.esc(cdp);
      await sleep(400);
      const order = await evaluate(cdp, rows);
      const ok = afterDown.length === 1 && afterDown[0] !== 101 && extended.length === 2 && end.length === 1 && home.join() === '100' && all.length === 5 && asked;
      return { ok, detail: { order, afterDown, extended, end, home, all, asked } };
    } finally { cdp.close(); }
  },

  // A folder opens on double-click (URL ?dir=), Back returns to the parent, Forward goes in again; Enter opens a folder from the keyboard.
  'folders-and-history': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      await dblclick(cdp, rowOf(100));
      const inside = await waitFor(cdp, `!!(${byText('inner.txt')})`, 8000);
      const urlInside = await evaluate(cdp, query);
      await evaluate(cdp, '(history.back(), true)');
      const back = await waitFor(cdp, `!!(${byText('alpha.txt')}) && !(${byText('inner.txt')})`, 8000);
      const urlBack = await evaluate(cdp, query);
      await evaluate(cdp, '(history.forward(), true)');
      const forward = await waitFor(cdp, `!!(${byText('inner.txt')})`, 8000);
      await evaluate(cdp, '(history.back(), true)');
      await waitFor(cdp, `!!(${byText('alpha.txt')})`, 8000);
      await sleep(400);
      await click(cdp, rowOf(100));
      await focusList(cdp);
      await K.enter(cdp);
      const enter = await waitFor(cdp, `!!(${byText('inner.txt')})`, 8000);
      const ok = inside && urlInside.dir === UUID(100) && back && !urlBack.dir && forward && enter;
      return { ok, detail: { inside, urlInside, back, urlBack, forward, enter } };
    } finally { cdp.close(); }
  },

  // Links: ?file= selects the file in its folder; &preview=1 opens it; ?dir= opens the folder; Back from a deep link goes to the parent folder.
  'deep-links': async () => {
    const results = {};
    let cdp = await open(harness(), { path: `/?file=${UUID(200)}` }); try {
      await ready(cdp, 'inner.txt');
      await sleep(800);
      results.fileSelected = (await evaluate(cdp, selectedIds)).join() === '200';
      results.fileSidebar = await waitFor(cdp, sidebarOpen, 3000);
      results.crumb = await evaluate(cdp, `document.body.innerText.includes('Documents')`);
      await evaluate(cdp, '(history.back(), true)');
      results.backToRoot = await waitFor(cdp, `!!(${byText('alpha.txt')})`, 8000);
    } finally { cdp.close(); }
    cdp = await open(harness(), { path: `/?file=${UUID(102)}&preview=1` }); try {
      results.previewOpen = await waitFor(cdp, previewOpen, 15000);
      await sleep(800);
      results.previewTitle = await evaluate(cdp, previewTitle);
      await evaluate(cdp, '(history.back(), true)');
      results.previewClosedByBack = await waitFor(cdp, `!${previewOpen}`, 8000);
      results.listAfterBack = await waitFor(cdp, `!!(${byText('alpha.txt')})`, 5000);
    } finally { cdp.close(); }
    cdp = await open(harness(), { path: `/?dir=${UUID(100)}` }); try {
      results.dir = await waitFor(cdp, `!!(${byText('inner.txt')})`, 15000);
      results.dirNothingSelected = (await evaluate(cdp, selectedIds)).length === 0;
    } finally { cdp.close(); }
    const ok = results.fileSelected && results.fileSidebar && results.crumb && results.backToRoot && results.previewOpen
      && results.previewTitle === 'beta.txt' && results.previewClosedByBack && results.listAfterBack && results.dir && results.dirNothingSelected;
    return { ok, detail: results };
  },

  // In the preview, → and ← page through the files (folders skipped), and the URL follows.
  'preview-paging': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      await dblclick(cdp, rowOf(101));
      await waitFor(cdp, previewOpen, 10000);
      await sleep(1000);
      const first = await evaluate(cdp, previewTitle);
      await K.right(cdp);
      await sleep(1500);
      const second = await evaluate(cdp, previewTitle);
      const url = await evaluate(cdp, query);
      await key(cdp, 'ArrowLeft', 'ArrowLeft', 37);
      await sleep(1500);
      const back = await evaluate(cdp, previewTitle);
      const ok = first === 'alpha.txt' && second === 'beta.txt' && url.file === UUID(102) && back === 'alpha.txt';
      return { ok, detail: { first, second, url, back } };
    } finally { cdp.close(); }
  },

  // An fs event removes a row (and its selection); a rename event refreshes the row from the server.
  'live-events': async () => {
    let renamed = false;
    const h = harness(async (url) => {
      if (renamed && url.pathname === '/api/fs/metadata/102') return json({ ...root.find((n) => n.id === 102), __bytes: undefined, __rich: undefined, name: 'beta-renamed.txt' });
      return undefined;
    });
    const cdp = await open(h); try {
      await ready(cdp);
      await click(cdp, rowOf(101));
      await evaluate(cdp, `(window.__fsEmit({ type: 'file_deleted', ino: 101, parent_ino: 1 }), true)`);
      const removed = await waitFor(cdp, `!${rowOf(101)}`, 5000);
      const selectionCleared = (await evaluate(cdp, selectedIds)).length === 0;
      renamed = true;
      await evaluate(cdp, `(window.__fsEmit({ type: 'renamed', ino: 102, parent_ino: 1, old_parent_ino: 1, new_parent_ino: 1 }), true)`);
      const refreshed = await waitFor(cdp, `!!(${byText('beta-renamed.txt')})`, 5000);
      return { ok: removed && selectionCleared && refreshed, detail: { removed, selectionCleared, refreshed } };
    } finally { cdp.close(); }
  },

  // The event stream drops (an HTTP error) and comes back by itself; the folder is read again, since events in between are lost.
  'live-reconnect': async () => {
    let listings = 0;
    const h = harness(async (url) => {
      if (url.pathname === '/api/fs/metadata/1/children/events' || url.pathname === '/api/fs/metadata/1/children') listings += 1;
      return undefined;
    });
    const cdp = await open(h); try {
      await ready(cdp);
      await sleep(500);
      const before = listings;
      const sources = await evaluate(cdp, `window.__fsSources.length`);
      await evaluate(cdp, `(() => { const s = window.__fsSources[window.__fsSources.length - 1]; s.onopen && s.onopen(); s.onerror && s.onerror(new Event('error')); return true; })()`);
      const reconnected = await waitFor(cdp, `window.__fsSources.length > ${sources}`, 8000);
      await evaluate(cdp, `(() => { const s = window.__fsSources[window.__fsSources.length - 1]; s.onopen && s.onopen(); return true; })()`);
      await sleep(1200);
      const reread = listings > before;
      await evaluate(cdp, `(window.__fsEmit({ type: 'file_deleted', ino: 104, parent_ino: 1 }), true)`);
      const stillLive = await waitFor(cdp, `!${rowOf(104)}`, 5000);
      return { ok: reconnected && reread && stillLive, detail: { sources, reconnected, before, after: listings, reread, stillLive } };
    } finally { cdp.close(); }
  },

  // Files dropped from the OS show the overlay, upload into the open folder, and the new file is selected.
  'upload-drop': async () => {
    const h = harness(async (url, request) => {
      if (url.pathname === '/api/fs/fs/upload' && request.method === 'POST') {
        return json({ id: 900, parent_id: 1, name: 'dropped.txt', kind: 'File', size: 5, mtime: '2026-10-01T00:00:00Z', file_uuid: UUID(900), acl: { entries: {}, inherit: true, inherit_owner: true }, owner_uid: 1000, owner_gid: 1000, mode: 0o100644, storage_mode: 'FileSystem', mime: 'text/plain' });
      }
      return undefined;
    });
    const cdp = await open(h); try {
      await ready(cdp);
      const at = await evaluate(cdp, `(() => { const r = document.querySelector('.main-content-area').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height - 40 }; })()`);
      const data = { items: [], files: [join(HERE, 'samples', 'drop', 'dropped.txt')], dragOperationsMask: 1 };
      await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: at.x, y: at.y, data });
      await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: at.x, y: at.y, data });
      const overlay = await waitFor(cdp, `document.body.innerText.includes('ドロップ') || document.body.innerText.includes('アップロード')`, 3000);
      await cdp.send('Input.dispatchDragEvent', { type: 'drop', x: at.x, y: at.y, data });
      const uploaded = await waitFor(cdp, `!!${rowOf(900)}`, 10000);
      await sleep(800);
      const selected = await evaluate(cdp, selectedIds);
      const posts = h.calls.filter((c) => c.k === 'POST /api/fs/fs/upload').length;
      return { ok: overlay && uploaded && selected.join() === '900' && posts === 1, detail: { overlay, uploaded, selected, posts } };
    } finally { cdp.close(); }
  },

  // Ctrl+C on a file, open a folder, Ctrl+V copies it there (batch-copy into the folder).
  'copy-paste': async () => {
    const h = harness();
    const cdp = await open(h); try {
      await ready(cdp);
      await click(cdp, rowOf(101));
      await focusList(cdp);
      await K.ctrl(cdp, 'c');
      await sleep(300);
      await dblclick(cdp, rowOf(100));
      await waitFor(cdp, `!!(${byText('inner.txt')})`, 8000);
      await sleep(400);
      await focusList(cdp);
      await evaluate(cdp, `(() => { const e = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }); document.querySelector('[role=group][tabindex="0"]').dispatchEvent(e); return true; })()`);
      const copied = await (async () => { for (let i = 0; i < 30; i++) { if (h.calls.some((c) => c.k === 'POST /api/fs/files/batch-copy')) return true; await sleep(200); } return false; })();
      const body = h.calls.find((c) => c.k === 'POST /api/fs/files/batch-copy')?.body || '';
      return { ok: copied && body.includes('101') && body.includes('100'), detail: { copied, body } };
    } finally { cdp.close(); }
  },

  // Right-click opens the menu on the file; Rename opens the rename dialog with the name.
  'context-menu': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      const box = await evaluate(cdp, `(() => { const r = ${rowOf(102)}.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'right', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'right', clickCount: 1 });
      const menu = await waitFor(cdp, `!!document.querySelector('.file-context-menu-item')`, 3000);
      const selected = await evaluate(cdp, selectedIds);
      await click(cdp, `[...document.querySelectorAll('.file-context-menu-item')].find((b) => b.textContent.includes('名前'))`);
      const dialog = await waitFor(cdp, `[...document.querySelectorAll('input')].some((i) => i.value === 'beta.txt')`, 5000);
      return { ok: menu && selected.join() === '102' && dialog, detail: { menu, selected, dialog } };
    } finally { cdp.close(); }
  },

  // Explorer-wide shortcuts: F2 renames the file under the cursor, Alt+Enter shows its details, Ctrl+F goes to the search, Alt+↑ goes to the parent folder.
  'shortcuts': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      await click(cdp, rowOf(102));
      await focusList(cdp);
      await key(cdp, 'F2', 'F2', 113);
      const rename = await waitFor(cdp, `[...document.querySelectorAll('input')].some((i) => i.value === 'beta.txt')`, 5000);
      await K.esc(cdp);
      await sleep(500);
      await focusList(cdp);
      await K.down(cdp);
      await key(cdp, 'Enter', 'Enter', 13, 1);
      const details = await waitFor(cdp, `${sidebarOpen} && document.querySelector('.sidebar-info').textContent.includes('delta.md')`, 5000);
      await K.ctrl(cdp, 'f');
      const search = await evaluate(cdp, `document.activeElement?.tagName === 'INPUT' && document.activeElement.type === 'text'`);
      await evaluate(cdp, `(document.activeElement?.blur(), true)`);
      await dblclick(cdp, rowOf(100));
      await waitFor(cdp, `!!(${byText('inner.txt')})`, 8000);
      await sleep(400);
      await focusList(cdp);
      await key(cdp, 'ArrowUp', 'ArrowUp', 38, 1);
      const up = await waitFor(cdp, `!!(${byText('alpha.txt')}) && !(${byText('inner.txt')})`, 8000);
      return { ok: rename && details && search && up, detail: { rename, details, search, up } };
    } finally { cdp.close(); }
  },

  // A shared folder: the arrow keys move the keyboard cursor with the selection, and End jumps to the last row.
  'shared-keyboard': async () => {
    const sc = miscScenarios['misc-share-files'];
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 }); try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: {}, routes: sc.routes });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      if (!(await waitFor(cdp, sc.ready, 30000))) throw new Error('share not ready');
      await click(cdp, `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ファイル')`);
      await sleep(1200);
      const firstRow = `document.querySelector('[role=listbox] [data-file-id]')`;
      await click(cdp, firstRow);
      await sleep(300);
      await K.down(cdp);
      await sleep(300);
      const focusedRows = await evaluate(cdp, `[...document.querySelectorAll('[role=listbox] [data-file-id]')].filter((e) => e.classList.contains('focused')).map((e) => e.dataset.fileId)`);
      const selected = await evaluate(cdp, `[...document.querySelectorAll('[role=listbox] [data-file-id][aria-selected=true]')].map((e) => e.dataset.fileId)`);
      await K.end(cdp);
      await sleep(300);
      const end = await evaluate(cdp, `(() => { const rows = [...document.querySelectorAll('[role=listbox] [data-file-id]')]; return rows[rows.length - 1]?.getAttribute('aria-selected') === 'true'; })()`);
      return { ok: focusedRows.length === 1 && selected.length === 1 && selected[0] === focusedRows[0] && end, detail: { focusedRows, selected, end } };
    } finally { cdp.close(); }
  },

  // Phone: in selection mode, a held tile drags; over a folder it lights the folder, and letting go there moves the file into it.
  'touch-drag': async () => {
    const h = harness();
    const cdp = await open(h, { mobile: true }); try {
      await ready(cdp);
      const at = (id) => evaluate(cdp, `(() => { const r = ${rowOf(id)}.getBoundingClientRect(); return { x: r.x + r.width * 0.55, y: r.y + r.height / 2 }; })()`);
      const a = await at(102);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y, id: 1 }] });
      await sleep(800);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(600);
      const selecting = await evaluate(cdp, `!!document.querySelector('[data-file-check]')`);
      const folder = await at(100);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y, id: 1 }] });
      await sleep(900);
      const steps = 8;
      for (let i = 1; i <= steps; i++) {
        await sleep(30);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x + ((folder.x - a.x) * i) / steps, y: a.y + ((folder.y - a.y) * i) / steps, id: 1 }] });
      }
      await sleep(200);
      const ghost = await evaluate(cdp, `!![...document.querySelectorAll('div')].find((d) => getComputedStyle(d).position === 'fixed' && d.querySelector('svg.lucide-move'))`);
      const lit = await evaluate(cdp, `${rowOf(100)}.outerHTML.length > 0 && ${rowOf(100)}.className.length > 0 ? ${rowOf(100)}.className : ''`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(800);
      const body = h.calls.find((c) => c.k === 'POST /api/fs/files/batch-move')?.body || '';
      const ghostGone = await evaluate(cdp, `![...document.querySelectorAll('div')].find((d) => getComputedStyle(d).position === 'fixed' && d.querySelector('svg.lucide-move'))`);
      return { ok: selecting && ghost && body.includes('102') && body.includes('"destination_parent_ino":100') && ghostGone, detail: { selecting, ghost, lit, body, ghostGone } };
    } finally { cdp.close(); }
  },

  // An open dialog owns the keyboard: F2 under the share dialog does not swap it for the rename dialog.
  'dialog-owns-keys': async () => {
    const cdp = await open(harness()); try {
      await ready(cdp);
      await click(cdp, rowOf(101));
      if (!(await waitFor(cdp, `!!document.querySelector('.sidebar-info button[title="共有"]')`, 5000))) return { ok: false, detail: 'no share button' };
      await click(cdp, `document.querySelector('.sidebar-info button[title="共有"]')`);
      const shareOpen = `!!document.querySelector('.modal-content--nested')`;
      if (!(await waitFor(cdp, shareOpen, 8000))) return { ok: false, detail: 'share dialog did not open' };
      await sleep(600);
      await evaluate(cdp, `(document.querySelector('.modal-content--nested button')?.focus(), true)`);
      await key(cdp, 'F2', 'F2', 113);
      await sleep(800);
      const renaming = await evaluate(cdp, `[...document.querySelectorAll('input')].some((i) => i.value === 'alpha.txt')`);
      const stillShare = await evaluate(cdp, shareOpen);
      return { ok: !renaming && stillShare, detail: { renaming, stillShare } };
    } finally { cdp.close(); }
  },

  // A folder's stream that breaks before its end: the rows that arrived are not the folder, so it is read whole as JSON.
  'partial-stream': async () => {
    const strip = ({ __bytes, __rich, ...rest }) => rest;
    const h = harness((url) => {
      if (url.pathname !== '/api/fs/metadata/1/children/events') return undefined;
      const firstTwo = root.slice(0, 2).map(strip).map((n) => `data: ${JSON.stringify(n)}\n\n`).join('');
      return { status: 200, body: firstTwo, contentType: 'text/event-stream' };
    });
    const cdp = await open(h); try {
      await ready(cdp, 'gamma.png');
      const names = await evaluate(cdp, rows);
      return { ok: names.length === root.length, detail: { names } };
    } finally { cdp.close(); }
  },

  // The page is the URL's (the router): a sidebar click pushes /settings and
  // Back returns to the explorer; a page someone cannot open (the dashboard
  // for a non-admin, photos turned off) shows the explorer at /explorer.
  'tabs-and-back': async () => {
    const h = harness();
    const cdp = await open(h);
    try {
      await ready(cdp);
      const nav = (label) => `[...document.querySelectorAll('.ui-nav-item')].find((b) => b.textContent.includes('${label}'))`;
      await click(cdp, nav('設定'));
      const settings = await waitFor(cdp, `location.pathname === '/settings' && !!(${nav('設定')})?.classList.contains('is-active')`, 10000);
      await evaluate(cdp, '(history.back(), true)');
      const back = await waitFor(cdp, `location.pathname === '/' && !!(${nav('エクスプローラー')})?.classList.contains('is-active') && !!(${byText('alpha.txt')})`, 10000);
      cdp.close();
      const results = { settings, back };
      for (const path of ['/dashboard', '/photos?person=5']) {
        const page = await open(h, { path });
        try {
          results[path] = await waitFor(page, `location.pathname === '/explorer' && location.search === '' && !!(${byText('alpha.txt')})`, 20000);
        } finally { page.close(); }
      }
      return { ok: Object.values(results).every(Boolean), detail: results };
    } catch (e) { cdp.close(); throw e; }
  },

  // A shared folder lists like the explorer (sortExplorerFiles): folders
  // first, a header click flips the order, and dot files only with the
  // per-browser "show hidden" preference. Its rows used to carry their path
  // in the numeric id; they get numbers of their own now.
  'shared-view-rules': async () => {
    const sc = miscScenarios['misc-share-files'];
    const withDotFile = async (url, request) => {
      const answer = await sc.routes(url, request);
      if (answer && url.pathname.endsWith('/children') && answer.status === 200) {
        const items = JSON.parse(answer.body);
        items.push({ name: '.env', is_dir: false, size: 12, mtime: items[1].mtime, file_uuid: '00000000-0000-4000-8000-000000000990', mime_type: 'text/plain' });
        return { ...answer, body: JSON.stringify(items) };
      }
      return answer;
    };
    const names = `[...document.querySelectorAll('[role=listbox] [data-file-id]')].map((e) => (e.querySelector('.file-name, [class*=name]')?.textContent || e.textContent).trim())`;
    const ids = `[...document.querySelectorAll('[role=listbox] [data-file-id]')].map((e) => e.dataset.fileId)`;
    const open = async (showHidden) => {
      const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); localStorage.setItem('rag_system_show_hidden', '${showHidden}'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: {}, routes: withDotFile });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      if (!(await waitFor(cdp, sc.ready, 30000))) throw new Error('share not ready');
      await click(cdp, `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ファイル')`);
      await sleep(1200);
      return cdp;
    };
    let cdp = await open(false);
    try {
      const first = await evaluate(cdp, names);
      const rowIds = await evaluate(cdp, ids);
      await click(cdp, `document.querySelector('.file-list-header-column-name')`);
      await sleep(600);
      const flipped = await evaluate(cdp, names);
      cdp.close();
      cdp = await open(true);
      const withHidden = await evaluate(cdp, names);
      const hiddenOff = !first.some((name) => name.includes('.env'));
      const foldersFirst = first[0]?.includes('デザイン案') && flipped[0]?.includes('デザイン案');
      const reversed = first.length > 2 && flipped.slice(1).join('|') === first.slice(1).reverse().join('|');
      const numericIds = rowIds.length > 0 && rowIds.every((id) => /^\d+$/.test(id));
      const hiddenOn = withHidden.some((name) => name.includes('.env'));
      return { ok: hiddenOff && foldersFirst && reversed && numericIds && hiddenOn, detail: { first, flipped, rowIds, withHidden } };
    } finally { cdp.close(); }
  },

  // A share's upload is a job of the corner's widget: a taken name asks,
  // "置換する" sends it again with overwrite, and the folder is read again
  // (shared-upload-chunks-2026-10-18.md). It was one request per file and an
  // alert listing the refused ones.
  'shared-upload': async () => {
    const sc = miscScenarios['misc-share-files'];
    const uploads = [];
    let childReads = 0;
    const routes = async (url, request, body) => {
      if (url.pathname.endsWith('/upload') && request.method === 'POST') {
        uploads.push(String(body || ''));
        return uploads.length === 1
          ? json({ error: 'conflict', message: 'exists' }, 409)
          : json({ id: 990, name: 'face1.png', parent_id: 2, size: 10 }, 201);
      }
      if (url.pathname.endsWith('/children')) childReads += 1;
      return sc.routes(url, request, body);
    };
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
    try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {} window.alert = (m) => { window.__alerts = (window.__alerts || []).concat(String(m)); };` });
      await mockApi(cdp, { inodesByParent: {}, routes });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      if (!(await waitFor(cdp, sc.ready, 30000))) throw new Error('share not ready');
      await click(cdp, `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ファイル')`);
      await sleep(1200);
      const readsBefore = childReads;
      const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][multiple]' });
      if (!nodeId) throw new Error('no upload input');
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [S('face1.png')] });
      const asked = await waitFor(cdp, `[...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === '置換する')`, 8000);
      if (asked) await click(cdp, `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === '置換する')`);
      const widget = await waitFor(cdp, `!!document.querySelector('.job-monitor-widget')`, 8000);
      for (let i = 0; i < 40 && childReads <= readsBefore; i++) await sleep(150);
      const refreshed = childReads > readsBefore;
      const alerts = await evaluate(cdp, 'window.__alerts || []');
      // The second request says overwrite (when Chrome hands the body over).
      const overwrite = uploads.length === 2 && (uploads[1] === '' || /name="overwrite"\r\n\r\ntrue/.test(uploads[1]));
      return { ok: asked && widget && refreshed && overwrite && alerts.length === 0, detail: { asked, widget, refreshed, uploads: uploads.length, overwrite, alerts } };
    } finally { cdp.close(); }
  },

  // A share's unlock cookie runs out while a subfolder is open: the folder's read answers 401, the
  // password is asked for again, and after it the same subfolder is shown (it used to go back to the root).
  'shared-password-keeps-folder': async () => {
    const sc = miscScenarios['misc-share-files'];
    const SUB = UUID(901);
    let denied = true;
    const subReads = [];
    const routes = async (url, request, body) => {
      if (url.pathname.endsWith('/children') && url.searchParams.get('uuid') === SUB) {
        subReads.push(denied ? 401 : 200);
        if (denied) return json({ error: 'password_required' }, 401);
        return json([{ name: 'sketch-final.png', is_dir: false, size: 10, mtime: 1760000000, file_uuid: UUID(910), mime_type: 'image/png' }]);
      }
      if (url.pathname.endsWith('/verify') && request.method === 'POST') { denied = false; return json({ ok: true }); }
      return sc.routes(url, request, body);
    };
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 }); try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: {}, routes });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      if (!(await waitFor(cdp, sc.ready, 30000))) throw new Error('share not ready');
      await click(cdp, `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ファイル')`);
      await sleep(1200);
      await waitFor(cdp, `[...document.images].every((i) => i.complete)`, 15000);
      await sleep(300);
      await dblclick(cdp, byText('デザイン案'));
      const asked = await waitFor(cdp, `!!document.querySelector('input[type=password]')`, 8000);
      if (!asked) return { ok: false, detail: { asked, subReads, text: await evaluate(cdp, 'document.body.innerText.slice(0, 200)') } };
      await sleep(600);
      await evaluate(cdp, `document.querySelector('input[type=password]').focus()`);
      await cdp.send('Input.insertText', { text: 'secret' });
      await key(cdp, 'Enter', 'Enter', 13, 0, '\r');
      const stayed = await waitFor(cdp, `!!(${byText('sketch-final.png')})`, 10000);
      const crumb = await evaluate(cdp, `[...document.querySelectorAll('.explorer-crumb')].map((e) => e.textContent.trim())`);
      const onFiles = await evaluate(cdp, `(() => { const c = document.querySelector('.shared-pager-scroll'); return !!c && Math.abs(c.scrollLeft - c.clientWidth) < 2; })()`);
      return { ok: asked && stayed && crumb[crumb.length - 1] === 'デザイン案' && onFiles, detail: { asked, stayed, crumb, onFiles, subReads } };
    } finally { cdp.close(); }
  },

  // A folder's slow answer that comes after the user went back is not the folder shown: the root's rows stay.
  'shared-stale-listing': async () => {
    const sc = miscScenarios['misc-share-files'];
    const SUB = UUID(901);
    let subAsked = false;
    const routes = async (url, request, body) => {
      if (url.pathname.endsWith('/children') && url.searchParams.get('uuid') === SUB) {
        subAsked = true;
        await sleep(2000);
        return json([{ name: 'late-answer.txt', is_dir: false, size: 10, mtime: 1760000000, file_uuid: UUID(911), mime_type: 'text/plain' }]);
      }
      return sc.routes(url, request, body);
    };
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 }); try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: {}, routes });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      if (!(await waitFor(cdp, sc.ready, 30000))) throw new Error('share not ready');
      await click(cdp, `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ファイル')`);
      await sleep(1200);
      await waitFor(cdp, `[...document.images].every((i) => i.complete)`, 15000);
      await sleep(300);
      await dblclick(cdp, byText('デザイン案'));
      await sleep(300);
      await click(cdp, `document.querySelector('button[aria-label="戻る"]')`);
      const backAtRoot = await waitFor(cdp, `!!(${byText('議事録-1013.md')})`, 8000);
      await sleep(3000);
      const names = await evaluate(cdp, rows);
      return { ok: subAsked && backAtRoot && names.some((n) => n.includes('議事録-1013.md')) && !names.some((n) => n.includes('late-answer')), detail: { subAsked, backAtRoot, names } };
    } finally { cdp.close(); }
  },

  // A share you may write to: rename (the dialog), delete (the confirmation) and a new folder (the row that asks
  // for the name) each reach their own route with the row's uuid, and the folder is read again.
  'shared-write-ops': async () => {
    const sc = miscScenarios['misc-share-files'];
    const calls = [];
    let childReads = 0;
    const routes = async (url, request, body) => {
      const p = url.pathname;
      if (p.endsWith('/files/rename') && request.method === 'POST') { calls.push(['rename', String(body || '')]); return json({ ok: true }); }
      if (p.endsWith('/files') && request.method === 'DELETE') { calls.push(['delete', url.searchParams.get('uuid')]); return json({ ok: true }); }
      if (p.endsWith('/directories') && request.method === 'POST') { calls.push(['mkdir', String(body || '')]); return json({ ok: true }, 201); }
      if (p.endsWith('/children')) childReads += 1;
      return sc.routes(url, request, body);
    };
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 }); try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: {}, routes });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      if (!(await waitFor(cdp, sc.ready, 30000))) throw new Error('share not ready');
      await click(cdp, `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ファイル')`);
      await sleep(1200);
      await waitFor(cdp, `[...document.images].every((i) => i.complete)`, 15000);
      await sleep(300);
      // rename
      await click(cdp, byText('議事録-1013.md'));
      await sleep(300);
      await click(cdp, `document.querySelector('button[title="名前変更"]')`);
      const renameDialog = await waitFor(cdp, `[...document.querySelectorAll('input')].some((i) => i.value === '議事録-1013.md')`, 8000);
      await sleep(500);
      await evaluate(cdp, `(() => { const i = [...document.querySelectorAll('input')].find((x) => x.value === '議事録-1013.md'); i.focus(); i.select(); return true; })()`);
      await cdp.send('Input.insertText', { text: '議事録-確定.md' });
      await key(cdp, 'Enter', 'Enter', 13, 0, '\r');
      await sleep(1000);
      const renamed = calls.find((c) => c[0] === 'rename');
      // delete (the confirmation names the row)
      await click(cdp, byText('art.png'));
      await sleep(300);
      await click(cdp, `document.querySelector('button[title="削除"]')`);
      const confirmOpen = await waitFor(cdp, `!!document.querySelector('[role=alertdialog]')`, 8000);
      await sleep(700);
      await click(cdp, `[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.textContent.includes('削除'))`);
      await sleep(1000);
      const deleted = calls.find((c) => c[0] === 'delete');
      // a new folder
      await click(cdp, `document.querySelector('button[title="新規作成"]')`);
      await sleep(300);
      const askRow = await waitFor(cdp, `!!document.querySelector('[data-file-create-row="true"] input, [data-file-create-row="true"]')`, 5000);
      const folderItem = await evaluate(cdp, `(() => { const b = [...document.querySelectorAll('.file-context-menu-item')].find((x) => x.textContent.trim() === 'フォルダ'); return !!b; })()`);
      if (folderItem) await click(cdp, `[...document.querySelectorAll('.file-context-menu-item')].find((x) => x.textContent.trim() === 'フォルダ')`);
      const nameRow = await waitFor(cdp, `!!document.querySelector('[data-file-create-row="true"] input')`, 5000);
      await sleep(300);
      const draft = await evaluate(cdp, `document.querySelector('[data-file-create-row="true"] input')?.value`);
      await key(cdp, 'Enter', 'Enter', 13, 0, '\r');
      await sleep(1000);
      const made = calls.find((c) => c[0] === 'mkdir');
      const ok = renameDialog && renamed && renamed[1].includes(UUID(902)) && renamed[1].includes('議事録-確定.md')
        && confirmOpen && deleted && deleted[1] === UUID(904)
        && nameRow && draft === '新しいフォルダ' && made && made[1].includes('"name":"新しいフォルダ"') && made[1].includes(UUID(900))
        && childReads >= 4;
      return { ok: !!ok, detail: { renameDialog, renamed, confirmOpen, deleted, askRow, nameRow, draft, made, childReads } };
    } finally { cdp.close(); }
  },

  // Files dragged in from the OS over a share's file list upload into the open folder.
  'shared-drop-upload': async () => {
    const sc = miscScenarios['misc-share-files'];
    const uploads = [];
    const routes = async (url, request, body) => {
      if (url.pathname.endsWith('/upload') && request.method === 'POST') { uploads.push(String(body || '')); return json({ id: 990, name: 'dropped.txt', parent_id: 2, size: 10 }, 201); }
      return sc.routes(url, request, body);
    };
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 }); try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: {}, routes });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      if (!(await waitFor(cdp, sc.ready, 30000))) throw new Error('share not ready');
      await click(cdp, `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ファイル')`);
      await sleep(1200);
      const at = await evaluate(cdp, `(() => { const r = document.querySelector('[role=listbox]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height - 20 }; })()`);
      const data = { items: [], files: [join(HERE, 'samples', 'drop', 'dropped.txt')], dragOperationsMask: 1 };
      await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: at.x, y: at.y, data });
      await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: at.x, y: at.y, data });
      const overlay = await waitFor(cdp, `document.body.innerText.includes('ドロップ')`, 3000);
      await cdp.send('Input.dispatchDragEvent', { type: 'drop', x: at.x, y: at.y, data });
      for (let i = 0; i < 40 && uploads.length === 0; i++) await sleep(150);
      await sleep(500);
      const overlayGone = await evaluate(cdp, `!document.body.innerText.includes('ドロップ')`);
      return { ok: overlay && uploads.length === 1 && uploads[0].includes('dropped.txt') && overlayGone, detail: { overlay, uploads: uploads.length, overlayGone } };
    } finally { cdp.close(); }
  },

  // Phone, a share's file list: a long press starts selecting (checkboxes and the dock), a tap adds, Back leaves the mode
  // and keeps the folder; a swipe left on a row of a share you may write to shows its delete.
  'shared-touch': async () => {
    const sc = miscScenarios['misc-share-files'];
    const cdp = await launch({ dir: OUT, width: 390, height: 844, mobile: true }); try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: {}, routes: sc.routes });
      await cdp.send('Page.navigate', { url: APP + sc.path });
      if (!(await waitFor(cdp, sc.ready, 30000))) throw new Error('share not ready');
      await click(cdp, `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'ファイル')`);
      await sleep(1200);
      await waitFor(cdp, `[...document.images].every((i) => i.complete)`, 15000);
      const ids = `[...document.querySelectorAll('[role=listbox] [data-file-id][aria-selected=true]')].map((e) => Number(e.dataset.fileId)).sort((a, b) => a - b)`;
      const rowAt = (name) => evaluate(cdp, `(() => { const e = [...document.querySelectorAll('[role=listbox] [data-file-id]')].find((r) => r.textContent.includes(${JSON.stringify(name)})); if (!e) throw new Error('no row ' + ${JSON.stringify(name)} + ' in ' + [...document.querySelectorAll('[role=listbox] [data-file-id]')].map((x) => x.textContent.slice(0, 20)).join('|')); const r = e.getBoundingClientRect(); return { x: r.x + r.width * 0.5, y: r.y + r.height / 2, id: Number(e.dataset.fileId) }; })()`);
      const a = await rowAt('art.png');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y }] });
      await sleep(900);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(500);
      const checks = await evaluate(cdp, `document.querySelectorAll('[data-file-check]').length > 0`);
      const first = await evaluate(cdp, ids);
      const dock = await evaluate(cdp, `!!document.querySelector('button[aria-label="選択を解除"]')`);
      const b = await rowAt('tone.mp3');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x, y: b.y }] });
      await sleep(60);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(600);
      const second = await evaluate(cdp, ids);
      await evaluate(cdp, '(history.back(), true)');
      await sleep(1000);
      const afterBack = await evaluate(cdp, ids);
      const listStill = await evaluate(cdp, `!!(${byText('art.png')})`);
      if (!listStill) return { ok: false, detail: { checks, first, dock, second, afterBack, listStill, url: await evaluate(cdp, 'location.href') } };
      // swipe left on a row
      const c = await rowAt('予算案-2026.pdf');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x + 100, y: c.y }] });
      for (let i = 1; i <= 8; i++) {
        await sleep(25);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: c.x + 100 - i * 14, y: c.y }] });
      }
      await sleep(100);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(700);
      const swipeDelete = await evaluate(cdp, `!!document.querySelector('.file-list-swipe-delete')`);
      return { ok: checks && first.join() === String(a.id) && dock && second.length === 2 && afterBack.length === 0 && listStill && swipeDelete, detail: { checks, first, dock, second, afterBack, listStill, swipeDelete } };
    } finally { cdp.close(); }
  },

  // The dashboard's "backend online" comes from two sources, the stats poll and the task stream: with the stats
  // answering and the stream refused, it is online and no "SSE Disconnected" sentence is shown (the stream's drop
  // used to switch it to offline, depending on which answered last).
  'dashboard-backend-online': async () => {
    const { dashboardRoutes, dashboardShell } = await import('../scenarios/dashboard.mjs');
    const routes = async (url, request) => {
      if (url.pathname === '/api/fs/tasks/events') { await sleep(1500); return { status: 503, body: 'unavailable', contentType: 'text/plain' }; }
      const answer = await dashboardRoutes(url, request);
      // The page reads `core.version` (the shared scenario's services answer predates it).
      if (url.pathname === '/api/fs/system/services' && answer) return { ...answer, body: JSON.stringify({ ...JSON.parse(answer.body), core: { version: '0.42.0' } }) };
      return answer;
    };
    const cdp = await launch({ dir: OUT, width: 1440, height: 1000 }); try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}` });
      await mockApi(cdp, { inodesByParent: { 1: root }, archives: {}, appRoutes: () => undefined, user: { is_admin: true }, shell: dashboardShell, routes });
      await cdp.send('Page.navigate', { url: APP + '/dashboard' });
      const online = await waitFor(cdp, `document.body.innerText.includes('オンライン')`, 30000);
      if (!online) { await click(cdp, `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('詳細を表示'))`).catch(() => {}); await sleep(300); return { ok: false, detail: { text: await evaluate(cdp, 'document.body.innerText.slice(150, 900)') } }; }
      await sleep(4000);
      const stillOnline = await evaluate(cdp, `document.body.innerText.includes('オンライン') && !document.body.innerText.includes('SSE Disconnected')`);
      return { ok: online && stillOnline, detail: { online, stillOnline } };
    } finally { cdp.close(); }
  },

  // Phone: a long press starts selecting (checkboxes), a tap adds, Back leaves selection mode.
  'touch-select': async () => {
    const cdp = await open(harness(), { mobile: true }); try {
      await ready(cdp);
      const at = (id) => evaluate(cdp, `(() => { const r = ${rowOf(id)}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      const a = await at(101);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y }] });
      await sleep(900);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(500);
      const first = await evaluate(cdp, selectedIds);
      const b = await at(103);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x, y: b.y }] });
      await sleep(60);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(600);
      const second = await evaluate(cdp, selectedIds);
      await evaluate(cdp, '(history.back(), true)');
      await sleep(1000);
      const afterBack = await evaluate(cdp, selectedIds);
      const listStill = await evaluate(cdp, `!!(${byText('alpha.txt')})`);
      return { ok: first.join() === '101' && second.join() === '101,103' && afterBack.length === 0 && listStill, detail: { first, second, afterBack, listStill } };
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
writeFileSync(join(OUT, 'explorer.json'), JSON.stringify(results, null, 1));
process.exit(Object.values(results).every((r) => r.ok) ? 0 : 1);
