// Builds small PMD files of our own for the tests (public domain: CC0, like the rest of
// this directory's own work). Only what the tests need: notes, rests, a tone, the volume,
// the tempo, a loop mark, the end, a tone table, the text, and the name of a PPC.
//
// What the format is, as 98fmplayer's driver reads it (fmdriver_pmd.c, pmd_data_init and
// pmd_get_memo), in the file (byte 0 is the chip, 0 for the YM2608; `data` below is the file from byte 1):
//   data[0x00..0x15]  the start of the 11 parts: FM1-6, SSG1-3, ADPCM, rhythm (u16 each)
//   data[0x16]        the rhythm pattern table (u16);  data[0x18] the tone table (u16)
//   data[0x1a..]      the parts. A part is commands: a note is (octave << 4 | note), length;
//                     0x0f is a rest; 0xff n tone; 0xfd v volume; 0xfc t the tempo (timer B);
//                     0xf6 marks where the part comes back to; 0x80 ends it.
//   before the tone table: the memo table (u16), then 0x40 0xfe; the memo table is u16 pointers
//                     to strings: the PPC name, the title, the composer, the arranger
//   the tone table    26 bytes a tone: number; DT/ML x4; TL x4; KS/AR x4; AM/DR x4; SR x4; SL/RR x4; FB/ALG
//   then `00 ff` and the strings (what the compiler of pmdc lays out)
const PARTS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];

export const note = (octave, n, length) => [(octave << 4) | n, length];
export const rest = (length) => [0x0f, length];
export const tone = (id) => [0xff, id];
export const volume = (v) => [0xfd, v];
export const tempo = (timerB) => [0xfc, timerB];
export const loopMark = () => [0xf6];
export const end = () => [0x80];
export const C = 0, Cs = 1, D = 2, Ds = 3, E = 4, F = 5, Fs = 6, G = 7, Gs = 8, A = 9, As = 10, B = 11;

/** A tone as the file stores it. ops: four {ar, dr, sr, rr, sl, tl, ks, ml, dt, am}. */
export function toneBytes(id, alg, fb, ops) {
  const out = [id];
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

const latin = (s) => [...Buffer.from(s, 'latin1'), 0];

/**
 * parts: { A: [bytes] or (address) => [bytes], ... }; a part that is not given is a lone 0x80.
 * tones: arrays of 26 bytes. text: {title, composer, arranger, ppc}.
 */
export function buildSong({ parts = {}, tones = [], text = {}, tonePtrOverride } = {}) {
  const body = []; // data, from data[0]
  const put16 = (at, v) => { body[at] = v & 255; body[at + 1] = (v >> 8) & 255; };
  const header = 0x1a;
  body.length = header;
  body.fill(0);
  let at = header;
  const endOnly = at; // the shared lone end
  body[at++] = 0x80;
  const starts = [];
  for (const name of PARTS) {
    const bytes = parts[name];
    if (!bytes) {
      starts.push(endOnly);
      continue;
    }
    starts.push(at);
    // A part may be given as a function of its own address (a jump to itself needs it).
    for (const b of typeof bytes === 'function' ? bytes(at) : bytes) body[at++] = b;
  }
  starts.forEach((s, i) => put16(i * 2, s));
  put16(0x16, endOnly); // no rhythm patterns
  // memo table pointer + flags, tone table, the strings
  const memoSlot = at;
  at += 4;
  const tonePtr = at;
  for (const t of tones) for (const b of t) body[at++] = b;
  body[at++] = 0x00;
  body[at++] = 0xff;
  const strings = [text.ppc ?? '', text.title ?? '', text.composer ?? '', text.arranger ?? ''];
  const ptrs = [];
  for (const s of strings) {
    ptrs.push(at);
    for (const b of latin(s)) body[at++] = b;
  }
  const memoTable = at;
  for (const p of ptrs) { put16(at, p); at += 2; }
  put16(at, 0); at += 2;
  put16(memoSlot, memoTable);
  body[memoSlot + 2] = 0x40;
  body[memoSlot + 3] = 0xfe;
  put16(0x18, tonePtrOverride ?? tonePtr);
  return Uint8Array.from([0, ...body]);
}
