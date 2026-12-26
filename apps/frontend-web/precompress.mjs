// node precompress.mjs <dir>
// Writes <file>.br and <file>.gz beside the text and wasm files of a built site,
// at the best level, for Caddy to send as they are (`precompressed`,
// setup/container/80-caddy.sh). gzip too: a browser takes brotli only over https.
// A copy that saves less than a tenth is not kept, so the file itself is sent.
import { readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const COMPRESSED = /\.(?:js|mjs|css|html|svg|json|wasm|ttf|otf|txt|map|webmanifest)$/;
const MIN_BYTES = 1024;
const FORMATS = [
  ['.br', (body) => promisify(brotliCompress)(body, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } })],
  ['.gz', (body) => promisify(gzip)(body, { level: constants.Z_BEST_COMPRESSION })],
];

const [, , dir] = process.argv;
if (!dir) {
  console.error('usage: node precompress.mjs <dir>');
  process.exit(2);
}
const root = resolve(dir);
const files = (await readdir(root, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && COMPRESSED.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name));

const total = { files: 0, plain: 0, '.br': 0, '.gz': 0 };
const compress = async (file) => {
  const body = await readFile(file);
  if (body.length < MIN_BYTES) return;
  const { atime, mtime } = await stat(file);
  total.files += 1;
  total.plain += body.length;
  for (const [suffix, encode] of FORMATS) {
    const encoded = await encode(body);
    if (encoded.length > body.length * 0.9) continue;
    total[suffix] += encoded.length;
    await writeFile(file + suffix, encoded);
    // The ETag is made of the time and the size: the same for the same build.
    await utimes(file + suffix, atime, mtime);
  }
};
const next = files.values();
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
  for (const file of next) await compress(file);
}));
const kb = (bytes) => `${Math.round(bytes / 1024)} KB`;
console.log(`precompressed ${total.files} files: ${kb(total.plain)}, brotli ${kb(total['.br'])}, gzip ${kb(total['.gz'])}`);
