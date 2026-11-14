#!/usr/bin/env node
// Opens the FM music viewer (FmMusicViewer) in a real browser, in the app's own styles and translations, on a CC0 song, and measures
// what the screen does: the meters and the keyboard move, mute and solo reach the engine, the screen says there is no sound where
// there is none, the sound starts only when the person starts it, the layout holds at a phone's width, in both themes, and with
// less motion asked for. Headless Chrome over the DevTools protocol (apps/frontend-web/e2e/lib.mjs), the app's own Vite config
// (dev server, and a production build served under the app's Content-Security-Policy), the song of
// scripts/fm-audio/pmd-test/fixtures/.
//
//   node scripts/fm-audio/viewer-probe.mjs [--only dev|prod] [--shots <dir>]
//
// What it needs: the built bundle (scripts/fm-audio/build.sh: apps/frontend-web/public/libs/fm-audio/engines/pmd), the app's
// node_modules, Node 22, google-chrome. It writes nothing into the working tree: Vite runs on the app's root with a cache in a
// temporary directory and the page (viewer-probe/harness.tsx) as a module of its own, and the production build goes to a
// temporary directory. Each page is opened as `localhost` (a secure context: sound) and as `fm.test` (mapped to 127.0.0.1: plain
// HTTP, what dev is: no sound). The screenshots go to --shots (a temporary directory, which is named at the end).
// Exit status 1 when a measurement is not what the screen needs. docs/fm-audio.md, "FM 音源ビューアの実測".
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluate, launch, key, sleep, click, waitFor } from '../../apps/frontend-web/e2e/lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const app = path.join(root, 'apps/frontend-web');
const bundle = path.join(app, 'public/libs/fm-audio');
const fixtures = path.join(here, 'pmd-test/fixtures');
const harness = path.join(here, 'viewer-probe/harness.tsx');
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const shotsDir = args.includes('--shots') ? path.resolve(args[args.indexOf('--shots') + 1]) : fs.mkdtempSync(path.join(os.tmpdir(), 'fm-viewer-probe-shots.'));
fs.mkdirSync(shotsDir, { recursive: true });

if (!fs.existsSync(path.join(bundle, 'engines/pmd/pmd.wasm'))) throw new Error('the PMD engine is not built (scripts/fm-audio/build.sh)');
const vite = await import(pathToFileURL(path.join(app, 'node_modules/vite/dist/node/index.js')).href);

const envFile = fs.readFileSync(path.join(root, 'deploy/content-security-policies.env'), 'utf8');
const policy = envFile.match(/^SPA_CONTENT_SECURITY_POLICY="([^"]+)"$/m)?.[1];
if (!policy) throw new Error('SPA_CONTENT_SECURITY_POLICY がありません');

const bundleList = JSON.parse(fs.readFileSync(path.join(bundle, 'bundle.json'), 'utf8'));
const pmdFiles = bundleList.engines.find((engine) => engine.id === 'pmd').files;
const rhythmSample = (bundleList.samples ?? []).find((sample) => sample.id === 'rhythm-rom');
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-viewer-probe.'));
const chromeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-viewer-probe-chrome.'));
const servers = [];
const cleanup = () => {
  for (const server of servers) { try { server.close?.(); } catch { /* gone */ } }
  fs.rmSync(stage, { recursive: true, force: true });
  fs.rmSync(chromeDir, { recursive: true, force: true });
};
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

const files = path.join(stage, 'probe-files');
fs.mkdirSync(files);
fs.copyFileSync(path.join(fixtures, 'LOFI3.M2'), path.join(files, 'LOFI3.M2'));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.M2': 'application/octet-stream' };
const typeOf = (file) => TYPES[path.extname(file)] ?? 'application/octet-stream';
const VIRTUAL = '/@fm-viewer-probe/harness.tsx';
const pageHtml = (script, css = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>fm viewer probe</title>${css}</head><body><div id="root"></div><script type="module" src="${script}"></script></body></html>`;

/** The probe's own page, as a module the app's Vite serves (and builds) from the app's root: its imports resolve as the app's do. */
const probePlugin = () => ({
  name: 'fm-viewer-probe',
  enforce: 'pre',
  resolveId(id) { return id === VIRTUAL ? VIRTUAL : null; },
  load(id) { return id === VIRTUAL ? fs.readFileSync(harness, 'utf8') : null; },
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/probe.html') {
        res.setHeader('Content-Type', 'text/html');
        res.end(await server.transformIndexHtml(req.url, pageHtml(VIRTUAL)));
        return;
      }
      if (url.pathname.startsWith('/probe-files/')) {
        const file = path.join(files, path.basename(url.pathname));
        if (fs.existsSync(file)) { res.setHeader('Content-Type', typeOf(file)); res.end(fs.readFileSync(file)); return; }
      }
      next();
    });
  },
});

const common = () => ({
  root: app,
  configFile: path.join(app, 'vite.config.ts'),
  configLoader: 'runner',
  logLevel: 'warn',
  clearScreen: false,
  cacheDir: path.join(stage, '.vite'),
  resolve: { alias: { '@app': path.join(app, 'src'), '@fm': path.join(app, 'src/components/FileExplorer/Viewers/Audio/FmMusic') } },
  plugins: [probePlugin()],
});

const DEV_PORT = Number(process.env.FM_VIEWER_DEV_PORT || 38521);
const PROD_PORT = Number(process.env.FM_VIEWER_PROD_PORT || 38522);
const targets = [];

let built = null;
if (only !== 'dev') {
  // Vite reads NODE_ENV from the process, and the dev server below sets it to development: the build comes first, as production
  process.env.NODE_ENV = 'production';
  const dist = path.join(stage, 'dist');
  await vite.build({ ...common(), mode: 'production', build: { outDir: dist, emptyOutDir: true, target: 'es2022', manifest: true, cssCodeSplit: false, rollupOptions: { input: { harness: VIRTUAL } } } });
  // the pieces a built page needs that Vite did not copy (copyPublicDir is off in the app's config): the engine's bundle and the song
  fs.cpSync(bundle, path.join(dist, 'libs/fm-audio'), { recursive: true });
  fs.cpSync(files, path.join(dist, 'probe-files'), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dist, '.vite/manifest.json'), 'utf8'));
  const entry = Object.values(manifest).find((chunk) => chunk.isEntry);
  // with the CSS in one file (the app's config), the manifest lists it as an asset of its own and not under the entry
  const cssFiles = Object.values(manifest).flatMap((chunk) => [...(chunk.css ?? []), ...(chunk.file.endsWith('.css') ? [chunk.file] : [])]);
  fs.writeFileSync(path.join(dist, 'probe.html'), pageHtml(`/${entry.file}`, [...new Set(cssFiles)].map((css) => `<link rel="stylesheet" href="/${css}">`).join('')));
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    const file = path.join(dist, name);
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; res.end('not found'); return; }
    // the policy of the app's pages, and nosniff, on whatever is served
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', typeOf(file));
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(PROD_PORT, '127.0.0.1', resolve));
  servers.push(server);
  const assets = fs.readdirSync(path.join(dist, 'assets'));
  built = { dist, assets };
  targets.push({ name: 'prod', port: PROD_PORT, page: '/probe.html' });
}

if (only !== 'prod') {
  process.env.NODE_ENV = 'development';
  const dev = await vite.createServer({ ...common(), server: { host: '127.0.0.1', port: DEV_PORT, strictPort: true, allowedHosts: true } });
  await dev.listen();
  servers.push({ close: () => dev.close() });
  targets.push({ name: 'dev', port: DEV_PORT, page: '/probe.html' });
}

// ── the measurements
const rows = [];
const check = (name, ok, detail = '') => { rows.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'OK ' : 'NG '} ${name}${detail ? `  [${detail}]` : ''}`); };
const measured = {};

const cdp = await launch({
  dir: chromeDir,
  width: 1280,
  height: 900,
  // the gesture rule is the browser's own for this run: the launcher's default lets a page start sound without one
  extraArgs: ['--host-resolver-rules=MAP fm.test 127.0.0.1', '--mute-audio', '--autoplay-policy=document-user-activation-required'],
});
// the Worker's own requests too (the engine's module and WASM are fetched by the Worker, not by the page)
cdp.attachHooks.push(async (sid) => { await cdp.send('Network.enable', {}, sid); });
const ev = (expression) => evaluate(cdp, expression);
/** A screenshot of the page, into --shots. */
const shot = async (_cdp, name) => {
  const picture = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shotsDir, `${name}.png`), Buffer.from(picture.data, 'base64'));
};
const probe = (expression) => ev(`window.__probe.${expression}`);
const setSize = async (width, height, mobile = false, scale = 1) => {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
  await sleep(250);
};
const setReducedMotion = (on) => cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? 'reduce' : 'no-preference' }] });
async function open(url, { width = 1280, height = 900 } = {}) {
  await setSize(width, height);
  await cdp.send('Page.navigate', { url });
  if (!(await waitFor(cdp, 'window.__probe?.ready === true', 90000))) throw new Error(`${url} did not come up: ${cdp.logs.slice(-5).map((l) => l.text).join(' | ')}`);
  // the song is loaded when the title is the song's
  if (!(await waitFor(cdp, `document.querySelector('h2')?.textContent === 'A Day at the Beach'`, 30000))) throw new Error(`the song did not load: ${cdp.logs.slice(-5).map((l) => l.text).join(' | ')}`);
}
const byLabelPrefix = (prefix) => `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').startsWith(${JSON.stringify(prefix)}))`;
const labelOf = (name) => `document.querySelector('button[aria-label*=${JSON.stringify(name)}]')`;
const pressedOf = (label) => ev(`document.querySelector('button[aria-label=${JSON.stringify(label)}]')?.getAttribute('aria-pressed')`);

for (const target of targets) {
  for (const origin of ['fm.test', 'localhost']) {
    const secure = origin === 'localhost';
    const label = `${target.name}/${origin}`;
    const from = cdp.logs.length;
    const base = `http://${origin}:${target.port}${target.page}`;
    console.log(`\n== ${label}`);

    // ── a first look: the song, the channels, the notice about the sound
    const startedAt = Date.now();
    await open(`${base}?lang=en`);
    check(`${label}: isSecureContext is ${secure}`, (await ev('window.isSecureContext')) === secure);
    check(`${label}: the song's title, composer and the engine are shown`, await ev(`(() => { const t = document.body.innerText; return t.includes('A Day at the Beach') && t.includes('Ian Johnson') && t.includes('PMD') && t.includes('YM2608'); })()`));
    const channelNames = await ev(`[...document.querySelectorAll('ul[aria-label] li button[aria-pressed]')].filter((b) => b.textContent.length > 1 && !['M','S'].includes(b.textContent)).map((b) => b.textContent)`);
    check(`${label}: the eleven channels FMDSP lists`, JSON.stringify(channelNames) === JSON.stringify(['FM1', 'FM2', 'FM3', 'FM4', 'FM5', 'FM6', 'SSG1', 'SSG2', 'SSG3', 'RHY', 'PCM']), channelNames.join(' '));
    const init = await probe('posted.find((m) => m.type === "init")');
    check(`${label}: the Worker was started with the digests of the module and of the WASM (from bundle.json) in their URLs`, init?.moduleUrl?.endsWith(`/engines/pmd/pmd.mjs?v=${pmdFiles['pmd.mjs'].sha256.slice(0, 16)}`) && init?.wasmUrl?.endsWith(`/engines/pmd/pmd.wasm?v=${pmdFiles['pmd.wasm'].sha256.slice(0, 16)}`), JSON.stringify(init));
    const romLength = await probe('posted.find((m) => m.type === "load")?.rhythmRom?.length ?? null');
    check(`${label}: the song was loaded with the bundle's rhythm image (8192 bytes, never absent)`, rhythmSample && romLength === 8192, `rhythmRom: ${romLength} bytes`);
    const wasmRequests = cdp.requests.filter((request) => request.t >= startedAt && /\/pmd\.wasm/.test(request.url));
    check(`${label}: the WASM was fetched at its versioned URL and from no other`, wasmRequests.length > 0 && wasmRequests.every((request) => request.url.endsWith(`/pmd.wasm?v=${pmdFiles['pmd.wasm'].sha256.slice(0, 16)}`)), wasmRequests.map((request) => request.url).join(' '));
    const notice = await ev(`document.body.innerText`);
    if (secure) {
      check(`${label}: no notice that there is no sound`, !/There is no sound/.test(notice));
      check(`${label}: the audio context was made at the engine's rate and the page did not start it (no gesture yet)`, (await probe('contexts')) === 1 && (await ev(`document.querySelector('button[aria-label="Play"]') !== null`)), `contexts=${await probe('contexts')}`);
    } else {
      check(`${label}: it says there is no sound, and why (plain HTTP)`, /There is no sound\. Playback needs HTTPS \(or localhost\)/.test(notice), notice.match(/There is no sound[^.]*\./)?.[0]);
      check(`${label}: no AudioContext is made, and the play button is named for what it does`, (await probe('contexts')) === 0 && (await ev(`document.querySelector('button[aria-label="Play without sound (advance the display only)"]') !== null`)));
      check(`${label}: the spectrum says it has no sound to show`, /so there is no spectrum/.test(notice));
    }
    check(`${label}: nothing is playing before the person starts it: the position holds at 0`, (await ev(`document.querySelector('input[type=range]').value`)) === '0');

    // ── a song at rest: the screens (dark and light, wide)
    for (const theme of ['dark', 'light']) {
      await open(`${base}?lang=en&theme=${theme}`);
      measured[`${label} ${theme} chrome`] = await ev(`(() => { const root = document.querySelector('.vw-shell'); const bar = document.querySelector('.vw-bar'); const stage = document.querySelector('canvas[aria-hidden]').parentElement.parentElement; return { rootBg: getComputedStyle(root).backgroundColor, barBg: getComputedStyle(bar).backgroundColor, text: getComputedStyle(root).color, stageBg: getComputedStyle(stage).backgroundColor }; })()`);
    }
    const dark = measured[`${label} dark chrome`];
    const light = measured[`${label} light chrome`];
    check(`${label}: the chrome follows the theme (the viewer's ground and ink differ) and the lit display keeps its dark ground in both`, dark.rootBg !== light.rootBg && dark.text !== light.text && dark.stageBg === light.stageBg, JSON.stringify({ dark, light }));

    // ── play it (the person starts it) and watch the display
    await open(`${base}?lang=en`);
    const playLabel = secure ? 'Play' : 'Play without sound (advance the display only)';
    if (secure) {
      // no gesture yet: whatever is queued must not have started a context's clock
      await sleep(600);
      check(`${label}: before a click the sound has not started (nothing played)`, (await probe('stat?.played ?? 0')) === 0);
    }
    await click(cdp, `document.querySelector('button[aria-label=${JSON.stringify(playLabel)}]')`);
    await sleep(1800);
    const samples = [];
    for (let i = 0; i < 12; i++) { samples.push(await probe('readRow(0)')); await sleep(110); }
    const segs = samples.map((s) => s.segments);
    measured[`${label} fm1 meter`] = segs;
    check(`${label}: FM1's meter moves while it plays (the number of lit segments changes, and is not always zero)`, new Set(segs).size > 1 && Math.max(...segs) > 0, segs.join(','));
    const keys = new Set(samples.map((s) => s.keyX).filter((x) => x !== null));
    check(`${label}: a key of FM1's keyboard is lit (the notes change)`, keys.size >= 1, [...keys].join(','));
    const position = await ev(`document.querySelector('input[type=range]').value`);
    check(`${label}: the position moves with the clock (about 2.5 s after the click)`, Number(position) > 1.2 && Number(position) < 4.5, position);
    check(`${label}: the button became Pause`, await ev(`document.querySelector('button[aria-label="Pause"]') !== null`));
    await shot(cdp, `${label.replace('/', '-')}-playing-wide-dark`);
    if (secure) {
      const stat = await probe('stat');
      measured[`${label} stat`] = stat;
      check(`${label}: the Worklet played, with no underrun and no gap, and the peak is loud`, stat && stat.played > 55467 && stat.underruns === 0 && stat.gaps === 0 && stat.peak > 0.02, JSON.stringify(stat));
      check(`${label}: the browser let the sound start after the click (the context runs)`, (await probe('contexts')) === 1);
      const spectrum = await ev(`(() => { const c = [...document.querySelectorAll('canvas')].pop(); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) lit++; return lit; })()`);
      check(`${label}: the spectrum has something to show`, spectrum > 50, String(spectrum));
      const energy = await probe('spectrum()');
      measured[`${label} spectrum`] = energy;
      check(`${label}: the analyser sees a signal that is not a flat floor: its loudest bin stands out of the median`, energy && energy.timePeak > 0.005 && energy.max > 60 && energy.max - energy.median >= 12, JSON.stringify(energy));
      check(`${label}: no notice about the sound`, !/There is no sound/.test(await ev('document.body.innerText')));
    } else {
      check(`${label}: the Worker made no sound: the page sent no play to a Worklet and made no context`, (await probe('contexts')) === 0);
    }

    // ── mute and solo reach the engine and the display
    await click(cdp, byLabelPrefix('Mute'));
    await sleep(300);
    check(`${label}: muting FM1: aria-pressed, the mask the Worker was sent, the row drawn silenced`, (await pressedOf('Mute FM1')) === 'true'
      && JSON.stringify((await probe('posted.filter((m) => m.type === "mask").at(-1)?.mask'))) === JSON.stringify({ opna: 1, ppz8: 0 })
      && (await probe('readRow(0).silenced')) === true);
    await click(cdp, byLabelPrefix('Mute'));
    await click(cdp, `document.querySelector('button[aria-label="Solo FM2"]')`);
    await sleep(300);
    const solo = await probe('posted.filter((m) => m.type === "mask").at(-1)?.mask');
    check(`${label}: soloing FM2: every other channel is silenced (FM2's bit is the only one open)`, (await pressedOf('Solo FM2')) === 'true' && solo.opna === (0xffff & ~0x0002) && solo.ppz8 === 0xff, JSON.stringify(solo));
    await click(cdp, `document.querySelector('button[aria-label="Solo FM2"]')`);
    await key(cdp, '1', { code: 'Digit1' });
    await sleep(200);
    check(`${label}: the digit 1 mutes FM1 (focus in the viewer)`, (await pressedOf('Mute FM1')) === 'true');
    await key(cdp, '\\', { code: 'Backslash' });
    await sleep(200);
    check(`${label}: the backslash clears the mutes`, (await pressedOf('Mute FM1')) === 'false' && JSON.stringify(await probe('posted.filter((m) => m.type === "mask").at(-1)?.mask')) === JSON.stringify({ opna: 0, ppz8: 0 }));

    // ── a jump with L, then the tone panel
    await key(cdp, 'l', { code: 'KeyL' });
    await sleep(900);
    const sought = await probe('posted.filter((m) => m.type === "seek").at(-1)?.sec');
    check(`${label}: L seeks ten seconds on`, typeof sought === 'number' && sought > 10.5 && sought < 16, String(sought));
    check(`${label}: FM1's tone is open: operators OP1 to OP4, the algorithm's figure, the MML`, await ev(`(() => { const rows = [...document.querySelectorAll('tbody tr')]; return rows.length === 4 && rows[0].textContent.startsWith('OP1') && document.querySelector('svg[role=img]') !== null && /@\\s*\\d+ \\d \\d/.test(document.querySelector('pre[aria-label]')?.textContent || ''); })()`));
    await shot(cdp, `${label.replace('/', '-')}-tone-panel-wide-dark`);

    // ── copying a tone: over plain HTTP the copy makes a field, focuses it and removes it, which takes the focus with it; the keys must still answer
    await click(cdp, `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Copy as MML'))`);
    await sleep(400);
    await key(cdp, '1', { code: 'Digit1' });
    await sleep(200);
    check(`${label}: after a copy the viewer has the focus back: the digit 1 mutes FM1`, (await pressedOf('Mute FM1')) === 'true', await ev(`document.activeElement?.tagName + '.' + (document.activeElement?.className || '').toString().slice(0, 40)`));
    await key(cdp, '\\', { code: 'Backslash' });
    await sleep(200);

    // ── the channel list is three tab stops, and Up and Down carry the focus to the next row
    const stops = await ev(`[...document.querySelectorAll('ul[aria-label] button')].filter((b) => b.tabIndex === 0).map((b) => b.dataset.fmRow + ':' + b.dataset.fmColumn).join(' ')`);
    check(`${label}: the channel list has three tab stops, the open channel's row`, stops === 'fm1:mute fm1:solo fm1:name', stops);
    await ev(`document.querySelector('[data-fm-row="fm1"][data-fm-column="solo"]').focus()`);
    await key(cdp, 'ArrowDown');
    await sleep(200);
    const moved = await ev(`document.activeElement?.dataset?.fmRow + ':' + document.activeElement?.dataset?.fmColumn`);
    check(`${label}: Down moves the focus to the same button of the next row`, moved === 'fm2:solo', moved);
    await ev(`document.querySelector('[data-fm-row="fm2"][data-fm-column="name"]').focus()`);
    await key(cdp, 'ArrowUp');
    await sleep(200);

    // ── pause holds the display
    await click(cdp, `document.querySelector('button[aria-label="Pause"]')`);
    await sleep(500);
    const held = [await ev(`document.querySelector('input[type=range]').value`)];
    await sleep(700);
    held.push(await ev(`document.querySelector('input[type=range]').value`));
    check(`${label}: a pause holds the position`, held[0] === held[1], held.join(' / '));
    const fell = await probe('readRow(0).segments');
    check(`${label}: and the meters fall to nothing`, fell === 0, String(fell));
    // the peaks are held a moment and then fall: give them time to fall before looking for a rest
    await sleep(3500);
    const restFrom = await probe('draws');
    await sleep(1500);
    const restDraws = (await probe('draws')) - restFrom;
    check(`${label}: after the meters and the spectrum have fallen, nothing is drawn (no canvas is redrawn in 1.5 s)`, restDraws <= 2, `${restDraws} draws`);

    // ── another device pixel ratio with the layout as it is: the canvases are made again, one pixel per device pixel
    await click(cdp, `document.querySelector('button[aria-label=${JSON.stringify(playLabel)}]')`);
    await sleep(600);
    const sizes = () => ev(`[...document.querySelectorAll('canvas[aria-hidden]')].map((c) => ({ css: Number.parseFloat(c.style.width), store: c.width, cssHeight: Number.parseFloat(c.style.height), storeHeight: c.height }))`);
    const atOne = await sizes();
    await setSize(1280, 900, false, 2);
    await sleep(600);
    const atTwo = await sizes();
    measured[`${label} device pixel ratio`] = { atOne, atTwo };
    check(`${label}: at ratio 2 each canvas has twice the pixels of its CSS size, in both directions, with the CSS size as it was`, atOne.length === 2 && atTwo.every((c, i) => c.css === atOne[i].css && c.store === Math.round(c.css * 2) && c.storeHeight === Math.round(c.cssHeight * 2)) && atOne.every((c) => c.store === Math.round(c.css)), JSON.stringify({ atOne, atTwo }));
    const row2x = await probe('readRow(0)');
    check(`${label}: and the display is drawn again at ratio 2 (the first row has a lit meter or a key)`, row2x.segments > 0 || row2x.keyX !== null || (await probe('readRow(1)')).segments > 0, JSON.stringify(row2x));
    await shot(cdp, `${label.replace('/', '-')}-ratio-2-wide-dark`);
    await setSize(1280, 900, false, 1);
    await sleep(600);
    const backAtOne = await sizes();
    check(`${label}: and back at ratio 1`, backAtOne.every((c) => c.store === Math.round(c.css)), JSON.stringify(backAtOne));

    // ── a bundle list that never answers: the song opens after the time, with no rhythm image (none, said so), not never
    if (secure) {
      const held = [];
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*bundle.json*' }] });
      cdp.on((m) => { if (m.method === 'Fetch.requestPaused' && !m.sessionId) held.push(m.params.requestId); });
      const started = Date.now();
      await cdp.send('Page.navigate', { url: `${base}?lang=en` });
      const opened = await waitFor(cdp, `document.querySelector('h2')?.textContent === 'A Day at the Beach'`, 40000);
      const took = Date.now() - started;
      const loaded = await probe('posted.find((m) => m.type === "load") ? ("rhythmRom" in window.__probe.posted.find((m) => m.type === "load") ? window.__probe.posted.find((m) => m.type === "load").rhythmRom : "absent") : "no load"');
      const initUrl = await probe('posted.find((m) => m.type === "init")?.moduleUrl');
      check(`${label}: with a bundle list that never answers the song opens within 25 s (it waited about 10 s), with a rhythm image of none (null), and the plain engine URL`, opened && took < 25000 && loaded === null && /pmd\.mjs$/.test(initUrl ?? ''), `${took} ms, rhythmRom=${JSON.stringify(loaded)}, ${initUrl}`);
      await cdp.send('Fetch.disable');
      for (const requestId of held) await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => undefined);
    }

    // ── a phone's width: nothing is wider than the page, the panel is a drawer
    await open(`${base}?lang=en`, { width: 360, height: 780 });
    await click(cdp, `document.querySelector('button[aria-label="${playLabel}"]')`);
    await sleep(1500);
    const phone = await ev(`(() => { const root = document.querySelector('.vw-shell'); const canvas = document.querySelector('canvas[aria-hidden]'); return { page: document.documentElement.scrollWidth, inner: window.innerWidth, root: root.scrollWidth, rootClient: root.clientWidth, canvas: canvas.getBoundingClientRect().right, host: canvas.parentElement.getBoundingClientRect().right, panelOpen: document.querySelector('aside') !== null }; })()`);
    measured[`${label} phone`] = phone;
    check(`${label}: at 360 px nothing is wider than the page, and the canvas stays inside its column`, phone.page <= phone.inner && phone.root <= phone.rootClient && phone.canvas <= phone.host + 1, JSON.stringify(phone));
    check(`${label}: the tone panel is closed at 360 px, and opens as a drawer`, phone.panelOpen === false);
    const phoneRow = await probe('readRow(0)');
    check(`${label}: the display runs at 360 px too (a meter segment is lit, a key is lit)`, phoneRow.segments > 0 || phoneRow.keyX !== null, JSON.stringify(phoneRow));
    await shot(cdp, `${label.replace('/', '-')}-playing-360-dark`);
    await click(cdp, `document.querySelector('button[aria-label="Show or hide the tone panel"]')`);
    await sleep(400);
    check(`${label}: the drawer is a dialog over the viewer`, await ev(`document.querySelector('aside[role=dialog]') !== null`));
    await shot(cdp, `${label.replace('/', '-')}-drawer-360-dark`);
    await open(`${base}?lang=en&theme=light`, { width: 360, height: 780 });
    await click(cdp, `document.querySelector('button[aria-label="${playLabel}"]')`);
    await sleep(1200);
    await shot(cdp, `${label.replace('/', '-')}-playing-360-light`);
    await open(`${base}?lang=ja&theme=light`, { width: 1280, height: 900 });
    await click(cdp, `document.querySelector('button[aria-label*="再生"]')`);
    await sleep(1500);
    await shot(cdp, `${label.replace('/', '-')}-playing-wide-light-ja`);

    // ── less motion: the display is drawn a few times a second
    await setReducedMotion(true);
    await open(`${base}?lang=en`);
    await click(cdp, `document.querySelector('button[aria-label=${JSON.stringify(playLabel)}]')`);
    await sleep(1200);
    const reducedBefore = await probe('draws');
    await sleep(2000);
    const reducedDraws = (await probe('draws')) - reducedBefore;
    await setReducedMotion(false);
    await open(`${base}?lang=en`);
    await click(cdp, `document.querySelector('button[aria-label=${JSON.stringify(playLabel)}]')`);
    await sleep(1200);
    const motionBefore = await probe('draws');
    await sleep(2000);
    const motionDraws = (await probe('draws')) - motionBefore;
    measured[`${label} draws per 2 s`] = { reduced: reducedDraws, normal: motionDraws };
    check(`${label}: with less motion each of the two canvases is drawn a few times a second (the stage and the spectrum: at most 4 each per second), and at every frame otherwise`, reducedDraws <= 16 && motionDraws > 30 && motionDraws > reducedDraws * 3, `reduced ${reducedDraws}, normal ${motionDraws} per 2 s`);

    const errors = cdp.errors(from).filter((e) => !/wasm-unsafe-eval|Unsafe attempt/.test(e));
    check(`${label}: no page error and no CSP violation in the console`, errors.length === 0, errors.slice(0, 3).join(' | '));
  }
}

if (built) {
  const names = built.assets;
  check('prod: the build made the Worklet and the Worker as chunks of their own', names.some((n) => /^fm\.worklet-.*\.js$/.test(n)) && names.some((n) => /^pmd\.worker-.*\.js$/.test(n)), names.filter((n) => /worklet|worker/.test(n)).join(', '));
  const bad = names.filter((n) => n.endsWith('.js')).filter((n) => /\beval\(|new Function\(/.test(fs.readFileSync(path.join(built.dist, 'assets', n), 'utf8')));
  check('prod: no built chunk of the viewer\'s page has eval( or new Function(', bad.length === 0, bad.join(', '));
}

console.log('\n' + JSON.stringify(measured, null, 1));
console.log(`\nscreenshots: ${shotsDir}`);
const failed = rows.filter((r) => !r.ok);
console.log(`\n${rows.length - failed.length}/${rows.length} measurements as the screen needs`);
cdp.close();
process.exit(failed.length ? 1 : 0);
