import { Bin, hex, printable } from './bin';
import { ForensicError, MAX_ROWS, col, section, type Doc, type Row } from './model';
import { typeName } from './classfile';

// Android Dalvik executables: `.dex` itself, and the `.vdex` / `.odex` files ART
// writes next to an app, which carry the dex files inside. The class definitions
// with their methods (and the size of each method's code), the strings and the
// method references. Bytecode is not disassembled.

export const isDex = (b: Uint8Array): boolean => b.length >= 112 && b[0] === 0x64 && b[1] === 0x65 && b[2] === 0x78 && b[3] === 0x0a && b[7] === 0;

const ACCESS: Array<[number, string]> = [[0x1, 'public'], [0x2, 'private'], [0x4, 'protected'], [0x8, 'static'], [0x10, 'final'], [0x20, 'synchronized'], [0x100, 'native'], [0x200, 'interface'], [0x400, 'abstract'], [0x1000, 'synthetic'], [0x4000, 'enum'], [0x10000, 'constructor']];
const flagText = (v: number) => ACCESS.filter(([m]) => (v & m) !== 0).map(([, n]) => n).join(' ');

function uleb(d: Bin, p: number): [number, number] {
    let r = 0;
    let shift = 0;
    for (let i = 0; i < 5 && p < d.length; i++) {
        const b = d.u8(p++);
        r += (b & 0x7f) * 2 ** shift;
        if (!(b & 0x80)) break;
        shift += 7;
    }
    return [r, p];
}

const MAX_STRINGS = 200_000;

function parseOneDex(bytes: Uint8Array): Doc {
    const d = new Bin(bytes);
    const version = d.latin1(4, 3);
    const stringsN = d.u32(56);
    const stringsOff = d.u32(60);
    const typesN = d.u32(64);
    const typesOff = d.u32(68);
    const protosN = d.u32(72);
    const protosOff = d.u32(76);
    const fieldsN = d.u32(80);
    const methodsN = d.u32(88);
    const methodsOff = d.u32(92);
    const classesN = d.u32(96);
    const classesOff = d.u32(100);
    if (!d.has(stringsOff, Math.min(stringsN, MAX_STRINGS) * 4) || !d.has(typesOff, typesN * 4) || !d.has(methodsOff, methodsN * 8) || !d.has(classesOff, classesN * 32)) throw new ForensicError('truncated');
    const strCache = new Map<number, string>();
    const str = (i: number): string => {
        if (i === 0xffffffff || i >= stringsN) return '';
        let s = strCache.get(i);
        if (s === undefined) {
            const off = d.u32(stringsOff + i * 4);
            const [, start] = uleb(d, off);
            s = d.has(off, 1) ? d.cstr(start, 1 << 16) : '';
            strCache.set(i, s);
        }
        return s;
    };
    const type = (i: number): string => (i < typesN ? typeName(str(d.u32(typesOff + i * 4))) : '');
    const protoSig = (i: number): string => {
        if (i >= protosN || !d.has(protosOff + i * 12, 12)) return '';
        const o = protosOff + i * 12;
        const params: string[] = [];
        const list = d.u32(o + 8);
        if (list && d.has(list, 4)) {
            const n = Math.min(d.u32(list), 255);
            for (let k = 0; k < n && d.has(list + 4 + k * 2, 2); k++) params.push(type(d.u16(list + 4 + k * 2)));
        }
        return `(${params.join(', ')}) ${type(d.u32(o + 4))}`;
    };
    const methodName = (i: number) => str(d.u32(methodsOff + i * 8 + 4));
    const methodSig = (i: number) => protoSig(d.u16(methodsOff + i * 8 + 2));

    const classRows: Row[] = [];
    const methodRows: Row[] = [];
    let methodTotal = 0;
    for (let c = 0; c < classesN; c++) {
        const o = classesOff + c * 32;
        const name = type(d.u32(o));
        const dataOff = d.u32(o + 24);
        let nMethods = 0;
        if (dataOff && d.has(dataOff, 4)) {
            let p = dataOff;
            const sizes: number[] = [];
            for (let k = 0; k < 4; k++) { const [v, np] = uleb(d, p); sizes.push(v); p = np; }
            // fields: (index diff, access)
            for (let k = 0; k < sizes[0] + sizes[1]; k++) { p = uleb(d, uleb(d, p)[1])[1]; }
            for (let group = 2; group < 4; group++) {
                let idx = 0;
                for (let k = 0; k < sizes[group] && p < d.length; k++) {
                    const [diff, p1] = uleb(d, p);
                    const [acc, p2] = uleb(d, p1);
                    const [codeOff, p3] = uleb(d, p2);
                    p = p3;
                    idx += diff;
                    nMethods++;
                    methodTotal++;
                    if (methodRows.length < MAX_ROWS && idx < methodsN) {
                        const regs = codeOff && d.has(codeOff, 16) ? d.u16(codeOff) : null;
                        const units = codeOff && d.has(codeOff, 16) ? d.u32(codeOff + 12) : null;
                        methodRows.push({ cells: [name, methodName(idx), methodSig(idx), flagText(acc), regs, units] });
                    }
                }
            }
        }
        classRows.push({ cells: [name, type(d.u32(o + 8)) === 'java.lang.Object' ? '' : type(d.u32(o + 8)), flagText(d.u32(o + 4)), str(d.u32(o + 16)), nMethods] });
    }
    const stringRows: Row[] = [];
    for (let i = 0; i < Math.min(stringsN, MAX_STRINGS); i++) if (stringRows.length < MAX_ROWS) stringRows.push({ cells: [i, printable(str(i))] });
    return {
        format: 'dex',
        summary: [['dexVersion', version], ['classes', String(classesN)], ['methodRefs', String(methodsN)], ['fieldRefs', String(fieldsN)], ['strings', String(stringsN)], ['types', String(typesN)]],
        sections: [
            section('classes', [col('name', { mono: true }), col('superclass', { mono: true }), col('flags'), col('sourceFile'), col('methods', { num: true })], classRows),
            section('methods', [col('class', { mono: true }), col('name', { mono: true }), col('signature', { mono: true }), col('flags'), col('registers', { num: true }), col('codeUnits', { num: true })], methodRows, methodTotal),
            section('strings', [col('index', { num: true }), col('value', { mono: true })], stringRows, Math.min(stringsN, MAX_STRINGS)),
        ].filter(s => s.total > 0),
        notes: ['noDisasm'],
    };
}

const SCAN_LIMIT = 48 * 1024 * 1024;

export function parseDex(bytes: Uint8Array, filename: string): Doc {
    if (isDex(bytes)) return parseOneDex(bytes.subarray(0, Math.min(bytes.length, new Bin(bytes).u32(32) || bytes.length)));
    const isVdex = bytes.length > 8 && bytes[0] === 0x76 && bytes[1] === 0x64 && bytes[2] === 0x65 && bytes[3] === 0x78;
    const d = new Bin(bytes);
    const header: Array<[string, string]> = [];
    if (isVdex) header.push(['vdexVersion', d.latin1(4, 4).replace(/\0/g, '')]);
    // An oat header sits at the start of the oatdata of an ELF `.odex`.
    const limit = Math.min(bytes.length, SCAN_LIMIT);
    let oatAt = -1;
    if (!isVdex) for (let i = 0; i + 16 < Math.min(limit, 1 << 20); i += 4) if (bytes[i] === 0x6f && bytes[i + 1] === 0x61 && bytes[i + 2] === 0x74 && bytes[i + 3] === 0x0a) { oatAt = i; break; }
    if (oatAt >= 0) {
        const isa: Record<number, string> = { 1: 'ARM', 2: 'ARM64', 3: 'x86', 4: 'x86-64', 5: 'MIPS', 6: 'MIPS64' };
        header.push(['oatVersion', d.latin1(oatAt + 4, 3)], ['instructionSet', isa[d.u32(oatAt + 12)] ?? String(d.u32(oatAt + 12))], ['dexFiles', String(d.u32(oatAt + 20))]);
    }
    const found: number[] = [];
    for (let i = 0; i + 112 <= limit && found.length < 64; i += 4) {
        if (bytes[i] === 0x64 && bytes[i + 1] === 0x65 && bytes[i + 2] === 0x78 && bytes[i + 3] === 0x0a && bytes[i + 7] === 0 && bytes[i + 4] === 0x30) {
            const sz = d.u32(i + 32);
            if (d.u32(i + 36) === 0x70 && d.u32(i + 40) === 0x12345678 && i + sz <= bytes.length) { found.push(i); i += sz - 4; }
        }
    }
    if (found.length === 0) {
        if (!isVdex && oatAt < 0) throw new ForensicError('notDex');
        // Compressed dex, or an oat file whose dex lives in the vdex.
        return { format: filename.toLowerCase().endsWith('.vdex') ? 'vdex' : 'odex', summary: header, sections: [], notes: ['noDexInside'] };
    }
    const first = found[0];
    const doc = parseOneDex(bytes.subarray(first, first + d.u32(first + 32)));
    return {
        format: isVdex ? 'vdex' : 'odex',
        summary: [...header, ['dexFiles', String(found.length)], ['dexOffset', `0x${hex(first)}`], ...doc.summary],
        sections: doc.sections,
        notes: found.length > 1 ? ['firstDexOnly', ...doc.notes] : doc.notes,
    };
}
