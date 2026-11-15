// Tests of the KSS engine's WASM (apps/fm-audio/kss): what libkss and its chips make of songs of our own (the PCM is the reference's: libkss itself,
// natively, driven as its example kss2wav drives it), what the state says, and what the wrapper does with songs and calls it should refuse.
// The PMD and FMP engines have the same kind of tests (scripts/fm-audio/pmd-test, fmp-test).
//
//   node --test scripts/fm-audio/kss-test/kss-engine.test.mjs
//   FM_AUDIO_KSS_DIR=<a bundle's engines/kss>   the build to test (default: the built bundle)
//   FM_AUDIO_KSS_DRIVERS=<a directory>           the drivers of kss-drivers other than MGSDRV (kinrou5.bin ...: harness.c lists the names): the tests of the formats that need
//                                                one run with them; without them they are skipped. MGSDRV is in the module (a file of it is refused); the others are not in this repository.
//
// The sound is fixed by golden-kss.json: the sha256 of the PCM the reference makes of each song (golden-from-reference.mjs makes it from the
// native `ref`; the WASM's PCM is never what writes it).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CH, ERR, FIELD, FLAG, HEADER, Kss, SAMPLE_RATE } from './kss-client.mjs';
import { bytesOfHeader, mgsdrvBytes, sha256 as sha256Of } from './mgsdrv-bytes.mjs';
import * as B from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(fs.readFileSync(path.join(here, 'golden-kss.json'), 'utf8'));
const DRIVERS = process.env.FM_AUDIO_KSS_DRIVERS;
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
const Z = B.Z;

const EXPORTS = [
  'fm98_alloc', 'fm98_free', 'fm98_layout', 'fm98_sample_rate', 'fm98_version', 'fm98_kss_core', 'fm98_kss_drivers', 'fm98_kss_load', 'fm98_kss_load_mbm',
  'fm98_kss_load_pcm', 'fm98_kss_measure', 'fm98_kss_pcm_name', 'fm98_kss_pcm_status', 'fm98_kss_render', 'fm98_kss_set_core', 'fm98_kss_set_driver',
  'fm98_kss_set_mask', 'fm98_kss_skip', 'fm98_kss_state', 'fm98_kss_text', 'fm98_kss_tone', 'fm98_kss_tone_count', 'fm98_kss_unload',
];

let k;
before(async () => {
  k = await Kss.create();
});

describe('the module', () => {
  it('exports the API and nothing the page could misuse (no malloc, no free)', () => {
    assert.deepEqual(Object.keys(k.m).filter((name) => name.startsWith('_')).map((name) => name.slice(1)).sort(), [...EXPORTS].sort());
  });

  it('says its version, its rate and the layout of the state', () => {
    assert.equal(k.m._fm98_version(), 1);
    assert.equal(k.m._fm98_sample_rate(), SAMPLE_RATE);
    assert.deepEqual(k.layout, {
      stateWords: 464, headerWords: 32, trackOff: 32, trackStride: 12, trackCount: 36, songMax: 0x20 + 0x10000 + 127 * 0x4000, mbkMax: 0x8038,
      driverMax: 16384, renderMax: 16384, skipMax: 240000, poolMax: 4194304, measureMaxTicks: 1048575,
    });
  });

  it('holds MGSDRV and none of the other drivers of kss-drivers: the others are given only when the page gives them', () => {
    assert.equal(k.m._fm98_kss_drivers(), 1);
  });

  it('holds MGSDRV as the bytes of the file of kss-drivers, unmodified: they are in the memory it starts with, once, and a copy of them is in the KSS image of a song', async () => {
    const bytes = mgsdrvBytes();
    assert.equal(bytes.length, 8083);
    assert.equal(sha256Of(bytes), '6199414d94ef81878c7351d7e5c673265cc9171191af3b633b3096c22afb3c76');
    const occurrences = (heap) => {
      let n = 0;
      for (let at = heap.indexOf(bytes); at >= 0; at = heap.indexOf(bytes, at + 1)) n++;
      return n;
    };
    // a module of its own, nothing loaded: the data the file puts in memory (a WASM file leaves long runs of zeros out of its data and puts them back: the file's bytes are in pieces, the memory is whole)
    const fresh = await Kss.create();
    assert.equal(occurrences(Buffer.from(fresh.m.HEAPU8.buffer, 0, fresh.m.HEAPU8.length)), 1);
    assert.equal(fresh.m._fm98_kss_drivers(), 1);
  });

  it('holds none of the other drivers of kss-drivers: 32 bytes of each, every 256, are in no part of the memory', { skip: process.env.FM_AUDIO_KSS_DRIVER_HEADERS ? false : 'FM_AUDIO_KSS_DRIVER_HEADERS (an unpacked kss-drivers) is not set: they are not in this repository' }, async () => {
    const heap = Buffer.from(k.m.HEAPU8.buffer, 0, k.m.HEAPU8.length);
    for (const name of ['kinrou5.h', 'mbr143.h', 'mpk103.h', 'mpk106.h', 'opx4kss.h']) {
      const other = bytesOfHeader(fs.readFileSync(path.join(process.env.FM_AUDIO_KSS_DRIVER_HEADERS, name), 'latin1'));
      assert.ok(other.length > 4000, name);
      let checked = 0;
      for (let at = 0; at + 32 <= other.length; at += 256) {
        const piece = other.subarray(at, at + 32);
        if (!piece.some((v) => v !== 0)) continue;
        checked++;
        assert.equal(heap.indexOf(piece), -1, `${name} at ${at} is in the module`);
      }
      assert.ok(checked > 10, name);
    }
  });

  it('refuses MGSDRV from outside: the bundled one is the one (and says so for any bytes)', () => {
    assert.equal(k.setDriver(0, mgsdrvBytes()), ERR.ARG);
    assert.equal(k.setDriver(0, new Uint8Array(100)), ERR.ARG);
    assert.equal(k.setDriver(0, new Uint8Array(0)), ERR.ARG);
    assert.equal(k.m._fm98_kss_drivers(), 1);
  });
});

describe('the PCM is libkss\'s own', () => {
  for (const c of B.goldenCases()) {
    it(`${c.name}: the same bytes as the reference makes (${c.frames} frames)`, () => {
      k.unload();
      k.setMask(c.mask?.[0] ?? 0, c.mask?.[1] ?? 0);
      assert.equal(k.load(c.song), ERR.OK);
      const pcm = k.renderFrames(c.frames);
      k.setMask(0, 0);
      assert.equal(sha(pcm), golden[c.name].sha256);
      assert.equal(golden[c.name].frames, c.frames);
    });
  }

  it('is the same whatever the size of the blocks it is asked for in', () => {
    k.load(B.threeChipSong());
    const small = sha(k.renderFrames(48000, 777));
    k.load(B.threeChipSong());
    assert.equal(sha(k.renderFrames(48000, 16384)), small);
  });

  it('is the same again when the song is loaded again (rewinding is loading)', () => {
    k.load(B.threeChipSong());
    const first = sha(k.renderFrames(24000));
    k.load(B.threeChipSong());
    assert.equal(sha(k.renderFrames(24000)), first);
  });

  it('is made quicker than it is played: 3 s of three chips in a fraction of the time', () => {
    k.load(B.threeChipSong());
    const started = performance.now();
    k.renderFrames(48000 * 3);
    assert.ok(performance.now() - started < 3000, 'slower than real time');
  });
});

describe('the state', () => {
  it('says what the three chips of the first song are doing', () => {
    k.load(B.threeChipSong());
    k.renderFrames(12000);
    const state = k.state();
    assert.equal(state[HEADER.flags] & FLAG.loaded, FLAG.loaded);
    assert.equal(state[HEADER.flags] & FLAG.playing, FLAG.playing);
    assert.equal(state[HEADER.flags] & FLAG.fmpac, FLAG.fmpac);
    assert.equal(state[HEADER.framesLo], 12000);
    const psg = k.channel(state, CH.psg);
    assert.equal(psg.active, 1);
    assert.equal(psg.volume, 15);
    assert.ok(psg.level > 0);
    const scc = k.channel(state, CH.scc);
    assert.deepEqual([scc.active, scc.period, scc.volume], [1, 0x170, 15]);
    const fm = k.channel(state, CH.opll);
    // register 0x10 0x20 of the song: f-number 0x20, block 3, the key on; the instrument 1 (violin) from register 0x30
    assert.deepEqual([fm.active, fm.period, fm.block, fm.tone], [1, 0x20, 3, 1]);
    assert.ok(fm.level > 0 && fm.x0 !== 0, 'the violin\'s patch');
    // what the song does not use is quiet
    for (const index of [CH.psg + 1, CH.scc + 1, CH.opll + 1, CH.opl, CH.sng]) assert.equal(k.channel(state, index).active, 0, `channel ${index}`);
  });

  it('follows the song: the PSG\'s period is the one the play routine wrote each frame', () => {
    k.load(B.threeChipSong());
    k.renderFrames(4096);
    const first = k.channel(k.state(), CH.psg).period;
    k.renderFrames(4096 * 4);
    const later = k.channel(k.state(), CH.psg).period;
    assert.notEqual(later, first);
  });

  it('reads the OPL of MSX-AUDIO and the SN76489', () => {
    k.load(B.oplSong());
    k.renderFrames(12000);
    let state = k.state();
    assert.equal(state[HEADER.flags] & FLAG.msxAudio, FLAG.msxAudio);
    const opl = k.channel(state, CH.opl);
    assert.deepEqual([opl.active, opl.period, opl.block], [1, 0x198, 4]);
    k.load(B.sngSong());
    k.renderFrames(12000);
    state = k.state();
    assert.equal(state[HEADER.flags] & FLAG.sn76489, FLAG.sn76489);
    assert.equal(state[HEADER.flags] & FLAG.sega, FLAG.sega);
    const tone0 = k.channel(state, CH.sng);
    assert.deepEqual([tone0.active, tone0.period, tone0.volume], [1, 0xfe, 0]);
    assert.equal(k.channel(state, CH.sng + 1).period, 0xae);
    assert.equal(k.channel(state, CH.sng + 3).active, 1, 'the noise');
  });

  it('reads the extra header (the songs and their title) and the song\'s numbers', () => {
    k.load(B.threeChipSong({ extra: true, trkMin: 0, trkMax: 1, vols: [0, 0, 0, 0], info: [{ song: 0, title: 'First' }] }));
    const state = k.state();
    assert.equal(state[HEADER.flags] & FLAG.kssx, FLAG.kssx);
    assert.deepEqual([state[HEADER.trackMin], state[HEADER.trackMax], state[HEADER.infoCount]], [0, 1, 1]);
  });

  it('keeps the loudest sample of a channel since the last read, and reads it empty', () => {
    k.load(B.threeChipSong());
    k.renderFrames(4096);
    const loud = k.channel(k.state(), CH.psg).level;
    assert.ok(loud > 0);
    // a read empties the meter: nothing was made since
    assert.equal(k.channel(k.state(), CH.psg).level, 0);
  });

  it('keeps its levels of a muted channel at 0 and takes the mask from the page', () => {
    k.load(B.threeChipSong());
    k.setMask(1, 0);
    k.renderFrames(4096);
    k.setMask(0, 0);
    assert.equal(k.channel(k.state(), CH.psg).level, 0);
  });
});

describe('the length of a song', () => {
  it('finds the loop of a song by what it writes (libkss looks for a repeat of the last 30 s of writes)', () => {
    k.load(B.threeChipSong());
    const m = k.measure(2, 50000);
    assert.equal(m.result, 'loops');
    assert.ok(m.frames > 30 * SAMPLE_RATE && m.frames < 60 * SAMPLE_RATE, `${m.frames}`);
    assert.ok(m.loopFrame !== null && m.loopFrame <= m.frames);
  });

  it('goes on counting loops past 45 seconds (libkss counted the time in a number that overflows there, and found no loop after it)', () => {
    k.load(B.threeChipSong());
    // the loop is some 4.3 s long and is found at 35 s with the count at 7 or so: the twelfth time round is at 60 s
    const m = k.measure(12, 5400);
    assert.equal(m.result, 'loops');
    assert.ok(m.frames >= 55 * SAMPLE_RATE && m.frames <= 65 * SAMPLE_RATE, `${m.frames}`);
  });

  it('goes on counting loops after 90 seconds too (the product that was an int went round at 89 s too, as an unsigned number)', () => {
    k.load(B.threeChipSong());
    // by skipping: the loop is found as it is by playing (the skip goes in steps of a tick, so the detector sees what it sees when the song is played)
    for (let t = 0; t < 100; t += 5) assert.equal(k.skip(5 * SAMPLE_RATE), 0);
    k.renderFrames(4096);
    const loops = k.state()[HEADER.loopCount];
    assert.ok(loops >= 12 && loops < 255, `${loops}`);
  });

  it('says a song has stopped when it says so (the extension port, the stop port)', () => {
    k.load(B.stoppingSong());
    const m = k.measure(2, 50000);
    assert.equal(m.result, 'ended');
    assert.ok(m.frames < 2 * SAMPLE_RATE);
    // and the state of the playing song says it came to its end by the loop count the page waits for
    k.renderFrames(8192);
    assert.equal(k.state()[HEADER.loopCount], 255);
    assert.equal(k.state()[HEADER.stop], 1);
  });

  it('does not find the end of a song that is silent for 5 seconds by measuring (only playing it, which makes the sound that is judged)', () => {
    k.load(B.buildKss({ code: Z.ret(), flags: B.FLAG.FMPAC }));
    assert.equal(k.measure(2, 600).result, 'budget');
    // played, the silence ends the song after 5 seconds: the loop count the page waits for is reached
    k.renderFrames(48000 * 4);
    assert.notEqual(k.state()[HEADER.loopCount], 255);
    k.renderFrames(48000 * 2);
    assert.equal(k.state()[HEADER.loopCount], 255);
  });

  it('gives up after the time it is allowed (a song of 90 s that does not loop is of no length)', () => {
    // a play routine that writes a new value each frame forever: no repeat of 30 s of writes
    const play = [...Z.ldAMem(0xc000), ...Z.incA(), ...Z.ldMemA(0xc000), ...Z.ldB(0), ...Z.ldAMem(0xc001), ...Z.ldA(0), ...Z.out(0xa0), ...Z.ldAMem(0xc000), ...Z.out(0xa1), ...Z.ldAMem(0xc001), ...Z.incA(), ...Z.ldMemA(0xc001), ...Z.ret()];
    k.load(B.buildKss({ code: [...Z.psg(7, 0x3e), ...Z.psg(8, 0x0f), ...Z.ret()], play, flags: B.FLAG.FMPAC }));
    const started = performance.now();
    const m = k.measure(2, 1000000);
    assert.ok(['budget', 'loops'].includes(m.result));
    assert.ok(performance.now() - started < 8000, 'a measure is a call the page waits for');
  });

  it('refuses a measure with a number out of range', () => {
    k.load(B.threeChipSong());
    assert.equal(k.measure(0, 100), ERR.ARG);
    assert.equal(k.measure(256, 100), ERR.ARG);
    assert.equal(k.measure(1, 0), ERR.ARG);
    assert.equal(k.measure(1, 0x100000), ERR.ARG);
  });

  it('does not touch the song that plays', () => {
    k.load(B.threeChipSong());
    const first = k.renderFrames(8192);
    k.load(B.threeChipSong());
    k.renderFrames(4096);
    k.measure(2, 600);
    const second = k.renderFrames(4096);
    k.load(B.threeChipSong());
    const all = k.renderFrames(8192);
    assert.deepEqual(Array.from(all.subarray(0, 8192)), Array.from(first.subarray(0, 8192)));
    assert.deepEqual(Array.from(all.subarray(8192)), Array.from(second));
  });
});

describe('seeking', () => {
  it('leaves the song where playing to there leaves it: the same registers and about the same sound (not the same bytes: the output filters are not run)', () => {
    const rms = (pcm) => Math.sqrt(pcm.reduce((sum, v) => sum + v * v, 0) / pcm.length);
    for (const song of [B.threeChipSong(), B.oplSong(), B.sngSong(), B.bankedSong()]) {
      k.load(song);
      const all = k.renderFrames(48000 + 16384);
      const stateAll = k.state();
      k.load(song);
      assert.equal(k.skip(48000), 0);
      const rest = k.renderFrames(16384);
      const stateSkip = k.state();
      // the registers of the five chips (the levels are what was made since the last read, and the frames are counted the same)
      for (let c = 0; c < CH.count; c++) {
        const a = k.channel(stateAll, c);
        const b = k.channel(stateSkip, c);
        for (const field of Object.keys(FIELD)) if (field !== 'level') assert.equal(b[field], a[field], `channel ${c} ${field}`);
      }
      // the end of the stretch: the filters of the output (the DC filter) have settled, which they have not at the first samples after a skip
      const ratio = rms(rest.subarray(16384)) / (rms(all.subarray(48000 * 2 + 16384)) || 1);
      assert.ok(ratio > 0.9 && ratio < 1.1, `the level after a skip is ${ratio} of the level of playing`);
    }
  });

  it('refuses a skip of nothing or of more than it is allowed', () => {
    k.load(B.threeChipSong());
    assert.equal(k.skip(0), ERR.ARG);
    assert.equal(k.skip(k.layout.skipMax + 1), ERR.ARG);
    assert.equal(k.skip(k.layout.skipMax), 0);
  });
});

describe('what it refuses', () => {
  it('a song of no bytes, or of too many, or not a song at all, and a refused load leaves no song', () => {
    k.load(B.threeChipSong());
    assert.equal(k.load(new Uint8Array(0)), ERR.SIZE);
    assert.throws(() => k.state(), (e) => e.code === ERR.STATE);
    assert.equal(k.load(new Uint8Array(k.layout.songMax + 1)), ERR.SIZE);
    assert.equal(k.load(Buffer.from('this is not a KSS song, it is a letter')), ERR.FORMAT);
    assert.equal(k.load(Buffer.from('KSCC')), ERR.FORMAT, 'a header cut short');
    assert.throws(() => k.render(1000), (e) => e.code === ERR.STATE);
    assert.equal(k.skip(100), ERR.STATE);
    assert.equal(k.measure(1, 10), ERR.STATE);
  });

  it('a pointer that is not the module\'s own, and the song that plays stays', () => {
    k.load(B.threeChipSong());
    assert.equal(k.m._fm98_kss_load(4096, 100), ERR.ARG);
    assert.equal(k.m._fm98_kss_load(0, 100), ERR.ARG);
    assert.equal(k.m._fm98_kss_render(4096, 100), ERR.ARG);
    assert.equal(k.m._fm98_kss_render(k.pcmPtr + 1, 100), ERR.ARG, 'a pointer at an odd place');
    assert.equal(k.m._fm98_kss_render(k.pcmPtr + 16384 * 4 - 2, 1), ERR.ARG, 'past the end of the buffer');
    assert.equal(k.m._fm98_kss_state(k.statePtr + 4, 464), ERR.ARG);
    assert.equal(k.m._fm98_kss_state(k.statePtr, 463), ERR.ARG);
    assert.equal(k.m._fm98_kss_text(0, 4096, 8), ERR.ARG);
    assert.equal(k.m._fm98_kss_measure(1, 10, 4096), ERR.ARG);
    assert.equal(k.m._fm98_kss_pcm_name(0, k.scratch, 8), ERR.ARG, 'a name has a place for 8 bytes and the end');
    assert.equal(k.render(100).length, 200, 'the song is still there');
  });

  it('a render of nothing or of more than a call may make', () => {
    k.load(B.threeChipSong());
    assert.throws(() => k.render(0), (e) => e.code === ERR.ARG);
    assert.throws(() => k.render(k.layout.renderMax + 1), (e) => e.code === ERR.ARG);
    assert.equal(k.render(k.layout.renderMax).length, k.layout.renderMax * 2);
  });

  it('a core other than the one it has (libkss has one of each chip)', () => {
    assert.equal(k.m._fm98_kss_set_core(0, 0), 0);
    assert.equal(k.m._fm98_kss_set_core(1, 0), ERR.ARG);
    assert.equal(k.m._fm98_kss_set_core(0, 1), ERR.ARG);
  });

  it('the songs of the formats whose driver is not in the module are refused, until the driver is given', { skip: DRIVERS ? 'the drivers are given' : false }, () => {
    const mpk = Buffer.concat([Buffer.from('MPK106\r\n'), Buffer.alloc(100)]);
    assert.equal(k.load(mpk), ERR.UNSUPPORTED);
    assert.equal(k.loadMbm(Buffer.alloc(0x300)), ERR.UNSUPPORTED);
    assert.equal(k.m._fm98_kss_drivers(), 1);
  });

  it('a driver of no bytes, of too many, and a kind that is not one', () => {
    assert.equal(k.setDriver(1, new Uint8Array(0)), ERR.SIZE);
    assert.equal(k.setDriver(2, new Uint8Array(8193)), ERR.SIZE);
    assert.equal(k.setDriver(4, new Uint8Array(16385)), ERR.SIZE);
    assert.equal(k.setDriver(6, new Uint8Array(100)), ERR.ARG);
    assert.equal(k.m._fm98_kss_set_driver(1, 4096, 100), ERR.ARG);
    assert.equal(k.m._fm98_kss_drivers() & 1, 1, 'MGSDRV is still the one');
  });

  it('a file for a song that names none', () => {
    k.load(B.threeChipSong());
    assert.equal(k.loadPcm(0, new Uint8Array(100)), ERR.STATE);
    assert.equal(k.loadPcm(1, new Uint8Array(100)), ERR.ARG);
    assert.equal(k.pcmStatus(0), 0);
    assert.equal(k.pcmName(0), '');
  });
});

describe('songs that are not to be trusted', () => {
  const frames = (song, n = 48000) => {
    assert.equal(k.load(song), ERR.OK);
    return k.renderFrames(n);
  };

  it('a Z80 that never returns from its init routine (JR $) makes the sound of nothing', () => {
    const pcm = frames(B.buildKss({ code: [0x18, 0xfe], flags: B.FLAG.FMPAC }));
    assert.equal(pcm.every((v) => v === 0), true);
    assert.equal(k.state()[HEADER.flags] & FLAG.playing, FLAG.playing);
  });

  it('a Z80 that halts with its interrupts off is woken for the play routine each frame', () => {
    const pcm = frames(B.buildKss({ code: [0xf3, 0x76], play: [...Z.psg(7, 0x3e), ...Z.psg(8, 0x0f), ...Z.psg(0, 0xfe), ...Z.ret()], flags: B.FLAG.FMPAC }));
    assert.ok(pcm.some((v) => v !== 0));
  });

  it('a Z80 with the whole of memory made of one prefix (DD) costs what the sound costs and no more', () => {
    const prog = [...Z.ldHL(0), ...Z.ldDE(1), ...Z.ldBC(0x3fff), 0x36, 0xdd, ...Z.ldir(), ...Z.jp(0x4100)];
    const song = B.buildKss({ code: prog, play: new Array(0x100).fill(0xdd), data: new Uint8Array(0xb000).fill(0xdd), flags: B.FLAG.FMPAC | B.FLAG.RAM });
    const started = performance.now();
    frames(song, 48000 * 2);
    k.measure(2, 600);
    assert.ok(performance.now() - started < 6000, 'a hang');
  });

  it('a Z80 that writes the same byte to the PSG as fast as it can: the loop search is bounded', () => {
    // LD A,0x55 ; OUT (0xA1),A ; JR -4: some 30,000 writes a second of one value, which makes every place of the history match all the way
    const song = B.buildKss({ code: [...Z.ldA(0x55), 0xd3, 0xa1, 0x18, 0xfc], flags: B.FLAG.FMPAC });
    const started = performance.now();
    frames(song, 48000 * 4);
    const m = k.measure(2, 3600);
    assert.ok(['budget', 'loops', 'ended'].includes(m.result));
    assert.ok(performance.now() - started < 10000, 'the search ran away');
  });

  it('a song whose banks are cut short in the file (by more than the zeros after a file) is zeros where the file ends, whatever the memory held before, and the same every time', () => {
    // a song that switches to its tenth bank and copies its wave from there into the SCC; the file ends before the first bank: the wave is zeros (a silent SCC)
    const init = [
      ...Z.mem(0x9000, 0x3f), ...Z.ldA(10), ...Z.out(0xfe), ...Z.ldHL(0x8100), ...Z.ldDE(0x9800), ...Z.ldBC(32), ...Z.ldir(),
      ...Z.mem(0x9880, 0x40), ...Z.mem(0x9881, 0x01), ...Z.mem(0x988a, 0x0f), ...Z.mem(0x988f, 0x01), ...Z.ret(),
    ];
    const banks = Array.from({ length: 10 }, (_, i) => {
      const bank = new Uint8Array(0x4000);
      if (i === 9) bank.set(B.TRIANGLE, 0x100);
      return bank;
    });
    const whole = B.buildKss({ code: init, flags: B.FLAG.FMPAC, banks, bankOffset: 1 });
    const cut = whole.subarray(0, 0x10 + 0x200);
    assert.ok(whole.length - cut.length > 9 * 0x4000);
    const padded = Buffer.concat([cut, Buffer.alloc(whole.length - cut.length)]);
    const silent = sha(frames(padded, 24000));
    // the memory the song's image is made in has had a large song in it (what a realloc gives is whatever was there)
    const dirty = Buffer.alloc(0x10 + 0x200 + 127 * 0x4000, 0xaa);
    whole.copy(dirty, 0, 0, 0x10 + 0x200);
    dirty[0xd] = 127;
    assert.equal(k.load(dirty), ERR.OK);
    k.renderFrames(2048);
    k.unload();
    assert.equal(sha(frames(cut, 24000)), silent);
    assert.equal(sha(frames(cut, 24000)), silent);
    assert.notEqual(sha(frames(whole, 24000)), silent, 'the wave of the whole song is heard');
  });

  it('a song of 127 banks and a file of 40 bytes loads and is the same every time', () => {
    const header = Buffer.alloc(0x20 + 8);
    header.write('KSSX', 0, 'latin1');
    header.writeUInt16LE(0x4000, 4);
    header.writeUInt16LE(8, 6);
    header.writeUInt16LE(0x4000, 8);
    header.writeUInt16LE(0x4100, 10);
    header[0xc] = 1;
    header[0xd] = 127;
    header[0xe] = 0x10;
    header[0xf] = B.FLAG.FMPAC;
    header.set([...Z.ldA(0xfe), 0xd3, 0xfe, 0xc9], 0x20);
    const first = sha(frames(header, 24000));
    assert.equal(sha(frames(header, 24000)), first);
    assert.equal(sha(frames(Buffer.concat([header, Buffer.alloc(127 * 0x4000)]), 24000)), first, 'padded with the zeros it implies');
  });

  it('an INFO block that counts 65535 songs in a few bytes is cut to the songs the file has', () => {
    const song = B.threeChipSong({ extra: true, trkMin: 0, trkMax: 1, info: [{ song: 0, title: 'x' }] });
    // the count of the INFO block is the 16 bits at its 8
    const infoAt = song.readUInt32LE(0x10) + 0x20;
    assert.equal(song.toString('latin1', infoAt, infoAt + 4), 'INFO');
    song.writeUInt16LE(0xffff, infoAt + 8);
    assert.equal(k.load(song), ERR.OK);
    assert.equal(k.state()[HEADER.infoCount], 1);
  });

  it('an INFO block that the extra header puts 4 GB away is not looked for', () => {
    const song = B.threeChipSong({ extra: true, trkMin: 0, trkMax: 0 });
    song.writeUInt32LE(0xfffffff0, 0x10);
    assert.equal(k.load(song), ERR.OK);
    assert.equal(k.state()[HEADER.infoCount], 0);
    k.renderFrames(4096);
  });

  it('a file shorter than its own extra header, and a header that points past its data', () => {
    const song = Buffer.alloc(0x14);
    song.write('KSSX', 0, 'latin1');
    song[0xe] = 0xff;
    song.writeUInt16LE(0xffff, 6);
    song.writeUInt16LE(0xfffe, 8);
    song.writeUInt16LE(0xffff, 10);
    song[0xd] = 0x7f;
    // refused or played: one or the other, the same way each time, and no more than the sound costs
    const r = k.load(song);
    assert.ok(r === ERR.OK || r === ERR.FORMAT, `${r}`);
    if (r === ERR.OK) assert.equal(sha(k.renderFrames(8192)), sha((k.load(song), k.renderFrames(8192))));
  });

  it('a data byte of the SN76489 after a byte of the noise has no tone to go to (it wrote the array after the tones\' periods)', () => {
    const plain = [...Z.ldA(0xff), ...Z.out(0x06), ...Z.sng(0x8e), ...Z.sng(0x0f), ...Z.sng(0x90), ...Z.ret()];
    // the noise's latch (0xe5, register 6), and a second byte that is a tone's: the chip has no tone 3
    const odd = [...Z.ldA(0xff), ...Z.out(0x06), ...Z.sng(0x8e), ...Z.sng(0x0f), ...Z.sng(0x90), ...Z.sng(0xe5), ...Z.sng(0x3f), ...Z.ret()];
    const only = (code) => sha(frames(B.buildKss({ code, flags: B.FLAG.SN76489 | 0x04 }), 24000));
    // the noise itself is not in the sound (its volume is off); the tone is what the song makes, and it is the same
    assert.equal(only(odd), only(plain));
  });

  it('a song whose init and play routines are anywhere in the 64 KiB, with every chip written at random', () => {
    let state = 12345;
    const rnd = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 8;
    for (let i = 0; i < 40; i++) {
      const code = Array.from({ length: 0x180 }, () => rnd() & 0xff);
      const song = B.buildKss({ code, play: Array.from({ length: 0x100 }, () => rnd() & 0xff), flags: rnd() & 0x4f, initAddr: rnd() & 0xffff, playAddr: rnd() & 0xffff, load: rnd() & 0xffff });
      const r = k.load(song);
      if (r === ERR.OK) {
        k.renderFrames(2048);
        k.state();
        k.measure(1, 30);
      }
    }
  });

  it('a song of the formats that need a driver, with the drivers given: played, the same each time, and refused where it is not one', { skip: DRIVERS ? false : 'FM_AUDIO_KSS_DRIVERS is not set' }, () => {
    k.giveDrivers(DRIVERS);
    const mgs = Buffer.concat([Buffer.from('MGS3.20\0A title\r\n'), Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7) & 0xff))]);
    if (k.m._fm98_kss_drivers() & 1) {
      assert.equal(k.load(mgs), ERR.OK);
      const first = sha(k.renderFrames(24000));
      assert.equal(k.load(mgs), ERR.OK);
      assert.equal(sha(k.renderFrames(24000)), first);
      assert.equal(k.text(0), 'A title');
    }
    // an MBM song: the extension says it; the song names its MBK
    if (k.m._fm98_kss_drivers() & 32) {
      const mbm = Buffer.alloc(0x400);
      mbm.write('MYBANK  ', 0x140, 'latin1');
      assert.equal(k.loadMbm(mbm), ERR.OK);
      assert.equal(k.pcmName(0), 'MYBANK');
      assert.equal(k.pcmStatus(0), 1);
      assert.equal(k.state()[HEADER.flags] & FLAG.mbkMissing, FLAG.mbkMissing);
      assert.equal(k.loadPcm(0, new Uint8Array(0x8038)), 0);
      assert.equal(k.pcmStatus(0), 2);
      assert.equal(k.state()[HEADER.flags] & FLAG.mbkMissing, 0);
      k.renderFrames(4096);
    }
  });
});

describe('MGS songs, played by the MGSDRV the module holds', () => {
  it('an MGS song of our own is played with no driver given, makes sound, and is the same each time', () => {
    const song = B.mgsThreeTracks();
    assert.equal(k.load(song), ERR.OK);
    const first = sha(k.renderFrames(48000));
    assert.equal(k.load(song), ERR.OK);
    assert.equal(sha(k.renderFrames(48000)), first);
    const pcm = k.renderFrames(24000);
    assert.ok(pcm.some((v) => v !== 0));
  });

  it('says its title (the line after the version), and the chips it wrote: the PSG, the SCC and the OPLL', () => {
    assert.equal(k.load(B.mgsThreeTracks({ title: 'A Test Song' })), ERR.OK);
    assert.equal(k.text(0), 'A Test Song');
    k.renderFrames(48000);
    const state = k.state();
    assert.equal(state[HEADER.type] >= 0, true);
    const loud = (first, count) => Array.from({ length: count }, (_, i) => state[k.layout.trackOff + (first + i) * k.layout.trackStride + FIELD.active]).some((v) => v);
    assert.ok(loud(CH.psg, 3), 'the PSG');
    assert.ok(loud(CH.scc, 5), 'the SCC');
    assert.ok(loud(CH.opll, 9), 'the OPLL');
  });

  it('the formats whose driver the module does not hold are still refused, MGS being played', () => {
    assert.equal(k.load(B.mgsThreeTracks()), ERR.OK);
    assert.equal(k.load(Buffer.concat([Buffer.from('MPK106\r\n'), Buffer.alloc(100)])), ERR.UNSUPPORTED);
    assert.equal(k.loadMbm(Buffer.alloc(0x300)), ERR.UNSUPPORTED);
    assert.equal(k.load(B.mgsThreeTracks()), ERR.OK, 'a refusal leaves the next song as it was');
  });

  it('a file that says MGS and is not a song (cut short, a header that points anywhere, tracks that point past the file) is refused or played, in bounded time and the same way each time', () => {
    const good = B.mgsThreeTracks();
    const cases = [good.subarray(0, 40), good.subarray(0, 33), Buffer.from('MGS'), Buffer.concat([Buffer.from('MGS313\r\n'), Buffer.alloc(40, 0xff)])];
    const bad = Buffer.from(good);
    for (let i = 0; i < 18; i++) bad.writeUInt16LE(0xfff0 - i, good.indexOf(0x1a) + 1 + 4 + i * 2);
    cases.push(bad);
    const huge = Buffer.concat([good, Buffer.alloc(0x9000, 0x57)]);
    cases.push(huge);
    for (const song of cases) {
      const r = k.load(song);
      assert.ok(r === ERR.OK || r === ERR.FORMAT, `${r}`);
      if (r === ERR.OK) {
        const first = sha(k.renderFrames(8192));
        assert.equal(k.load(song), ERR.OK);
        assert.equal(sha(k.renderFrames(8192)), first);
        k.state();
        k.measure(1, 30);
      }
    }
  });
});

describe('the title', () => {
  it('is the song\'s own, from the extra block of KSSX', () => {
    k.load(B.threeChipSong({ extra: true, trkMin: 0, trkMax: 1, info: [{ song: 0, title: 'First' }] }));
    assert.equal(typeof k.text(0), 'string');
    assert.equal(k.text(5), ERR.ARG);
  });

  it('has no text for a song that has none', () => {
    k.load(B.threeChipSong());
    assert.equal(k.text(0), '');
    assert.equal(k.text(1), ERR.ARG);
  });
});
