#!/usr/bin/env node
// How often the `.m` sniff of the FM viewer (apps/frontend-web/.../FmMusic/pmdSniff.ts) takes a file that is not a PMD song.
//
//   node scripts/fm-audio/sniff-measure.mjs <file-or-directory>...        (walks directories, takes every file)
//   node scripts/fm-audio/sniff-measure.mjs --list paths.txt              (one path a line)
//   node scripts/fm-audio/sniff-measure.mjs --ext m <directory>...        (only files with this extension)
//
// It reads the first 64 KiB of each file, as the preview does, and asks `looksLikePmd`. The files given are expected NOT to
// be PMD songs (real MATLAB and Objective-C sources, other binaries): every one taken is printed. The PMD songs are the
// two real ones of pmd-test/fixtures/, which must be taken. The TypeScript file is compiled here with the app's own `typescript`
// (a Node without type stripping cannot import it), so the app's node_modules must be installed.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ts = createRequire(path.join(root, 'apps/frontend-web/package.json'))('typescript');
const sniffSource = fs.readFileSync(path.join(root, 'apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/pmdSniff.ts'), 'utf8');
const compiled = ts.transpileModule(sniffSource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { looksLikePmd } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

const HEAD = 64 * 1024;
const args = process.argv.slice(2);
let extension = null;
const paths = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--ext') extension = args[++i].toLowerCase().replace(/^\./, '');
  else if (args[i] === '--list') paths.push(...fs.readFileSync(args[++i], 'utf8').split('\n').filter(Boolean));
  else paths.push(args[i]);
}

function* walk(entry) {
  let stat;
  try { stat = fs.lstatSync(entry); } catch { return; }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    let names = [];
    try { names = fs.readdirSync(entry); } catch { return; }
    for (const name of names) yield* walk(path.join(entry, name));
  } else if (stat.isFile()) {
    yield entry;
  }
}

const head = (file) => {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD);
    return new Uint8Array(buffer.subarray(0, fs.readSync(fd, buffer, 0, HEAD, 0)));
  } finally {
    fs.closeSync(fd);
  }
};

let total = 0;
let startsLikePmd = 0;
const taken = [];
for (const entry of paths) {
  for (const file of walk(entry)) {
    if (extension && path.extname(file).toLowerCase() !== `.${extension}`) continue;
    let bytes;
    try { bytes = head(file); } catch { continue; }
    total++;
    if (bytes.length > 0 && bytes[0] <= 1) startsLikePmd++;
    if (looksLikePmd(bytes)) taken.push(file);
  }
}

const fixtures = path.join(root, 'scripts/fm-audio/pmd-test/fixtures');
const songs = ['LOFI3.M2', 'LOFI5.M2'].filter((name) => fs.existsSync(path.join(fixtures, name)));
const missed = songs.filter((name) => !looksLikePmd(head(path.join(fixtures, name))));
console.log(JSON.stringify({ files: total, firstByteIsChip: startsLikePmd, taken: taken.length, pmdSongsChecked: songs.length, pmdSongsMissed: missed.length }));
for (const file of taken) console.log(`taken: ${file}`);
process.exit(taken.length || missed.length ? 1 : 0);
