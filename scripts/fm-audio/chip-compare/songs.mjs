// F2e-1: PMD songs of our own (CC0, like song-builder.mjs they are built from) that make the driver write the
// registers the two fixtures LOFI3 and LOFI5 never touch: the hardware LFO (MML `#` and `H`, and the AM bit
// of a tone), SSG-EG and any other register (MML `y`), the SSG (tone, noise, both), and ADPCM-B (a PPC bank).
// The driver is 98fmplayer's, on libopna; libopna-tool.c dumps what it writes (fm-music-viewer-f2e1-2026-11-14.md).
//
//   node songs.mjs OUTDIR     writes hlfo.m, ssgeg.m, ssg.m, adpcm.m (PMD files for the OPNA) and prints their sha256
//
// The bytes of a command are what MC (KAJA's compiler, github.com/takamichih/pmdsrc, mc48q_s/mc.asm) emits and
// 98fmplayer's driver reads (fmdriver_pmd.c, pmd_cmd_table_*): `# sw,f` is 0xe0 (0x08 | f, or 0 for off), `H pms,ams` is
// 0xe1 (ams << 4 | pms), `y reg,val` is 0xef reg val, `P` is 0xed v, `w` is 0xee v.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as B from '../pmd-test/song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export const hlfoSwitch = (freq) => [0xe0, freq === null ? 0x00 : 0x08 | (freq & 7)];
export const amsPms = (ams, pms) => [0xe1, ((ams & 3) << 4) | (pms & 7)];
export const poke = (reg, val) => [0xef, reg & 0xff, val & 0xff];
export const ssgMix = (v) => [0xed, v];
export const noiseFreq = (v) => [0xee, v];
export const pan = (v) => [0xec, v]; // 1 left, 2 right, 3 both

const op = (o) => ({ ar: 31, dr: 0, sr: 0, rr: 7, sl: 0, tl: 127, ks: 0, ml: 1, dt: 0, am: 0, ...o });

/** An organ: algorithm 5 (the first operator modulates the other three, which carry). `am` is the AM-enable bit of the carriers. */
export const organ = (id, am) => B.toneBytes(id, 5, 3, [
  op({ tl: 40, ml: 2 }), // operator 1 (file order is operators 1, 3, 2, 4)
  op({ tl: 12, ml: 1, am, sr: 2, sl: 6, rr: 6 }), // operator 3
  op({ tl: 14, ml: 2, am, sr: 2, sl: 6, rr: 6 }), // operator 2
  op({ tl: 10, ml: 1, am, sr: 2, sl: 6, rr: 6 }), // operator 4
]);

const seq = (...notes) => notes.flat();
const n = (o, k, len = 24) => B.note(o, k, len);

export function hlfoSong() {
  // Four phrases of three notes: no LFO, pitch (PMS 3), amplitude (AMS 2), both (PMS 5, AMS 3), then the LFO fast (7).
  const phrase = () => seq(n(4, B.C), n(4, B.E), n(4, B.G), B.rest(12));
  return B.buildSong({
    parts: {
      A: [
        ...B.tempo(0xc8), ...B.tone(1), ...B.volume(110), ...B.loopMark(),
        ...hlfoSwitch(null), ...phrase(),
        ...hlfoSwitch(3), ...amsPms(0, 3), ...phrase(),
        ...hlfoSwitch(3), ...amsPms(2, 0), ...phrase(),
        ...hlfoSwitch(5), ...amsPms(3, 5), ...phrase(),
        ...hlfoSwitch(7), ...amsPms(3, 7), ...phrase(),
        ...B.end(),
      ],
    },
    tones: [organ(1, 1)],
    text: { title: 'LFO' },
  });
}

export function ssgEgSong() {
  // The same note on FM1 with each SSG-EG mode of the chip (8-15), set with `y` on all four operators.
  const modes = [0, 8, 9, 10, 11, 12, 13, 14, 15];
  const phrase = (mode) => seq(poke(0x90, mode), poke(0x94, mode), poke(0x98, mode), poke(0x9c, mode), n(4, B.A, 36), B.rest(12));
  return B.buildSong({
    parts: {
      A: [...B.tempo(0xc8), ...B.tone(1), ...B.volume(110), ...B.loopMark(), ...modes.flatMap(phrase), ...B.end()],
    },
    tones: [organ(1, 0)],
    text: { title: 'SSGEG' },
  });
}

export function ssgSong() {
  // SSG1 tone, SSG2 noise (two frequencies), SSG3 tone and noise; the volume goes down between phrases.
  return B.buildSong({
    parts: {
      G: [...B.tempo(0xc8), ...B.volume(12), ...ssgMix(1), ...B.loopMark(), ...seq(n(4, B.C), n(4, B.E), n(4, B.G), n(5, B.C, 36), B.rest(12)),
        ...B.volume(8), ...seq(n(3, B.C), n(3, B.G), n(4, B.C, 36), B.rest(12)), ...B.end()],
      H: [...B.tempo(0xc8), ...B.volume(12), ...ssgMix(2), ...noiseFreq(8), ...B.loopMark(), ...seq(n(4, B.C, 24), n(4, B.C, 24), n(4, B.C, 24), B.rest(36)),
        ...noiseFreq(20), ...seq(n(4, B.C, 24), n(4, B.C, 24), n(4, B.C, 24), B.rest(36)), ...B.end()],
      I: [...B.tempo(0xc8), ...B.volume(12), ...ssgMix(3), ...noiseFreq(4), ...B.loopMark(), ...seq(n(4, B.G, 36), n(5, B.C, 36), n(5, B.E, 36), B.rest(24)),
        ...seq(n(4, B.G, 36), n(5, B.C, 36), n(5, B.E, 36), B.rest(24)), ...B.end()],
    },
    text: { title: 'SSG' },
  });
}

export function adpcmSong() {
  // ADPCM (part J): the first sample of the PPC bank at five pitches and two volumes.
  return B.buildSong({
    parts: {
      J: [...B.tempo(0xc8), ...B.tone(0), ...B.volume(200), ...B.loopMark(),
        ...seq(n(3, B.C, 24), n(4, B.C, 24), n(4, B.G, 24), n(5, B.C, 24), B.rest(12)),
        ...B.volume(90), ...seq(n(4, B.C, 24), n(4, B.E, 24), B.rest(12)), ...B.end()],
    },
    text: { ppc: 'TESTPPC', title: 'ADPCM' },
  });
}

export const SONGS = { hlfo: hlfoSong, ssgeg: ssgEgSong, ssg: ssgSong, adpcm: adpcmSong };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) {
    console.error('usage: node songs.mjs OUTDIR');
    process.exit(2);
  }
  fs.mkdirSync(out, { recursive: true });
  const sums = {};
  for (const [name, build] of Object.entries(SONGS)) {
    const bytes = Buffer.from(build());
    fs.writeFileSync(path.join(out, `${name}.m`), bytes);
    sums[name] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  console.log(JSON.stringify(sums, null, 2));
}
