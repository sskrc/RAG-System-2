#!/usr/bin/env node
// Makes golden-syx.json: the sha256 of the PCM that the native build of the engine (native/build.sh: wrapper.cpp, msfa with its patch and ymfm's OPZ compiled for this
// machine, driven by the harness) makes of each scenario of scenarios.mjs. The WASM must make the same bytes (syx-engine.test.mjs). The golden is the native one's:
// it is never made from the WASM, so a difference between the two builds (the compiler, the libm that fills msfa's tables) shows.
//
//   node scripts/fm-audio/syx-test/golden-from-native.mjs HARNESS_BINARY
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { scenarios, toScript } from './scenarios.mjs';

const harness = process.argv[2];
if (!harness) throw new Error('usage: golden-from-native.mjs HARNESS_BINARY');
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syx-golden-'));
const golden = {};
try {
  for (const s of scenarios()) {
    const script = path.join(dir, `${s.name}.txt`);
    fs.writeFileSync(script, toScript(s));
    const pcm = execFileSync(harness, ['run', String(s.kind), script], { maxBuffer: 1 << 28 });
    golden[s.name] = { bytes: pcm.length, sha256: crypto.createHash('sha256').update(pcm).digest('hex') };
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
fs.writeFileSync(path.join(here, 'golden-syx.json'), `${JSON.stringify(golden, null, 2)}\n`);
console.log(Object.entries(golden).map(([name, g]) => `${name} ${g.bytes} ${g.sha256.slice(0, 12)}`).join('\n'));
