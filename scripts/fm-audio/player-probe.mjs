#!/usr/bin/env node
// Runs the FM player (FmPlayer: the Worker, the AudioWorklet, the clock) in a real browser, the way a screen will,
// and measures what it does. Headless Chrome over the DevTools protocol (apps/frontend-web/e2e/lib.mjs), the app's own
// sources built by Vite (dev server, and a production build served under the app's Content-Security-Policy), and the
// CC0 songs of scripts/fm-audio/pmd-test/fixtures/.
//
//   node scripts/fm-audio/player-probe.mjs [--only dev|prod] [--quick]
//
// What it needs: the built bundle (scripts/fm-audio/build.sh: apps/frontend-web/public/libs/fm-audio/engines/pmd), Node 22,
// google-chrome. It writes nothing to the working tree: Vite works in a temporary directory, with the app's sources mapped
// in (`@fm`) and a copy of the bundle as its public directory. Each page is opened as `localhost` (a secure context: sound)
// and as `fm.test` (mapped to 127.0.0.1: plain HTTP, what dev is: a silent run).
// Exit status 1 when a measurement is not what the player needs. docs/fm-audio.md, "FM プレイヤーの実測".
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, sleep } from '../../apps/frontend-web/e2e/lib.mjs';
import { Pmd } from './pmd-test/pmd-client.mjs';
import * as B from './pmd-test/song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const app = path.join(root, 'apps/frontend-web');
const bundle = path.join(app, 'public/libs/fm-audio');
const fixtures = path.join(here, 'pmd-test/fixtures');
const fmDir = path.join(app, 'src/components/FileExplorer/Viewers/Audio/FmMusic');
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const quick = args.includes('--quick');

if (!fs.existsSync(path.join(bundle, 'engines/pmd/pmd.wasm'))) throw new Error('the PMD engine is not built (scripts/fm-audio/build.sh)');
const vite = await import(pathToFileURL(path.join(app, 'node_modules/vite/dist/node/index.js')).href);

const envFile = fs.readFileSync(path.join(root, 'deploy/content-security-policies.env'), 'utf8');
const policy = envFile.match(/^SPA_CONTENT_SECURITY_POLICY="([^"]+)"$/m)?.[1];
if (!policy) throw new Error('SPA_CONTENT_SECURITY_POLICY がありません');

// ── the staging directory: the page, the songs, the reference PCM
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-player-probe.'));
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-player-probe-chrome.'));
const servers = [];
const cleanup = () => {
  for (const server of servers) { try { server.close?.(); } catch { /* gone */ } }
  fs.rmSync(stage, { recursive: true, force: true });
  fs.rmSync(out, { recursive: true, force: true });
};
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

for (const name of ['harness.html', 'harness.ts']) fs.copyFileSync(path.join(here, 'player-probe', name), path.join(stage, name));
fs.mkdirSync(path.join(stage, 'public/libs'), { recursive: true });
fs.cpSync(bundle, path.join(stage, 'public/libs/fm-audio'), { recursive: true });
const files = path.join(stage, 'probe-files');
fs.mkdirSync(files);
fs.copyFileSync(path.join(here, 'player-probe/hang.worker.js'), path.join(files, 'hang.worker.js'));
fs.copyFileSync(path.join(fixtures, 'LOFI3.M2'), path.join(files, 'LOFI3.M2'));

// A song with no loop (it ends), and the song that does all the work the driver allows in every tick (the engine cuts it).
const tone = B.toneBytes(1, 7, 0, B.SINE_OPS);
fs.writeFileSync(path.join(files, 'TINY-noloop.M'), B.buildSong({
  parts: { A: [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.note(4, B.C, 24), ...B.note(4, B.E, 24), ...B.note(4, B.G, 24), ...B.rest(24), ...B.end()] },
  tones: [tone], text: { title: 'Tiny' },
}));
const flood = [];
for (let i = 0; i < 480; i++) flood.push(...B.tone(1));
fs.writeFileSync(path.join(files, 'FLOOD.M'), B.buildSong({
  parts: { A: [0xf6, 0xfc, 0xfa, ...flood, ...B.note(4, B.C, 1), ...B.end()], B: [...Array.from({ length: 200 }, () => B.note(4, B.E, 255)).flat(), ...B.end()] },
  tones: [tone],
}));

// The reference: 30 s of LOFI3 made by the engine in Node, checked here against the engine's golden hash. The page checks that
// every block the Worker sends is this PCM at the frame the block says it starts at.
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
// the page plays on the engine's default core (ymfm, with libopna's SSG): its golden is in golden-ymfm.json
const golden = JSON.parse(fs.readFileSync(path.join(here, 'pmd-test/golden-ymfm.json'), 'utf8')).ymfm;
const pmd = await Pmd.create(path.join(bundle, 'engines/pmd'));
pmd.load(new Uint8Array(fs.readFileSync(path.join(fixtures, 'LOFI3.M2'))));
const reference = pmd.renderSeconds(30);
fs.writeFileSync(path.join(files, 'lofi3-30s.pcm'), Buffer.from(reference.buffer, reference.byteOffset, reference.byteLength));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.txt': 'text/plain', '.pcm': 'application/octet-stream', '.M2': 'application/octet-stream' };
const typeOf = (file) => TYPES[path.extname(file)] ?? 'application/octet-stream';

/** /probe-files/ from the staging directory (what a screen would fetch from the API). */
const probeFiles = () => ({
  name: 'probe-files',
  configureServer(server) {
    server.middlewares.use('/probe-files', (req, res, next) => {
      const file = path.join(files, path.basename(new URL(req.url, 'http://x').pathname));
      if (!fs.existsSync(file)) return next();
      res.setHeader('Content-Type', typeOf(file));
      res.end(fs.readFileSync(file));
    });
  },
});

const viteCommon = (port) => ({
  configFile: false, root: stage, logLevel: 'warn', cacheDir: path.join(stage, '.vite'), publicDir: path.join(stage, 'public'), clearScreen: false,
  resolve: { alias: { '@fm': fmDir } }, worker: { format: 'es' }, plugins: [probeFiles()],
  server: { host: '127.0.0.1', port, strictPort: true, allowedHosts: true, fs: { allow: [root, stage] } },
});

const DEV_PORT = Number(process.env.FM_PROBE_DEV_PORT || 38511);
const PROD_PORT = Number(process.env.FM_PROBE_PROD_PORT || 38512);
const targets = [];

if (only !== 'prod') {
  const dev = await vite.createServer(viteCommon(DEV_PORT));
  await dev.listen();
  servers.push({ close: () => dev.close() });
  targets.push({ name: 'dev', port: DEV_PORT });
}

if (only !== 'dev') {
  const dist = path.join(stage, 'dist');
  await vite.build({ ...viteCommon(0), build: { outDir: dist, emptyOutDir: true, target: 'es2022', rollupOptions: { input: path.join(stage, 'harness.html') } } });
  fs.cpSync(files, path.join(dist, 'probe-files'), { recursive: true });
  // The built app, under the policy the app's pages carry in production: the policy on whatever is served, and nosniff.
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    const file = path.join(dist, name);
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; res.end('not found'); return; }
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', typeOf(file));
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(PROD_PORT, '127.0.0.1', resolve));
  servers.push(server);
  targets.push({ name: 'prod', port: PROD_PORT, builtFiles: fs.readdirSync(path.join(dist, 'assets')) });
}

// ── the measurements
const rows = [];
const check = (name, ok, detail = '') => { rows.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'OK ' : 'NG '} ${name}${detail ? `  [${detail}]` : ''}`); };
const measured = {};
const near = (value, expected, tolerance) => typeof value === 'number' && Math.abs(value - expected) <= tolerance;

check('the reference PCM is the engine\'s golden (30 s of LOFI3)', sha(reference) === golden['lofi3-30s']);

const cdp = await launch({ dir: out, extraArgs: ['--host-resolver-rules=MAP fm.test 127.0.0.1', '--mute-audio'] });
const evaluate = async (expression) => {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
async function open(url) {
  await cdp.send('Page.navigate', { url });
  const started = Date.now();
  while (Date.now() - started < 60000) {
    if (await evaluate('window.__ready === true').catch(() => false)) return;
    await sleep(200);
  }
  throw new Error(`${url} did not come up: ${cdp.logs.slice(-5).map((l) => l.text).join(' | ')}`);
}
const run = (call) => evaluate(`window.fmProbe.${call}`);

for (const target of targets) {
  for (const origin of ['localhost', 'fm.test']) {
    const label = `${target.name}/${origin}`;
    const from = cdp.logs.length;
    await open(`http://${origin}:${target.port}/harness.html`);
    const env = await run('env()');
    const secure = origin === 'localhost';
    console.log(`\n== ${label} ${JSON.stringify(env)}`);
    check(`${label}: isSecureContext is ${secure}, capability is ${secure ? 'ok' : 'insecure'}`, env.isSecureContext === secure && env.capability === (secure ? 'ok' : 'insecure'));
    if (!secure) check(`${label}: AudioWorkletNode is defined over plain HTTP and AudioContext.audioWorklet is not`, env.audioWorkletNode === true && env.contextHasAudioWorklet === false);

    if (secure) {
      const r = await run(`play(${quick ? 4 : 6})`);
      measured[`${label} play`] = r;
      check(`${label}: audio mode, one AudioContext at the engine's rate`, r.mode === 'audio' && r.contexts === 1 && r.contextRate === 55467, `contexts=${r.contexts} rate=${r.contextRate}`);
      check(`${label}: the song's text and tones arrive`, r.title === 'A Day at the Beach' && r.tones === 3&& r.durationSec > 100, `${r.title} ${r.tones} ${r.durationSec}`);
      check(`${label}: the position runs at the speed of the clock (drift ≤ 60 ms, rate 1 ± 1%)`, r.maxDriftMs <= 60 && near(r.rate, 1, 0.01), `drift ${r.maxDriftMs?.toFixed(1)} ms, rate ${r.rate?.toFixed(4)}, first moved after ${r.firstMovedAfterMs?.toFixed(0)} ms`);
      check(`${label}: every block the Worker sent is the reference PCM at its frame, with no gap`, r.verify.compared > 20 && r.verify.mismatched === 0 && r.verify.gaps === 0, JSON.stringify(r.verify));
      check(`${label}: the Worklet played with no underrun and no gap, and it is loud`, r.diagnostics.underruns === 0 && r.diagnostics.gaps === 0 && r.diagnostics.peak > 0.02, JSON.stringify(r.diagnostics));
      check(`${label}: the Worklet's peak is the peak of the part of what the Worker sent that was played (what was played is what was made)`, r.diagnostics.peak >= r.playedPeakLow - 1e-6 && r.diagnostics.peak <= r.playedPeakHigh + 1e-6 && r.diagnostics.peak > 0.02, `played ${r.diagnostics.peak?.toFixed(4)}, made over the played part ${r.playedPeakLow?.toFixed(4)}..${r.playedPeakHigh?.toFixed(4)}`);
      check(`${label}: the Worklet played about as much as the position says`, near(r.diagnostics.played / 55467, r.position, 1.5), `played ${(r.diagnostics.played / 55467).toFixed(2)} s, position ${r.position?.toFixed(2)} s`);
      check(`${label}: the state of the block in view is the song's (7 tracks, tempo 40, a level)`, r.playingTracks === 7 && r.tempo === 40 && r.maxLevel > 0, `${r.playingTracks} ${r.tempo} ${r.maxLevel}`);
      check(`${label}: a pause holds the position`, r.statusAfterPause === 'paused' && r.pauseHoldChangeMs < 1, `${r.pauseHoldChangeMs} ms`);

      if (!quick && target.name === 'dev') {
        const soak = await run('soak(31)');
        measured[`${label} soak`] = soak;
        check(`${label}: 31 s of sound: no underrun, no gap, every block the reference, and the blocks cover the 30 s of the golden`, soak.diagnostics.underruns === 0 && soak.diagnostics.gaps === 0 && soak.verify.mismatched === 0 && soak.verify.gaps === 0 && soak.verify.compared >= Math.floor((30 * 55467) / 4096), JSON.stringify({ ...soak.verify, underruns: soak.diagnostics.underruns, position: soak.position }));
      }

      const seek = await run('seek()');
      measured[`${label} seek`] = seek;
      check(`${label}: seeks (playing, forward, back, forward) land at the target and keep playing, the screen showing the target at once`, seek.steps.every((s) => s.shownAtOnce === s.sec && s.position > s.sec + 0.3 && s.epochs[1] === s.epochs[0] + 1), JSON.stringify(seek.steps));
      check(`${label}: a seek while paused: the position is the target and holds, the state is of the target`, seek.pausedSeek.position === 10 && seek.pausedHold === 10 && seek.pausedSeek.stateStartFrame === seek.pausedSeek.expectedFrame && seek.pausedSeek.status === 'paused', JSON.stringify({ ...seek.pausedSeek, hold: seek.pausedHold }));
      check(`${label}: after the seeks every block is still the reference at its frame, with no gap`, seek.verify.mismatched === 0 && seek.verify.gaps === 0 && seek.verify.epochs.length >= 5, JSON.stringify(seek.verify) + ` dropped=${seek.diagnostics.droppedBlocks}`);

      const graph = await run('graph()');
      measured[`${label} graph`] = graph;
      const has = (from, to) => graph.connections.some((c) => c[0] === from && c[1] === to);
      check(`${label}: the sound goes Worklet → analyser → destination, and the analyser sees it (not silence)`, has('AudioWorkletNode', 'AnalyserNode') && has('AnalyserNode', 'AudioDestinationNode') && graph.analyserPeak > 0.005 && graph.contextState === 'running', JSON.stringify(graph));

      const dispose = await run('disposeDuringContext()');
      measured[`${label} dispose`] = dispose;
      check(`${label}: a player disposed while its AudioContext is being made: the load stops waiting, and the context is closed when it is made`, /FmSupersededError/.test(dispose.outcome) && dispose.contextsMade === 1 && dispose.state === 'closed', JSON.stringify(dispose));

      const ended = await run('ended()');
      measured[`${label} ended`] = ended;
      check(`${label}: a song with no loop ends, says so at its length, and plays again from the start`, ended.statusAfterPlay === 'playing' && near(ended.endPosition, ended.duration, 0.35), JSON.stringify(ended));
    } else {
      const r = await run('silent(5)');
      measured[`${label} silent`] = r;
      check(`${label}: silent run: no AudioContext, the reason is the page's`, r.mode === 'silent' && r.silentReason === 'insecure' && r.contexts === 0, `contexts=${r.contexts} mode=${r.mode} ${r.silentReason}`);
      check(`${label}: the state moves on the silent clock (drift ≤ 80 ms, rate 1 ± 2%), and shows levels`, r.maxDriftMs <= 80 && near(r.rate, 1, 0.02) && r.levelsSeen > 30 && r.maxLevel > 0, `drift ${r.maxDriftMs?.toFixed(1)} ms, rate ${r.rate?.toFixed(4)}, ${r.levelsSeen} states, level ${r.maxLevel}`);
      check(`${label}: the silent position is what 5 s of clock gives, less the start`, near(r.position, 5, 0.5), `${r.position?.toFixed(2)}`);
    }

    const seekPause = await run('seekPause()');
    measured[`${label} seekPause`] = seekPause;
    check(`${label}: a pause right after a seek keeps the target (not frame 0), and the state is of the target`, seekPause.atOnce === 15 && seekPause.held === 15 && seekPause.status === 'paused' && seekPause.stateStartFrame === seekPause.expectedFrame, JSON.stringify(seekPause));

    const spam = await run('seekSpam()');
    measured[`${label} seekSpam`] = spam;
    check(`${label}: forty seeks in a row and one more: the player lands on the last, plays on, and ends nothing`, spam.status === 'playing' && near(spam.positionAtSeeked, 12, 0.15) && spam.diagnostics.discardedWorkers === 0 && spam.epoch >= 42, JSON.stringify({ ...spam, verify: undefined }));
    if (secure) check(`${label}: ...and every block that reached the Worklet is still the reference at its frame, with no gap in an epoch`, spam.verify.mismatched === 0 && spam.verify.gaps === 0 && spam.verify.compared > 0, JSON.stringify(spam.verify));

    const loadSpam = await run('loadSpam()');
    measured[`${label} loadSpam`] = loadSpam;
    check(`${label}: ten loads in a row: nine are superseded, the last plays, one Worker`, loadSpam.outcomes.slice(0, 9).every((o) => /FmSupersededError/.test(o)) && loadSpam.outcomes[9] === 'loaded' && loadSpam.workers === 1 && loadSpam.status === 'playing' && loadSpam.position > 0.5, JSON.stringify(loadSpam));

    const hostile = await run('hostile()');
    measured[`${label} hostile`] = hostile;
    check(`${label}: a stalled song: the Worker is ended, the error says so, and the next song plays on a new Worker`, hostile.failed?.code === 'stalled' && hostile.discarded === 1 && hostile.after.status === 'playing' && hostile.after.position > 1, JSON.stringify(hostile));
    check(`${label}: ...within a second`, hostile.stalledAfterLoadMs < 1000, `${hostile.stalledAfterLoadMs} ms`);

    const hang = await run('hang(1500)');
    measured[`${label} hang`] = hang;
    check(`${label}: a Worker that hangs is ended by the watchdog (stalled, about the limit later), the page keeps its frames, and the next song plays`, /FmLoadError:stalled/.test(hang.outcome) && hang.hangMs >= 1400 && hang.hangMs <= 2600 && hang.discarded === 1 && hang.workersMade === 2 && hang.maxFrameGapMs < 300 && hang.title === 'A Day at the Beach', JSON.stringify(hang));

    if (!quick && secure && target.name === 'dev') {
      const speed = await run('speed()');
      measured[`${label} speed`] = speed;
      check(`${label}: speeds measured (render ${speed.renderRealtime.toFixed(1)}x, seek forward 100 s ${speed.forward.ms} ms = ${speed.forward.realtime.toFixed(1)}x, back to 90 s ${speed.back.ms} ms = ${speed.back.realtime.toFixed(1)}x)`, speed.renderRealtime > 3 && speed.forward.realtime > 5 && speed.back.realtime > 5, JSON.stringify(speed));
    }

    const errors = cdp.errors(from).filter((e) => !/FmLoadError|stalled/.test(e));
    check(`${label}: no page error and no CSP violation in the console`, errors.length === 0, errors.slice(0, 3).join(' | '));
  }
}

if (targets.find((t) => t.name === 'prod')) {
  const built = targets.find((t) => t.name === 'prod').builtFiles;
  const text = (name) => fs.readFileSync(path.join(stage, 'dist/assets', name), 'utf8');
  const bad = built.filter((name) => name.endsWith('.js')).filter((name) => /\beval\(|new Function\(/.test(text(name)));
  check('prod: the built Worker and Worklet chunks have no eval( or new Function(', bad.length === 0, `${built.join(', ')}${bad.length ? ` bad: ${bad.join(', ')}` : ''}`);
}

console.log('\n' + JSON.stringify(measured, null, 1));
const failed = rows.filter((r) => !r.ok);
console.log(`\n${rows.length - failed.length}/${rows.length} measurements as the player needs`);
cdp.close();
process.exit(failed.length ? 1 : 0);
