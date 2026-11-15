// Builds small MDX and PDX files of our own for the tests (public domain: CC0, like the rest of this directory's own work). The
// layout is what mdxmini reads (src/mdxfile.c, src/pdxfile.c, src/mdxmml_ym2151.c), in the file:
//   MDX   the title (Shift_JIS), CR LF 0x1a, the name of the PDX file ended by 0, and from the byte after that ("base"):
//         the offset of the voices (u16, big endian, from base), the offset of each track's data (u16, from base; 9 tracks,
//         8 of FM and 1 of PCM, or 16 when the first track starts with 0xe8: the PCM8 mode, 8 FM and 8 PCM), the tracks' data
//         and the voices. A voice is 27 bytes: its number, FL/CON, the slot mask, then four of each of DT1/MUL, TL, KS/AR,
//         AME/D1R, DT2/D2R, SL/RR (the slots in the chip's register order: M1 M2 C1 C2).
//   a track's data  commands: 0x00..0x7f a rest of n+1 ticks; 0x80..0xdf a note (n = octave * 12 + semitone) and its length
//         (ticks - 1); 0xff tempo (timer B), 0xfd voice, 0xfc pan, 0xfb volume, 0xf6 n 0 the start of a loop, 0xf5 and the offset
//         (backwards, u16) the end of it, 0xf1 0 the end of the track (0xf1 and an offset: back to there, for ever)
//   PDX   96 tones of 8 bytes in each bank of 768: the address and the length of the ADPCM (u32 big endian each), then the data
export const REST = (ticks) => [ticks - 1];
export const NOTE = (octave, semitone, ticks) => [0x80 + octave * 12 + semitone, ticks - 1];
export const TEMPO = (timerB) => [0xff, timerB];
export const VOICE = (n) => [0xfd, n];
export const PAN = (p) => [0xfc, p];
export const VOLUME = (v) => [0xfb, v];
export const SET_OPM = (reg, value) => [0xfe, reg, value];
export const SET_FREQ = (v) => [0xed, v];
export const DETUNE = (v) => [0xf3, (v >> 8) & 255, v & 255];
export const PORTAMENTO = (v) => [0xf2, (v >> 8) & 255, v & 255];
export const QUANTIZE = (q) => [0xf8, q];
export const LFO_DELAY = (d) => [0xe9, d];
export const END = () => [0xf1, 0x00];
export const PCM8_MODE = () => [0xe8];
export const SYNC_SEND = (track) => [0xef, track];
export const SYNC_RECV = () => [0xee];
/** A software pitch LFO (wave, period, depth), or off/on with 0x80/0x81 as the command's own argument. */
export const PLFO = (wave, period, depth) => [0xec, wave, (period >> 8) & 255, period & 255, (depth >> 8) & 255, depth & 255];
export const ALFO = (wave, period, depth) => [0xeb, wave, (period >> 8) & 255, period & 255, (depth >> 8) & 255, depth & 255];
export const HLFO = (wave, speed, pmd, amd, sens) => [0xea, wave, speed, pmd, amd, sens];
export const PLFO_ON = (on) => [0xec, on ? 0x81 : 0x80];
export const FADE_OUT = (speed) => [0xe7, 0x01, speed];
export const KEYOFF = () => [0xf7];
export const C = 0, Cs = 1, D = 2, Ds = 3, E = 4, F = 5, Fs = 6, G = 7, Gs = 8, A = 9, As = 10, B = 11;

/** A loop: `times` repeats of `body` (the bytes of the loop's start and end are put round it). */
export function loop(times, body) {
  const inner = body.flat();
  // the end command (3 bytes) is at the offset of the start's end plus the body; its operand goes back to the start (distance from the end command to the start command)
  const distance = inner.length + 3;
  const back = (0x10000 - distance) & 0xffff;
  return [0xf6, times, 0, ...inner, 0xf5, back >> 8, back & 255];
}

/** A track that comes back to its first byte for ever after `body` (so its loop count rises). */
export function forever(body) {
  const inner = body.flat();
  const back = (0x10000 - (inner.length + 3)) & 0xffff;
  return [...inner, 0xf1, back >> 8, back & 255];
}

/** A voice: ops are four {dt1, mul, tl, ks, ar, ame, d1r, dt2, d2r, sl, rr} in register order. */
export function voiceBytes(num, { fl = 0, con = 7, slotMask = 15, ops }) {
  const out = [num, ((fl & 7) << 3) | (con & 7), slotMask];
  for (const o of ops) out.push((((o.dt1 ?? 0) & 7) << 4) | ((o.mul ?? 1) & 15));
  for (const o of ops) out.push((o.tl ?? 0) & 127);
  for (const o of ops) out.push((((o.ks ?? 0) & 3) << 6) | ((o.ar ?? 31) & 31));
  for (const o of ops) out.push((((o.ame ?? 0) & 1) << 7) | ((o.d1r ?? 0) & 31));
  for (const o of ops) out.push((((o.dt2 ?? 0) & 3) << 6) | ((o.d2r ?? 0) & 31));
  for (const o of ops) out.push((((o.sl ?? 0) & 15) << 4) | ((o.rr ?? 7) & 15));
  return out;
}

/** A sine: algorithm 7 (four carriers), only the fourth sounds. */
export const SINE = { fl: 0, con: 7, slotMask: 15, ops: [{ tl: 127 }, { tl: 127 }, { tl: 127 }, { tl: 0 }] };
/** A bell-like two-operator tone (modulator into carrier, algorithm 4 has two pairs; this uses 4: M1 -> C1 and M2 -> C2). */
export const BELL = {
  fl: 3, con: 4, slotMask: 15,
  ops: [
    { tl: 30, mul: 3, ar: 31, d1r: 12, sl: 4, rr: 5 },
    { tl: 36, mul: 7, ar: 31, d1r: 14, sl: 6, rr: 6, dt1: 1 },
    { tl: 0, mul: 1, ar: 28, d1r: 6, d2r: 2, sl: 3, rr: 7 },
    { tl: 0, mul: 2, ar: 30, d1r: 8, d2r: 3, sl: 5, rr: 8, dt2: 1 },
  ],
};
/** A tone with a hardware LFO's amplitude on the carrier. */
export const WOBBLE = {
  fl: 5, con: 5, slotMask: 15,
  ops: [
    { tl: 24, mul: 1, ar: 31, d1r: 8, sl: 2, rr: 5 },
    { tl: 0, mul: 1, ar: 31, d1r: 4, sl: 1, rr: 5, ame: 1 },
    { tl: 0, mul: 2, ar: 25, d1r: 5, d2r: 2, sl: 1, rr: 5, ame: 1, dt1: 2 },
    { tl: 0, mul: 1, ar: 31, d1r: 6, sl: 2, rr: 6, ame: 1, ks: 1 },
  ],
};

/**
 * title: text (Shift_JIS bytes as latin1). pdx: the name field as written (with or without .pdx). tracks: an array of byte arrays
 * (index 0..8, or 0..15 with the PCM8 mode); a track that is not given is `f1 00`. voices: [{ num, voice }] with `voice` as above.
 */
export function buildMdx({ title = '', pdx = '', tracks = [], voices = [], pcm8 = false } = {}) {
  const count = pcm8 ? 16 : 9;
  const head = [...Buffer.from(title, 'latin1'), 0x0d, 0x0a, 0x1a, ...Buffer.from(pdx, 'latin1'), 0];
  const headerSize = 2 + 2 * count;
  const stub = [0xf1, 0x00];
  const body = [];
  const offsets = [];
  const stubAt = headerSize;
  body.push(...stub);
  for (let t = 0; t < count; t++) {
    let data = tracks[t];
    if (t === 0 && pcm8) data = [0xe8, ...(data ?? stub)];
    if (!data) {
      offsets.push(stubAt);
    } else {
      offsets.push(headerSize + body.length);
      for (const byte of data.flat()) body.push(byte);
    }
  }
  const voiceAt = headerSize + body.length;
  for (const { num, voice } of voices) body.push(...voiceBytes(num, voice));
  const header = [voiceAt >> 8, voiceAt & 255];
  for (const o of offsets) header.push(o >> 8, o & 255);
  return Uint8Array.from(head.concat(header, body));
}

/**
 * A PDX: `tones` is a list of { bank, index, data } (the ADPCM bytes). The table of each bank is 96 tones of 8 bytes; the data
 * follows the tables of all the banks used.
 */
export function buildPdx(tones = []) {
  const banks = tones.reduce((n, t) => Math.max(n, (t.bank ?? 0) + 1), 1);
  const table = new Uint8Array(768 * banks);
  const dataParts = [];
  let at = table.length;
  for (const t of tones) {
    const row = (t.bank ?? 0) * 768 + t.index * 8;
    const size = t.data.length;
    table.set([at >>> 24, (at >> 16) & 255, (at >> 8) & 255, at & 255, size >>> 24, (size >> 16) & 255, (size >> 8) & 255, size & 255], row);
    dataParts.push(Uint8Array.from(t.data));
    at += size;
  }
  const out = new Uint8Array(at);
  out.set(table, 0);
  let p = table.length;
  for (const d of dataParts) { out.set(d, p); p += d.length; }
  return out;
}

/** Deterministic ADPCM bytes: a decaying noise burst-like pattern from a small generator (the sound does not matter to the tests). */
export function adpcmNoise(length, seed = 1) {
  const out = new Uint8Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s >>> 24) & 0xff;
  }
  return out;
}

/** The PDX of the songs above: three tones in bank 0 and one in bank 1. */
export function samplePdx() {
  return buildPdx([
    { bank: 0, index: 0, data: adpcmNoise(3000, 1) },
    { bank: 0, index: 1, data: adpcmNoise(2200, 2) },
    { bank: 0, index: 2, data: adpcmNoise(1500, 3) },
    { bank: 1, index: 0, data: adpcmNoise(2500, 4) },
  ]);
}

/** A small set of songs of our own, by name: what the native reference run and the tests use. */
export function sampleSongs() {
  const melody = (voiceNo) => [
    VOICE(voiceNo), VOLUME(12), PAN(3),
    ...loop(2, [NOTE(4, C, 12), NOTE(4, E, 12), NOTE(4, G, 12), REST(6), NOTE(5, C, 24), REST(12)]),
  ];
  const bass = (voiceNo) => [VOICE(voiceNo), VOLUME(10), PAN(1), ...loop(4, [NOTE(2, C, 24), NOTE(2, G, 24)])];
  return {
    // FM only, ends by itself after the notes
    'fm-ends': buildMdx({
      title: 'fm ends',
      tracks: [
        [TEMPO(0xc8), ...melody(0), ...END()],
        [TEMPO(0xc8), ...bass(1), ...END()],
        [...melody(2), ...END()],
      ],
      voices: [{ num: 0, voice: SINE }, { num: 1, voice: BELL }, { num: 2, voice: WOBBLE }],
    }),
    // two tracks that come round for ever: the loop count rises
    'fm-loops': buildMdx({
      title: 'fm loops',
      tracks: [
        forever([TEMPO(0xb4), VOICE(1), VOLUME(13), PAN(3), NOTE(4, C, 16), NOTE(4, D, 16), NOTE(4, E, 16), NOTE(4, G, 16)]),
        forever([VOICE(0), VOLUME(9), PAN(2), NOTE(3, C, 32), NOTE(3, G, 32)]),
        forever([VOICE(2), VOLUME(10), PAN(1), NOTE(5, E, 24), REST(8), NOTE(5, G, 24), REST(8)]),
      ],
      voices: [{ num: 0, voice: SINE }, { num: 1, voice: BELL }, { num: 2, voice: WOBBLE }],
    }),
    // one PCM track (the ninth) with the PDX that is named; the FM tracks play with it
    'pcm-basic': buildMdx({
      title: 'pcm basic',
      pdx: 'PCMTEST',
      tracks: [
        [TEMPO(0xc8), ...melody(0), ...END()],
        [...bass(1), ...END()],
        undefined, undefined, undefined, undefined, undefined, undefined,
        [VOLUME(14), PAN(3), SET_FREQ(4), ...loop(3, [NOTE(0, 0, 20), REST(10), NOTE(0, 1, 20), REST(10), VOLUME(8), NOTE(0, 2, 30), VOLUME(14)]), SET_FREQ(2), NOTE(0, 0, 20), SET_FREQ(5), NOTE(0, 1, 20), ...END()],
      ],
      voices: [{ num: 0, voice: SINE }, { num: 1, voice: BELL }],
    }),
    // the PCM8 mode: eight PCM tracks, with banks of the PDX (the voice command picks the bank)
    'pcm8-mode': buildMdx({
      title: 'pcm8 mode',
      pdx: 'pcmtest.pdx',
      pcm8: true,
      tracks: [
        [TEMPO(0xc0), ...melody(0), ...END()],
        undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        [VOLUME(15), PAN(1), SET_FREQ(3), NOTE(0, 0, 24), REST(8), VOICE(1), NOTE(0, 0, 24), ...END()],
        [VOLUME(12), PAN(2), SET_FREQ(4), REST(4), NOTE(0, 1, 24), REST(8), NOTE(0, 2, 24), ...END()],
        [VOLUME(10), PAN(3), SET_FREQ(1), NOTE(0, 2, 40), ...END()],
      ],
      voices: [{ num: 0, voice: SINE }],
    }),
    // portamento, detune, the software LFO, the hardware LFO, direct writes, quantize
    'fm-effects': buildMdx({
      title: 'fm effects',
      tracks: [
        forever([
          TEMPO(0xc0), VOICE(1), VOLUME(12), PAN(3), DETUNE(24), QUANTIZE(6),
          PLFO(1, 24, 0x0300), NOTE(4, C, 24), PLFO(2, 36, 0x0200), NOTE(4, E, 24), PLFO_ON(false),
          PORTAMENTO(-96), NOTE(4, G, 32), PORTAMENTO(0), NOTE(5, C, 16), REST(8),
        ]),
        forever([
          VOICE(2), VOLUME(11), PAN(3), HLFO(2, 0x40, 0x10, 0x20, 0x32), SET_OPM(0x0f, 0x8d),
          ALFO(1, 20, 0x0100), NOTE(3, C, 48), NOTE(3, G, 48),
        ]),
      ],
      voices: [{ num: 1, voice: BELL }, { num: 2, voice: WOBBLE }],
    }),
  };
}
