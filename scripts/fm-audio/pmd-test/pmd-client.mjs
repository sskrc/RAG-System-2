// A thin client of the PMD engine's WASM, for the tests (and as the first reading of what the
// Worker of F2b has to do). It runs the Emscripten module in Node: the glue is built for the
// browser (ENVIRONMENT=web,worker), so Node is made to look like a worker for it.
//
// fm-music-viewer-f2a-2026-11-14.md has the contract of the C API.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Where the engine's built files are: the bundle's engines/<name> directory. */
export const engineDir = (name) => path.resolve(here, '../../../apps/frontend-web/public/libs/fm-audio/engines', name);
export const defaultDir = engineDir('pmd');

// Return codes (wrapper.c)
export const ERR = { OK: 0, STATE: -1, SIZE: -2, FORMAT: -3, NOMEM: -4, ARG: -5, UNSUPPORTED: -6, STALLED: -7 };
export const SAMPLE_RATE = 55467;

/** The chip cores the tests run the engine on: [chip, ssg] of fm98_pmd_set_core. 'ymfm' is the engine's default ("hybrid": ymfm's FM,
 *  ADPCM and rhythm, libopna's SSG); 'ymfm-ssg' has ymfm's SSG too; 'libopna' is 98fmplayer's own chip, the bytes of the reference port. */
export const CORES = { libopna: [0, 0], ymfm: [1, 0], 'ymfm-ssg': [1, 1] };

/** The core to test, from FM_AUDIO_PMD_CORE (default 'ymfm'). */
export function coreFromEnv() {
  const name = process.env.FM_AUDIO_PMD_CORE || 'ymfm';
  if (!(name in CORES)) throw new Error(`FM_AUDIO_PMD_CORE is one of ${Object.keys(CORES).join(', ')}, not ${name}`);
  return name;
}

/**
 * The hashes that fix the sound of a core. libopna's are in golden.json (flat: the file the reference port's bytes are
 * checked with); ymfm's and ymfm-ssg's are in golden-ymfm.json, one object each.
 * FM_AUDIO_UPDATE_GOLDEN=1 writes what was measured (merged into the file) and checks nothing.
 */
export function goldenStore(dir, core, libopnaFile, ymfmFile = 'golden-ymfm.json') {
  const file = path.join(dir, core === 'libopna' ? libopnaFile : ymfmFile);
  const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const known = core === 'libopna' ? all : all[core] ?? {};
  const measured = {};
  return {
    updating: process.env.FM_AUDIO_UPDATE_GOLDEN === '1',
    get: (name) => known[name],
    /** What was measured in this run, else what is known: the hash a later test compares with. */
    latest: (name) => measured[name] ?? known[name],
    put: (name, hash) => { measured[name] = hash; },
    flush() {
      if (!Object.keys(measured).length) return 0;
      const again = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
      if (core === 'libopna') Object.assign(again, measured);
      else again[core] = { ...(again[core] ?? {}), ...measured };
      fs.writeFileSync(file, JSON.stringify(again, null, 2) + '\n');
      return Object.keys(measured).length;
    },
  };
}

/** The Emscripten module of an engine (`name`: pmd, or fmp: scripts/fm-audio/fmp-test uses the same client with the FMP driver). */
export async function loadModule(dir = process.env.FM_AUDIO_PMD_DIR || defaultDir, name = 'pmd') {
  globalThis.WorkerGlobalScope ??= class {};
  globalThis.self ??= globalThis;
  globalThis.location ??= { href: pathToFileURL(dir + path.sep).href };
  const glue = await import(pathToFileURL(path.join(dir, `${name}.mjs`)).href + `?t=${Math.random()}`);
  return glue.default({ wasmBinary: fs.readFileSync(path.join(dir, `${name}.wasm`)) });
}

/** The client of a driver's engine: `driver` is the name in the C API (fm98_pmd_*); FMP's client is a subclass (fmp-test/fmp-client.mjs). */
export class Pmd {
  get driver() {
    return 'pmd';
  }

  /** core: a key of CORES (default: FM_AUDIO_PMD_CORE, or 'ymfm'); the module is told before any song is loaded. */
  static async create(dir, core = coreFromEnv()) {
    const pmd = new this(await loadModule(dir, this.prototype.driver));
    const result = pmd.m[`_fm98_${pmd.driver}_set_core`](...CORES[core]);
    if (result !== 0) throw new Error(`fm98_${pmd.driver}_set_core ${core} gave ${result}`);
    pmd.coreName = core;
    return pmd;
  }

  constructor(module) {
    this.m = module;
    const L = (i) => module._fm98_layout(i);
    this.layout = {
      stateWords: L(0), headerWords: L(1), trackOff: L(2), trackStride: L(3), trackCount: L(4),
      drumOff: L(5), drumStride: L(6), ssgOff: L(7), ssgStride: L(8), toneOff: L(9), toneWords: L(10), toneCount: L(11),
      songMax: L(12), ppcMax: L(13), bankMax: L(14), renderMax: L(15), skipMax: L(16), romSize: L(17), poolMax: L(18), measureMaxTicks: L(19),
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
    return this.withBytes(bytes, (p) => this.m[`_fm98_${this.driver}_load`](p, bytes.length));
  }

  loadPcm(slot, bytes) {
    return this.withBytes(bytes, (p) => this.m[`_fm98_${this.driver}_load_pcm`](slot, p, bytes.length));
  }

  setRhythmRom(bytes) {
    return this.withBytes(bytes, (p) => this.m._fm98_set_rhythm_rom(p, bytes.length));
  }

  /** frames of stereo 16-bit PCM, as a copy. */
  render(frames) {
    const r = this.m[`_fm98_${this.driver}_render`](this.pcmPtr, frames);
    if (r < 0) throw Object.assign(new Error(`render ${r}`), { code: r });
    return this.m.HEAP16.slice(this.pcmPtr >> 1, (this.pcmPtr >> 1) + frames * 2);
  }

  /** seconds of PCM, in blocks of `block` frames, as one Int16Array. */
  renderSeconds(seconds, block = 4096) {
    const total = Math.round(seconds * SAMPLE_RATE);
    const out = new Int16Array(total * 2);
    for (let done = 0; done < total; done += block) {
      const n = Math.min(block, total - done);
      out.set(this.render(n), done * 2);
    }
    return out;
  }

  skip(frames) {
    return this.m[`_fm98_${this.driver}_skip`](frames);
  }

  /** Skips any number of frames, in calls of the size the module takes. */
  skipLong(frames) {
    for (let left = frames; left > 0;) {
      const n = Math.min(left, this.layout.skipMax);
      const r = this.skip(n);
      if (r < 0) return r;
      left -= n;
    }
    return frames;
  }

  text(line) {
    const n = this.m[`_fm98_${this.driver}_text`](line, this.textPtr, 1024);
    if (n < 0) return null;
    return this.m.HEAPU8.slice(this.textPtr, this.textPtr + Math.min(n, 1024));
  }

  pcmName(slot) {
    const n = this.m[`_fm98_${this.driver}_pcm_name`](slot, this.scratch, 16);
    if (n < 0) return n;
    return Buffer.from(this.m.HEAPU8.slice(this.scratch, this.scratch + n)).toString('latin1');
  }

  measure(loops, maxTicks) {
    const p = this.m._fm98_alloc(16);
    try {
      const r = this.m[`_fm98_${this.driver}_measure`](loops, maxTicks, p);
      if (r < 0) return r;
      const w = this.m.HEAPU32.subarray(p >> 2, (p >> 2) + 4);
      return { result: w[0], ticks: w[1], frames: w[2], loopFrame: w[3] };
    } finally {
      this.m._fm98_free(p);
    }
  }

  tone(index) {
    const r = this.m[`_fm98_${this.driver}_tone`](index, this.tonePtr);
    if (r < 0) return r;
    return decodeTone(this.m.HEAPU32.subarray(this.tonePtr >> 2, (this.tonePtr >> 2) + this.layout.toneWords));
  }

  toneString(format, toneWords) {
    const p = this.m._fm98_alloc(this.layout.toneWords * 4);
    const s = this.m._fm98_alloc(256);
    try {
      this.m.HEAPU32.set(toneWords, p >> 2);
      const n = this.m._fm98_tone_string(format, p, s, 256);
      if (n < 0) return n;
      return Buffer.from(this.m.HEAPU8.slice(s, s + n)).toString('latin1');
    } finally {
      this.m._fm98_free(p);
      this.m._fm98_free(s);
    }
  }

  /** The state, as objects. */
  state() {
    const n = this.m[`_fm98_${this.driver}_state`](this.statePtr, this.layout.stateWords);
    if (n < 0) return n;
    const w = this.m.HEAPU32.slice(this.statePtr >> 2, (this.statePtr >> 2) + this.layout.stateWords);
    const i32 = new Int32Array(w.buffer, w.byteOffset, w.length);
    const L = this.layout;
    const H = w;
    const tracks = [];
    for (let t = 0; t < L.trackCount; t++) {
      const o = L.trackOff + L.trackStride * t;
      tracks.push({
        playing: !!w[o], info: w[o + 1], ticks: w[o + 2], ticksLeft: w[o + 3], key: w[o + 4], actualKey: w[o + 5],
        tone: w[o + 6], volume: w[o + 7], gate: w[o + 8], detune: i32[o + 9], slotMask: w[o + 10],
        ssgTone: !!w[o + 11], ssgNoise: !!w[o + 12], ppz8Ch: w[o + 13], level: w[o + 14], pan: w[o + 15],
      });
    }
    const drums = [];
    for (let d = 0; d < 6; d++) {
      const o = L.drumOff + L.drumStride * d;
      drums.push({ level: w[o], playing: !!w[o + 1], left: !!w[o + 2], right: !!w[o + 3] });
    }
    const ssg = [];
    for (let c = 0; c < 3; c++) {
      const o = L.ssgOff + L.ssgStride * c;
      ssg.push({
        newEnv: !!w[o], env: [w[o + 1], w[o + 2], w[o + 3], w[o + 4]], sl: w[o + 5], al: w[o + 6], stateOld: w[o + 7], stateNew: w[o + 8],
        envVol: w[o + 9], mix: w[o + 10], vol: w[o + 11], chipPeriod: w[o + 12], chipVolume: w[o + 13], chipMixer: w[o + 14],
      });
    }
    const fm = [];
    for (let c = 0; c < L.toneCount; c++) {
      const o = L.toneOff + L.toneWords * c;
      fm.push(decodeTone(w.subarray(o, o + L.toneWords)));
    }
    return {
      words: w, tracks, drums, ssg, fm,
      version: H[0], flags: H[1], playing: !!(H[1] & 2), paused: !!(H[1] & 4), toneIncluded: !!(H[1] & 16),
      chipYmfm: !!(H[1] & 128), ssgYmfm: !!(H[1] & 256),
      loopCnt: H[2], timerb: H[3], timerbCnt: H[4], timerbCntLoop: H[5], loopTimerbCnt: H[6],
      frames: H[7] + H[8] * 2 ** 32, tempo: H[9], ssgNoiseFreq: H[10], opnaMask: H[11], ppz8Mask: H[12],
      measCnt: H[13], tickInMeas: H[14], measLen: H[15],
      voldown: { fm: H[16], ssg: H[17], adpcm: H[18], rhythm: H[19], ppz8: H[20] },
      pcmStatus: [H[21], H[22], H[23], H[24]],
      ssgRegs: { noise: H[25], mixer: H[26], envPeriod: H[27], envShape: H[28] },
      rhythmTl: H[29], rhythmActive: H[30],
    };
  }
}

export function decodeTone(w) {
  const slots = [];
  for (let s = 0; s < 4; s++) {
    const o = 3 + 10 * s;
    slots.push({ ar: w[o], dr: w[o + 1], sr: w[o + 2], rr: w[o + 3], sl: w[o + 4], tl: w[o + 5], ks: w[o + 6], ml: w[o + 7], dt: w[o + 8], am: w[o + 9] });
  }
  return { id: w[0], alg: w[1], fb: w[2], slots, words: Uint32Array.from(w) };
}

export const TRACK = {
  FM1: 0, FM2: 1, FM3: 2, FM3EX1: 3, FM3EX2: 4, FM3EX3: 5, FM4: 6, FM5: 7, FM6: 8,
  SSG1: 9, SSG2: 10, SSG3: 11, ADPCM: 12, PPZ1: 13,
};

/**
 * The limits (in 64 KiB pages) of the linear memory a WASM file declares: { initial, maximum } (maximum
 * is undefined when there is none). Reads the import and memory sections.
 */
export function wasmMemoryLimits(bytes) {
  let at = 8;
  const leb = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = bytes[at++];
      result += (b & 0x7f) * 2 ** shift;
      if (!(b & 0x80)) return result;
      shift += 7;
    }
  };
  const limits = () => {
    const flag = leb();
    const initial = leb();
    return { initial, maximum: flag & 1 ? leb() : undefined };
  };
  while (at < bytes.length) {
    const id = bytes[at++];
    const size = leb();
    const end = at + size;
    if (id === 5) {
      leb(); // one memory
      return limits();
    }
    if (id === 2) {
      for (let n = leb(); n > 0; n--) {
        at += leb(); // the module name
        at += leb(); // the field name
        const kind = bytes[at++];
        if (kind === 2) return limits();
        if (kind === 0) leb();
        else if (kind === 1) { at++; limits(); }
        else if (kind === 3) { at += 2; }
        else if (kind === 4) { at++; leb(); }
      }
    }
    at = end;
  }
  return undefined;
}
