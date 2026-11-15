// Tests of the PMD engine's WASM (apps/fm-audio/pmd): what 98fmplayer's driver and chip make of real
// songs, what the state says, and what the wrapper does with songs and calls it should refuse.
//
//   node --test scripts/fm-audio/pmd-test/pmd-engine.test.mjs
//   FM_AUDIO_PMD_DIR=<a bundle's engines/pmd>   the build to test (default: the built bundle)
//   FM_AUDIO_PMD_CORE=libopna|ymfm|ymfm-ssg     the chip core to test (default ymfm: the engine's default, ymfm with libopna's SSG)
//   FM_AUDIO_UPDATE_GOLDEN=1                    write the hashes of the core again (when the sound is meant to change)
//
// The sound is fixed by hashes (golden.json for libopna, golden-ymfm.json for the ymfm cores): PCM that changes without
// the engine meaning it to is a failure. One hash is not ours: with the libopna core, LOFI3's first 10 seconds equal the
// reference WAV of w-dee/98fmplayer-webasm (tests/golden), byte for byte.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { ERR, Pmd, SAMPLE_RATE, TRACK, coreFromEnv, defaultDir, goldenStore, wasmMemoryLimits } from './pmd-client.mjs';
import * as B from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name));
const CORE = coreFromEnv();
const store = goldenStore(here, CORE, 'golden.json');
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
const peak = (pcm) => pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const updating = store.updating;

function checkGolden(name, hash) {
  store.put(name, hash);
  if (!updating) assert.equal(hash, store.get(name), `${name}: the PCM is not the golden one of the ${CORE} core`);
}

const EXPORTS = [
  'fm98_alloc', 'fm98_free', 'fm98_version', 'fm98_sample_rate', 'fm98_layout', 'fm98_set_rhythm_rom', 'fm98_has_rhythm_rom',
  'fm98_pmd_unload', 'fm98_pmd_set_core', 'fm98_pmd_core', 'fm98_set_options', 'fm98_set_default_voldown', 'fm98_pmd_load', 'fm98_pmd_pcm_name', 'fm98_pmd_pcm_status',
  'fm98_pmd_load_pcm', 'fm98_pmd_render', 'fm98_pmd_skip', 'fm98_pmd_set_mask', 'fm98_pmd_measure', 'fm98_pmd_text',
  'fm98_pmd_tone_count', 'fm98_pmd_tone', 'fm98_tone_string', 'fm98_pmd_state', 'fm98_pmd_ppz_digest',
];

/** A song of our own: the loop of C4 E4 G4 and a rest on FM1, C4 on SSG1, the sine tone 1. */
function tinySong(extraParts = {}) {
  return B.buildSong({
    parts: {
      A: [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.loopMark(), ...B.note(4, B.C, 24), ...B.note(4, B.E, 24),
        ...B.note(4, B.G, 24), ...B.rest(24), ...B.end()],
      G: [...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()],
      ...extraParts,
    },
    tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    text: { title: 'Tiny', composer: 'Me', arranger: 'You' },
  });
}

let p;
before(async () => {
  p = await Pmd.create();
});
after(() => {
  if (updating) console.log(`golden of the ${CORE} core written (${store.flush()} hashes)`);
});

describe('the module', () => {
  it('exports the API and nothing the page could misuse (no malloc, no free)', () => {
    const names = Object.keys(p.m).filter((k) => k.startsWith('_'));
    assert.deepEqual(names.map((n) => n.slice(1)).sort(), [...EXPORTS].sort());
  });

  it('says its version, its rate and the layout of the state', () => {
    assert.equal(p.m._fm98_version(), 1);
    assert.equal(p.m._fm98_sample_rate(), SAMPLE_RATE);
    assert.deepEqual(p.layout, {
      stateWords: 704, headerWords: 32, trackOff: 32, trackStride: 16, trackCount: 21, drumOff: 368, drumStride: 4,
      ssgOff: 392, ssgStride: 16, toneOff: 440, toneWords: 44, toneCount: 6, songMax: 65535, ppcMax: 264192,
      bankMax: 4194304, renderMax: 16384, skipMax: SAMPLE_RATE * 5, romSize: 8192, poolMax: 4194304, measureMaxTicks: 0xfffff,
    });
  });

  it('declares a memory of at most 128 MiB (the largest it can hold is about 46: the pool and two PPZ banks)', () => {
    const dir = process.env.FM_AUDIO_PMD_DIR || defaultDir;
    const limits = wasmMemoryLimits(fs.readFileSync(path.join(dir, 'pmd.wasm')));
    assert.ok(limits, 'a memory section or import');
    assert.ok(limits.maximum !== undefined, 'the memory has a maximum');
    assert.ok(limits.maximum * 65536 <= 128 * 1048576, `maximum ${limits.maximum} pages`);
    assert.ok(limits.initial * 65536 <= 16 * 1048576);
  });

  it('is built without eval, so that a page whose policy has no unsafe-eval can run it', () => {
    const dir = process.env.FM_AUDIO_PMD_DIR || defaultDir;
    const glue = fs.readFileSync(path.join(dir, 'pmd.mjs'), 'utf8');
    assert.doesNotMatch(glue, /\beval\s*\(|\bnew\s+Function\b/);
  });
});

describe('real songs (CC0, Ian Johnson: fixtures/PROVENANCE.txt)', () => {
  it(CORE === 'libopna'
    ? 'LOFI3: the first 10 seconds are the reference port\'s WAV, byte for byte'
    : 'LOFI3: the first 10 seconds are fixed (the reference port\'s WAV is the libopna core\'s)', () => {
    assert.equal(p.load(fixture('LOFI3.M2')), ERR.OK);
    const pcm = p.renderSeconds(10);
    // w-dee/98fmplayer-webasm tests/golden/LOFI3-55467-s16-10s.wav: the SHA-256 of its PCM data chunk.
    if (CORE === 'libopna') assert.equal(sha(pcm), 'df9b33c2211c9d3c05f1edb7a9f7fcde6000bf4381c175f88ea71e0c09f61f26');
    else checkGolden('lofi3-10s', sha(pcm));
    assert.ok(peak(pcm) > 1000);
  });

  it('LOFI3: 30 seconds are fixed (the reference covers the first 10)', () => {
    p.load(fixture('LOFI3.M2'));
    checkGolden('lofi3-30s', sha(p.renderSeconds(30)));
  });

  it('LOFI5 (FM3 extended, SSG, rhythm): the first 20 seconds are fixed', () => {
    assert.equal(p.load(fixture('LOFI5.M2')), ERR.OK);
    const pcm = p.renderSeconds(20);
    checkGolden('lofi5-20s', sha(pcm));
    assert.ok(peak(pcm) > 1000);
  });

  it('the same song twice makes the same bytes, whatever the size of the blocks', () => {
    const song = fixture('LOFI5.M2');
    p.load(song);
    const a = p.renderSeconds(6, 4096);
    p.load(song);
    const b = p.renderSeconds(6, 1000);
    p.load(song);
    const c = p.renderSeconds(6, 16384);
    assert.equal(sha(a), sha(b));
    assert.equal(sha(a), sha(c));
  });

  it('skip(n) leaves the song where render(n) would, and the sound that follows is the same', () => {
    const song = fixture('LOFI3.M2');
    const n = SAMPLE_RATE * 5;
    p.load(song);
    p.renderSeconds(5);
    const tail = p.renderSeconds(2);
    const s1 = p.state();
    p.load(song);
    assert.equal(p.skip(n), n);
    const tail2 = p.renderSeconds(2);
    const s2 = p.state();
    assert.equal(sha(tail), sha(tail2));
    assert.deepEqual(s1.words, s2.words);
  });

  it('reads the text (Shift_JIS bytes as they are in the file) and the tone table', () => {
    p.load(fixture('LOFI3.M2'));
    assert.equal(Buffer.from(p.text(0)).toString('latin1'), 'A Day at the Beach');
    assert.equal(Buffer.from(p.text(1)).toString('latin1'), 'Ian Johnson');
    assert.equal(Buffer.from(p.text(2)).toString('latin1'), 'Ian Johnson');
    assert.equal(p.text(3), null);
    assert.equal(p.m._fm98_pmd_tone_count(), 3);
    // @0 of LOFI3.MML: alg 0, fb 7. The MML lists the operators 1 2 3 4; the file (and the chip's registers,
    // and so the slots of a tone record) keep them in the order 1 3 2 4.
    const t0 = p.tone(0);
    assert.deepEqual([t0.id, t0.alg, t0.fb], [0, 0, 7]);
    const mmlOps = [
      [31, 0, 3, 4, 8, 0, 0, 6, 0], // operator 1
      [31, 0, 4, 4, 11, 0, 0, 3, 0], // operator 2
      [31, 0, 0, 0, 0, 0, 0, 3, 0], // operator 3
      [1, 6, 8, 3, 15, 0, 2, 0, 0], // operator 4
    ];
    const slotOfOp = [0, 2, 1, 3];
    mmlOps.forEach((want, op) => {
      const s = t0.slots[slotOfOp[op]];
      assert.deepEqual([s.ar, s.dr, s.sr, s.rr, s.sl, s.tl, s.ks, s.ml, s.dt], want, `operator ${op + 1}`);
    });
    const t1 = p.tone(1);
    assert.deepEqual([t1.id, t1.alg, t1.fb], [1, 2, 0]);
    assert.deepEqual(t1.slots[0], { ar: 20, dr: 24, sr: 0, rr: 15, sl: 15, tl: 42, ks: 0, ml: 4, dt: 7, am: 0 }); // dt -3 is 7 in the chip (4..7 are 0 -1 -2 -3)
    assert.equal(p.tone(3), ERR.ARG);
    assert.equal(p.text(0).length, 18);
  });

  it('copies no more than cap bytes of a line and says how long the line is', () => {
    p.load(B.buildSong({ text: { title: 'T'.repeat(100) } }));
    const buf = p.m._fm98_alloc(128);
    p.m.HEAPU8.fill(0xaa, buf, buf + 128);
    assert.equal(p.m._fm98_pmd_text(0, buf, 16), 100);
    const got = p.m.HEAPU8.slice(buf, buf + 128);
    assert.deepEqual([...got.slice(0, 16)], Array(16).fill(0x54));
    assert.ok(got.slice(16).every((v) => v === 0xaa), 'nothing past cap was written');
    p.m.HEAPU8.fill(0xaa, buf, buf + 128);
    assert.equal(p.m._fm98_pmd_text(0, buf, 128), 100); // cap larger than the line: the line, and no more
    assert.equal(p.m.HEAPU8[buf + 99], 0x54);
    assert.equal(p.m.HEAPU8[buf + 100], 0xaa);
    p.m._fm98_free(buf);
  });

  it('writes a tone in the three texts a tone is written in', () => {
    p.load(fixture('LOFI3.M2'));
    const t0 = p.tone(0);
    assert.equal(p.toneString(0, t0.words), '@  0 0 7\n 31  0  3  4  8   0 0  6 0 0\n 31  0  4  4 11   0 0  3 0 0\n 31  0  0  0  0   0 0  3 0 0\n  1  6  8  3 15   0 2  0 0 0\n');
    assert.match(p.toneString(1, t0.words), /^'@  0\n/);
    assert.match(p.toneString(2, t0.words), /^@:0\nLFO:/);
    assert.equal(p.toneString(3, t0.words), ERR.ARG);
  });

  it('measures the song without sound, and the measure is where the driver comes round', () => {
    const song = fixture('LOFI3.M2');
    p.load(song);
    const one = p.measure(1, 0xfffff);
    assert.equal(one.result, 0);
    assert.equal(one.loopFrame, one.frames);
    const two = p.measure(2, 0xfffff);
    assert.equal(two.result, 0);
    assert.equal(two.loopFrame, one.loopFrame);
    assert.ok(two.frames > one.frames);
    // Play to the measured loop: loop_cnt is 0 just before it and 1 just after (within a tick).
    p.skipLong(one.loopFrame - 8192);
    assert.equal(p.state().loopCnt, 0);
    p.skip(16384);
    assert.equal(p.state().loopCnt, 1);
    assert.equal(p.state().loopTimerbCnt, two.ticks); // the last measure is what the state keeps
  });

  it('seeks forward at a speed worth having (the number is in the log)', () => {
    p.load(fixture('LOFI3.M2'));
    const t0 = performance.now();
    p.skipLong(SAMPLE_RATE * 30);
    const ms = performance.now() - t0;
    console.log(`  skip: 30 s of LOFI3 in ${ms.toFixed(0)} ms (${(30000 / ms).toFixed(1)}x real time)`);
    assert.ok(ms < 30000, 'faster than real time');
  });
});

describe('the state of a song of our own', () => {
  it('says the key, the tone, the volume, the tempo and the length of the notes that are playing', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    p.render(SAMPLE_RATE / 20 | 0); // 0.05 s: the first notes have begun
    let s = p.state();
    assert.equal(s.version, 1);
    assert.ok(s.playing);
    assert.equal(s.timerb, 0xc0);
    assert.ok(s.tempo > 0);
    const fm1 = s.tracks[TRACK.FM1];
    assert.deepEqual([fm1.playing, fm1.key, fm1.actualKey, fm1.tone, fm1.volume, fm1.ticks], [true, 0x40, 0x40, 1, 100, 24]);
    assert.equal(s.tracks[TRACK.SSG1].key, 0x40);
    assert.ok(s.tracks[TRACK.FM1].level > 0);
    // E4 after 24 ticks of 1024 frames; G4 after 48.
    p.skip(24 * 1024);
    assert.equal(p.state().tracks[TRACK.FM1].key, 0x44);
    p.skip(24 * 1024);
    assert.equal(p.state().tracks[TRACK.FM1].key, 0x47);
    p.skip(24 * 1024);
    assert.equal(p.state().tracks[TRACK.FM1].key, 0xff); // the rest: no key
    // the parts the song does not use have ended
    s = p.state();
    assert.equal(s.tracks[TRACK.FM2].playing, false);
    assert.equal(s.tracks[TRACK.ADPCM].playing, false);
  });

  it('says the tone the chip has for FM1: the one the song gave (the carrier\'s level follows the volume)', () => {
    p.load(tinySong());
    p.render(SAMPLE_RATE / 20 | 0);
    const live = p.state().fm[0];
    const file = p.tone(0);
    assert.equal(live.id, 1);
    assert.equal(live.alg, file.alg);
    assert.equal(live.fb, file.fb);
    for (let i = 0; i < 3; i++) assert.deepEqual(live.slots[i], file.slots[i], `slot ${i}`);
    const carrier = (({ tl, ...rest }) => rest)(live.slots[3]);
    assert.deepEqual(carrier, (({ tl, ...rest }) => rest)(file.slots[3]));
    assert.ok(live.slots[3].tl > file.slots[3].tl, 'volume 100 of 127 darkens the carrier');
  });

  it('says the SSG part: the pitch the chip has, and its envelope state', () => {
    p.load(tinySong());
    p.render(SAMPLE_RATE / 20 | 0);
    const s = p.state();
    const ssg = s.ssg[0];
    // 0x40 is o5c of PMD (523.25 Hz). The SSG of the YM2608 makes f = 7987200 / (64 * period) here: 238.5
    assert.ok(Math.abs(ssg.chipPeriod - 124800 / 523.25) <= 3, `period ${ssg.chipPeriod}`);
    assert.equal(ssg.chipMixer & 1, 0, 'tone on');
    assert.ok(s.tracks[TRACK.SSG1].level > 0);
    assert.equal(ssg.vol, 8);
  });

  it('makes the same sound for the same song (a golden)', () => {
    p.load(tinySong());
    checkGolden('tiny-song-3s', sha(p.renderSeconds(3)));
  });

  // With the ymfm core a write takes time, so the handler of a tick can be longer than the period of the timer: the timer runs
  // out while the driver is in it, and the driver goes on with the next tick when it gets to it (it is not entered from inside itself).
  // libopna's writes take none: the case does not arise there (and its golden.json is not touched).
  it('a tick whose writes take longer than the timer\'s period does not enter the driver from inside itself (a golden)', { skip: CORE === 'libopna' && 'ymfm cores only' }, () => {
    const pokes = [];
    for (let i = 0; i < 250; i++) pokes.push(0xef, 0x0e, i & 255); // the SSG's I/O port: a write the chip takes and does nothing with: 250 of them are 6000 units
    const song = B.buildSong({
      // timer B 0xf0: a tick is 256 frames (4608 units), and the first tick is 250 pokes and the setup of the tone: 6200 units
      parts: { A: [...B.tempo(0xf0), ...B.tone(1), ...B.volume(100), ...pokes, ...B.loopMark(), ...B.note(4, B.C, 200), ...B.end()] },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    });
    assert.equal(p.load(song), ERR.OK);
    const pcm = p.renderSeconds(2);
    assert.ok(peak(pcm) > 100);
    assert.ok(p.state().timerbCnt > 300, `${p.state().timerbCnt} ticks`); // 2 s of 256 frames
    checkGolden('overload-tick-2s', sha(pcm));
  });

  it('plays a loop: the loop count goes up each time the song comes round, and the sound goes on', () => {
    p.load(tinySong());
    const pcm = p.renderSeconds(12);
    const s = p.state();
    assert.ok(s.loopCnt >= 2, `loop ${s.loopCnt}`);
    assert.ok(peak(pcm.subarray(pcm.length - SAMPLE_RATE)) > 0);
  });

  it('mutes a channel: the chip leaves it out of the mix, and the state says the mask', () => {
    p.load(tinySong({ G: undefined }));
    const loud = peak(p.renderSeconds(0.4));
    assert.ok(loud > 0);
    p.m._fm98_pmd_set_mask(1, 0); // FM1
    p.load(tinySong({ G: undefined }));
    assert.equal(p.state().opnaMask, 1);
    const quiet = peak(p.renderSeconds(0.4));
    assert.equal(quiet, 0);
    p.m._fm98_pmd_set_mask(0, 0);
    p.load(tinySong({ G: undefined }));
    assert.equal(peak(p.renderSeconds(0.4)), loud);
  });

  it('a song without a loop: the driver calls its end "round the loop", and the measure is its length', () => {
    // 98fmplayer does not stop such a song: its loop count goes up at every tick once the parts have ended.
    // The page tells it from a song with a loop by the second measure coming as soon as the first.
    const song = B.buildSong({
      parts: { A: [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.note(4, B.C, 12), ...B.end()] },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    });
    p.load(song);
    const one = p.measure(1, 100000);
    assert.equal(one.result, 0);
    assert.equal(one.ticks, 13); // 12 ticks of the note, and the one that finds the end
    assert.equal(one.frames, 13 * 1024);
    const five = p.measure(5, 100000);
    assert.equal(five.ticks, one.ticks + 4);
    p.renderSeconds(0.5);
    assert.ok(p.state().loopCnt > 5);
    assert.equal(p.state().tracks[TRACK.FM1].playing, false);
  });

  it('the volume-downs and the SSG options the page set are in the state, and they change the sound', () => {
    p.m._fm98_set_default_voldown(0, 0, 0, 0, 0);
    p.load(tinySong({ G: undefined }));
    const a = peak(p.renderSeconds(0.4));
    assert.deepEqual(p.state().voldown, { fm: 0, ssg: 0, adpcm: 0, rhythm: 0, ppz8: 0 });
    p.m._fm98_set_default_voldown(16, 0, 0, 0, 0); // the default of the engine
    p.load(tinySong({ G: undefined }));
    const b = peak(p.renderSeconds(0.4));
    assert.equal(p.state().voldown.fm, 16);
    assert.ok(b < a);
    assert.equal(p.m._fm98_set_options(1, 0x10000, 0, 0, 2), 0);
    assert.equal(p.m._fm98_set_options(0, 0x10000, 0, 0, 3), ERR.ARG);
    assert.equal(p.m._fm98_set_options(0, 0x10000, 0, 0, 2), 0);
  });
});

describe('the SSG effects of a song (0xd4 n)', () => {
  const withEffect = (n) => B.buildSong({ parts: { A: [...B.tempo(0xc0), 0xd4, n, ...B.rest(24), ...B.end()] } });
  const SSGEFF = 5; // FMDRIVER_TRACK_INFO_SSGEFF

  it('plays an effect that exists, and the SSG3 track says so', () => {
    p.load(withEffect(39));
    p.render(2048);
    assert.equal(p.state().tracks[TRACK.SSG3].info, SSGEFF);
    assert.equal(p.state().tracks[TRACK.SSG3].tone, 39);
  });

  it('leaves alone an effect number that is past the table (it read past it once, and the driver went on with what it found)', () => {
    for (const n of [40, 41, 100, 255]) {
      p.load(withEffect(n));
      p.render(2048);
      assert.notEqual(p.state().tracks[TRACK.SSG3].info, SSGEFF, `effect ${n}`);
    }
  });
});

describe('the files a song names', () => {
  const adpcmSong = () => B.buildSong({
    parts: { J: [...B.tempo(0xc0), ...B.tone(0), ...B.volume(200), ...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()] },
    text: { ppc: 'TESTPPC', title: 'adpcm' },
  });

  it('says the name, and whether the file came', () => {
    assert.equal(p.load(adpcmSong()), ERR.OK);
    assert.equal(p.pcmName(0), 'TESTPPC');
    assert.equal(p.pcmName(1), '');
    assert.deepEqual(p.state().pcmStatus, [1, 0, 0, 0]); // needed, none
    assert.equal(p.loadPcm(0, fixture('TESTPPC.PPC')), ERR.OK);
    assert.deepEqual(p.state().pcmStatus, [2, 0, 0, 0]); // loaded
  });

  it('plays the ADPCM of the PPC the page gave: the level of the ADPCM channel rises', () => {
    p.load(adpcmSong());
    const without = p.renderSeconds(0.5);
    const lvlWithout = p.state().tracks[TRACK.ADPCM].level;
    p.load(adpcmSong());
    assert.equal(p.loadPcm(0, fixture('TESTPPC.PPC')), ERR.OK);
    const withPpc = p.renderSeconds(0.5);
    const lvl = p.state().tracks[TRACK.ADPCM].level;
    assert.ok(lvl > lvlWithout * 3, `${lvl} against ${lvlWithout}`);
    assert.notEqual(sha(withPpc), sha(without));
  });

  it('refuses a file that is not what the slot takes, and says it in the status', () => {
    p.load(adpcmSong());
    assert.equal(p.loadPcm(0, new Uint8Array(2000)), ERR.FORMAT); // no PMD ADPCM header
    assert.equal(p.state().pcmStatus[0], 3);
    assert.equal(p.loadPcm(0, new Uint8Array(100)), ERR.FORMAT);
    assert.equal(p.loadPcm(0, new Uint8Array(p.layout.ppcMax + 1)), ERR.SIZE);
    assert.equal(p.loadPcm(1, new Uint8Array(100)), ERR.FORMAT);
    const noVoice = new Uint8Array(0x300);
    noVoice[0x10] = 5; // the first voice does not start at 0: the loader stops there, with none
    assert.equal(p.loadPcm(2, noVoice), ERR.FORMAT);
    assert.equal(p.loadPcm(3, fixture('TESTPPC.PPC')), ERR.UNSUPPORTED); // PPS
    assert.equal(p.loadPcm(4, fixture('TESTPPC.PPC')), ERR.ARG);
    assert.equal(p.loadPcm(0, new Uint8Array(0)), ERR.ARG);
  });

  it('takes a PVI and a PZI for the PPZ slots', () => {
    p.load(adpcmSong());
    assert.equal(p.loadPcm(1, fixture('TESTPVI.PVI')), ERR.OK);
    assert.equal(p.loadPcm(2, fixture('TESTPZI.PZI')), ERR.OK);
    assert.deepEqual(p.state().pcmStatus.slice(1, 3), [2, 2]);
  });

  it('a PVI that fails half way leaves the bank as it was (the loader writes the voice table before it knows)', () => {
    p.load(adpcmSong());
    const empty = p.m._fm98_pmd_ppz_digest(0);
    // voice 0 is 64 samples; voice 1 begins where it ends and wants more data than the file has
    const bad = new Uint8Array(0x210 + 40);
    const u16 = (at, v) => { bad[at] = v & 255; bad[at + 1] = v >> 8; };
    u16(0x10, 0); u16(0x12, 0);
    u16(0x14, 1); u16(0x16, 100);
    assert.equal(p.loadPcm(0 + 1, bad), ERR.FORMAT);
    assert.equal(p.m._fm98_pmd_ppz_digest(0), empty, 'an empty bank is empty after a bad file');
    assert.equal(p.loadPcm(1, fixture('TESTPVI.PVI')), ERR.OK);
    const good = p.m._fm98_pmd_ppz_digest(0);
    assert.notEqual(good, empty);
    assert.equal(p.loadPcm(1, bad), ERR.FORMAT);
    assert.equal(p.m._fm98_pmd_ppz_digest(0), good, 'a good bank is what it was after a bad file');
    assert.equal(p.m._fm98_pmd_ppz_digest(1), empty, 'the other bank is untouched');
    assert.equal(p.m._fm98_pmd_ppz_digest(2), 0);
    assert.equal(p.state().pcmStatus[1], 3);
    p.m._fm98_pmd_unload();
    assert.equal(p.m._fm98_pmd_ppz_digest(0), 0);
  });

  it('takes no file once PCM has been made (the load writes into the chip\'s memory)', () => {
    p.load(adpcmSong());
    p.render(100);
    assert.equal(p.loadPcm(0, fixture('TESTPPC.PPC')), ERR.STATE);
  });
});

describe('the rhythm ROM', () => {
  // A ROM of ours for the test: nibbles that make a waveform (the real one is F4's).
  const rom = () => {
    const bytes = new Uint8Array(8192);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i & 16) ? 0x7f : 0xf7;
    return bytes;
  };

  it('has none to begin with, and the rhythm is silent; with one it sounds; taken away it is silent again', () => {
    assert.equal(p.m._fm98_has_rhythm_rom(), 0);
    const song = fixture('LOFI5.M2');
    const seconds = 20; // the first drum comes at 15.2 s
    p.load(song);
    const silent = p.renderSeconds(seconds);
    p.load(song);
    assert.equal(p.setRhythmRom(rom()), ERR.OK);
    assert.equal(p.m._fm98_has_rhythm_rom(), 1);
    const loud = p.renderSeconds(seconds);
    checkGolden('lofi5-20s-with-test-rom', sha(loud));
    assert.notEqual(sha(silent), sha(loud));
    assert.ok(peak(loud.subarray(15 * SAMPLE_RATE * 2)) > peak(silent.subarray(15 * SAMPLE_RATE * 2)));
    assert.ok(p.state().drums.some((d) => d.level > 0 || d.playing));
    assert.equal(p.setRhythmRom(new Uint8Array(0)), ERR.OK); // length 0: take it away
    assert.equal(p.m._fm98_has_rhythm_rom(), 0);
    assert.equal(p.m._fm98_set_rhythm_rom(0, 0), 0); // with no pointer too
    assert.equal(p.m._fm98_set_rhythm_rom(0, 8192), ERR.ARG);
    p.load(song);
    assert.equal(sha(p.renderSeconds(seconds)), sha(silent));
  });

  it('takes only 8192 bytes', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    assert.equal(p.setRhythmRom(new Uint8Array(8191)), ERR.SIZE);
    assert.equal(p.setRhythmRom(new Uint8Array(8193)), ERR.SIZE);
    assert.equal(p.m._fm98_has_rhythm_rom(), 0);
  });
});

describe('songs and calls the wrapper refuses', () => {
  it('refuses a song that is empty, too large, not PMD, or for the X68000 (a failed load leaves no song)', () => {
    assert.equal(p.m._fm98_pmd_load(0, 0), ERR.SIZE);
    assert.equal(p.load(new Uint8Array(0x10000)), ERR.SIZE);
    assert.equal(p.load(Uint8Array.of(2, 0, 0)), ERR.FORMAT); // the chip byte is 0 or 1
    const opm = tinySong();
    opm[0] = 1;
    assert.equal(p.load(opm), ERR.UNSUPPORTED);
    assert.equal(p.state(), ERR.STATE);
    assert.equal(p.load(Uint8Array.of(0, 0x18, 0)), ERR.FORMAT); // a header that stops short
    assert.equal(p.state(), ERR.STATE);
  });

  it('does not take an FMP file, a PLAY6 file or a sample bank for a PMD song', () => {
    for (const name of ['CC0-FMP.OZI', 'CC0-PLAY6.M86', 'TESTPPC.PPC', 'TESTPVI.PVI', 'TESTPZI.PZI']) {
      assert.equal(p.load(fixture(name)), ERR.FORMAT, name);
    }
  });

  it('refuses a song whose part points outside the file', () => {
    const song = tinySong();
    song[1] = 0xff; // part A at 0x..ff
    song[2] = 0xff;
    assert.equal(p.load(song), ERR.FORMAT);
    assert.equal(p.state(), ERR.STATE);
  });

  it('drops the song before it loads the next (a bad one after a good one leaves nothing)', () => {
    assert.equal(p.load(tinySong()), ERR.OK);
    assert.ok(p.state().playing);
    const bad = tinySong();
    bad[1] = 0xff;
    bad[2] = 0xff;
    assert.equal(p.load(bad), ERR.FORMAT);
    assert.equal(p.m._fm98_pmd_render(p.pcmPtr, 100), ERR.STATE);
  });

  it('answers ERR_STATE to every call about a song when there is none (and after unload)', () => {
    p.load(tinySong());
    p.m._fm98_pmd_unload();
    assert.equal(p.state(), ERR.STATE);
    assert.equal(p.m._fm98_pmd_render(p.pcmPtr, 100), ERR.STATE);
    assert.equal(p.skip(100), ERR.STATE);
    assert.equal(p.m._fm98_pmd_text(0, p.textPtr, 100), ERR.STATE);
    assert.equal(p.m._fm98_pmd_tone_count(), ERR.STATE);
    assert.equal(p.measure(1, 100), ERR.STATE);
    assert.equal(p.pcmName(0), ERR.STATE);
    assert.equal(p.m._fm98_pmd_pcm_status(0), ERR.STATE);
    assert.equal(p.loadPcm(0, fixture('TESTPPC.PPC')), ERR.STATE);
  });

  it('takes only pointers that lie inside the buffers it gave out', () => {
    const m = p.m;
    const outside = 16; // inside the module's memory, in nobody's buffer
    assert.equal(m._fm98_pmd_load(outside, 100), ERR.ARG);
    p.load(tinySong());
    assert.equal(m._fm98_pmd_render(outside, 100), ERR.ARG);
    assert.equal(m._fm98_pmd_render(p.pcmPtr, p.layout.renderMax), p.layout.renderMax); // all of the buffer: right
    assert.equal(m._fm98_pmd_render(p.pcmPtr + 4, p.layout.renderMax), ERR.ARG); // one frame past its end
    assert.equal(m._fm98_pmd_render(p.pcmPtr, 0), ERR.ARG);
    assert.equal(m._fm98_pmd_render(p.pcmPtr, p.layout.renderMax + 1), ERR.ARG);
    assert.equal(m._fm98_pmd_render(p.pcmPtr + 2, 100), ERR.ARG); // inside the buffer, not on a 4-byte boundary
    assert.equal(m._fm98_pmd_render(0, 100), ERR.ARG);
    assert.equal(m._fm98_pmd_state(outside, 704), ERR.ARG);
    assert.equal(m._fm98_pmd_state(p.statePtr, 703), ERR.ARG);
    assert.equal(m._fm98_pmd_state(p.statePtr + 4, 704), ERR.ARG); // the last word would be past the end
    assert.equal(m._fm98_pmd_state(p.statePtr + 1, 704), ERR.ARG); // not aligned
    assert.equal(m._fm98_pmd_text(0, outside, 100), ERR.ARG);
    assert.equal(m._fm98_pmd_text(0, p.textPtr, 0), ERR.ARG);
    assert.equal(m._fm98_pmd_text(0, p.textPtr + 1000, 100), ERR.ARG);
    assert.equal(m._fm98_pmd_text(256, p.textPtr, 100), ERR.ARG);
    assert.equal(m._fm98_pmd_pcm_name(0, outside, 16), ERR.ARG);
    assert.equal(m._fm98_pmd_pcm_name(0, p.scratch, 8), ERR.ARG);
    assert.equal(m._fm98_pmd_pcm_name(9, p.scratch, 16), ERR.ARG);
    assert.equal(m._fm98_pmd_tone(0, outside), ERR.ARG);
    assert.equal(m._fm98_pmd_tone(0, p.tonePtr + 4), ERR.ARG);
    assert.equal(m._fm98_tone_string(0, p.tonePtr, outside, 256), ERR.ARG);
    assert.equal(m._fm98_tone_string(0, p.tonePtr, p.scratch, 255), ERR.ARG);
    assert.equal(m._fm98_set_rhythm_rom(outside, 8192), ERR.ARG);
    const small = m._fm98_alloc(12);
    assert.equal(m._fm98_pmd_measure(1, 100, small + 4), ERR.ARG); // 16 bytes needed, 8 left
    assert.equal(m._fm98_pmd_measure(1, 100, small + 1), ERR.ARG);
    assert.equal(m._fm98_free(small), 0);
    // a song of 100 bytes in a buffer of 50
    const half = m._fm98_alloc(50);
    assert.equal(m._fm98_pmd_load(half, 100), ERR.ARG);
    assert.equal(m._fm98_free(half), 0);
  });

  it('holds the buffers it gave out to a total of 12 MiB, though a slot is free and each is under its own limit', () => {
    const m = p.m;
    const first = m._fm98_alloc(4 * 1024 * 1024);
    const second = m._fm98_alloc(4 * 1024 * 1024);
    assert.ok(first && second);
    // the client holds about 70 KB: a third of 4 MiB is past 12 MiB
    assert.equal(m._fm98_alloc(4 * 1024 * 1024), 0);
    const small = m._fm98_alloc(1024 * 1024);
    assert.ok(small, 'what fits is still given out');
    for (const b of [first, second, small]) assert.equal(m._fm98_free(b), 0);
  });

  it('keeps the numbers of the calls inside what they allow', () => {
    p.load(tinySong());
    assert.equal(p.skip(0), ERR.ARG);
    assert.equal(p.skip(p.layout.skipMax + 1), ERR.ARG);
    assert.equal(p.measure(0, 100), ERR.ARG);
    assert.equal(p.measure(256, 100), ERR.ARG);
    assert.equal(p.measure(1, 0), ERR.ARG);
    assert.equal(p.measure(1, p.layout.measureMaxTicks + 1), ERR.ARG);
    assert.equal(p.measure(1, 5).result, 2); // out of budget: it says so, with what had run
  });

  it('gives out buffers within its limits, takes back only its own, and refuses a double free', () => {
    const m = p.m;
    assert.equal(m._fm98_alloc(0), 0);
    assert.equal(m._fm98_alloc(p.layout.poolMax + 1), 0);
    const live = [];
    for (let i = 0; i < 12; i++) {
      const b = m._fm98_alloc(1024 * 1024);
      if (!b) break;
      live.push(b);
    }
    assert.ok(live.length < 12, 'the pool refused at some point');
    assert.equal(m._fm98_alloc(1024 * 1024), 0);
    assert.equal(m._fm98_free(live[0] + 1), ERR.ARG);
    assert.equal(m._fm98_free(12345), ERR.ARG);
    for (const b of live) assert.equal(m._fm98_free(b), 0);
    assert.equal(m._fm98_free(live[0]), ERR.ARG); // twice
    assert.ok(m._fm98_alloc(1024 * 1024)); // room again
  });
});

/** Runs a scenario of hostile-worker.mjs in a thread, and ends the thread when it takes too long. */
function inWorker(scenario, timeoutMs, extra = {}) {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./hostile-worker.mjs', import.meta.url), { workerData: { scenario, ...extra } });
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ ok: false, timedOut: true, error: `the driver did not give the thread back in ${timeoutMs} ms` });
    }, timeoutMs);
    worker.on('message', (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    worker.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, error: String(error) });
    });
  });
}

describe('songs that mean harm', () => {
  it('a song whose loop point is the end of the file (a real song cut after its loop mark) does not hold up the tick', async () => {
    // 35 bytes found by the damaged-songs test: a tiny song cut after its 0xf6. The part comes back to the end
    // of the data, which reads no byte: the budget has to count that too.
    const r = await inWorker('cutAfterLoopMark', 20000);
    assert.ok(r.ok, r.error);
    assert.ok(r.ms < 10000, `${r.ms.toFixed(0)} ms`);
  });

  it('a song that spends its whole budget on chip commands is cut for the work it does, soon, and each block is quick', async () => {
    const r = await inWorker('toneFlood', 60000);
    assert.ok(r.ok, r.error);
    const worst = Math.max(...r.blocks.map((b) => b.ms));
    console.log(`  tone flood: cut at block ${r.stalledAt} (4096 frames each), worst block ${worst.toFixed(0)} ms, ${r.total.toFixed(0)} ms in all; measure ${r.measureMs.toFixed(0)} ms (result ${r.measure.result})`);
    assert.ok(r.stalledAt !== null && r.stalledAt <= 8, `cut at block ${r.stalledAt}`);
    assert.ok(worst < 1000, `a block took ${worst.toFixed(0)} ms`);
    assert.equal(r.blocks[r.stalledAt].r, ERR.STALLED);
    assert.ok(r.stalledFlag, 'the state says so');
    assert.equal(r.after.render, ERR.STALLED);
    assert.equal(r.after.skip, ERR.STALLED);
    assert.equal(r.measure.result, 2); // the work limit of a measure
    assert.ok(r.measureMs < 5000, `${r.measureMs.toFixed(0)} ms`);
    assert.equal(r.reload, ERR.OK);
    assert.equal(r.again, 4096);
  });

  it('a part that jumps to itself, with no note between, does not hold up the tick', async () => {
    const r = await inWorker('selfJump', 20000);
    assert.ok(r.ok, r.error);
    assert.ok(r.ms < 10000, `${r.ms.toFixed(0)} ms`);
    assert.equal(r.playing, false); // cut: the part was ended for good
    assert.ok([0, 1, 2].includes(r.measureResult));
  });

  it('every part jumping to itself: the tick still comes back, and the PCM is silence', async () => {
    const r = await inWorker('allSelfJump', 20000);
    assert.ok(r.ok, r.error);
    assert.equal(r.peak, 0);
  });

  it('the budget is large: a song with hundreds of setup commands before its first note plays', () => {
    // the two songs we have ask for 116 command bytes in a tick at the most; the budget of a tick is 1024
    const many = [];
    for (let i = 0; i < 450; i++) many.push(...B.volume(100)); // 900 command bytes in one tick
    p.load(B.buildSong({
      parts: { A: [...B.tone(1), ...many, ...B.note(4, B.C, 24), ...B.end()] },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    }));
    p.render(2048);
    assert.equal(p.state().tracks[TRACK.FM1].key, 0x40);
  });

  it('the budget is a budget: a part that loads more than it in one tick is ended', () => {
    const many = [];
    for (let i = 0; i < 600; i++) many.push(...B.volume(100)); // 1200 command bytes
    p.load(B.buildSong({
      parts: { A: [...B.tone(1), ...many, ...B.note(4, B.C, 24), ...B.end()] },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    }));
    p.render(2048);
    const fm1 = p.state().tracks[TRACK.FM1];
    assert.equal(fm1.playing, false);
    assert.notEqual(fm1.key, 0x40);
  });

  it('a PPZ8 loop whose length is 0 in 32 bits (a PZI voice that wraps its addresses) ends the voice: the remainder by 0 trapped the module', async () => {
    // found by the structured fuzz of F3b (fm-music-viewer-f3b-2026-11-15.md): the song asks the PPZ8 for a loop from the voice of a PZI
    // whose start and length wrap 32 bits; ppz8_loop took a remainder by the 32 bits of the loop's length, which were 0
    const r = await inWorker('ppz8LoopOfNoLength', 30000);
    assert.ok(r.ok, r.error);
    assert.equal(r.loaded, ERR.OK);
    assert.equal(r.frames, 55467);
  });

  it('a song of the largest size, full of random bytes, loads or is refused, and plays without trouble', async () => {
    const r = await inWorker('randomFull', 60000);
    assert.ok(r.ok, r.error);
    for (const code of r.results) assert.ok(code === ERR.OK || code === ERR.FORMAT, `load ${code}`);
  });

  it('what a few hundred damaged copies of real songs do: every call comes back, with an answer or an error', async () => {
    const r = await inWorker('damaged', 180000);
    assert.ok(r.ok, r.error);
    console.log(`  damaged songs: ${r.loaded} loaded, ${r.refused} refused, ${r.ms.toFixed(0)} ms`);
    assert.deepEqual(r.odd, []);
    assert.ok(r.loaded > 30 && r.refused > 30);
  });
});

describe('memory', () => {
  it('stays small with the largest song, the largest PPC and two banks of 4 MiB held at once', () => {
    const rng = mulberry32(11);
    const song = new Uint8Array(65535);
    for (let i = 0; i < song.length; i++) song[i] = rng() & 255;
    song.set(tinySong().subarray(0, 0x40), 0);
    p.load(tinySong());
    const ppc = new Uint8Array(p.layout.ppcMax);
    ppc.set(fixture('TESTPPC.PPC'), 0);
    assert.equal(p.loadPcm(0, ppc), ERR.OK);
    // A PVI that decodes the whole of its 4 MiB: the voice table asks for the most it can (the loader stops at the data).
    const pvi = new Uint8Array(p.layout.bankMax);
    pvi.set(fixture('TESTPVI.PVI').subarray(0, 0x210), 0);
    pvi[0x10] = 0; pvi[0x11] = 0; pvi[0x12] = 0xff; pvi[0x13] = 0xff;
    assert.equal(p.loadPcm(1, pvi), ERR.OK);
    const pzi = new Uint8Array(p.layout.bankMax);
    pzi.set(fixture('TESTPZI.PZI'), 0);
    assert.equal(p.loadPcm(2, pzi), ERR.OK);
    p.renderSeconds(0.2);
    const bytes = p.m.HEAPU8.length;
    console.log(`  WASM memory with the worst case held: ${(bytes / 1048576).toFixed(1)} MiB`);
    assert.ok(bytes <= 64 * 1048576, `${bytes}`);
  });
});

function mulberry32(a) {
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}
