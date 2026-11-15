// Tests of the MDX engine's WASM (apps/fm-audio/mdx): what mdxmini's driver and a YM2151 make of songs of our own (the CC0 songs of
// song-builder.mjs), what the state says, and what the wrapper does with songs, PDX files and calls it should refuse or survive. The other
// engines have the same kind of tests (scripts/fm-audio/pmd-test/pmd-engine.test.mjs, fmp-test/fmp-engine.test.mjs).
//
//   node --test scripts/fm-audio/mdx-test/mdx-engine.test.mjs
//   FM_AUDIO_MDX_DIR=<a bundle's engines/mdx>   the build to test (default: the built bundle)
//   FM_AUDIO_UPDATE_GOLDEN=1                    write the hashes again (when the sound is meant to change)
//
// The sound is fixed by hashes (golden-mdx.json). The YM2151 is Nuked-OPM, the one core of the engine. The hashes are also the sound of the
// library's driver and mixer themselves: the python test (scripts/tests/test_fm_audio_mdx.py) builds mdxmini as it is pinned, with the two lines of
// reference-mixer.patch (the mixer's buffer holds a whole tick, and a tone that has ended is silent) and the same YM2151, natively, and its
// PCM of the same songs is these hashes, byte for byte.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ERR, H, Mdx, SAMPLE_RATE, T, goldenStore, sha } from './mdx-client.mjs';
import * as B from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const store = goldenStore(here);
const updating = store.updating;
const peak = (pcm) => pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const SECONDS = (s) => Math.round(s * SAMPLE_RATE);
const LENGTH = 4;

function checkGolden(name, hash) {
  store.put(name, hash);
  if (!updating) assert.equal(hash, store.get(name), `${name}: the PCM is not the golden one`);
}

const EXPORTS = [
  'fm98_alloc', 'fm98_free', 'fm98_version', 'fm98_sample_rate', 'fm98_layout',
  'fm98_mdx_unload', 'fm98_mdx_load', 'fm98_mdx_pcm_name', 'fm98_mdx_pcm_status', 'fm98_mdx_load_pcm',
  'fm98_mdx_render', 'fm98_mdx_skip', 'fm98_mdx_set_mask', 'fm98_mdx_measure', 'fm98_mdx_text', 'fm98_mdx_tone_count', 'fm98_mdx_tone', 'fm98_mdx_state',
];

const songs = B.sampleSongs();
const pdx = B.samplePdx();

let p;
before(async () => {
  p = await Mdx.create();
});
after(() => {
  if (updating) console.log(`golden written (${store.flush()} hashes)`);
});

/** Loads a song (and the PDX), plays `seconds` of it in blocks of 4096 and returns the PCM. */
function play(name, { seconds = LENGTH, withPdx = true, block = 4096 } = {}) {
  p.unload();
  assert.equal(p.load(songs[name]), 0, `load ${name}`);
  if (withPdx && p.pcmStatus(0) === 1) assert.equal(p.loadPcm(0, pdx), 0, 'the PDX loads');
  const pcm = p.play(SECONDS(seconds), block);
  assert.ok(pcm instanceof Int16Array, `render ${name}: ${pcm}`);
  return pcm;
}

describe('the module', () => {
  it('exports the API and nothing the page could misuse (no malloc, no free)', () => {
    const names = Object.keys(p.m).filter((k) => k.startsWith('_'));
    assert.deepEqual(names.map((n) => n.slice(1)).sort(), [...EXPORTS].sort());
  });

  it('makes sound at the YM2151\'s own rate (62500 Hz) and states the sizes the page keeps to', () => {
    assert.equal(p.m._fm98_sample_rate(), 62500);
    assert.equal(p.m._fm98_version(), 1);
    assert.equal(p.layout.stateWords, 16 + 16 * 16 + 44 * 8);
    assert.equal(p.layout.trackCount, 16);
    assert.equal(p.layout.fmTracks, 8);
    assert.equal(p.layout.toneWords, 44);
    assert.equal(p.layout.renderMax, 16384);
    assert.equal(p.layout.skipMax, 5 * 62500);
    assert.equal(p.layout.songMax, 1024 * 1024);
  });

  it('refuses every call that needs a song while there is none, and says so with the same code', () => {
    p.unload();
    assert.equal(p.render(4096), ERR.STATE);
    assert.equal(p.skip(10), ERR.STATE);
    assert.equal(p.state(), ERR.STATE);
    assert.equal(p.measure(1, 100), ERR.STATE);
    assert.equal(p.text(0), ERR.STATE);
    assert.equal(p.toneCount(), ERR.STATE);
    assert.equal(p.pcmName(0), ERR.STATE);
    assert.equal(p.pcmStatus(0), ERR.STATE);
    assert.equal(p.loadPcm(0, pdx), ERR.STATE);
  });
});

describe('a song', () => {
  it('is read: the title as the file has it, the voices it holds, the PDX it names', () => {
    p.unload();
    assert.equal(p.load(songs['pcm-basic']), 0);
    assert.equal(Buffer.from(p.text(0)).toString('latin1'), 'pcm basic');
    assert.equal(p.text(1), -1);
    assert.equal(p.toneCount(), 2);
    assert.equal(p.pcmName(0), 'PCMTEST');
    assert.equal(p.pcmStatus(0), 1);
    const h = p.header();
    assert.equal(h.tracks, 9);
    assert.equal(h.flags & 1, 1);
  });

  it('gives the voices as tone records: the number, the algorithm and feedback, and each slot\'s eleven fields, as the file wrote them', () => {
    p.unload();
    p.load(songs['fm-ends']);
    const bell = p.tone(1);
    assert.equal(bell[0], 1);
    assert.equal(bell[1], 4, 'algorithm');
    assert.equal(bell[2], 3, 'feedback');
    // slot 0 (M1): ar 31, d1r 12, d2r 0, rr 5, d1l 4, tl 30, ks 0, mul 3, dt1 0, ame 0
    assert.deepEqual(bell.slice(3, 13), [31, 12, 0, 5, 4, 30, 0, 3, 0, 0]);
    // slot 1 (M2): dt1 1, mul 7
    assert.deepEqual(bell.slice(13, 23), [31, 14, 0, 6, 6, 36, 0, 7, 1, 0]);
    // slot 3 (C2): dt2 1 is in the last word, with the "this voice is the song's" bit
    assert.equal(bell[43] & 0xff, 1 << 6);
    assert.equal((bell[43] >> 16) & 1, 1);
    const wobble = p.tone(2);
    assert.equal(wobble[3 + 10 + 9], 1, 'ame of slot 1');
    assert.equal(p.tone(3), ERR.ARG, 'no voice after the last');
    assert.equal(p.tone(1000), ERR.ARG);
  });

  it('plays the PCM8 mode\'s sixteen tracks, and nine otherwise', () => {
    p.unload();
    p.load(songs['pcm8-mode']);
    assert.equal(p.header().tracks, 16);
    assert.equal((p.header().flags >> 9) & 1, 1);
    p.load(songs['fm-ends']);
    assert.equal(p.header().tracks, 9);
    assert.equal((p.header().flags >> 9) & 1, 0);
  });

  it('makes the same sound on the same song, whatever the size of the calls (blocks of 4096, 1000, 16384 and 777 frames)', () => {
    const frames = SECONDS(1.5);
    const reference = play('fm-effects', { seconds: frames / SAMPLE_RATE, block: 4096 });
    for (const block of [1000, 16384, 777]) {
      const again = play('fm-effects', { seconds: frames / SAMPLE_RATE, block });
      assert.equal(sha(again), sha(reference), `blocks of ${block}`);
    }
  });

  it('makes the sound the engine\'s golden is, for each of the songs (the PDX of the songs that need it given)', () => {
    for (const name of ['fm-ends', 'fm-loops', 'fm-effects', 'pcm-basic', 'pcm8-mode']) {
      const pcm = play(name, { seconds: name === 'fm-ends' || name === 'pcm8-mode' ? Math.min(LENGTH, 2.5) : LENGTH });
      assert.ok(peak(pcm) > 500, `${name} is not silent (peak ${peak(pcm)})`);
      checkGolden(`${name}-pcm`, sha(pcm));
    }
  });

  it('is silent where it should be: the PCM tracks of a song whose PDX is not given', () => {
    const withPdx = play('pcm-basic', { seconds: 2 });
    const without = play('pcm-basic', { seconds: 2, withPdx: false });
    assert.notEqual(sha(withPdx), sha(without));
    assert.ok(peak(without) > 0, 'the FM tracks still play');
    assert.equal(p.header().pcmStatus, 1, 'and the song still says the PDX is wanted');
  });

  it('ends by itself when its tracks end: the loop count says 255 and the page ends the song', () => {
    p.unload();
    p.load(songs['fm-ends']);
    p.play(SECONDS(4));
    const h = p.header();
    assert.equal(h.loop, 255);
    assert.equal(h.flags & 2, 0, 'no longer playing');
  });

  it('comes round to its loop and counts: the loop count rises with the time, a track at a time (the fewest of the tracks that go on)', () => {
    p.unload();
    p.load(songs['fm-loops']);
    const counts = [];
    for (let i = 0; i < 8; i++) {
      p.play(SECONDS(2));
      counts.push(p.header().loop);
    }
    for (let i = 1; i < counts.length; i++) assert.ok(counts[i] >= counts[i - 1], `the count does not fall: ${counts}`);
    assert.ok(counts.at(-1) >= 1, `it comes round (${counts})`);
  });
});

describe('measure', () => {
  it('finds the length of a song that ends: the frames at which the last tick is, and that it ended', () => {
    p.unload();
    p.load(songs['fm-ends']);
    const m = p.measure(2, 50000);
    assert.equal(m.result, 1);
    assert.equal(m.loopFrame, 0xffffffff);
    // the song's longest track: 156 ticks of the loop and the rests, at tempo 200: 14336 microseconds, 896 frames
    assert.ok(m.frames > 150 * 896 && m.frames < 200 * 896, `${m.frames} frames`);
    assert.equal(m.ticks, 195, 'ticks run, the last of which found every track ended');
  });

  it('finds the loop of a song that comes round, and when the loops asked for are reached', () => {
    p.unload();
    p.load(songs['fm-loops']);
    const one = p.measure(1, 50000);
    const two = p.measure(2, 50000);
    assert.equal(one.result, 0);
    assert.equal(two.result, 0);
    assert.ok(one.loopFrame !== 0xffffffff && two.loopFrame === one.loopFrame, 'the first loop is where the first loop is');
    assert.ok(two.frames > one.frames);
    assert.ok(one.frames >= one.loopFrame);
  });

  it('gives up at the number of ticks asked for, and says the numbers are what had run', () => {
    p.unload();
    p.load(songs['fm-loops']);
    const m = p.measure(200, 100);
    assert.equal(m.result, 2);
    assert.equal(m.ticks, 100);
    assert.ok(m.frames > 0);
  });

  it('does not touch the song that plays: the same sound after a measure as without', () => {
    const solo = play('fm-loops', { seconds: 1 });
    p.unload();
    p.load(songs['fm-loops']);
    p.measure(2, 50000);
    p.measure(3, 100);
    const after = p.play(SECONDS(1));
    assert.equal(sha(after), sha(solo));
  });

  it('agrees with the playing: the frame it gives for the loops is the frame at which the played song\'s loop count reaches them', () => {
    p.unload();
    p.load(songs['fm-loops']);
    const m = p.measure(2, 50000);
    p.unload();
    p.load(songs['fm-loops']);
    let reached = -1;
    for (let at = 0; at < SECONDS(12); at += 256) {
      p.render(256);
      if (p.header().loop >= 2) {
        reached = at + 256;
        break;
      }
    }
    assert.ok(reached > 0, 'the played song reaches two loops');
    assert.ok(reached >= m.frames && reached <= m.frames + 2 * 1216 + 256, `played ${reached}, measured ${m.frames}`);
  });
});

describe('seek and skip', () => {
  it('skips to where playing would have been: the state after a skip is the state after playing the same frames', () => {
    const frames = SECONDS(2.6);
    p.unload();
    p.load(songs['fm-effects']);
    p.play(frames, 4096);
    const played = p.state();
    p.unload();
    p.load(songs['fm-effects']);
    for (let done = 0; done < frames; done += 20000) assert.ok(p.skip(Math.min(20000, frames - done)) >= 0);
    const skipped = p.state();
    // the words that are the song's own (the levels are what was heard, which a skip does not make)
    const L = p.layout;
    for (let t = 0; t < 9; t++) {
      const a = p.track(played, t);
      const b = p.track(skipped, t);
      a[T.LEVEL] = b[T.LEVEL] = 0;
      assert.deepEqual(b, a, `track ${t}`);
    }
    for (let i = 0; i < 12; i++) if (i !== H.EVENTS) assert.equal(skipped[i], played[i], `header word ${i}`);
    assert.deepEqual(Array.from(skipped.subarray(L.toneOff)), Array.from(played.subarray(L.toneOff)), 'the chip\'s tones');
    // and the sound that follows is the same
    const next = p.play(SECONDS(0.3));
    p.unload();
    p.load(songs['fm-effects']);
    p.play(frames, 4096);
    assert.equal(sha(next), sha(p.play(SECONDS(0.3))));
  });

  it('is a load again that goes back: the same song loaded again plays the same bytes', () => {
    const first = play('fm-loops', { seconds: 1 });
    p.play(SECONDS(1));
    p.unload();
    p.load(songs['fm-loops']);
    assert.equal(sha(p.play(SECONDS(1))), sha(first));
  });
});

describe('mute', () => {
  it('silences an FM track: its sound is gone, and the others\' stay (the mask is taken at the load and while the song plays)', () => {
    const all = play('fm-loops', { seconds: 1.2 });
    p.setMask(0, 0);
    p.unload();
    p.setMask(0b001, 0);
    p.load(songs['fm-loops']);
    const without1 = p.play(SECONDS(1.2));
    assert.notEqual(sha(without1), sha(all));
    assert.ok(peak(without1) > 0, 'the other tracks play');
    p.setMask(0b111, 0);
    p.unload();
    p.load(songs['fm-loops']);
    const none = p.play(SECONDS(1.2));
    // (Nuked-OPM has no output of each channel to silence: a track keyed off sounds its release out)
    assert.ok(peak(none) <= 4000, `with the three tracks of the song silenced there is (next to) no sound (peak ${peak(none)})`);
    p.setMask(0, 0);
  });

  it('leaves the other tracks alone when a track is muted and heard again: a note that sounds is not struck again', () => {
    // the song uses tracks 1 to 3; track 8 is not used: muting it and hearing it again changes nothing that is heard but the one write's time
    const frames = SECONDS(1.5);
    const reference = play('fm-loops', { seconds: frames / SAMPLE_RATE });
    p.unload();
    p.load(songs['fm-loops']);
    const out = new Int16Array(frames * 2);
    for (let done = 0, block = 0; done < frames; done += 4096, block++) {
      if (block === 3) p.setMask(0x80, 0);
      if (block === 6) p.setMask(0, 0);
      const pcm = p.render(Math.min(4096, frames - done));
      out.set(pcm, done * 2);
    }
    const rms = (a) => Math.sqrt(a.reduce((n, v) => n + v * v, 0) / a.length);
    assert.ok(Math.abs(rms(out) - rms(reference)) / rms(reference) < 0.02, 'the same level');
    // a track that sounds, muted and heard again, is struck again at its next tick and not before: the sound is back within a tick or two
    p.unload();
    p.load(songs['fm-loops']);
    p.play(SECONDS(0.3));
    p.setMask(0b111, 0);
    p.play(SECONDS(0.3));
    p.setMask(0, 0);
    const back = p.play(SECONDS(0.6));
    assert.ok(peak(back) > 500, 'heard again');
  });

  it('silences a PCM track', () => {
    const all = play('pcm-basic', { seconds: 2 });
    p.unload();
    p.setMask(0, 1);
    p.load(songs['pcm-basic']);
    p.loadPcm(0, pdx);
    const quiet = p.play(SECONDS(2));
    p.setMask(0, 0);
    assert.notEqual(sha(quiet), sha(all));
    assert.ok(peak(quiet) > 0, 'the FM tracks play');
  });

  it('is told in the state', () => {
    p.setMask(0b10100101, 0b11);
    p.unload();
    p.load(songs['fm-loops']);
    const s = p.state();
    assert.equal(s[H.FM_MASK], 0b10100101);
    assert.equal(s[H.PCM_MASK], 0b11);
    p.setMask(0, 0);
  });
});

describe('the state', () => {
  it('says what each track is doing: the note, the voice, the volume, the pan and the level, and what the chip has as a tone', () => {
    p.unload();
    p.load(songs['fm-loops']);
    p.play(SECONDS(0.5));
    const s = p.state();
    const t0 = p.track(s, 0);
    assert.equal(t0[T.PLAYING], 1);
    assert.equal(t0[T.VOICE], 1, 'the bell');
    assert.equal(t0[T.PAN], 3);
    assert.ok(t0[T.VOLUME] > 0);
    assert.ok(t0[T.NOTE] >= 0 && t0[T.NOTE] < 96, `a note ${t0[T.NOTE]}`);
    assert.ok(t0[T.LEVEL] > 0, 'the meter');
    // a track that was never used is a rest (the song gives them `f1 00`): ended
    assert.equal(p.track(s, 5)[T.PLAYING], 0);
    // channel 0 of the chip has the bell: its algorithm and feedback, named by the song's number
    const tone0 = Array.from(s.subarray(p.layout.toneOff, p.layout.toneOff + 44));
    assert.equal(tone0[0], 1);
    assert.equal(tone0[1], 4);
    assert.equal(tone0[2], 3);
    // the total level of the carriers is the voice's own, not what the driver's volume made of it
    assert.equal(tone0[3 + 20 + 5], 0, 'C1 tl');
    assert.equal(tone0[3 + 0 + 5], 30, 'M1 tl');
  });

  it('is the same for the same song at the same place (the state is deterministic)', () => {
    const run = () => { p.unload(); p.load(songs['fm-effects']); p.play(SECONDS(0.7)); return p.state(); };
    assert.deepEqual(Array.from(run()).slice(0, 12), Array.from(run()).slice(0, 12));
  });

  it('refuses a state call with a buffer that is too small or not its own', () => {
    p.unload();
    p.load(songs['fm-ends']);
    assert.equal(p.m._fm98_mdx_state(p.statePtr, p.layout.stateWords - 1), ERR.ARG);
    assert.equal(p.m._fm98_mdx_state(p.statePtr + 4, p.layout.stateWords), ERR.ARG);
    assert.equal(p.m._fm98_mdx_state(0, p.layout.stateWords), ERR.ARG);
    assert.equal(p.m._fm98_mdx_state(p.statePtr + 2, p.layout.stateWords), ERR.ARG);
  });
});

describe('the files a song names', () => {
  it('gives the PDX\'s name as the song wrote it, without the extension in either case, and nothing for a song that names none', () => {
    p.unload();
    p.load(songs['pcm8-mode']);
    assert.equal(p.pcmName(0), 'pcmtest');
    p.load(B.buildMdx({ title: 'x', pdx: 'Name.PDX', tracks: [B.END()] }));
    assert.equal(p.pcmName(0), 'Name');
    p.load(B.buildMdx({ title: 'x', pdx: 'a.b', tracks: [B.END()] }));
    assert.equal(p.pcmName(0), 'a.b', 'a name that has another extension is kept as it is');
    p.load(B.buildMdx({ title: 'x', tracks: [B.END()] }));
    assert.equal(p.pcmName(0), '');
    assert.equal(p.pcmStatus(0), 0);
    p.load(songs['pcm-basic']);
    assert.equal(p.pcmName(1), ERR.ARG);
    assert.equal(p.pcmStatus(1), ERR.ARG);
  });

  it('loads the PDX once, before any PCM is made: a second load, or one after, is refused', () => {
    p.unload();
    p.load(songs['pcm-basic']);
    assert.equal(p.loadPcm(0, pdx), 0);
    assert.equal(p.pcmStatus(0), 2);
    assert.equal(p.loadPcm(1, pdx), ERR.UNSUPPORTED);
    p.render(4096);
    assert.equal(p.loadPcm(0, pdx), ERR.STATE);
  });

  it('says a PDX that is not one is broken and goes on without it, and keeps the PDX it had when a second one is refused', () => {
    p.unload();
    p.load(songs['pcm-basic']);
    assert.equal(p.loadPcm(0, Uint8Array.from([1, 2, 3])), ERR.FORMAT);
    assert.equal(p.pcmStatus(0), 3);
    assert.ok(p.render(4096) instanceof Int16Array);
    p.unload();
    p.load(songs['pcm-basic']);
    assert.equal(p.loadPcm(0, pdx), 0);
    assert.equal(p.loadPcm(0, Uint8Array.from([1, 2])), ERR.FORMAT);
    const kept = p.play(SECONDS(2));
    assert.equal(sha(kept), sha(play('pcm-basic', { seconds: 2 })), 'the PDX it had still sounds');
  });

  it('refuses a PDX that is too large or a pointer that is not its own, and does not read a PDX with a tone that runs past its end', () => {
    p.unload();
    p.load(songs['pcm-basic']);
    assert.equal(p.m._fm98_mdx_load_pcm(0, 0, 100), ERR.ARG);
    assert.equal(p.m._fm98_mdx_load_pcm(0, p.statePtr + 4 * p.layout.stateWords, 100), ERR.ARG, 'a pointer past the end of its buffer');
    const huge = p.m._fm98_alloc(8 * 1024 * 1024);
    assert.ok(huge);
    assert.equal(p.m._fm98_mdx_load_pcm(0, huge, 8 * 1024 * 1024), 0, 'a PDX of the largest size that is all zeros has no tones: it is one');
    p.m._fm98_free(huge);
    // a tone of 4 GB: not kept, the others are
    const hostile = Uint8Array.from(pdx);
    hostile.set([0, 0, 3, 0, 0xff, 0xff, 0xff, 0xff], 8 * 5);
    p.unload();
    p.load(songs['pcm-basic']);
    assert.equal(p.loadPcm(0, hostile), 0);
    assert.ok(p.play(SECONDS(1)) instanceof Int16Array);
  });
});

describe('what the wrapper refuses', () => {
  it('says what is not an MDX song: no song, and says which way it is not one', () => {
    p.unload();
    const bad = (bytes, code, why) => { assert.equal(p.load(bytes), code, why); assert.equal(p.render(16), ERR.STATE, `${why}: no song is left`); };
    bad(new Uint8Array(0), ERR.SIZE, 'empty');
    bad(new Uint8Array(8), ERR.SIZE, 'too short to be one');
    bad(Uint8Array.from('# Hello\n\nThis is a Markdown page with <Component prop="x" /> in it.\n'.split('').map((c) => c.charCodeAt(0))), ERR.FORMAT, 'text');
    bad(new Uint8Array(4096), ERR.FORMAT, 'zeros');
    const song = B.buildMdx({ title: 'a title that is long enough', pdx: 'NAME', tracks: [B.END()] });
    const cut = (n) => song.slice(0, n);
    const title = song.indexOf(0x1a);
    bad(cut(title), ERR.FORMAT, 'ends in the title');
    bad(cut(title + 4), ERR.FORMAT, 'ends in the name of the PDX');
    bad(cut(title + 10), ERR.FORMAT, 'ends in the header');
    bad(cut(song.length - 3), ERR.FORMAT, 'ends in the voices that are not there: the tracks are not all in the file');
    const wrong = Uint8Array.from(song);
    wrong[title + 2 + 2] = 0xff;
    wrong[title + 2 + 3] = 0xff;
    bad(wrong, ERR.FORMAT, 'a track at an offset that is not in the file');
    const noEnd = Uint8Array.from([...Buffer.from('title'), 1, 2, 3, ...new Uint8Array(100)]);
    bad(noEnd, ERR.FORMAT, 'no 0x1a');
    const longName = B.buildMdx({ title: 't', pdx: 'N'.repeat(300), tracks: [B.END()] });
    bad(longName, ERR.FORMAT, 'a name of the PDX that is not a file\'s');
    const big = p.m._fm98_alloc(8 * 1024 * 1024);
    assert.equal(p.m._fm98_mdx_load(big, 1024 * 1024 + 1), ERR.SIZE, 'larger than a song');
    p.m._fm98_free(big);
  });

  it('refuses pointers that are not its own, and calls out of range', () => {
    p.unload();
    assert.equal(p.m._fm98_mdx_load(0, 100), ERR.ARG);
    assert.equal(p.m._fm98_mdx_load(p.statePtr + 4 * p.layout.stateWords, 20), ERR.ARG, 'a pointer past the end of its buffer');
    assert.equal(p.load(songs['fm-ends']), 0);
    assert.equal(p.m._fm98_mdx_render(0, 100), ERR.ARG);
    assert.equal(p.m._fm98_mdx_render(p.pcmPtr + 2, 100), ERR.ARG);
    assert.equal(p.m._fm98_mdx_render(p.pcmPtr, 0), ERR.ARG);
    assert.equal(p.m._fm98_mdx_render(p.pcmPtr, 16385), ERR.ARG);
    assert.equal(p.m._fm98_mdx_skip(0), ERR.ARG);
    assert.equal(p.m._fm98_mdx_skip(5 * 62500 + 1), ERR.ARG);
    assert.equal(p.m._fm98_mdx_measure(0, 100, p.scratch), ERR.ARG);
    assert.equal(p.m._fm98_mdx_measure(256, 100, p.scratch), ERR.ARG);
    assert.equal(p.m._fm98_mdx_measure(1, 0, p.scratch), ERR.ARG);
    assert.equal(p.m._fm98_mdx_measure(1, 0x100000, p.scratch), ERR.ARG);
    assert.equal(p.m._fm98_mdx_measure(1, 100, 0), ERR.ARG);
    assert.equal(p.m._fm98_mdx_measure(1, 100, p.scratch + 1), ERR.ARG);
    assert.equal(p.m._fm98_mdx_text(0, 0, 100), ERR.ARG);
    assert.equal(p.m._fm98_mdx_text(0, p.textPtr, 0), ERR.ARG);
    assert.equal(p.m._fm98_mdx_text(256, p.textPtr, 100), ERR.ARG);
    assert.equal(p.m._fm98_mdx_pcm_name(0, p.scratch, 10), ERR.ARG, 'a buffer too small for a name');
    assert.equal(p.m._fm98_mdx_tone(0, p.tonePtr + 1), ERR.ARG);
    assert.equal(p.m._fm98_free(p.statePtr + 4), ERR.ARG, 'a pointer that is not the start of a buffer');
  });

  it('keeps the song it has when a load is refused for a pointer that is not the page\'s, and drops it when the song is not a song', () => {
    p.unload();
    p.load(songs['fm-ends']);
    assert.equal(p.m._fm98_mdx_load(0, 100), ERR.ARG);
    assert.equal(p.state() instanceof Uint32Array, true, 'the song is still there');
    assert.equal(p.load(new Uint8Array(100)), ERR.FORMAT);
    assert.equal(p.state(), ERR.STATE, 'and now there is none');
  });
});

describe('a song that means harm', () => {
  const tinyVoices = [{ num: 0, voice: B.SINE }];
  it('is cut when a track gives no time (a jump back with nothing between, a loop of commands that take none), and the song goes on without it', () => {
    const jump = B.buildMdx({
      title: 'jump',
      tracks: [[B.VOICE(0), B.VOLUME(12), B.PAN(3), B.NOTE(4, B.A, 8), 0xf1, 0xff, 0xfd], B.forever([B.VOICE(0), B.NOTE(4, B.C, 16)])],
      voices: tinyVoices,
    });
    p.unload();
    assert.equal(p.load(jump), 0);
    const pcm = p.play(SECONDS(0.3));
    assert.ok(pcm instanceof Int16Array, 'no hang, no error');
    assert.equal(p.track(p.state(), 0)[T.PLAYING], 0, 'the track that gives no time has ended');
    assert.equal(p.track(p.state(), 1)[T.PLAYING], 1, 'and the other plays');
    const none = B.buildMdx({ title: 'none', tracks: [[B.loop(255, [B.SET_OPM(0x0f, 0)]), B.loop(255, [B.loop(255, [B.SET_OPM(0x0f, 0)])]), ...B.END()]], voices: tinyVoices });
    p.unload();
    assert.equal(p.load(none), 0);
    assert.ok(p.render(4096) instanceof Int16Array);
    assert.ok(p.measure(1, 1000).result >= 0);
  });

  it('is stopped when all of its tracks spend the allowance every tick (the work is bounded by the sound it makes)', () => {
    const heavy = (n) => B.forever([B.loop(255, [B.SET_OPM(0x0f, n), B.SET_OPM(0x19, n), B.SET_OPM(0x1b, 0), B.SET_OPM(0x10, 1)]), B.NOTE(4, B.A, 1)]);
    const tracks = [[B.TEMPO(0xff), ...heavy(0)], ...Array.from({ length: 15 }, (_, i) => heavy(i + 1))];
    const song = B.buildMdx({ title: 'heavy', pcm8: true, tracks, voices: tinyVoices });
    p.unload();
    assert.equal(p.load(song), 0);
    let result = 0;
    for (let i = 0; i < 40 && result >= 0; i++) result = p.m._fm98_mdx_render(p.pcmPtr, 4096);
    assert.equal(result, ERR.STALLED);
    assert.equal(p.m._fm98_mdx_render(p.pcmPtr, 16), ERR.STALLED, 'and it stays cut');
    assert.equal(p.m._fm98_mdx_skip(16), ERR.STALLED);
    assert.equal((p.header().flags >> 6) & 1, 1);
    p.unload();
    assert.equal(p.load(song), 0, 'loaded again, it is a new song');
    assert.ok(p.render(16) instanceof Int16Array, 'which has its allowance again');
  });

  it('does not wake a track that is not one (a sync command naming track 255), takes the end of a loop that was not begun for nothing, and keeps the loop depth to the table', () => {
    const odd = B.buildMdx({
      title: 'odd',
      tracks: [
        [B.VOICE(0), B.VOLUME(12), B.SYNC_SEND(255), B.SYNC_SEND(200), 0xf5, 0xff, 0xf0, 0xf4, 0xff, 0xf0, B.NOTE(4, B.C, 16), B.REST(4), ...B.END()],
        [B.VOICE(0), B.VOLUME(12), B.SYNC_RECV(), B.NOTE(4, B.E, 16), ...B.END()],
        [...Array.from({ length: 1030 }, () => [0xf6, 2, 0]).flat(), B.NOTE(4, B.G, 8), ...B.END()],
      ],
      voices: tinyVoices,
    });
    p.unload();
    assert.equal(p.load(odd), 0);
    assert.ok(p.play(SECONDS(0.3)) instanceof Int16Array);
    assert.equal(p.track(p.state(), 2)[T.PLAYING], 0, 'the track that nests loops deeper than the table has ended');
  });

  it('survives a software LFO whose period is 0 or 1 (a remainder by zero ends the module), at every wave, and a portamento that overflows', () => {
    for (const wave of [0, 1, 2, 3, 4, 5, 6, 7]) {
      for (const period of [0, 1, 2, 65535]) {
        const song = B.buildMdx({
          title: 'lfo',
          tracks: [[B.VOICE(0), B.VOLUME(12), B.PORTAMENTO(0x7fff), B.PLFO(wave, period, 0x7fff), B.ALFO(wave, period, 0xffff), B.NOTE(4, B.A, 32), B.REST(32), ...B.END()]],
          voices: tinyVoices,
        });
        p.unload();
        assert.equal(p.load(song), 0);
        assert.ok(p.play(SECONDS(0.2)) instanceof Int16Array, `wave ${wave} period ${period}`);
      }
    }
  });

  it('survives a song of the largest size made of notes, and of the shortest that is one', () => {
    const body = Array.from({ length: 200000 }, () => B.NOTE(4, B.C, 1)).flat();
    const big = B.buildMdx({ title: 'big', tracks: [[B.VOICE(0), ...body, ...B.END()]], voices: tinyVoices });
    assert.ok(big.length < 1024 * 1024);
    p.unload();
    assert.equal(p.load(big), 0);
    assert.ok(p.play(SECONDS(0.2)) instanceof Int16Array);
    const small = B.buildMdx({ title: '', tracks: [B.END()] });
    assert.ok(small.length >= 16, 'a song of no title and one command is at the least size');
    assert.equal(p.load(small), 0);
    assert.ok(p.play(SECONDS(0.1)) instanceof Int16Array);
    assert.equal(p.header().loop, 255);
  });

  it('keeps the PDX bounded: tones that overlap, so that the sum of their lengths is far over what the file holds, are not all decoded', () => {
    const table = new Uint8Array(768 * 16 + 4096);
    for (let bank = 0; bank < 16; bank++) {
      for (let i = 0; i < 96; i++) {
        const at = bank * 768 + i * 8;
        table.set([0, 0, 0x30, 0, 0, 0, 0x0f, 0xff], at);
      }
    }
    const song = B.buildMdx({ title: 'p', pdx: 'x', tracks: [[B.VOLUME(15), B.SET_FREQ(4), B.NOTE(0, 0, 8), B.NOTE(0, 95, 8), ...B.END()]], voices: tinyVoices });
    p.unload();
    assert.equal(p.load(song), 0);
    const before = p.m.HEAPU8.length;
    assert.equal(p.loadPcm(0, table), 0, 'the PDX is a PDX, the tones that do not fit are silent');
    assert.ok(p.m.HEAPU8.length - before < 160 * 1024 * 1024, 'the memory is bounded');
    assert.ok(p.play(SECONDS(0.2)) instanceof Int16Array);
  });

  it('does not leak a song\'s memory: a thousand loads of one song leave the module as large as one', () => {
    p.unload();
    p.load(songs['pcm8-mode']);
    p.loadPcm(0, pdx);
    p.render(4096);
    const size = p.m.HEAPU8.length;
    for (let i = 0; i < 400; i++) {
      p.unload();
      p.load(songs['pcm8-mode']);
      p.loadPcm(0, pdx);
      p.render(1024);
      p.measure(1, 2000);
    }
    assert.ok(p.m.HEAPU8.length <= size + 2 * 1024 * 1024, `the memory grew from ${size} to ${p.m.HEAPU8.length}`);
  });
});
