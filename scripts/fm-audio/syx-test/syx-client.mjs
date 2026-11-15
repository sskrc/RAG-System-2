// A thin client of the SysEx voice engine's WASM, for the tests: the PMD engine's way (pmd-test/pmd-client.mjs runs the Emscripten module in Node), with the calls of
// apps/fm-audio/syx (fm98_syx_*) and the layout of its state (wrapper.cpp; syxState.ts reads the same on the page).
import { ERR, engineDir, loadModule } from '../pmd-test/pmd-client.mjs';

export { ERR };
export const RATE = { dx7: 44100, tx81z: 55930 };
export const KIND = { dx7: 0, tx81z: 1 };
export const defaultSyxDir = engineDir('syx');
export const RENDER_MAX = 4096;
export const STATE_WORDS = 8;

export class Syx {
  static async create(dir = process.env.FM_AUDIO_SYX_DIR || defaultSyxDir) {
    return new Syx(await loadModule(dir, 'syx'));
  }

  constructor(module) {
    this.m = module;
    this.pcmPtr = module._fm98_alloc(RENDER_MAX * 4);
    this.statePtr = module._fm98_alloc(STATE_WORDS * 4);
    this.voicePtr = module._fm98_alloc(128);
  }

  start(kind) {
    return this.m._fm98_syx_start(typeof kind === 'string' ? KIND[kind] : kind);
  }

  /** `bytes` as given (any length: a test of the engine's refusal gives a wrong one). */
  setVoice(bytes) {
    const ptr = this.m._fm98_alloc(Math.max(1, bytes.length));
    this.m.HEAPU8.set(bytes, ptr);
    try {
      return this.m._fm98_syx_set_voice(ptr, bytes.length);
    } finally {
      this.m._fm98_free(ptr);
    }
  }

  noteOn(note, velocity = 100) {
    return this.m._fm98_syx_note_on(note, velocity);
  }

  noteOff(note) {
    return this.m._fm98_syx_note_off(note);
  }

  allOff() {
    return this.m._fm98_syx_all_off();
  }

  /** A copy of `frames` frames (any number: it is rendered in calls of the engine's largest). */
  render(frames) {
    const out = new Int16Array(frames * 2);
    for (let done = 0; done < frames; ) {
      const n = Math.min(RENDER_MAX, frames - done);
      const r = this.m._fm98_syx_render(this.pcmPtr, n);
      if (r < 0) throw new Error(`render gave ${r}`);
      out.set(this.m.HEAP16.subarray(this.pcmPtr >> 1, (this.pcmPtr >> 1) + n * 2), done * 2);
      done += n;
    }
    return out;
  }

  renderRaw(frames) {
    return this.m._fm98_syx_render(this.pcmPtr, frames);
  }

  state() {
    const r = this.m._fm98_syx_state(this.statePtr, STATE_WORDS);
    if (r < 0) throw new Error(`state gave ${r}`);
    return this.m.HEAPU32.slice(this.statePtr >> 2, (this.statePtr >> 2) + STATE_WORDS);
  }
}

/** The held keys of a state's words. */
export const heldKeys = (words) => {
  const held = [];
  for (let n = 0; n < 128; n++) if ((words[1 + (n >> 5)] >>> (n & 31)) & 1) held.push(n);
  return held;
};
