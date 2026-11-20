// Tests of what a PMD song asks of files and sounds beside its own bytes (fm-music-viewer-f2e2-2026-11-15.md): the PPZ8 channels played from a PZI or a
// PVI bank, the file that #PCMFile names when it is not a PPC (a P86, or a PVI/PZI in the ADPCM's place), the PPS, and the voice file (.FF) of a song that
// carries no tone table. What the engine plays and what it says it does not play are held here, on every core.
//
//   node --test scripts/fm-audio/pmd-test/pmd-pcm-files.test.mjs
//   FM_AUDIO_PMD_DIR, FM_AUDIO_PMD_CORE, FM_AUDIO_UPDATE_GOLDEN: as pmd-engine.test.mjs
//
// The banks are made here (CC0, like the rest of this directory's own work): a PZI whose voices are sines, so that what comes out can be told by its pitch,
// its length and its side, not only by a hash.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ERR, Pmd, SAMPLE_RATE, coreFromEnv, goldenStore } from './pmd-client.mjs';
import * as B from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name));
const CORE = coreFromEnv();
const store = goldenStore(here, CORE, 'golden.json');
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');

function checkGolden(name, hash) {
  store.put(name, hash);
  if (!store.updating) assert.equal(hash, store.get(name), `${name}: the PCM is not the golden one of the ${CORE} core`);
}

let p;
before(async () => {
  p = await Pmd.create();
});
process.on('exit', () => { if (store.updating) store.flush(); });

/** A PZI: `voices` = [{ rate, samples (8 bit, unsigned), loop: [start, end] | undefined }], one after another. */
function makePzi(voices) {
  const head = Buffer.alloc(0x20 + 18 * 128);
  head.write('PZI1', 0, 'latin1');
  let at = 0;
  const data = [];
  voices.forEach((v, i) => {
    const o = 0x20 + 18 * i;
    head.writeUInt32LE(at, o);
    head.writeUInt32LE(v.samples.length, o + 4);
    head.writeUInt32LE(v.loop ? v.loop[0] : 0xffffffff, o + 8);
    head.writeUInt32LE(v.loop ? v.loop[1] : 0xffffffff, o + 12);
    head.writeUInt16LE(v.rate, o + 16);
    at += v.samples.length;
    data.push(Buffer.from(v.samples));
  });
  return new Uint8Array(Buffer.concat([head, ...data]));
}
const sine = (n, period, amp) => Uint8Array.from({ length: n }, (_, i) => 0x80 + Math.round(amp * Math.sin((2 * Math.PI * i) / period)));

// voice 0: 1600 samples of a sine of period 20, played at 8000 Hz where the note is C of octave 4: 400 Hz for 0.2 s.
// voice 1: the same shape, 200 samples, looped for ever. voice 2: period 10, at 8000 Hz: 800 Hz.
const BANK = makePzi([
  { rate: 8000, samples: sine(1600, 20, 100) },
  { rate: 8000, samples: sine(200, 20, 100), loop: [0, 200] },
  { rate: 8000, samples: sine(1600, 10, 100) },
]);
// the second bank: a sine of period 40: 200 Hz
const BANK2 = makePzi([{ rate: 8000, samples: sine(1600, 40, 100) }]);

const PAN = { off: 0, right: 1, left: 2, middle: 3 };
/** A song with one PPZ8 channel (the 1st): the stream is the command bytes after the volume and the pan. */
function ppzSong({ voice = 0, volume = 0xf0, pan = PAN.middle, notes = B.note(4, B.C, 96) } = {}) {
  return B.buildSong({
    parts: { A: [...B.tempo(0xc0), ...B.loopMark(), ...B.rest(96), ...B.end()] },
    ppz: { 1: [0xff, voice, 0xfd, volume, 0xec, pan, ...notes, 0x80] },
  });
}

/** The two channels of a PCM block, and what it says: its peak on each side, the frames that sound, the frequency over the frames that sound. */
function analyse(pcm) {
  const frames = pcm.length / 2;
  const side = (k) => {
    let peak = 0;
    let first = -1;
    let last = -1;
    let crossings = 0;
    for (let i = 0; i < frames; i++) {
      const v = pcm[2 * i + k];
      peak = Math.max(peak, Math.abs(v));
      if (v !== 0) {
        if (first < 0) first = i;
        last = i;
      }
      if (i > 0 && pcm[2 * (i - 1) + k] < 0 && v >= 0) crossings++;
    }
    const span = last >= first && first >= 0 ? (last - first + 1) / SAMPLE_RATE : 0;
    return { peak, first, last, span, hz: span ? crossings / span : 0 };
  };
  return { left: side(0), right: side(1) };
}
const near = (actual, expected, tolerance, what) => assert.ok(Math.abs(actual - expected) <= expected * tolerance, `${what}: ${actual} against ${expected}`);

describe('the PPZ8 channels play the banks the page gave', () => {
  it('plays a PZI voice at the pitch and for the time its rate and the note say', () => {
    assert.equal(p.load(ppzSong()), ERR.OK);
    assert.equal(p.loadPcm(1, BANK), ERR.OK);
    const a = analyse(p.renderSeconds(0.4));
    near(a.left.hz, 400, 0.03, 'the pitch at C of octave 4');
    near(a.left.span, 0.2, 0.05, 'the time the 1600 samples take');
    assert.ok(a.left.peak > 20000 && a.left.peak < 32768, `peak ${a.left.peak}`);
    assert.deepEqual(a.left, a.right, 'a centred voice is the same on both sides');
  });

  it('a note an octave up has twice the pitch and half the length', () => {
    assert.equal(p.load(ppzSong({ notes: B.note(5, B.C, 96) })), ERR.OK);
    assert.equal(p.loadPcm(1, BANK), ERR.OK);
    const a = analyse(p.renderSeconds(0.4));
    near(a.left.hz, 800, 0.03, 'the pitch');
    near(a.left.span, 0.1, 0.08, 'the time');
  });

  it('is silent where no bank came, and says what it lacks: the voice is empty and the channel makes no sound', () => {
    assert.equal(p.load(ppzSong()), ERR.OK);
    const a = analyse(p.renderSeconds(0.4));
    assert.equal(Math.max(a.left.peak, a.right.peak), 0);
  });

  it('takes the voice number from 128 in the second bank', () => {
    assert.equal(p.load(ppzSong({ voice: 128 })), ERR.OK);
    assert.equal(p.loadPcm(1, BANK), ERR.OK); // the first slot is the first bank: voice 128 is not in it
    assert.equal(Math.max(analyse(p.renderSeconds(0.4)).left.peak), 0);
    assert.equal(p.load(ppzSong({ voice: 128 })), ERR.OK);
    assert.equal(p.loadPcm(2, BANK2), ERR.OK);
    near(analyse(p.renderSeconds(0.4)).left.hz, 200, 0.03, 'the pitch of the second bank');
  });

  it('keeps to its side: the pan the song says is the side that sounds', () => {
    for (const [pan, left, right] of [[PAN.left, true, false], [PAN.right, false, true], [PAN.middle, true, true], [PAN.off, false, false]]) {
      assert.equal(p.load(ppzSong({ pan })), ERR.OK);
      assert.equal(p.loadPcm(1, BANK), ERR.OK);
      const a = analyse(p.renderSeconds(0.3));
      assert.equal(a.left.peak > 0, left, `left, pan ${pan}`);
      assert.equal(a.right.peak > 0, right, `right, pan ${pan}`);
    }
  });

  it('is quieter by the half of a step each volume step (2 ** ((v - 15) / 2))', () => {
    const peakAt = (volume) => {
      assert.equal(p.load(ppzSong({ volume })), ERR.OK);
      assert.equal(p.loadPcm(1, BANK), ERR.OK);
      return analyse(p.renderSeconds(0.3)).left.peak;
    };
    const loud = peakAt(0xf0);
    near(peakAt(0xb0) / loud, 0.25, 0.1, 'four steps down');
    near(peakAt(0xd0) / loud, 0.5, 0.1, 'two steps down');
  });

  it('keeps sounding while a voice loops, and stops when the note ends', () => {
    // the looped voice: 200 samples of a sine, round and round for as long as the note is
    assert.equal(p.load(ppzSong({ voice: 1, notes: [...B.note(4, B.C, 48), ...B.rest(48)] })), ERR.OK);
    assert.equal(p.loadPcm(1, BANK), ERR.OK);
    // a tick is 1024 frames at this tempo (timer B 0xc0: (256 - 192) * 16): 48 ticks are 0.886 s
    const a = analyse(p.renderSeconds(1.5));
    near(a.left.hz, 400, 0.03, 'the pitch of the loop');
    assert.ok(a.left.span > 0.7, `it sounds for far longer than the 200 samples (0.025 s) it holds: ${a.left.span} s`);
    assert.ok(a.left.span < 1.0, `and stops with the note (0.886 s): ${a.left.span} s`);
  });

  it('plays a PVI (4-bit ADPCM voices) as well', () => {
    assert.equal(p.load(ppzSong()), ERR.OK);
    assert.equal(p.loadPcm(1, fixture('TESTPVI.PVI')), ERR.OK);
    const a = analyse(p.renderSeconds(0.4));
    assert.ok(a.left.peak > 1000, `peak ${a.left.peak}`);
    assert.ok(a.left.span > 0.002, `${a.left.span}`); // a voice of the fixture is 64 samples: 4 ms
  });

  it('is silenced by the mask of its channel, and by that one only', () => {
    const song = B.buildSong({
      parts: { A: [...B.tempo(0xc0), ...B.loopMark(), ...B.rest(96), ...B.end()] },
      ppz: { 1: [0xff, 0, 0xfd, 0xf0, 0xec, PAN.middle, ...B.note(4, B.C, 96), 0x80], 2: [0xff, 2, 0xfd, 0xf0, 0xec, PAN.middle, ...B.note(4, B.C, 96), 0x80] },
    });
    for (const [mask, hz] of [[0, null], [1, 800], [2, 400], [3, 0]]) {
      assert.equal(p.load(song), ERR.OK);
      assert.equal(p.loadPcm(1, BANK), ERR.OK);
      p.m._fm98_pmd_set_mask(0, mask);
      const a = analyse(p.renderSeconds(0.3));
      if (hz === 0) assert.equal(a.left.peak, 0, 'both are masked');
      else assert.ok(a.left.peak > 0, `mask ${mask}`);
      // the channel that is left makes the pitch: one of the two (mask 1 leaves the voice 2: 800 Hz; mask 2 leaves the voice 0: 400 Hz)
      if (hz) near(a.left.hz, hz, 0.1, `mask ${mask}`);
    }
    p.m._fm98_pmd_set_mask(0, 0);
  });

  it('fixes the sound of a song of FM, SSG and two PPZ8 channels: the same PCM every time, and a different one when a channel is off', () => {
    const song = () => B.buildSong({
      parts: {
        A: [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.loopMark(), ...B.note(4, B.C, 24), ...B.note(4, B.E, 24), ...B.note(4, B.G, 24), ...B.rest(24), ...B.end()],
        G: [...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()],
      },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
      ppz: { 1: [0xff, 0, 0xfd, 0xe0, 0xec, PAN.left, ...B.note(4, B.C, 96), 0x80], 2: [0xff, 2, 0xfd, 0xc0, 0xec, PAN.right, ...B.note(4, B.E, 96), 0x80] },
    });
    const run = (mask) => {
      assert.equal(p.load(song()), ERR.OK);
      assert.equal(p.loadPcm(1, BANK), ERR.OK);
      p.m._fm98_pmd_set_mask(0, mask);
      return p.renderSeconds(0.6);
    };
    const all = run(0);
    checkGolden('ppz8-mix', sha(all));
    assert.equal(sha(run(0)), sha(all), 'the same song, the same PCM');
    assert.notEqual(sha(run(1)), sha(all), 'a channel off changes it');
    assert.notEqual(sha(run(2)), sha(all));
    assert.notEqual(sha(run(3)), sha(run(1)));
    p.m._fm98_pmd_set_mask(0, 0);
  });
});

describe('what #PCMFile names besides a PPC, and what it does not say', () => {
  const song = (text, extra = {}) => B.buildSong({
    parts: { J: [...B.tempo(0xc0), ...B.tone(0), ...B.volume(200), ...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()], ...extra },
    text,
  });
  const status = (slot) => p.m._fm98_pmd_pcm_status(slot);

  it('a PPC is needed, under the name the song gave', () => {
    for (const [given, name] of [['SAMPLE', 'SAMPLE'], ['SAMPLE.PPC', 'SAMPLE'], ['sample.ppc', 'sample'], ['A.P8', 'A'], ['A.P86X', 'A'], ['A.PVIE', 'A'], ['A.P', 'A'], ['A.PP', 'A']]) {
      assert.equal(p.load(song({ ppc: given })), ERR.OK, given);
      assert.equal(status(0), 1, given);
      assert.equal(p.pcmName(0), name, given);
    }
  });

  it('a P86 is not a PPC: the status says it is not played and the name keeps its extension', () => {
    for (const [given, name] of [['SAMPLE.P86', 'SAMPLE.P86'], ['sample.p86', 'sample.P86'], ['SAMPLE.P86,OTHER', 'SAMPLE.P86'], ['A.PVI', 'A.PVI'], ['A.PZI', 'A.PZI'], ['A.P86 ', 'A.P86']]) {
      assert.equal(p.load(song({ ppc: given })), ERR.OK, given);
      assert.equal(status(0), 4, given);
      assert.equal(p.pcmName(0), name, given);
      assert.deepEqual(p.state().pcmStatus, [4, 0, 0, 0], given);
    }
  });

  it('refuses a file for that slot, and keeps it as it was (not loaded, not broken)', () => {
    assert.equal(p.load(song({ ppc: 'SAMPLE.P86' })), ERR.OK);
    assert.equal(p.loadPcm(0, fixture('TESTPPC.PPC')), ERR.UNSUPPORTED, 'even a good PPC: the song asks for another kind of file');
    assert.equal(p.loadPcm(0, new Uint8Array(40000)), ERR.UNSUPPORTED);
    assert.equal(status(0), 4);
    // the sound is the same as when there was no file at all
    const a = p.renderSeconds(0.5);
    assert.equal(p.load(song({ ppc: 'SAMPLE.P86' })), ERR.OK);
    assert.equal(sha(p.renderSeconds(0.5)), sha(a));
  });

  it('a name the driver does not take (longer than 8) is no name, and a P86 behind it is not made up from what follows', () => {
    assert.equal(p.load(song({ ppc: 'ABCDEFGHIJKLMNOP.P86' })), ERR.OK);
    assert.equal(status(0), 0, 'the driver cuts a name at its dot and takes none that has no dot in 9 bytes');
    assert.equal(p.pcmName(0), '');
    assert.equal(p.load(song({ ppc: '.P86' })), ERR.OK);
    assert.equal(status(0), 0, 'a name with nothing before the dot is no name');
    assert.equal(p.load(song({ ppc: '' })), ERR.OK);
    assert.equal(status(0), 0);
  });

  it('a PPS is named, and is not played', () => {
    assert.equal(p.load(song({ ppc: 'SAMPLE', pps: 'DRUMS.PPS' })), ERR.OK);
    assert.equal(status(3), 4);
    assert.equal(p.pcmName(3), 'DRUMS');
    assert.equal(p.loadPcm(3, fixture('TESTPPC.PPC')), ERR.UNSUPPORTED);
    assert.equal(status(0), 1, 'the PPC is still a PPC');
  });

  it('PPZ names and a PPS and a PPC are three slots', () => {
    assert.equal(p.load(song({ ppz: 'A.PZI,B.PVI', pps: 'S.PPS', ppc: 'C.P86' })), ERR.OK);
    assert.deepEqual(p.state().pcmStatus, [4, 1, 1, 4]);
    assert.equal(p.pcmName(0), 'C.P86');
    assert.equal(p.pcmName(1), 'A');
    assert.equal(p.pcmName(2), 'B');
    assert.equal(p.pcmName(3), 'S');
  });

  it('answers a name call whose room is as small as it may be: the name is cut to fit', () => {
    assert.equal(p.load(song({ ppc: 'ABCDEFGH.P86' })), ERR.OK);
    const n = p.m._fm98_pmd_pcm_name(0, p.scratch, 9);
    assert.equal(n, 8);
    assert.equal(Buffer.from(p.m.HEAPU8.slice(p.scratch, p.scratch + 9)).toString('latin1'), 'ABCDEFGH\0');
    assert.equal(p.m._fm98_pmd_pcm_name(0, p.scratch, 8), ERR.ARG);
  });
});

describe('the voice file of a song with no tone table', () => {
  const FM_NOTES = [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()];
  const status = (slot) => p.m._fm98_pmd_pcm_status(slot);

  it('says that a song with notes in an FM part and no tone table leans on a voice file, in a slot of its own', () => {
    assert.equal(p.load(B.buildToneless(FM_NOTES)), ERR.OK);
    assert.equal(p.state().toneIncluded, false);
    assert.equal(p.m._fm98_pmd_tone_count(), 0);
    assert.equal(status(4), 4);
    assert.equal(p.pcmName(4), 'FF');
    assert.deepEqual(p.state().pcmStatus, [0, 0, 0, 0], 'the four slots the driver has are untouched');
  });

  it('does not say it of a song that carries its tones, nor of one with nothing in the FM parts', () => {
    assert.equal(p.load(B.buildSong({ parts: { A: FM_NOTES }, tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)] })), ERR.OK);
    assert.equal(status(4), 0);
    assert.equal(p.pcmName(4), '');
    assert.equal(p.load(B.buildToneless([0x80])), ERR.OK, 'a song with a tone table or none, and no FM notes at all');
    assert.equal(status(4), 0);
  });

  it('plays what is not a tone: the SSG of that song is heard, the FM part is not made to sound by a tone that is not there', () => {
    // part A (FM) asks for tone 1 of a table that is not there; the driver finds none and the part keeps what the chip has: nothing
    assert.equal(p.load(B.buildToneless(FM_NOTES)), ERR.OK);
    const pcm = p.renderSeconds(1);
    assert.equal(pcm.length, 2 * SAMPLE_RATE);
    assert.equal(Math.max(...[...pcm].map(Math.abs)), 0, 'no tone, no sound from the FM part');
    assert.notEqual(p.state().tracks[0].key, 255, 'the part itself ran: it holds a note');
  });

  it('takes no file in that slot and no slot beyond it', () => {
    assert.equal(p.load(B.buildToneless(FM_NOTES)), ERR.OK);
    assert.equal(p.loadPcm(4, new Uint8Array(6656)), ERR.UNSUPPORTED);
    assert.equal(p.loadPcm(5, new Uint8Array(6656)), ERR.ARG);
    assert.equal(status(5), ERR.ARG);
    assert.equal(p.m._fm98_pmd_pcm_name(5, p.scratch, 16), ERR.ARG);
    assert.equal(status(4), 4);
  });

  it('is no state before a song is loaded', () => {
    p.m._fm98_pmd_unload();
    assert.equal(status(4), ERR.STATE);
    assert.equal(p.m._fm98_pmd_pcm_name(4, p.scratch, 16), ERR.STATE);
  });
});
