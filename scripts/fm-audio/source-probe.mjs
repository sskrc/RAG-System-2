#!/usr/bin/env node
// Opens PMD songs from the app's own file list, in a real browser, and measures what the FM viewer's source does with them (F2d): the
// viewer appears for a PMD song and for nothing else called `.m`, the files a song names are found next to it (in the spelling the folder has),
// a name that cannot be a file name is not asked for, a ROM of the person's is given to the engine only when it is 8192 bytes, the "about
// this player" section reads the bundle's notices (and says it could not when it cannot, and shows a hostile file as text), the viewer
// holds its layout in a short window and at a phone's width, and a link of one file has no neighbours.
//
//   node scripts/fm-audio/source-probe.mjs [--run secure|plain] [--only names,fmp,gme,kss,mdx,syx,muc,vgm,furnace,cycle,rom,dotm,m2,hold,rapid,about,layout,step,share] [--shots <dir>]
//
// The app is the app's own Vite dev server (apps/frontend-web, its config, a cache in a temporary directory), and the API is mocked as the e2e
// scripts mock it (apps/frontend-web/e2e/lib.mjs `mockApi`: every /api request is answered by the probe, nothing is written anywhere). The `relative`
// route is answered as the server answers it: a name next to the song, compared byte for byte (the case matters), a 404 for the rest. Two phases:
// `secure` opens the app as 127.0.0.1 (a secure context: sound), `plain` as fm.test (mapped to 127.0.0.1: plain HTTP, what dev is: no sound).
// Without --run both are run, one after the other, against one dev server (--phase is the child's own). Needs: the built bundle (scripts/fm-audio/build.sh), the app's node_modules,
// Node 22, google-chrome. Exit status 1 when a measurement is not what the viewer needs. docs/fm-audio.md, "付属ファイルと Registry (F2d)".
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const app = path.join(root, 'apps/frontend-web');
const fixtures = path.join(here, 'pmd-test/fixtures');
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const phase = flag('--phase');
const only = flag('--only')?.split(',') ?? null;
const want = (section) => !only || only.includes(section);
const PORT = Number(process.env.FM_SOURCE_PROBE_PORT || 38541);

if (!phase) {
  // the parent: one dev server, a child for each phase
  // the engines the sections open: PMD for all but the MDX, KSS, SysEx and MUCOM88 MML sections, whose engines are their own
  const built = (id) => fs.existsSync(path.join(app, `public/libs/fm-audio/engines/${id}/${id}.wasm`));
  if ((!only || only.some((section) => section !== 'mdx' && section !== 'kss' && section !== 'syx' && section !== 'muc')) && !built('pmd')) throw new Error('the PMD engine is not built (scripts/fm-audio/build.sh)');
  if ((!only || only.includes('syx')) && !built('syx')) throw new Error('the SysEx voice engine is not built (scripts/fm-audio/build.sh syx)');
  if ((!only || only.includes('mdx')) && !built('mdx')) throw new Error('the MDX engine is not built (scripts/fm-audio/build.sh mdx)');
  if ((!only || only.includes('kss')) && !built('kss')) throw new Error('the KSS engine is not built (scripts/fm-audio/build.sh kss)');
  if ((!only || only.includes('muc')) && !built('muc')) throw new Error('the MUCOM88 MML engine is not built (scripts/fm-audio/build.sh muc)');
  const vite = await import(pathToFileURL(path.join(app, 'node_modules/vite/dist/node/index.js')).href);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-source-probe.'));
  // the app's own config proxies its sockets to a backend that is not here: the proxy's complaints are not the probe's
  const logger = vite.createLogger('warn');
  const logError = logger.error;
  logger.error = (message, options) => { if (!/ws proxy/.test(message)) logError(message, options); };
  const server = await vite.createServer({
    customLogger: logger,
    root: app, configFile: path.join(app, 'vite.config.ts'), configLoader: 'runner', logLevel: 'warn', clearScreen: false, cacheDir: path.join(stage, '.vite'),
    server: { port: PORT, strictPort: true, host: '127.0.0.1', allowedHosts: true, hmr: false, watch: null },
  });
  await server.listen();
  // the app's modules are transformed on the first request: ask for the page once so that the children do not wait for it
  await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.text()).catch(() => undefined);
  let failed = 0;
  const shots = flag('--shots');
  for (const [name, origin] of [['secure', `http://127.0.0.1:${PORT}`], ['plain', `http://fm.test:${PORT}`]].filter(([name]) => !flag('--run') || flag('--run') === name)) {
    // not spawnSync: the dev server is this process, and it has to keep answering while the child runs
    const status = await new Promise((resolve) => spawn(process.execPath, [fileURLToPath(import.meta.url), '--phase', name, ...(shots ? ['--shots', shots] : []), ...(only ? ['--only', only.join(',')] : [])], { stdio: 'inherit', env: { ...process.env, APP: origin } }).on('exit', (code) => resolve(code)));
    if (status !== 0) failed++;
  }
  await server.close();
  fs.rmSync(stage, { recursive: true, force: true });
  console.log(failed ? `FAILED: ${failed} phase(s)` : 'all phases passed');
  process.exit(failed ? 1 : 0);
}

// ───────────────────────────────────────────────────────────── a phase
const { launch, mockApi, makeInodes, evaluate, waitFor, sleep, dblclick, byText, key, shot, text } = await import(pathToFileURL(path.join(app, 'e2e/lib.mjs')).href);
const { buildSong, note, end } = await import(pathToFileURL(path.join(here, 'pmd-test/song-builder.mjs')).href);
const APP = process.env.APP;
const plain = phase === 'plain';
const shotsDir = flag('--shots') ? path.resolve(flag('--shots')) : fs.mkdtempSync(path.join(os.tmpdir(), 'fm-source-probe-shots.'));
fs.mkdirSync(shotsDir, { recursive: true });
const chromeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-source-probe-chrome.'));
process.on('exit', () => fs.rmSync(chromeDir, { recursive: true, force: true }));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} [${phase}] ${name}${detail ? ` -- ${detail}` : ''}`);
};

const fixture = (name) => fs.readFileSync(path.join(fixtures, name));
const kssBuilder = await import(pathToFileURL(path.join(here, 'kss-test/song-builder.mjs')).href);
const LOFI3 = fixture('LOFI3.M2');
const PPC = fixture('TESTPPC.PPC');
const adpcmSong = (name) => Buffer.from(buildSong({ parts: { J: [...note(4, 0, 24), ...end()] }, text: { ppc: name, title: `names ${name}` } }));
const userRom = Buffer.from(Array.from({ length: 8192 }, (_, i) => (i * 7 + 3) & 255));
const sum = (bytes) => bytes.reduce((a, b) => (a + b) % 65521, 0);
const USER_SUM = sum(userRom);
const MATLAB = Buffer.from('% plot a sine\nx = linspace(0, 1);\nplot(x, sin(x));\n');
const OBJC = Buffer.from('#import <Foundation/Foundation.h>\n@interface Greeter : NSObject\n@end\n');
const MERCURY = Buffer.from(':- module hello.\n:- interface.\n:- pred main(io::di, io::uo) is det.\n');
// UTF-16 big endian without a byte order mark: eleven ASCII characters, and then characters with a 0x80 byte in them
const UTF16BE = Buffer.from('% a comment: 亀冀技 and more\n'.split('').flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255]));

/** The page: a Chrome at `size`, the app at APP, the list as the folder, the `relative` route as the server answers it, the engine's `load` messages recorded. */
async function page({ list, size = [1440, 1000], mobile = false, holdRom = false, delayMs = 0, routes = () => undefined, appRoutes = () => undefined, extraAfter = '' }) {
  const cdp = await launch({ dir: shotsDir, width: size[0], height: size[1], mobile, extraArgs: plain ? ['--host-resolver-rules=MAP fm.test 127.0.0.1'] : [] });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); localStorage.setItem('rag-ui-language', 'ja'); } catch (e) {}
    // what the page hands the engine's Worker at each load: the song, the files, the rhythm image (a sum tells which)
    window.__loads = [];
    // the keys the page gives a voice engine, and the peak of each block it makes (the state's word 6: apps/fm-audio/syx)
    window.__inputs = [];
    window.__peaks = [];
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', (e) => { const d = e.data; if (d && d.type === 'block' && d.state && d.state.length === 8) window.__peaks.push(d.state[6]); });
        const post = this.postMessage.bind(this);
        this.postMessage = (m, t) => {
          if (m && m.type === 'input') window.__inputs.push(m.input);
          if (m && m.type === 'load') {
            const rom = m.rhythmRom;
            window.__loads.push({ song: m.song && m.song.length, files: (m.files || []).map((f) => ({ slot: f.slot, bytes: f.bytes.length })), rom: rom === undefined ? 'absent' : rom === null ? null : { length: rom.length, sum: rom.reduce((x, y) => (x + y) % 65521, 0) } });
          }
          return post(m, t);
        };
      }
    };
    ${extraAfter}` });
  const inodes = makeInodes(list);
  const relative = [];
  const answer = async (url, request) => {
    const m = url.pathname.match(/\/files\/([^/]+)\/relative$/);
    if (m && request.method === 'GET') {
      const base = inodes.find((n) => n.file_uuid === m[1]);
      const wanted = url.searchParams.get('path') ?? '';
      // a name next to the song, compared byte for byte, as the server compares it
      const hit = base && !wanted.includes('/') ? inodes.find((n) => n.parent_id === base.parent_id && n.name === wanted) : null;
      relative.push({ song: base?.name, path: wanted, found: Boolean(hit), at: Date.now() });
      // a ROM request that is held and never answered, and a server that is slow
      if (holdRom && wanted === 'ym2608_adpcm_rom.bin') return 'hold';
      if (delayMs) await sleep(delayMs);
      if (!hit) return { status: 404, body: '{"error":"not_found","message":"File not found"}', contentType: 'application/json' };
      return { status: 200, body: hit.__bytes, contentType: 'application/octet-stream', headers: [{ name: 'Content-Length', value: String(hit.__bytes.length) }, { name: 'Accept-Ranges', value: 'bytes' }] };
    }
    return routes(url, request);
  };
  const log = await mockApi(cdp, { inodesByParent: { 1: inodes }, routes: answer, appRoutes });
  await cdp.send('Page.navigate', { url: `${APP}/` });
  if (!(await waitFor(cdp, `!!(${byText(list[0].name)})`, 90000))) throw new Error('the list did not appear');
  return { cdp, relative, log };
}

const loadsOf = (cdp) => evaluate(cdp, 'JSON.stringify(window.__loads)').then(JSON.parse);
const CARD = `document.querySelector('.full-preview-card')`;
const FM1 = `${CARD}?.querySelector('[aria-label="FM1 をミュート"]')`;

/** Opens a file of the list in the preview and waits for it to settle. Returns what the viewer says. */
async function open(cdp, name, { viewer = true, wait = 2500 } = {}) {
  // the loads the engine is given are counted for this file alone
  await evaluate(cdp, 'window.__loads = []');
  await dblclick(cdp, byText(name));
  if (!(await waitFor(cdp, `!!${CARD}`, 20000))) {
    await shot(cdp, `open-failed-${name}`).catch(() => undefined);
    throw new Error(`the preview did not open for ${name}`);
  }
  const shown = viewer ? await waitFor(cdp, `!!(${FM1})`, 45000) : (await sleep(3000), true);
  await sleep(wait);
  const notices = await evaluate(cdp, `[...${CARD}.querySelectorAll('[class*="notices"] p')].map((p) => p.textContent.trim())`);
  const title = await evaluate(cdp, `${CARD}.querySelector('.vw-bar-title')?.textContent ?? null`);
  const viewerHere = await evaluate(cdp, `!!(${FM1})`);
  return { shown, viewerHere, notices, title, card: await text(cdp, '.full-preview-card') };
}
const close = async (cdp) => {
  await key(cdp, 'Escape');
  await waitFor(cdp, `!${CARD}`, 8000);
  await sleep(300);
};

const named = (state, needle) => state.notices.some((line) => line.includes(needle));

// ═════════════════════════════════════════════════════ 1. the files a song names
if (want('names')) {
  const { cdp, relative } = await page({
    list: [
      { name: 'ADPCM.M2', body: adpcmSong('TESTPPC') },
      { name: 'EVIL.M2', body: adpcmSong('A/B') },
      { name: 'GHOST.M2', body: adpcmSong('GHOST') },
      { name: 'HUGE.M2', body: adpcmSong('HUGE') },
      { name: 'HUGE.PPC', body: Buffer.alloc(300 * 1024, 1) },
      { name: 'LOFI3.M2', body: LOFI3 },
      { name: 'LOWER.M2', body: adpcmSong('LOWPPC') },
      { name: 'SAMEBASE.M2', body: adpcmSong('XYZ') },
      { name: 'SAMEBASE.PPC', body: PPC },
      { name: 'TESTPPC.PPC', body: PPC },
      { name: 'lowppc.ppc', body: PPC },
    ],
  });
  try {
    // a song that names nothing: one load, and the ROM asked for once
    let state = await open(cdp, 'LOFI3.M2');
    check('LOFI3.M2 opens in the viewer: its title is there, and the player ("このプレイヤーについて") is in the panel', state.shown && state.card.includes('A Day at the Beach') && state.card.includes('このプレイヤーについて'), state.title);
    let loads = await loadsOf(cdp);
    check('a song that names no file is loaded once, with the bundle\'s rhythm image (8192 bytes, not the person\'s)', loads.length === 1 && loads[0].files.length === 0 && loads[0].rom?.length === 8192 && loads[0].rom.sum !== USER_SUM, JSON.stringify(loads));
    check('and the only thing asked for next to it is the ROM, by its name', relative.length === 1 && relative[0].path === 'ym2608_adpcm_rom.bin' && !relative[0].found, JSON.stringify(relative));
    await shot(cdp, 'source-lofi3');
    await close(cdp);

    // a file the song names, spelled as the song says
    relative.length = 0;
    state = await open(cdp, 'ADPCM.M2');
    loads = await loadsOf(cdp);
    check('ADPCM.M2 names TESTPPC: the song is loaded again with it, slot 0, nothing else; two loads in all', loads.length === 2 && loads[0].files.length === 0 && loads[1].files.length === 1 && loads[1].files[0].slot === 0 && loads[1].files[0].bytes === PPC.length, JSON.stringify(loads.map((l) => l.files)));
    check('and the screen has no word about a missing file', !named(state, 'TESTPPC') && !named(state, '付属ファイル'), JSON.stringify(state.notices));
    check('the file was asked for by its name once, after the ROM', relative.map((r) => r.path).join(',') === 'ym2608_adpcm_rom.bin,TESTPPC.PPC', relative.map((r) => r.path).join(','));
    await close(cdp);

    // the folder spells it in lower case
    relative.length = 0;
    state = await open(cdp, 'LOWER.M2');
    loads = await loadsOf(cdp);
    check('LOWER.M2 names LOWPPC and the folder has lowppc.ppc: found by the lower case spelling (the server compares byte for byte)', loads.at(-1).files.length === 1 && !named(state, '付属ファイル'), relative.map((r) => `${r.path}:${r.found ? 'hit' : 'miss'}`).join(' '));
    check('in this order: as written (upper case extension), upper case, lower case', relative.map((r) => r.path).slice(1).join(',') === 'LOWPPC.PPC,lowppc.ppc', relative.map((r) => r.path).join(','));
    await close(cdp);

    // a name that is not there: said once, each spelling asked for once
    relative.length = 0;
    state = await open(cdp, 'GHOST.M2');
    loads = await loadsOf(cdp);
    const asked = relative.map((r) => r.path).slice(1);
    check('GHOST.M2 names a file that is not there: the screen says so, the song is loaded once', named(state, 'GHOST が見つかりません') && loads.length === 1, JSON.stringify(state.notices));
    check('and each spelling was asked for once: as written, lower case, lower case extension (the song\'s own name is the same here)', asked.join(',') === 'GHOST.PPC,ghost.ppc,GHOST.ppc', asked.join(','));
    await close(cdp);

    // a name that cannot be a file name
    relative.length = 0;
    state = await open(cdp, 'EVIL.M2');
    loads = await loadsOf(cdp);
    check('EVIL.M2 names "A/B": not asked for at all (only the ROM is), and the screen says it is not a file name', relative.length === 1 && relative[0].path === 'ym2608_adpcm_rom.bin' && named(state, 'A/B') && named(state, 'ファイル名として使えない') && loads.length === 1, JSON.stringify({ notices: state.notices, relative: relative.map((r) => r.path) }));
    await close(cdp);

    // a file larger than the engine takes
    relative.length = 0;
    state = await open(cdp, 'HUGE.M2');
    loads = await loadsOf(cdp);
    check('HUGE.M2: a bank of 300 KiB is larger than the engine takes: the screen says it was not loaded, no other spelling is asked for, the song is loaded once', named(state, 'HUGE は大きすぎる') && relative.filter((r) => r.path.toUpperCase().startsWith('HUGE')).length === 1 && loads.length === 1, JSON.stringify({ notices: state.notices, relative: relative.map((r) => r.path) }));
    await close(cdp);

    // the song's own name, when the named file is not there
    relative.length = 0;
    state = await open(cdp, 'SAMEBASE.M2');
    loads = await loadsOf(cdp);
    check('SAMEBASE.M2 names XYZ, which is not there, and SAMEBASE.PPC is: found by the song\'s own name', loads.at(-1).files.length === 1 && !named(state, '付属ファイル'), relative.map((r) => `${r.path}:${r.found ? 'hit' : 'miss'}`).join(' '));
    // the next file: nothing of this one's files is carried over (the arrow keys step through the list)
    await close(cdp);
    check('no error in the page console through all of it', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 1c. GME (F8): the seven formats open in the viewer, with the tracks and the voices a song has
if (want('gme')) {
  const gmeFixture = (name) => fs.readFileSync(path.join(here, 'gme-test/fixtures', name));
  const { cdp, relative } = await page({
    list: [
      { name: 'GAME.NSFE', body: gmeFixture('fuzz-seed.nsfe') },
      { name: 'SONG.SPC', body: gmeFixture('fuzz-seed.spc') },
      { name: 'TUNE.GBS', body: gmeFixture('fuzz-seed.gbs') },
      { name: 'NOTSONG.NSF', body: MATLAB },
      { name: 'ROM.GB', body: MATLAB },
    ],
  });
  const tracks = `${CARD}.querySelector('output[aria-label="トラック"]')?.textContent ?? null`;
  try {
    let state = await open(cdp, 'GAME.NSFE', { viewer: false, wait: 3000 });
    check('an NSFE opens in the viewer with the name of the engine (GME), and shows the tracks of the file (the fixture has no words of its own: its NSFE has no auth chunk)', state.card.includes('GME') && (await evaluate(cdp, tracks)) === '1 / 5', `${state.card.slice(0, 120)} | ${await evaluate(cdp, tracks)}`);
    check('it names no file: one load, and nothing asked for next to it', (await loadsOf(cdp)).length === 1 && relative.length === 0, JSON.stringify(relative));
    check('the tone panel is there with no table: the voices have no tones', await evaluate(cdp, `!!${CARD}.querySelector('details summary')`));
    // the next track: the song is loaded again with it
    await evaluate(cdp, `${CARD}.querySelector('button[aria-label="次のトラック"]').click()`);
    await sleep(2500);
    check('the next track loads the song again, and the screen says it is the second of five', (await loadsOf(cdp)).length === 2 && (await evaluate(cdp, tracks)) === '2 / 5', `${(await loadsOf(cdp)).length} | ${await evaluate(cdp, tracks)}`);
    await shot(cdp, 'source-gme-nsfe');
    await close(cdp);
    state = await open(cdp, 'SONG.SPC', { viewer: false, wait: 3000 });
    check('a SPC opens in the viewer, a file of one song with no track control', state.card.includes('GME') && (await evaluate(cdp, tracks)) === null, state.card.slice(0, 120));
    await close(cdp);
    state = await open(cdp, 'TUNE.GBS', { viewer: false, wait: 3000 });
    check('a GBS opens in the viewer', state.card.includes('GME') && state.card.includes('Fuzz game'), state.card.slice(0, 120));
    await close(cdp);
    state = await open(cdp, 'NOTSONG.NSF', { viewer: false, wait: 2500 });
    check('an .nsf that is text is not played: the engine refuses it by its header and the screen says it could not be read as a song', state.card.includes('形式として読めませんでした'), state.card.slice(0, 120));
    await close(cdp);
    // .gb is a Game Boy ROM: the viewer is not the one that takes it
    await dblclick(cdp, byText('ROM.GB'));
    await sleep(2500);
    check('a .gb file is not the FM viewer\'s (it is a Game Boy ROM: the emulator\'s, or the text)', !(await evaluate(cdp, `!!${CARD}?.querySelector('output[aria-label="ループ"]')`)));
    await close(cdp);
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 1b. FMP (F3): its files open in the viewer, and the PVI it names is found next to it
if (want('fmp')) {
  const OZI = fixture('CC0-FMP.OZI');
  const M86 = fixture('CC0-PLAY6.M86');
  const PVI = fixture('TESTPVI.PVI');
  const { cdp, relative } = await page({
    list: [
      { name: 'FMPSONG.OZI', body: OZI },
      { name: 'PLAY6.M86', body: M86 },
      { name: 'TESTPVI.PVI', body: PVI },
      { name: 'NOTSONG.OPI', body: MATLAB },
    ],
  });
  try {
    let state = await open(cdp, 'FMPSONG.OZI');
    check('an FMP song (.ozi) opens in the viewer, with its own title and the name of the engine (FMP) in the bar', state.shown && state.card.includes('CC0 FMP fixture') && state.card.includes('FMP'), state.title);
    let loads = await loadsOf(cdp);
    check('it names TESTPVI: the song is loaded again with it, slot 0, nothing else', loads.length === 2 && loads[0].files.length === 0 && loads[1].files.length === 1 && loads[1].files[0].slot === 0 && loads[1].files[0].bytes === PVI.length, JSON.stringify(loads));
    check('the PVI was asked for by its name with the extension FMP uses, once, after the ROM', relative.map((r) => r.path).join(',') === 'ym2608_adpcm_rom.bin,TESTPVI.PVI', relative.map((r) => r.path).join(','));
    check('and the screen has no word about a missing file, and the player section is there', !named(state, 'TESTPVI') && !named(state, '付属ファイル') && state.card.includes('このプレイヤーについて'), JSON.stringify(state.notices));
    await shot(cdp, 'source-fmp');
    await close(cdp);
    relative.length = 0;
    state = await open(cdp, 'PLAY6.M86');
    loads = await loadsOf(cdp);
    check('a PLAY6 song (.m86) opens in the viewer as FMP, and names no file: one load, only the ROM asked for', state.shown && state.card.includes('CC0 PLAY6 fixture') && loads.length === 1 && relative.length === 1 && relative[0].path === 'ym2608_adpcm_rom.bin', JSON.stringify({ loads, relative }));
    await close(cdp);
    // an .opi that is not an FMP song: the engine refuses it by its header, and the screen says so
    state = await open(cdp, 'NOTSONG.OPI', { viewer: false, wait: 2500 });
    check('an .opi that is text is not played: the engine refuses it by its header and the screen says it could not be read as a song', state.card.includes('形式として読めませんでした'), state.card.slice(0, 120));
    await close(cdp);
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 1c. KSS (F7) and MGS (F14b): a .kss and an .mgs open in the viewer and ask for nothing (MGSDRV is in the engine); what needs a driver that is not opens as it did
if (want('kss')) {
  const KSS = Buffer.from(kssBuilder.threeChipSong());
  const MGS = Buffer.from(kssBuilder.mgsThreeTracks({ title: 'A Test Song' }));
  const { cdp, relative } = await page({
    list: [
      { name: 'THREE.KSS', body: KSS },
      { name: 'NOTKSS.KSS', body: MATLAB },
      { name: 'THREE.MGS', body: MGS },
      { name: 'NOTMGS.MGS', body: MATLAB },
      { name: 'SONG.MPK', body: Buffer.concat([Buffer.from('MPK106\r\n'), Buffer.alloc(200)]) },
      { name: 'SONG.OPX', body: Buffer.alloc(300, 0x11) },
      { name: 'SONG.MBM', body: Buffer.alloc(0x300) },
      { name: 'THEME.BGM', body: Buffer.alloc(300, 0xfe) },
    ],
  });
  try {
    const bad = await open(cdp, 'NOTKSS.KSS', { viewer: false, wait: 2500 });
    check('a .kss that is text is not played: the engine refuses it and the screen says it could not be read as a song', bad.card.includes('形式として読めませんでした'), bad.card.slice(0, 120));
    await close(cdp);
    await sleep(1200);
    const state = await open(cdp, 'THREE.KSS');
    check('a .kss song opens in the viewer, with KSS as the engine in the bar and the channels of the PSG and the SCC listed', state.shown && state.card.includes('KSS') && state.card.includes('PSG1') && state.card.includes('SCC5'), state.card.slice(0, 160));
    const loads = await loadsOf(cdp);
    check('it is loaded once, with no file, and nothing is asked for (no rhythm ROM: the engine has none; it names no file)', loads.length === 1 && loads[0].files.length === 0 && relative.length === 0, JSON.stringify({ loads, relative }));
    check('and the player section is there (the notices of libkss and its parts are the bundle\'s)', state.card.includes('このプレイヤーについて'), state.card.slice(0, 120));
    await shot(cdp, 'source-kss');
    await close(cdp);
    await sleep(1200);
    // an .mgs song opens in the viewer, played by the MGSDRV the engine holds: it asks for no file and no driver, the title is the song's, and the section about the player shows MGSDRV's credit
    const mgs = await open(cdp, 'THREE.MGS');
    check('an .mgs song opens in the viewer, with KSS as the engine and the channels of the PSG and the SCC listed, and its title in the bar', mgs.shown && mgs.card.includes('KSS') && mgs.card.includes('PSG1') && mgs.card.includes('SCC5') && mgs.card.includes('A Test Song'), mgs.card.slice(0, 200));
    const mgsLoads = await loadsOf(cdp);
    check('it is loaded once with no file, and nothing is asked for', mgsLoads.length === 1 && mgsLoads[0].files.length === 0 && relative.length === 0, JSON.stringify({ mgsLoads, relative }));
    await evaluate(cdp, `(() => { const s = ${CARD}?.querySelector('details summary'); if (!s) return false; s.click(); return true; })()`);
    const credited = await waitFor(cdp, `${CARD}.querySelector('details')?.innerText.includes('MGSDRV (C) Ain./Gigamix')`, 15000);
    const about = await evaluate(cdp, `${CARD}.querySelector('details').innerText`);
    check('the player section shows MGSDRV\'s credit, that it is not modified and where it comes from, and the other drivers as not included', credited && ['LicenseRef-MGSDRV', '改造しないまま', 'kss-drivers', 'e8032da38ea8439caca699954fce82b5050bf86f', 'KINROU5・MPK・OPX4KSS・MoonBlaster'].every((needle) => about.includes(needle)), about.slice(0, 200));
    const termsLink = await evaluate(cdp, `[...${CARD}.querySelectorAll('details a')].map((a) => a.getAttribute('href')).find((h) => h.includes('LicenseRef-MGSDRV-gigamix.txt')) ?? null`);
    const terms = termsLink ? await evaluate(cdp, `fetch(${JSON.stringify(termsLink)}).then((r) => r.text())`) : '';
    check('and links the original text of its terms, which the bundle serves', termsLink !== null && terms.includes('MGSDRVの組み込みライセンス') && terms.includes('プログラムは改変しないこと'), String(termsLink));
    await shot(cdp, 'source-mgs-about');
    await close(cdp);
    await sleep(1200);
    const notMgs = await open(cdp, 'NOTMGS.MGS', { viewer: false, wait: 2500 });
    check('an .mgs that is text is not played: the engine refuses it and the screen says it could not be read as a song', notMgs.card.includes('形式として読めませんでした'), notMgs.card.slice(0, 120));
    await close(cdp);
    await sleep(1200);
    // the extensions of the formats whose driver is not in the bundle are not claimed: those files open as they did
    for (const name of ['SONG.MPK', 'SONG.OPX', 'SONG.MBM', 'THEME.BGM']) {
      // a file nothing of the app previews does not open a preview at all: either way, no FM viewer
      await dblclick(cdp, byText(name));
      await sleep(3500);
      check(`${name} is not the FM viewer's (its driver is not in the bundle)`, !(await evaluate(cdp, `!!(${FM1})`)), name);
      if (await evaluate(cdp, `!!${CARD}`)) { await close(cdp); await sleep(1200); }
    await sleep(1200);
    }
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 1d. SysEx voices (F14a): a .syx bank opens in the voice viewer, a key gives the engine a note and the engine makes sound, a .syx that is not a voice dump opens as before
if (want('syx')) {
  const { dx7Voice, tx81zVoice, bulkDump } = await import(pathToFileURL(path.join(here, 'syx-test/voice-builder.mjs')).href);
  // a voice that sounds at once and stops at once when the key is let go
  const sine = (name) => dx7Voice({ name, algorithm: 31, ops: [{ out: 99, rates: [99, 99, 99, 99], levels: [99, 99, 99, 0] }] });
  const BANK = Buffer.from(bulkDump('dx7', Array.from({ length: 32 }, (_, i) => sine(`VOICE ${i + 1}`))));
  const FOUR = Buffer.from(bulkDump('tx81z', Array.from({ length: 32 }, (_, i) => tx81zVoice({ name: `TX ${i + 1}`, algorithm: 7, ops: [{ out: 99, rr: 15 }] }))));
  const EMPTY = Buffer.from([0xf0, 0x43, 0x00, 0x09, 0x20, 0x00, 0xf7]);
  const LIST = [{ name: 'BANK.SYX', body: BANK }, { name: 'FOUR.SYX', body: FOUR }, { name: 'EMPTY.SYX', body: EMPTY }, { name: 'TEXT.SYX', body: MATLAB }];
  // each file in a page of its own (a second preview opened from the same page after the first was closed did not open for a shared extension in this probe)
  let { cdp } = await page({ list: LIST });
  const fresh = async () => {
    cdp.close();
    ({ cdp } = await page({ list: LIST }));
  };
  const KEY = (name) => `${CARD}?.querySelector('button[aria-label="${name}"]')`;
  const NAV = `${CARD}?.querySelectorAll('nav button')`;
  /** A press and a release of a real mouse button on the middle of an element: the gesture the browser wants for a sound. */
  const hold = async (selector, ms) => {
    const at = JSON.parse(await evaluate(cdp, `(() => { const r = ${selector}.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height * 0.8 }); })()`));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await sleep(ms);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  };
  const peaks = () => evaluate(cdp, 'JSON.stringify(window.__peaks)').then(JSON.parse);
  const inputs = () => evaluate(cdp, 'JSON.stringify(window.__inputs)').then(JSON.parse);
  try {
    await evaluate(cdp, 'window.__loads = []');
    await dblclick(cdp, byText('BANK.SYX'));
    check('a DX7 bank opens in the voice viewer: the 32 voices are listed by name', await waitFor(cdp, `(${NAV})?.length === 32`, 45000));
    const state = await text(cdp, '.full-preview-card');
    check('the first voice is open, with its six operators and the algorithm, and the player section is there', state.includes('VOICE 1') && state.includes('OP6') && state.includes('ALG') && state.includes('このプレイヤーについて'), state.slice(0, 200));
    check('the keyboard has its keys, and they wait until the engine has the bank', await waitFor(cdp, `${KEY('C2')} && !${KEY('C2')}.disabled`, 30000));
    const loads = await loadsOf(cdp);
    check('the bank is given to the engine once, as the file is (4104 bytes), with no file next to it', loads.length === 1 && loads[0].song === 4104 && loads[0].files.length === 0, JSON.stringify(loads));
    check('nothing sounds and no key is given before the person presses one', (await inputs()).length === 0 && (await peaks()).every((p) => p === 0), JSON.stringify({ inputs: await inputs(), peaks: (await peaks()).slice(-3) }));
    await hold(KEY('C2'), 900);
    const given = await inputs();
    check('a press of the key C2 gives the engine the note 48, and its release lets the note go', given.length === 2 && given[0].kind === 'note-on' && given[0].note === 48 && given[1].kind === 'note-off' && given[1].note === 48, JSON.stringify(given));
    const after = await peaks();
    check(`the engine made sound while the key was held${plain ? ' (silent run: the blocks are made all the same)' : ''}`, Math.max(0, ...after) > 1000, `peak ${Math.max(0, ...after)}`);
    await sleep(1500);
    const tail = (await peaks()).slice(-3);
    check('and it is quiet again after the release', tail.length === 3 && tail.every((p) => p === 0), JSON.stringify(tail));
    // a voice of the list is the voice the engine plays from then on
    await evaluate(cdp, `${NAV}[4].click()`);
    await sleep(300);
    const chosen = (await inputs()).at(-1);
    check('choosing the fifth voice tells the engine so, and the screen shows it', chosen.kind === 'voice' && chosen.index === 4 && (await text(cdp, '.full-preview-card')).includes('VOICE 5'), JSON.stringify(chosen));
    await shot(cdp, 'source-syx');
    await close(cdp);
    await sleep(1200);
  } finally { /* the page is kept for the next opens */ }
  try {
    // four operators
    await fresh();
    await dblclick(cdp, byText('FOUR.SYX'));
    check('a bank of the four-operator machines opens in the voice viewer, with the diagram of the algorithm', await waitFor(cdp, `(${NAV})?.length === 32 && !!${CARD}.querySelector('svg[role="img"]')`, 45000));
    check('its keys wait for the engine as well', await waitFor(cdp, `${KEY('C2')} && !${KEY('C2')}.disabled`, 30000));
    await hold(KEY('A2'), 900);
    const four = await inputs();
    const heard = await peaks();
    check('a press of the key A2 gives the engine the note 57, and the engine makes sound at the chip\'s own rate', four[0]?.kind === 'note-on' && four[0].note === 57 && Math.max(0, ...heard) > 1000, JSON.stringify({ four, peak: Math.max(0, ...heard) }));
    await close(cdp);
    await sleep(1200);
  } finally { /* the page is kept for the next opens */ }
  try {
    // a dump with no voice says so, and a .syx that is text is not the viewer's (it opens as before: no FM viewer)
    await fresh();
    await dblclick(cdp, byText('EMPTY.SYX'));
    check('a voice dump with no voice in it says that no voice could be read', await waitFor(cdp, `!!${CARD} && ${CARD}.textContent.includes('読める音色がありません')`, 30000), (await text(cdp, '.full-preview-card').catch(() => '')).slice(0, 120));
    await close(cdp);
    await sleep(1200);
    await dblclick(cdp, byText('TEXT.SYX'));
    await sleep(3500);
    check('a .syx that is text is not the voice viewer\'s', !(await evaluate(cdp, `!!(${NAV})?.length`)) && !(await evaluate(cdp, `!!${KEY('C2')}`)), 'TEXT.SYX');
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 1c. MDX (F6): a song opens in the viewer, the PDX it names is found next to it, and the other .mdx is text
// (each song in a page of its own: a second preview opened from the same page after the first was closed did not open for a shared extension in this probe)
if (want('mdx')) {
  const { sampleSongs, samplePdx, buildMdx, END, NOTE, C, SINE } = await import(pathToFileURL(path.join(here, 'mdx-test/song-builder.mjs')).href);
  const songs = sampleSongs();
  const PDX = Buffer.from(samplePdx());
  const lonely = Buffer.from(buildMdx({ title: 'names a ghost', pdx: 'GHOST', tracks: [[...NOTE(4, C, 24), ...END()]], voices: [{ num: 0, voice: SINE }] }));
  const PAGE = Buffer.from('---\ntitle: Hello\n---\n\n# Hello\n\nSome *Markdown* with a <Chart data={[1, 2, 3]} /> in it.\n');
  const list = [
    { name: 'LONELY.MDX', body: lonely },
    { name: 'MDXSONG.MDX', body: Buffer.from(songs['pcm-basic']) },
    { name: 'PAGE.MDX', body: PAGE },
    { name: 'PCMTEST.PDX', body: PDX },
  ];
  {
    const { cdp, relative } = await page({ list });
    try {
      let state = await open(cdp, 'MDXSONG.MDX');
      check('an MDX song opens in the viewer, with its own title and the name of the engine (MDX) in the bar', state.shown && state.card.includes('pcm basic') && state.card.includes('MDX'), state.title);
      const loads = await loadsOf(cdp);
      check('it names PCMTEST: the song is loaded again with the PDX, slot 0, nothing else', loads.length === 2 && loads[0].files.length === 0 && loads[1].files.length === 1 && loads[1].files[0].slot === 0 && loads[1].files[0].bytes === PDX.length, JSON.stringify(loads));
      check('the PDX was asked for by its name with the extension PDX, once, and nothing else was (the engine has no rhythm ROM to ask for)', relative.map((r) => r.path).join(',') === 'PCMTEST.PDX' && relative[0].found, relative.map((r) => r.path).join(','));
      check('and the screen has no word about a missing file, the song is given no rhythm image, and the player section is there', !named(state, 'PCMTEST') && !named(state, '付属ファイル') && loads.every((l) => l.rom === 'absent') && state.card.includes('このプレイヤーについて'), JSON.stringify({ notices: state.notices, roms: loads.map((l) => l.rom) }));
      check('the channels are the OPM\'s: eight FM channels and the one PCM track (the PCM8 mode\'s others are listed when a song uses them)', await evaluate(cdp, `[...${CARD}.querySelectorAll('[aria-label$="をミュート"]')].map((b) => b.getAttribute('aria-label').replace('をミュート', '').trim()).join(',')`) === 'FM1,FM2,FM3,FM4,FM5,FM6,FM7,FM8,PCM1', 'the mute buttons');
      await shot(cdp, 'source-mdx');
      check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
    } finally { cdp.close(); }
  }
  {
    // M2: the second song is opened in the same page, after the first has been closed
    const { cdp, relative } = await page({ list });
    try {
      await open(cdp, 'MDXSONG.MDX');
      await close(cdp);
      relative.length = 0;
      const state = await open(cdp, 'LONELY.MDX');
      const loads = await loadsOf(cdp);
      check('a song that names a PDX that is not there: the screen says so, the song is loaded once', named(state, 'GHOST が見つかりません') && loads.length === 1, JSON.stringify(state.notices));
      check('and each spelling was asked for once: as written, lower case, lower case extension, then the song\'s own name', relative.map((r) => r.path).join(',') === 'GHOST.PDX,ghost.pdx,GHOST.pdx,LONELY.PDX,lonely.pdx', relative.map((r) => r.path).join(','));
    } finally { cdp.close(); }
  }
  {
    // the other .mdx: Markdown with JSX opens as the text it is
    const { cdp } = await page({ list });
    try {
      const state = await open(cdp, 'PAGE.MDX', { viewer: false, wait: 1500 });
      check('a Markdown .mdx is not taken by the FM viewer: it opens as text', !state.viewerHere && state.card.includes('Chart'), state.card.slice(0, 120));
    } finally { cdp.close(); }
  }
}

// ═════════════════════════════════════════════════════ 1d. MUCOM88 MML (F14c): a .muc opens in the viewer and says it is an approximation, what it does not play is said with its place, and other text called .muc is text
if (want('muc')) {
  const mucSong = (name) => fs.readFileSync(path.join(here, 'muc-test/songs', name));
  const PROSE = Buffer.from('# Notes\n\nA list of things to do: t2 o3.\nB nothing here is music.\n');
  const list = [
    { name: 'SINGLE.MUC', body: mucSong('single.muc') },
    { name: 'ERRORS.MUC', body: mucSong('errors.muc') },
    { name: 'SJIS.MUC', body: mucSong('sjis.muc') },
    { name: 'NOTES.MUC', body: PROSE },
  ];
  const memoOf = (cdp) => evaluate(cdp, `${CARD}.querySelector('details')?.textContent ?? ''`);
  {
    const { cdp, relative } = await page({ list });
    try {
      const state = await open(cdp, 'SINGLE.MUC');
      check('a MUCOM88 MML song opens in the viewer, with its own title and the engine\'s name (互換・近似) beside the chips', state.shown && state.card.includes('Single note') && state.card.includes('MUCOM88 MML (互換・近似)'), state.title);
      const memo = await memoOf(cdp);
      check('the header says it is an approximation in a line of its own, outside the closed memo, before anything is played', await evaluate(cdp, `(() => { const n = ${CARD}.querySelector('section [role="note"]'); return !!n && n.textContent.includes('近似') && !n.closest('details'); })()`), 'the note');
      check('the memo begins by saying this is an approximation of the original, and has the file\'s own comment', memo.includes('近似') && memo.includes('one FM note, A4, in a sine'), memo.slice(0, 160));
      check('the song asks for no file but the rhythm image (the engine has no companions), and the player section is there', relative.every((r) => r.path === 'ym2608_adpcm_rom.bin') && state.card.includes('このプレイヤーについて'), relative.map((r) => r.path).join(','));
      check('the channels are the YM2608\'s: FM, SSG, the rhythm and the ADPCM', await evaluate(cdp, `[...${CARD}.querySelectorAll('[aria-label$="をミュート"]')].map((b) => b.getAttribute('aria-label').replace('をミュート', '').trim()).join(',')`) === 'FM1,FM2,FM3,FM4,FM5,FM6,SSG1,SSG2,SSG3,RHY,PCM', 'the mute buttons');
      await shot(cdp, 'source-muc');
      check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
    } finally { cdp.close(); }
  }
  {
    const { cdp } = await page({ list });
    try {
      await open(cdp, 'ERRORS.MUC');
      const memo = await memoOf(cdp);
      check('and the header counts what is not played and what is wrong without the memo being opened', await evaluate(cdp, `(${CARD}.querySelector('section [role="note"]')?.textContent ?? '').includes('未対応のコマンド') && (${CARD}.querySelector('section [role="note"]')?.textContent ?? '').includes('エラー')`), 'the note');
      check('a file with mistakes says each one with its line and column, and says what is not supported in words', memo.includes('行 11 桁 31') && memo.includes('このコマンドは未対応') && memo.includes('行 11 桁 23'), memo.slice(0, 400));
    } finally { cdp.close(); }
  }
  {
    const { cdp } = await page({ list });
    try {
      await open(cdp, 'SJIS.MUC');
      const memo = await memoOf(cdp);
      check('a Shift_JIS file is read: the title and the comment are the file\'s own', (await text(cdp, '.full-preview-card')).includes('日本語のタイトル') && memo.includes('コメント'), memo.slice(0, 120));
    } finally { cdp.close(); }
  }
  {
    const { cdp } = await page({ list });
    try {
      const state = await open(cdp, 'NOTES.MUC', { viewer: false, wait: 1500 });
      check('prose called .muc is not taken by the FM viewer: it opens as text', !state.viewerHere && state.card.includes('nothing here is music'), state.card.slice(0, 120));
    } finally { cdp.close(); }
  }
}

// ═════════════════════════════════════════════════════ 1e. VGM (F5) and Furnace (F10): the files open in the viewer
if (want('vgm')) {
  const vgmFixture = (name) => fs.readFileSync(path.join(here, 'vgm-test/fixtures', name));
  const { cdp } = await page({ list: [{ name: 'OPN.VGM', body: vgmFixture('opn.vgm') }, { name: 'RAW.GYM', body: vgmFixture('raw.gym') }, { name: 'V3.S98', body: vgmFixture('v3.s98') }, { name: 'NOTSONG.VGM', body: MATLAB }] });
  try {
    for (const name of ['OPN.VGM', 'RAW.GYM', 'V3.S98']) {
      const state = await open(cdp, name, { viewer: false, wait: 3000 });
      check(`${name} opens in the viewer (the card has the player section) and is not "could not be read"`, state.card.includes('このプレイヤーについて') && !state.card.includes('形式として読めませんでした'), state.card.slice(0, 160));
      await close(cdp);
      await sleep(600);
    }
    const bad = await open(cdp, 'NOTSONG.VGM', { viewer: false, wait: 2500 });
    check('a .vgm that is text is not played: the screen says it could not be read as a song', bad.card.includes('形式として読めませんでした'), bad.card.slice(0, 120));
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

if (want('furnace')) {
  const furFixture = (name) => fs.readFileSync(path.join(here, 'furnace-test/fixtures', name));
  const { cdp } = await page({ list: [{ name: 'GENESIS.FUR', body: furFixture('genesis.fur') }, { name: 'GENESIS.DMF', body: furFixture('genesis.dmf') }, { name: 'NOTSONG.FUR', body: MATLAB }] });
  try {
    for (const name of ['GENESIS.FUR', 'GENESIS.DMF']) {
      const state = await open(cdp, name, { viewer: false, wait: 3000 });
      check(`${name} opens in the viewer (the card has the player section) and is not "could not be read"`, state.card.includes('このプレイヤーについて') && !state.card.includes('形式として読めませんでした'), state.card.slice(0, 160));
      await close(cdp);
      await sleep(600);
    }
    const bad = await open(cdp, 'NOTSONG.FUR', { viewer: false, wait: 2500 });
    // .fur is a shared extension with a sniff (furnaceSniff.ts): what is not a Furnace module is not the FM viewer's, and opens as the text it is
    check('a .fur that is text is not taken by the FM viewer (the sniff): it opens as text', !bad.viewerHere && bad.card.includes('linspace') && !bad.card.includes('形式として読めませんでした'), bad.card.slice(0, 120));
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 2. the ROM of the person's
if (want('rom')) for (const [label, rom, expectation] of [
  ['an 8192-byte ROM', userRom, { given: true }],
  ['a ROM of 8191 bytes', userRom.subarray(0, 8191), { given: false, notice: 'は 8192 バイトではないので使いません' }],
  ['a ROM of 100000 bytes', Buffer.alloc(100000, 3), { given: false, notice: 'は 8192 バイトではないので使いません' }],
  ['a ROM of 8192 bytes that are all one value', Buffer.alloc(8192, 0x55), { given: false, notice: '中身がすべて同じ値' }],
  ['no ROM', null, { given: false, notice: null }],
]) {
  const { cdp, relative } = await page({ list: [{ name: 'LOFI3.M2', body: LOFI3 }, ...(rom ? [{ name: 'ym2608_adpcm_rom.bin', body: rom }] : [])] });
  try {
    const state = await open(cdp, 'LOFI3.M2');
    const loads = await loadsOf(cdp);
    const sent = loads.at(-1)?.rom;
    if (expectation.given) check(`${label}: given to the engine as it is (8192 bytes, its own sum)`, loads.length === 1 && sent?.length === 8192 && sent.sum === USER_SUM, JSON.stringify(sent));
    else check(`${label}: not given to the engine, which gets the bundle's image`, loads.length === 1 && sent?.length === 8192 && sent.sum !== USER_SUM, JSON.stringify(sent));
    if (expectation.notice) check(`${label}: the screen says it is not used`, named(state, expectation.notice), JSON.stringify(state.notices));
    else check(`${label}: the screen says nothing against it`, !named(state, 'ym2608_adpcm_rom.bin'), JSON.stringify(state.notices));
    check(`${label}: the ROM was asked for once`, relative.filter((r) => r.path === 'ym2608_adpcm_rom.bin').length === 1);
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 2a. M2: songs of one shared extension opened one after another in one page, each closed at once
if (want('cycle')) {
  const { sampleSongs } = await import(pathToFileURL(path.join(here, 'mdx-test/song-builder.mjs')).href);
  const song = Buffer.from(sampleSongs()['pcm-basic']);
  const { cdp } = await page({ list: ['A', 'B', 'C'].map((n) => ({ name: `${n}.MDX`, body: song })) });
  try {
    let opened = 0;
    const bad = [];
    for (let round = 0; round < 3; round++) for (const name of ['A.MDX', 'B.MDX', 'C.MDX']) {
      try { await open(cdp, name, { wait: 200 }); opened++; await key(cdp, 'Escape'); await waitFor(cdp, `!${CARD}`, 8000); } catch (error) { bad.push(`${round}:${name}`); break; }
    }
    check('nine double clicks on three .mdx songs in one page, each preview closed at once: all nine open', opened === 9 && bad.length === 0, bad.join(' '));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 2b. `.m2` is Macaulay2's source too, `.mz` is not PMD's alone
if (want('m2')) {
  const MACAULAY2 = Buffer.from('R = QQ[x,y,z]\nI = ideal(x^2 - y*z, x*y - z^2)\nres I\n');
  const { cdp } = await page({ list: [{ name: 'ring.m2', body: MACAULAY2 }, { name: 'song.m2', body: LOFI3 }, { name: 'song.mz', body: LOFI3 }, { name: 'x.mz', body: MACAULAY2 }] });
  try {
    const ring = await open(cdp, 'ring.m2', { viewer: false, wait: 1500 });
    const shown = await waitFor(cdp, `${CARD}?.innerText.includes('QQ[x,y,z]') || ${CARD}?.querySelector('.monaco-editor') !== null`, 60000);
    check('ring.m2 (Macaulay2 source) opens as text: no FM viewer, no "could not be read as a song" in red', !ring.viewerHere && shown && !(await text(cdp, '.full-preview-card')).includes('形式として読めませんでした'), ring.card.slice(0, 100));
    await close(cdp);
    const mz = await open(cdp, 'x.mz', { viewer: false, wait: 1500 });
    check('x.mz that is text is not taken by the FM viewer either', !mz.viewerHere && !(await text(cdp, '.full-preview-card')).includes('形式として読めませんでした'));
    await close(cdp);
    for (const name of ['song.m2', 'song.mz']) {
      const song = await open(cdp, name);
      check(`${name} that is a PMD song opens in the viewer`, song.shown && song.card.includes('A Day at the Beach'), song.title);
      await close(cdp);
    }
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 2c. a ROM request that never answers holds the song up for the time the viewer waits, not 30 s
if (want('hold')) {
  const { cdp, relative } = await page({ list: [{ name: 'LOFI3.M2', body: LOFI3 }], holdRom: true });
  try {
    const started = Date.now();
    await dblclick(cdp, byText('LOFI3.M2'));
    const shown = await waitFor(cdp, `!!(${FM1})`, 45000);
    const took = Date.now() - started;
    const loads = await loadsOf(cdp);
    check('the ROM\'s request is held and never answered: the viewer appears after about 10 s (not 30)', shown && took >= 8000 && took <= 20000, `${took} ms`);
    check('and the song is loaded once, with the bundle\'s image', loads.length === 1 && loads[0].rom?.length === 8192 && loads[0].rom.sum !== USER_SUM, JSON.stringify(loads));
    check('the ROM was asked for once', relative.filter((r) => r.path === 'ym2608_adpcm_rom.bin').length === 1);
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 2d. stepping quickly through songs: the search of a song that is left stops
if (want('rapid')) {
  const songs = Array.from({ length: 6 }, (_, i) => ({ name: `S${i}.M2`, body: adpcmSong('GHOST') }));
  const { cdp, relative } = await page({ list: songs, delayMs: 400 });
  try {
    await open(cdp, 'S0.M2', { wait: 100 });
    const titles = `[...document.querySelectorAll('.full-preview-card .full-preview-title')].map((e) => e.textContent)`;
    const titleNow = `${titles}.pop()`;
    // when each song was gone from the page (its card has slid out and been removed): a request made for it after that is a search that went on
    const leftAt = {};
    for (let i = 1; i < 6; i++) {
      await sleep(350);
      await key(cdp, 'ArrowRight');
      if (!(await waitFor(cdp, `${titleNow} === 'S${i}.M2'`, 15000))) throw new Error(`the preview did not step to S${i}.M2`);
      if (!(await waitFor(cdp, `!${titles}.includes('S${i - 1}.M2')`, 15000))) throw new Error(`the card of S${i - 1}.M2 did not go`);
      leftAt[`S${i - 1}.M2`] = Date.now();
    }
    await sleep(6000);
    const per = Object.fromEntries(songs.map((song) => [song.name, relative.filter((r) => r.song === song.name).length]));
    const SLACK_MS = 500;
    const late = Object.fromEntries(Object.entries(leftAt).map(([name, at]) => [name, relative.filter((r) => r.song === name && r.at > at + SLACK_MS).length]));
    check('no song that was left asked for anything more once its card was gone from the page (500 ms of slack for the events)', Object.values(late).every((n) => n === 0), JSON.stringify({ late, per }));
    check('the song that stayed looked for all its names (6 requests: the ROM, three spellings, the song\'s own two)', per['S5.M2'] === 6, JSON.stringify(per));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 3. `.m`: a PMD song, and text that is called `.m`
if (want('dotm')) {
  const { cdp } = await page({
    list: [
      { name: 'Greeter.m', body: OBJC },
      { name: 'empty.m', body: Buffer.alloc(0) },
      { name: 'hello.m', body: MERCURY },
      { name: 'plot.m', body: MATLAB },
      { name: 'song.m', body: LOFI3 },
      { name: 'utf16.m', body: UTF16BE },
    ],
  });
  try {
    const song = await open(cdp, 'song.m');
    check('a `.m` file that is a PMD song opens in the viewer', song.shown && song.card.includes('A Day at the Beach'), song.title);
    await close(cdp);
    for (const [name, needle] of [['plot.m', 'linspace'], ['Greeter.m', 'Foundation'], ['hello.m', 'module hello']]) {
      const state = await open(cdp, name, { viewer: false, wait: 1500 });
      const shown = await waitFor(cdp, `${CARD}?.innerText.includes(${JSON.stringify(needle)}) || ${CARD}?.querySelector('.monaco-editor') !== null`, 60000);
      check(`${name} (text) opens as text, not in the FM viewer`, !state.viewerHere && shown, state.card.slice(0, 100));
      await close(cdp);
    }
    const empty = await open(cdp, 'empty.m', { viewer: false, wait: 1500 });
    check('an empty `.m` file is not taken by the FM viewer', !empty.viewerHere);
    await close(cdp);
    const utf16 = await open(cdp, 'utf16.m', { viewer: false, wait: 1500 });
    check('UTF-16 text without a byte order mark, called `.m`, is not taken by the FM viewer', !utf16.viewerHere);
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 4. "about this player"
const bundle = path.join(app, 'public/libs/fm-audio');
const realNotices = fs.readFileSync(path.join(bundle, 'notices.json'));
const realList = JSON.parse(fs.readFileSync(path.join(bundle, 'bundle.json'), 'utf8'));
const sha256 = (buffer) => import('node:crypto').then(({ createHash }) => createHash('sha256').update(buffer).digest('hex'));
const openAbout = async (cdp) => {
  const opened = await evaluate(cdp, `(() => { const s = ${CARD}?.querySelector('details summary'); if (!s) return false; s.click(); return true; })()`);
  return opened;
};
if (want('about')) {
  const { cdp } = await page({ list: [{ name: 'LOFI3.M2', body: LOFI3 }] });
  try {
    await open(cdp, 'LOFI3.M2');
    check('the section is closed and has asked for nothing until it is opened', await evaluate(cdp, `${CARD}.querySelector('details')?.open === false`));
    const asked0 = await evaluate(cdp, `performance.getEntriesByType('resource').some((e) => e.name.includes('notices.json'))`);
    check('notices.json has not been requested before the section is opened', asked0 === false);
    await openAbout(cdp);
    const ready = await waitFor(cdp, `${CARD}.querySelector('details')?.innerText.includes('KAJA')`, 15000);
    const body = await evaluate(cdp, `${CARD}.querySelector('details').innerText`);
    check('opened, it shows the engine, the licence, the copyright, the upstream and the statement of where PMD comes from', ready && ['PMD (98fmplayer のドライバと libopna・ymfm)', 'BSD-2-Clause', 'BSD-3-Clause', 'github.com/aaronsgiles/ymfm', 'Takamichi Horikawa', 'github.com/myon98/98fmplayer', '4fa914e4b2b994cb3ccf92d571a20a7cdf1fe36a', '再実装', '2019-12-25', 'pmd_ssgeff.h'].every((needle) => body.includes(needle)), body.slice(0, 160));
    check('it shows the substitute rhythm samples as the file lists them, and the offer of the source, and says nothing of its own about their licence', body.includes('リズム音源の代替サンプル') && body.includes('rhythm/synth.py') && body.includes('fm-audio-sources.tar.gz') && body.includes('/libs/fm-audio-sources.tar.gz') && body.includes('CC0-1.0'));
    const links = await evaluate(cdp, `[...${CARD}.querySelectorAll('details a')].map((a) => ({ href: a.getAttribute('href'), target: a.target, rel: a.rel }))`);
    check('every link is https or a file of the bundle with its digest, and opens away from the page safely', links.length >= 6 && links.every((l) => /^(https:\/\/|\/libs\/fm-audio\/[A-Za-z0-9_./-]+\?v=[0-9a-f]{16}$)/.test(l.href) && l.target === '_blank' && l.rel === 'noopener noreferrer'), JSON.stringify(links.map((l) => l.href)));
    const notice = links.find((l) => l.href.includes('THIRD_PARTY_NOTICES.txt'));
    const fetched = notice ? await evaluate(cdp, `fetch(${JSON.stringify(notice.href)}).then((r) => r.text()).then((t) => t.length)`) : 0;
    check('the notice-file link gives the bundle\'s THIRD_PARTY_NOTICES.txt', fetched > 50000, `${fetched} bytes`);
    await shot(cdp, 'source-about');
    check('no error in the page console', cdp.errors().length === 0, cdp.errors().join(' | ').slice(0, 400));
  } finally { cdp.close(); }
}
if (want('about')) {
  // notices.json that cannot be had: the section says so and the viewer goes on
  const { cdp } = await page({ list: [{ name: 'LOFI3.M2', body: LOFI3 }], appRoutes: (url) => (url.pathname.endsWith('/notices.json') ? { status: 500, body: 'nope', contentType: 'text/plain' } : undefined) });
  try {
    await open(cdp, 'LOFI3.M2');
    await openAbout(cdp);
    const said = await waitFor(cdp, `${CARD}.querySelector('details')?.innerText.includes('取得できませんでした')`, 15000);
    check('a notices.json that answers 500: the section says it could not be had', said);
    check('and the viewer goes on: the channels are there and the play button is', await evaluate(cdp, `!!(${FM1}) && !!${CARD}.querySelector('button[aria-label]')`));
  } finally { cdp.close(); }
}
if (want('about')) {
  // a notices.json that is another file than the list says
  const other = Buffer.from(JSON.stringify({ engines: [{ id: 'pmd', title: 'not the bundle\'s' }] }));
  const { cdp } = await page({ list: [{ name: 'LOFI3.M2', body: LOFI3 }], appRoutes: (url) => (url.pathname.endsWith('/notices.json') ? { status: 200, body: other, contentType: 'application/json' } : undefined) });
  try {
    await open(cdp, 'LOFI3.M2');
    await openAbout(cdp);
    const said = await waitFor(cdp, `${CARD}.querySelector('details')?.innerText.includes('取得できませんでした')`, 15000);
    const body = await evaluate(cdp, `${CARD}.querySelector('details').innerText`);
    check('a notices.json that is not the file the list names: not shown (the digest differs)', said && !body.includes('not the bundle'));
  } finally { cdp.close(); }
}
if (want('about')) {
  // a hostile notices.json with a list that names it: shown as text, and as nothing else
  const hostile = Buffer.from(JSON.stringify({
    engines: [{ id: 'pmd', title: '<img src=x onerror="window.__hit=1">', license_expression: '<script>window.__hit=2</script>', upstreams: ['u'] }],
    upstreams: { u: { name: '<b>bold</b>', license: 'L', copyright: '<a href="javascript:window.__hit=3">x</a>', repo: 'javascript:window.__hit=4', commit: 'c', provenance: { ja: ['<iframe src="//evil.test"></iframe>', 'x'.repeat(200000)], en: [] }, license_text: 'javascript:window.__hit=5' } },
    source_offer: { path: '"><img src=x onerror=window.__hit=6>', asset: 'a' },
  }));
  const list = JSON.parse(JSON.stringify(realList));
  list.files['notices.json'] = { sha256: await sha256(hostile), size: hostile.length };
  const { cdp } = await page({
    list: [{ name: 'LOFI3.M2', body: LOFI3 }],
    appRoutes: (url) => {
      if (url.pathname.endsWith('/bundle.json')) return { status: 200, body: JSON.stringify(list), contentType: 'application/json' };
      if (url.pathname.endsWith('/notices.json')) return { status: 200, body: hostile, contentType: 'application/json' };
      return undefined;
    },
  });
  try {
    await open(cdp, 'LOFI3.M2');
    await openAbout(cdp);
    const shown = await waitFor(cdp, `${CARD}.querySelector('details')?.innerText.includes('<img src=x')`, 15000);
    const facts = await evaluate(cdp, `(() => { const d = ${CARD}.querySelector('details'); return { tags: [...d.querySelectorAll('*')].map((e) => e.tagName.toLowerCase()), hrefs: [...d.querySelectorAll('a')].map((a) => a.getAttribute('href')), hit: window.__hit ?? null, length: d.innerText.length, frames: document.querySelectorAll('iframe').length }; })()`);
    check('a hostile notices.json (its digest in the list): its markup is shown as text', shown);
    check('and it makes no image, script, frame or bold element, no javascript: link, runs nothing, and its long line is cut', !facts.tags.some((t) => ['img', 'script', 'iframe', 'b'].includes(t)) && facts.hrefs.every((h) => !/^javascript:/i.test(h)) && facts.hit === null && facts.length < 6000, JSON.stringify({ hrefs: facts.hrefs, hit: facts.hit, length: facts.length }));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 5. the layout in a short window, a narrow one and a high-DPI one
if (want('layout')) for (const [label, size, mobile] of [['1440x1000', [1440, 1000]], ['800x500 (short)', [800, 500]], ['1000x420 (very short)', [1000, 420]], ['1200x300 (extremely short)', [1200, 300]], ['390x844 (a phone)', [390, 844], true]]) {
  const { cdp } = await page({ list: [{ name: 'ADPCM.M2', body: adpcmSong('TESTPPC') }, { name: 'TESTPPC.PPC', body: PPC }], size, mobile });
  try {
    const state = await open(cdp, 'ADPCM.M2', { wait: 1500 });
    const box = await evaluate(cdp, `(() => {
      const card = ${CARD}; const root = card.querySelector('.vw-shell');
      const c = card.getBoundingClientRect(), r = root.getBoundingClientRect();
      const scrollers = [...card.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)).length;
      // what the person needs to reach without scrolling: the play button and the stage's first row
      const play = card.querySelector('button[aria-label="再生"], button[aria-label="無音で再生 (状態だけ進める)"]')?.getBoundingClientRect();
      const row = card.querySelector('[aria-label="FM1 をミュート"]')?.getBoundingClientRect();
      return { playInside: play ? Math.round(c.bottom - play.bottom) : null, rowInside: row ? Math.round(c.bottom - row.bottom) : null, card: [Math.round(c.width), Math.round(c.height)], viewer: [Math.round(r.width), Math.round(r.height)], rootBottomPastCard: Math.round(r.bottom - c.bottom), pageScrollWidth: document.documentElement.scrollWidth, innerWidth: innerWidth, scrollers, minHeight: getComputedStyle(root).minHeight };
    })()`);
    check(`${label}: the viewer is in the preview and the page does not scroll sideways`, state.shown && box.pageScrollWidth <= box.innerWidth, JSON.stringify(box));
    // a window at least 500 px high is a requirement; a lower one is a measurement (the preview's own header and, on plain HTTP, the notice about
    // there being no sound take the card's height first, and the viewer is what is left: 36 px at 300 px)
    const required = size[1] >= 500;
    check(`${label}: ${required ? 'the viewer does not run past the preview\'s bottom edge, and the play button and the first channel\'s row are inside the card' : 'measured (not a requirement): the viewer does not run past the preview\'s bottom edge'}`,
      required ? box.rootBottomPastCard <= 1 && box.playInside !== null && box.playInside >= 0 && (box.rowInside === null || box.rowInside >= 0) : true, JSON.stringify(box));
    await shot(cdp, `source-${label.replace(/[^0-9a-z]+/gi, '-')}`);
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 6. stepping to the next file, and links
if (want('step')) {
  const { cdp, relative } = await page({ list: [{ name: 'A-GHOST.M2', body: adpcmSong('GHOST') }, { name: 'B-FOUND.M2', body: adpcmSong('TESTPPC') }, { name: 'TESTPPC.PPC', body: PPC }] });
  try {
    await open(cdp, 'A-GHOST.M2');
    const first = (await loadsOf(cdp)).length;
    await key(cdp, 'ArrowRight');
    await waitFor(cdp, `${CARD}?.querySelector('.full-preview-title')?.textContent === 'B-FOUND.M2' || [...document.querySelectorAll('.full-preview-card')].pop()?.textContent.includes('B-FOUND')`, 20000);
    await sleep(3500);
    const notices = await evaluate(cdp, `[...document.querySelectorAll('.full-preview-card')].pop().querySelectorAll('[class*="notices"] p') && [...[...document.querySelectorAll('.full-preview-card')].pop().querySelectorAll('[class*="notices"] p')].map((p) => p.textContent.trim())`);
    const loads = await loadsOf(cdp);
    check('stepping to the next file: its own song is loaded (with its file), and nothing of the first song\'s notices is on it', first === 1 && loads.at(-1).files.length === 1 && !notices.some((line) => line.includes('GHOST')), JSON.stringify({ first, loads: loads.map((l) => l.files.length), notices }));
    check('the second song asked for its own file once', relative.filter((r) => r.song === 'B-FOUND.M2' && r.path === 'TESTPPC.PPC').length === 1, relative.map((r) => `${r.song}:${r.path}`).join(' '));
  } finally { cdp.close(); }
}

// ═════════════════════════════════════════════════════ 7. through a share link
if (want('share')) {
  // A folder share (its own folder is the share's root): the song's neighbours are the share's own files. And a share of one file.
  const TOKEN = 'k7Qm2xR9vB4n';
  const SHARE = `/api/v1/public/shares/${TOKEN}`;
  const UUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const folder = [
    { name: 'ADPCM.M2', is_dir: false, size: adpcmSong('TESTPPC').length, mtime: 1760000000, file_uuid: UUID(902), mime_type: 'application/octet-stream' },
    { name: 'TESTPPC.PPC', is_dir: false, size: PPC.length, mtime: 1760000000, file_uuid: UUID(903), mime_type: 'application/octet-stream' },
  ];
  const bytes = { [UUID(902)]: adpcmSong('TESTPPC'), [UUID(903)]: PPC, [UUID(950)]: adpcmSong('TESTPPC') };
  const relative = [];
  for (const [label, info] of [
    ['a folder share', { name: 'songs', is_dir: true, size: 4096, mtime: 1760000000, file_uuid: UUID(900), has_password: false, expires_at: 1770000000, allow_write: false, allow_photo_mode: false }],
    ['a share of one file', { name: 'ADPCM.M2', is_dir: false, size: adpcmSong('TESTPPC').length, mtime: 1760000000, file_uuid: UUID(950), mime_type: 'application/octet-stream', has_password: false, expires_at: 1770000000 }],
  ]) {
    relative.length = 0;
    const cdp = await launch({ dir: shotsDir, width: 1440, height: 1000, extraArgs: plain ? ['--host-resolver-rules=MAP fm.test 127.0.0.1'] : [] });
    try {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('rag-theme', 'dark'); localStorage.setItem('i18nextLng', 'ja'); } catch (e) {} window.__loads = []; const O = window.Worker; window.Worker = class extends O { constructor(...a) { super(...a); const p = this.postMessage.bind(this); this.postMessage = (m, t) => { if (m && m.type === 'load') window.__loads.push({ files: (m.files || []).length }); return p(m, t); }; } };` });
      const json = (o, status = 200) => ({ status, body: JSON.stringify(o), contentType: 'application/json' });
      await mockApi(cdp, {
        inodesByParent: { 1: [] },
        routes: (url) => {
          const p = url.pathname;
          if (!p.startsWith(SHARE)) return undefined;
          const sub = p.slice(SHARE.length);
          if (sub === '/info') return json(info);
          if (sub === '/children') return json(url.searchParams.get('uuid') === UUID(900) ? folder : []);
          const m = sub.match(/^\/files\/([^/]+)(\/relative)?$/);
          if (m && !m[2]) return bytes[m[1]] ? { status: 200, body: bytes[m[1]], contentType: 'application/octet-stream', headers: [{ name: 'Content-Length', value: String(bytes[m[1]].length) }] } : json({ error: 'not_found' }, 404);
          if (m && m[2]) {
            const wanted = url.searchParams.get('path') ?? '';
            relative.push(wanted);
            if (!info.is_dir) return json({ error: 'bad_request', message: 'Share is a single file' }, 400);
            const hit = folder.find((f) => f.name === wanted);
            return hit ? { status: 200, body: bytes[hit.file_uuid], contentType: 'application/octet-stream', headers: [{ name: 'Content-Length', value: String(bytes[hit.file_uuid].length) }] } : json({ error: 'not_found' }, 404);
          }
          return json({ error: 'not_found' }, 404);
        },
      });
      await cdp.send('Page.navigate', { url: `${APP}/share/${TOKEN}` });
      if (!info.is_dir) {
        await waitFor(cdp, `!!document.querySelector('.full-preview-card [aria-label="FM1 をミュート"]')`, 60000);
      } else {
        await waitFor(cdp, `!!(${byText('ADPCM.M2')})`, 60000);
        await dblclick(cdp, byText('ADPCM.M2'));
        await waitFor(cdp, `!!document.querySelector('.full-preview-card [aria-label="FM1 をミュート"]')`, 60000);
      }
      await sleep(3500);
      const loads = JSON.parse(await evaluate(cdp, 'JSON.stringify(window.__loads)'));
      const notices = await evaluate(cdp, `[...document.querySelectorAll('.full-preview-card [class*="notices"] p')].map((p) => p.textContent.trim())`);
      const viewer = await evaluate(cdp, `!!document.querySelector('.full-preview-card [aria-label="FM1 をミュート"]')`);
      if (info.is_dir) {
        check(`${label}: the viewer opens and finds the neighbour file in the share (two loads, the second with a file), no notice about it`, viewer && loads.length === 2 && loads[1].files === 1 && !notices.some((n) => n.includes('付属ファイル')), JSON.stringify({ loads, notices, relative }));
      } else {
        check(`${label}: the viewer opens, says its neighbours cannot be read, and loads the song once`, viewer && loads.length === 1 && notices.some((n) => n.includes('共有リンクは 1 つのファイルだけ')), JSON.stringify({ loads, notices, relative }));
        check(`${label}: it did not go on asking for other names after the share said it has none`, relative.filter((r) => r !== 'ym2608_adpcm_rom.bin').length <= 1, JSON.stringify(relative));
      }
      // the browser itself logs the 400 the share answers a neighbour with (a share of one file has none): that one is expected
      const errors = cdp.errors().filter((line) => !(info.is_dir === false && /status of 400/.test(line)));
      check(`${label}: no error in the page console`, errors.length === 0, errors.join(' | ').slice(0, 400));
    } finally { cdp.close(); }
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n[${phase}] ${results.length - failed.length}/${results.length} measurements as the viewer needs; screenshots in ${shotsDir}`);
process.exit(failed.length ? 1 : 0);
