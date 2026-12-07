import { Bin, hex } from './bin';
import { ForensicError, col, section, type Doc, type Row } from './model';

// A JVM class file: version, access flags, the constant pool, fields and methods
// (with the size of each method's code). Bytecode is not disassembled.

/** `CAFEBABE` followed by a Java class version. A Mach-O fat binary starts the same way, with a small architecture count where a class has its minor version and a major of at least 45. */
export function isClassFile(b: Uint8Array): boolean {
    if (b.length < 10 || b[0] !== 0xca || b[1] !== 0xfe || b[2] !== 0xba || b[3] !== 0xbe) return false;
    const major = (b[6] << 8) | b[7];
    return major >= 45 && major < 100;
}

const CLASS_FLAGS: Array<[number, string]> = [[0x1, 'public'], [0x10, 'final'], [0x20, 'super'], [0x200, 'interface'], [0x400, 'abstract'], [0x1000, 'synthetic'], [0x2000, 'annotation'], [0x4000, 'enum'], [0x8000, 'module']];
const MEMBER_FLAGS: Array<[number, string]> = [[0x1, 'public'], [0x2, 'private'], [0x4, 'protected'], [0x8, 'static'], [0x10, 'final'], [0x20, 'synchronized'], [0x40, 'volatile'], [0x80, 'transient'], [0x100, 'native'], [0x400, 'abstract'], [0x800, 'strict'], [0x1000, 'synthetic']];
const flagText = (v: number, table: Array<[number, string]>) => table.filter(([m]) => (v & m) !== 0).map(([, n]) => n).join(' ');

const PRIMITIVES: Record<string, string> = { B: 'byte', C: 'char', D: 'double', F: 'float', I: 'int', J: 'long', S: 'short', Z: 'boolean', V: 'void' };

/** `Ljava/lang/String;` as `java.lang.String`, `[I` as `int[]`. */
export function typeName(desc: string): string {
    let dims = 0;
    while (desc[dims] === '[') dims++;
    const base = desc.slice(dims);
    const name = base[0] === 'L' ? base.slice(1, -1).replace(/\//g, '.') : PRIMITIVES[base] ?? base;
    return name + '[]'.repeat(dims);
}

/** `(ILjava/lang/String;)V` as `(int, java.lang.String) void`. */
function methodSignature(desc: string): string {
    const m = /^\((.*)\)(.*)$/.exec(desc);
    if (!m) return desc;
    const params: string[] = [];
    const re = /\[*(?:L[^;]*;|[BCDFIJSZ])/g;
    let x: RegExpExecArray | null;
    while ((x = re.exec(m[1]))) params.push(typeName(x[0]));
    return `(${params.join(', ')}) ${typeName(m[2])}`;
}

const TAGS: Record<number, string> = { 1: 'Utf8', 3: 'Integer', 4: 'Float', 5: 'Long', 6: 'Double', 7: 'Class', 8: 'String', 9: 'Fieldref', 10: 'Methodref', 11: 'InterfaceMethodref', 12: 'NameAndType', 15: 'MethodHandle', 16: 'MethodType', 17: 'Dynamic', 18: 'InvokeDynamic', 19: 'Module', 20: 'Package' };

export function parseClassFile(bytes: Uint8Array): Doc {
    if (!isClassFile(bytes)) throw new ForensicError('notClass');
    const d = new Bin(bytes, false);
    const minor = d.u16(4);
    const major = d.u16(6);
    const count = d.u16(8);
    const pool: Array<{ tag: number; a: number; b: number; text: string }> = new Array(count);
    let p = 10;
    for (let i = 1; i < count; i++) {
        if (!d.has(p, 1)) throw new ForensicError('truncated');
        const tag = d.u8(p);
        const e = { tag, a: 0, b: 0, text: '' };
        pool[i] = e;
        switch (tag) {
            case 1: { const n = d.u16(p + 1); e.text = new TextDecoder().decode(bytes.subarray(p + 3, p + 3 + n)); p += 3 + n; break; }
            case 3: e.a = d.i32(p + 1); p += 5; break;
            case 4: e.text = String(d.v.getFloat32(p + 1)); p += 5; break;
            case 5: e.text = String(d.v.getBigInt64(p + 1)); p += 9; i++; break;
            case 6: e.text = String(d.v.getFloat64(p + 1)); p += 9; i++; break;
            case 7: case 8: case 16: case 19: case 20: e.a = d.u16(p + 1); p += 3; break;
            case 15: e.a = d.u8(p + 1); e.b = d.u16(p + 2); p += 4; break;
            case 9: case 10: case 11: case 12: case 17: case 18: e.a = d.u16(p + 1); e.b = d.u16(p + 3); p += 5; break;
            default: throw new ForensicError('badStructure');
        }
    }
    const utf = (i: number): string => pool[i]?.tag === 1 ? pool[i].text : '';
    const cls = (i: number): string => (pool[i]?.tag === 7 ? utf(pool[i].a).replace(/\//g, '.') : '');
    const show = (i: number, depth = 0): string => {
        const e = pool[i];
        if (!e || depth > 4) return '';
        switch (e.tag) {
            case 1: case 4: case 5: case 6: return e.text;
            case 3: return String(e.a);
            case 7: case 8: case 16: case 19: case 20: return show(e.a, depth + 1);
            case 12: return `${utf(e.a)} ${utf(e.b)}`;
            case 9: case 10: case 11: return `${cls(e.a)}.${show(e.b, depth + 1)}`;
            case 15: return `${e.a} #${e.b}`;
            default: return `#${e.a}:${show(e.b, depth + 1)}`;
        }
    };
    const access = d.u16(p);
    const thisClass = cls(d.u16(p + 2));
    const superClass = cls(d.u16(p + 4));
    const nIfaces = d.u16(p + 6);
    const ifaces: string[] = [];
    for (let i = 0; i < nIfaces; i++) ifaces.push(cls(d.u16(p + 8 + i * 2)));
    p += 8 + nIfaces * 2;
    let sourceFile = '';
    const members = (): Row[] => {
        const n = d.u16(p);
        p += 2;
        const rows: Row[] = [];
        for (let i = 0; i < n; i++) {
            if (!d.has(p, 8)) throw new ForensicError('truncated');
            const acc = d.u16(p);
            const name = utf(d.u16(p + 2));
            const desc = utf(d.u16(p + 4));
            const na = d.u16(p + 6);
            p += 8;
            let codeLen = 0;
            let constant = '';
            for (let k = 0; k < na; k++) {
                const an = utf(d.u16(p));
                const len = d.u32(p + 2);
                if (an === 'Code' && d.has(p + 6, 8)) codeLen = d.u32(p + 6 + 4);
                if (an === 'ConstantValue') constant = show(d.u16(p + 6));
                p += 6 + len;
            }
            rows.push({ cells: [name, desc.startsWith('(') ? methodSignature(desc) : typeName(desc), flagText(acc, MEMBER_FLAGS), codeLen || constant || null] });
        }
        return rows;
    };
    const fields = members();
    const methods = members();
    if (d.has(p, 2)) {
        const na = d.u16(p);
        p += 2;
        for (let k = 0; k < na && d.has(p, 6); k++) {
            const an = utf(d.u16(p));
            const len = d.u32(p + 2);
            if (an === 'SourceFile') sourceFile = utf(d.u16(p + 6));
            p += 6 + len;
        }
    }
    const summary: Array<[string, string]> = [
        ['class', thisClass], ['superclass', superClass], ['classVersion', `${major}.${minor} (Java ${major - 44})`],
        ['access', flagText(access, CLASS_FLAGS)], ['fields', String(fields.length)], ['methods', String(methods.length)], ['constants', String(count - 1)],
    ];
    if (sourceFile) summary.push(['sourceFile', sourceFile]);
    if (ifaces.length) summary.push(['interfaces', ifaces.join(', ')]);
    const poolRows: Row[] = [];
    for (let i = 1; i < count; i++) if (pool[i]) poolRows.push({ cells: [i, TAGS[pool[i].tag] ?? `0x${hex(pool[i].tag)}`, show(i)] });
    return {
        format: 'class',
        summary,
        sections: [
            section('methods', [col('name', { mono: true }), col('signature', { mono: true }), col('flags'), col('codeBytes', { num: true })], methods),
            section('fields', [col('name', { mono: true }), col('type', { mono: true }), col('flags'), col('value')], fields),
            section('constants', [col('index', { num: true }), col('kind'), col('value', { mono: true })], poolRows),
        ].filter(s => s.total > 0),
        notes: ['noDisasm'],
    };
}
