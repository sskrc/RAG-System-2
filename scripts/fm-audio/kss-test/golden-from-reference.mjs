#!/usr/bin/env node
// Makes golden-kss.json: the sha256 of the PCM that libkss itself makes of each song of song-builder.mjs `goldenCases` (the native `ref` of
// native/build.sh: libkss as it is, driven as its own kss2wav drives it), with the song's own file. The engine's WASM must make the same bytes
// (kss-engine.test.mjs). The golden is the reference's, not the engine's: it is never made from the WASM. The reference holds no driver: an MGS song is played
// with MGSDRV's bytes given from a file made out of the header of kss-drivers (the engine plays it with the header it holds).
//
//   node scripts/fm-audio/kss-test/golden-from-reference.mjs REF_BINARY
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mgsdrvBytes } from './mgsdrv-bytes.mjs';
import { goldenCases } from './song-builder.mjs';

const ref = process.argv[2];
if (!ref) throw new Error('usage: golden-from-reference.mjs REF_BINARY');
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kss-golden-'));
const golden = {};
// MGSDRV's bytes as a file for the reference to be given (the reference holds none): read from the header of kss-drivers on its own (mgsdrv-bytes.mjs)
const drivers = path.join(dir, 'drivers');
fs.mkdirSync(drivers);
fs.writeFileSync(path.join(drivers, 'mgsdrv.bin'), mgsdrvBytes());
try {
  for (const c of goldenCases()) {
    const song = path.join(dir, `${c.name}.${c.mgsdrv ? 'mgs' : 'kss'}`);
    const out = path.join(dir, `${c.name}.pcm`);
    fs.writeFileSync(song, c.song);
    const mask = c.mask ? ['--mask', `${c.mask[0]},${c.mask[1]}`] : [];
    execFileSync(ref, ['--song', song, '--frames', String(c.frames), '--out', out, ...mask, ...(c.mgsdrv ? ['--drivers', drivers] : [])]);
    golden[c.name] = { frames: c.frames, sha256: crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex') };
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
fs.writeFileSync(path.join(here, 'golden-kss.json'), `${JSON.stringify(golden, null, 2)}\n`);
console.log(Object.entries(golden).map(([name, g]) => `${name} ${g.sha256.slice(0, 12)}`).join('\n'));
