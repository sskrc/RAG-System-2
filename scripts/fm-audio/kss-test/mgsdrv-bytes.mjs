// The bytes of MGSDRV that the KSS engine holds, read from the file of kss-drivers it holds them as (apps/fm-audio/kss/drivers/mgsdrv.h: the file as it is, byte for byte
// what the repository kss-drivers has at the commit engines.json pins). The header is a C array: a comment, then `0xNN,` words. This reads the words the way a person
// would, on its own: it is not libkss's compiler, so the bytes it gives and the bytes the engine plays are two readings of one file (kss-engine.test.mjs compares them).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MGSDRV_HEADER = path.join(here, '../../../apps/fm-audio/kss/drivers/mgsdrv.h');

/** The bytes of a header of kss-drivers: the `0xNN` words outside the comments, in order. */
export function bytesOfHeader(text) {
  const body = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const rest = body.replace(/0x[0-9a-fA-F]{2}|,|\s/g, '');
  if (rest !== '') throw new Error(`the header holds something that is not a byte: ${JSON.stringify(rest.slice(0, 20))}`);
  return Buffer.from([...body.matchAll(/0x([0-9a-fA-F]{2})/g)].map((m) => parseInt(m[1], 16)));
}

export function mgsdrvBytes() {
  return bytesOfHeader(fs.readFileSync(MGSDRV_HEADER, 'latin1'));
}

export const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
