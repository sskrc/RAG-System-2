// A thin client of the GME engine's WASM, for the tests: the Emscripten module run in Node (pmd-test/pmd-client.mjs makes Node look like a worker
// for the glue), and the calls of apps/fm-audio/gme/wrapper.cpp (fmgme_*) as methods. fm-music-viewer-f8-2026-11-15.md has the contract.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineDir, loadModule } from '../pmd-test/pmd-client.mjs';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const defaultGmeDir = engineDir('gme');
export const fixturesDir = path.join(here, 'fixtures');

// Return codes (wrapper.cpp; the numbers of the PMD and FMP engines')
export const ERR = { OK: 0, STATE: -1, SIZE: -2, FORMAT: -3, NOMEM: -4, ARG: -5, UNSUPPORTED: -6, STALLED: -7 };
export const SAMPLE_RATE = 44100;
/** The formats, in the numbers of wrapper.cpp (FMT_*). */
export const FORMAT = { NONE: 0, NSF: 1, NSFE: 2, HES: 3, SPC: 4, GBS: 5, AY: 6, SAP: 7 };
export const LAYOUT_KEYS = ['stateWords', 'headerWords', 'voiceOff', 'voiceStride', 'voiceMax', 'spcOff', 'spcWords', 'renderMax', 'skipMax', 'songMax', 'poolMax', 'textLines', 'sampleRate'];
export const HEADER = { flags: 1, loopCount: 2, framesLo: 3, framesHi: 4, track: 5, trackCount: 6, voices: 7, format: 8, mask: 9, endFrames: 10, known: 11, loops: 12 };
export const VOICE = { level: 0, note: 1, flags: 2, tone: 3, volume: 4, pitch: 5, env: 6 };

export const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(fixturesDir, name)));

export class Gme {
  static async create(dir = process.env.FM_AUDIO_GME_DIR || defaultGmeDir) {
    return new Gme(await loadModule(dir, 'gme'));
  }

  constructor(module) {
    this.m = module;
    this.layout = Object.fromEntries(LAYOUT_KEYS.map((key, i) => [key, module._fmgme_layout(i)]));
    this.statePtr = module._fmgme_alloc(this.layout.stateWords * 4);
    this.textPtr = module._fmgme_alloc(1024);
    this.pcmPtr = module._fmgme_alloc(this.layout.renderMax * 4);
  }

  /** Copies bytes into a buffer the module gave out; returns the pointer (0: refused). */
  put(bytes) {
    const ptr = this.m._fmgme_alloc(Math.max(1, bytes.length)); // an empty file still has a buffer to point at
    if (ptr) this.m.HEAPU8.set(bytes, ptr);
    return ptr;
  }

  /** Runs fn(ptr) with the bytes in a buffer of the module's, and frees it. */
  withBytes(bytes, fn) {
    const ptr = this.put(bytes);
    if (!ptr) throw new Error(`fmgme_alloc refused ${bytes.length} bytes`);
    try {
      return fn(ptr);
    } finally {
      this.m._fmgme_free(ptr);
    }
  }

  /** The format (> 0) or a refusal (< 0). `track` -1: the first. */
  load(bytes, track = -1) {
    return this.withBytes(bytes, (p) => this.m._fmgme_load(p, bytes.length, track));
  }

  unload() {
    this.m._fmgme_unload();
  }

  /** frames of stereo 16-bit PCM, as a copy. */
  render(frames) {
    const r = this.m._fmgme_render(this.pcmPtr, frames);
    if (r < 0) throw Object.assign(new Error(`render ${r}`), { code: r });
    return this.m.HEAP16.slice(this.pcmPtr >> 1, (this.pcmPtr >> 1) + frames * 2);
  }

  /** `frames` of PCM in blocks of `block`, as one array. */
  renderBlocks(frames, block = 4096) {
    const out = new Int16Array(frames * 2);
    for (let done = 0; done < frames; ) {
      const k = Math.min(block, frames - done);
      out.set(this.render(k), done * 2);
      done += k;
    }
    return out;
  }

  skip(frames) {
    return this.m._fmgme_skip(frames);
  }

  /** Skips `frames` in calls of the size the engine takes (what the session does); returns the first refusal or 0. */
  skipAll(frames) {
    for (let left = frames; left > 0; ) {
      const k = Math.min(left, this.layout.skipMax);
      const r = this.skip(k);
      if (r < 0) return r;
      left -= k;
    }
    return 0;
  }

  setMask(mask) {
    this.m._fmgme_set_mask(mask >>> 0);
  }

  /** The state words, as a copy, or the refusal. */
  stateWords() {
    const r = this.m._fmgme_state(this.statePtr, this.layout.stateWords);
    if (r < 0) return r;
    return this.m.HEAPU32.slice(this.statePtr >> 2, (this.statePtr >> 2) + this.layout.stateWords);
  }

  /** The state, read as the page reads it. */
  state() {
    const w = this.stateWords();
    if (typeof w === 'number') return w;
    const L = this.layout;
    const voices = [];
    for (let v = 0; v < w[HEADER.voices]; v++) {
      const o = L.voiceOff + L.voiceStride * v;
      const none = (x) => (x === 0xffffffff ? null : x);
      voices.push({ level: w[o + VOICE.level], note: none(w[o + VOICE.note]), flags: w[o + VOICE.flags], tone: none(w[o + VOICE.tone]), volume: none(w[o + VOICE.volume]), pitch: w[o + VOICE.pitch], env: w[o + VOICE.env] });
    }
    const dsp = new Uint8Array(L.spcWords * 4);
    for (let i = 0; i < L.spcWords; i++) for (let b = 0; b < 4; b++) dsp[i * 4 + b] = (w[L.spcOff + i] >>> (8 * b)) & 0xff;
    return {
      flags: w[HEADER.flags], loopCount: w[HEADER.loopCount], frames: w[HEADER.framesLo] + w[HEADER.framesHi] * 2 ** 32, track: w[HEADER.track],
      trackCount: w[HEADER.trackCount], voiceCount: w[HEADER.voices], format: w[HEADER.format], mask: w[HEADER.mask], endFrames: w[HEADER.endFrames],
      known: w[HEADER.known], loops: w[HEADER.loops], voices, dsp, ended: (w[HEADER.flags] & 2) !== 0,
    };
  }

  /** { kind: 1 ended | 2 unknown, frames, loopFrame } or the refusal. */
  measure(loops = 2, maxTicks = 50000) {
    const p = this.m._fmgme_alloc(16);
    try {
      const r = this.m._fmgme_measure(loops, maxTicks, p);
      if (r < 0) return r;
      const w = this.m.HEAPU32.slice(p >> 2, (p >> 2) + 4);
      return { kind: w[0], frames: w[2], loopFrame: w[3] };
    } finally {
      this.m._fmgme_free(p);
    }
  }

  /** The bytes of text line `line` (a copy), or null. */
  text(line) {
    const n = this.m._fmgme_text(line, this.textPtr, 1024);
    return n < 0 ? null : this.m.HEAPU8.slice(this.textPtr, this.textPtr + n);
  }

  textString(line) {
    const bytes = this.text(line);
    return bytes === null ? null : new TextDecoder('latin1').decode(bytes);
  }

  voiceNames() {
    const names = [];
    for (let v = 0; v < 32; v++) {
      const s = this.textString(16 + v);
      if (s === null) break;
      names.push(s);
    }
    return names;
  }

  spcRam() {
    const p = this.m._fmgme_alloc(0x10000);
    try {
      const r = this.m._fmgme_spc_ram(p, 0x10000);
      return r < 0 ? r : this.m.HEAPU8.slice(p, p + 0x10000);
    } finally {
      this.m._fmgme_free(p);
    }
  }
}

export const peak = (pcm) => pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
