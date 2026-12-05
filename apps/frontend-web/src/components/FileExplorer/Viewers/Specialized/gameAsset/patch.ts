// ROM patches, described and never applied: IPS, BPS, UPS, PPF and
// VCDIFF / xdelta.

import { crc32, fail, hex, view, sizeText } from './binary';
import { patchKind } from './sniff';
import { kv, table, type Report, type Section } from './report';

const MAX_RECORDS = 400_000;

function ips(b: Uint8Array): Report {
    const v = view(b);
    let p = 5;
    let records = 0, rle = 0, bytes = 0, lo = Infinity, hi = 0;
    const rows: string[][] = [];
    let truncate: number | null = null;
    while (p + 3 <= b.length && records < MAX_RECORDS) {
        if (b[p] === 0x45 && b[p + 1] === 0x4f && b[p + 2] === 0x46) {
            if (p + 6 === b.length) truncate = (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5];
            break;
        }
        if (p + 5 > b.length) break;
        const off = (b[p] << 16) | (b[p + 1] << 8) | b[p + 2];
        const len = v.getUint16(p + 3, false);
        p += 5;
        let size = len, kind = 'data';
        if (len === 0) {
            if (p + 3 > b.length) break;
            size = v.getUint16(p, false);
            kind = `RLE 0x${hex(b[p + 2], 2)}`;
            p += 3;
            rle++;
        } else p += len;
        records++;
        bytes += size;
        lo = Math.min(lo, off);
        hi = Math.max(hi, off + size);
        if (rows.length < 600) rows.push([`0x${hex(off, 6)}`, `0x${hex(off + size, 6)}`, String(size), kind]);
    }
    return {
        summary: `IPS / ${records} records / ${sizeText(bytes)}`,
        sections: [
            kv(undefined, [['format', 'IPS'], ['records', records], ['RLE records', rle], ['bytes written', bytes], ['lowest offset', records ? `0x${hex(lo, 6)}` : ''], ['highest end', records ? `0x${hex(hi, 6)}` : ''], ['truncate to', truncate === null ? '' : `${truncate}`]]),
            table('records', ['from', 'to', 'size', 'kind'], rows),
        ],
    };
}

/** BPS / UPS variable-length integer. */
function varint(b: Uint8Array, at: { p: number }): number {
    let data = 0, shift = 1;
    for (let guard = 0; guard < 10; guard++) {
        if (at.p >= b.length) fail('truncated patch');
        const x = b[at.p++];
        data += (x & 0x7f) * shift;
        if (x & 0x80) return data;
        shift *= 128;
        data += shift;
    }
    return fail('bad variable-length integer');
}

function footerCrcs(b: Uint8Array): [string, string][] {
    if (b.length < 12) return [];
    const v = view(b);
    const [src, dst, own] = [v.getUint32(b.length - 12, true), v.getUint32(b.length - 8, true), v.getUint32(b.length - 4, true)];
    const ok = crc32(b, b.length - 4) === own;
    return [['source CRC32', hex(src, 8)], ['target CRC32', hex(dst, 8)], ['patch CRC32', `${hex(own, 8)} (${ok ? 'matches' : 'does not match'})`]];
}

function bps(b: Uint8Array): Report {
    const at = { p: 4 };
    const srcSize = varint(b, at), dstSize = varint(b, at), metaSize = varint(b, at);
    const metadata = new TextDecoder().decode(b.subarray(at.p, at.p + Math.min(metaSize, 4096)));
    at.p += metaSize;
    const names = ['SourceRead', 'TargetRead', 'SourceCopy', 'TargetCopy'];
    const count = [0, 0, 0, 0], bytes = [0, 0, 0, 0];
    const end = b.length - 12;
    for (let guard = 0; at.p < end && guard < 5_000_000; guard++) {
        const d = varint(b, at);
        const cmd = d & 3, len = Math.floor(d / 4) + 1;
        count[cmd]++; bytes[cmd] += len;
        if (cmd === 1) at.p += len;
        else if (cmd >= 2) varint(b, at);
    }
    return {
        summary: `BPS / ${srcSize} -> ${dstSize} bytes`,
        sections: [
            kv(undefined, [['format', 'BPS1'], ['source size', srcSize], ['target size', dstSize], ['metadata', metadata.trim()], ...footerCrcs(b)]),
            table('actions', ['action', 'count', 'bytes'], names.map((n, i) => [n, String(count[i]), String(bytes[i])])),
        ],
    };
}

function ups(b: Uint8Array): Report {
    const at = { p: 4 };
    const inSize = varint(b, at), outSize = varint(b, at);
    const end = b.length - 12;
    let hunks = 0, changed = 0;
    const rows: string[][] = [];
    let pos = 0;
    while (at.p < end && hunks < MAX_RECORDS) {
        pos += varint(b, at);
        let len = 0;
        while (at.p < end && b[at.p++] !== 0) len++;
        hunks++;
        changed += len;
        if (rows.length < 600) rows.push([`0x${hex(pos, 8)}`, String(len)]);
        pos += len + 1;
    }
    return {
        summary: `UPS / ${inSize} -> ${outSize} bytes / ${hunks} hunks`,
        sections: [
            kv(undefined, [['format', 'UPS1'], ['input size', inSize], ['output size', outSize], ['hunks', hunks], ['XOR bytes', changed], ...footerCrcs(b)]),
            table('hunks', ['offset', 'bytes'], rows),
        ],
    };
}

function ppf(b: Uint8Array): Report {
    const v = view(b);
    const ver = b[3] - 0x30;
    const desc = new TextDecoder('latin1').decode(b.subarray(6, 56)).replace(/\0.*$/, '').trim();
    let p: number;
    const rows: string[][] = [];
    let records = 0, bytes = 0;
    const info: [string, string | number][] = [['format', `PPF ${ver}.0`], ['description', desc]];
    let readRec: () => { off: number; len: number } | null;
    if (ver === 3) {
        const imageType = b[56], blockCheck = b[57], undo = b[58];
        info.push(['image type', ['BIN', 'GI'][imageType] ?? String(imageType)], ['block check', blockCheck ? 'yes' : 'no'], ['undo data', undo ? 'yes' : 'no']);
        p = 60 + (blockCheck ? 1024 : 0);
        readRec = () => {
            if (p + 9 > b.length) return null;
            const off = Number(v.getBigUint64(p, true)), len = b[p + 8];
            p += 9 + len * (undo ? 2 : 1);
            return { off, len };
        };
    } else {
        if (ver === 2) { info.push(['source size', v.getUint32(56, true)]); p = 60 + 1024; } else p = 56;
        readRec = () => {
            if (p + 5 > b.length) return null;
            const off = v.getUint32(p, true), len = b[p + 4];
            p += 5 + len;
            return { off, len };
        };
    }
    for (let r = readRec(); r && records < MAX_RECORDS; r = readRec()) {
        records++; bytes += r.len;
        if (rows.length < 600) rows.push([`0x${hex(r.off, 8)}`, String(r.len)]);
    }
    const sections: Section[] = [kv(undefined, [...info, ['records', records], ['bytes written', bytes]]), table('records', ['offset', 'bytes'], rows)];
    return { summary: `PPF ${ver}.0 / ${records} records`, sections };
}

function vcdiff(b: Uint8Array): Report {
    const at = { p: 4 };
    const vint = (): number => { let n = 0; for (let g = 0; g < 8; g++) { if (at.p >= b.length) fail('truncated VCDIFF'); const x = b[at.p++]; n = n * 128 + (x & 0x7f); if (!(x & 0x80)) return n; } return fail('bad integer'); };
    const hdr = b[4];
    at.p = 5;
    if (hdr & 1) at.p++;
    if (hdr & 2) vint();
    let appHeader = '';
    if (hdr & 4) { const n = vint(); appHeader = new TextDecoder().decode(b.subarray(at.p, at.p + Math.min(n, 512))); at.p += n; }
    const rows: string[][] = [];
    let windows = 0, target = 0;
    try {
        while (at.p < b.length && windows < 100000) {
            const win = b[at.p++];
            let src = 0;
            if (win & 3) { src = vint(); vint(); }
            const len = vint();
            const next = at.p + len;
            const tsize = vint();
            windows++; target += tsize;
            if (rows.length < 600) rows.push([String(windows), win & 1 ? 'source file' : win & 2 ? 'target' : '-', String(src), String(tsize)]);
            at.p = next;
        }
    } catch { /* a truncated file: the windows read so far are listed */ }
    return {
        summary: `VCDIFF / ${windows} windows / ${sizeText(target)}`,
        sections: [
            kv(undefined, [['format', b[3] === 0 ? 'VCDIFF (RFC 3284)' : `xdelta3 (version byte 0x${hex(b[3], 2)})`], ['secondary compression', hdr & 1 ? 'yes' : 'no'], ['custom code table', hdr & 2 ? 'yes' : 'no'], ['application header', appHeader], ['windows', windows], ['target bytes', target]]),
            table('windows', ['#', 'copies from', 'source bytes', 'target bytes'], rows),
        ],
    };
}

export function describePatch(b: Uint8Array): Report {
    switch (patchKind(b)) {
        case 'ips': return ips(b);
        case 'bps': return bps(b);
        case 'ups': return ups(b);
        case 'ppf': return ppf(b);
        case 'vcdiff': return vcdiff(b);
        default: return fail('no patch signature (PATCH, BPS1, UPS1, PPF, VCDIFF)');
    }
}
