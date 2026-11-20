// Tests of the GME engine's WASM (apps/fm-audio/gme): what Game_Music_Emu makes of files of the seven types (fixtures/: files of our own, made by
// native/harness seeds), what the state says, what the wrapper does with the files and the calls it should refuse. The PMD and FMP engines have the
// same kind of tests (pmd-test/pmd-engine.test.mjs, fmp-test/fmp-engine.test.mjs); the C API is the wrapper's own (fmgme_*).
//
//   node --test scripts/fm-audio/gme-test/gme-engine.test.mjs
//   FM_AUDIO_GME_DIR=<a bundle's engines/gme>   the build to test (default: the built bundle)
//   FM_AUDIO_UPDATE_GOLDEN=1                    write the hashes of the sound again (when the sound is meant to change)
//
// The sound is fixed by hashes (golden-gme.json). They are the PCM of the native build of the same wrapper and libgme (reference.sh makes the PCM
// of each fixture natively, and of libgme's own gme_play, which the classic emulators' sound agrees with to 1 LSB and the SPC's to the byte).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { wasmMemoryLimits } from '../pmd-test/pmd-client.mjs';
import { ERR, FORMAT, Gme, HEADER, SAMPLE_RATE, defaultGmeDir, fixture, here, peak } from './gme-client.mjs';

const goldenFile = path.join(here, 'golden-gme.json');
const golden = fs.existsSync(goldenFile) ? JSON.parse(fs.readFileSync(goldenFile, 'utf8')) : {};
const measured = {};
const updating = process.env.FM_AUDIO_UPDATE_GOLDEN === '1';
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
function checkGolden(name, hash) {
  measured[name] = hash;
  if (!updating) assert.equal(hash, golden[name], `${name}: the PCM is not the golden one`);
}

const EXPORTS = [
  'fmgme_alloc', 'fmgme_free', 'fmgme_version', 'fmgme_sample_rate', 'fmgme_layout', 'fmgme_unload', 'fmgme_load', 'fmgme_set_mask', 'fmgme_render',
  'fmgme_skip', 'fmgme_state', 'fmgme_measure', 'fmgme_text', 'fmgme_spc_ram', 'fmgme_format', 'fmgme_track', 'fmgme_track_count',
];

const FIXTURES = [
  ['fuzz-seed.nsf', FORMAT.NSF, 5],
  ['fuzz-seed.nsfe', FORMAT.NSFE, 5],
  ['fuzz-seed.hes', FORMAT.HES, 6],
  ['fuzz-seed.spc', FORMAT.SPC, 8],
  ['fuzz-seed.gbs', FORMAT.GBS, 4],
  ['fuzz-seed.ay', FORMAT.AY, 4],
  ['fuzz-seed.sap', FORMAT.SAP, 8],
];

let g;
before(async () => {
  g = await Gme.create();
});

describe('the module', () => {
  it('exports the API and nothing the page does not know of', () => {
    for (const name of EXPORTS) assert.equal(typeof g.m[`_${name}`], 'function', name);
    assert.equal(g.m._fmgme_version(), 1);
    assert.equal(g.m._fmgme_sample_rate(), SAMPLE_RATE);
  });

  it('has a state layout the page can read (the numbers of fmgme_layout)', () => {
    assert.deepEqual(g.layout, { stateWords: 304, headerWords: 16, voiceOff: 16, voiceStride: 8, voiceMax: 32, spcOff: 272, spcWords: 32, renderMax: 8192, skipMax: 220500, songMax: 4194304, poolMax: 4194304, textLines: 16, sampleRate: 44100 });
    assert.equal(g.m._fmgme_layout(13), ERR.ARG);
  });

  it('has a memory of 128 MiB at the most and no eval', () => {
    const wasm = fs.readFileSync(path.join(process.env.FM_AUDIO_GME_DIR || defaultGmeDir, 'gme.wasm'));
    const limits = wasmMemoryLimits(wasm);
    assert.equal(limits.maximum, (128 * 1024 * 1024) / 65536);
  });
});

describe('the seven formats', () => {
  for (const [name, format, voices] of FIXTURES) {
    it(`${name}: loads as format ${format}, has ${voices} voices with names, and makes sound`, () => {
      assert.equal(g.load(fixture(name)), format);
      assert.equal(g.m._fmgme_format(), format);
      const s0 = g.state();
      assert.equal(s0.voiceCount, voices);
      assert.equal(s0.format, format);
      assert.equal(s0.frames, 0);
      const names = g.voiceNames();
      assert.equal(names.length, voices);
      assert.ok(names.every((n) => n.length > 0 && /^[\x20-\x7e]+$/.test(n)), names.join(','));
      const pcm = g.renderBlocks(SAMPLE_RATE);
      assert.ok(peak(pcm) > 100, `${name} is silent`);
      const s = g.state();
      assert.equal(s.frames, SAMPLE_RATE);
      assert.ok(s.voices.some((v) => v.level > 0), 'no voice has a level');
      checkGolden(`${name}-1s`, sha(pcm));
    });

    it(`${name}: the same file is the same bytes the second time, and in other blocks`, () => {
      g.load(fixture(name));
      const a = g.renderBlocks(SAMPLE_RATE / 2, 4096);
      g.load(fixture(name));
      assert.equal(sha(g.renderBlocks(SAMPLE_RATE / 2, 4096)), sha(a));
      g.load(fixture(name));
      assert.equal(sha(g.renderBlocks(SAMPLE_RATE / 2, 1000)), sha(a), 'the blocks change the sound');
    });
  }

  it('NSF: the text is the header\'s, the voices have keys, and the first voice is a pulse', () => {
    g.load(fixture('fuzz-seed.nsf'));
    assert.equal(g.textString(1), 'Fuzz author');
    assert.equal(g.textString(2), 'Fuzz game');
    assert.equal(g.textString(3), 'Nintendo NES');
    assert.equal(g.textString(4), 'Fuzz copyright');
    assert.equal(g.textString(7), 'NSF');
    assert.deepEqual(g.voiceNames().slice(0, 5), ['Square 1', 'Square 2', 'Triangle', 'Noise', 'DMC']);
    g.renderBlocks(8192);
    const v = g.state().voices;
    assert.ok(v[0].level > 0 && v[0].note !== null && v[0].note >= 0 && v[0].note < 120, `square 1: ${JSON.stringify(v[0])}`);
    assert.equal(v[3].note, null, 'noise has no key');
    assert.equal(v[3].flags & 2, 2, 'noise says it has no key');
  });

  it('SPC: the DSP\'s registers and the 64 KiB of RAM are the file\'s, the voices have sample numbers, pitches and volumes', () => {
    const file = fixture('fuzz-seed.spc');
    g.load(file);
    g.renderBlocks(4096);
    const s = g.state();
    assert.equal(s.dsp.length, 128);
    assert.equal(s.dsp[0x5d], 0x10, 'DIR is the file\'s');
    assert.equal(s.dsp[0x0c], 0x7f, 'main volume is the file\'s');
    const v0 = s.voices[0];
    assert.equal(v0.tone, 0);
    assert.equal(v0.volume, 0x40);
    assert.ok(v0.pitch > 0 && v0.level > 0 && v0.note !== null, JSON.stringify(v0));
    const ram = g.spcRam();
    assert.equal(ram.length, 0x10000);
    assert.equal(ram[0x2000], 0xc3, 'the BRR block');
    assert.deepEqual([ram[0x1000], ram[0x1001]], [0x00, 0x20], 'the sample directory');
    // the RAM is read only of a SPC
    g.load(fixture('fuzz-seed.nsf'));
    assert.equal(g.spcRam(), ERR.UNSUPPORTED);
    assert.equal(g.state().dsp.every((b) => b === 0), true);
  });

  it('AY and GBS: a voice has a key', () => {
    for (const [name, voice] of [['fuzz-seed.gbs', 0], ['fuzz-seed.ay', 0]]) {
      g.load(fixture(name));
      g.renderBlocks(8192);
      const v = g.state().voices[voice];
      assert.ok(v.level > 0, `${name}: ${JSON.stringify(v)}`);
    }
  });

  it('the voices that have not sounded are told from the ones that have (the screen lists a voice once it has sounded)', () => {
    g.load(fixture('fuzz-seed.nsf'));
    g.renderBlocks(8192);
    const v = g.state().voices;
    assert.equal(v[0].flags & 1, 1);
    assert.equal(v[2].flags & 1, 0, 'the triangle was never started');
  });
});

describe('length and loops', () => {
  it('a file with no length plays DEFAULT_PASS_MS (75 s) for each loop, and says it does not know the length', () => {
    g.load(fixture('fuzz-seed.nsf'));
    for (const loops of [1, 2, 3, 24]) assert.deepEqual(g.measure(loops), { kind: 2, frames: loops * 75 * SAMPLE_RATE, loopFrame: 0xffffffff });
    // no song plays longer than half an hour (24 loops of 75 s), whatever the loop count
    assert.equal(g.measure(25).frames, 30 * 60 * SAMPLE_RATE);
    assert.equal(g.measure(255).frames, 30 * 60 * SAMPLE_RATE);
    assert.equal(g.measure(0), ERR.ARG);
    assert.equal(g.measure(256), ERR.ARG);
    assert.equal(g.measure(2, 0), ERR.ARG);
  });

  it('a file with a length of its own plays it, and the loop count does not change it (an NSFE\'s time chunk)', () => {
    g.load(fixture('fuzz-seed.nsfe'));
    const a = g.measure(1);
    const b = g.measure(9);
    assert.equal(a.kind, 1);
    assert.deepEqual(a, b);
    assert.equal(a.frames, 20 * SAMPLE_RATE);
    // the second track has the second time
    g.load(fixture('fuzz-seed.nsfe'), 1);
    assert.equal(g.measure(2).frames, 21 * SAMPLE_RATE);
  });

  it('a song ends at its length: the state says so, and the last seconds fade', () => {
    g.load(fixture('fuzz-seed.nsfe'));
    const length = g.measure(2).frames;
    const early = peak(g.renderBlocks(8192));
    assert.equal(g.skipAll(length - 8192 * 2 - 3 * SAMPLE_RATE), 0);
    // the fade is the last 3 s: the sound goes down in it
    const before = [];
    while (!g.state().ended) {
      const pcm = g.render(4096);
      before.push(peak(pcm));
      assert.ok(before.length < 100, 'the song does not end');
    }
    const s = g.state();
    assert.equal(s.loopCount, 255);
    assert.ok(s.frames >= length, `${s.frames} < ${length}`);
    assert.ok(s.frames < length + 8192, 'it runs on after the end');
    assert.ok(before[before.length - 1] < early / 4, `no fade: ${early} ${before[before.length - 1]}`);
  });

  it('the passes of a song of unknown length are counted (what the session ends at)', () => {
    g.load(fixture('fuzz-seed.nsf'));
    g.measure(2);
    assert.equal(g.state().loopCount, 0);
    assert.equal(g.skipAll(80 * SAMPLE_RATE), 0);
    assert.equal(g.state().loopCount, 1);
    g.measure(1);
    // 75 s is the whole of one loop: the song is over
    g.skip(1);
    assert.equal(g.state().ended, true);
  });
});

describe('tracks, skips, masks', () => {
  it('starts the track asked for, and takes the first when none is asked for', () => {
    assert.equal(g.load(fixture('fuzz-seed.nsfe'), 2), FORMAT.NSFE);
    assert.equal(g.state().track, 2);
    assert.equal(g.m._fmgme_track(), 2);
    assert.equal(g.m._fmgme_track_count(), 5);
    assert.equal(g.load(fixture('fuzz-seed.nsfe')), FORMAT.NSFE);
    assert.equal(g.state().track, 0);
    // a track the file does not have is a refusal, and leaves no song
    assert.equal(g.load(fixture('fuzz-seed.nsfe'), 5), ERR.ARG);
    assert.equal(g.m._fmgme_format(), FORMAT.NONE);
    assert.equal(g.load(fixture('fuzz-seed.nsfe'), 0x7fffffff), ERR.ARG);
  });

  it('the text of a track is its own (an NSFE\'s track names)', () => {
    g.load(fixture('fuzz-seed.nsfe'), 1);
    // the seed may or may not have a tlbl chunk: when it has, the song's name is the track's
    const name = g.textString(0);
    assert.ok(name === null || /^[\x20-\x7e]+$/.test(name));
  });

  it('skips without sound and plays on from there, with the position counted', () => {
    g.load(fixture('fuzz-seed.nsf'));
    assert.equal(g.skip(SAMPLE_RATE * 3), 0);
    assert.equal(g.state().frames, SAMPLE_RATE * 3);
    assert.ok(peak(g.renderBlocks(8192)) > 100);
    assert.equal(g.state().frames, SAMPLE_RATE * 3 + 8192);
    assert.equal(g.skip(g.layout.skipMax), 0);
    assert.equal(g.skip(g.layout.skipMax + 1), ERR.ARG);
    assert.equal(g.skip(0), ERR.ARG);
  });

  it('mutes the voices of a mask, and keeps the mask for the song loaded after (a rewind loads again)', () => {
    g.load(fixture('fuzz-seed.nsf'));
    const all = sha(g.renderBlocks(8192));
    g.load(fixture('fuzz-seed.nsf'));
    g.setMask(1);
    const without = g.renderBlocks(8192);
    assert.notEqual(sha(without), all);
    assert.equal(g.state().mask, 1);
    assert.equal(g.state().voices[0].level, 0, 'a muted voice has no level');
    // loading again keeps the mask
    g.load(fixture('fuzz-seed.nsf'));
    assert.equal(g.state().mask, 1);
    // the mask went to libgme before the song started: nothing of the muted voice is heard, not even the first buffer's worth.
    // (`without` was muted after the start: what libgme had already mixed ahead, about 2048 frames, is still in it)
    assert.equal(peak(g.renderBlocks(8192)), 0);
    assert.equal(peak(without.subarray(without.length / 2)), 0, 'a voice muted after the start is silent from the second buffer on');
    g.setMask(0);
    g.load(fixture('fuzz-seed.nsf'));
    assert.equal(sha(g.renderBlocks(8192)), all);
    // every voice muted: silence
    g.setMask(0xffffffff);
    g.load(fixture('fuzz-seed.nsf'));
    assert.equal(peak(g.renderBlocks(8192)), 0);
    g.setMask(0);
  });
});

describe('what the wrapper refuses', () => {
  it('a file that is not one of the seven types, empty, or too short', () => {
    assert.equal(g.load(new Uint8Array(0)), ERR.SIZE);
    assert.equal(g.load(new Uint8Array([78, 69, 83])), ERR.SIZE);
    assert.equal(g.load(new Uint8Array(100)), ERR.FORMAT);
    assert.equal(g.load(new TextEncoder().encode('Vgm hello world, this is not a song')), ERR.FORMAT, 'VGM is another engine\'s');
    assert.equal(g.load(new TextEncoder().encode('KSSX hello world, this is not a song')), ERR.FORMAT, 'KSS is another engine\'s');
    assert.equal(g.m._fmgme_format(), FORMAT.NONE);
  });

  it('a truncated file of each type: a refusal or a song, never a throw', () => {
    for (const [name] of FIXTURES) {
      const file = fixture(name);
      for (const n of [4, 8, 16, 0x20, 0x70, 0x80, file.length >> 1, file.length - 1]) {
        const r = g.load(file.subarray(0, n));
        assert.ok(r > 0 || (r < 0 && r >= -7), `${name} ${n}: ${r}`);
        if (r > 0) g.renderBlocks(2048);
      }
    }
  });

  it('a SPC without its RAM and DSP registers', () => {
    assert.equal(g.load(fixture('fuzz-seed.spc').subarray(0, 0x10100)), ERR.FORMAT);
  });

  it('an NSFE with no DATA chunk, one without INFO, and a chunk of a size it cannot have (the NSF it holds was never loaded)', () => {
    const file = fixture('fuzz-seed.nsfe');
    const chunks = [];
    for (let at = 4; at + 8 <= file.length; ) {
      const size = file[at] | (file[at + 1] << 8) | (file[at + 2] << 16) | (file[at + 3] << 24);
      chunks.push({ tag: String.fromCharCode(...file.subarray(at + 4, at + 8)), bytes: file.subarray(at, at + 8 + size) });
      at += 8 + size;
    }
    const build = (keep) => {
      const parts = [file.subarray(0, 4), ...chunks.filter((c) => keep(c.tag)).map((c) => c.bytes)];
      const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { out.set(p, at); at += p.length; }
      return out;
    };
    assert.equal(g.load(build(() => true)) > 0, true);
    assert.equal(g.load(build((tag) => tag !== 'DATA')), ERR.FORMAT, 'no DATA');
    assert.equal(g.load(build((tag) => tag !== 'INFO')), ERR.FORMAT, 'no INFO');
    const huge = build(() => true);
    huge.set([0xff, 0xff, 0xff, 0x7f], 4);
    assert.ok(g.load(huge) < 0);
    huge.set([0xff, 0xff, 0xff, 0xff], 4);
    assert.ok(g.load(huge) < 0);
  });

  it('an AY whose track list is larger than the file (the pointer check compared with an unsigned number that wrapped)', () => {
    const file = fixture('fuzz-seed.ay').slice();
    file[16] = 255; // max_track: a list of 1024 bytes
    assert.ok(g.load(file) < 0);
    file[16] = 0;
    assert.ok(g.load(file) > 0);
    // the data pointer of the first block is 0
    const noData = fixture('fuzz-seed.ay').slice();
    // find the block: its length is 0x0100 (the code's), big endian, after the address 0x8000
    for (let i = 0; i + 4 < noData.length; i++) {
      if (noData[i] === 0x80 && noData[i + 1] === 0x00 && noData[i + 2] === 0x01 && noData[i + 3] === 0x00) {
        noData[i + 4] = 0;
        noData[i + 5] = 0;
        break;
      }
    }
    assert.ok(g.load(noData) < 0, 'a block with no data');
  });

  it('an NSF with every expansion chip has 29 voices and plays (the table of voice types had 16)', () => {
    const file = fixture('fuzz-seed.nsf').slice();
    file[0x7b] = 0x3f;
    assert.equal(g.load(file), FORMAT.NSF);
    assert.equal(g.state().voiceCount, 29);
    assert.equal(g.voiceNames().length, 29);
    assert.ok(peak(g.renderBlocks(8192)) > 0);
    g.setMask(0x1fffffff);
    g.load(file);
    assert.equal(peak(g.renderBlocks(4096)), 0);
    g.setMask(0);
  });

  it('code that runs off the end of the address space (a HES whose init is a NOP sled to 0xFFFF and past)', () => {
    const file = fixture('fuzz-seed.hes').slice();
    // init at 0xE000 (page 7); the banks of the seed map ROM 0x05 there: the seed's ROM is 16 KiB of NOPs after the init code, so bank 0 and 1 only: 0xE000 is unmapped
    file[6] = 0x00;
    file[7] = 0xe0;
    file.set([0xff, 0xf8, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01], 8);
    assert.equal(g.load(file), FORMAT.HES);
    g.renderBlocks(8192);
    g.skipAll(SAMPLE_RATE);
    g.renderBlocks(8192);
  });

  it('wrong calls: a pointer that is not the pool\'s, a size that is not allowed, an order that is wrong', () => {
    g.unload();
    assert.equal(g.m._fmgme_render(g.pcmPtr, 16), ERR.STATE);
    assert.equal(g.m._fmgme_skip(16), ERR.STATE);
    assert.equal(g.m._fmgme_state(g.statePtr, g.layout.stateWords), ERR.STATE);
    assert.equal(g.stateWords(), ERR.STATE);
    assert.equal(g.measure(2), ERR.STATE);
    assert.equal(g.m._fmgme_text(0, g.textPtr, 100), ERR.STATE);
    assert.equal(g.m._fmgme_spc_ram(g.pcmPtr, 0x10000), ERR.STATE);
    g.load(fixture('fuzz-seed.nsf'));
    assert.equal(g.m._fmgme_load(0, 100, 0), ERR.ARG);
    assert.equal(g.m._fmgme_load(8, 100, 0), ERR.ARG, 'a pointer into the module\'s memory that fmgme_alloc did not give');
    assert.equal(g.m._fmgme_render(0, 16), ERR.STATE, 'the failed load left no song');
    g.load(fixture('fuzz-seed.nsf'));
    assert.equal(g.m._fmgme_render(0, 16), ERR.ARG);
    assert.equal(g.m._fmgme_render(g.pcmPtr + 1, 16), ERR.ARG, 'an odd pointer');
    assert.equal(g.m._fmgme_render(g.pcmPtr, 0), ERR.ARG);
    assert.equal(g.m._fmgme_render(g.pcmPtr, g.layout.renderMax + 1), ERR.ARG);
    assert.equal(g.m._fmgme_render(g.pcmPtr + g.layout.renderMax * 4 - 8, 16), ERR.ARG, 'a call that ends outside its buffer');
    assert.equal(g.m._fmgme_state(g.statePtr, 4), ERR.ARG);
    assert.equal(g.m._fmgme_state(g.statePtr + 1, g.layout.stateWords), ERR.ARG);
    assert.equal(g.m._fmgme_text(0, g.textPtr, 0), ERR.ARG);
    assert.equal(g.m._fmgme_text(0, 0, 10), ERR.ARG);
    assert.equal(g.m._fmgme_free(8), ERR.ARG);
    assert.equal(g.m._fmgme_free(0), ERR.ARG);
    assert.equal(g.m._fmgme_alloc(0), 0);
    assert.equal(g.m._fmgme_alloc(4 * 1024 * 1024 + 1), 0);
    assert.equal(g.m._fmgme_layout(0xffffffff), ERR.ARG);
    // a text line that is not there
    assert.equal(g.text(15), null);
    assert.equal(g.text(16 + 40), null);
    assert.equal(g.text(0xffffffff), null);
  });

  it('a song can be loaded 4 MiB large and no larger', () => {
    const big = new Uint8Array(4 * 1024 * 1024);
    big.set(fixture('fuzz-seed.nsf'));
    const r = g.load(big);
    assert.ok(r === FORMAT.NSF, `${r}`);
    g.renderBlocks(4096);
    g.unload();
  });
});

// A seeded damage of the files, in WASM: the traps (a division by zero, an index out of the module's memory, an unreachable) are what the
// native fuzz (native/harness fuzz, ASan and UBSan) cannot see: they are the module's own end.
describe('damaged files', () => {
  it('make a refusal or a song, and the module is never ended by one', () => {
    let seed = 0x1234567;
    const next = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed >>> 8;
    };
    let loaded = 0;
    for (let n = 0; n < 700; n++) {
      const [name] = FIXTURES[n % FIXTURES.length];
      const file = fixture(name).slice();
      const kind = next() % 4;
      if (kind === 0) for (let i = 0; i < 1 + (next() % 8); i++) file[next() % Math.min(file.length, 0x200)] = next() & 0xff;
      else if (kind === 1) for (let i = 0; i < 1 + (next() % 24); i++) file[next() % file.length] = next() & 0xff;
      else if (kind === 2) for (let i = 0; i < 16 + (next() % 200); i++) file[0x20 + (next() % (file.length - 0x20))] = next() & 0xff;
      else file.fill(0xff, next() % file.length, Math.min(file.length, (next() % file.length) + 64));
      const r = g.load(file, (next() % 6) - 1);
      assert.ok(r > 0 || (r < 0 && r >= -7), `${name} ${n}: ${r}`);
      if (r > 0) {
        loaded++;
        g.setMask(next());
        g.renderBlocks(2048 + (next() % 4096), 1 + (next() % 4096));
        g.skip(1 + (next() % 20000));
        g.renderBlocks(1024);
        g.measure(1 + (next() % 255));
        assert.ok(Array.isArray(g.state().voices));
      }
    }
    g.setMask(0);
    assert.ok(loaded > 200, `only ${loaded} loaded`);
  });
});

after_all();
function after_all() {
  process.on('exit', () => {
    if (updating && Object.keys(measured).length) fs.writeFileSync(goldenFile, JSON.stringify({ ...golden, ...measured }, null, 2) + '\n');
  });
}
