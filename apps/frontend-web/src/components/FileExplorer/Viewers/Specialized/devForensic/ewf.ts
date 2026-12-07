import { unzlibSync } from 'fflate';
import { Bin, fileSize, hex, printable, unixMs } from './bin';
import { ForensicError, col, section, type Doc, type Row } from './model';

// An EnCase / EWF disk image (`.E01`): the acquisition details from its header
// section, the geometry and hashes, and the partition table read from the first
// chunk of the image (MBR, or GPT). The disk's own data is not read further.

/** `EVF` + 09 0D 0A FF 00 (EWF-E01) or `LVF` (the logical L01 form). */
export const isEwf = (b: Uint8Array): boolean => b.length >= 13 && (b[0] === 0x45 || b[0] === 0x4c) && b[1] === 0x56 && b[2] === 0x46 && b[3] === 0x09 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0xff;

const HEADER_FIELDS: Record<string, string> = { c: 'caseNumber', n: 'evidenceNumber', a: 'description', e: 'examiner', t: 'notes', av: 'acquisitionSoftware', ov: 'acquisitionOs', m: 'acquisitionDate', u: 'systemDate', pid: 'process', r: 'compression' };
const MBR_TYPES: Record<number, string> = { 0x01: 'FAT12', 0x04: 'FAT16', 0x05: 'Extended', 0x06: 'FAT16B', 0x07: 'NTFS / exFAT', 0x0b: 'FAT32', 0x0c: 'FAT32 (LBA)', 0x0e: 'FAT16 (LBA)', 0x0f: 'Extended (LBA)', 0x11: 'Hidden FAT12', 0x27: 'Windows RE', 0x82: 'Linux swap', 0x83: 'Linux', 0x8e: 'Linux LVM', 0xa5: 'FreeBSD', 0xaf: 'HFS+', 0xee: 'GPT protective', 0xef: 'EFI system', 0xfd: 'Linux RAID' };
const GPT_TYPES: Record<string, string> = {
    'c12a7328-f81f-11d2-ba4b-00a0c93ec93b': 'EFI system', 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7': 'Microsoft basic data', '0fc63daf-8483-4772-8e79-3d69d8477de4': 'Linux filesystem',
    'e3c9e316-0b5c-4db8-817d-f92df00215ae': 'Microsoft reserved', 'de94bba4-06d1-4d40-a16a-bfd50179d6ac': 'Windows RE', '0657fd6d-a4ab-43c4-84e5-0933c84b4f4f': 'Linux swap',
    '7c3457ef-0000-11aa-aa11-00306543ecac': 'Apple APFS', '48465300-0000-11aa-aa11-00306543ecac': 'Apple HFS+', 'e6d6d379-f507-44c2-a23c-238f2a3df928': 'Linux LVM', 'a19d880f-05fc-4d3b-a006-743f0f84911e': 'Linux RAID',
};

const textOf = (bytes: Uint8Array): string => {
    // `header` is ASCII, `header2` UTF-16LE with a BOM.
    if (bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    return new TextDecoder().decode(bytes);
};

function partitions(disk: Uint8Array): { rows: Row[]; scheme: string } | null {
    const d = new Bin(disk);
    if (disk.length < 512 || d.u16(510) !== 0xaa55) return null;
    const rows: Row[] = [];
    let gpt = false;
    for (let i = 0; i < 4; i++) {
        const o = 446 + i * 16;
        const type = d.u8(o + 4);
        if (type === 0) continue;
        if (type === 0xee) gpt = true;
        rows.push({ cells: [i + 1, MBR_TYPES[type] ?? `0x${hex(type, 2)}`, d.u32(o + 8), d.u32(o + 12), d.u32(o + 12) * 512, d.u8(o) === 0x80 ? 'boot' : ''] });
    }
    if (!gpt) return { rows, scheme: 'MBR' };
    // The sector size is not stored with the table: 512, then 4096.
    for (const ss of [512, 4096]) {
        if (disk.length < ss * 2 + 92 || d.latin1(ss, 8) !== 'EFI PART') continue;
        const entriesLba = d.u64(ss + 72);
        const n = Math.min(d.u32(ss + 80), 128);
        const size = d.u32(ss + 84);
        const out: Row[] = [];
        for (let i = 0; i < n; i++) {
            const o = entriesLba * ss + i * size;
            if (size < 128 || o + size > disk.length) break;
            if (d.hex(o, 16) === '00'.repeat(16)) continue;
            const first = d.u64(o + 32);
            const last = d.u64(o + 40);
            out.push({ cells: [i + 1, `${GPT_TYPES[d.guid(o)] ?? d.guid(o)}${d.utf16z(o + 56, 72) ? ` "${printable(d.utf16z(o + 56, 72))}"` : ''}`, first, last - first + 1, (last - first + 1) * ss, ''] });
        }
        return { rows: out, scheme: 'GPT' };
    }
    return { rows, scheme: 'MBR' };
}

export function parseEwf(bytes: Uint8Array, truncated: boolean): Doc {
    if (!isEwf(bytes)) throw new ForensicError('notEwf');
    const d = new Bin(bytes);
    const summary: Array<[string, string]> = [['segment', String(d.u16(9))]];
    const sections: Doc['sections'] = [];
    const notes: string[] = [];
    let bytesPerSector = 512;
    let sectorsPerChunk = 64;
    let sectorCount = 0;
    let firstChunk = -1;
    let seenHeader = false;
    const hashes: Array<[string, string]> = [];
    let p = 13;
    for (let guard = 0; guard < 64 && d.has(p, 76); guard++) {
        const type = d.latin1(p, 16).replace(/\0.*$/, '');
        const next = d.u64(p + 16);
        const size = d.u64(p + 24);
        const data = p + 76;
        const dataLen = Math.max(0, size - 76);
        if (type === 'header' || type === 'header2') {
            if (!seenHeader && d.has(data, dataLen)) {
                try {
                    const lines = textOf(unzlibSync(bytes.subarray(data, data + dataLen))).split(/\r?\n/);
                    // `main`, then the field names, then their values.
                    const keys = (lines[2] ?? '').split('\t');
                    const values = (lines[3] ?? '').split('\t');
                    const rows: Array<[string, string]> = [];
                    keys.forEach((k, i) => {
                        if (values[i] === undefined || values[i] === '' || !HEADER_FIELDS[k]) return;
                        let v = printable(values[i]);
                        if ((k === 'm' || k === 'u') && /^\d{9,11}$/.test(v)) v = unixMs(Number(v) * 1000);
                        else if ((k === 'm' || k === 'u') && /^\d{4} \d+ \d+ \d+ \d+ \d+/.test(v)) { const [y, mo, da, h, mi, s] = v.split(' '); v = `${y}-${mo.padStart(2, '0')}-${da.padStart(2, '0')} ${h.padStart(2, '0')}:${mi.padStart(2, '0')}:${s.padStart(2, '0')}`; }
                        rows.push([HEADER_FIELDS[k], v]);
                    });
                    if (rows.length) { summary.push(...rows); seenHeader = true; }
                } catch { /* an unreadable header is left out */ }
            }
        } else if ((type === 'volume' || type === 'disk' || type === 'data') && d.has(data, 24) && !summary.some(([k]) => k === 'chunks')) {
            sectorsPerChunk = d.u32(data + 8) || 64;
            bytesPerSector = d.u32(data + 12) || 512;
            sectorCount = d.u64(data + 16);
            summary.push(['chunks', String(d.u32(data + 4))], ['sectorSize', String(bytesPerSector)], ['sectors', String(sectorCount)], ['mediaSize', fileSize(sectorCount * bytesPerSector)]);
        } else if (type === 'sectors' && firstChunk < 0) firstChunk = data;
        else if (type === 'hash' && d.has(data, 16)) hashes.push(['md5', d.hex(data, 16)]);
        else if (type === 'digest' && d.has(data, 36)) hashes.push(['md5', d.hex(data, 16)], ['sha1', d.hex(data + 16, 20)]);
        if (type === 'done' || type === 'next' || next === p || next < p) break;
        p = next;
    }
    summary.push(...hashes.filter(([, v]) => !/^0+$/.test(v)));
    if (hashes.length === 0) notes.push('ewfNoHash');
    if (firstChunk >= 0 && bytes.length > firstChunk + 2) {
        const chunkBytes = sectorsPerChunk * bytesPerSector;
        let disk: Uint8Array | null = null;
        const zlibHeader = bytes[firstChunk] === 0x78 && ((bytes[firstChunk] << 8) | bytes[firstChunk + 1]) % 31 === 0;
        if (zlibHeader) {
            try { disk = unzlibSync(bytes.subarray(firstChunk, Math.min(bytes.length, firstChunk + chunkBytes + 1024)), { out: new Uint8Array(chunkBytes) }); } catch { disk = null; }
        } else disk = bytes.subarray(firstChunk, Math.min(bytes.length, firstChunk + chunkBytes));
        const parts = disk ? partitions(disk) : null;
        if (parts) {
            summary.push(['partitionScheme', parts.scheme]);
            sections.push(section('partitions', [col('index', { num: true }), col('type'), col('startSector', { num: true }), col('sectors', { num: true }), col('bytes', { num: true }), col('flags')], parts.rows));
        } else notes.push('ewfNoPartitions');
    }
    if (truncated) notes.push('headOnly');
    return { format: 'ewf', summary, sections, notes };
}
