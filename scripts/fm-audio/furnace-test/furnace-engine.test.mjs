// Tests of the Furnace engine's WASM (apps/fm-audio/furnace): what Furnace's engine makes of modules of our own (fixtures/: written by Furnace's own
// saveFur and saveDMF through native/maker.cpp), what the state says, what the wrapper does with files and calls it should refuse, and hostile modules
// (a fuzz of damaged and structured ones). The GME and FMP engines have the same kind of tests (gme-test/gme-engine.test.mjs); the C API is the wrapper's (fmfur_*).
//
//   node --test scripts/fm-audio/furnace-test/furnace-engine.test.mjs
//   FM_AUDIO_FURNACE_DIR=<a bundle's engines/furnace>   the build to test (default: the built bundle)
//   FM_AUDIO_UPDATE_GOLDEN=1                            write the hashes of the sound again (from the WASM: check them against reference.sh's native ones)
//
// The sound is fixed by hashes (golden-furnace.json). reference.sh makes the PCM of each fixture natively (Furnace's command line player's `-output`) and compares
// it with the WASM's; the hashes are those of the WASM's PCM when the two agreed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import zlib from 'node:zlib';

import { ERR, FORMAT, Furnace, HEADER, SAMPLE_RATE, fixture, here, peak } from './furnace-client.mjs';

const goldenFile = path.join(here, 'golden-furnace.json');
const golden = fs.existsSync(goldenFile) ? JSON.parse(fs.readFileSync(goldenFile, 'utf8')) : {};
const measured = {};
const updating = process.env.FM_AUDIO_UPDATE_GOLDEN === '1';
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
function checkGolden(name, hash) {
  measured[name] = hash;
  if (!updating) assert.equal(hash, golden[name], `${name}: the PCM is not the golden one`);
}

const EXPORTS = [
  'fmfur_alloc', 'fmfur_free', 'fmfur_version', 'fmfur_sample_rate', 'fmfur_layout', 'fmfur_unload', 'fmfur_load', 'fmfur_set_mask', 'fmfur_render',
  'fmfur_skip', 'fmfur_state', 'fmfur_measure', 'fmfur_text', 'fmfur_format', 'fmfur_track', 'fmfur_track_count',
];

// [file, the format, how many frames the golden covers]
const FIXTURES = [
  ['genesis.fur', FORMAT.FUR, 44100],
  ['genesis.dmf', FORMAT.DMF, 44100],
  ['genesis-nes.fur', FORMAT.FUR, 44100],
  ['genesis-nes-pcspkr.fur', FORMAT.FUR, 44100],
];

let f;
before(async () => {
  f = await Furnace.create();
});

describe('the module', () => {
  it('exports the API and nothing the page does not know of', () => {
    for (const name of EXPORTS) assert.equal(typeof f.m[`_${name}`], 'function', name);
    assert.equal(f.m._fmfur_version(), 1);
    assert.equal(f.m._fmfur_sample_rate(), SAMPLE_RATE);
    assert.equal(typeof f.m._malloc, 'undefined', 'malloc is not exported');
    assert.equal(typeof f.m._free, 'undefined', 'free is not exported');
  });

  it('has a state layout the page can read (the numbers of fmfur_layout)', () => {
    assert.deepEqual(f.layout, { stateWords: 528, headerWords: 16, voiceOff: 16, voiceStride: 8, voiceMax: 64, spcOff: 528, spcWords: 0, renderMax: 8192, skipMax: 220500, songMax: 8388608, poolMax: 8388608, textLines: 16, sampleRate: 44100 });
    assert.equal(f.m._fmfur_layout(13), -1);
  });

  it('gives out its own buffers only, and takes them back once', () => {
    const p = f.m._fmfur_alloc(100);
    assert.ok(p);
    assert.equal(f.m._fmfur_free(p + 1), ERR.ARG);
    assert.equal(f.m._fmfur_free(p), 0);
    assert.equal(f.m._fmfur_free(p), ERR.ARG);
    assert.equal(f.m._fmfur_alloc(0), 0);
    assert.equal(f.m._fmfur_alloc(f.layout.poolMax + 1), 0);
  });
});

describe('a module of our own', () => {
  for (const [name, format, frames] of FIXTURES) {
    it(`${name}: is loaded as format ${format}, says what it is, and plays the same PCM every time`, () => {
      const bytes = fixture(name);
      assert.equal(f.load(bytes), 0, 'load');
      const s = f.state();
      assert.equal(s.format, format);
      assert.equal(s.trackCount, 1);
      assert.ok(s.voiceCount >= 6, `channels ${s.voiceCount}`);
      assert.equal(f.m._fmfur_format(), format);
      const first = f.renderBlocks(frames);
      assert.ok(peak(first) > 1000, 'it makes sound');
      checkGolden(name, sha(first));
      f.unload();
      assert.equal(f.load(bytes), 0);
      assert.equal(sha(f.renderBlocks(frames)), sha(first), 'the same bytes again');
      // a different size of call makes the same sound
      f.unload();
      assert.equal(f.load(bytes), 0);
      assert.equal(sha(f.renderBlocks(frames, 1000)), sha(first), 'blocks of 1000 frames');
    });
  }

  it('names the song and its author, and the channels', () => {
    assert.equal(f.load(fixture('genesis.fur')), 0);
    assert.equal(f.textString(0), 'Fixture Genesis');
    assert.equal(f.textString(1), 'RAG-System');
    assert.ok((f.voiceNames()[0] ?? '').length > 0, 'the first channel has a name');
    assert.equal(f.load(fixture('genesis-nes.fur')), 0);
    assert.equal(f.textString(0), 'Fixture Genesis and NES');
    assert.ok(f.state().voiceCount > 10);
  });

  it('shows what plays: the keys and the levels move, and a muted channel is silent', () => {
    assert.equal(f.load(fixture('genesis.fur')), 0);
    f.renderBlocks(2048);
    const s = f.state();
    assert.ok(s.voices.some((v) => v.note !== null && v.level > 0), 'some channel has a key and a level');
    assert.ok(s.voices.some((v) => (v.flags & 1) !== 0), 'some channel has sounded');
    assert.equal(s.ended, false);
    f.unload();
    assert.equal(f.load(fixture('genesis.fur')), 0);
    const all = f.renderBlocks(22050);
    // every channel muted: no sound
    f.unload();
    f.setMask(0xffffffff, 0xffffffff);
    assert.equal(f.load(fixture('genesis.fur')), 0);
    // (the YM2612 keeps a little of its output stage's offset: a muted song is far quieter than the song, not exactly silent)
    const muted = peak(f.renderBlocks(22050));
    assert.ok(muted < 2000 && muted * 8 < peak(all), `all muted (${muted})`);
    assert.equal(f.stateWords()[HEADER.mask], 0xffffffff);
    f.setMask(0, 0);
    // one channel muted changes the sound, not to silence
    f.unload();
    f.setMask(1, 0);
    assert.equal(f.load(fixture('genesis.fur')), 0);
    const one = f.renderBlocks(22050);
    assert.notEqual(sha(one), sha(all));
    f.unload();
    f.setMask(0, 0);
  });

  it('skips as it renders (the same state afterwards)', () => {
    assert.equal(f.load(fixture('genesis.fur')), 0);
    f.renderBlocks(8000);
    const rendered = f.state();
    f.unload();
    assert.equal(f.load(fixture('genesis.fur')), 0);
    assert.equal(f.skipAll(8000), 0);
    const skipped = f.state();
    assert.equal(skipped.frames, rendered.frames);
    assert.deepEqual(skipped.voices.map((v) => v.note), rendered.voices.map((v) => v.note));
  });

  it('counts a loop when the song reaches its end, and the length the engine measured is the length it plays (the native player writes 141122 frames of one pass)', () => {
    assert.equal(f.load(fixture('genesis.fur')), 0);
    f.renderBlocks(100000);
    assert.equal(f.state().loopCount, 0);
    f.renderBlocks(60000);
    assert.equal(f.state().loopCount, 1);
    assert.equal(f.state().ended, false, 'the song goes on into its loop');
    f.unload();
    assert.equal(f.load(fixture('genesis.fur')), 0);
    assert.ok(Math.abs(f.measure(1).frames - 141122) < 2000, `one pass is ${f.measure(1).frames} frames`);
  });

  it('measures the song from the engine\'s own numbers, with a loop', () => {
    assert.equal(f.load(fixture('genesis.fur')), 0);
    const one = f.measure(1);
    const two = f.measure(2);
    assert.ok(one.frames > SAMPLE_RATE, `one pass is more than a second (${one.frames})`);
    assert.ok(two.frames >= one.frames, 'two loops are not shorter');
    assert.notEqual(one.kind, 2, 'the length is known');
    assert.equal(f.measure(0), ERR.ARG);
    assert.equal(f.measure(256), ERR.ARG);
  });
});

describe('what it refuses', () => {
  it('empty, too large, a pointer that is not its own, and a subsong that is not there', () => {
    const bytes = fixture('genesis.fur');
    assert.equal(f.load(new Uint8Array(0)), ERR.SIZE);
    assert.equal(f.m._fmfur_load(1234, 100, -1), ERR.ARG, 'a pointer of nobody\'s');
    assert.equal(f.load(bytes, 5), ERR.ARG, 'no subsong 5');
    assert.equal(f.load(bytes, -2), ERR.ARG);
    assert.equal(f.m._fmfur_state(0, 528), ERR.ARG);
    assert.equal(f.state(), ERR.STATE, 'no song after a refusal');
    assert.equal(f.m._fmfur_render(f.pcmPtr, 0), ERR.ARG);
    assert.equal(f.m._fmfur_render(f.pcmPtr, 8193), ERR.ARG);
    assert.equal(f.m._fmfur_skip(0), ERR.ARG);
    assert.equal(f.m._fmfur_skip(220501), ERR.ARG);
    assert.equal(f.m._fmfur_render(f.pcmPtr, 100), ERR.STATE);
  });

  it('files that are not a Furnace or a DefleMask module, even when the engine would read them', () => {
    const noise = Uint8Array.from({ length: 4000 }, (_, i) => (i * 2654435761) >>> 24);
    assert.equal(f.load(noise), ERR.FORMAT);
    assert.equal(f.load(new TextEncoder().encode('# a text that is not a module '.repeat(20))), ERR.FORMAT);
    assert.equal(f.load(Uint8Array.from(zlib.deflateSync(Buffer.from('not a module at all, but zlib. '.repeat(10))))), ERR.FORMAT);
    // a tracker's module, which the engine reads: Furnace's player of ProTracker files
    const mod = new Uint8Array(1084 + 1024);
    mod.set(new TextEncoder().encode('M.K.'), 1080);
    assert.equal(f.load(mod), ERR.FORMAT);
    // a Furnace module's mark and nothing after it
    assert.notEqual(f.load(new TextEncoder().encode('-Furnace module-' + 'x'.repeat(30))), 0);
    assert.equal(f.state(), ERR.STATE);
  });

  it('a module that is damaged is refused and leaves the engine as it was', () => {
    const good = fixture('genesis.fur');
    assert.equal(f.load(good), 0);
    const reference = sha(f.renderBlocks(4096));
    const raw = zlib.inflateSync(Buffer.from(good));
    const cut = zlib.deflateSync(raw.subarray(0, raw.length >> 1));
    assert.notEqual(f.load(Uint8Array.from(cut)), 0);
    assert.equal(f.load(good), 0);
    assert.equal(sha(f.renderBlocks(4096)), reference, 'a refused module changes nothing for the next');
  });
});

// ---------------------------------------------------------------- hostile modules

/** A small deterministic generator (mulberry32). */
const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const EDGE = [0, 1, 2, 3, 7, 8, 15, 16, 31, 32, 63, 64, 127, 128, 255, 256, 0x7fff, 0x8000, 0xffff, 0x7fffffff, 0xffffffff];

/** The module unpacked, its bytes written over at random (the edges of a range, or anything, as 1, 2 or 4 bytes), a stretch cut, copied or added, and packed again. */
function damaged(raw, next) {
  const bytes = Buffer.from(raw);
  const edits = 1 + Math.floor(next() * 12);
  for (let i = 0; i < edits; i++) {
    const at = Math.floor(next() * bytes.length);
    const value = next() < 0.7 ? EDGE[Math.floor(next() * EDGE.length)] : Math.floor(next() * 0x100000000);
    const width = [1, 2, 4][Math.floor(next() * 3)];
    for (let b = 0; b < width && at + b < bytes.length; b++) bytes[at + b] = (value >>> (8 * b)) & 0xff;
  }
  let out = bytes;
  const roll = next();
  if (roll < 0.1) out = bytes.subarray(0, 20 + Math.floor(next() * (bytes.length - 20)));
  else if (roll < 0.15) out = Buffer.concat([bytes, bytes.subarray(0, Math.floor(next() * bytes.length))]);
  else if (roll < 0.2) out = Buffer.concat([bytes.subarray(0, 100), bytes.subarray(100 + Math.floor(next() * 500))]);
  return Uint8Array.from(next() < 0.9 ? zlib.deflateSync(out) : out);
}

describe('hostile modules', () => {
  const sources = ['genesis.fur', 'genesis-nes.fur', 'genesis-nes-pcspkr.fur', 'genesis.dmf'].map((name) => [name, zlib.inflateSync(Buffer.from(fixture(name)))]);
  for (const seed of [101, 202, 303, 404]) {
    it(`seed ${seed}: 900 damaged modules are read or refused, never a trap, and the engine plays the good one after`, () => {
      const next = rng(seed);
      let accepted = 0;
      let traps = 0;
      const outcomes = new Map();
      for (let i = 0; i < 900; i++) {
        const [name, raw] = sources[i % sources.length];
        const bytes = damaged(raw, next);
        try {
          const r = f.load(bytes);
          outcomes.set(r, (outcomes.get(r) ?? 0) + 1);
          if (r === 0) {
            accepted++;
            f.renderBlocks(1024);
            f.stateWords();
            f.measure(2);
            f.setMask(0x55555555, 0xaaaaaaaa);
            f.renderBlocks(512);
            f.setMask(0, 0);
          }
        } catch (error) {
          // a WebAssembly trap (RuntimeError) or a JavaScript exception out of the module: the hole this test is for
          traps++;
          assert.fail(`${name} seed ${seed} item ${i}: ${error?.message ?? error}`);
        }
      }
      assert.equal(traps, 0);
      assert.ok(accepted > 30, `some damaged modules still load (${accepted}); outcomes ${JSON.stringify([...outcomes])}`);
      assert.equal(f.load(fixture('genesis.fur')), 0);
      assert.equal(sha(f.renderBlocks(44100)), golden['genesis.fur'] ?? measured['genesis.fur'], 'the good module still plays as it did');
    });
  }
});

describe('the sound', { skip: false }, () => {
  it('is written to golden-furnace.json when it is meant to change', { skip: !updating }, () => {
    fs.writeFileSync(goldenFile, JSON.stringify(measured, null, 2) + '\n');
  });
});
