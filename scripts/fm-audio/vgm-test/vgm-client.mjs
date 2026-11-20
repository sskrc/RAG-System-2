// A thin client of the register-log engine's WASM, for the tests: the Emscripten module run in Node (pmd-test/pmd-client.mjs makes Node look like a
// worker for the glue), and the calls of apps/fm-audio/vgm/wrapper.cpp (fmvgm_*) as methods. fm-music-viewer-f5-2026-11-20.md has the contract.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { engineDir, loadModule } from '../pmd-test/pmd-client.mjs';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const defaultVgmDir = engineDir('vgm');
export const fixturesDir = path.join(here, 'fixtures');

export const ERR = { OK: 0, STATE: -1, SIZE: -2, FORMAT: -3, NOMEM: -4, ARG: -5, UNSUPPORTED: -6, STALLED: -7 };
export const SAMPLE_RATE = 44100;
/** The formats, in the numbers of song.h (Format). */
export const FORMAT = { NONE: 0, VGM: 1, VGZ: 2, S98: 3, GYM: 4, DRO: 5 };
export const LAYOUT_KEYS = ['stateWords', 'headerWords', 'voiceOff', 'voiceStride', 'voiceMax', 'renderMax', 'skipMax', 'songMax', 'poolMax', 'textLines', 'sampleRate'];
export const HEADER = { flags: 1, loopCount: 2, framesLo: 3, framesHi: 4, format: 5, maskLo: 6, maskHi: 7, voices: 8, chips: 9, total: 10, loops: 11 };
export const VOICE = { level: 0, note: 1, flags: 2, chip: 3, inst: 4, channel: 5, tone: 6 };
/** The text lines (song.h TextLine). */
export const TEXT = { title: 0, author: 1, game: 2, system: 3, date: 4, converter: 5, notes: 6, format: 7, titleJp: 8, gameJp: 9, systemJp: 10, authorJp: 11, chips: 12, unsupported: 13, flags: 14 };
/** The chip types (song.h ChipType). */
export const CHIP = { YM2612: 0, YM2151: 1, YM2413: 2, YM2203: 3, YM2608: 4, YM2610: 5, YM3812: 6, YM3526: 7, Y8950: 8, YMF262: 9, SN76489: 10, AY8910: 11 };

export const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(fixturesDir, name)));

export class Vgm {
  static async create(dir = process.env.FM_AUDIO_VGM_DIR || defaultVgmDir) {
    return new Vgm(await loadModule(dir, 'vgm'));
  }

  constructor(module) {
    this.m = module;
    this.layout = Object.fromEntries(LAYOUT_KEYS.map((key, i) => [key, module._fmvgm_layout(i)]));
    this.statePtr = module._fmvgm_alloc(this.layout.stateWords * 4);
    this.textPtr = module._fmvgm_alloc(1024);
    this.pcmPtr = module._fmvgm_alloc(this.layout.renderMax * 4);
  }

  put(bytes) {
    const ptr = this.m._fmvgm_alloc(Math.max(1, bytes.length));
    if (ptr) this.m.HEAPU8.set(bytes, ptr);
    return ptr;
  }

  withBytes(bytes, fn) {
    const ptr = this.put(bytes);
    if (!ptr) throw new Error(`fmvgm_alloc refused ${bytes.length} bytes`);
    try {
      return fn(ptr);
    } finally {
      this.m._fmvgm_free(ptr);
    }
  }

  load(bytes) {
    return this.withBytes(bytes, (p) => this.m._fmvgm_load(p, bytes.length, 0));
  }

  unload() {
    this.m._fmvgm_unload();
  }

  render(frames) {
    const r = this.m._fmvgm_render(this.pcmPtr, frames);
    if (r < 0) throw Object.assign(new Error(`render ${r}`), { code: r });
    return this.m.HEAP16.slice(this.pcmPtr >> 1, (this.pcmPtr >> 1) + frames * 2);
  }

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
    return this.m._fmvgm_skip(frames);
  }

  skipAll(frames) {
    for (let left = frames; left > 0; ) {
      const k = Math.min(left, this.layout.skipMax);
      const r = this.skip(k);
      if (r < 0) return r;
      left -= k;
    }
    return 0;
  }

  /** The mask is a pair of 32-bit words: the voices 0..31 and 32..63. */
  setMask(lo, hi = 0) {
    this.m._fmvgm_set_mask(lo >>> 0, hi >>> 0);
  }

  setRhythm(bytes) {
    if (bytes) this.m.HEAPU8.set(bytes, this.m._fmvgm_rhythm_ptr());
    this.m._fmvgm_set_rhythm(bytes ? 1 : 0);
  }

  stateWords() {
    const r = this.m._fmvgm_state(this.statePtr, this.layout.stateWords);
    if (r < 0) return r;
    return this.m.HEAPU32.slice(this.statePtr >> 2, (this.statePtr >> 2) + this.layout.stateWords);
  }

  state() {
    const w = this.stateWords();
    if (typeof w === 'number') return w;
    const L = this.layout;
    const none = (x) => (x === 0xffffffff ? null : x);
    const voices = [];
    for (let v = 0; v < w[HEADER.voices]; v++) {
      const o = L.voiceOff + L.voiceStride * v;
      voices.push({ level: w[o + VOICE.level], note: none(w[o + VOICE.note]), flags: w[o + VOICE.flags], chip: w[o + VOICE.chip], inst: w[o + VOICE.inst], channel: w[o + VOICE.channel], tone: none(w[o + VOICE.tone]) });
    }
    return {
      flags: w[HEADER.flags], loopCount: w[HEADER.loopCount], frames: w[HEADER.framesLo] + w[HEADER.framesHi] * 2 ** 32, format: w[HEADER.format],
      mask: [w[HEADER.maskLo], w[HEADER.maskHi]], voiceCount: w[HEADER.voices], chips: w[HEADER.chips], total: w[HEADER.total], loops: w[HEADER.loops], voices,
    };
  }

  /** {result, frames, loopFrame}: result 0 loops, 1 ended. */
  measure(loops = 2) {
    const p = this.m._fmvgm_alloc(16);
    try {
      const r = this.m._fmvgm_measure(loops, 50000, p);
      if (r < 0) return r;
      const w = this.m.HEAPU32.slice(p >> 2, (p >> 2) + 4);
      return { result: w[0], frames: w[2], loopFrame: w[3] === 0xffffffff ? null : w[3] };
    } finally {
      this.m._fmvgm_free(p);
    }
  }

  text(line) {
    const n = this.m._fmvgm_text(line, this.textPtr, 512);
    return n < 0 ? null : this.m.HEAPU8.slice(this.textPtr, this.textPtr + n);
  }

  textString(line) {
    const bytes = this.text(line);
    return bytes === null ? null : new TextDecoder('utf-8').decode(bytes);
  }

  voiceNames() {
    const names = [];
    for (let v = 0; v < 64; v++) {
      const s = this.textString(16 + v);
      if (s === null) break;
      names.push(s);
    }
    return names;
  }
}

export const peak = (pcm) => pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** Mono mix of an interleaved stereo block, the DC taken out. */
export function mono(pcm, from = 0, frames = pcm.length / 2 - from) {
  const out = new Float64Array(frames);
  let sum = 0;
  for (let i = 0; i < frames; i++) {
    out[i] = (pcm[(from + i) * 2] + pcm[(from + i) * 2 + 1]) / 2;
    sum += out[i];
  }
  const mean = sum / frames;
  for (let i = 0; i < frames; i++) out[i] -= mean;
  return out;
}

/** The frequency of the strongest component, by a DFT of the bins near `guess` Hz (± `span`), 0.5 Hz apart. */
export function dominant(signal, guess, span = 60, rate = SAMPLE_RATE) {
  let best = 0;
  let bestPower = -1;
  for (let f = guess - span; f <= guess + span; f += 0.5) {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * f) / rate;
    for (let i = 0; i < signal.length; i++) {
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / signal.length);
      re += signal[i] * hann * Math.cos(w * i);
      im += signal[i] * hann * Math.sin(w * i);
    }
    const power = re * re + im * im;
    if (power > bestPower) {
      bestPower = power;
      best = f;
    }
  }
  return best;
}

export const rms = (signal) => Math.sqrt(signal.reduce((s, v) => s + v * v, 0) / Math.max(1, signal.length));
