#!/usr/bin/env node
// How much faster than the sound the MDX engine makes it, in a real browser (headless Chrome over the DevTools protocol, apps/frontend-web/e2e/lib.mjs):
// the engine's WASM in a Worker, as the page runs it. Nuked-OPM is the engine's only YM2151 and makes the sound some 4 times faster than it is played
// on the machine this was written on; the player needs more than 1, the seek (a skip of 2 seconds at a time) must stay under the page's watchdog
// (engine-protocol.ts WATCHDOG_MS), and the worst block (4096 frames) must be made well before the sound of the one before it has played.
//
//   node scripts/fm-audio/mdx-test/browser-speed.mjs [--seconds 8]
//
// Needs the built bundle (scripts/fm-audio/build.sh mdx), Node 22, google-chrome. It writes nothing to the working tree. Exit status 1 when the engine
// is not at least FLOOR times faster than the sound (the bar is low on purpose: a busy machine; the numbers are what is read). fm-music-viewer-f6-2026-11-15.md.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launch, evaluate, waitFor } from '../../../apps/frontend-web/e2e/lib.mjs';
import { sampleSongs, samplePdx } from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const engineDir = path.resolve(here, '../../../apps/frontend-web/public/libs/fm-audio/engines/mdx');
const args = process.argv.slice(2);
const SECONDS = Number(args.includes('--seconds') ? args[args.indexOf('--seconds') + 1] : 8);
const FLOOR = 1.5;
const WATCHDOG_MS = 4000;
if (!fs.existsSync(path.join(engineDir, 'mdx.wasm'))) throw new Error('the MDX engine is not built (scripts/fm-audio/build.sh mdx)');

const songs = sampleSongs();
const files = {
  '/mdx.mjs': { type: 'text/javascript', body: fs.readFileSync(path.join(engineDir, 'mdx.mjs')) },
  '/mdx.wasm': { type: 'application/wasm', body: fs.readFileSync(path.join(engineDir, 'mdx.wasm')) },
  '/pdx': { type: 'application/octet-stream', body: Buffer.from(samplePdx()) },
  '/': { type: 'text/html', body: '<!doctype html><title>mdx speed</title>' },
  '/worker.mjs': { type: 'text/javascript', body: `
    import createModule from '/mdx.mjs';
    const RATE = 62500;
    self.onmessage = async ({ data }) => {
      const m = await createModule({ locateFile: (n) => '/' + n });
      const alloc = (n) => m._fm98_alloc(Math.max(1, n));
      const put = (bytes) => { const p = alloc(bytes.length); m.HEAPU8.set(bytes, p); return p; };
      const pcm = alloc(4096 * 4);
      const out = [];
      for (const [name, song] of data.songs) {
        const bytes = new Uint8Array(song);
        const p = put(bytes);
        m._fm98_mdx_unload();
        const loaded = m._fm98_mdx_load(p, bytes.length);
        m._fm98_free(p);
        if (loaded < 0) { out.push({ name, error: loaded }); continue; }
        const pdx = new Uint8Array(data.pdx);
        const q = put(pdx);
        m._fm98_mdx_load_pcm(0, q, pdx.length);
        m._fm98_free(q);
        let worst = 0;
        const t0 = performance.now();
        for (let made = 0; made < data.seconds * RATE; made += 4096) {
          const a = performance.now();
          m._fm98_mdx_render(pcm, 4096);
          worst = Math.max(worst, performance.now() - a);
        }
        const renderMs = performance.now() - t0;
        m._fm98_mdx_unload();
        const p2 = put(bytes);
        m._fm98_mdx_load(p2, bytes.length);
        m._fm98_free(p2);
        const q2 = put(pdx);
        m._fm98_mdx_load_pcm(0, q2, pdx.length);
        m._fm98_free(q2);
        let worstSkip = 0;
        const t1 = performance.now();
        for (let done = 0; done < data.seconds * RATE; done += 2 * RATE) {
          const a = performance.now();
          m._fm98_mdx_skip(2 * RATE);
          worstSkip = Math.max(worstSkip, performance.now() - a);
        }
        const skipMs = performance.now() - t1;
        out.push({ name, renderRatio: data.seconds * 1000 / renderMs, worstBlockMs: worst, blockAudioMs: 4096 * 1000 / RATE, skipRatio: data.seconds * 1000 / skipMs, worstSkipMs: worstSkip });
      }
      self.postMessage(out);
    };` },
};
const server = http.createServer((req, res) => {
  const f = files[new URL(req.url, 'http://x').pathname];
  if (!f) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': f.type, 'cache-control': 'no-store' });
  res.end(f.body);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = server.address().port;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdx-speed.'));
const cdp = await launch({ dir });
let failed = false;
try {
  await cdp.send('Page.navigate', { url: `http://localhost:${port}/` });
  await waitFor(cdp, 'document.readyState === "complete"', 20000);
  const names = ['fm-loops', 'fm-effects', 'pcm8-mode', 'pcm-basic'];
  const payload = { songs: names.map((n) => [n, Array.from(songs[n])]), pdx: Array.from(samplePdx()), seconds: SECONDS };
  const result = await evaluate(cdp, `new Promise((resolve, reject) => {
    const w = new Worker('/worker.mjs', { type: 'module' });
    w.onmessage = (e) => resolve(JSON.stringify(e.data));
    w.onerror = (e) => reject(new Error(e.message));
    w.postMessage(${JSON.stringify(payload)});
  })`);
  const rows = JSON.parse(result);
  console.log(`Chrome ${await evaluate(cdp, 'navigator.userAgent')}`);
  for (const r of rows) {
    if (r.error) { console.log(`FAIL ${r.name}: load gave ${r.error}`); failed = true; continue; }
    const ok = r.renderRatio >= FLOOR && r.worstSkipMs < WATCHDOG_MS / 2;
    if (!ok) failed = true;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.name}: render ${r.renderRatio.toFixed(1)}x the sound (worst block ${r.worstBlockMs.toFixed(0)} ms for ${r.blockAudioMs.toFixed(0)} ms of sound), skip ${r.skipRatio.toFixed(1)}x (worst 2 s skip ${r.worstSkipMs.toFixed(0)} ms; the watchdog is ${WATCHDOG_MS} ms)`);
  }
} finally {
  cdp.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? 'FAILED' : 'all measurements are what the player needs');
process.exit(failed ? 1 : 0);
