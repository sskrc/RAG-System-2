// KSS songs of our own for the tests of the KSS engine (apps/fm-audio/kss): a KSS file is a memory image and a Z80 program
// that writes the sound chips' registers, so a song here is a few lines of Z80 machine code. Nothing in it is anybody's music.
//
//   const song = buildKss({ code: [...Z.psg(0, 0xfe), ...Z.ret()], play: [...Z.ret()], flags: FLAG.FMPAC })
//
// The header is KSSX's (kssxspec.md of libkss; the original KSS's is the first 0x10 bytes of it).

export const FLAG = { FMPAC: 0x01, SN76489: 0x02, RAM: 0x04, MSX_AUDIO: 0x08, PAL: 0x40 };

const lo = (n) => n & 0xff;
const hi = (n) => (n >> 8) & 0xff;

/** Z80 machine code, a few instructions of it (the ones the songs here need). */
export const Z = {
  ldA: (n) => [0x3e, lo(n)],
  ldB: (n) => [0x06, lo(n)],
  ldHL: (nn) => [0x21, lo(nn), hi(nn)],
  ldDE: (nn) => [0x11, lo(nn), hi(nn)],
  ldBC: (nn) => [0x01, lo(nn), hi(nn)],
  ldMemA: (nn) => [0x32, lo(nn), hi(nn)],
  ldAMem: (nn) => [0x3a, lo(nn), hi(nn)],
  ldHLA: () => [0x77],
  ldAHL: () => [0x7e],
  incHL: () => [0x23],
  incA: () => [0x3c],
  decB: () => [0x05],
  out: (port) => [0xd3, lo(port)],
  ret: () => [0xc9],
  halt: () => [0x76],
  nop: () => [0x00],
  jp: (nn) => [0xc3, lo(nn), hi(nn)],
  jr: (e) => [0x18, lo(e)],
  djnz: (e) => [0x10, lo(e)],
  ldir: () => [0xed, 0xb0],
  // a register write to a chip behind an address port and a data port
  io2: (portA, portD, reg, val) => [0x3e, lo(reg), 0xd3, lo(portA), 0x3e, lo(val), 0xd3, lo(portD)],
  psg: (reg, val) => Z.io2(0xa0, 0xa1, reg, val),
  opll: (reg, val) => Z.io2(0x7c, 0x7d, reg, val),
  opl: (reg, val) => Z.io2(0xc0, 0xc1, reg, val),
  sng: (val) => [0x3e, lo(val), 0xd3, 0x7f],
  mem: (nn, val) => [0x3e, lo(val), 0x32, lo(nn), hi(nn)],
};

/** A KSS file. `code` is the init routine and `play` the routine called each frame, put at `load` and `load + 0x100`. */
export function buildKss({
  load = 0x4000, code = [Z.ret()].flat(), play = [Z.ret()].flat(), data = [], flags = FLAG.FMPAC, banks = [], bankOffset = 1, bank8k = false,
  extra = false, trkMin = 0, trkMax = 0, vols = [0, 0, 0, 0], info = null, initAddr, playAddr, magic = 'KSSX',
} = {}) {
  const body = new Uint8Array(0x100 + Math.max(play.length, 1) + data.length + 0x100);
  body.set(code, 0);
  body.set(play, 0x100);
  body.set(data, 0x200);
  const bodyLen = 0x200 + data.length;
  const extraLen = extra ? 0x10 : 0;
  const header = new Uint8Array(0x10 + extraLen);
  header.set(Buffer.from(magic, 'latin1'), 0);
  header.set([lo(load), hi(load), lo(bodyLen), hi(bodyLen), lo(initAddr ?? load), hi(initAddr ?? load), lo(playAddr ?? load + 0x100), hi(playAddr ?? load + 0x100)], 4);
  header[0x0c] = bankOffset;
  header[0x0d] = (banks.length & 0x7f) | (bank8k ? 0x80 : 0);
  header[0x0e] = extraLen;
  header[0x0f] = flags;
  const bankBytes = banks.reduce((n, b) => n + b.length, 0);
  const infoBytes = info ? infoBlock(info) : new Uint8Array(0);
  if (extra) {
    // the offset is counted from where the data after the headers begins (libkss's scan_info adds 0x10 and the extra header's size to it): the end of the file
    const end = bodyLen + bankBytes + infoBytes.length;
    const infoAt = bodyLen + bankBytes;
    new DataView(header.buffer).setUint32(0x10, info ? infoAt : end, true);
    new DataView(header.buffer).setUint16(0x18, trkMin, true);
    new DataView(header.buffer).setUint16(0x1a, trkMax, true);
    // 0x1c..0x1f are the volumes; the header of the extra block is 0x10 bytes: 0x10..0x1f
    header.set(vols, 0x1c);
  }
  return Buffer.concat([Buffer.from(header), Buffer.from(body.subarray(0, bodyLen)), ...banks.map((b) => Buffer.from(b)), Buffer.from(infoBytes)]);
}

/** The INFO block of KSSX: entries of a song number, a type, the time and the fade in ms, and a title. */
function infoBlock(entries) {
  const parts = [];
  const head = Buffer.alloc(0x10);
  head.write('INFO', 0, 'latin1');
  head.writeUInt16LE(entries.length, 8);
  parts.push(head);
  for (const entry of entries) {
    const row = Buffer.alloc(10);
    row[0] = entry.song;
    row[1] = entry.type ?? 0;
    row.writeInt32LE(entry.timeMs ?? 0, 2);
    row.writeInt32LE(entry.fadeMs ?? 0, 6);
    parts.push(row, Buffer.from(`${entry.title}\0`, 'latin1'));
  }
  return Buffer.concat(parts);
}

/** A triangle wave of 32 signed bytes, the SCC's wave memory. */
export const TRIANGLE = Array.from({ length: 32 }, (_, i) => (i < 16 ? i * 16 - 128 : (31 - i) * 16 - 128) & 0xff);

/** PSG tone 0 on, an SCC channel on, an FM channel (the violin) on: the first song most tests play. The play routine moves the PSG's tone each frame. */
export function threeChipSong(extra = {}) {
  const init = [
    ...Z.psg(0, 0xfe), ...Z.psg(1, 0), ...Z.psg(7, 0x3e), ...Z.psg(8, 0x0f),
    ...Z.mem(0x9000, 0x3f),
    // the wave, copied from the table at 0x4300 to the SCC's wave memory 0x9800
    ...Z.ldHL(0x4300), ...Z.ldDE(0x9800), ...Z.ldBC(32), ...Z.ldir(),
    ...Z.mem(0x9880, 0x70), ...Z.mem(0x9881, 0x01), ...Z.mem(0x988a, 0x0f), ...Z.mem(0x988f, 0x01),
    ...Z.opll(0x30, 0x10), ...Z.opll(0x10, 0x20), ...Z.opll(0x20, 0x16),
    ...Z.ret(),
  ];
  const play = [...Z.ldAMem(0xc000), ...Z.incA(), ...Z.ldMemA(0xc000), ...Z.ldB(0), ...Z.ldA(0), ...Z.out(0xa0), ...Z.ldAMem(0xc000), ...Z.out(0xa1), ...Z.ret()];
  const data = new Uint8Array(0x100 + 32);
  data.set(TRIANGLE, 0x100);
  return buildKss({ code: init, play, data, flags: FLAG.FMPAC, ...extra });
}

/** An OPL (the Y8950 of MSX-AUDIO) channel 0 with a tone and a key on, and the PSG silent. */
export function oplSong(extra = {}) {
  const init = [
    ...Z.opl(0x01, 0x20), ...Z.opl(0x20, 0x01), ...Z.opl(0x23, 0x01), ...Z.opl(0x40, 0x10), ...Z.opl(0x43, 0x00),
    ...Z.opl(0x60, 0xf0), ...Z.opl(0x63, 0xf0), ...Z.opl(0x80, 0x77), ...Z.opl(0x83, 0x07), ...Z.opl(0xc0, 0x01),
    ...Z.opl(0xa0, 0x98), ...Z.opl(0xb0, 0x31), ...Z.ret(),
  ];
  return buildKss({ code: init, flags: FLAG.MSX_AUDIO, ...extra });
}

/** The SN76489 (a Master System's PSG): tone 0 at 0xfe, the volume full, tone 1 a fifth up, the noise; the Game Gear's stereo register wide open. */
export function sngSong(extra = {}) {
  const init = [
    ...Z.ldA(0xff), ...Z.out(0x06),
    ...Z.sng(0x8e), ...Z.sng(0x0f), ...Z.sng(0x90),
    ...Z.sng(0xae), ...Z.sng(0x0a), ...Z.sng(0xb2),
    ...Z.sng(0xe5), ...Z.sng(0xf4),
    ...Z.ret(),
  ];
  return buildKss({ code: init, flags: FLAG.SN76489 | 0x04, ...extra });
}

/** A song whose wave is in a bank: the init routine switches the bank in (OUT (0xFE)) and copies the wave from it to the SCC. */
export function bankedSong(extra = {}) {
  const init = [
    ...Z.mem(0x9000, 0x3f),
    ...Z.ldA(1), ...Z.out(0xfe),
    ...Z.ldHL(0x8100), ...Z.ldDE(0x9800), ...Z.ldBC(32), ...Z.ldir(),
    ...Z.mem(0x9880, 0x40), ...Z.mem(0x9881, 0x01), ...Z.mem(0x988a, 0x0f), ...Z.mem(0x988f, 0x01),
    ...Z.ret(),
  ];
  const bank = new Uint8Array(0x4000);
  bank.set(TRIANGLE, 0x100);
  return buildKss({ code: init, flags: FLAG.FMPAC, banks: [bank], bankOffset: 1, ...extra });
}

/** A song that says it has stopped: the extension I/O port opened (0x40: 0x7f) and the stop port (0x41) written. */
export function stoppingSong(extra = {}) {
  const init = [...Z.psg(0, 0xfe), ...Z.psg(7, 0x3e), ...Z.psg(8, 0x0f), ...Z.ret()];
  const play = [...Z.ldA(0x7f), ...Z.out(0x40), ...Z.ldA(1), ...Z.out(0x41), ...Z.ret()];
  return buildKss({ code: init, play, ...extra });
}

/**
 * An MGS file (MGSDRV's song: the layout is the public analysis of it, digital-sound-antiques/mgsc `mgs-format.md`, which this reads as a person would): the ASCII header
 * (`MGS` + the version + CR LF + the title + CR LF + 0x1A), the binary header (a 0 marker, the flags, the tempo, the offsets of the 18 tracks from the start of the header),
 * then track 0 (voices, envelopes, waves) and tracks 1 to 17, each ended by 0xFF. Tracks 1-3 are the PSG, 4-8 the SCC, 9 and up the FM (mode 0). A track not given points at a lone 0xFF.
 * Nothing in the songs here is anybody's music.
 */
export function buildMgs({ title = 'test', version = '313', flags = 0, tempo = 120, track0 = [0xff], tracks = {}, ascii = null } = {}) {
  const head = ascii ?? Buffer.concat([Buffer.from(`MGS${version}\r\n${title}\r\n`, 'latin1'), Buffer.from([0x1a])]);
  const binHeaderLen = 4 + 18 * 2;
  const bodies = [Buffer.from(track0), Buffer.from([0xff])];
  const offsets = [];
  let at = binHeaderLen;
  offsets.push(at);
  at += bodies[0].length;
  const emptyAt = at;
  at += 1;
  for (let t = 1; t <= 17; t++) {
    if (tracks[t]) {
      offsets.push(at);
      const body = Buffer.from(tracks[t]);
      bodies.push(body);
      at += body.length;
    } else offsets.push(emptyAt);
  }
  const binHeader = Buffer.alloc(binHeaderLen);
  binHeader[0] = 0;
  binHeader[1] = flags;
  binHeader.writeUInt16LE(tempo, 2);
  offsets.forEach((o, i) => binHeader.writeUInt16LE(o, 4 + i * 2));
  return Buffer.concat([head, binHeader, bodies[0], bodies[1], ...bodies.slice(2)]);
}

/** A PSG tune on track 1 (v15, octave 4: C E G and a rest), an SCC tune on track 4 (a triangle wave of track 0), an FM tune on track 9: the first MGS song the tests play. */
export function mgsThreeTracks(extra = {}) {
  const note = (n, len) => [0x20 | n, len];
  const tune = (voice) => [...voice, 0xcf, 0xd3, ...note(0, 48), ...note(4, 48), ...note(7, 96), 0x2c, 24, ...note(0, 48), 0xff];
  return buildMgs({
    track0: [0x03, 0x00, ...TRIANGLE, 0xff],
    tracks: { 1: tune([]), 4: tune([0x80]), 9: tune([0x81]) },
    ...extra,
  });
}

/** FM 6 voices and the rhythm (mode 1: the flag's bit 0): a bass drum and a hi-hat on track 15 (the rhythm's), and an FM tune. */
export function mgsRhythm(extra = {}) {
  const rhythm = [0xcf, 0xb0 | 0x10, 0xa1, 0x2c, 12, 0xb0 | 0x08, 0xa1, 0x2c, 12, 0xb0 | 0x10, 0xff];
  const fm = [0x81, 0xcc, 0xd3, 0x20, 48, 0x24, 48, 0x27, 96, 0xff];
  return buildMgs({ flags: 0x01, track0: [0xff], tracks: { 9: fm, 15: rhythm }, ...extra });
}

/** The songs the golden PCM is made of (kss-test/golden-from-reference.mjs makes the reference's PCM of each: the engine's must be the same bytes). */
export function goldenCases() {
  const info = [{ song: 0, title: 'First', timeMs: 5000, fadeMs: 1000 }, { song: 1, title: 'Second' }];
  return [
    { name: 'three-chips', song: threeChipSong(), frames: 48000 * 3 },
    { name: 'three-chips-mask-psg1', song: threeChipSong(), frames: 48000 * 2, mask: [1, 0] },
    { name: 'three-chips-mask-scc-opll', song: threeChipSong(), frames: 48000 * 2, mask: [0x1f << 3 | 0x3fff << 8, 0] },
    { name: 'opl', song: oplSong(), frames: 48000 * 2 },
    { name: 'sn76489', song: sngSong(), frames: 48000 * 2 },
    { name: 'banked', song: bankedSong(), frames: 48000 * 2 },
    { name: 'kssx-info', song: threeChipSong({ extra: true, trkMin: 0, trkMax: 1, vols: [0x10, 0xf0, 0x00, 0x00], info }), frames: 48000 * 2 },
    // MGS songs: played by the MGSDRV the engine holds; the reference is given the same driver's bytes from a file (golden-from-reference.mjs: `mgsdrv: true`)
    { name: 'mgs-three-tracks', song: mgsThreeTracks(), frames: 48000 * 4, mgsdrv: true },
    { name: 'mgs-three-tracks-mask-psg', song: mgsThreeTracks(), frames: 48000 * 2, mask: [7, 0], mgsdrv: true },
    { name: 'mgs-three-tracks-mask-scc-opll', song: mgsThreeTracks(), frames: 48000 * 2, mask: [0x1f << 3 | 0x3fff << 8, 0], mgsdrv: true },
    { name: 'mgs-rhythm-mode', song: mgsRhythm(), frames: 48000 * 3, mgsdrv: true },
  ];
}
