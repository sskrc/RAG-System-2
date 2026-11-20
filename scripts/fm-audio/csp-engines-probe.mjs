#!/usr/bin/env node
// F13: every engine of the FM viewer under the production Content-Security-Policy (deploy/content-security-policies.env), in a real browser.
// The app's own table of engines (FM_ENGINES) and player (FmPlayer) are built by Vite (production build, a temporary directory, the bundle as its public
// directory) and served with the policy on every answer, as Caddy serves them. For each engine: its Worker (the one Vite builds) starts and compiles the
// engine's WASM, and, for an engine that plays a song, the song loads, plays on the AudioWorklet and the clock moves. A policy violation in the log fails.
//
//   node scripts/fm-audio/csp-engines-probe.mjs
//
// Needs the built bundle (scripts/fm-audio/build.sh), the app's node_modules, Node 22, google-chrome. docs/fm-audio.md.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, sleep } from '../../apps/frontend-web/e2e/lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const app = path.join(root, 'apps/frontend-web');
const bundle = path.join(app, 'public/libs/fm-audio');
const fmDir = path.join(app, 'src/components/FileExplorer/Viewers/Audio/FmMusic');
const PORT = Number(process.env.FM_CSP_ENGINES_PORT || 38513);
const vite = await import(pathToFileURL(path.join(app, 'node_modules/vite/dist/node/index.js')).href);
const env = fs.readFileSync(path.join(root, 'deploy/content-security-policies.env'), 'utf8');
const policy = env.match(/^SPA_CONTENT_SECURITY_POLICY="([^"]+)"$/m)?.[1];
if (!policy) throw new Error('SPA_CONTENT_SECURITY_POLICY がありません');

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-csp-engines.'));
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-csp-engines-chrome.'));
let server;
process.on('exit', () => { try { server?.close(); } catch { /* gone */ } fs.rmSync(stage, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

for (const name of ['harness.html', 'harness.ts']) fs.copyFileSync(path.join(here, 'csp-engines-probe', name), path.join(stage, name));
fs.mkdirSync(path.join(stage, 'public/libs'), { recursive: true });
fs.cpSync(bundle, path.join(stage, 'public/libs/fm-audio'), { recursive: true });

// the songs: the fixtures of each engine's own tests
const files = path.join(stage, 'probe-files');
fs.mkdirSync(files);
const copy = (from, to) => fs.copyFileSync(path.join(here, from), path.join(files, to));
copy('pmd-test/fixtures/LOFI3.M2', 'LOFI3.M2');
copy('pmd-test/fixtures/CC0-FMP.OZI', 'CC0-FMP.OZI');
copy('gme-test/fixtures/fuzz-seed.nsfe', 'fuzz-seed.nsfe');
copy('vgm-test/fixtures/opn.vgm', 'opn.vgm');
copy('furnace-test/fixtures/genesis.fur', 'genesis.fur');
copy('furnace-test/fixtures/genesis.dmf', 'genesis.dmf');
const kss = await import(pathToFileURL(path.join(here, 'kss-test/song-builder.mjs')).href);
fs.writeFileSync(path.join(files, 'THREE.KSS'), Buffer.from(kss.threeChipSong()));
const mdx = await import(pathToFileURL(path.join(here, 'mdx-test/song-builder.mjs')).href);
fs.writeFileSync(path.join(files, 'PCM.MDX'), Buffer.from(mdx.sampleSongs()['pcm-basic']));

const dist = path.join(stage, 'dist');
await vite.build({
  configFile: false, root: stage, logLevel: 'warn', cacheDir: path.join(stage, '.vite'), publicDir: path.join(stage, 'public'), clearScreen: false,
  resolve: { alias: { '@fm': fmDir } }, worker: { format: 'es' },
  build: { outDir: dist, emptyOutDir: true, target: 'es2022', rollupOptions: { input: path.join(stage, 'harness.html') } },
});
fs.cpSync(files, path.join(dist, 'probe-files'), { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.txt': 'text/plain' };
server = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
  const file = path.join(dist, name);
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; res.end('not found'); return; }
  res.setHeader('Content-Security-Policy', policy);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  res.end(fs.readFileSync(file));
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const cdp = await launch({ dir: out, extraArgs: ['--mute-audio'] });
await cdp.send('Page.navigate', { url: `http://localhost:${PORT}/harness.html` });
const evaluate = async (expression) => (await cdp.send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
const started = Date.now();
while (Date.now() - started < 240000 && !(await evaluate('window.__done === true').catch(() => false))) await sleep(500);
const result = await evaluate('JSON.stringify({ rows: window.__rows, worklet: window.__worklet, secure: window.isSecureContext, done: window.__done === true })');
const { rows, worklet, secure, done } = JSON.parse(result);
const violations = cdp.logs.map((l) => l.text).filter((t) => /Content Security Policy|Refused to|violates/i.test(t));
cdp.close();

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK' : 'NG'} ${name}${ok ? '' : `  ${detail}`}`); if (!ok) failed++; };
check('the page is a secure context and ran to the end', secure && done);
for (const r of rows) {
  if (r.note?.startsWith('no engine')) { check(`${r.row}: ${r.note}`, !r.error, r.error); continue; }
  const workerOk = r.note ? !r.error : r.workerReady === true && (r.workerErrors ?? []).length === 0;
  check(`${r.row}: the engine's Worker starts and compiles its WASM${r.sampleRate ? ` (${r.sampleRate} Hz)` : ''}`, workerOk && !r.error, JSON.stringify(r));
  if ('mode' in r || 'playError' in r) check(`${r.row}: a song loads, plays on the Worklet (audio mode) and the clock moves (or it has ended: a short song)`, r.mode === 'audio' && (r.status === 'playing' || r.status === 'ended') && r.positionSec > 0.5, JSON.stringify(r));
}
check('the AudioWorklet module loaded under the policy', worklet.loaded >= 1 && worklet.failed.length === 0, JSON.stringify(worklet));
check('no Content-Security-Policy violation in the log', violations.length === 0, violations.join(' | ').slice(0, 600));
console.log(JSON.stringify({ policy, rows, worklet, violations }));
process.exit(failed ? 1 : 0);
