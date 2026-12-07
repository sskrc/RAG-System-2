import { Bin, filetime, hex, printable } from './bin';
import { ForensicError, col, section, type Doc, type Row } from './model';

// Windows registry: a binary hive (NTUSER.DAT, UsrClass.dat, SYSTEM, SOFTWARE,
// Amcache.hve ...) read as a table of keys with their values, and the text export
// `.reg` read the same way. Deleted keys and transaction logs are not read.

export const isHive = (b: Uint8Array): boolean => b.length >= 4096 && b[0] === 0x72 && b[1] === 0x65 && b[2] === 0x67 && b[3] === 0x66;

const TYPES = ['NONE', 'SZ', 'EXPAND_SZ', 'BINARY', 'DWORD', 'DWORD_BE', 'LINK', 'MULTI_SZ', 'RESOURCE_LIST', 'FULL_RESOURCE_DESCRIPTOR', 'RESOURCE_REQUIREMENTS_LIST', 'QWORD'];
const MAX_KEYS = 40_000;
const MAX_VALUES_SHOWN = 60;
const BIN0 = 0x1000;

export function parseHive(bytes: Uint8Array, truncated: boolean): Doc {
    if (!isHive(bytes)) throw new ForensicError('notHive');
    const d = new Bin(bytes);
    const cell = (off: number): number => (off === 0xffffffff || !d.has(BIN0 + off, 8) ? -1 : BIN0 + off + 4);
    const sig = (at: number, s: string) => at >= 0 && d.latin1(at, 2) === s;
    const name = (at: number, len: number, ascii: boolean) => printable(ascii ? d.latin1(at, len) : d.utf16(at, len));

    const valueText = (at: number): string => {
        const nameLen = d.u16(at + 2);
        const rawLen = d.u32(at + 4);
        const inline = (rawLen & 0x80000000) !== 0;
        const len = rawLen & 0x7fffffff;
        const type = d.u32(at + 12);
        const vname = nameLen === 0 ? '(default)' : name(at + 0x14, nameLen, (d.u16(at + 16) & 1) !== 0);
        let dataAt = -1;
        if (inline) dataAt = at + 8;
        else if (len > 0) dataAt = cell(d.u32(at + 8));
        let shown = '';
        if (dataAt < 0 || !d.has(dataAt, Math.min(len, 4))) shown = '';
        else if (!inline && len > 16344 && d.latin1(dataAt, 2) === 'db') shown = `(${len} bytes)`;
        else {
            const n = Math.min(inline ? Math.min(len, 4) : len, 400);
            if (type === 1 || type === 2 || type === 6) shown = printable(d.utf16z(dataAt, n));
            else if (type === 7) shown = printable(d.utf16(dataAt, n).replace(/\0+$/, '').replace(/\0/g, ' | '));
            else if (type === 4 && len >= 4) shown = `0x${hex(d.u32(dataAt), 8)} (${d.u32(dataAt)})`;
            else if (type === 5 && len >= 4) shown = `0x${hex(new Bin(bytes, false).u32(dataAt), 8)}`;
            else if (type === 11 && len >= 8) shown = `0x${hex(d.u64(dataAt))}`;
            else shown = `${d.hex(dataAt, Math.min(n, 64)).replace(/(..)/g, '$1 ').trim()}${len > 64 ? ' …' : ''}`;
        }
        return `${vname}  [${TYPES[type] ?? type}]  ${shown}`;
    };

    const subkeyOffsets = (listOff: number, depth = 0): number[] => {
        const at = cell(listOff);
        if (at < 0 || depth > 3) return [];
        const kind = d.latin1(at, 2);
        const n = Math.min(d.u16(at + 2), 20000);
        const out: number[] = [];
        if (kind === 'lf' || kind === 'lh') for (let i = 0; i < n && d.has(at + 4 + i * 8, 8); i++) out.push(d.u32(at + 4 + i * 8));
        else if (kind === 'li') for (let i = 0; i < n && d.has(at + 4 + i * 4, 4); i++) out.push(d.u32(at + 4 + i * 4));
        else if (kind === 'ri') for (let i = 0; i < n && d.has(at + 4 + i * 4, 4); i++) out.push(...subkeyOffsets(d.u32(at + 4 + i * 4), depth + 1));
        return out;
    };

    const rootAt = cell(d.u32(36));
    if (!sig(rootAt, 'nk')) throw new ForensicError('badStructure');
    const rows: Row[] = [];
    const seen = new Set<number>();
    let total = 0;
    let valuesTotal = 0;
    const stack: Array<{ at: number; path: string }> = [{ at: rootAt, path: '' }];
    while (stack.length) {
        const { at, path } = stack.pop()!;
        if (seen.has(at) || !d.has(at, 0x50)) continue;
        seen.add(at);
        const keyName = name(at + 0x4c, d.u16(at + 0x48), (d.u16(at + 2) & 0x20) !== 0);
        const full = path === '' ? keyName : `${path}\\${keyName}`;
        const nSub = d.u32(at + 0x14);
        const nVal = d.u32(at + 0x24);
        total++;
        valuesTotal += nVal;
        if (rows.length < MAX_KEYS) {
            const lines: string[] = [];
            const listAt = nVal > 0 ? cell(d.u32(at + 0x28)) : -1;
            for (let i = 0; i < Math.min(nVal, MAX_VALUES_SHOWN) && listAt >= 0 && d.has(listAt + i * 4, 4); i++) {
                const vk = cell(d.u32(listAt + i * 4));
                if (sig(vk, 'vk')) lines.push(valueText(vk));
            }
            if (nVal > MAX_VALUES_SHOWN) lines.push('…');
            rows.push({ cells: [full, filetime(d.u64(at + 4)), nSub, nVal], detail: lines.length ? lines.join('\n') : undefined });
        }
        const kids = nSub > 0 ? subkeyOffsets(d.u32(at + 0x1c)).map(o => cell(o)).filter(a => sig(a, 'nk')) : [];
        for (let i = kids.length - 1; i >= 0; i--) stack.push({ at: kids[i], path: full });
    }
    const summary: Array<[string, string]> = [
        ['hiveName', printable(d.utf16z(48, 64))],
        ['written', filetime(d.u64(12))],
        ['hiveVersion', `${d.u32(20)}.${d.u32(24)}`],
        ['keys', String(total)],
        ['values', String(valuesTotal)],
    ];
    const notes = ['hiveNoLogs'];
    if (truncated) notes.push('headOnly');
    return {
        format: 'hive',
        summary,
        sections: [section('keys', [col('key', { mono: true }), col('written', { mono: true }), col('subkeys', { num: true }), col('values', { num: true })], rows, total)],
        notes,
    };
}

/** The text export of regedit: `Windows Registry Editor Version 5.00` or `REGEDIT4`. */
export function sniffRegText(head: Uint8Array): boolean {
    const bom16 = head.length > 2 && head[0] === 0xff && head[1] === 0xfe;
    const text = bom16 ? new TextDecoder('utf-16le').decode(head.subarray(2, 400)) : new TextDecoder().decode(head.subarray(0, 200)).replace(/^\uFEFF/, '');
    return /^(?:Windows Registry Editor Version|REGEDIT[0-9])/i.test(text);
}

export function parseRegText(text: string): Doc {
    const rows: Row[] = [];
    let cur: { path: string; lines: string[] } | null = null;
    let values = 0;
    const flush = () => {
        if (cur) rows.push({ cells: [cur.path, cur.lines.filter(l => l !== '').length], detail: cur.lines.join('\n') || undefined });
    };
    let header = '';
    // A value can run over several lines (a hex value ends its lines with a backslash).
    let carry = false;
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const line = raw.trimEnd();
        if (!header && /^(?:Windows Registry Editor|REGEDIT)/i.test(line)) { header = line.replace(/^\uFEFF/, ''); continue; }
        const key = /^\[(-?)(.*)\]$/.exec(line);
        if (key && !carry) { flush(); cur = { path: `${key[1] ? '(delete) ' : ''}${key[2]}`, lines: [] }; continue; }
        if (!cur || (line === '' && !carry)) continue;
        if (carry) cur.lines[cur.lines.length - 1] += line.trim();
        else { cur.lines.push(line); values++; }
        carry = line.endsWith('\\');
        if (carry) cur.lines[cur.lines.length - 1] = cur.lines[cur.lines.length - 1].slice(0, -1);
    }
    flush();
    if (!header) throw new ForensicError('notReg');
    return {
        format: 'reg',
        summary: [['header', header], ['keys', String(rows.length)], ['values', String(values)]],
        sections: [section('keys', [col('key', { mono: true }), col('values', { num: true })], rows)],
        notes: [],
    };
}
