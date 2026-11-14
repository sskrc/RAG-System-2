// Runs one of the hostile-song scenarios of pmd-engine.test.mjs in a worker thread of its own: a song that
// held the driver for ever would hold a test for ever, and a thread can be ended from outside.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ERR, Pmd, TRACK } from './pmd-client.mjs';
import * as B from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name));
const peak = (pcm) => pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const selfJump = (at) => [0xf8, 0x00, 0x00, (at - 2) & 255, (at - 2) >> 8];

function mulberry32(a) {
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const scenarios = {
  // A song that spends the whole budget of its ticks on commands that write the chip (480 tone sets, 960
  // command bytes, and the loop starts again): a page that asked for sound for ever would be 1.7 times
  // slower than the sound, until the wrapper cuts the song for the work it has done.
  async toneFlood() {
    const p = await Pmd.create();
    const flood = [];
    for (let i = 0; i < 480; i++) flood.push(...B.tone(1));
    const song = B.buildSong({
      // a note of one tick ends each pass: without one the pass would run on into the next within the
      // same tick and the budget of the tick would end the part
      // (part B has a long way to go before it ends, so the song does not come round and a measure runs on)
      parts: {
        A: [0xf6, 0xfc, 0xfa, ...flood, ...B.note(4, B.C, 1), ...B.end()],
        B: [...Array.from({ length: 200 }, () => B.note(4, B.E, 255)).flat(), ...B.end()],
      },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    });
    if (p.load(song) !== ERR.OK) return { error: 'load' };
    const blocks = [];
    let stalledAt = null;
    const t0 = performance.now();
    for (let i = 0; i < 40 && stalledAt === null; i++) {
      const t = performance.now();
      const r = p.m._fm98_pmd_render(p.pcmPtr, 4096);
      blocks.push({ r, ms: performance.now() - t });
      if (r === ERR.STALLED) stalledAt = i;
    }
    const total = performance.now() - t0;
    const flags = p.m.HEAPU32; // the state has the flag
    const state = p.state();
    const after = {
      render: p.m._fm98_pmd_render(p.pcmPtr, 4096),
      skip: p.skip(1000),
    };
    const tm = performance.now();
    const measure = p.measure(1, 200000);
    const measureMs = performance.now() - tm;
    void flags;
    // the next song is not held to the last one's account
    const reload = p.load(B.buildSong({ parts: { A: [...B.tempo(0xc0), ...B.tone(1), ...B.note(4, B.C, 24), ...B.end()] }, tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)] }));
    const again = p.m._fm98_pmd_render(p.pcmPtr, 4096);
    return { blocks, stalledAt, total, stalledFlag: !!(state.flags & 64), after, measure, measureMs, reload, again };
  },

  async cutAfterLoopMark() {
    const p = await Pmd.create();
    const hex = '001b001a001a001a001a001a001a001a001a001a001a001a002b0080fcc0ff01fd64f6';
    const song = Uint8Array.from(Buffer.from(hex, 'hex'));
    const t0 = performance.now();
    if (p.load(song) !== ERR.OK) return { error: 'load' };
    p.renderSeconds(0.3);
    p.measure(1, 3000);
    return { ms: performance.now() - t0 };
  },

  async selfJump() {
    const p = await Pmd.create();
    const t0 = performance.now();
    if (p.load(B.buildSong({ parts: { A: selfJump } })) !== ERR.OK) return { error: 'load' };
    p.renderSeconds(2);
    const playing = p.state().tracks[TRACK.FM1].playing;
    const measure = p.measure(1, 0xfffff);
    return { ms: performance.now() - t0, playing, measureResult: measure.result };
  },

  async allSelfJump() {
    const p = await Pmd.create();
    const parts = {};
    for (const n of 'ABCDEFGHIJK') parts[n] = selfJump;
    const t0 = performance.now();
    p.load(B.buildSong({ parts }));
    const pcm = p.renderSeconds(1);
    return { ms: performance.now() - t0, peak: peak(pcm) };
  },

  async randomFull() {
    const p = await Pmd.create();
    const rng = mulberry32(7);
    const results = [];
    const t0 = performance.now();
    for (let k = 0; k < 8; k++) {
      const song = new Uint8Array(65535);
      for (let i = 0; i < song.length; i++) song[i] = rng() & 255;
      song[0] = 0;
      const r = p.load(song);
      results.push(r);
      if (r === ERR.OK) {
        p.renderSeconds(0.3);
        p.measure(2, 5000);
        p.state();
      }
    }
    return { ms: performance.now() - t0, results };
  },

  async damaged() {
    const p = await Pmd.create();
    const rng = mulberry32(2026);
    const tiny = B.buildSong({
      parts: { A: [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()] },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    });
    const seeds = [fixture('LOFI3.M2'), fixture('LOFI5.M2'), tiny];
    const count = workerData.count ?? 300;
    const t0 = performance.now();
    let loaded = 0;
    let refused = 0;
    const odd = [];
    for (let i = 0; i < count; i++) {
      const song = Uint8Array.from(seeds[rng() % seeds.length]);
      const mode = rng() % 6;
      let bytes = song;
      if (mode === 0) bytes = song.subarray(0, 1 + (rng() % song.length));
      else if (mode === 1) { for (let k = 0; k < 24; k++) if (rng() & 1) song[1 + k] = rng(); }
      else if (mode === 2) { for (let k = 0, n = 1 + (rng() % 40); k < n; k++) song[1 + (rng() % (song.length - 1))] = rng(); }
      else if (mode === 3) { for (let k = 0, n = 1 + (rng() % 8); k < n; k++) song[1 + (rng() % (song.length - 1))] = 0x80 + (rng() % 128); }
      else if (mode === 4) { const at = 1 + (rng() % (song.length - 6)); song.set([0xf8, 0, 0, rng(), rng()], at); }
      else bytes = Uint8Array.from([...song, ...Array.from({ length: rng() % 3000 }, () => rng() & 255)]).subarray(0, 65535);
      const r = p.load(bytes);
      if (r !== ERR.OK) {
        refused++;
        if (![ERR.FORMAT, ERR.SIZE, ERR.UNSUPPORTED].includes(r)) odd.push(`load ${r}`);
        continue;
      }
      loaded++;
      p.renderSeconds(0.2, 8192);
      p.state();
      for (let line = 0; line < 5; line++) p.text(line);
      const n = p.m._fm98_pmd_tone_count();
      for (let k = 0; k < Math.min(n, 3); k++) if (!(p.tone(k).alg <= 7)) odd.push('tone');
      p.measure(1 + (rng() % 3), 3000);
    }
    return { ms: performance.now() - t0, loaded, refused, odd };
  },
};

try {
  parentPort.postMessage({ ok: true, ...(await scenarios[workerData.scenario]()) });
} catch (error) {
  parentPort.postMessage({ ok: false, error: String(error?.stack ?? error) });
}
