import { Bin, fileSize, hex } from './bin';
import { ForensicError, col, section, type Doc, type Row } from './model';

// A Microsoft PDB (MSF 7.00): the stream directory, the PDB info stream (GUID, age,
// named streams), the DBI stream (the modules the program was linked from) and the
// type streams' counts. Symbols and types themselves are not decoded.

const MAGIC = 'Microsoft C/C++ MSF 7.00\r\n\x1aDS\0\0\0';

/** The 32-byte signature of an MSF 7.00 file; the head decides `.pdb` (the others are molecules and PalmDoc). */
export const isMsfPdb = (b: Uint8Array): boolean => {
    if (b.length < MAGIC.length) return false;
    for (let i = 0; i < MAGIC.length; i++) if (b[i] !== MAGIC.charCodeAt(i)) return false;
    return true;
};

const STREAM_NAMES = ['Old Directory', 'PDB', 'TPI', 'DBI', 'IPI'];
const MACHINES: Record<number, string> = { 0x14c: 'x86', 0x8664: 'x86-64', 0x1c0: 'ARM', 0x1c4: 'ARM Thumb-2', 0xaa64: 'ARM64', 0x200: 'IA-64' };

export function parsePdb(bytes: Uint8Array): Doc {
    if (!isMsfPdb(bytes)) throw new ForensicError('notPdb');
    const d = new Bin(bytes);
    const blockSize = d.u32(32);
    const numBlocks = d.u32(40);
    const dirBytes = d.u32(44);
    const mapAddr = d.u32(52);
    if (![512, 1024, 2048, 4096].includes(blockSize) || dirBytes === 0 || dirBytes > 1 << 28) throw new ForensicError('badStructure');
    const notes: string[] = [];
    if (bytes.length < numBlocks * blockSize) notes.push('headOnly');
    /** The bytes of a stream made of `blocks`; null when a block is past what was read. */
    const gather = (blocks: number[], size: number): Uint8Array | null => {
        const out = new Uint8Array(size);
        for (let i = 0; i < blocks.length; i++) {
            const at = blocks[i] * blockSize;
            if (at + Math.min(blockSize, size - i * blockSize) > bytes.length) return null;
            out.set(bytes.subarray(at, at + Math.min(blockSize, size - i * blockSize)), i * blockSize);
        }
        return out;
    };
    const blocksFor = (size: number) => Math.ceil(size / blockSize);
    const mapBlocks: number[] = [];
    const nDirBlocks = blocksFor(dirBytes);
    if (!d.has(mapAddr * blockSize, nDirBlocks * 4)) throw new ForensicError('badStructure');
    for (let i = 0; i < nDirBlocks; i++) mapBlocks.push(d.u32(mapAddr * blockSize + i * 4));
    const dirData = gather(mapBlocks, dirBytes);
    if (!dirData) throw new ForensicError('truncated');
    const dir = new Bin(dirData);
    const nStreams = dir.u32(0);
    if (nStreams > 100000 || 4 + nStreams * 4 > dirData.length) throw new ForensicError('badStructure');
    const sizes: number[] = [];
    for (let i = 0; i < nStreams; i++) { const s = dir.u32(4 + i * 4); sizes.push(s === 0xffffffff ? 0 : s); }
    const streamBlocks: number[][] = [];
    let p = 4 + nStreams * 4;
    for (let i = 0; i < nStreams; i++) {
        const n = blocksFor(sizes[i]);
        if (p + n * 4 > dirData.length) throw new ForensicError('badStructure');
        const list: number[] = [];
        for (let k = 0; k < n; k++) list.push(dir.u32(p + k * 4));
        streamBlocks.push(list);
        p += n * 4;
    }
    const stream = (i: number): Bin | null => {
        if (i >= nStreams || sizes[i] === 0 || sizes[i] > 1 << 28) return null;
        const data = gather(streamBlocks[i], sizes[i]);
        return data ? new Bin(data) : null;
    };

    const summary: Array<[string, string]> = [['blockSize', String(blockSize)], ['streams', String(nStreams)], ['size', fileSize(numBlocks * blockSize)]];
    const names = new Map<number, string>();
    const info = stream(1);
    if (info && info.length >= 28) {
        summary.push(['version', String(info.u32(0))], ['guid', info.guid(12)], ['age', String(info.u32(8))]);
        // The named-stream map: a string buffer, then a hash table of (name offset, stream index).
        const strBytes = info.u32(28);
        let q = 32 + strBytes;
        if (info.has(q, 8)) {
            const count = info.u32(q);
            q += 8;
            const readBits = (): number[] => {
                const words = info.u32(q);
                q += 4;
                const set: number[] = [];
                for (let w = 0; w < words && info.has(q, 4); w++, q += 4) for (let bit = 0; bit < 32; bit++) if (info.u32(q) & (1 << bit)) set.push(w * 32 + bit);
                return set;
            };
            const present = readBits();
            readBits();
            for (let e = 0; e < Math.min(count, present.length) && info.has(q, 8); e++, q += 8) {
                names.set(info.u32(q + 4), info.cstr(32 + info.u32(q), 512));
            }
        }
    }
    const sections = [];
    const dbi = stream(3);
    if (dbi && dbi.length >= 64 && dbi.i32(0) === -1) {
        const modInfoSize = dbi.u32(24);
        summary.push(['machine', MACHINES[dbi.u16(58)] ?? `0x${hex(dbi.u16(58))}`], ['linker', `${dbi.u16(8) >> 8 & 0x7f}.${dbi.u16(8) & 0xff}`]);
        const rows: Row[] = [];
        let o = 64;
        const end = Math.min(dbi.length, 64 + modInfoSize);
        while (o + 64 < end && rows.length < 50000) {
            const name = dbi.cstr(o + 64, 1024);
            const obj = dbi.cstr(o + 64 + name.length + 1, 1024);
            rows.push({ cells: [name, obj === name ? '' : obj, dbi.u32(o + 12), dbi.u16(o + 48), dbi.u32(o + 36)] });
            o += 64 + name.length + 1 + obj.length + 1;
            o = (o + 3) & ~3;
        }
        summary.push(['modules', String(rows.length)]);
        sections.push(section('modules', [col('name', { mono: true }), col('objectFile', { mono: true }), col('size', { num: true }), col('sourceFiles', { num: true }), col('symbolBytes', { num: true })], rows));
    }
    const tpi = stream(2);
    if (tpi && tpi.length >= 20) summary.push(['types', String(tpi.u32(12) - tpi.u32(8))]);
    const ipi = stream(4);
    if (ipi && ipi.length >= 20) summary.push(['ids', String(ipi.u32(12) - ipi.u32(8))]);
    const rows: Row[] = sizes.map((s, i) => ({ cells: [i, STREAM_NAMES[i] ?? names.get(i) ?? '', s] }));
    sections.push(section('streams', [col('index', { num: true }), col('name'), col('size', { num: true })], rows));
    return { format: 'pdb', summary, sections, notes };
}
