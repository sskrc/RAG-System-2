import { Bin, filetime, hex } from './bin';
import { ForensicError, col, section, type Doc, type Row } from './model';

// A Windows Prefetch file (`.pf`): the program, how often it ran and when, the files
// it touched and the volumes it ran from. Windows 10 and 11 compress the file
// (a `MAM` header, then LZ77 + Huffman "Xpress Huffman"), which is decompressed here.

/** `SCCA` at offset 4 (plain) or `MAM` + 04 (compressed). */
export const isPrefetch = (b: Uint8Array): boolean =>
    b.length >= 8 && ((b[4] === 0x53 && b[5] === 0x43 && b[6] === 0x43 && b[7] === 0x41) || (b[0] === 0x4d && b[1] === 0x41 && b[2] === 0x4d && (b[3] === 0x04 || b[3] === 0x0e)));

/** Xpress Huffman (MS-XCA 2.2): 64 KiB output chunks, each with a 256-byte table of 512 code lengths. */
function xpressHuffman(input: Uint8Array, outSize: number): Uint8Array {
    const out = new Uint8Array(outSize);
    const word = (i: number) => (i + 1 < input.length ? input[i] | (input[i + 1] << 8) : 0);
    let idx = 0;
    let o = 0;
    const lenTable = new Uint8Array(1 << 15);
    const symTable = new Uint16Array(1 << 15);
    while (o < outSize) {
        if (idx + 256 > input.length) throw new ForensicError('truncated');
        const lengths = new Uint8Array(512);
        for (let i = 0; i < 256; i++) { lengths[2 * i] = input[idx + i] & 15; lengths[2 * i + 1] = input[idx + i] >> 4; }
        idx += 256;
        // Canonical codes: shorter first, equal lengths in symbol order.
        lenTable.fill(0);
        let code = 0;
        for (let len = 1; len <= 15; len++) {
            for (let s = 0; s < 512; s++) {
                if (lengths[s] !== len) continue;
                const from = code << (15 - len);
                const to = (code + 1) << (15 - len);
                if (to > 1 << 15) throw new ForensicError('badStructure');
                lenTable.fill(len, from, to);
                symTable.fill(s, from, to);
                code++;
            }
            code <<= 1;
        }
        let bits = ((word(idx) << 16) | word(idx + 2)) >>> 0;
        idx += 4;
        let rem = 32;
        const skip = (n: number) => {
            if (n === 0) return;
            bits = (bits << n) >>> 0;
            rem -= n;
            if (rem < 16) {
                bits = (bits | (word(idx) << (16 - rem))) >>> 0;
                idx += 2;
                rem += 16;
            }
        };
        const end = Math.min(outSize, o + 65536);
        while (o < end) {
            const peek = bits >>> 17;
            const len = lenTable[peek];
            if (len === 0) throw new ForensicError('badStructure');
            const sym = symTable[peek];
            skip(len);
            if (sym < 256) { out[o++] = sym; continue; }
            const s = sym - 256;
            let length = s & 15;
            const dbits = s >> 4;
            const distance = dbits === 0 ? 1 : (1 << dbits) | (bits >>> (32 - dbits));
            // The extra length bytes come from the stream before the offset bits are skipped (which may read a word).
            if (length === 15) {
                length = input[idx++] + 15;
                if (length === 270) {
                    // The 16-bit form holds the whole match length less 3.
                    length = word(idx);
                    idx += 2;
                    if (length === 0) { length = word(idx) | (word(idx + 2) << 16); idx += 4; }
                }
            }
            skip(dbits);
            length += 3;
            if (distance > o) throw new ForensicError('badStructure');
            for (let k = 0; k < length && o < outSize; k++, o++) out[o] = out[o - distance];
        }
    }
    return out;
}

const VERSIONS: Record<number, string> = { 17: 'Windows XP / 2003', 23: 'Windows Vista / 7', 26: 'Windows 8.1', 30: 'Windows 10', 31: 'Windows 11' };

export function parsePrefetch(input: Uint8Array): Doc {
    if (!isPrefetch(input)) throw new ForensicError('notPrefetch');
    let bytes = input;
    let compressed = false;
    if (input[0] === 0x4d) {
        compressed = true;
        const size = new Bin(input).u32(4);
        if (size > 64 * 1024 * 1024) throw new ForensicError('tooBig');
        bytes = xpressHuffman(input.subarray(8), size);
    }
    const d = new Bin(bytes);
    if (d.latin1(4, 4) !== 'SCCA') throw new ForensicError('badStructure');
    const version = d.u32(0);
    const summary: Array<[string, string]> = [
        ['executable', d.utf16z(16, 60)],
        ['hash', hex(d.u32(76), 8).toUpperCase()],
        ['version', `${version}${VERSIONS[version] ? ` (${VERSIONS[version]})` : ''}${compressed ? ', compressed' : ''}`],
    ];
    // The file information block: where the last run times and the run count are depends on the version.
    const runTimesAt = version === 17 ? 120 : 128;
    const nTimes = version >= 26 ? 8 : 1;
    const times: string[] = [];
    for (let i = 0; i < nTimes && d.has(runTimesAt + i * 8, 8); i++) {
        const t = filetime(d.u64(runTimesAt + i * 8));
        if (t) times.push(t);
    }
    // Windows 10 writes the run count at 208, a later build at 200: the one that is not zero.
    const countAt = version === 17 ? 144 : version === 23 ? 152 : null;
    const runCount = countAt !== null ? d.u32(countAt) : (d.u32(208) || d.u32(200));
    summary.push(['runCount', String(runCount)]);
    if (times[0]) summary.push(['lastRun', times[0]]);
    const sections = [];
    if (times.length > 0) sections.push(section('runTimes', [col('time', { mono: true })], times.map(t => ({ cells: [t] }))));
    const fnOff = d.u32(100);
    const fnSize = d.u32(104);
    if (d.has(fnOff, fnSize)) {
        const names = d.utf16(fnOff, fnSize).split('\0').filter(Boolean);
        sections.push(section('files', [col('path', { mono: true })], names.map(n => ({ cells: [n] }))));
        summary.push(['filesTouched', String(names.length)]);
    }
    const volOff = d.u32(108);
    const volCount = Math.min(d.u32(112), 64);
    const vols: Row[] = [];
    for (let i = 0; i < volCount; i++) {
        const o = volOff + i * (version === 17 ? 40 : version === 23 ? 104 : 96);
        if (!d.has(o, 20)) break;
        const pathAt = volOff + d.u32(o);
        const chars = d.u32(o + 4);
        vols.push({ cells: [d.has(pathAt, chars * 2) ? d.utf16(pathAt, chars * 2) : '', filetime(d.u64(o + 8)), hex(d.u32(o + 16), 8).toUpperCase()] });
    }
    if (vols.length) sections.push(section('volumes', [col('path', { mono: true }), col('created', { mono: true }), col('serial', { mono: true })], vols));
    return { format: 'prefetch', summary, sections, notes: [] };
}
