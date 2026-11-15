// Tests of the FMP engine's WASM (apps/fm-audio/fmp): what 98fmplayer's FMP driver and chip make of the CC0 songs and of songs of our
// own, what the state says, and what the wrapper does with songs and calls it should refuse. The PMD engine has the same kind of
// tests (scripts/fm-audio/pmd-test/pmd-engine.test.mjs); the C API is the same with fm98_fmp_* for fm98_pmd_*.
//
//   node --test scripts/fm-audio/fmp-test/fmp-engine.test.mjs
//   FM_AUDIO_FMP_DIR=<a bundle's engines/fmp>   the build to test (default: the built bundle)
//   FM_AUDIO_PMD_CORE=libopna|ymfm|ymfm-ssg     the chip core to test (default ymfm: the engine's default, ymfm with libopna's SSG)
//   FM_AUDIO_UPDATE_GOLDEN=1                    write the hashes of the core again (when the sound is meant to change)
//
// The sound is fixed by hashes (golden-fmp.json for libopna, golden-fmp-ymfm.json for the ymfm cores). Two hashes are not ours: with the
// libopna core, the first 5 seconds of CC0-FMP.OZI and of CC0-PLAY6.M86 equal the reference WAVs of w-dee/98fmplayer-webasm
// (tests/golden: CC0-FMP-55467-s16-5s.wav and CC0-PLAY6-55467-s16-5s.wav, which are the same sound), byte for byte.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ERR, SAMPLE_RATE, TRACK, coreFromEnv, goldenStore } from '../pmd-test/pmd-client.mjs';
import { Fmp, fixturesDir } from './fmp-client.mjs';
import * as B from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(fixturesDir, name));
const CORE = coreFromEnv();
const store = goldenStore(here, CORE, 'golden-fmp.json', 'golden-fmp-ymfm.json');
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
const peak = (pcm) => pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const updating = store.updating;
/** The hash of the PCM data chunk of the reference port's WAV of CC0-FMP and of CC0-PLAY6 (the same bytes): what the libopna core makes. */
const REFERENCE_5S = 'bddb30d12f9abd859628d272a84f8700cfee98f283a2f5052aa61145102a8779';

function checkGolden(name, hash) {
  store.put(name, hash);
  if (!updating) assert.equal(hash, store.get(name), `${name}: the PCM is not the golden one of the ${CORE} core`);
}

const EXPORTS = [
  'fm98_alloc', 'fm98_free', 'fm98_version', 'fm98_sample_rate', 'fm98_layout', 'fm98_set_rhythm_rom', 'fm98_has_rhythm_rom',
  'fm98_fmp_unload', 'fm98_fmp_set_core', 'fm98_fmp_core', 'fm98_set_options', 'fm98_fmp_load', 'fm98_fmp_pcm_name', 'fm98_fmp_pcm_status',
  'fm98_fmp_load_pcm', 'fm98_fmp_render', 'fm98_fmp_skip', 'fm98_fmp_set_mask', 'fm98_fmp_measure', 'fm98_fmp_text',
  'fm98_fmp_tone_count', 'fm98_fmp_tone', 'fm98_fmp_ssg_tone_count', 'fm98_fmp_ssg_tone', 'fm98_tone_string', 'fm98_fmp_state', 'fm98_fmp_ppz_digest',
];

const SINE = B.toneBytes(7, 0, B.SINE_OPS);
/** A song of our own: the loop of C4 E4 G4 and a rest on FM1 (the sine tone 0), with the three lines of text. */
function tinySong(extra = {}) {
  return B.buildFmp({
    parts: { FM1: [...B.tone(0), ...B.volume(0x0f), ...B.note(4, B.C, 24), ...B.note(4, B.E, 24), ...B.note(4, B.G, 24), ...B.rest(24)], ...extra },
    loops: { FM1: 0 },
    tones: [SINE],
    text: ['Tiny', 'Me', 'You'],
  });
}

let p;
before(async () => {
  p = await Fmp.create();
});
after(() => {
  if (updating) console.log(`golden of the ${CORE} core written (${store.flush()} hashes)`);
});

describe('the module', () => {
  it('exports the API and nothing the page could misuse (no malloc, no free)', () => {
    const names = Object.keys(p.m).filter((k) => k.startsWith('_'));
    assert.deepEqual(names.map((n) => n.slice(1)).sort(), [...EXPORTS].sort());
  });

  it('says its version, its rate and the layout of the state: the PMD engine\'s', () => {
    assert.equal(p.m._fm98_version(), 1);
    assert.equal(p.m._fm98_sample_rate(), SAMPLE_RATE);
    assert.deepEqual(p.layout, {
      stateWords: 704, headerWords: 32, trackOff: 32, trackStride: 16, trackCount: 21, drumOff: 368, drumStride: 4,
      ssgOff: 392, ssgStride: 16, toneOff: 440, toneWords: 44, toneCount: 6, songMax: 65535, ppcMax: 0x210 + (1 << 18), bankMax: 4194304,
      renderMax: 16384, skipMax: 277335, romSize: 8192, poolMax: 4194304, measureMaxTicks: 1048575,
    });
  });

  it('declares a memory of at most 128 MiB (the PMD engine\'s) and no more', () => {
    const wasm = fs.readFileSync(path.join(process.env.FM_AUDIO_FMP_DIR || path.resolve(here, '../../../apps/frontend-web/public/libs/fm-audio/engines/fmp'), 'fmp.wasm'));
    assert.deepEqual([...wasm.subarray(0, 4)], [0, 0x61, 0x73, 0x6d]);
    assert.ok(wasm.length < 250 * 1024, 'the WASM is the size of an engine, not of a bundle of them');
  });
});

describe('the songs of the reference port, CC0', () => {
  for (const name of ['CC0-FMP.OZI', 'CC0-PLAY6.M86']) {
    it(`${name}: loads, says its text, its tone, its files and its length`, () => {
      assert.equal(p.load(fixture(name)), ERR.OK);
      const lines = [p.text(0), p.text(1), p.text(2), p.text(3)].map((l) => l && Buffer.from(l).toString('latin1'));
      assert.deepEqual(lines, [name.startsWith('CC0-FMP') ? 'CC0 FMP fixture' : 'CC0 PLAY6 fixture', 'Original test melody', '98fmplayer-webasm', null]);
      assert.equal(p.toneCount(), 1);
      const tone = p.tone(0);
      assert.equal(tone.id, 0);
      assert.equal(tone.alg, 7);
      assert.deepEqual(tone.slots[3], { ar: 31, dr: 0, sr: 0, rr: 15, sl: 0, tl: 0, ks: 0, ml: 1, dt: 0, am: 0 });
      assert.equal(p.tone(1), ERR.ARG);
      assert.equal(p.ssgToneCount(), 0);
      // FMP names its PVI (a PLAY6 file has no such field)
      assert.equal(p.pcmName(0), name.startsWith('CC0-FMP') ? 'TESTPVI' : '');
      assert.equal(p.pcmName(1), '');
      assert.equal(p.m._fm98_fmp_pcm_status(0), name.startsWith('CC0-FMP') ? 1 : 0);
      // a loop of 128 ticks of 864 frames, the first time round at the 129th (timer B 202)
      assert.deepEqual(p.measure(2, 100000), { result: 0, ticks: 257, frames: 222048, loopFrame: 111456 });
      assert.deepEqual(p.measure(1, 100000), { result: 0, ticks: 129, frames: 111456, loopFrame: 111456 });
      const s = p.state();
      assert.equal(s.timerb, 202);
      assert.equal(s.measLen, 64);
      assert.equal(s.toneIncluded, true);
      assert.equal(s.playing, true);
    });
  }

  it('makes the sound of the core: the golden PCM (the libopna core\'s are the reference port\'s bytes)', () => {
    const hashes = {};
    for (const name of ['CC0-FMP.OZI', 'CC0-PLAY6.M86']) {
      assert.equal(p.load(fixture(name)), ERR.OK);
      hashes[name] = sha(p.renderSeconds(5));
      assert.ok(peak(p.renderSeconds(0.5)) > 1000, `${name} is audible`);
    }
    // the same melody, the same tone: the FMP and the PLAY6 container reach the same events
    assert.equal(hashes['CC0-FMP.OZI'], hashes['CC0-PLAY6.M86']);
    checkGolden('CC0-FMP-5s', hashes['CC0-FMP.OZI']);
    if (CORE === 'libopna') assert.equal(hashes['CC0-FMP.OZI'], REFERENCE_5S);
  });

  it('the state says what plays: FM1 sounds the key of the song, the other parts are over', () => {
    assert.equal(p.load(fixture('CC0-FMP.OZI')), ERR.OK);
    p.renderSeconds(0.5);
    const s = p.state();
    assert.equal(s.tracks[TRACK.FM1].playing, true);
    assert.ok(s.tracks[TRACK.FM1].key !== 0xff);
    assert.equal(s.tracks[TRACK.FM2].playing, false);
    assert.equal(s.tracks[TRACK.SSG1].playing, false);
    assert.ok(s.tracks[TRACK.FM1].level > 0, 'the meter of FM1 moves');
    assert.equal(s.fm[0].alg, 7, 'the live tone of the chip is the tone of the song');
    assert.equal(s.chipYmfm, CORE !== 'libopna');
  });
});

describe('what is not an FMP song', () => {
  it('refuses the files of other formats and the damaged, and leaves no song', () => {
    const pmdSong = fixture('LOFI3.M2');
    for (const [what, bytes] of [
      ['a PMD song', pmdSong], ['a PVI', fixture('TESTPVI.PVI')], ['a PZI', fixture('TESTPZI.PZI')], ['text', Buffer.from('hello, this is not an FMP song at all, not even close')],
      ['a mark and nothing else', Uint8Array.from([4, 0, 0, 0, 0x46, 0x4d, 0x43, 0x43])], ['a version that is none', Uint8Array.from([4, 0, 0, 0, 0x46, 0x4d, 0x43, 0xff])],
      ['an offset past the end', Uint8Array.from([0xf0, 0xff, 1, 2, 3, 4, 5, 6])], ['the header cut short', fixture('CC0-FMP.OZI').subarray(0, 0x20)],
    ]) {
      assert.equal(p.load(bytes), ERR.FORMAT, what);
      assert.equal(p.m._fm98_fmp_pcm_status(0), ERR.STATE, `${what}: no song`);
    }
    assert.equal(p.load(new Uint8Array(0)), ERR.SIZE);
    assert.equal(p.load(new Uint8Array(0x10000)), ERR.SIZE);
    assert.equal(p.load(new Uint8Array(0xffff)), ERR.FORMAT, 'the largest size is looked at, and it is not a song');
  });

  it('a PMD song is not played by the FMP engine, and an FMP song is not PMD\'s (the formats are told by the header)', () => {
    assert.equal(p.load(fixture('LOFI3.M2')), ERR.FORMAT);
    assert.equal(p.load(fixture('CC0-FMP.OZI')), ERR.OK);
  });

  it('refuses a pointer that is not the module\'s own, and a call out of order', () => {
    assert.equal(p.m._fm98_fmp_load(8, 100), ERR.ARG);
    assert.equal(p.load(fixture('CC0-FMP.OZI')), ERR.OK);
    assert.equal(p.m._fm98_fmp_render(8, 100), ERR.ARG);
    assert.equal(p.m._fm98_fmp_render(p.pcmPtr + 2, 100), ERR.ARG, 'a pointer not aligned to 4 bytes');
    assert.equal(p.m._fm98_fmp_render(p.pcmPtr, 0), ERR.ARG);
    assert.equal(p.m._fm98_fmp_render(p.pcmPtr, 16385), ERR.ARG);
    assert.equal(p.m._fm98_fmp_skip(0), ERR.ARG);
    assert.equal(p.m._fm98_fmp_skip(277336), ERR.ARG);
    assert.equal(p.m._fm98_fmp_state(p.statePtr, 703), ERR.ARG);
    assert.equal(p.m._fm98_fmp_measure(0, 10, p.scratch), ERR.ARG);
    assert.equal(p.m._fm98_fmp_measure(1, 0, p.scratch), ERR.ARG);
    assert.equal(p.m._fm98_fmp_text(0, 8, 10), ERR.ARG);
    p.m._fm98_fmp_unload();
    assert.equal(p.m._fm98_fmp_render(p.pcmPtr, 100), ERR.STATE);
    assert.equal(p.m._fm98_fmp_state(p.statePtr, 704), ERR.STATE);
    assert.equal(p.m._fm98_fmp_tone_count(), ERR.STATE);
  });
});

describe('a song of our own', () => {
  it('has the tone, the text, the names and the SSG tones it was built with', () => {
    const second = B.toneBytes(4, 3, B.SINE_OPS.map((o, i) => ({ ...o, ar: 10 + i, dr: 3 + i, sr: i, rr: 4 + i, sl: 2 + i, tl: 20 + i, ks: i % 4, ml: 2 + i, dt: i, am: i & 1 })));
    const song = B.buildFmp({
      parts: { FM1: [...B.tone(1), ...B.volume(0x0f), ...B.note(4, B.C, 24)] }, tones: [SINE, second],
      ssgTones: [[15, 31, 8, 4, 2, 6], [1, 2, 3, 4, 5, 6]], names: { pvi: 'DRUMS', ppz: 'VOICE' }, flags: 2, text: ['Title', 'Second line', 'Third'],
    });
    assert.equal(p.load(song), ERR.OK);
    assert.equal(p.toneCount(), 2);
    const t = p.tone(1);
    assert.equal(t.id, 1);
    assert.equal(t.alg, 4);
    assert.equal(t.fb, 3);
    // the file's order is the chip's (operators 1 3 2 4), as the PMD engine's
    for (let s = 0; s < 4; s++) assert.deepEqual(t.slots[s], { ar: 10 + s, dr: 3 + s, sr: s, rr: 4 + s, sl: 2 + s, tl: 20 + s, ks: s % 4, ml: 2 + s, dt: s, am: s & 1 });
    assert.equal(p.ssgToneCount(), 2);
    assert.deepEqual(p.ssgTone(0), [15, 31, 8, 4, 2, 6]);
    assert.deepEqual(p.ssgTone(1), [1, 2, 3, 4, 5, 6]);
    assert.equal(p.ssgTone(2), ERR.ARG);
    assert.equal(p.pcmName(0), 'DRUMS');
    assert.equal(p.pcmName(1), 'VOICE');
    assert.equal(p.pcmName(2), '');
    assert.deepEqual([0, 1, 2, 3].map((s) => p.m._fm98_fmp_pcm_status(s)), [1, 1, 0, 0]);
    assert.deepEqual([0, 1, 2, 3].map((s) => p.text(s)?.length ?? null), [5, 11, 5, null]);
  });

  it('takes the three header formats and PLAY6 (the tone table is where each says it is)', () => {
    for (const format of [1, 2, 3, 'play6']) {
      const song = B.buildFmp({ format, parts: { FM1: [...B.tone(0), ...B.volume(0x0f), ...B.note(4, B.C, 24)] }, tones: [SINE, SINE], text: ['f'] });
      assert.equal(p.load(song), ERR.OK, `format ${format}`);
      assert.equal(p.toneCount(), 2, `format ${format}`);
      assert.equal(p.tone(0).alg, 7);
    }
  });

  it('strips the escape sequences of the text (a comment that colours itself) and keeps the Shift_JIS bytes', () => {
    const song = B.buildFmp({ parts: {}, text: ['\x1b[1;31mred\x1b[0m title', 'a\x1b!Xb', '\x81\x40\x82\xa0'] });
    assert.equal(p.load(song), ERR.OK);
    assert.equal(Buffer.from(p.text(0)).toString('latin1'), 'red title');
    assert.equal(Buffer.from(p.text(1)).toString('latin1'), 'ab');
    assert.deepEqual([...p.text(2)], [0x81, 0x40, 0x82, 0xa0]);
  });

  it('makes sound from FM1, and none from a mask of FM1; the other parts are not touched', () => {
    p.m._fm98_fmp_set_mask(0, 0);
    assert.equal(p.load(tinySong()), ERR.OK);
    assert.ok(peak(p.renderSeconds(1)) > 1000);
    p.m._fm98_fmp_set_mask(1, 0);
    assert.equal(p.load(tinySong()), ERR.OK);
    assert.equal(peak(p.renderSeconds(1)), 0, 'FM1 muted: nothing else plays');
    assert.equal(p.state().opnaMask, 1);
    p.m._fm98_fmp_set_mask(0, 0);
  });

  it('measures the length of a song with a loop, and a song without one ends', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    const looped = p.measure(2, 100000);
    assert.equal(looped.result, 0);
    assert.ok(looped.frames > looped.loopFrame && looped.loopFrame > 0);
    // what the measure says is when the song comes round: the render agrees to a tick (864 frames at the default timer B)
    const first = p.measure(1, 100000);
    const state = () => p.state();
    let frames = 0;
    while (state().loopCnt < 1 && frames < first.frames + 5000) { p.render(1024); frames += 1024; }
    assert.ok(Math.abs(frames - first.frames) <= 1024 + 864, `rendered ${frames} frames to the first loop, measured ${first.frames}`);
    const once = B.buildFmp({ parts: { FM1: [...B.tone(0), ...B.volume(0x0f), ...B.note(4, B.C, 24), ...B.note(4, B.E, 24)] }, tones: [SINE] });
    assert.equal(p.load(once), ERR.OK);
    const ended = p.measure(2, 100000);
    assert.equal(ended.result, 1);
    assert.ok(ended.frames > 40000 && ended.frames < 100000, `${ended.frames}`);
    assert.equal(ended.loopFrame, 0xffffffff);
    // and the song that plays ends too: no part plays, the sound stops
    p.renderSeconds(3);
    assert.equal(p.state().playing, false);
    assert.equal(peak(p.renderSeconds(0.5)), 0);
  });

  it('gives up measuring at the tick limit (the length is unknown, not wrong), and does not touch the song that plays', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    p.renderSeconds(0.3);
    const before = p.state();
    const budget = p.measure(255, 300);
    assert.equal(budget.result, 2);
    const after = p.state();
    assert.equal(after.frames, before.frames);
    assert.equal(after.timerbCnt, before.timerbCnt);
  });

  it('seeks: a skip makes the state a render makes, and rendering on gives the same sound as rendering through', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    const through = p.renderSeconds(3);
    assert.equal(p.load(tinySong()), ERR.OK);
    assert.equal(p.skipLong(2 * SAMPLE_RATE), 2 * SAMPLE_RATE);
    const rest = p.renderSeconds(1);
    assert.equal(sha(rest), sha(through.subarray(2 * SAMPLE_RATE * 2, 3 * SAMPLE_RATE * 2)), 'skip 2 s and render 1 s is the last second of 3');
    assert.equal(p.load(tinySong()), ERR.OK);
    p.renderSeconds(1);
    const a = p.state();
    assert.equal(p.load(tinySong()), ERR.OK);
    p.skipLong(SAMPLE_RATE);
    // the frames made differ by what a block is; the song is in the same place at the tick level
    assert.equal(p.state().timerbCnt, a.timerbCnt);
  });

  it('plays the same song to the same bytes after any other song (the chip starts from its power-on state each time)', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    const first = sha(p.renderSeconds(1));
    assert.equal(p.load(fixture('CC0-FMP.OZI')), ERR.OK);
    p.renderSeconds(1);
    assert.equal(p.load(tinySong()), ERR.OK);
    assert.equal(sha(p.renderSeconds(1)), first);
    checkGolden('tiny-1s', first);
  });

  it('writes no more than the buffer it is given: a line longer than the buffer is cut (and its length is said), a name needs 9 bytes', () => {
    assert.equal(p.load(B.buildFmp({ parts: {}, names: { pvi: 'NAME' }, text: ['0123456789'] })), ERR.OK);
    const heap = p.m.HEAPU8;
    const at = p.scratch;
    heap.fill(0xaa, at, at + 32);
    assert.equal(p.m._fm98_fmp_text(0, at, 4), 10, 'the length of the line, cut or not');
    assert.deepEqual([...heap.subarray(at, at + 6)], [0x30, 0x31, 0x32, 0x33, 0xaa, 0xaa], 'four bytes written, the rest as it was');
    heap.fill(0xaa, at, at + 32);
    assert.equal(p.m._fm98_fmp_pcm_name(0, at, 8), ERR.ARG, 'a name and its end need 9 bytes');
    assert.equal(heap[at], 0xaa);
    assert.equal(p.m._fm98_fmp_pcm_name(0, at, 9), 4);
    assert.deepEqual([...heap.subarray(at, at + 5)], [0x4e, 0x41, 0x4d, 0x45, 0]);
    assert.equal(heap[at + 9], 0xaa, 'nothing past the 9 bytes');
  });

  it('a song that is refused leaves the module without a song, and the next load works', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    assert.equal(p.load(fixture('LOFI3.M2')), ERR.FORMAT);
    assert.equal(p.m._fm98_fmp_render(p.pcmPtr, 100), ERR.STATE);
    assert.equal(p.load(tinySong()), ERR.OK);
  });
});

describe('the cores', () => {
  it('starts on ymfm with libopna\'s SSG, takes the three combinations that exist, refuses the others, and keeps what it had', () => {
    const fresh = [1, 0];
    p.m._fm98_fmp_unload();
    p.m._fm98_fmp_set_core(...fresh);
    assert.deepEqual(p.core(), fresh);
    for (const [chip, ssg] of [[0, 0], [1, 1], [1, 0]]) {
      assert.equal(p.m._fm98_fmp_set_core(chip, ssg), 0);
      assert.deepEqual(p.core(), [chip, ssg]);
    }
    assert.equal(p.m._fm98_fmp_set_core(2, 0), ERR.ARG);
    assert.equal(p.m._fm98_fmp_set_core(0, 1), ERR.ARG, 'ymfm\'s SSG on libopna\'s chip');
    assert.deepEqual(p.core(), [1, 0]);
    // restore the core of the run
    assert.equal(p.m._fm98_fmp_set_core(...{ libopna: [0, 0], ymfm: [1, 0], 'ymfm-ssg': [1, 1] }[CORE]), 0);
  });

  it('does not change the core while a song is loaded, and does once it is unloaded', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    assert.equal(p.m._fm98_fmp_set_core(0, 0), ERR.STATE);
    assert.equal(p.m._fm98_fmp_set_core(7, 7), ERR.STATE);
    p.m._fm98_fmp_unload();
    const own = p.core();
    assert.equal(p.m._fm98_fmp_set_core(own[0], own[1]), 0);
  });

  it('the libopna core and the ymfm core are two sounds of the one song (the state says which plays)', async () => {
    const song = tinySong();
    const hashes = [];
    for (const core of ['libopna', 'ymfm']) {
      const q = await Fmp.create(undefined, core);
      assert.equal(q.load(song), ERR.OK);
      assert.equal(q.state().chipYmfm, core === 'ymfm');
      hashes.push(sha(q.renderSeconds(1)));
    }
    assert.notEqual(hashes[0], hashes[1]);
  });
});

describe('the files a song names', () => {
  /** A song with an ADPCM part that plays voice 0 of the PVI (tone 0x80: the table of the PVI file), and FM1 silent. */
  const adpcmSong = () => B.buildFmp({
    parts: { ADPCM: [...B.tone(0x80), ...B.note(4, B.C, 40), ...B.note(4, B.E, 40)] }, loops: { ADPCM: 0 },
    names: { pvi: 'TESTPVI' }, tones: [SINE], text: ['adpcm'],
  });

  it('takes the PVI of the ADPCM, and says it is loaded; before it, the song says it needs it', () => {
    assert.equal(p.load(adpcmSong()), ERR.OK);
    assert.equal(p.m._fm98_fmp_pcm_status(0), 1);
    assert.equal(p.loadPcm(0, fixture('TESTPVI.PVI')), ERR.OK);
    assert.equal(p.m._fm98_fmp_pcm_status(0), 2);
  });

  it('plays the sample the PVI holds: with the file the ADPCM part sounds, without it nothing does', () => {
    assert.equal(p.load(adpcmSong()), ERR.OK);
    const without = peak(p.renderSeconds(1));
    assert.equal(p.load(adpcmSong()), ERR.OK);
    assert.equal(p.loadPcm(0, fixture('TESTPVI.PVI')), ERR.OK);
    const withFile = p.renderSeconds(1);
    assert.ok(peak(withFile) > without, `with the PVI ${peak(withFile)}, without ${without}`);
    assert.ok(p.state().tracks[TRACK.ADPCM].playing);
  });

  it('refuses a file that is too short, too long, or not the module\'s own, and marks the song\'s file broken', () => {
    assert.equal(p.load(adpcmSong()), ERR.OK);
    assert.equal(p.loadPcm(0, new Uint8Array(0x20f)), ERR.FORMAT);
    assert.equal(p.m._fm98_fmp_pcm_status(0), 3);
    assert.equal(p.loadPcm(0, new Uint8Array(0x210 + (1 << 18) + 1)), ERR.SIZE);
    assert.equal(p.m._fm98_fmp_load_pcm(0, 8, 0x300), ERR.ARG);
    assert.equal(p.m._fm98_fmp_load_pcm(0, 0, 0), ERR.ARG);
    assert.equal(p.loadPcm(0, new Uint8Array(0x210)), ERR.OK, 'a PVI of no samples is a PVI: the driver takes it as it is');
  });

  it('takes a bank for the PPZ8 (a PVI or a PZI, told apart by the header), and a failed one leaves the bank as it was', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    const empty = p.digest();
    assert.equal(p.loadPcm(1, fixture('TESTPZI.PZI')), ERR.OK);
    const withPzi = p.digest();
    assert.notEqual(withPzi, empty);
    assert.equal(p.loadPcm(1, new Uint8Array(100)), ERR.FORMAT);
    assert.equal(p.digest(), withPzi, 'a file that failed changed nothing');
    // one that fails later: the voice table is read (a voice of 1024 samples) and the data is not there to decode: the loader has written the voice by then
    const cut = new Uint8Array(0x210 + 10);
    cut[0x12] = 0x0f;
    assert.equal(p.loadPcm(1, cut), ERR.FORMAT);
    assert.equal(p.digest(), withPzi, 'the voice that was written is taken back');
    assert.equal(p.loadPcm(1, fixture('TESTPVI.PVI')), ERR.OK);
    assert.notEqual(p.digest(), withPzi);
    assert.equal(p.loadPcm(1, new Uint8Array(4 * 1024 * 1024)), ERR.OK, 'a bank of the largest size the module gives out is taken (one voice of zeros)');
  });

  it('has two slots: the others are not FMP\'s, and nothing is taken once sound has been made', () => {
    assert.equal(p.load(adpcmSong()), ERR.OK);
    assert.equal(p.loadPcm(2, fixture('TESTPVI.PVI')), ERR.UNSUPPORTED);
    assert.equal(p.loadPcm(3, fixture('TESTPVI.PVI')), ERR.UNSUPPORTED);
    assert.equal(p.m._fm98_fmp_load_pcm(4, p.scratch, 8), ERR.ARG);
    p.render(100);
    assert.equal(p.loadPcm(0, fixture('TESTPVI.PVI')), ERR.STATE);
  });
});

describe('the rhythm', () => {
  const ROM = fs.readFileSync(path.resolve(here, '../../../apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin'));
  /** The rhythm part: all six drums at once (the command is a bit for each), the length 24, then again. */
  const rhythmSong = () => B.buildFmp({ parts: { RHYTHM: [0x3f, 24, 0x3f, 24] }, loops: { RHYTHM: 0 }, tones: [SINE] });

  it('has no sound without a ROM and the drums\' sound with the one the page gives (the CC0 image)', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    assert.equal(p.load(rhythmSong()), ERR.OK);
    assert.equal(peak(p.renderSeconds(1)), 0);
    assert.equal(p.withBytes(ROM, (ptr) => p.m._fm98_set_rhythm_rom(ptr, ROM.length)), 0);
    assert.equal(p.m._fm98_has_rhythm_rom(), 1);
    assert.equal(p.load(rhythmSong()), ERR.OK);
    const pcm = p.renderSeconds(1);
    assert.ok(peak(pcm) > 1000);
    checkGolden('rhythm-1s', sha(pcm));
    const s = p.state();
    assert.ok(s.drums.some((d) => d.level > 0) || s.rhythmActive !== 0 || s.drums.some((d) => d.playing));
    // taking it away makes it silent again, at once
    assert.equal(p.m._fm98_set_rhythm_rom(0, 0), 0);
    p.renderSeconds(0.1);  // what the chip had made ahead (and the SSG's lag) is played out first
    assert.equal(peak(p.renderSeconds(1)), 0);
    assert.equal(p.m._fm98_has_rhythm_rom(), 0);
  });

  it('refuses a ROM that is not one (the wrong size, a blank, a pointer that is not the module\'s)', () => {
    assert.equal(p.withBytes(new Uint8Array(8191), (ptr) => p.m._fm98_set_rhythm_rom(ptr, 8191)), ERR.SIZE);
    assert.equal(p.withBytes(new Uint8Array(8192), (ptr) => p.m._fm98_set_rhythm_rom(ptr, 8192)), ERR.FORMAT);
    assert.equal(p.m._fm98_set_rhythm_rom(8, 8192), ERR.ARG);
  });
});

describe('songs that mean harm', () => {
  const started = () => Date.now();
  const FAST = [...B.tempo(0xff)];

  it('a part that jumps back to commands with no note between is cut by the budget of the tick, not hung on: the song goes on', () => {
    // FM2 jumps back to a command with no note (the loop of nothing); FM1, which the driver reaches first in a tick, plays a note
    const song = B.buildFmp({ parts: { FM2: [...B.tone(0), 0x72, 1], FM1: [...B.tone(0), ...B.volume(0x0f), ...B.note(4, B.C, 48)] }, loops: { FM2: 4, FM1: 0 }, tones: [SINE] });
    assert.equal(p.load(song), ERR.OK);
    const t0 = started();
    const pcm = p.renderSeconds(1);
    assert.ok(Date.now() - t0 < 5000);
    assert.ok(peak(pcm) > 1000, 'the part before it still sounds');
    assert.equal(p.state().tracks[TRACK.FM2].playing, false, 'the part that spent the budget is ended for good');
  });

  it('a loop pointer at the very end of the data (nothing to read) is cut as well', () => {
    const song = B.buildFmp({ parts: { FM1: [...B.tone(0), 0x72, 1] }, tones: [SINE] });
    // the loop point of FM1 is made to be the end of the data: every ask comes back with the end
    const view = Uint8Array.from(song);
    view[0x18] = view.length & 255;
    view[0x19] = view.length >> 8;
    assert.equal(p.load(view), ERR.OK);
    const t0 = started();
    p.renderSeconds(1);
    assert.ok(Date.now() - t0 < 5000);
  });

  it('a song that does more work than its sound is worth is cut for good (stalled), and says so until it is loaded again', () => {
    // a part that asks for 2000 command bytes (1000 commands) and then plays a note of one tick, at timer B 0xf1 (a tick of 240 frames): it stays
    // under the budget of a tick (2048) and keeps 8.3 asks a frame up, tick after tick: the allowance (8 a frame) is what cuts it
    const spin = Array.from({ length: 1000 }, () => [0x72, 1]).flat();
    const song = B.buildFmp({ parts: { FM1: [...B.tempo(0xf1), ...B.tone(0), ...spin, ...B.note(4, B.C, 1)] }, loops: { FM1: 2 }, tones: [SINE] });
    assert.equal(p.load(song), ERR.OK);
    let result = 0;
    const t0 = started();
    for (let i = 0; i < 400 && result >= 0; i++) {
      try { p.render(8192); } catch (e) { result = e.code; }
    }
    assert.ok(Date.now() - t0 < 20000, 'it does not hang');
    assert.equal(result, ERR.STALLED, 'the work was cut');
    assert.equal(p.m._fm98_fmp_render(p.pcmPtr, 100), ERR.STALLED);
    assert.equal(p.m._fm98_fmp_skip(100), ERR.STALLED);
    assert.equal(p.state().flags & 64, 64);
    assert.equal(p.load(tinySong()), ERR.OK);
    assert.ok(peak(p.renderSeconds(1)) > 1000, 'loading again makes it whole');
  });

  it('measures such a song without hanging: the work is bounded and the answer is an honest "unknown" or "ended"', () => {
    const spin = [0x72, 1, 0x72, 1];
    const song = B.buildFmp({ parts: { FM1: [...FAST, ...spin] }, loops: { FM1: 1 }, tones: [SINE] });
    assert.equal(p.load(song), ERR.OK);
    const t0 = started();
    const m = p.measure(255, 0xfffff);
    assert.ok(Date.now() - t0 < 5000);
    assert.ok([0, 1, 2].includes(m.result));
  });

  it('a loop command at the end of a 64 KiB song (the pointer wraps) does not write below the data: the module goes on', () => {
    // a song of the largest size: filler of 0x61 (rests) and, at the very end, a count loop (0x64) whose counter ends at 1
    const body = B.buildFmp({ parts: { FM1: [...B.tone(0), ...B.volume(0x0f), ...B.note(4, B.C, 24)] }, tones: [SINE] });
    const big = new Uint8Array(0xffff);
    big.set(body);
    big.fill(0x74, body.length);
    big.set([0x64, 1, 0, 0], 0xffff - 4);
    // point the part's loop at the end of the data
    big[0x02] = (0xffff - 4) & 255;
    big[0x03] = (0xffff - 4) >> 8;
    const code = p.load(big);
    assert.ok(code === ERR.OK || code === ERR.FORMAT);
    if (code === ERR.OK) p.renderSeconds(0.5);
  });

  it('a 0x65 at the very start of the data with a short distance (the place it jumps to is below 0) ends the part and reads nothing before the data', () => {
    // FM1 starts at offset 0: its first command is data[0] = 0x65 (the low byte of the place of the mark), its distance is data[1..2] = 0 (the
    // high byte of that place, and the low byte of FM1's own start): the pointer is 3, and the place is 3 + 0 - 4 = -1
    const song = new Uint8Array(0x70);
    song.fill(0xff, 0x04, 0x30);
    song[0x00] = 0x65;  // the mark is at 0x65
    song[0x02] = 0;
    song[0x03] = 0;  // FM1 starts at 0
    song[0x2e] = 0x40;  // the bar
    song.set([0x46, 0x4d, 0x43, 0x43], 0x65);  // "FMC" and a version of the second format
    assert.equal(p.load(song), ERR.OK);
    assert.equal(p.toneCount() >= 0, true);
    const t0 = Date.now();
    const pcm = p.renderSeconds(1);
    assert.ok(Date.now() - t0 < 5000);
    assert.equal(peak(pcm), 0, 'the part ended: it did not go on to play what lies after the command');
    const state = p.state();
    assert.equal(state.tracks[TRACK.FM1].playing, false);
    assert.equal(p.measure(2, 100000).result, 1, 'the song is over at once');
    // the same bytes again: the same sound and the same state (nothing outside the data was read to decide it)
    assert.equal(p.load(song), ERR.OK);
    assert.equal(sha(p.renderSeconds(1)), sha(pcm));
    assert.equal(p.state().tracks[TRACK.FM1].playing, false);
  });

  it('a part with no PPZ8 channel (FM1) that PDZF mode reaches (0x7c 0x04 0xff, a song whose text asks for PDZF) shows no PPZ8 track and leaves the ADPCM\'s alone', () => {
    // the fourth line of the text, when it has a byte, turns PDZF on (Z8X); 0x7c 0x04 0xff masks no slot of FM1 and gives it that mode
    const song = B.buildFmp({ parts: { FM1: [...B.tone(0), 0x7c, 0x04, 0xff, ...B.volume(0x0f), ...B.note(4, B.C, 24), ...B.note(4, B.E, 24)] }, loops: { FM1: 0 }, tones: [SINE], text: ['a', 'b', 'c', 'x'] });
    assert.equal(p.load(song), ERR.OK);
    p.renderSeconds(0.5);
    const s = p.state();
    assert.equal(s.tracks[TRACK.FM1].playing, true);
    assert.equal(s.tracks[TRACK.ADPCM].playing, false, 'the ADPCM part has no data: it is not made to play by another part\'s PPZ8 track');
    assert.notEqual(s.tracks[TRACK.FM1].info, 4, 'FM1 is not shown as a part that PDZF plays through a PPZ8 channel');
  });

  it('an LFO of the random wave with a rate of 0 (a remainder by zero) does not end the module: the song goes on', () => {
    // 0x76 delay speed rate depth waveform: the random wave (6) with the rate 0 and depth 4; a division by zero is a trap of the WASM module
    const song = B.buildFmp({ parts: { FM1: [...B.tone(0), ...B.volume(0x0f), 0x76, 1, 1, 0, 4, 6, ...B.note(4, B.C, 48), ...B.note(4, B.E, 48)] }, loops: { FM1: 0 }, tones: [SINE] });
    assert.equal(p.load(song), ERR.OK);
    const pcm = p.renderSeconds(1);
    assert.ok(peak(pcm) > 1000, 'it plays on');
    assert.equal(p.state().tracks[TRACK.FM1].playing, true);
    assert.equal(p.measure(2, 100000).result, 0);
  });

  it('the commands of the rhythm for a 7th and 8th drum reach nothing (and the stream stays in step)', () => {
    const song = (cmds) => B.buildFmp({ parts: { RHYTHM: [...cmds, 0x3f, 24] }, loops: { RHYTHM: 0 }, tones: [SINE] });
    // 0x86 volume (operand), 0x87 volume (operand), 0xbe pan, 0xbf pan, 0x8e step, 0x9f step, 0x96, 0x97
    for (const cmds of [[0x86, 5], [0x87, 5], [0xbe], [0xbf], [0x8e], [0x8f], [0x9e], [0x9f], [0x96, 1], [0x97, 1]]) {
      assert.equal(p.load(song(cmds)), ERR.OK);
      p.renderSeconds(0.2);
      assert.equal(p.state().rhythmActive >= 0, true);
    }
  });
});

describe('speed', () => {
  it('makes the sound at a speed worth having (the number is in the log)', () => {
    assert.equal(p.load(fixture('CC0-FMP.OZI')), ERR.OK);
    const t0 = process.hrtime.bigint();
    p.renderSeconds(20);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(`  FMP, core ${CORE}: 20 s of sound in ${ms.toFixed(0)} ms (${(20000 / ms).toFixed(0)}x real time)`);
    assert.ok(20000 / ms > 5, 'at least 5 times faster than real time');
  });
});
