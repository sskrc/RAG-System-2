// A thin client of the FMP engine's WASM, for the tests: the PMD engine's client (pmd-test/pmd-client.mjs) with the FMP driver's
// calls (fm98_fmp_*). The state is laid out the same way, so the reading of it is the same.
import path from 'node:path';

import { Pmd, engineDir } from '../pmd-test/pmd-client.mjs';

export const defaultFmpDir = engineDir('fmp');

export class Fmp extends Pmd {
  get driver() {
    return 'fmp';
  }

  static async create(dir = process.env.FM_AUDIO_FMP_DIR || defaultFmpDir, core) {
    return super.create(dir, core);
  }

  /** The SSG tone `index` of the file (6 words), or the error. */
  ssgTone(index) {
    const p = this.m._fm98_alloc(24);
    try {
      const r = this.m._fm98_fmp_ssg_tone(index, p);
      return r < 0 ? r : Array.from(this.m.HEAPU32.subarray(p >> 2, (p >> 2) + 6));
    } finally {
      this.m._fm98_free(p);
    }
  }

  ssgToneCount() {
    return this.m._fm98_fmp_ssg_tone_count();
  }

  toneCount() {
    return this.m._fm98_fmp_tone_count();
  }

  digest() {
    return this.m._fm98_fmp_ppz_digest();
  }

  core() {
    return [this.m._fm98_fmp_core(0), this.m._fm98_fmp_core(1)];
  }
}

export const fixturesDir = path.resolve(import.meta.dirname, '../pmd-test/fixtures');
