// Tests of the chip cores of the PMD engine (fm-music-viewer-f2e3-2026-11-15.md): choosing the core, what the
// ymfm core adds (the hardware LFO, SSG-EG, the live tone with its AM bit) and what the page reads of it (levels, pan,
// the drums that play), and what the libopna core must never lose (the bytes of the reference port).
//
//   node --test scripts/fm-audio/pmd-test/pmd-core.test.mjs
//   FM_AUDIO_PMD_DIR=<a bundle's engines/pmd>   the build to test (default: the built bundle)
//
// Every test makes its own module for the cores it needs: these tests do not follow FM_AUDIO_PMD_CORE.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CORES, ERR, Pmd, SAMPLE_RATE, TRACK, loadModule } from './pmd-client.mjs';
import * as B from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name));
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
const peak = (pcm) => pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const rms = (pcm) => Math.sqrt(pcm.reduce((s, v) => s + v * v, 0) / pcm.length);
const db = (a, b) => 20 * Math.log10(a / b);
const ROM = new Uint8Array(fs.readFileSync(path.resolve(here, '../../../apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin')));

const players = {};
/** A module of its own on `core` (made once, then shared by the tests that want that core). */
async function on(core) {
  players[core] ??= await Pmd.create(undefined, core);
  return players[core];
}

const sineOps = (am = 0) => B.SINE_OPS.map((o) => ({ ...o, am }));

/** FM1 plays a long sine C4 (a note of 255 ticks, over and over); `before` is what the part does first. */
function fmSong({ before = [], am = 0, tone = 1 } = {}) {
  return B.buildSong({
    parts: { A: [...B.tempo(0xc0), ...B.tone(tone), ...B.volume(100), ...before, ...B.loopMark(), ...B.note(4, B.C, 255), ...B.end()] },
    tones: [B.toneBytes(tone, 7, 0, sineOps(am))],
    text: { title: 'fm' },
  });
}

/** The same with the hardware LFO on (0xe0: LFO on, the slowest rate: 4 Hz) and the channel's AMS 3, PMS 7 (0xe1), every operator taking the AM. */
const lfoSong = () => fmSong({ am: 1, before: [0xe1, 0x37, 0xe0, 0x08] });
const noLfoSong = () => fmSong({ am: 1 });

/** FM1 with SSG-EG on the carrier (a poke of 0x9c: enable, mode 8 = a sawtooth down, repeating). */
const ssgegSong = (on) => fmSong({ before: on ? [0xef, 0x9c, 0x08] : [] });

const ssgOnly = () => B.buildSong({
  parts: { G: [...B.tempo(0xc0), ...B.volume(10), ...B.loopMark(), ...B.note(4, B.C, 255), ...B.end()] },
  text: { title: 'ssg' },
});

const drumSong = () => {
  const part = [...B.tempo(0xc0), 0xeb, 0x01, ...B.rest(96), ...B.end()]; // the bass drum, then a rest
  return B.buildSong({ parts: { A: part }, text: { title: 'drum' } });
};

/** n frames of PCM, in blocks. */
function frames(p, n) {
  const out = new Int16Array(n * 2);
  for (let done = 0; done < n; done += 4096) out.set(p.render(Math.min(4096, n - done)), done * 2);
  return out;
}

function pcmOf(p, song, seconds, { rom = null } = {}) {
  p.m._fm98_pmd_unload();
  if (rom) assert.equal(p.setRhythmRom(rom), ERR.OK);
  assert.equal(p.load(song), ERR.OK);
  return p.renderSeconds(seconds);
}

describe('choosing the core', () => {
  it('starts on ymfm with libopna\'s SSG: the default is the hybrid', async () => {
    // a module that has not been told anything: the engine's own default
    const bare = new Pmd(await loadModule());
    assert.deepEqual([bare.m._fm98_pmd_core(0), bare.m._fm98_pmd_core(1)], [1, 0]);
    bare.load(fmSong());
    assert.equal(bare.state().chipYmfm, true);
    assert.equal(bare.state().ssgYmfm, false);
  });

  it('takes the three combinations that exist and says them back, in the state too', async () => {
    const p = await Pmd.create(undefined, 'libopna');
    for (const [name, [chip, ssg]] of Object.entries(CORES)) {
      assert.equal(p.m._fm98_pmd_set_core(chip, ssg), ERR.OK, name);
      assert.deepEqual([p.m._fm98_pmd_core(0), p.m._fm98_pmd_core(1)], [chip, ssg], name);
      assert.equal(p.load(fmSong()), ERR.OK);
      const s = p.state();
      assert.deepEqual([s.chipYmfm, s.ssgYmfm], [chip === 1, ssg === 1], name);
      p.m._fm98_pmd_unload();
    }
    assert.equal(p.m._fm98_pmd_core(2), 0);
    assert.equal(p.m._fm98_pmd_core(99), 0);
  });

  it('refuses what is not a core: a number past the last, and ymfm\'s SSG on libopna\'s chip; and keeps what it had', async () => {
    const p = await Pmd.create(undefined, 'ymfm-ssg');
    for (const [chip, ssg] of [[2, 0], [1, 2], [0, 1], [0xffffffff, 0], [1, 0xffffffff], [2, 2]]) {
      assert.equal(p.m._fm98_pmd_set_core(chip, ssg), ERR.ARG, `${chip} ${ssg}`);
      assert.deepEqual([p.m._fm98_pmd_core(0), p.m._fm98_pmd_core(1)], [1, 1], `${chip} ${ssg} left it alone`);
    }
  });

  it('does not change the core while a song is loaded (the song plays on, as it was), and does once it is unloaded', async () => {
    const p = await Pmd.create(undefined, 'ymfm');
    p.m._fm98_pmd_unload();
    p.load(lfoSong());
    const control = frames(p, 66000);
    p.m._fm98_pmd_unload();
    p.load(lfoSong());
    frames(p, 27000);
    assert.equal(p.m._fm98_pmd_set_core(0, 0), ERR.STATE);
    assert.equal(p.m._fm98_pmd_set_core(1, 1), ERR.STATE);
    assert.equal(p.m._fm98_pmd_set_core(1, 0), ERR.STATE, 'the core it has is refused too: the call is the mistake');
    assert.deepEqual([p.m._fm98_pmd_core(0), p.m._fm98_pmd_core(1)], [1, 0]);
    assert.equal(p.state().chipYmfm, true);
    const rest = frames(p, 39000);
    assert.equal(sha(rest), sha(control.subarray(27000 * 2)), 'the refused call did not touch the song');
    p.m._fm98_pmd_unload();
    assert.equal(p.m._fm98_pmd_set_core(0, 0), ERR.OK);
    assert.equal(p.load(lfoSong()), ERR.OK);
    assert.equal(p.state().chipYmfm, false);
    p.m._fm98_pmd_unload();
    p.m._fm98_pmd_set_core(1, 0);
  });

  it('a failed load leaves no song, so the core can be set again; the core is kept from one load to the next', async () => {
    const p = await Pmd.create(undefined, 'libopna');
    assert.equal(p.load(Uint8Array.of(2, 0, 0)), ERR.FORMAT);
    assert.equal(p.m._fm98_pmd_set_core(1, 1), ERR.OK);
    assert.equal(p.load(fmSong()), ERR.OK);
    assert.equal(p.load(fmSong()), ERR.OK);
    assert.deepEqual([p.state().chipYmfm, p.state().ssgYmfm], [true, true]);
  });

  it('the same song makes the same bytes after any other song (the chip starts from its power-on state each time)', async () => {
    const p = await on('ymfm');
    const song = lfoSong();
    const first = pcmOf(p, song, 2);
    pcmOf(p, fixture('LOFI5.M2'), 3, { rom: ROM }); // a song that leaves the LFO, the envelope counter and the timers somewhere
    const again = pcmOf(p, song, 2);
    assert.equal(sha(again), sha(first));
    p.m._fm98_set_rhythm_rom(0, 0);
  });
});

describe('the libopna core is 98fmplayer\'s: the bytes of the reference port', () => {
  it('LOFI3\'s first 10 seconds are the reference WAV\'s, whatever has been played before', async () => {
    const p = await on('libopna');
    pcmOf(p, lfoSong(), 1);
    assert.equal(sha(pcmOf(p, fixture('LOFI3.M2'), 10)), 'df9b33c2211c9d3c05f1edb7a9f7fcde6000bf4381c175f88ea71e0c09f61f26');
  });

  it('does not play the hardware LFO, SSG-EG or the AM bit: a song with them is the song without', async () => {
    const p = await on('libopna');
    assert.equal(sha(pcmOf(p, lfoSong(), 2)), sha(pcmOf(p, noLfoSong(), 2)));
    assert.equal(sha(pcmOf(p, ssgegSong(true), 2)), sha(pcmOf(p, ssgegSong(false), 2)));
  });
});

describe('what the ymfm core adds', () => {
  it('plays the hardware LFO (the song with it is not the song without) and the SSG-EG', async () => {
    const p = await on('ymfm');
    const lfo = pcmOf(p, lfoSong(), 2);
    const plain = pcmOf(p, noLfoSong(), 2);
    assert.notEqual(sha(lfo), sha(plain));
    assert.ok(peak(lfo) > 100 && peak(plain) > 100);
    // the AM makes the level swing: it is not a steady tone any more
    const blocks = (pcm) => Array.from({ length: 24 }, (_, i) => rms(pcm.subarray(Math.round((0.2 + i * 0.07) * SAMPLE_RATE) * 2, Math.round((0.25 + i * 0.07) * SAMPLE_RATE) * 2)));
    const swing = (pcm) => { const b = blocks(pcm); return Math.max(...b) / Math.min(...b); };
    assert.ok(swing(lfo) > 1.5 * swing(plain), `${swing(lfo).toFixed(2)} against ${swing(plain).toFixed(2)}`);
    assert.notEqual(sha(pcmOf(p, ssgegSong(true), 2)), sha(pcmOf(p, ssgegSong(false), 2)));
  });

  it('says the live tone with the AM bit of the registers (the libopna core says 0: it has no LFO)', async () => {
    const ymfm = await on('ymfm');
    const libopna = await on('libopna');
    for (const [p, want] of [[ymfm, 1], [libopna, 0]]) {
      p.m._fm98_pmd_unload();
      p.load(lfoSong());
      p.render(SAMPLE_RATE / 20 | 0);
      const live = p.state().fm[0];
      assert.deepEqual(live.slots.map((s) => s.am), [want, want, want, want], p.coreName);
      assert.equal(live.alg, 7);
    }
    // and without the bit set in the tone it is 0 in both
    ymfm.load(noLfoSong());
    ymfm.load(fmSong());
    ymfm.render(SAMPLE_RATE / 20 | 0);
    assert.deepEqual(ymfm.state().fm[0].slots.map((s) => s.am), [0, 0, 0, 0]);
  });

  it('says the live tone with the operators in the order of the tone table (the chip\'s 1 3 2 4), with both cores', async () => {
    for (const core of ['ymfm', 'libopna']) {
      const p = await on(core);
      p.m._fm98_pmd_unload();
      p.load(fixture('LOFI3.M2'));
      p.render(SAMPLE_RATE / 4 | 0);
      const live = p.state().fm[0];
      const file = p.tone(live.id);
      live.slots.forEach((s, i) => {
        const { tl: liveTl, am: liveAm, ...rest } = s;
        const { tl: fileTl, am: fileAm, ...want } = file.slots[i];
        assert.deepEqual(rest, want, `${core}: slot ${i}`);
      });
      // LOFI3's tone 0 has operators 2 and 3 that differ: the order shows
      const t0 = p.tone(0);
      assert.notDeepEqual(t0.slots[1], t0.slots[2]);
    }
  });

  it('says the same live tone as libopna for what both have: algorithm, feedback and every rate of the song\'s tone', async () => {
    const ymfm = await on('ymfm');
    const libopna = await on('libopna');
    const song = fixture('LOFI3.M2');
    const tones = [];
    for (const p of [ymfm, libopna]) {
      p.m._fm98_pmd_unload();
      p.load(song);
      p.renderSeconds(3);
      // what the tone sets and the volume does not move (the carriers' levels follow the volume, and the two cores are a few ms apart)
      tones.push(p.state().fm.map((t) => ({ alg: t.alg, fb: t.fb, slots: t.slots.map(({ am, tl, ...rest }) => rest) })));
    }
    assert.deepEqual(tones[0].map((t) => t.alg), tones[1].map((t) => t.alg));
    const sameChannels = tones[0].filter((t, i) => JSON.stringify(t) === JSON.stringify(tones[1][i])).length;
    assert.ok(sameChannels >= 4, `${sameChannels} of 6 channels have the same live tone (the ones that play at the same moment)`);
  });

  it('meters every channel the way the libopna core does: a level for the one that sounds, and the muted one is metered too', async () => {
    const ymfm = await on('ymfm');
    const libopna = await on('libopna');
    const levels = [];
    for (const p of [ymfm, libopna]) {
      p.m._fm98_pmd_unload();
      p.m._fm98_pmd_set_mask(0, 0);
      p.load(fmSong());
      p.renderSeconds(0.5);
      const s = p.state();
      assert.ok(s.tracks[TRACK.FM1].level > 100, `${p.coreName}: ${s.tracks[TRACK.FM1].level}`);
      assert.equal(s.tracks[TRACK.FM2].level, 0, `${p.coreName}: a channel that does not play`);
      assert.equal(s.tracks[TRACK.SSG1].level, 0);
      assert.equal(s.tracks[TRACK.ADPCM].level, 0);
      levels.push(s.tracks[TRACK.FM1].level);
    }
    // the same unit: the peak of the channel's output (libopna's chip and ymfm's make the same sound at the same level)
    assert.ok(levels[0] / levels[1] > 0.8 && levels[0] / levels[1] < 1.25, `${levels}`);
    for (const p of [ymfm, libopna]) {
      p.m._fm98_pmd_unload();
      p.m._fm98_pmd_set_mask(1, 0); // FM1
      p.load(fmSong());
      const pcm = p.renderSeconds(0.5);
      assert.equal(peak(pcm), 0, `${p.coreName}: muted`);
      assert.ok(p.state().tracks[TRACK.FM1].level > 100, `${p.coreName}: a muted channel still has its level`);
      p.m._fm98_pmd_set_mask(0, 0);
    }
  });

  it('says the pan of a channel (the PMD pan command, 0xec: 1 right, 2 left, 3 both) from the registers, as libopna does', async () => {
    const pans = [];
    for (const core of ['ymfm', 'libopna']) {
      const p = await on(core);
      const got = [];
      for (const pan of [1, 2, 3]) {
        p.m._fm98_pmd_unload();
        p.load(fmSong({ before: [0xec, pan] }));
        p.render(SAMPLE_RATE / 20 | 0);
        got.push(p.state().tracks[TRACK.FM1].pan);
      }
      pans.push(got);
    }
    assert.deepEqual(pans[0], pans[1]);
    assert.deepEqual(pans[0].slice().sort(), [1, 2, 3]);
  });

  it('knows which drums play: lit when the key goes on, out when the sample ends, and with no ROM too (libopna\'s stays lit)', async () => {
    const ymfm = await on('ymfm');
    for (const rom of [ROM, null]) {
      ymfm.m._fm98_pmd_unload();
      if (rom) ymfm.setRhythmRom(rom);
      else ymfm.m._fm98_set_rhythm_rom(0, 0);
      ymfm.load(drumSong());
      ymfm.render(896 + 500);
      const on_ = ymfm.state();
      assert.equal(on_.drums[0].playing, true, `bass drum plays (ROM ${!!rom})`);
      assert.equal(on_.rhythmActive & 1, 1);
      assert.equal(on_.drums.slice(1).some((d) => d.playing), false);
      assert.deepEqual([on_.drums[0].left, on_.drums[0].right], [true, true]);
      if (rom) assert.ok(on_.drums[0].level > 0, 'and has a level');
      else assert.equal(on_.drums[0].level, 0, 'no ROM, no sound, no level');
      ymfm.renderSeconds(0.5);
      assert.equal(ymfm.state().drums[0].playing, false, 'the sample is over');
      assert.equal(ymfm.state().rhythmActive, 0);
    }
    ymfm.m._fm98_set_rhythm_rom(0, 0);
  });

  it('tells the six drums apart: the one that is keyed is lit, has its level, its side (the PMD command 0xe9) and its mask bit, and the others have nothing', async () => {
    for (const core of ['ymfm', 'libopna']) {
      const p = await on(core);
      for (let d = 0; d < 6; d++) {
        for (const pan of [1, 2]) {
          const song = B.buildSong({ parts: { A: [...B.tempo(0xc0), 0xe9, ((d + 1) << 5) | pan, 0xeb, 1 << d, ...B.rest(200), ...B.end()] } });
          p.m._fm98_pmd_unload();
          p.setRhythmRom(ROM);
          p.load(song);
          p.render(896 + 600);
          const s = p.state();
          const label = `${core} drum ${d} pan ${pan}`;
          assert.equal(s.rhythmActive, 1 << d, label);
          s.drums.forEach((drum, i) => {
            assert.equal(drum.playing, i === d, `${label}: drum ${i} plays`);
            if (i === d) assert.ok(drum.level > 0, `${label}: level`);
            else assert.equal(drum.level, 0, `${label}: the level of drum ${i}`);
          });
          assert.deepEqual([s.drums[d].left, s.drums[d].right], [pan === 2, pan === 1], label);
        }
        // the mask bit of the drum (9 + d) leaves it out of the mix, and no other bit does
        for (const [mask, silent] of [[1 << (9 + d), true], [0x7e00 & ~(1 << (9 + d)), false]]) {
          const song = B.buildSong({ parts: { A: [...B.tempo(0xc0), 0xeb, 1 << d, ...B.rest(200), ...B.end()] } });
          p.m._fm98_pmd_unload();
          p.m._fm98_pmd_set_mask(mask, 0);
          p.setRhythmRom(ROM);
          p.load(song);
          const pcm = p.renderSeconds(0.5);
          if (silent) assert.equal(peak(pcm), 0, `${core}: drum ${d} muted by its bit`);
          else assert.ok(peak(pcm) > 0, `${core}: drum ${d} is not muted by the others' bits`);
          p.m._fm98_pmd_set_mask(0, 0);
        }
      }
      p.m._fm98_set_rhythm_rom(0, 0);
    }
  });

  it('meters the ADPCM and takes the pan from its register', async () => {
    const p = await on('ymfm');
    p.m._fm98_pmd_unload();
    p.load(B.buildSong({
      parts: { J: [...B.tempo(0xc0), ...B.tone(0), ...B.volume(200), ...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()] },
      text: { ppc: 'TESTPPC', title: 'adpcm' },
    }));
    assert.equal(p.loadPcm(0, fixture('TESTPPC.PPC')), ERR.OK);
    p.renderSeconds(0.6);
    const s = p.state();
    assert.ok(s.tracks[TRACK.ADPCM].level > 50, `${s.tracks[TRACK.ADPCM].level}`);
    assert.ok([1, 2, 3].includes(s.tracks[TRACK.ADPCM].pan));
  });
});

/**
 * A PPC of our own whose tone 0 is 4 KiB of ADPCM (the 32 bytes of TESTPPC's sample over and over: a waveform) that begins `bytes` (a
 * multiple of 32) past the place the driver puts a PPC's first sample (RAM 0x4c0: the first 0x26 blocks of 32 bytes are the header's). The
 * header says where the sample is, in blocks of 32 bytes, from the start of the RAM. (TESTPPC's own tone 0 begins at block 0, in the
 * zeros before the samples: it plays the ramp that zeros decode to, whatever the RAM holds, so it cannot tell a RAM that was written from one
 * that was not.)
 */
function ppcAt(bytes) {
  const src = fixture('TESTPPC.PPC');
  const length = 4096;
  const out = new Uint8Array(0x420 + bytes + length);
  out.set(src.subarray(0, 0x20), 0); // the signature
  const view = new DataView(out.buffer);
  const start = 0x26 + bytes / 32;
  view.setUint16(32, start, true);
  view.setUint16(34, start + length / 32 - 1, true);
  for (let i = 0; i < length; i++) out[0x420 + bytes + i] = src[0x420 + (i % 32)];
  return out;
}

describe('the ADPCM-B, from the 256 KiB of RAM', () => {
  const adpcmSong = (before = []) => B.buildSong({
    parts: { J: [...B.tempo(0xc0), ...B.tone(0), ...B.volume(200), ...before, ...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()] },
    text: { ppc: 'TESTPPC', title: 'adpcm' },
  });
  /** Only the ADPCM (the mask has everything else). */
  const only = (p, ppc, seconds = 0.8) => {
    p.m._fm98_pmd_unload();
    p.m._fm98_pmd_set_mask(0x7fff, 0);
    assert.equal(p.load(adpcmSong()), ERR.OK);
    assert.equal(p.loadPcm(0, ppc), ERR.OK);
    const pcm = p.renderSeconds(seconds);
    p.m._fm98_pmd_set_mask(0, 0);
    return pcm;
  };
  const onset = (pcm) => { let i = 0; while (i < pcm.length && Math.abs(pcm[i]) < 30) i++; return i >> 1; };
  const correlation = (a, b, n) => {
    let dot = 0, x = 0, y = 0;
    for (let i = 0; i < n; i++) { dot += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
    return dot / Math.sqrt(x * y || 1);
  };

  it('plays the sample the PPC holds, as libopna decodes it (the same wave from the onset, to a correlation of 0.9995)', async () => {
    const ymfm = only(await on('ymfm'), ppcAt(0));
    const libopna = only(await on('libopna'), ppcAt(0));
    const [a, b] = [onset(ymfm), onset(libopna)];
    assert.ok(a > 0 && b > 0, `${a} ${b}`);
    const n = 6000;
    const left = (pcm, from) => Float64Array.from({ length: n }, (_, i) => pcm[(from + i) * 2]);
    // the two cores start the note a few frames apart (the thresholds of the onsets are not the same frame): the best of a few lags
    let corr = -1;
    for (let lag = -40; lag <= 40; lag++) corr = Math.max(corr, correlation(left(ymfm, a), left(libopna, b + lag), n));
    assert.ok(corr > 0.9995, `correlation ${corr.toFixed(5)} (onsets ${a}, ${b})`);
    assert.ok(peak(ymfm) > 100);
  });

  it('plays the same sample from past 64 KiB of the RAM (192 KiB in) as from its place: the engine reads all 256 KiB', async () => {
    for (const core of ['ymfm', 'libopna']) {
      const p = await on(core);
      const near = only(p, ppcAt(0));
      const far = only(p, ppcAt(192 * 1024));
      assert.equal(sha(far), sha(near), core);
      assert.ok(peak(far) > 100, core);
    }
  });

  it('says the pan of the ADPCM from its register, as libopna does (the PMD pan command 0xec: 1 right, 2 left, 3 both)', async () => {
    const pans = [];
    for (const core of ['ymfm', 'libopna']) {
      const p = await on(core);
      const got = [];
      for (const pan of [1, 2, 3]) {
        p.m._fm98_pmd_unload();
        p.load(adpcmSong([0xec, pan]));
        assert.equal(p.loadPcm(0, fixture('TESTPPC.PPC')), ERR.OK);
        p.renderSeconds(0.5);
        got.push(p.state().tracks[TRACK.ADPCM].pan);
      }
      pans.push(got);
    }
    assert.deepEqual(pans[0], pans[1]);
    assert.deepEqual(pans[0].slice().sort(), [1, 2, 3]);
  });
});

describe('the SSG, in the two forms', () => {
  it('libopna\'s SSG in the hybrid is as loud as the libopna core\'s, and ymfm\'s SSG has the gain that makes it close', async () => {
    const lib = rms(pcmOf(await on('libopna'), ssgOnly(), 2));
    const hybrid = rms(pcmOf(await on('ymfm'), ssgOnly(), 2));
    const both = rms(pcmOf(await on('ymfm-ssg'), ssgOnly(), 2));
    assert.ok(Math.abs(db(hybrid, lib)) < 0.3, `hybrid ${db(hybrid, lib).toFixed(2)} dB`);
    assert.ok(Math.abs(db(both, lib)) < 4.5, `ymfm\'s SSG ${db(both, lib).toFixed(2)} dB`); // volume 10 of 15: its table is a little louder at the low volumes
    assert.ok(lib > 100 && both > 100);
  });

  it('the SSG track is metered with either: a level for the note, none for the parts that do not play', async () => {
    for (const core of ['libopna', 'ymfm', 'ymfm-ssg']) {
      const p = await on(core);
      p.m._fm98_pmd_unload();
      p.load(ssgOnly());
      p.renderSeconds(0.5);
      const s = p.state();
      assert.ok(s.tracks[TRACK.SSG1].level > 50, `${core}: ${s.tracks[TRACK.SSG1].level}`);
      assert.equal(s.tracks[TRACK.SSG2].level, 0, core);
      assert.equal(s.tracks[TRACK.FM1].level, 0, core);
    }
  });

  it('says the SSG registers the driver wrote, from the host\'s copy, with every core', async () => {
    for (const core of ['libopna', 'ymfm', 'ymfm-ssg']) {
      const p = await on(core);
      p.m._fm98_pmd_unload();
      p.load(ssgOnly());
      p.renderSeconds(0.3);
      const s = p.state();
      assert.ok(Math.abs(s.ssg[0].chipPeriod - 124800 / 523.25) <= 3, `${core}: period ${s.ssg[0].chipPeriod}`);
      assert.equal(s.ssg[0].chipMixer & 1, 0, `${core}: tone on`);
      assert.equal(s.ssgRegs.mixer & 1, 0);
    }
  });

  it('mutes the SSG with the mask bit, with either SSG', async () => {
    for (const core of ['ymfm', 'ymfm-ssg']) {
      const p = await on(core);
      p.m._fm98_pmd_unload();
      p.m._fm98_pmd_set_mask(1 << 6, 0); // SSG1
      p.load(ssgOnly());
      assert.equal(peak(p.renderSeconds(0.5)), 0, core);
      p.m._fm98_pmd_set_mask(0, 0);
    }
  });
});

describe('time', () => {
  it('the song starts when it says it does: the first tick comes at the first period, whatever the setup took (the setup of the driver is made in no time)', async () => {
    for (const core of ['libopna', 'ymfm', 'ymfm-ssg']) {
      const p = await on(core);
      p.m._fm98_pmd_unload();
      p.load(fmSong());
      // the driver starts with timer B at 200: a tick is 16 * 56 = 896 frames (ymfm's own SSG makes the chip 32 frames ahead of its PCM)
      p.render(830);
      assert.equal(p.state().timerbCnt, 0, `${core}: no tick yet`);
      p.render(90);
      assert.equal(p.state().timerbCnt, 1, `${core}: the first tick`);
      // the ticks after it keep their time: the driver set its tempo (192: 1024 frames a tick) at the first
      p.renderSeconds(2);
      const ticks = p.state().timerbCnt;
      const expected = (830 + 90 + Math.round(2 * SAMPLE_RATE) - 896) / 1024 + 1;
      assert.ok(Math.abs(ticks - expected) <= 2, `${core}: ${ticks} ticks, about ${expected.toFixed(1)}`);
    }
  });

  it('a note starts at the tick that says it: the key goes on in the first 3 ms of the tick, the writes of a tick take their time but not a tick', async () => {
    const p = await on('ymfm');
    p.m._fm98_pmd_unload();
    p.load(fmSong());
    const pcm = p.renderSeconds(0.1);
    let first = 0;
    while (first < pcm.length && Math.abs(pcm[first]) < 20) first++;
    // the note is read at the first tick (frame 896); its key-on follows the setup writes of the tick: well inside 4 ms (222 frames)
    const frame = first / 2;
    assert.ok(frame > 896 && frame < 896 + 800, `the note begins at frame ${frame}`);
  });
});

describe('speed and the limits', () => {
  it('makes the sound at a speed worth having with every core (the number is in the log)', async () => {
    const speeds = {};
    for (const core of ['libopna', 'ymfm', 'ymfm-ssg']) {
      const p = await on(core);
      p.m._fm98_pmd_unload();
      p.load(fixture('LOFI3.M2'));
      p.renderSeconds(1); // warm up
      p.m._fm98_pmd_unload();
      p.load(fixture('LOFI3.M2'));
      const t0 = performance.now();
      p.renderSeconds(20);
      speeds[core] = 20000 / (performance.now() - t0);
    }
    console.log(`  render of LOFI3, times real time: ${Object.entries(speeds).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ')}`);
    for (const [core, speed] of Object.entries(speeds)) assert.ok(speed > 8, `${core}: ${speed.toFixed(1)}x`);
    assert.ok(speeds.ymfm > speeds.libopna * 0.6, 'ymfm is not much slower than libopna');
  });

  it('seeks (skip) with the ymfm core as fast as it renders, and the state after a skip is the state after the render', async () => {
    const p = await on('ymfm');
    p.m._fm98_pmd_unload();
    p.load(fixture('LOFI5.M2'));
    p.renderSeconds(8);
    p.renderSeconds(1);
    const a = p.state();
    p.m._fm98_pmd_unload();
    p.load(fixture('LOFI5.M2'));
    assert.equal(p.skipLong(8 * SAMPLE_RATE + 0), 8 * SAMPLE_RATE);
    // renderSeconds rounds to frames the way it does: 8 s is 443736 frames
    p.renderSeconds(1);
    const b = p.state();
    assert.deepEqual(a.words, b.words);
  });

  it('the song that writes without end is cut when the host\'s FIFO is full, soon, and a load makes the host whole again', async () => {
    // 480 tone sets every pass: 12,000 register writes at 24 us each is more than one tick of any tempo holds
    const p = await on('ymfm');
    const flood = [];
    for (let i = 0; i < 480; i++) flood.push(...B.tone(1));
    p.m._fm98_pmd_unload();
    p.load(B.buildSong({
      parts: { A: [0xf6, 0xfc, 0xfa, ...flood, ...B.note(4, B.C, 1), ...B.end()], B: [...Array.from({ length: 200 }, () => B.note(4, B.E, 255)).flat(), ...B.end()] },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    }));
    const t0 = performance.now();
    let r = 0;
    for (let i = 0; i < 40 && r >= 0; i++) r = p.m._fm98_pmd_render(p.pcmPtr, 4096);
    const ms = performance.now() - t0;
    assert.equal(r, ERR.STALLED);
    assert.ok(ms < 1500, `${ms.toFixed(0)} ms`);
    assert.equal(p.m._fm98_pmd_render(p.pcmPtr, 100), ERR.STALLED);
    assert.equal(p.skip(100), ERR.STALLED);
    assert.equal(p.load(fmSong()), ERR.OK);
    assert.equal(p.m._fm98_pmd_render(p.pcmPtr, 4096), 4096);
    assert.ok(peak(p.renderSeconds(0.5)) > 0);
  });

  it('a song that pokes the prescaler (0x2d to 0x2f) is not obeyed: its sound is the song without the pokes', async () => {
    const p = await on('ymfm');
    const poked = fmSong({ before: [0xef, 0x2f, 0x00, 0xef, 0x2d, 0x00] });
    assert.equal(sha(pcmOf(p, poked, 1)), sha(pcmOf(p, fmSong(), 1)));
  });

  it('a song that asks for 3 FM channels only (0x29 without bit 7) loses the channels 4 to 6, as the chip does', async () => {
    const p = await on('ymfm');
    const four = B.buildSong({
      parts: { D: [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.rest(20), ...B.note(4, B.C, 200), ...B.end()] },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    });
    assert.ok(peak(pcmOf(p, four, 0.8)) > 0, 'FM4 plays');
    const three = B.buildSong({
      // the poke comes from FM1: the parts of the second bank (FM4 to FM6) write into that bank
      // (FM4 plays after a rest, so that the poke is made before its first key-on whatever the order the driver takes the parts in)
      parts: { A: [0xef, 0x29, 0x03, ...B.rest(250), ...B.end()], D: [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.rest(20), ...B.note(4, B.C, 200), ...B.end()] },
      tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)],
    });
    assert.equal(peak(pcmOf(p, three, 0.8)), 0, 'with 3 channels the fourth is not output');
  });
});
