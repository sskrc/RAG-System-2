// Voices and files of our own for the tests of the SysEx voice engine: the 128 bytes of a bulk dump's voice for each machine, and the dumps and the
// single voice around them (fm-music-viewer-f14a-2026-11-15.md). The layouts are the engine's (apps/fm-audio/syx/wrapper.cpp, syxVoice.ts); no real
// voice of a manufacturer is in the repository, only what is made here.

const clamp7 = (v) => v & 0x7f;

/** A DX7 voice (the bulk dump's 128 bytes) from the fields a test cares for; the rest is a neutral voice. */
export function dx7Voice(o = {}) {
  const b = new Uint8Array(128);
  const ops = o.ops ?? [];
  for (let i = 0; i < 6; i++) {
    // OP6 first in the dump: `ops[0]` is OP1 of the screen, which is the last
    const p = { rates: [99, 99, 99, 99], levels: [99, 99, 99, 0], out: 0, coarse: 1, fine: 0, detune: 7, mode: 0, ams: 0, kvs: 0, rs: 0, bp: 39, ld: 0, rd: 0, lc: 0, rc: 0, ...(ops[5 - i] ?? {}) };
    const at = i * 17;
    for (let k = 0; k < 4; k++) { b[at + k] = clamp7(p.rates[k]); b[at + 4 + k] = clamp7(p.levels[k]); }
    b[at + 8] = clamp7(p.bp); b[at + 9] = clamp7(p.ld); b[at + 10] = clamp7(p.rd);
    b[at + 11] = (p.lc & 3) | ((p.rc & 3) << 2);
    b[at + 12] = (p.rs & 7) | ((p.detune & 15) << 3);
    b[at + 13] = (p.ams & 3) | ((p.kvs & 7) << 2);
    b[at + 14] = clamp7(p.out);
    b[at + 15] = (p.mode & 1) | ((p.coarse & 31) << 1);
    b[at + 16] = clamp7(p.fine);
  }
  const peg = o.pitchEg ?? { rates: [99, 99, 99, 99], levels: [50, 50, 50, 50] };
  for (let k = 0; k < 4; k++) { b[102 + k] = clamp7(peg.rates[k]); b[106 + k] = clamp7(peg.levels[k]); }
  b[110] = (o.algorithm ?? 0) & 31;
  b[111] = ((o.feedback ?? 0) & 7) | (((o.oscSync ?? 1) & 1) << 3);
  const lfo = { speed: 35, delay: 0, pmd: 0, amd: 0, sync: 1, wave: 0, ...(o.lfo ?? {}) };
  b[112] = clamp7(lfo.speed); b[113] = clamp7(lfo.delay); b[114] = clamp7(lfo.pmd); b[115] = clamp7(lfo.amd);
  b[116] = (lfo.sync & 1) | ((lfo.wave & 7) << 1) | (((o.pms ?? 0) & 7) << 4);
  b[117] = (o.transpose ?? 24) & 0x7f;
  const name = (o.name ?? 'INIT VOICE').padEnd(10, ' ').slice(0, 10);
  for (let k = 0; k < 10; k++) b[118 + k] = name.charCodeAt(k) & 0x7f;
  return b;
}

/** A four-operator voice (the VMEM voice): the operators in the dump's order, OP4 OP2 OP3 OP1. */
export function tx81zVoice(o = {}) {
  const b = new Uint8Array(128);
  const ops = o.ops ?? [];
  const numbers = [4, 2, 3, 1];
  for (let k = 0; k < 4; k++) {
    const p = { ar: 31, d1r: 0, d2r: 0, rr: 15, d1l: 0, ls: 0, ame: 0, ebs: 0, kvs: 0, out: 0, crs: 4, rs: 0, det: 3, fix: 0, fixrg: 0, fine: 0, osw: 0, shft: 0, ...(ops[numbers[k] - 1] ?? {}) };
    const at = k * 10;
    b[at] = p.ar & 0x7f; b[at + 1] = p.d1r & 0x7f; b[at + 2] = p.d2r & 0x7f; b[at + 3] = p.rr & 0x7f; b[at + 4] = p.d1l & 0x7f; b[at + 5] = p.ls & 0x7f;
    b[at + 6] = ((p.ame & 1) << 6) | ((p.ebs & 7) << 3) | (p.kvs & 7);
    b[at + 7] = p.out & 0x7f; b[at + 8] = p.crs & 0x7f;
    b[at + 9] = ((p.rs & 3) << 3) | (p.det & 7);
    b[73 + k * 2] = ((p.shft & 3) << 4) | ((p.fix & 1) << 3) | (p.fixrg & 7);
    b[74 + k * 2] = ((p.osw & 7) << 4) | (p.fine & 15);
  }
  b[40] = (((o.sync ?? 0) & 1) << 6) | (((o.feedback ?? 0) & 7) << 3) | ((o.algorithm ?? 0) & 7);
  const lfo = { speed: 0, delay: 0, pmd: 0, amd: 0, wave: 2, ...(o.lfo ?? {}) };
  b[41] = lfo.speed & 0x7f; b[42] = lfo.delay & 0x7f; b[43] = lfo.pmd & 0x7f; b[44] = lfo.amd & 0x7f;
  b[45] = (((o.pms ?? 0) & 7) << 4) | (((o.ams ?? 0) & 3) << 2) | (lfo.wave & 3);
  b[46] = (o.transpose ?? 24) & 0x7f;
  b[47] = (o.bend ?? 2) & 0x7f;
  b[48] = 0x08;
  b[49] = 0; b[50] = 0;
  const name = (o.name ?? 'INIT VOICE').padEnd(10, ' ').slice(0, 10);
  for (let k = 0; k < 10; k++) b[57 + k] = name.charCodeAt(k) & 0x7f;
  b.set([99, 99, 99, 50, 50, 50], 67);
  b[81] = (o.reverb ?? 0) & 7;
  return b;
}

export const checksum = (data) => (-data.reduce((sum, v) => sum + v, 0)) & 0x7f;

/** A bulk dump of 32 voices (fewer are padded with `fill`, a voice). `kind`: 'dx7' (format 09) or 'tx81z' (format 04). */
export function bulkDump(kind, voices, { channel = 0, fill, countBytes } = {}) {
  const data = new Uint8Array(32 * 128);
  for (let i = 0; i < 32; i++) data.set(voices[i] ?? fill ?? voices[0], i * 128);
  const header = kind === 'dx7' ? [0xf0, 0x43, channel, 0x09, 0x20, 0x00] : [0xf0, 0x43, channel, 0x04, ...(countBytes ?? [0x20, 0x00])];
  return Uint8Array.from([...header, ...data, checksum(data), 0xf7]);
}

/** The DX7's one-voice dump: the voice expanded to 155 parameters (the packed voice's inverse, msfa's UnpackPatch's own). */
export function singleDump(packed, { channel = 0 } = {}) {
  const e = new Uint8Array(155);
  for (let i = 0; i < 6; i++) {
    const o = i * 21, b = i * 17;
    for (let k = 0; k < 11; k++) e[o + k] = packed[b + k];
    e[o + 11] = packed[b + 11] & 3; e[o + 12] = (packed[b + 11] >> 2) & 3;
    e[o + 13] = packed[b + 12] & 7; e[o + 20] = packed[b + 12] >> 3;
    e[o + 14] = packed[b + 13] & 3; e[o + 15] = packed[b + 13] >> 2;
    e[o + 16] = packed[b + 14];
    e[o + 17] = packed[b + 15] & 1; e[o + 18] = packed[b + 15] >> 1;
    e[o + 19] = packed[b + 16];
  }
  for (let k = 0; k < 9; k++) e[126 + k] = packed[102 + k];
  e[135] = packed[111] & 7; e[136] = packed[111] >> 3;
  for (let k = 0; k < 4; k++) e[137 + k] = packed[112 + k];
  e[141] = packed[116] & 1; e[142] = (packed[116] >> 1) & 7; e[143] = packed[116] >> 4;
  for (let k = 0; k < 11; k++) e[144 + k] = packed[117 + k];
  return Uint8Array.from([0xf0, 0x43, channel, 0x00, 0x01, 0x1b, ...e, checksum(e), 0xf7]);
}

export const toHex = (bytes) => Buffer.from(bytes).toString('hex');
