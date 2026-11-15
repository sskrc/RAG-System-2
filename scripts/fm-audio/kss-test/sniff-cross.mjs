#!/usr/bin/env node
// Holds the page's test for MuSICA's .bgm (kssSniff.ts) to libkss's (KSS_isBGMdata, the C it was written again from): the same answer for every
// file of a corpus of structured files (BSAVE headers with the pointers, blocks and marks the test looks at, damaged in the ways a file is), of
// the files given on the command line, and of noise. The native harness (kss-test/native/build.sh) answers for libkss.
//
//   node scripts/fm-audio/kss-test/sniff-cross.mjs HARNESS [--count N] [--seed S] [--dump DIR] [FILE...]   (--dump keeps the files the two disagree on)
//
// Prints the number of files, how many libkss takes, and the differences (a difference is an exit status of 1). The TypeScript is compiled with
// the app's own `typescript`, as sniff-measure.mjs does (the app's node_modules must be installed).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ts = createRequire(path.join(root, 'apps/frontend-web/package.json'))('typescript');
const source = fs.readFileSync(path.join(root, 'apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/kssSniff.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { looksLikeMusica } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

const args = process.argv.slice(2);
const harness = args.shift();
let count = 2000;
let seed = 1;
let dump = null;
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--count') count = Number(args[++i]);
  else if (args[i] === '--seed') seed = Number(args[++i]);
  else if (args[i] === '--dump') dump = args[++i];
  else files.push(args[i]);
}
let state = seed >>> 0;
const rnd = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), 1 | t);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0);
};
const below = (n) => (n ? rnd() % n : 0);

/** A BSAVE file of the kind the test looks at: the header, the loop byte, 17 pointers to lists of blocks, the blocks (the end marks), the "BTO" mark. */
function makeBgm() {
  const base = below(4) ? 0x8000 : below(3) ? 0x4000 + below(0xc000) : below(0x10000);
  const n = 100 + (below(4) ? below(0x800) : below(0x6000));
  const d = new Uint8Array(n + 7 + 0x100);
  d[0] = below(40) ? 0xfe : below(256);
  const w16 = (at, v) => { d[at] = v & 0xff; d[at + 1] = (v >> 8) & 0xff; };
  w16(1, base);
  w16(3, base + n - 1);
  const entry = 0x40 + below(8);
  w16(5, base + entry);
  const p = 7 + entry;
  d[p] = below(3);
  let flows = p + 1 + 34;
  if (below(2)) d.set([0x42, 0x54, 0x4f], 0x50);
  for (let i = 0; i < 17; i++) {
    if (below(3) === 0) continue;
    w16(p + 1 + 2 * i, (flows - 7 + base) & 0xffff);
    for (let k = below(5); k > 0; k--) { w16(flows, (flows + 0x20 + below(0x100) - 7 + base) & 0xffff); d[flows + 2] = below(4); flows += 3; }
    w16(flows, 0);
    flows += 2;
  }
  for (let i = flows; i < n + 7 && i < d.length - 0x80; i++) d[i] = below(20) === 0 ? 0xff : below(256);
  const out = d.subarray(0, below(8) === 0 ? below(n + 7) : n + 7);
  for (let k = below(4) === 0 ? below(6) : 0; k > 0; k--) out[below(out.length)] = below(256);
  return Buffer.from(out);
}

const corpus = [];
for (let i = 0; i < count; i++) corpus.push(i % 10 === 9 ? Buffer.from(Array.from({ length: below(300) }, () => below(256))) : makeBgm());
for (const file of files) corpus.push(fs.readFileSync(file));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgm-cross-'));
try {
  const names = corpus.map((bytes, i) => {
    const name = path.join(dir, `f${i}`);
    fs.writeFileSync(name, bytes);
    return name;
  });
  const answers = [];
  for (let i = 0; i < names.length; i += 400) answers.push(...execFileSync(harness, ['sniff', ...names.slice(i, i + 400)], { encoding: 'utf8' }).trim().split('\n'));
  let taken = 0;
  const differences = [];
  corpus.forEach((bytes, i) => {
    const c = answers[i] === '1';
    if (c) taken++;
    if (looksLikeMusica(new Uint8Array(bytes)) !== c) differences.push(i);
  });
  console.log(`${corpus.length} files, libkss takes ${taken}, differences ${differences.length}`);
  if (differences.length) {
    console.log(`first: ${differences.slice(0, 5).join(', ')}`);
    if (dump) {
      fs.mkdirSync(dump, { recursive: true });
      for (const i of differences) fs.writeFileSync(path.join(dump, `diff${i}.bin`), corpus[i]);
    }
    process.exitCode = 1;
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
