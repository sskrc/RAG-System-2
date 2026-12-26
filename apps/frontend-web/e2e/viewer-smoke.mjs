// node e2e/viewer-smoke.mjs [label]
// One sample per viewer (or per reader of a viewer), opened in the full preview of the built app: does it mount,
// raise nothing, and draw something? The rows are e2e/viewer-smoke.samples.json
// ([{ viewer, file, path, with?, folder? }]: `viewer` is the registry id the file must open in, `file` the name shown in
// the list, `path` the sample (absolute or ~/…; the samples are not in the repository), `with` the files
// beside it that the viewer reads too: a BrainVision header's data and markers; `folder: true` when `path` is a folder
// that opens as one file (`x.ufo`, `x.gdb`: the whole tree below it is served as its children)). A row whose sample is missing is
// skipped as "no sample". ONLY=<id,id|file> keeps the rows of those viewers (or those file names); APP is the
// app's URL (see README.md); SAMPLES another table than the one above. Output: one line per row, e2e/out/<label>/<id>.png, results.json; exit 1 on any problem.
import { launch, mockApi, makeInodes, evaluate, waitFor, sleep, dblclick, byText, join, mkdirSync, writeFileSync, readFileSync } from './lib.mjs';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { inflateSync } from 'node:zlib';
import { basename } from 'node:path';

const HERE = new URL('.', import.meta.url).pathname;
const [, , label = 'viewer-smoke'] = process.argv;
const OUT = join(HERE, 'out', label);
mkdirSync(OUT, { recursive: true });
const APP = process.env.APP || 'http://127.0.0.1:28899';
const SETTLE_MS = Number(process.env.SETTLE_MS || 20000);
const only = (process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const home = (p) => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

const rows = JSON.parse(readFileSync(process.env.SAMPLES || join(HERE, 'viewer-smoke.samples.json'), 'utf8'))
  .filter((r) => !only.length || only.includes(r.viewer) || only.includes(r.file));
const idCount = {};
for (const r of rows) idCount[r.viewer] = (idCount[r.viewer] || 0) + 1;

// What the page says when a viewer has not drawn (a message in place of the picture), and the i18n keys that came out raw.
const UNSUPPORTED = /未対応|対応していません|サポートされていません|プレビューできません|unsupported|not supported|cannot be previewed/i;
const RAW_KEY = /(?:^|[\s(])(?:preview|errors|common|viewer)\.[A-Za-z0-9_]+\.[A-Za-z0-9_.]+(?=$|[\s).,:])/m;

/** A PNG's pixels as the number of distinct colours (quantised), to tell a painted viewer from a flat one. 8-bit RGB/RGBA only. */
const distinctColours = (png) => {
  let o = 8; let w = 0; let h = 0; let type = 0; const data = [];
  while (o < png.length) {
    const len = png.readUInt32BE(o); const kind = png.toString('latin1', o + 4, o + 8);
    if (kind === 'IHDR') { w = png.readUInt32BE(o + 8); h = png.readUInt32BE(o + 12); type = png[o + 17]; }
    if (kind === 'IDAT') data.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3; const raw = inflateSync(Buffer.concat(data)); const stride = w * bpp;
  const prev = Buffer.alloc(stride); const cur = Buffer.alloc(stride); const seen = new Map();
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0; const b = prev[i]; const c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
      cur[i] = (line[i] + (f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : (pa <= pb && pa <= pc ? a : pb <= pc ? b : c))) & 255;
    }
    for (let x = 0; x < w; x += 2) {
      const k = ((cur[x * bpp] >> 4) << 8) | ((cur[x * bpp + 1] >> 4) << 4) | (cur[x * bpp + 2] >> 4);
      seen.set(k, (seen.get(k) || 0) + 1);
    }
    cur.copy(prev);
  }
  return seen.size;
};

const PROBE = `(() => {
  const card = [...document.querySelectorAll('.full-preview-card')].pop();
  if (!card) return { card: false };
  const host = card.querySelector('[data-viewer]');
  const scope = host || card;
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const big = (e) => { const r = e.getBoundingClientRect(); return r.width >= 40 && r.height >= 24; };
  const text = (scope.innerText || '').replace(/\\s+/g, ' ').trim();
  const rect = scope.getBoundingClientRect();
  return {
    card: true,
    viewer: host ? host.getAttribute('data-viewer') : null,
    loading: !!scope.querySelector('.animate-spin, [aria-busy="true"], progress'),
    errorPane: [...scope.querySelectorAll('[role="alert"], .status-pane--error')].map((e) => (e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 200)),
    canvases: [...scope.querySelectorAll('canvas')].filter((e) => { const r = e.getBoundingClientRect(); return r.width >= 8 && r.height >= 8; }).length,
    canvasRects: [...scope.querySelectorAll('canvas')].map((e) => e.getBoundingClientRect()).filter((r) => r.width >= 8 && r.height >= 8).sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 3).map((r) => ({ x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(r.width, 1440), height: Math.min(r.height, 1000) })),
    svgs: [...scope.querySelectorAll('svg')].filter((e) => !e.classList.contains('lucide') && !e.closest('button') && seen(e) && big(e) && e.querySelectorAll('*').length >= 3).length,
    tables: [...scope.querySelectorAll('table')].filter(seen).length,
    imgs: [...scope.querySelectorAll('img')].filter((e) => e.naturalWidth > 0 && seen(e)).length,
    media: [...scope.querySelectorAll('video, audio')].filter(seen).length,
    fills: [...scope.querySelectorAll('[style*="background"]')].filter((e) => seen(e) && e.getBoundingClientRect().width >= 12).length,
    frames: [...scope.querySelectorAll('iframe')].filter(seen).length,
    textLength: text.length,
    text: text.slice(0, 600),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  };
})()`;

const CSP_HOOK = `window.__csp = []; addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}`;

/** A local folder as inodes: the folder `name` in the root, and its tree below it, keyed by parent (what `mockApi` takes). */
const folderTree = (dirPath, name) => {
  const byParent = {}; let next = 101;
  const [top] = makeInodes([{ name, kind: 'Directory', id: 100 }]);
  const walk = (dir, parentId) => {
    const names = readdirSync(dir);
    const entries = names.map((n, i) => ({ name: n, kind: statSync(join(dir, n)).isDirectory() ? 'Directory' : 'File', path: statSync(join(dir, n)).isDirectory() ? undefined : join(dir, n), id: next + i }));
    next += names.length;
    byParent[parentId] = makeInodes(entries, { parent: parentId });
    for (const e of entries) if (e.kind === 'Directory') walk(join(dir, e.name), e.id);
  };
  walk(dirPath, 100);
  return { 1: [top], ...byParent };
};

const smoke = async (row) => {
  const T0 = Date.now(); const lap = (what) => { if (process.env.TIMING) console.log(`  [${((Date.now() - T0) / 1000).toFixed(1)}s] ${what}`); };
  const files = [row.path, ...(row.with || [])].map(home);
  const name = row.file;
  const byParent = row.folder ? folderTree(files[0], name) : { 1: makeInodes([
    { name, path: files[0] },
    ...files.slice(1).map((p) => ({ name: basename(p), path: p })),
  ]) };
  const problems = []; const notes = [];
  const cdp = await launch({ dir: OUT, width: 1440, height: 1000 });
  lap('chrome up');
  try {
    const requests = new Map(); const failed = []; const bad = [];
    cdp.on((m) => {
      if (m.method === 'Network.requestWillBeSent') requests.set(m.params.requestId, m.params.request.url);
      if (m.method === 'Network.loadingFailed' && !m.params.canceled) failed.push({ url: requests.get(m.params.requestId) || '?', error: m.params.errorText });
      if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) bad.push({ url: m.params.response.url, status: m.params.response.status });
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CSP_HOOK });
    const apiLog = await mockApi(cdp, { inodesByParent: byParent });
    await cdp.send('Page.navigate', { url: APP + '/' });
    lap('navigate');
    await sleep(1500);
    if (!(await waitFor(cdp, `!!(${byText(name)})`, 30000))) return { problems: ['list not ready'], notes };
    lap('list ready');
    const from = cdp.logs.length;
    await dblclick(cdp, byText(name));
    if (!(await waitFor(cdp, `!!document.querySelector('.full-preview-card')`, 15000))) return { problems: ['preview did not open'], notes };
    lap('preview open');
    // Drawn: the viewer's host is there, nothing spins, and the same two reads agree 600 ms apart.
    let probe = null; let calm = 0; const end = Date.now() + SETTLE_MS;
    while (Date.now() < end) {
      probe = await evaluate(cdp, PROBE).catch(() => null);
      const busy = !probe || !probe.card || probe.loading;
      calm = busy ? 0 : calm + 1;
      if (calm >= 2) break;
      await sleep(600);
    }
    lap('settled');
    if (!probe || probe.loading) problems.push(`still loading after ${SETTLE_MS / 1000}s`);
    await sleep(800);
    probe = await evaluate(cdp, PROBE).catch(() => probe);
    const png = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const key = idCount[row.viewer] > 1 ? `${row.viewer}--${name}` : row.viewer;
    writeFileSync(join(OUT, `${key.replace(/[^A-Za-z0-9._-]/g, '_')}.png`), png);

    if (probe.viewer == null) problems.push('no [data-viewer] host: the registry viewer did not mount (a built-in body, or still waiting for the head)');
    else if (probe.viewer !== row.viewer) problems.push(`opened in "${probe.viewer}", expected "${row.viewer}"`);
    for (const e of probe.errorPane) problems.push(`error pane: ${e}`);
    if (UNSUPPORTED.test(probe.text)) problems.push(`says unsupported: ${probe.text.slice(0, 120)}`);
    if (RAW_KEY.test(probe.text)) problems.push(`raw i18n key: ${(probe.text.match(RAW_KEY) || [''])[0].trim()}`);
    const drawn = probe.canvases + probe.svgs + probe.tables + probe.imgs + probe.media + probe.frames + (probe.fills >= 4 ? 1 : 0);
    if (!drawn && probe.textLength < 100) problems.push(`nothing drawn (no canvas/svg/table/img/media and only ${probe.textLength} characters of text: ${probe.text.slice(0, 80)})`);
    // A flat picture (a black canvas, a blank pane): the viewer's area has hardly any colours.
    const colours = distinctColours(png);
    if (colours <= 3 && probe.canvases && !probe.textLength) problems.push(`flat picture (${colours} colours)`);
    // The canvases themselves (a 3D view that drew nothing is one flat colour): a canvas may hold two colours (a red and a blue half of a test picture)
    // so only a canvas of a single colour (a 3D view that drew nothing) is a problem.
    const canvasColours = [];
    for (const clip of probe.canvasRects) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } }).catch(() => null);
      if (shot) canvasColours.push(distinctColours(Buffer.from(shot.data, 'base64')));
    }
    if (canvasColours.length && canvasColours.every((n) => n <= 1)) problems.push(`canvas is one flat colour (${canvasColours.join(', ')})`);

    for (const e of cdp.errors(from)) problems.push(`console: ${e.slice(0, 220)}`);
    const csp = await evaluate(cdp, 'window.__csp || []').catch(() => []);
    for (const v of csp) problems.push(`CSP: ${v}`);
    for (const f of failed) {
      if (/ERR_BLOCKED_BY_CLIENT/.test(f.error)) notes.push(`offsite blocked ${new URL(f.url).host}`);
      else problems.push(`request failed: ${f.error} ${f.url.slice(0, 100)}`);
    }
    for (const b of bad) {
      // The mock answers 404 for API paths it has nothing for; a missing asset (the app's own file) is a problem.
      if (!new URL(b.url).pathname.startsWith('/api/')) problems.push(`HTTP ${b.status} ${b.url.slice(0, 100)}`);
    }
    notes.push(`${probe.canvases} canvas, ${probe.svgs} svg, ${probe.tables} table, ${probe.imgs} img, ${probe.fills} fills, text ${probe.textLength}, ${colours} colours${canvasColours.length ? `, canvas ${canvasColours.join('/')} colours` : ''}`);
    void apiLog;
    return { problems: [...new Set(problems)], notes: [...new Set(notes)], text: probe.text };
  } catch (e) {
    return { problems: [`script: ${e.message}`.slice(0, 300)], notes };
  } finally { cdp.close(); }
};

const results = [];
for (const row of rows) {
  const paths = [row.path, ...(row.with || [])].map(home);
  if (!existsSync(paths[0]) || paths.some((p) => !existsSync(p))) {
    results.push({ ...row, status: 'no sample' });
    console.log(`SKIP  ${row.viewer.padEnd(20)} ${row.file}  (見本なし: ${row.path})`);
    continue;
  }
  const t = Date.now();
  const r = await smoke(row);
  const status = r.problems.length ? 'PROBLEM' : 'OK';
  results.push({ ...row, status, ...r });
  console.log(`${status === 'OK' ? 'OK   ' : 'FAIL '} ${row.viewer.padEnd(20)} ${row.file}  ${((Date.now() - t) / 1000).toFixed(1)}s  ${r.problems.length ? r.problems.join(' | ') : (r.notes || []).join('; ')}`);
}
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1));
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`\n${results.length} rows: ${count('OK')} OK, ${count('PROBLEM')} problems, ${count('no sample')} no sample`);
process.exit(count('PROBLEM') ? 1 : 0);
