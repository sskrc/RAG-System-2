// Compares the WASM's PCM with the native Furnace's (fm-music-viewer-f10-2026-11-20.md): the command line player's `-output` WAV of a fixture (16-bit, 44100 Hz, one
// pass of the song) against the frames the WASM renders for the same module. Furnace's own conversion to 16 bits is the native's; the wrapper's is
// the WASM's, so a difference of one step is the roundings' and nothing else is allowed.
//
//   node compare-native.mjs <wav dir>     (reference.sh makes the WAVs)
import fs from 'node:fs';
import path from 'node:path';

import { Furnace, fixture } from './furnace-client.mjs';

const dir = process.argv[2];
if (!dir) throw new Error('usage: compare-native.mjs <dir of the native WAVs: <fixture>.wav>');

/** The 16-bit samples of a PCM WAV file (the `data` chunk). */
function samplesOf(file) {
  const b = fs.readFileSync(file);
  assertTag(b, 0, 'RIFF');
  let at = 12;
  while (at + 8 <= b.length) {
    const tag = b.toString('latin1', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (tag === 'fmt ') {
      if (b.readUInt16LE(at + 8) !== 1 || b.readUInt16LE(at + 10) !== 2 || b.readUInt32LE(at + 12) !== 44100 || b.readUInt16LE(at + 22) !== 16) throw new Error(`${file}: not 16-bit stereo 44100 Hz PCM`);
    }
    if (tag === 'data') return new Int16Array(b.buffer.slice(b.byteOffset + at + 8, b.byteOffset + at + 8 + size));
    at += 8 + size + (size & 1);
  }
  throw new Error(`${file}: no data chunk`);
}
function assertTag(b, at, tag) {
  if (b.toString('latin1', at, at + 4) !== tag) throw new Error(`not a ${tag} file`);
}

const f = await Furnace.create();
let worst = 0;
for (const name of ['genesis.fur', 'genesis.dmf', 'genesis-nes.fur', 'genesis-nes-pcspkr.fur']) {
  const native = samplesOf(path.join(dir, `${name}.wav`));
  const frames = Math.min(native.length / 2, 44100 * 3);
  if (f.load(fixture(name)) !== 0) throw new Error(`${name}: the WASM refused it`);
  const wasm = f.renderBlocks(frames);
  f.unload();
  let different = 0;
  let largest = 0;
  for (let i = 0; i < frames * 2; i++) {
    const d = Math.abs(native[i] - wasm[i]);
    if (d > 0) different++;
    if (d > largest) largest = d;
  }
  worst = Math.max(worst, largest);
  console.log(`${name}: ${frames} frames, ${different} samples differ, the largest difference ${largest}`);
}
process.exit(worst <= 1 ? 0 : 1);
