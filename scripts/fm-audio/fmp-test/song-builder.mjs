// Builds small FMP files of our own for the tests (public domain: CC0, like the rest of this directory's own work). Only what the
// tests need: notes, rests, a tone, the volume, the tempo, loops, a tone table, the SSG tones, the names of the PCM files and the
// three lines of text.
//
// What the format is, as 98fmplayer's driver reads it (fmdriver_fmp.c fmp_load and fmp_init), in the file:
//   data[0x00]        the place of the block with the mark ("FMC" and a version byte; "ELF" for PLAY6), which the text follows
//   data[0x02..]      the start of each part (u16; 0xffff: none), then the loop point of each, the bar (default length * 4),
//                     the flags, the place of the ADPCM tones, and then the FM tone table (25 bytes a tone, in the order
//                     DT/ML x4, TL x4, KS/AR x4, AM/DR x4, SR x4, SL/RR x4, FB/ALG; PMD's tone is the same, with a number before)
//   a part            commands: a note is a number (octave * 12 + note) and a length; with bit 7 set the note has the default
//                     length and no length byte; 0x61 is a rest; 0x62 sets timer B (the tempo); 0x69 the volume (FM);
//                     0x71 the tone (FM); 0x74 ends the part: it goes to the loop point, or ends for good with none
//   before the mark   the SSG tone table (6 bytes a tone: start level, attack, decay, sustain level, sustain rate, release),
//                     the names of the PCM files (8 bytes of the PPZ8's, 8 bytes of the ADPCM's), a word that points at the SSG tones
//   after the mark    the lines of text, each ended by a line feed; the last by 0
const PART_NAMES = ['FM1', 'FM2', 'FM3', 'FM4', 'FM5', 'FM6', 'SSG1', 'SSG2', 'SSG3', 'RHYTHM', 'ADPCM', 'EX1', 'EX2', 'EX3'];

export const note = (octave, n, length) => [octave * 12 + n, length];
export const rest = (length) => [0x61, length];
export const tone = (id) => [0x71, id];
export const volume = (v) => [0x69, v];
export const tempo = (timerB) => [0x62, timerB];
export const end = () => [0x74];
export const C = 0, Cs = 1, D = 2, Ds = 3, E = 4, F = 5, Fs = 6, G = 7, Gs = 8, A = 9, As = 10, B = 11;

/** A tone as the file stores it (25 bytes). ops: four {ar, dr, sr, rr, sl, tl, ks, ml, dt, am}, in the order of the chip's registers. */
export function toneBytes(alg, fb, ops) {
  const out = [];
  for (const o of ops) out.push(((o.dt & 7) << 4) | (o.ml & 15));
  for (const o of ops) out.push(o.tl & 127);
  for (const o of ops) out.push(((o.ks & 3) << 6) | (o.ar & 31));
  for (const o of ops) out.push(((o.am & 1) << 7) | (o.dr & 31));
  for (const o of ops) out.push(o.sr & 31);
  for (const o of ops) out.push(((o.sl & 15) << 4) | (o.rr & 15));
  out.push(((fb & 7) << 3) | (alg & 7));
  return out;
}

/** A sine: algorithm 7 (four carriers), only the fourth sounds. */
export const SINE_OPS = [
  { ar: 31, dr: 0, sr: 0, rr: 7, sl: 0, tl: 127, ks: 0, ml: 1, dt: 0, am: 0 },
  { ar: 31, dr: 0, sr: 0, rr: 7, sl: 0, tl: 127, ks: 0, ml: 1, dt: 0, am: 0 },
  { ar: 31, dr: 0, sr: 0, rr: 7, sl: 0, tl: 127, ks: 0, ml: 1, dt: 0, am: 0 },
  { ar: 31, dr: 0, sr: 0, rr: 7, sl: 0, tl: 0, ks: 0, ml: 1, dt: 0, am: 0 },
];

/** Where each format keeps what the driver reads: the start of each part, the loop point of each, the bar, the flags, the ADPCM tones, the FM tones. */
const FORMATS = {
  2: { ver: 0x43, id: 'FMC', part: (i) => (i < 11 ? 0x02 + 2 * i : -1), loop: (i) => (i < 11 ? 0x18 + 2 * i : -1), bar: 0x2e, flags: 0x2f, adpcm: 0x30, tones: 0x32 },
  3: { ver: 0x63, id: 'FMC', part: (i) => (i < 11 ? 0x02 + 2 * i : 0x18 + 2 * (i - 11)), loop: (i) => (i < 11 ? 0x30 + 2 * i : 0x46 + 2 * (i - 11)), bar: 0x5e, flags: 0x5f, adpcm: 0x60, tones: 0x66 },
  play6: { ver: 0x07, id: 'ELF', part: (i) => (i < 10 ? 0x02 + 2 * i : -1), loop: (i) => (i < 10 ? 0x16 + 2 * i : -1), bar: 0x2a, flags: 0x2b, adpcm: -1, tones: 0x2e },
  1: { ver: 0x23, id: 'FMC', part: (i) => (i < 3 ? 0x02 + 2 * i : i >= 6 && i < 9 ? 0x08 + 2 * (i - 6) : -1), loop: (i) => (i < 3 ? 0x0e + 2 * i : i >= 6 && i < 9 ? 0x14 + 2 * (i - 6) : -1), bar: 0x1a, flags: 0x1b, adpcm: -1, tones: 0x1c },
};

const sjis = (s) => [...Buffer.from(s, 'latin1')];

/**
 * parts: { FM1: [bytes], ... } (a part that is not given has no data: 0xffff); loops: { FM1: index into the part's bytes where it
 * comes back to }; a part with no loop ends for good at its 0x74. tones: arrays of 25 bytes. ssgTones: arrays of 6 bytes.
 * names: { ppz, pvi } (at most 8 bytes each). text: up to three lines. flags: the byte of the flags (2: the PPZ8 is used).
 */
export function buildFmp({ format = 2, parts = {}, loops = {}, tones = [], ssgTones = [], names = {}, text = [], bar = 0x40, flags = 0, withSsgPointer = true } = {}) {
  const f = FORMATS[format];
  const body = new Array(f.tones).fill(0);
  const put16 = (at, v) => { body[at] = v & 255; body[at + 1] = (v >> 8) & 255; };
  for (const t of tones) {
    if (t.length !== 25) throw new Error('a tone is 25 bytes');
    body.push(...t);
  }
  body.push(...new Array(3).fill(0));  // a little padding after the table: not a tone
  PART_NAMES.forEach((name, i) => {
    const slot = f.part(i);
    if (slot < 0) return;
    const data = parts[name];
    if (!data) { put16(slot, 0xffff); put16(f.loop(i), 0xffff); return; }
    const start = body.length;
    put16(slot, start);
    body.push(...data, 0x74);
    put16(f.loop(i), loops[name] === undefined ? 0xffff : start + loops[name]);
  });
  if (f.adpcm >= 0) put16(f.adpcm, 0xffff);
  const ssgAt = body.length;
  for (const t of ssgTones) {
    if (t.length !== 6) throw new Error('an SSG tone is 6 bytes');
    body.push(...t);
  }
  const pad8 = (s) => { const b = sjis(s ?? ''); return [...b, ...new Array(8 - b.length).fill(s ? 0x20 : 0)].slice(0, 8); };
  body.push(...pad8(names.ppz), ...pad8(names.pvi));
  body.push(0, 0);
  put16(body.length - 2, withSsgPointer && ssgTones.length ? ssgAt : 0xffff);
  const mark = body.length;
  body.push(...sjis(f.id), f.ver);
  body.push(...sjis(text.join('\n')), 0);
  body[f.bar] = bar;
  body[f.flags] = flags;
  const out = Uint8Array.from(body);
  out[0] = mark & 255;
  out[1] = mark >> 8;
  return out;
}
