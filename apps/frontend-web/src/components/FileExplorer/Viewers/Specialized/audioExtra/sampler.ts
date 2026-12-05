/**
 * Closed sampler formats (Kontakt `.nki` / `.nkm`, Logic `.exs`): no public layout, so the
 * preview shows the head's signature and the readable strings, which include the samples' paths.
 */

import { type Bank, type BankNode } from './bankModel';
import { ascii } from './bytes';

const SAMPLE_EXT = /\.(wav|aif|aiff|aifc|ncw|flac|ogg|wv|mp3|rex|rx2|caf|nkc|nkr|nks|nka)\b/i;
const MAX_STRINGS = 2000;

/** Runs of printable ASCII or UTF-16LE of at least `min` characters. */
function printableRuns(bytes: Uint8Array, min: number): string[] {
    const out: string[] = [];
    let cur = '';
    for (let i = 0; i < bytes.length && out.length < MAX_STRINGS; i++) {
        const b = bytes[i];
        if (b >= 0x20 && b < 0x7f) cur += String.fromCharCode(b);
        else { if (cur.length >= min) out.push(cur); cur = ''; }
    }
    if (cur.length >= min) out.push(cur);
    let wide = '';
    for (let i = 0; i + 1 < bytes.length && out.length < MAX_STRINGS; i += 2) {
        const b = bytes[i];
        if (bytes[i + 1] === 0 && b >= 0x20 && b < 0x7f) wide += String.fromCharCode(b);
        else { if (wide.length >= min) out.push(wide); wide = ''; }
    }
    if (wide.length >= min) out.push(wide);
    return [...new Set(out)];
}

export function readSamplerStrings(bytes: Uint8Array, filename: string): Bank {
    const head = bytes.subarray(0, 16);
    const sig = ascii(head, 0, 8).replace(/[^\x20-\x7e]/g, '.');
    const all = printableRuns(bytes, 5);
    const paths = all.filter(s => SAMPLE_EXT.test(s));
    const rest = all.filter(s => !SAMPLE_EXT.test(s)).slice(0, 300);
    const tree: BankNode[] = [];
    if (paths.length) tree.push({ label: 'samples', meta: String(paths.length), children: paths.map(p => ({ label: p })) });
    if (rest.length) tree.push({ label: 'strings', meta: String(rest.length), children: rest.map(p => ({ label: p })) });
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    return {
        family: 'sampler',
        info: [['format', ext.toUpperCase()], ['signature', sig], ['size', String(bytes.length)]],
        tree, treeKind: 'strings', samples: [], notes: ['closedFormat'],
    };
}
