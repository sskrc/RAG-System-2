// Tests of the register-log engine's WASM (apps/fm-audio/vgm): what it makes of VGM, VGZ, S98, GYM and DRO files (fixtures/: songs of our own, made by
// make_fixtures.py), what the state says, and what it does with the files and the calls it should refuse.
//
//   node --test scripts/fm-audio/vgm-test/vgm-engine.test.mjs
//   FM_AUDIO_VGM_DIR=<a bundle's engines/vgm>   the build to test (default: the built bundle)
//   FM_AUDIO_UPDATE_GOLDEN=1                    write the hashes of the sound again (when the sound is meant to change)
//
// The sound is fixed by hashes (golden-vgm.json): the PCM of the native build of the same wrapper (native/build.sh, `harness pcm`) is the same bytes; the
// test ./reference.mjs checks the chips against others (ymfm driven directly; the pinned emu76489 and emu2149).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, it } from 'node:test';

import { wasmMemoryLimits } from '../pmd-test/pmd-client.mjs';
import { CHIP, ERR, FORMAT, HEADER, SAMPLE_RATE, TEXT, VOICE, Vgm, dominant, fixture, here, mono, peak, rms } from './vgm-client.mjs';

const goldenFile = path.join(here, 'golden-vgm.json');
const golden = fs.existsSync(goldenFile) ? JSON.parse(fs.readFileSync(goldenFile, 'utf8')) : {};
const measured = {};
const updating = process.env.FM_AUDIO_UPDATE_GOLDEN === '1';
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
function checkGolden(name, hash) {
  measured[name] = hash;
  if (!updating) assert.equal(hash, golden[name], `${name}: the PCM is not the golden one`);
}

const EXPORTS = [
  'fmvgm_alloc', 'fmvgm_free', 'fmvgm_api_version', 'fmvgm_sample_rate', 'fmvgm_layout', 'fmvgm_unload', 'fmvgm_load', 'fmvgm_set_mask', 'fmvgm_render',
  'fmvgm_skip', 'fmvgm_state', 'fmvgm_measure', 'fmvgm_text', 'fmvgm_track', 'fmvgm_track_count', 'fmvgm_rhythm_ptr', 'fmvgm_rhythm_size', 'fmvgm_set_rhythm',
];

// [file, format, the chips line, the strongest component of the first second (Hz) and the margin]
const FIXTURES = [
  ['ym2612-sn.vgm', FORMAT.VGM, 'YM2612 7670454 Hz; SN76489 3579545 Hz', 441],
  ['ym2612-sn.vgz', FORMAT.VGZ, 'YM2612 7670454 Hz; SN76489 3579545 Hz', 441],
  ['dual-sn-ay.vgm', FORMAT.VGM, 'SN76489 3579545 Hz; SN76489 3579545 Hz; AY8910 1789773 Hz; AY8910 1789773 Hz', 441],
  ['opn.vgm', FORMAT.VGM, 'YM2203 3993600 Hz', 492],
  ['opna.vgm', FORMAT.VGM, 'YM2608 7987200 Hz', 492],
  ['opnb.vgm', FORMAT.VGM, 'YM2610 8000000 Hz', 277],
  ['opm.vgm', FORMAT.VGM, 'YM2151 3579545 Hz', 440],
  ['opll.vgm', FORMAT.VGM, 'YM2413 3579545 Hz', 220],
  ['opl2.vgm', FORMAT.VGM, 'YM3812 3579545 Hz', 438],
  ['opl3.vgm', FORMAT.VGM, 'YMF262 14318180 Hz', 438],
  ['unsupported.vgm', FORMAT.VGM, 'AY8910 1789773 Hz', 441],
  ['v3.s98', FORMAT.S98, 'YM2151 3579545 Hz; YM2608 7987200 Hz', 440],
  ['v1.s98', FORMAT.S98, 'YM2608 7987200 Hz', 277],
  ['raw.gym', FORMAT.GYM, 'YM2612 7670454 Hz; SN76489 3579545 Hz', 441],
  ['x.gym', FORMAT.GYM, 'YM2612 7670454 Hz; SN76489 3579545 Hz', 441],
  ['opl2-v1.dro', FORMAT.DRO, 'YM3812 3579545 Hz', 438],
  ['opl2-v2.dro', FORMAT.DRO, 'YM3812 3579545 Hz', 438],
];

let g;
before(async () => {
  g = await Vgm.create();
});

describe('the module', () => {
  it('exports the API and nothing the page does not know of', () => {
    for (const name of EXPORTS) assert.equal(typeof g.m[`_${name}`], 'function', name);
    assert.equal(g.m._fmvgm_api_version(), 1);
    assert.equal(g.m._fmvgm_sample_rate(), SAMPLE_RATE);
  });

  it('has a state layout the page can read (the numbers of fmvgm_layout)', () => {
    assert.deepEqual(g.layout, { stateWords: 528, headerWords: 16, voiceOff: 16, voiceStride: 8, voiceMax: 64, renderMax: 8192, skipMax: 220500, songMax: 16777216, poolMax: 16777216, textLines: 16, sampleRate: 44100 });
    assert.equal(g.m._fmvgm_layout(11), -1);
  });

  it('has a memory that cannot grow without a limit', () => {
    const limits = wasmMemoryLimits(fs.readFileSync(path.join(process.env.FM_AUDIO_VGM_DIR || path.resolve(here, '../../../apps/frontend-web/public/libs/fm-audio/engines/vgm'), 'vgm.wasm')));
    assert.equal(limits.maximum, 201326592 / 65536);
  });
});

describe('the songs', () => {
  for (const [name, format, chips, hz] of FIXTURES) {
    it(`${name}: loads, says what it is, and sounds at ${hz} Hz`, () => {
      const r = g.load(fixture(name));
      assert.equal(r, 0, `load ${r}`);
      assert.equal(g.stateWords()[HEADER.format], format);
      assert.equal(g.textString(TEXT.chips), chips);
      const pcm = g.renderBlocks(SAMPLE_RATE);
      assert.ok(peak(pcm) > 100, 'it is silent');
      const m = mono(pcm, 2000, 32768);
      const f = dominant(m, hz, 8);
      assert.ok(Math.abs(f - hz) <= 4, `the strongest component is ${f} Hz`);
      checkGolden(`${name}-1s`, sha(pcm));
      g.unload();
    });
  }

  it('reads GD3 into the text (UTF-8)', () => {
    assert.equal(g.load(fixture('ym2612-sn.vgm')), 0);
    assert.equal(g.textString(TEXT.title), 'Test song');
    assert.equal(g.textString(TEXT.game), 'Test game');
    assert.equal(g.textString(TEXT.system), 'Mega Drive');
    assert.equal(g.textString(TEXT.author), 'Nobody');
    assert.equal(g.textString(TEXT.titleJp), 'テスト');
    assert.equal(g.textString(TEXT.format), 'VGM 1.71');
    assert.equal(g.textString(TEXT.unsupported), null);
    g.unload();
  });

  it('reads the tags of a S98, a GYMX and the headers of the others', () => {
    assert.equal(g.load(fixture('v3.s98')), 0);
    assert.equal(g.textString(TEXT.title), 'Test title');
    assert.equal(g.textString(TEXT.author), 'Someone');
    assert.equal(g.textString(TEXT.format), 'S98 v3');
    assert.equal(g.load(fixture('x.gym')), 0);
    assert.equal(g.textString(TEXT.title), 'Song');
    assert.equal(g.textString(TEXT.notes), 'A comment');
    assert.equal(g.textString(TEXT.format), 'GYMX');
    assert.equal(g.load(fixture('opl2-v2.dro')), 0);
    assert.equal(g.textString(TEXT.format), 'DRO 2.0');
    g.unload();
  });

  it('reads the S98 tags whatever the case of their names, a UTF-8 mark after the marker, and the DCSG\'s stereo register', () => {
    // one device, the DCSG (type 16, 3579545 Hz); a data write and a write to its register 1 (the Game Gear's stereo), then the end
    const body = [0x00, 0x00, 0x90, 0x00, 0x01, 0x0F, 0xFD];
    const tag = [...Buffer.from('[S98]', 'latin1'), 0xEF, 0xBB, 0xBF, ...Buffer.from('TITLE=Upper\nArtist=Mixed\n', 'utf8'), 0];
    const u32 = (v) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
    const dump = 0x20 + 16;
    const head = [0x53, 0x39, 0x38, 0x33, ...u32(10), ...u32(1000), ...u32(0), ...u32(dump + body.length), ...u32(dump), ...u32(0), ...u32(1)];
    const device = [...u32(16), ...u32(3579545), ...u32(0), ...u32(0)];
    assert.equal(g.load(new Uint8Array([...head, ...device, ...body, ...tag])), 0);
    assert.equal(g.textString(TEXT.title), 'Upper');
    assert.equal(g.textString(TEXT.author), 'Mixed');
    assert.equal(g.textString(TEXT.chips), 'SN76489 3579545 Hz');
    g.unload();
  });

  it('names the chips it does not play, and says so by their names', () => {
    assert.equal(g.load(fixture('unsupported.vgm')), 0);
    assert.equal(g.textString(TEXT.unsupported), 'GameBoy DMG;NES APU');
    g.unload();
  });

  it('plays a VGZ as the VGM it holds', () => {
    g.load(fixture('ym2612-sn.vgm'));
    const a = g.renderBlocks(20000);
    g.load(fixture('ym2612-sn.vgz'));
    const b = g.renderBlocks(20000);
    assert.deepEqual(a, b);
    g.unload();
  });

  it('lists the voices of each chip in order, the FM chips first, the second chip of a type after the first', () => {
    g.load(fixture('dual-sn-ay.vgm'));
    const names = g.voiceNames();
    assert.equal(names.length, 14);
    assert.equal(names[0], 'SN76489 Tone1');
    assert.equal(names[4], 'SN76489#2 Tone1');
    assert.equal(names[8], 'AY8910 Tone1');
    g.load(fixture('ym2612-sn.vgm'));
    const names2 = g.voiceNames();
    assert.equal(names2[0], 'YM2612 FM1');
    assert.equal(names2[6], 'SN76489 Tone1');
    g.unload();
  });
});

describe('the length and the loop', () => {
  it('measures a looping song as the intro and the loops asked for, and a song without a loop as it is, each with the tail of a second', () => {
    g.load(fixture('ym2612-sn.vgm'));
    // the intro is nothing (the loop point is the first wait): the loop is 22050 + 11025 frames
    const two = g.measure(2);
    assert.equal(two.result, 0);
    assert.equal(two.loopFrame, 0);
    assert.equal(two.frames, 2 * 33075 + 44100);
    assert.equal(g.measure(3).frames, 3 * 33075 + 44100);
    g.load(fixture('dual-sn-ay.vgm'));
    const flat = g.measure(2);
    assert.equal(flat.result, 1);
    assert.equal(flat.loopFrame, null);
    assert.equal(flat.frames, 22050 + 44100);
    g.unload();
  });

  it('reports the loops done, and the last one only when the tail is done', () => {
    g.load(fixture('ym2612-sn.vgm'));
    g.measure(2);
    const seen = [];
    let frames = 0;
    for (let i = 0; i < 40; i++) {
      g.render(4096);
      frames += 4096;
      const s = g.state();
      seen.push([frames, s.loopCount, (s.flags & 2) !== 0]);
      if (s.loopCount >= 2) break;
    }
    const last = seen[seen.length - 1];
    assert.equal(last[1], 2);
    assert.ok(last[2], 'ended');
    // it ended where the measure says (within a block)
    assert.ok(last[0] >= 2 * 33075 + 44100 && last[0] < 2 * 33075 + 44100 + 4096, `ended at ${last[0]}`);
    assert.ok(seen.slice(0, -1).every(([, n]) => n <= 1));
    g.unload();
  });

  it('plays a S98 and a DRO to their ends', () => {
    g.load(fixture('v3.s98'));
    const m = g.measure(1);
    assert.equal(m.result, 0);
    g.load(fixture('opl2-v1.dro'));
    assert.equal(g.measure(1).result, 1);
    g.unload();
  });
});

describe('the sound', () => {
  it('is the same after a skip as it is played through: a seek makes the sound the song has', () => {
    g.load(fixture('opn.vgm'));
    const all = g.renderBlocks(30000, 1000);
    g.load(fixture('opn.vgm'));
    assert.equal(g.skipAll(20000), 0);
    const rest = g.renderBlocks(10000, 1000);
    assert.deepEqual(rest, all.subarray(40000));
    g.unload();
  });

  it('does not depend on the size of the calls that make it', () => {
    g.load(fixture('opna.vgm'));
    const a = g.renderBlocks(30000, 4096);
    g.load(fixture('opna.vgm'));
    const b = g.renderBlocks(30000, 777);
    assert.deepEqual(a, b);
    g.unload();
  });

  it('silences the voice a mask names, and only that one', () => {
    // the YM2612 plays C4 (265 Hz) quietly, the PSG A4 (440 Hz) loudly
    const play = (lo) => {
      g.load(fixture('ym2612-sn.vgm'));
      g.setMask(lo);
      const m = mono(g.renderBlocks(20000), 2000, 16000);
      g.setMask(0);
      return m;
    };
    const none = play(0);
    const noFm = play(1 << 0); // YM2612 FM1
    const noPsg = play(1 << 6); // SN76489 Tone1
    assert.ok(Math.abs(dominant(none, 440, 8) - 440) < 4);
    assert.ok(rms(noPsg) > 100 && rms(noPsg) < rms(none) / 5, 'the PSG is silenced');
    assert.ok(Math.abs(dominant(noPsg, 265, 8) - 265) < 4, `FM alone: ${dominant(noPsg, 265, 8)}`);
    assert.ok(rms(noFm) > rms(none) * 0.9, 'the FM is silenced');
    assert.ok(Math.abs(dominant(noFm, 440, 8) - 440) < 4);
    g.unload();
  });

  it('keeps the mask over a load (the page sets it before it loads the next song)', () => {
    g.setMask(1 << 0);
    g.load(fixture('ym2612-sn.vgm'));
    const s = g.state();
    assert.deepEqual(s.mask, [1, 0]);
    const m = mono(g.renderBlocks(20000), 2000, 16000);
    g.setMask(0);
    g.load(fixture('ym2612-sn.vgm'));
    const free = mono(g.renderBlocks(20000), 2000, 16000);
    assert.ok(rms(free) > rms(m));
    g.unload();
  });

  it('puts a dual chip in the two ears when the song says so (DRO: the second OPL2 on the right)', () => {
    // the first chip plays, the second does not yet: only the left
    g.load(fixture('dual-v1.dro'));
    const pcm = g.renderBlocks(20000);
    let l = 0;
    let r = 0;
    for (let i = 0; i < 20000; i++) {
      l += Math.abs(pcm[2 * i]);
      r += Math.abs(pcm[2 * i + 1]);
    }
    assert.ok(l > 0 && r === 0, `${l} ${r}`);
    g.unload();
  });

  it('plays the YM2608 rhythm from the image it is given, and is silent without one', () => {
    g.load(fixture('opna.vgm'));
    const without = g.renderBlocks(20000);
    const image = new Uint8Array(fs.readFileSync(path.resolve(here, '../../../apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin')));
    g.setRhythm(image);
    g.load(fixture('opna.vgm'));
    const withRom = g.renderBlocks(20000);
    g.setRhythm(null);
    // the drum is the only thing that differs: the same chip, the same registers
    let diff = 0;
    for (let i = 0; i < withRom.length; i++) diff = Math.max(diff, Math.abs(withRom[i] - without[i]));
    assert.ok(diff > 3000, `the largest difference is ${diff}`);
    g.unload();
  });

  it('plays the YM2612 DAC from a data bank, with the 0x8n commands and a stream', () => {
    g.load(fixture('pcm.vgm'));
    // the 0x8n commands: a square of 8 samples at 44100 / 8 ... the stream follows after 400 writes: it has the same bank
    const pcm = g.renderBlocks(22050);
    const m = mono(pcm, 0, 11000);
    assert.ok(rms(m) > 500, `rms ${rms(m)}`);
    const s = g.state();
    const dac = s.voices.find((v) => v.chip === CHIP.YM2612 && v.channel === 5);
    assert.ok(dac && (dac.flags & 2) !== 0, 'the DAC voice has no note');
    g.unload();
  });

  it('spreads the DAC writes of a GYM frame over the frame', () => {
    // 1 frame of 100 DAC writes of a square, then 10 frames of nothing
    const out = [1, 0x2b, 0x80];
    for (let i = 0; i < 100; i++) out.push(1, 0x2a, (i >> 2) & 1 ? 200 : 56);
    for (let i = 0; i < 10; i++) out.push(0);
    g.load(new Uint8Array(out));
    const pcm = g.renderBlocks(735);
    // all of the writes land at the start without the spreading: the frame would be one value
    const first = mono(pcm, 0, 735);
    assert.ok(rms(first) > 300, `rms ${rms(first)}`);
    g.unload();
  });
});

describe('the state', () => {
  it('says which voices have sounded, with their chip, their note and their key', () => {
    g.load(fixture('ym2612-sn.vgm'));
    g.renderBlocks(8192);
    const s = g.state();
    assert.equal(s.voiceCount, 10);
    assert.equal(s.chips, 2);
    const fm1 = s.voices[0];
    assert.equal(fm1.chip, CHIP.YM2612);
    assert.equal(fm1.channel, 0);
    assert.ok(fm1.flags & 1, 'sounded');
    assert.ok(fm1.level > 0);
    assert.equal(fm1.note, 48); // fnum 0x28D at block 4 on a 7.67 MHz YM2612 is C4
    const psg = s.voices[6];
    assert.equal(psg.chip, CHIP.SN76489);
    assert.equal(psg.note, 57);
    assert.ok(psg.flags & 1);
    const fm2 = s.voices[1];
    assert.equal(fm2.flags & 1, 0);
    assert.equal(fm2.level, 0);
    g.unload();
  });

  it('says the key goes off when the song says so', () => {
    g.load(fixture('ym2612-sn.vgm'));
    g.renderBlocks(22050 + 4096);
    g.render(8192);
    // the FM key is off after the 22050th frame and the level dies down (a tenth of a second for each half)
    assert.ok(g.state().voices[0].level < 1000, `level ${g.state().voices[0].level}`);
    g.unload();
  });
});

describe('what it refuses', () => {
  it('refuses calls before there is a song', () => {
    g.unload();
    assert.equal(g.m._fmvgm_render(g.pcmPtr, 100), ERR.STATE);
    assert.equal(g.m._fmvgm_skip(100), ERR.STATE);
    assert.equal(g.m._fmvgm_state(g.statePtr, g.layout.stateWords), ERR.STATE);
    assert.equal(g.m._fmvgm_text(0, g.textPtr, 512), ERR.STATE);
  });

  it('refuses pointers that are not its own, and sizes out of range', () => {
    g.load(fixture('opn.vgm'));
    assert.equal(g.m._fmvgm_render(1, 100), ERR.ARG);
    assert.equal(g.m._fmvgm_render(g.pcmPtr, 0), ERR.ARG);
    assert.equal(g.m._fmvgm_render(g.pcmPtr, g.layout.renderMax + 1), ERR.ARG);
    assert.equal(g.m._fmvgm_render(g.pcmPtr + g.layout.renderMax * 4 - 4, 2), ERR.ARG);
    assert.equal(g.m._fmvgm_skip(0), ERR.ARG);
    assert.equal(g.m._fmvgm_skip(g.layout.skipMax + 1), ERR.ARG);
    assert.equal(g.m._fmvgm_state(g.statePtr, 10), ERR.ARG);
    assert.equal(g.m._fmvgm_state(2, g.layout.stateWords), ERR.ARG);
    assert.equal(g.m._fmvgm_free(12345), ERR.ARG);
    assert.equal(g.m._fmvgm_measure(0, 100, g.statePtr), ERR.ARG);
    assert.equal(g.m._fmvgm_measure(256, 100, g.statePtr), ERR.ARG);
    assert.equal(g.m._fmvgm_load(5, 100, 0), ERR.ARG); // (a load leaves no song, refused or not)
    assert.equal(g.m._fmvgm_render(g.pcmPtr, 100), ERR.STATE);
  });

  it('refuses what is not one of the formats, and leaves no song', () => {
    assert.equal(g.load(new Uint8Array(0)), ERR.SIZE);
    assert.equal(g.load(new TextEncoder().encode('hello, this is not a song of any of the five formats at all')), ERR.FORMAT);
    assert.equal(g.m._fmvgm_render(g.pcmPtr, 100), ERR.STATE);
    // a VGZ that holds something else; a gzip that is damaged
    const other = zlib.gzipSync(Buffer.from('not a vgm'));
    assert.equal(g.load(new Uint8Array(other)), ERR.FORMAT);
    const vgz = new Uint8Array(fixture('ym2612-sn.vgz'));
    vgz[20] ^= 0xff;
    vgz[21] ^= 0xff;
    assert.ok(g.load(vgz) <= 0);
    assert.equal(g.load(fixture('ym2612-sn.vgz').subarray(0, 40)), ERR.FORMAT);
  });

  it('refuses a VGZ that unpacks to more than it will hold (a bomb) and a song too big', () => {
    const bomb = zlib.gzipSync(Buffer.alloc(30 * 1024 * 1024, 0), { level: 9 });
    assert.ok(bomb.length < 100000);
    assert.equal(g.load(new Uint8Array(bomb)), ERR.SIZE);
    assert.equal(g.m._fmvgm_alloc(17 * 1024 * 1024), 0);
    assert.equal(g.load(new Uint8Array(0)), ERR.SIZE);
  });

  it('refuses a song of chips that cost more than it will spend, and a clock out of range', () => {
    const v = new Uint8Array(fixture('opn.vgm'));
    const dv = new DataView(v.buffer);
    dv.setUint32(0x2c, 30000000 | 0x40000000, true); // two YM2612 at 208 kHz each
    dv.setUint32(0x44, 20000000 | 0x40000000, true); // two YM2203 at 277 kHz each
    dv.setUint32(0x48, 8000000, true);
    dv.setUint32(0x5c, 14318180, true);
    assert.equal(g.load(v), ERR.UNSUPPORTED);
    // a clock the chip is not played at is named, and the song plays without it
    const w = new Uint8Array(fixture('opn.vgm'));
    new DataView(w.buffer).setUint32(0x2c, 0x3fffffff, true);
    assert.equal(g.load(w), 0);
    assert.equal(g.textString(TEXT.unsupported), 'YM2612');
    g.unload();
  });

  it('cuts a song that does not end: a wait of a minute or more is cut at thirty minutes', () => {
    const out = [];
    for (let i = 0; i < 2500; i++) out.push(0x61, 0xff, 0xff); // 2500 * 65535 frames: 62 minutes
    out.push(0x66);
    const head = new Uint8Array(0x100);
    head.set([0x56, 0x67, 0x6d, 0x20]);
    new DataView(head.buffer).setUint32(8, 0x171, true);
    new DataView(head.buffer).setUint32(0x34, 0x100 - 0x34, true);
    new DataView(head.buffer).setUint32(0x74, 1789773, true);
    const file = new Uint8Array(0x100 + out.length);
    file.set(head);
    file.set(out, 0x100);
    assert.equal(g.load(file), 0);
    assert.equal(g.textString(TEXT.flags), 'truncated');
    assert.equal(g.measure(2).frames, 30 * 60 * SAMPLE_RATE + SAMPLE_RATE);
    g.unload();
  });

  it('refuses a file none of whose chips is played, and says it is understood', () => {
    const v = new Uint8Array(fixture('unsupported.vgm'));
    new DataView(v.buffer).setUint32(0x74, 0, true); // the AY gone: the Game Boy and the NES are left
    assert.equal(g.load(v), ERR.UNSUPPORTED);
  });

  it('refuses a song that does more work than its sound is worth (a million writes at one instant)', () => {
    const body = new Uint8Array(3 * (1 << 20) + 6);
    for (let i = 0; i < (1 << 20) + 1; i++) body.set([0xa0, 8, 0], i * 3);
    body[body.length - 1] = 0x66;
    const head = new Uint8Array(0x100);
    head.set([0x56, 0x67, 0x6d, 0x20]);
    new DataView(head.buffer).setUint32(8, 0x171, true);
    new DataView(head.buffer).setUint32(0x34, 0x100 - 0x34, true);
    new DataView(head.buffer).setUint32(0x74, 1789773, true);
    const file = new Uint8Array(0x100 + body.length);
    file.set(head);
    file.set(body, 0x100);
    assert.equal(g.load(file), ERR.STALLED);
  });
});


after(() => {
  if (updating) fs.writeFileSync(goldenFile, JSON.stringify({ ...golden, ...measured }, null, 2) + '\n');
});
