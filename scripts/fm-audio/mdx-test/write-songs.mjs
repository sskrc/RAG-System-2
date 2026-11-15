// Writes the songs and the PDX of song-builder.mjs into a directory: what the native reference run and the native harness read.
//   node write-songs.mjs DIR
// The PDX is written under the two names the songs give it (PCMTEST.pdx and pcmtest.pdx: the reference looks the name up as written).
import fs from 'node:fs';
import path from 'node:path';

import { sampleSongs, samplePdx } from './song-builder.mjs';

const dir = process.argv[2];
if (!dir) throw new Error('usage: write-songs.mjs DIR');
fs.mkdirSync(dir, { recursive: true });
for (const [name, bytes] of Object.entries(sampleSongs())) fs.writeFileSync(path.join(dir, `${name}.mdx`), bytes);
for (const name of ['PCMTEST.pdx', 'pcmtest.pdx']) fs.writeFileSync(path.join(dir, name), samplePdx());
