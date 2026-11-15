// A thin client of the KSS engine's WASM, for the tests: the PMD engine's way (pmd-test/pmd-client.mjs runs the Emscripten module in Node),
// with the calls of apps/fm-audio/kss (fm98_kss_*) and the layout of its state (wrapper.c; kssState.ts reads the same on the page).
import fs from 'node:fs';
import path from 'node:path';

import { ERR, engineDir, loadModule } from '../pmd-test/pmd-client.mjs';

export { ERR };
export const SAMPLE_RATE = 48000;
export const defaultKssDir = engineDir('kss');

/** The words of the state: the header, then a record of 12 words for each of the 36 channels (wrapper.c). */
export const HEADER = { flags: 1, loopCount: 2, libkssLoops: 3, stop: 4, framesLo: 5, framesHi: 6, trackMin: 7, trackMax: 8, song: 9, type: 10, maskA: 11, maskB: 12, psgNoise: 13, psgEnvPeriod: 14, psgEnvShape: 15, opllRhythm: 16, sngNoise: 17, sngNoiseFreq: 18, sngNoiseVolume: 19, clock: 20, psgMixer: 21, infoCount: 22 };
export const FLAG = { loaded: 1, playing: 2, sega: 0x10, fmpac: 0x20, msxAudio: 0x40, sn76489: 0x80, kssx: 0x100, stereo: 0x200, mbkMissing: 0x400 };
export const CH = { psg: 0, scc: 3, opll: 8, opllRhythm: 17, opl: 22, oplAdpcm: 31, sng: 32, count: 36 };
export const FIELD = { active: 0, period: 1, block: 2, volume: 3, tone: 4, level: 5, x0: 6, x1: 7, x2: 8 };
/** The files of drivers (kss-drivers) a test may be given by FM_AUDIO_KSS_DRIVERS: the names harness.c and ref.c take, by the number fm98_kss_set_driver takes. */
export const DRIVER_FILES = ['mgsdrv.bin', 'kinrou5.bin', 'mpk106.bin', 'mpk103.bin', 'opx4kss.bin', 'mbr143.bin'];

export class Kss {
  static async create(dir = process.env.FM_AUDIO_KSS_DIR || defaultKssDir) {
    return new Kss(await loadModule(dir, 'kss'));
  }

  constructor(module) {
    this.m = module;
    const L = (i) => module._fm98_layout(i);
    this.layout = { stateWords: L(0), headerWords: L(1), trackOff: L(2), trackStride: L(3), trackCount: L(4), songMax: L(12), mbkMax: L(13), driverMax: L(14), renderMax: L(15), skipMax: L(16), poolMax: L(18), measureMaxTicks: L(19) };
    this.statePtr = module._fm98_alloc(this.layout.stateWords * 4);
    this.textPtr = module._fm98_alloc(1024);
    this.pcmPtr = module._fm98_alloc(this.layout.renderMax * 4);
    this.scratch = module._fm98_alloc(512);
  }

  put(bytes) {
    const ptr = this.m._fm98_alloc(Math.max(1, bytes.length));
    if (ptr) this.m.HEAPU8.set(bytes, ptr);
    return ptr;
  }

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
    return this.withBytes(bytes, (p) => this.m._fm98_kss_load(p, bytes.length));
  }

  loadMbm(bytes) {
    return this.withBytes(bytes, (p) => this.m._fm98_kss_load_mbm(p, bytes.length));
  }

  loadPcm(slot, bytes) {
    return this.withBytes(bytes, (p) => this.m._fm98_kss_load_pcm(slot, p, bytes.length));
  }

  setDriver(kind, bytes) {
    return this.withBytes(bytes, (p) => this.m._fm98_kss_set_driver(kind, p, bytes.length));
  }

  /** Gives every driver file of `dir` that is there; returns how many. */
  giveDrivers(dir) {
    let given = 0;
    DRIVER_FILES.forEach((name, kind) => {
      const file = path.join(dir, name);
      if (fs.existsSync(file) && this.setDriver(kind, fs.readFileSync(file)) === 0) given++;
    });
    return given;
  }

  render(frames) {
    const r = this.m._fm98_kss_render(this.pcmPtr, frames);
    if (r < 0) throw Object.assign(new Error(`render ${r}`), { code: r });
    return this.m.HEAP16.slice(this.pcmPtr >> 1, (this.pcmPtr >> 1) + frames * 2);
  }

  /** `frames` frames of PCM in blocks of `block`, as one Int16Array. */
  renderFrames(frames, block = 4096) {
    const out = new Int16Array(frames * 2);
    for (let done = 0; done < frames; done += block) {
      const n = Math.min(block, frames - done);
      out.set(this.render(n), done * 2);
    }
    return out;
  }

  skip(frames) {
    return this.m._fm98_kss_skip(frames);
  }

  state() {
    const r = this.m._fm98_kss_state(this.statePtr, this.layout.stateWords);
    if (r < 0) throw Object.assign(new Error(`state ${r}`), { code: r });
    return this.m.HEAPU32.slice(this.statePtr >> 2, (this.statePtr >> 2) + this.layout.stateWords);
  }

  /** The record of channel `index`: {active, period, block, volume, tone, level, x0, x1, x2}. */
  channel(words, index) {
    const o = this.layout.trackOff + this.layout.trackStride * index;
    return Object.fromEntries(Object.entries(FIELD).map(([name, at]) => [name, words[o + at]]));
  }

  setMask(a, b = 0) {
    this.m._fm98_kss_set_mask(a >>> 0, b >>> 0);
  }

  measure(loops, maxTicks) {
    const p = this.m._fm98_alloc(16);
    try {
      const r = this.m._fm98_kss_measure(loops, maxTicks, p);
      if (r < 0) return r;
      const w = this.m.HEAPU32.slice(p >> 2, (p >> 2) + 4);
      return { result: ['loops', 'ended', 'budget'][w[0]], frames: w[2], loopFrame: w[3] === 0xffffffff ? null : w[3] };
    } finally {
      this.m._fm98_free(p);
    }
  }

  /** Text line `line` as a string (latin1), or the error code. */
  text(line) {
    const n = this.m._fm98_kss_text(line, this.textPtr, 1024);
    return n < 0 ? n : Buffer.from(this.m.HEAPU8.slice(this.textPtr, this.textPtr + n)).toString('latin1');
  }

  pcmName(slot) {
    const n = this.m._fm98_kss_pcm_name(slot, this.scratch, 16);
    return n < 0 ? n : Buffer.from(this.m.HEAPU8.slice(this.scratch, this.scratch + n)).toString('latin1');
  }

  pcmStatus(slot) {
    return this.m._fm98_kss_pcm_status(slot);
  }

  unload() {
    this.m._fm98_kss_unload();
  }
}
