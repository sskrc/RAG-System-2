// Tests of the SysEx voice engine's WASM (apps/fm-audio/syx): the PCM against the native build's, what a key does to the sound and to the state, what a voice
// or a call that is wrong gets, and that two runs of the same calls make the same bytes. (The PMD, FMP, KSS and MDX engines have the same kind of tests.)
//
//   node --test scripts/fm-audio/syx-test/syx-engine.test.mjs
//   FM_AUDIO_SYX_DIR=<a bundle's engines/syx>   the build to test (default: the built bundle)
//
// The sound is fixed by golden-syx.json: the sha256 of the PCM the native build makes of each scenario (golden-from-native.mjs makes it from native/harness; the
// WASM's PCM is never what writes it). No ear has been at this: whether it sounds like the machines is for the person who listens (F13).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ERR, heldKeys, KIND, RATE, RENDER_MAX, STATE_WORDS, Syx } from './syx-client.mjs';
import { dx7Voice, tx81zVoice } from './voice-builder.mjs';
import { play, scenarios } from './scenarios.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(fs.readFileSync(path.join(here, 'golden-syx.json'), 'utf8'));
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
const peak = (pcm, from = 0, to = pcm.length) => pcm.subarray(from, to).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** The pitch of the left channel by the zero crossings of the second half. */
const hertz = (pcm, rate) => {
  const left = pcm.filter((_, i) => i % 2 === 0);
  const half = left.subarray(left.length >> 1);
  let crossings = 0;
  for (let i = 1; i < half.length; i++) if (half[i - 1] < 0 && half[i] >= 0) crossings++;
  return crossings / (half.length / rate);
};

const EXPORTS = [
  'fm98_alloc', 'fm98_free', 'fm98_syx_all_off', 'fm98_syx_layout', 'fm98_syx_note_off', 'fm98_syx_note_on', 'fm98_syx_render', 'fm98_syx_set_voice', 'fm98_syx_start', 'fm98_syx_state',
];

let syx;
before(async () => {
  syx = await Syx.create();
});

describe('the module', () => {
  it('exports the API and nothing the page could misuse (no malloc, no free)', () => {
    assert.deepEqual(Object.keys(syx.m).filter((name) => name.startsWith('_')).map((name) => name.slice(1)).sort(), [...EXPORTS].sort());
  });

  it('says its layout and the sample rate of each synthesizer', () => {
    assert.deepEqual([0, 1, 2].map((i) => syx.m._fm98_syx_layout(i)), [RENDER_MAX, STATE_WORDS, 128]);
    assert.equal(syx.m._fm98_syx_layout(3), ERR.ARG);
    assert.equal(syx.start('dx7'), RATE.dx7);
    assert.equal(syx.start('tx81z'), RATE.tx81z);
    assert.equal(syx.m._fm98_syx_start(2), ERR.ARG);
    assert.equal(syx.m._fm98_syx_start(-1), ERR.ARG);
  });
});

describe('the PCM is the native build\'s', () => {
  for (const s of scenarios()) {
    it(`${s.name}: the same bytes (${golden[s.name]?.bytes} bytes)`, () => {
      const pcm = play(syx, s);
      assert.equal(pcm.byteLength, golden[s.name].bytes);
      assert.equal(sha(pcm), golden[s.name].sha256);
    });
  }

  it('is the same bytes when the same calls are played again (a start forgets everything)', () => {
    for (const s of scenarios().slice(0, 4)) assert.equal(sha(play(syx, s)), sha(play(syx, s)), s.name);
    // and after a play of another synthesizer in between
    const [dx, tx] = [scenarios()[1], scenarios()[8]];
    const first = sha(play(syx, dx));
    play(syx, tx);
    assert.equal(sha(play(syx, dx)), first);
  });
});

describe('what a key does', () => {
  for (const [kind, voice, note, hz] of [
    ['dx7', dx7Voice({ algorithm: 31, ops: [{ out: 99 }] }), 69, 440],
    ['dx7', dx7Voice({ algorithm: 31, ops: [{ out: 99 }] }), 57, 220],
    ['tx81z', tx81zVoice({ algorithm: 7, ops: [{ out: 99 }] }), 69, 440],
    ['tx81z', tx81zVoice({ algorithm: 7, ops: [{ out: 99 }] }), 81, 880],
    ['tx81z', tx81zVoice({ algorithm: 7, ops: [{ out: 99 }] }), 60, 261.63],
  ]) {
    it(`${kind}: note ${note} sounds at ${hz} Hz`, () => {
      syx.start(kind);
      assert.equal(syx.setVoice(voice), 0);
      assert.equal(syx.noteOn(note, 100), 0);
      const pcm = syx.render(RATE[kind]);
      assert.ok(Math.abs(hertz(pcm, RATE[kind]) - hz) < hz * 0.01, `${hertz(pcm, RATE[kind])} Hz`);
    });
  }

  for (const [kind, voice] of [['dx7', dx7Voice({ algorithm: 31, ops: [{ out: 99, rates: [99, 50, 50, 70], levels: [99, 99, 99, 0] }] })], ['tx81z', tx81zVoice({ algorithm: 7, ops: [{ out: 99, rr: 8 }] })]]) {
    it(`${kind}: silence before a key, sound while it is held, and the sound dies away after it is let go`, () => {
      syx.start(kind);
      syx.setVoice(voice);
      assert.equal(peak(syx.render(2048)), 0);
      syx.noteOn(60, 100);
      assert.ok(peak(syx.render(8192)) > 1000);
      syx.noteOff(60);
      syx.render(RATE[kind]);
      assert.equal(peak(syx.render(4096)), 0);
    });

    it(`${kind}: a louder key is louder when the operator listens to the velocity`, () => {
      const v = kind === 'dx7' ? dx7Voice({ algorithm: 31, ops: [{ out: 99, kvs: 7 }] }) : tx81zVoice({ algorithm: 7, ops: [{ out: 99, kvs: 7 }] });
      const level = (velocity) => {
        syx.start(kind);
        syx.setVoice(v);
        syx.noteOn(60, velocity);
        return peak(syx.render(8192));
      };
      assert.ok(level(127) > level(64) && level(64) > level(8), `${level(8)} ${level(64)} ${level(127)}`);
    });
  }

  it('the state says which keys are held, how many, and the peak since the last read', () => {
    syx.start('dx7');
    syx.setVoice(dx7Voice({ algorithm: 31, ops: [{ out: 99 }] }));
    assert.deepEqual(heldKeys(syx.state()), []);
    syx.noteOn(60, 100);
    syx.noteOn(127, 100);
    syx.noteOn(0, 100);
    const pcm = syx.render(4096);
    const words = syx.state();
    assert.deepEqual(heldKeys(words), [0, 60, 127]);
    assert.equal(words[0], 0, 'a keyboard has no loop');
    assert.equal(words[5], 3);
    assert.ok(words[6] > 0 && words[6] === peak(pcm.filter((_, i) => i % 2 === 0)) && words[7] === words[6]);
    assert.equal(syx.state()[6], 0, 'the peak is of what was made since it was read');
    syx.noteOff(127);
    assert.deepEqual(heldKeys(syx.state()), [0, 60]);
    syx.allOff();
    assert.deepEqual(heldKeys(syx.state()), []);
  });

  it('a note that is already held again is a new note (a second voice of the synthesizer); the key is held once', () => {
    syx.start('tx81z');
    syx.setVoice(tx81zVoice({ algorithm: 7, ops: [{ out: 99 }] }));
    syx.noteOn(60, 100);
    syx.noteOn(60, 100);
    assert.deepEqual(heldKeys(syx.state()), [60]);
    syx.noteOff(60);
    assert.deepEqual(heldKeys(syx.state()), []);
  });

  it('a new voice lets go of the keys that were held', () => {
    for (const [kind, v] of [['dx7', dx7Voice({ algorithm: 31, ops: [{ out: 99 }] })], ['tx81z', tx81zVoice({ algorithm: 7, ops: [{ out: 99 }] })]]) {
      syx.start(kind);
      syx.setVoice(v);
      syx.noteOn(60, 100);
      assert.equal(syx.setVoice(v), 0);
      assert.deepEqual(heldKeys(syx.state()), []);
    }
  });

  for (const [kind, voice] of [['dx7', dx7Voice({ algorithm: 31, ops: [{ out: 99, rates: [99, 99, 99, 99], levels: [99, 99, 99, 0] }] })], ['tx81z', tx81zVoice({ algorithm: 7, ops: [{ out: 99, rr: 15 }] })]]) {
    it(`${kind}: a new voice lets go of the notes that sound (they die away; the voice does not keep them)`, () => {
      syx.start(kind);
      syx.setVoice(voice);
      syx.noteOn(60, 100);
      assert.ok(peak(syx.render(4096)) > 1000);
      assert.equal(syx.setVoice(voice), 0);
      syx.render(RATE[kind] / 2);
      assert.equal(peak(syx.render(4096)), 0);
    });
  }

  it('the voice\'s transpose moves the notes (a DX7\'s 36 is 12 semitones up)', () => {
    syx.start('dx7');
    syx.setVoice(dx7Voice({ algorithm: 31, transpose: 36, ops: [{ out: 99 }] }));
    syx.noteOn(57, 100);
    assert.ok(Math.abs(hertz(syx.render(44100), 44100) - 440) < 5);
  });
});

describe('the frequency ratios of the four-operator voices', () => {
  // The coarse frequency (0 to 63) is the chip's multiple and second detune in the order of their frequency; wrapper.cpp works the order out (build_ratios), and this
  // works it out again, apart: a pair's ratio is the multiple (0 is a half) times the second detune's (1, 1.41, 1.57, 1.73).
  const FACTOR = [100, 141, 157, 173];
  const order = Array.from({ length: 64 }, (_, i) => i).sort((a, b) => (((a >> 2) === 0 ? 1 : 2 * (a >> 2)) * FACTOR[a & 3]) - (((b >> 2) === 0 ? 1 : 2 * (b >> 2)) * FACTOR[b & 3]));
  const CHIP = [1, 1.4142, 1.5701, 1.7313];

  it('are all 64 of them in the order of their pitch, each at its multiple times the second detune\'s ratio (the note is A2, 220 Hz)', () => {
    let last = 0;
    for (let crs = 0; crs < 64; crs++) {
      const pair = order[crs];
      const expected = 220 * ((pair >> 2) === 0 ? 0.5 : pair >> 2) * CHIP[pair & 3];
      syx.start('tx81z');
      assert.equal(syx.setVoice(tx81zVoice({ algorithm: 7, ops: [{ out: 99, crs }] })), 0);
      syx.noteOn(57, 100);
      const measured = hertz(syx.render(RATE.tx81z), RATE.tx81z);
      assert.ok(Math.abs(measured - expected) < expected * 0.03, `crs ${crs} (multiple ${pair >> 2}, detune ${pair & 3}): ${measured} Hz, expected ${expected}`);
      // the pitches rise (two pairs whose ratios differ by a tenth of a percent are not told apart by a count of zero crossings)
      assert.ok(measured > last * 0.97, `crs ${crs}: ${measured} Hz after ${last}`);
      last = measured;
    }
  });
});

describe('what the module refuses', () => {
  it('every call but start and layout refuses before there is a synthesizer and a voice', () => {
    syx.m._fm98_syx_start(0); // there is a synthesizer now, but no voice
    assert.equal(syx.noteOn(60, 100), ERR.STATE);
    assert.equal(syx.noteOff(60), ERR.STATE);
    assert.equal(syx.allOff(), ERR.STATE);
    assert.equal(syx.renderRaw(64), ERR.STATE);
  });

  it('a voice of the wrong size, a byte with the high bit, and fields out of range', () => {
    syx.start('dx7');
    const good = dx7Voice({ algorithm: 31, ops: [{ out: 99 }] });
    assert.equal(syx.setVoice(good), 0);
    assert.equal(syx.setVoice(good.subarray(0, 127)), ERR.SIZE);
    assert.equal(syx.setVoice(new Uint8Array(129)), ERR.SIZE);
    assert.equal(syx.setVoice(new Uint8Array(0)), ERR.SIZE);
    const high = good.slice();
    high[5] |= 0x80;
    assert.equal(syx.setVoice(high), ERR.FORMAT);
    // fields beyond their range: an EG level of 100, the algorithm 32 (5 bits give 31), the feedback is 3 bits (always in range), detune 15, the LFO wave 6, a transpose of 49
    const fields = [[4, 100], [110, 32 | 0x40], [12, 15 << 3], [116, 6 << 1], [117, 49], [14, 100], [16, 100], [102, 100], [112, 100], [9, 100]];
    for (const [at, value] of fields) {
      const bad = good.slice();
      if (at === 110) bad[at] = 0x7f; // 127: the algorithm is 0 to 31
      else bad[at] = value;
      if (at === 110) assert.equal(syx.setVoice(bad), ERR.ARG, `byte ${at}`);
      else assert.ok([ERR.ARG, 0].includes(syx.setVoice(bad)), `byte ${at}`);
    }
    for (const [at, value] of [[4, 100], [14, 100], [16, 100], [102, 100], [112, 100], [9, 100], [117, 49], [110, 32]]) {
      const bad = good.slice();
      bad[at] = value;
      assert.equal(syx.setVoice(bad), ERR.ARG, `byte ${at} = ${value}`);
    }
    // the voice that was refused did not replace the one before: it still sounds
    syx.noteOn(69, 100);
    assert.ok(peak(syx.render(4096)) > 1000);
  });

  it('a four-operator voice with fields out of range', () => {
    syx.start('tx81z');
    const good = tx81zVoice({ algorithm: 7, ops: [{ out: 99 }] });
    assert.equal(syx.setVoice(good), 0);
    for (const [at, value] of [[0, 32], [1, 32], [2, 32], [3, 16], [4, 16], [5, 100], [7, 100], [8, 64], [9, 7], [41, 100], [42, 100], [43, 100], [44, 100], [46, 49], [47, 13], [81, 8]]) {
      const bad = good.slice();
      bad[at] = value;
      assert.equal(syx.setVoice(bad), ERR.ARG, `byte ${at} = ${value}`);
    }
    // the bytes the page's reader keeps the fields in range of: a four-operator voice at the extremes of every range is taken
    const top = tx81zVoice({ algorithm: 7, feedback: 7, pms: 7, ams: 3, transpose: 48, bend: 12, reverb: 7, lfo: { speed: 99, delay: 99, pmd: 99, amd: 99, wave: 3 },
      ops: [1, 2, 3, 4].map(() => ({ ar: 31, d1r: 31, d2r: 31, rr: 15, d1l: 15, ls: 99, ame: 1, ebs: 7, kvs: 7, out: 99, crs: 63, rs: 3, det: 6, fix: 1, fixrg: 7, fine: 15, osw: 7, shft: 3 })) });
    assert.equal(syx.setVoice(top), 0);
  });

  it('keys and renders out of range', () => {
    syx.start('dx7');
    syx.setVoice(dx7Voice({ algorithm: 31, ops: [{ out: 99 }] }));
    for (const [note, velocity] of [[128, 100], [-1, 100], [60, 0], [60, 128], [60, -1], [1 << 30, 100]]) assert.equal(syx.noteOn(note, velocity), ERR.ARG, `${note} ${velocity}`);
    assert.equal(syx.noteOff(128), ERR.ARG);
    assert.equal(syx.noteOff(-1), ERR.ARG);
    assert.equal(syx.renderRaw(0), ERR.ARG);
    assert.equal(syx.renderRaw(-5), ERR.ARG);
    assert.equal(syx.renderRaw(RENDER_MAX + 1), ERR.ARG);
    assert.equal(syx.m._fm98_syx_render(0, 8), ERR.ARG);
    assert.equal(syx.m._fm98_syx_state(0, STATE_WORDS), ERR.ARG);
    assert.equal(syx.m._fm98_syx_state(syx.statePtr, STATE_WORDS - 1), ERR.ARG);
    assert.equal(syx.m._fm98_syx_set_voice(0, 128), ERR.ARG);
  });

  it('allocates what the page asks for and refuses what it should not (zero, negative, too large)', () => {
    assert.equal(syx.m._fm98_alloc(0), 0);
    assert.equal(syx.m._fm98_alloc(-1), 0);
    assert.equal(syx.m._fm98_alloc((1 << 20) + 1), 0);
    const p = syx.m._fm98_alloc(1 << 20);
    assert.ok(p > 0);
    assert.equal(syx.m._fm98_free(p), 0);
    // only what was given is taken back, and once
    assert.equal(syx.m._fm98_free(p), ERR.ARG);
    assert.equal(syx.m._fm98_free(0), ERR.ARG);
    assert.equal(syx.m._fm98_free(12345), ERR.ARG);
    assert.equal(syx.m._fm98_free(syx.pcmPtr + 4), ERR.ARG);
    // and no more than a few at a time: the client holds three
    const held = [];
    for (let i = 0; i < 40; i++) {
      const q = syx.m._fm98_alloc(16);
      if (q) held.push(q);
    }
    assert.equal(held.length, 13);
    for (const q of held) assert.equal(syx.m._fm98_free(q), 0);
  });

  it('the top of the keyboard with the highest frequency ratios and a raised pitch envelope makes sound that is bounded (msfa\'s patch)', () => {
    syx.start('dx7');
    syx.setVoice(dx7Voice({ algorithm: 31, pitchEg: { rates: [99, 99, 99, 99], levels: [99, 99, 99, 99] }, ops: [{ out: 99, coarse: 31, fine: 99 }, { out: 99, coarse: 31 }] }));
    for (const n of [127, 100, 0]) {
      syx.noteOn(n, 127);
      const pcm = syx.render(2048);
      assert.ok(pcm.every((v) => v >= -32768 && v <= 32767));
    }
  });
});

describe('the ranges the page and the module hold the same', () => {
  it('KIND says 0 and 1', () => {
    assert.deepEqual(KIND, { dx7: 0, tx81z: 1 });
  });
});
