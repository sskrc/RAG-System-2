// A thin client of the MDX engine's WASM, for the tests (and as the first reading of what the Worker has to do). It runs the Emscripten
// module in Node: the glue is built for the browser (ENVIRONMENT=web,worker), so Node is made to look like a worker for it.
//
// fm-music-viewer-f6-2026-11-15.md has the contract of the C API.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Where the engine's built files are: the bundle's engines/mdx directory. */
export const defaultMdxDir = path.resolve(here, '../../../apps/frontend-web/public/libs/fm-audio/engines/mdx');

// Return codes (wrapper.c)
export const ERR = { OK: 0, STATE: -1, SIZE: -2, FORMAT: -3, NOMEM: -4, ARG: -5, UNSUPPORTED: -6, STALLED: -7 };
export const SAMPLE_RATE = 62500;
/** The words of the state (wrapper.c H_*, T_*). */
export const H = { VERSION: 0, FLAGS: 1, LOOP: 2, TIMERB: 3, TICKS: 4, FRAMES_LO: 5, FRAMES_HI: 6, FM_MASK: 7, PCM_MASK: 8, PCM_STATUS: 9, TRACKS: 10, EVENTS: 13 };
export const T = { PLAYING: 0, NOTE: 1, VOICE: 2, VOLUME: 3, GATE: 4, DETUNE: 5, PAN: 6, LEVEL: 7, KEY_ON: 8, TICKS_LEFT: 9, PLFO: 10, ALFO: 11, HLFO: 12, WAITING: 13, PCM_NOTE: 14 };

export const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');

/**
 * The hashes that fix the sound, in golden-mdx.json (the YM2151 is Nuked-OPM; there is no other core). FM_AUDIO_UPDATE_GOLDEN=1 writes what was
 * measured (merged into the file) and checks nothing.
 */
export function goldenStore(dir) {
  const file = path.join(dir, 'golden-mdx.json');
  const known = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const measured = {};
  return {
    updating: process.env.FM_AUDIO_UPDATE_GOLDEN === '1',
    get: (name) => known[name],
    put: (name, hash) => { measured[name] = hash; },
    flush() {
      if (!Object.keys(measured).length) return 0;
      const again = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
      fs.writeFileSync(file, JSON.stringify({ ...again, ...measured }, null, 2) + '\n');
      return Object.keys(measured).length;
    },
  };
}

/** The Emscripten module of the engine. */
export async function loadModule(dir = process.env.FM_AUDIO_MDX_DIR || defaultMdxDir) {
  globalThis.WorkerGlobalScope ??= class {};
  globalThis.self ??= globalThis;
  globalThis.location ??= { href: pathToFileURL(dir + path.sep).href };
  const glue = await import(pathToFileURL(path.join(dir, 'mdx.mjs')).href + `?t=${Math.random()}`);
  return glue.default({ wasmBinary: fs.readFileSync(path.join(dir, 'mdx.wasm')) });
}

export class Mdx {
  static async create(dir) {
    return new Mdx(await loadModule(dir));
  }

  constructor(module) {
    this.m = module;
    const L = (i) => module._fm98_layout(i);
    this.layout = {
      stateWords: L(0), headerWords: L(1), trackOff: L(2), trackStride: L(3), trackCount: L(4), toneOff: L(5), toneWords: L(6), toneCount: L(7),
      songMax: L(8), pdxMax: L(9), renderMax: L(10), skipMax: L(11), poolMax: L(12), measureMaxTicks: L(13), fmTracks: L(14),
    };
    this.statePtr = module._fm98_alloc(this.layout.stateWords * 4);
    this.textPtr = module._fm98_alloc(1024);
    this.pcmPtr = module._fm98_alloc(this.layout.renderMax * 4);
    this.tonePtr = module._fm98_alloc(this.layout.toneWords * 4);
    this.scratch = module._fm98_alloc(512);
  }

  /** Copies bytes into a buffer the module gave out; returns the pointer (0: refused). */
  put(bytes) {
    const ptr = this.m._fm98_alloc(Math.max(1, bytes.length)); // an empty file still has a buffer to point at
    if (ptr) this.m.HEAPU8.set(bytes, ptr);
    return ptr;
  }

  /** Runs fn(ptr) with the bytes in a buffer of the module's, and frees it. */
  withBytes(bytes, fn) {
    const ptr = this.put(bytes);
    if (!ptr) throw new Error(`fm98_alloc refused ${bytes.length} bytes`);
    try {
      return fn(ptr);
    } finally {
      this.m._fm98_free(ptr);
    }
  }

  load(bytes) {
    return this.withBytes(bytes, (p) => this.m._fm98_mdx_load(p, bytes.length));
  }

  loadPcm(slot, bytes) {
    return this.withBytes(bytes, (p) => this.m._fm98_mdx_load_pcm(slot, p, bytes.length));
  }

  unload() {
    this.m._fm98_mdx_unload();
  }

  /** `frames` frames of stereo int16 (a copy), or the error code. */
  render(frames) {
    const r = this.m._fm98_mdx_render(this.pcmPtr, frames);
    if (r < 0) return r;
    return this.m.HEAP16.slice(this.pcmPtr >> 1, (this.pcmPtr >> 1) + frames * 2);
  }

  /** The PCM of `frames` frames in blocks of `block`, as one Int16Array (or the first error code). */
  play(frames, block = 4096) {
    const out = new Int16Array(frames * 2);
    for (let done = 0; done < frames; done += block) {
      const n = Math.min(block, frames - done);
      const r = this.render(n);
      if (typeof r === 'number') return r;
      out.set(r, done * 2);
    }
    return out;
  }

  skip(frames) {
    return this.m._fm98_mdx_skip(frames);
  }

  setMask(fm, pcm) {
    this.m._fm98_mdx_set_mask(fm, pcm);
  }

  /** The state words (a copy), or the error code. */
  state() {
    const r = this.m._fm98_mdx_state(this.statePtr, this.layout.stateWords);
    if (r < 0) return r;
    return this.m.HEAPU32.slice(this.statePtr >> 2, (this.statePtr >> 2) + this.layout.stateWords);
  }

  /** The loop count, the flags and so on from the header. */
  header() {
    const s = this.state();
    return typeof s === 'number' ? s : { loop: s[H.LOOP], flags: s[H.FLAGS], ticks: s[H.TICKS], frames: s[H.FRAMES_LO] + s[H.FRAMES_HI] * 2 ** 32, tracks: s[H.TRACKS], pcmStatus: s[H.PCM_STATUS], events: s[H.EVENTS] };
  }

  track(state, n) {
    const o = this.layout.trackOff + this.layout.trackStride * n;
    return Array.from(state.subarray(o, o + this.layout.trackStride));
  }

  measure(loops, maxTicks) {
    const out = this.m._fm98_alloc(16);
    try {
      const r = this.m._fm98_mdx_measure(loops, maxTicks, out);
      if (r < 0) return r;
      const w = this.m.HEAPU32.subarray(out >> 2, (out >> 2) + 4);
      return { result: w[0], ticks: w[1], frames: w[2], loopFrame: w[3] };
    } finally {
      this.m._fm98_free(out);
    }
  }

  /** The text line (bytes), -1 for none, or the error code. */
  text(line) {
    const n = this.m._fm98_mdx_text(line, this.textPtr, 1024);
    return n < 0 ? n : Uint8Array.from(this.m.HEAPU8.subarray(this.textPtr, this.textPtr + Math.min(n, 1024)));
  }

  toneCount() {
    return this.m._fm98_mdx_tone_count();
  }

  /** Tone `index` of the file as a tone record (44 words), or the error code. */
  tone(index) {
    const r = this.m._fm98_mdx_tone(index, this.tonePtr);
    return r < 0 ? r : Array.from(this.m.HEAPU32.subarray(this.tonePtr >> 2, (this.tonePtr >> 2) + this.layout.toneWords));
  }

  pcmName(slot) {
    const n = this.m._fm98_mdx_pcm_name(slot, this.scratch, 65);
    return n < 0 ? n : Buffer.from(this.m.HEAPU8.subarray(this.scratch, this.scratch + n)).toString('latin1');
  }

  pcmStatus(slot) {
    return this.m._fm98_mdx_pcm_status(slot);
  }
}
