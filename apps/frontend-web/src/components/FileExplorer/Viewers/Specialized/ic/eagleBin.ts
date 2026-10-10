// Autodesk EAGLE binary files (file format 3, 4 and 5) → the node tree the
// v6+ XML reader already understands.
//
// EAGLE kept a proprietary binary format until version 6 replaced it with XML,
// and a lot of published hardware still ships the older files. A binary file is
// a flat run of 24-byte records: the first two bytes select the record type and
// the rest is a fixed field layout for that type. Records nest by count — a
// record states how many of the records after it belong to it — and strings too
// long for their field are pushed into a pool at the end of the file, leaving
// 0x7F behind as a placeholder.
//
// The output here is the same `XmlNode` tree `xmlLite.ts` produces for a v6
// file, so `eagleXml.ts` converts it without knowing which format it came from
// and boards, schematics and libraries all reach the renderer the same way.
//
// Autodesk never published the layout. The offsets below follow the
// reverse-engineered description in pcb-rnd's io_eagle plugin (eagle_bin.c),
// which is the most complete public account of the format.

import type { XmlNode } from './xmlLite';

const BLOCK = 24;

/** Binary coordinates are decimicrons — 1/10000 mm. */
const DU = 10000;

/** A string field holding this byte instead of text points at the pool. */
const LONG_TEXT = 0x7f;

/* ------------------------------------------------------------------ records */

type FieldKind =
    | 'int'    // signed little-endian integer
    | 'uint'   // unsigned little-endian integer
    | 'bit'    // one bit of a byte, as 0/1
    | 'bits'   // a bit range of a 1- or 2-byte field
    | 'str';   // fixed width, NUL padded

interface Field {
    name: string;
    kind: FieldKind;
    off: number;
    /** Byte length, or the mask for `bit`. */
    len: number;
    /** `bits` only: inclusive bit range, counted from the LSB. */
    first?: number;
    last?: number;
}

/** How many of the following records belong to this one. */
interface Sub {
    off: number;
    len: number;
    /** `direct` counts immediate children, the others count the whole subtree. */
    mode: 'rec' | 'rec' | 'rec1';
    /** Wrap the group in a node of this name, the way the XML nests them. */
    wrap?: string;
}

interface Rule {
    /** Record type word; only its high byte identifies the record. */
    cmd: number;
    tag: string;
    subs?: Sub[];
    fields?: Field[];
}

const i = (name: string, off: number, len: number): Field => ({ name, kind: 'int', off, len });
const u = (name: string, off: number, len: number): Field => ({ name, kind: 'uint', off, len });
const b = (name: string, off: number, mask: number): Field => ({ name, kind: 'bit', off, len: mask });
const f = (name: string, off: number, len: number, first: number, last: number): Field =>
    ({ name, kind: 'bits', off, len, first, last });
const s = (name: string, off: number, len: number): Field => ({ name, kind: 'str', off, len });

/** Text-shaped records: one layout, several meanings. */
const TEXT_FIELDS: Field[] = [
    u('layer', 3, 1), i('x', 4, 4), i('y', 8, 4), i('half_size', 12, 2),
    f('ratio', 14, 2, 2, 6), f('bin_rot', 16, 2, 0, 11), f('mirrored', 16, 2, 12, 12),
    f('spin', 16, 2, 14, 14), s('textfield', 18, 6),
];

const ARC_FIELDS: Field[] = [
    f('arc_negflags', 19, 1, 0, 7),
    u('arc_c1', 7, 1), u('arc_c2', 11, 1), u('arc_c3', 15, 1),
    u('arc_x1', 4, 3), u('arc_y1', 8, 3), u('arc_x2', 12, 3), u('arc_y2', 16, 3),
];

const RULES: Rule[] = [
    { cmd: 0x1000, tag: 'drawing', subs: [{ off: 4, len: 4, mode: 'rec1' }] },
    { cmd: 0x1100, tag: 'unknown11' },
    { cmd: 0x1200, tag: 'grid' },
    {
        cmd: 0x1300, tag: 'layer',
        fields: [
            u('number', 3, 1), b('side', 2, 0x10), f('visible', 2, 1, 2, 3), b('active', 2, 0x02),
            f('fill', 5, 1, 0, 3), f('color', 6, 1, 0, 5), s('name', 15, 9),
        ],
    },
    {
        // Libraries and parts first, then one group per sheet, then attributes.
        cmd: 0x1400, tag: 'schema',
        subs: [
            { off: 4, len: 4, mode: 'rec' },
            { off: 8, len: 4, mode: 'rec' },
            { off: 12, len: 4, mode: 'rec' },
        ],
    },
    {
        cmd: 0x1500, tag: 'library',
        subs: [{ off: 4, len: 4, mode: 'rec' }, { off: 8, len: 4, mode: 'rec' }, { off: 12, len: 4, mode: 'rec' }],
        fields: [s('name', 16, 8)],
    },
    // The three group headers repeat their library's name, and a long one is
    // pooled like any other, so they have to be read even though nothing here
    // uses them — skipping one would shift every later string.
    { cmd: 0x1700, tag: 'devices', subs: [{ off: 4, len: 4, mode: 'rec' }], fields: [s('library', 16, 8)] },
    { cmd: 0x1800, tag: 'symbols', subs: [{ off: 4, len: 4, mode: 'rec' }], fields: [s('library', 16, 8)] },
    {
        cmd: 0x1900, tag: 'packages',
        subs: [{ off: 4, len: 4, mode: 'rec' }], fields: [s('desc', 10, 6), s('library', 16, 8)],
    },
    {
        // Drawn sheet furniture, then the parts placed on it, then busses and nets.
        cmd: 0x1a00, tag: 'schemasheet',
        subs: [
            { off: 2, len: 2, mode: 'rec', wrap: 'plain' },
            { off: 12, len: 4, mode: 'rec', wrap: 'parts' },
            { off: 16, len: 4, mode: 'rec', wrap: 'busses' },
            { off: 20, len: 4, mode: 'rec', wrap: 'nets' },
        ],
    },
    {
        cmd: 0x1b00, tag: 'board',
        subs: [
            { off: 12, len: 4, mode: 'rec', wrap: 'libraries' },
            { off: 2, len: 2, mode: 'rec', wrap: 'plain' },
            { off: 16, len: 4, mode: 'rec', wrap: 'elements' },
            { off: 20, len: 4, mode: 'rec', wrap: 'signals' },
        ],
    },
    {
        cmd: 0x1c00, tag: 'signal',
        subs: [{ off: 2, len: 2, mode: 'rec' }], fields: [s('name', 16, 8)],
    },
    { cmd: 0x1d00, tag: 'symbol', subs: [{ off: 2, len: 2, mode: 'rec' }], fields: [s('name', 16, 8)] },
    {
        cmd: 0x1e00, tag: 'package',
        subs: [{ off: 2, len: 2, mode: 'rec' }], fields: [s('desc', 13, 5), s('name', 18, 6)],
    },
    { cmd: 0x1f00, tag: 'schemanet', subs: [{ off: 2, len: 2, mode: 'rec' }], fields: [s('name', 18, 6)] },
    { cmd: 0x2000, tag: 'path', subs: [{ off: 2, len: 2, mode: 'rec' }] },
    {
        cmd: 0x2100, tag: 'polygon',
        subs: [{ off: 2, len: 2, mode: 'rec' }],
        fields: [i('half_width', 12, 2), u('layer', 18, 1), b('pour', 19, 0x01)],
    },
    {
        cmd: 0x2200, tag: 'wire',
        fields: [
            u('layer', 3, 1), i('half_width', 20, 2), b('clockwise', 22, 0x20), u('linetype', 23, 1),
            i('x1', 4, 4), i('y1', 8, 4), i('x2', 12, 4), i('y2', 16, 4),
            ...ARC_FIELDS,
        ],
    },
    {
        cmd: 0x2400, tag: 'arc',
        fields: [
            u('layer', 3, 1), i('half_width', 20, 2), b('clockwise', 22, 0x20), u('arctype', 23, 1),
            i('x1', 4, 4), i('y1', 8, 4), i('x2', 12, 4), i('y2', 16, 4),
            ...ARC_FIELDS,
        ],
    },
    {
        cmd: 0x2500, tag: 'circle',
        fields: [u('layer', 3, 1), i('x', 4, 4), i('y', 8, 4), i('radius', 12, 4), i('half_width', 20, 4)],
    },
    {
        cmd: 0x2600, tag: 'rectangle',
        fields: [u('layer', 3, 1), i('x1', 4, 4), i('y1', 8, 4), i('x2', 12, 4), i('y2', 16, 4), i('bin_rot', 20, 2)],
    },
    {
        cmd: 0x2700, tag: 'junction',
        fields: [u('layer', 3, 1), i('x', 4, 4), i('y', 8, 4), i('half_diameter', 12, 2)],
    },
    {
        cmd: 0x2800, tag: 'hole',
        fields: [i('x', 4, 4), i('y', 8, 4), f('half_drill', 12, 2, 0, 15)],
    },
    {
        cmd: 0x2900, tag: 'via',
        fields: [
            i('shape', 2, 1), i('x', 4, 4), i('y', 8, 4),
            f('half_drill', 12, 2, 0, 15), f('half_diameter', 14, 2, 0, 15), u('layers', 16, 1),
        ],
    },
    {
        cmd: 0x2a00, tag: 'pad',
        fields: [
            i('shape', 2, 1), i('x', 4, 4), i('y', 8, 4),
            f('half_drill', 12, 2, 0, 15), f('half_diameter', 14, 2, 0, 15),
            i('bin_rot', 16, 2), s('name', 19, 5),
        ],
    },
    {
        cmd: 0x2b00, tag: 'smd',
        fields: [
            i('roundness', 2, 1), u('layer', 3, 1), i('x', 4, 4), i('y', 8, 4),
            f('half_dx', 12, 2, 0, 15), f('half_dy', 14, 2, 0, 15), f('bin_rot', 16, 2, 0, 11),
            s('name', 19, 5),
        ],
    },
    {
        cmd: 0x2c00, tag: 'pin',
        fields: [
            f('function', 2, 1, 0, 1), f('visible', 2, 1, 6, 7), i('x', 4, 4), i('y', 8, 4),
            f('direction', 12, 1, 0, 3), f('length', 12, 1, 4, 5), f('bin_rot', 12, 1, 6, 7),
            i('swaplevel', 13, 1), s('name', 14, 10),
        ],
    },
    {
        cmd: 0x2d00, tag: 'gate',
        fields: [i('x', 4, 4), i('y', 8, 4), i('addlevel', 12, 1), i('swap', 13, 1), i('symno', 14, 2), s('name', 16, 8)],
    },
    {
        cmd: 0x2e00, tag: 'element',
        subs: [{ off: 2, len: 2, mode: 'rec' }],
        fields: [
            i('x', 4, 4), i('y', 8, 4), i('library', 12, 2), i('package', 14, 2),
            f('bin_rot', 16, 2, 0, 11), b('mirrored', 17, 0x10), b('spin', 17, 0x40),
        ],
    },
    { cmd: 0x2f00, tag: 'element2', fields: [s('name', 2, 8), s('value', 10, 14)] },
    {
        cmd: 0x3000, tag: 'instance',
        subs: [{ off: 2, len: 2, mode: 'rec' }],
        fields: [
            i('x', 4, 4), i('y', 8, 4), i('placed', 12, 2), i('gateno', 14, 2),
            f('bin_rot', 16, 2, 10, 11), f('mirrored', 16, 2, 12, 12), b('smashed', 18, 0x01),
        ],
    },
    { cmd: 0x3100, tag: 'text', fields: TEXT_FIELDS },
    { cmd: 0x3300, tag: 'netbuslabel', fields: TEXT_FIELDS },
    { cmd: 0x3400, tag: 'smashedname', fields: TEXT_FIELDS },
    { cmd: 0x3500, tag: 'smashedvalue', fields: TEXT_FIELDS },
    {
        cmd: 0x3600, tag: 'packagevariant',
        subs: [{ off: 2, len: 2, mode: 'rec' }],
        fields: [i('package', 4, 2), s('table', 6, 13), s('name', 19, 5)],
    },
    {
        cmd: 0x3700, tag: 'device',
        // Variants come first in the stream even though the gate count is
        // stored ahead of the variant count.
        subs: [{ off: 4, len: 2, mode: 'rec', wrap: 'variants' }, { off: 2, len: 2, mode: 'rec', wrap: 'gates' }],
        fields: [s('prefix', 8, 5), s('desc', 13, 5), s('name', 18, 6)],
    },
    {
        cmd: 0x3800, tag: 'part',
        subs: [{ off: 2, len: 2, mode: 'rec' }],
        fields: [
            i('lib', 4, 2), i('device', 6, 2), i('variant', 8, 1), i('technology', 9, 2),
            s('name', 11, 5), s('value', 16, 8),
        ],
    },
    { cmd: 0x3a00, tag: 'schemabus', subs: [{ off: 2, len: 2, mode: 'rec' }] },
    { cmd: 0x3c00, tag: 'variantconnections' },
    { cmd: 0x3d00, tag: 'schemaconnection' },
    { cmd: 0x3e00, tag: 'contactref', fields: [i('partnumber', 4, 2), i('pin', 6, 2)] },
    { cmd: 0x3f00, tag: 'smashedpart', fields: TEXT_FIELDS },
    { cmd: 0x4000, tag: 'smashedgate', fields: TEXT_FIELDS },
    { cmd: 0x4100, tag: 'attribute', fields: TEXT_FIELDS },
    { cmd: 0x4200, tag: 'attributevalue', fields: [s('symbol', 2, 5), s('attribute', 7, 17)] },
    {
        cmd: 0x4300, tag: 'frame',
        fields: [
            u('layer', 3, 1), i('x1', 4, 4), i('y1', 8, 4), i('x2', 12, 4), i('y2', 16, 4),
            i('cols', 20, 1), i('rows', 21, 1), i('borders', 22, 1),
        ],
    },
    { cmd: 0x4400, tag: 'smashedxref', fields: TEXT_FIELDS },
    { cmd: 0x5300, tag: 'unknown53' },
];

/**
 * Which fields can be pushed into the string pool, in the order they sit in
 * the record.
 *
 * The pool is read straight through, so a record with two long fields claims
 * two entries and has to claim them in the order EAGLE wrote them — the order
 * of their offsets, not of their names.
 */
const POOLED: Record<string, string[]> = {
    text: ['textfield'], netbuslabel: ['textfield'], smashedname: ['textfield'],
    smashedvalue: ['textfield'], smashedpart: ['textfield'], smashedgate: ['textfield'],
    attribute: ['textfield'], smashedxref: ['textfield'],
    layer: ['name'], library: ['name'], signal: ['name'], symbol: ['name'], schemanet: ['name'],
    pad: ['name'], smd: ['name'], pin: ['name'], gate: ['name'],
    element2: ['name', 'value'], part: ['name', 'value'],
    devices: ['library'], symbols: ['library'],
    // Names are written before descriptions, which is not the order the two
    // sit in inside the record.
    packages: ['library', 'desc'], package: ['name', 'desc'],
    device: ['prefix', 'name', 'desc'], packagevariant: ['name', 'table'],
};

/* -------------------------------------------------------------- block reader */

interface Rec {
    tag: string;
    n: Record<string, number>;
    t: Record<string, string>;
    kids: Rec[];
}

const newRec = (tag: string): Rec => ({ tag, n: {}, t: {}, kids: [] });

function uint(v: Uint8Array, off: number, len: number): number {
    let out = 0;
    for (let k = len - 1; k >= 0; k--) out = out * 256 + v[off + k];
    return out;
}

function int(v: Uint8Array, off: number, len: number): number {
    const raw = uint(v, off, len);
    const sign = 2 ** (len * 8 - 1);
    return raw >= sign ? raw - sign * 2 : raw;
}

/** Latin-1, NUL terminated: these files predate UTF-8 in EAGLE. */
function fixedStr(v: Uint8Array, off: number, len: number): string {
    let out = '';
    for (let k = 0; k < len; k++) {
        const c = v[off + k];
        if (c === 0) break;
        out += String.fromCharCode(c);
    }
    return out;
}

/**
 * The low byte of a record's type word carries flags — visibility, locking,
 * which side of the board a thing sits on — that mean nothing here, and the
 * values differ between EAGLE versions (`0x1a00`, `0x1a40` and `0x1a60` are all
 * sheets). The high byte alone selects the record and no two types share one.
 */
const BY_KIND = new Map<number, Rule>(RULES.map(r => [r.cmd >> 8, r]));

/** Marks the string pool rather than a record, and shares `layer`'s high byte. */
const FREE_TEXT_CMD = 0x1312;

const ruleFor = (cmd: number): Rule | undefined =>
    cmd === FREE_TEXT_CMD ? undefined : BY_KIND.get(cmd >> 8);

/** Deepest group nesting accepted; a real drawing needs about eight. */
export const MAX_BIN_DEPTH = 48;

class Reader {
    private pos = 0;
    /** Record types stepped over because they are not in the table. */
    readonly unknown = new Map<number, number>();
    /** Long strings, in the order the records reference them. */
    private pool: string[] = [];
    private poolAt = 0;

    constructor(private readonly buf: Uint8Array) { }

    /** Read the drawing tree, then splice in the strings that live in the pool. */
    read(): Rec | undefined {
        const root = newRec('#root');
        this.block(root, { left: -1 }, 0);
        this.readPool();
        for (const k of root.kids) this.fixPooled(k);
        return root.kids[0];
    }

    /**
     * One record and everything nested under it; returns how many were read.
     *
     * A subsection states either how many immediate children follow or how many
     * records its whole subtree spans, so the counter is handed down and each
     * level spends from it. A negative budget means "no limit", which is how
     * the outermost call reads the one drawing record.
     */
    private block(parent: Rec, budget: { left: number }, depth: number): number {
        // The tree a real file holds is about eight levels deep (drawing,
        // schematic, libraries, library, packages, package, a wire). Each
        // record may open a group, so a chain of 24-byte records would nest as
        // deep as the file is long (SD-84).
        if (depth > MAX_BIN_DEPTH) throw new Error('EAGLE binary: records nested too deeply');
        if (this.pos + BLOCK > this.buf.length) return 0;
        const v = this.buf.subarray(this.pos, this.pos + BLOCK);
        const cmd = (v[0] << 8) | v[1];
        // The pool follows the tree; leaving the position on its marker is what
        // lets `readPool` find it.
        if (cmd === FREE_TEXT_CMD) return 0;
        const rule = ruleFor(cmd);
        this.pos += BLOCK;
        if (!rule) {
            // Step over a record type this reader does not know rather than
            // stopping at it: counts are per record, so the groups after it
            // still line up and the viewer shows everything it does read.
            this.unknown.set(cmd, (this.unknown.get(cmd) ?? 0) + 1);
            budget.left -= 1;
            return 1;
        }

        const rec = newRec(rule.tag);
        parent.kids.push(rec);
        for (const fl of rule.fields ?? []) {
            switch (fl.kind) {
                case 'int': rec.n[fl.name] = int(v, fl.off, fl.len); break;
                case 'uint': rec.n[fl.name] = uint(v, fl.off, fl.len); break;
                case 'bit': rec.n[fl.name] = (v[fl.off] & fl.len) ? 1 : 0; break;
                case 'bits': {
                    const first = fl.first ?? 0;
                    const mask = (1 << ((fl.last ?? 0) - first + 1)) - 1;
                    rec.n[fl.name] = (uint(v, fl.off, fl.len) >> first) & mask;
                    break;
                }
                case 'str': rec.t[fl.name] = fixedStr(v, fl.off, fl.len); break;
            }
        }

        budget.left -= 1;
        let used = 1;
        for (const sub of rule.subs ?? []) {
            let want = uint(v, sub.off, sub.len);
            if (sub.mode === 'rec1') want -= 1;
            if (want <= 0) continue;
            const into = sub.wrap ? newRec(sub.wrap) : rec;
            if (sub.wrap) rec.kids.push(into);

            // The count covers the whole group, so spend it from a local purse
            // and charge the total to the caller once the group is done.
            const purse = { left: want };
            while (purse.left > 0) {
                const got = this.block(into, purse, depth + 1);
                if (!got) break;
                used += got;
                budget.left -= got;
            }
        }
        return used;
    }

    /** The pool sits after the tree, behind an `0x13 0x12` marker. */
    private readPool(): void {
        let at = -1;
        for (let k = this.pos; k + 8 <= this.buf.length && k < this.pos + BLOCK * 4; k++) {
            if (this.buf[k] === 0x13 && this.buf[k + 1] === 0x12) { at = k; break; }
        }
        if (at < 0) return;
        const end = Math.min(this.buf.length, at + 8 + uint(this.buf, at + 4, 2));
        let cur = '';
        for (let k = at + 8; k < end; k++) {
            const c = this.buf[k];
            if (c === 0) { this.pool.push(cur); cur = ''; continue; }
            cur += String.fromCharCode(c);
        }
        if (cur) this.pool.push(cur);
    }

    private fixPooled(rec: Rec): void {
        for (const name of POOLED[rec.tag] ?? []) {
            if (rec.t[name]?.charCodeAt(0) === LONG_TEXT) {
                rec.t[name] = this.poolAt < this.pool.length ? this.pool[this.poolAt++] : '';
            }
        }
        for (const k of rec.kids) this.fixPooled(k);
    }
}

/**
 * The raw record tree, before it is reshaped into the XML vocabulary.
 *
 * Exposed for tests and for working out what an unfamiliar file holds; the
 * viewer itself only ever wants `parseEagleBin`.
 */
export function readEagleBinRecords(bytes: Uint8Array): { root?: Rec; unknown: Map<number, number> } {
    const reader = new Reader(bytes);
    const root = reader.read();
    return { root, unknown: reader.unknown };
}

export type EagleBinRecord = Rec;

/* ------------------------------------------------------------- tree → "XML" */

const PAD_SHAPE: Record<number, string> = { 0: 'square', 1: 'round', 2: 'octagon', 3: 'long', 4: 'offset' };
const PIN_LENGTH: Record<number, string> = { 0: 'point', 1: 'short', 2: 'middle', 3: 'long' };
const PIN_DIR: Record<number, string> = {
    0: 'nc', 1: 'in', 2: 'out', 3: 'io', 4: 'oc', 5: 'pwr', 6: 'pas', 7: 'hiz', 8: 'sup',
};
const PIN_FUNC: Record<number, string> = { 0: 'none', 1: 'dot', 2: 'clk', 3: 'dotclk' };
const PIN_VISIBLE: Record<number, string> = { 0: 'off', 1: 'pad', 2: 'pin', 3: 'both' };

const node = (tag: string, attrs: Record<string, string | number> = {}): XmlNode => {
    const out: XmlNode = { tag, attrs: {}, children: [], text: '' };
    for (const [k, v] of Object.entries(attrs)) out.attrs[k] = String(v);
    return out;
};

const mm = (v: number | undefined): number => (v ?? 0) / DU;

const kidsOf = (rec: Rec | undefined, tag: string): Rec[] =>
    rec ? rec.kids.filter(k => k.tag === tag) : [];

const kidOf = (rec: Rec | undefined, tag: string): Rec | undefined =>
    rec ? rec.kids.find(k => k.tag === tag) : undefined;

/** `R90`, `MR180`, `SMR0` — the same spelling the XML uses. */
function rotOf(rec: Rec): string {
    const raw = rec.n.bin_rot ?? 0;
    // v4 and v5 count 4096 to the turn; v3 packs whole quadrants into a nibble.
    const deg = raw >= 1024 ? Math.round((360 * raw) / 4096) : (raw & 0xf0) * 90;
    return `${rec.n.spin ? 'S' : ''}${rec.n.mirrored ? 'M' : ''}R${((deg % 360) + 360) % 360}`;
}

/** Signed 24-bit value split across a coordinate slot and the negative flags. */
const coord3 = (raw: number, neg: number): number => (raw & 0x7fffff) - (neg ? 0x800000 : 0);

/**
 * Sweep angle from start to end in EAGLE's own y-up space.
 *
 * The XML spells an arc as a chord plus a `curve` bulge, which is what the
 * converter downstream reads, so the decoded centre is turned back into one.
 */
function sweep(x1: number, y1: number, x2: number, y2: number, cx: number, cy: number, cw: boolean): number {
    const a1 = Math.atan2(y1 - cy, x1 - cx);
    const a2 = Math.atan2(y2 - cy, x2 - cx);
    let ccw = ((a2 - a1) * 180) / Math.PI;
    while (ccw < 0) ccw += 360;
    while (ccw >= 360) ccw -= 360;
    if (!ccw) return 0;
    return cw ? ccw - 360 : ccw;
}

/** Quarter and half circles the format stores as a preset rather than a centre. */
const PRESET: Record<number, { cx: 'min' | 'max' | 'mid'; cy: 'min' | 'max' | 'mid'; span: number }> = {
    1: { cx: 'min', cy: 'min', span: 90 },
    2: { cx: 'max', cy: 'min', span: 90 },
    3: { cx: 'max', cy: 'max', span: 90 },
    4: { cx: 'min', cy: 'max', span: 90 },
    5: { cx: 'mid', cy: 'mid', span: 180 },
    6: { cx: 'mid', cy: 'mid', span: 180 },
    7: { cx: 'mid', cy: 'mid', span: 180 },
    8: { cx: 'mid', cy: 'mid', span: 180 },
};

/**
 * A wire or arc record as chord endpoints plus a bulge.
 *
 * A wire with `linetype` 0 is a plain segment. Every other value, and every
 * `arc` record, is curved: either one of the eight presets, or — for an
 * arbitrary angle — three-byte endpoints with the centre's free coordinate
 * packed into the bytes they leave spare.
 */
function wireGeometry(rec: Rec): { x1: number; y1: number; x2: number; y2: number; curve: number } {
    const isWire = rec.tag === 'wire';
    const kind = isWire ? (rec.n.linetype ?? 0) : (rec.n.arctype ?? 0);
    const cw = !!rec.n.clockwise;

    if (isWire && kind === 0) {
        return { x1: mm(rec.n.x1), y1: mm(rec.n.y1), x2: mm(rec.n.x2), y2: mm(rec.n.y2), curve: 0 };
    }

    const preset = isWire ? PRESET[kind - 0x77] : PRESET[kind];
    if (preset) {
        const x1 = mm(rec.n.x1), y1 = mm(rec.n.y1), x2 = mm(rec.n.x2), y2 = mm(rec.n.y2);
        const pick = (mode: 'min' | 'max' | 'mid', a: number, c: number) =>
            mode === 'min' ? Math.min(a, c) : mode === 'max' ? Math.max(a, c) : (a + c) / 2;
        const got = sweep(x1, y1, x2, y2, pick(preset.cx, x1, x2), pick(preset.cy, y1, y2), cw);
        // The preset fixes the span; only its direction has to be recovered.
        const curve = Math.abs(Math.abs(got) - preset.span) < 1 ? got : (got >= 0 ? preset.span : -preset.span);
        return { x1, y1, x2, y2, curve };
    }

    const neg = rec.n.arc_negflags ?? 0;
    const x1 = coord3(rec.n.arc_x1 ?? 0, neg & 0x02) / DU;
    const y1 = coord3(rec.n.arc_y1 ?? 0, neg & 0x04) / DU;
    const x2 = coord3(rec.n.arc_x2 ?? 0, neg & 0x08) / DU;
    const y2 = coord3(rec.n.arc_y2 ?? 0, neg & 0x10) / DU;
    const packed = ((rec.n.arc_c1 ?? 0) & 0x7f)
        + 256 * ((rec.n.arc_c2 ?? 0) & 0x7f)
        + 65536 * ((rec.n.arc_c3 ?? 0) & 0x7f);
    const c = coord3(packed, neg & 0x01) / DU;

    // The centre lies on the chord's perpendicular bisector, so one coordinate
    // is enough: the steeper axis decides which one was stored.
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    let cx: number, cy: number;
    if (Math.abs(x2 - x1) < Math.abs(y2 - y1)) {
        cx = c;
        cy = ((mx - cx) * (x2 - x1)) / (y2 - y1) + my;
    } else {
        cy = c;
        cx = ((my - cy) * (y2 - y1)) / (x2 - x1) + mx;
    }
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return { x1, y1, x2, y2, curve: 0 };
    return { x1, y1, x2, y2, curve: sweep(x1, y1, x2, y2, cx, cy, cw) };
}

/** Graphics shared by packages, symbols, sheets and the board's `plain`. */
function drawing(rec: Rec, into: XmlNode): void {
    for (const c of rec.kids) {
        switch (c.tag) {
            case 'wire':
            case 'arc': {
                const g = wireGeometry(c);
                into.children.push(node('wire', {
                    x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, curve: g.curve,
                    width: mm((c.n.half_width ?? 0) * 2), layer: c.n.layer ?? 1,
                }));
                break;
            }
            case 'circle':
                into.children.push(node('circle', {
                    x: mm(c.n.x), y: mm(c.n.y), radius: mm(c.n.radius),
                    width: mm((c.n.half_width ?? 0) * 2), layer: c.n.layer ?? 21,
                }));
                break;
            case 'rectangle':
                into.children.push(node('rectangle', {
                    x1: mm(c.n.x1), y1: mm(c.n.y1), x2: mm(c.n.x2), y2: mm(c.n.y2),
                    rot: rotOf(c), layer: c.n.layer ?? 21,
                }));
                break;
            case 'hole':
                into.children.push(node('hole', {
                    x: mm(c.n.x), y: mm(c.n.y), drill: mm((c.n.half_drill ?? 0) * 2),
                }));
                break;
            case 'pad':
                into.children.push(node('pad', {
                    name: c.t.name ?? '', x: mm(c.n.x), y: mm(c.n.y),
                    drill: mm((c.n.half_drill ?? 0) * 2), diameter: mm((c.n.half_diameter ?? 0) * 2),
                    shape: PAD_SHAPE[c.n.shape ?? 1] ?? 'round', rot: rotOf(c),
                }));
                break;
            case 'smd':
                into.children.push(node('smd', {
                    name: c.t.name ?? '', x: mm(c.n.x), y: mm(c.n.y),
                    dx: mm((c.n.half_dx ?? 0) * 2), dy: mm((c.n.half_dy ?? 0) * 2),
                    roundness: c.n.roundness ?? 0, rot: rotOf(c), layer: c.n.layer ?? 1,
                }));
                break;
            case 'pin':
                into.children.push(node('pin', {
                    name: c.t.name ?? '', x: mm(c.n.x), y: mm(c.n.y),
                    length: PIN_LENGTH[c.n.length ?? 3] ?? 'long',
                    direction: PIN_DIR[c.n.direction ?? 3] ?? 'io',
                    function: PIN_FUNC[c.n.function ?? 0] ?? 'none',
                    visible: PIN_VISIBLE[c.n.visible ?? 3] ?? 'both',
                    rot: `R${((c.n.bin_rot ?? 0) & 3) * 90}`,
                }));
                break;
            case 'polygon': {
                const poly = node('polygon', {
                    width: mm((c.n.half_width ?? 0) * 2), layer: c.n.layer ?? 1,
                });
                for (const seg of c.kids) {
                    if (seg.tag !== 'wire' && seg.tag !== 'arc') continue;
                    const g = wireGeometry(seg);
                    poly.children.push(node('vertex', { x: g.x1, y: g.y1, curve: g.curve }));
                }
                if (poly.children.length) into.children.push(poly);
                break;
            }
            case 'text':
            case 'netbuslabel': {
                const t = node('text', {
                    x: mm(c.n.x), y: mm(c.n.y), size: mm((c.n.half_size ?? 0) * 2),
                    rot: rotOf(c), layer: c.n.layer ?? 25, align: 'bottom-left',
                });
                t.text = c.t.textfield ?? '';
                if (t.text) into.children.push(t);
                break;
            }
            case 'frame':
                into.children.push(node('frame', {
                    x1: mm(c.n.x1), y1: mm(c.n.y1), x2: mm(c.n.x2), y2: mm(c.n.y2),
                    layer: c.n.layer ?? 94,
                }));
                break;
            case 'junction':
                into.children.push(node('junction', { x: mm(c.n.x), y: mm(c.n.y) }));
                break;
            case 'path':
                // A net or bus keeps its segments in one or more paths; the XML
                // has no such level, so they are flattened into the caller.
                drawing(c, into);
                break;
            default:
                break;
        }
    }
}

/** Smashed name/value overrides, in the shape `<element>` expects them. */
function smashedAttrs(rec: Rec, into: XmlNode): void {
    for (const c of rec.kids) {
        const which = c.tag === 'smashedname' ? 'NAME' : c.tag === 'smashedvalue' ? 'VALUE' : '';
        if (!which) continue;
        into.children.push(node('attribute', {
            name: which, x: mm(c.n.x), y: mm(c.n.y),
            size: mm((c.n.half_size ?? 0) * 2), rot: rotOf(c),
            layer: c.n.layer ?? (which === 'NAME' ? 25 : 27), align: 'bottom-left',
        }));
    }
}

interface LibView {
    name: string;
    packages: Rec[];
    symbols: Rec[];
    devices: Rec[];
}

/**
 * The libraries a drawing carries, in the order elements and parts index them.
 *
 * A schematic or `.lbr` spells out a `library` record holding packages, symbols
 * and devices. A board needs none of that, so it drops the wrapper and lists
 * one `packages` record per library, carrying the library's name itself.
 */
function libViews(rec: Rec | undefined): LibView[] {
    if (!rec) return [];
    const out: LibView[] = [];
    for (const l of rec.kids) {
        if (l.tag === 'library') {
            out.push({
                name: l.t.name || 'lib',
                packages: kidsOf(kidOf(l, 'packages'), 'package'),
                symbols: kidsOf(kidOf(l, 'symbols'), 'symbol'),
                devices: kidsOf(kidOf(l, 'devices'), 'device'),
            });
        } else if (l.tag === 'packages') {
            out.push({ name: l.t.library || 'lib', packages: kidsOf(l, 'package'), symbols: [], devices: [] });
        }
    }
    return out;
}

/** A binary `device` record is what the XML calls a deviceset. */
function devicesetsXml(lib: LibView): XmlNode {
    const out = node('devicesets');
    for (const d of lib.devices) {
        const ds = node('deviceset', { name: d.t.name || '?', prefix: d.t.prefix || 'U' });
        const gates = node('gates');
        for (const g of kidsOf(kidOf(d, 'gates'), 'gate')) {
            gates.children.push(node('gate', {
                name: g.t.name || 'G$1',
                symbol: lib.symbols[(g.n.symno ?? 1) - 1]?.t.name || '',
                x: mm(g.n.x), y: mm(g.n.y),
            }));
        }
        ds.children.push(gates);

        const devs = node('devices');
        for (const v of kidsOf(kidOf(d, 'variants'), 'packagevariant')) {
            devs.children.push(node('device', {
                name: v.t.name || '',
                package: lib.packages[(v.n.package ?? 1) - 1]?.t.name || '',
            }));
        }
        ds.children.push(devs);
        out.children.push(ds);
    }
    return out;
}

function librariesXml(libs: LibView[], withSymbols: boolean): XmlNode {
    const out = node('libraries');
    for (const lib of libs) {
        const l = node('library', { name: lib.name });
        const pkgs = node('packages');
        for (const p of lib.packages) {
            const pkg = node('package', { name: p.t.name || '?' });
            drawing(p, pkg);
            pkgs.children.push(pkg);
        }
        l.children.push(pkgs);

        if (withSymbols) {
            const syms = node('symbols');
            for (const sy of lib.symbols) {
                const sym = node('symbol', { name: sy.t.name || '?' });
                drawing(sy, sym);
                syms.children.push(sym);
            }
            l.children.push(syms);
            l.children.push(devicesetsXml(lib));
        }
        out.children.push(l);
    }
    return out;
}

function boardXml(board: Rec): XmlNode {
    const libs = libViews(kidOf(board, 'libraries'));
    const out = node('board');
    out.children.push(librariesXml(libs, false));

    const plain = node('plain');
    const plainRec = kidOf(board, 'plain');
    if (plainRec) drawing(plainRec, plain);
    out.children.push(plain);

    const elements = node('elements');
    for (const el of kidsOf(kidOf(board, 'elements'), 'element')) {
        const lib = libs[(el.n.library ?? 1) - 1];
        const meta = kidOf(el, 'element2');
        const e = node('element', {
            name: meta?.t.name || '', value: meta?.t.value || '',
            library: lib?.name || '', package: lib?.packages[(el.n.package ?? 1) - 1]?.t.name || '',
            x: mm(el.n.x), y: mm(el.n.y), rot: rotOf(el),
        });
        smashedAttrs(el, e);
        elements.children.push(e);
    }
    out.children.push(elements);

    const signals = node('signals');
    for (const sig of kidsOf(kidOf(board, 'signals'), 'signal')) {
        const sg = node('signal', { name: sig.t.name || '' });
        drawing(sig, sg);
        for (const v of kidsOf(sig, 'via')) {
            sg.children.push(node('via', {
                x: mm(v.n.x), y: mm(v.n.y),
                drill: mm((v.n.half_drill ?? 0) * 2), diameter: mm((v.n.half_diameter ?? 0) * 2),
                shape: PAD_SHAPE[v.n.shape ?? 1] ?? 'round',
            }));
        }
        signals.children.push(sg);
    }
    out.children.push(signals);
    return out;
}

function schematicXml(schema: Rec): XmlNode {
    const libs = libViews(schema);
    const out = node('schematic');
    out.children.push(librariesXml(libs, true));

    // A part belongs to the sheet that places it and holds the instances of its
    // gates. The XML lists every part once at the top and has each sheet's
    // instances point back by name, so the two are built together here.
    const sheetRecs = kidsOf(schema, 'schemasheet');
    const parts = node('parts');
    const sheets = node('sheets');

    for (const sh of sheetRecs) {
        const sheet = node('sheet');
        const plain = node('plain');
        const plainRec = kidOf(sh, 'plain');
        if (plainRec) drawing(plainRec, plain);
        sheet.children.push(plain);

        const instances = node('instances');
        for (const p of kidsOf(kidOf(sh, 'parts'), 'part')) {
            const lib = libs[(p.n.lib ?? 1) - 1];
            const ds = lib?.devices[(p.n.device ?? 1) - 1];
            const gates = kidsOf(kidOf(ds, 'gates'), 'gate');
            const variant = kidsOf(kidOf(ds, 'variants'), 'packagevariant')[(p.n.variant ?? 1) - 1];
            const name = p.t.name || '';
            parts.children.push(node('part', {
                name, value: p.t.value || '',
                library: lib?.name || '', deviceset: ds?.t.name || '', device: variant?.t.name || '',
            }));
            for (const inst of kidsOf(p, 'instance')) {
                const el = node('instance', {
                    part: name, gate: gates[(inst.n.gateno ?? 1) - 1]?.t.name || '',
                    x: mm(inst.n.x), y: mm(inst.n.y), rot: rotOf(inst),
                });
                smashedAttrs(inst, el);
                instances.children.push(el);
            }
        }
        sheet.children.push(instances);

        const nets = node('nets');
        for (const nt of kidsOf(kidOf(sh, 'nets'), 'schemanet')) {
            const net = node('net', { name: nt.t.name || '' });
            // The binary format has no segment level: it all hangs off the net.
            const seg = node('segment');
            drawing(nt, seg);
            for (const l of kidsOf(nt, 'netbuslabel')) {
                seg.children.push(node('label', {
                    x: mm(l.n.x), y: mm(l.n.y), size: mm((l.n.half_size ?? 0) * 2), rot: rotOf(l),
                }));
            }
            net.children.push(seg);
            nets.children.push(net);
        }
        sheet.children.push(nets);

        const busses = node('busses');
        for (const bs of kidsOf(kidOf(sh, 'busses'), 'schemabus')) {
            const bus = node('bus', { name: bs.t.name || '' });
            const seg = node('segment');
            drawing(bs, seg);
            bus.children.push(seg);
            busses.children.push(bus);
        }
        sheet.children.push(busses);

        sheets.children.push(sheet);
    }

    out.children.push(parts);
    out.children.push(sheets);
    return out;
}

/* --------------------------------------------------------------------- entry */

/**
 * Decode a binary EAGLE file into the tree `eagleXml.ts` reads.
 *
 * Throws when the leading record is not a drawing, so the caller falls back the
 * same way it does for any other file it cannot read.
 */
export function parseEagleBin(bytes: Uint8Array): XmlNode {
    const drawingRec = new Reader(bytes).read();
    if (!drawingRec || drawingRec.tag !== 'drawing') throw new Error('not an EAGLE binary drawing');

    const root = node('eagle', { version: '5' });
    const dr = node('drawing');
    root.children.push(dr);

    const layers = node('layers');
    for (const l of kidsOf(drawingRec, 'layer')) {
        layers.children.push(node('layer', {
            number: l.n.number ?? 0, name: l.t.name || '',
            color: l.n.color ?? 7, fill: l.n.fill ?? 1,
            visible: l.n.visible ? 'yes' : 'no', active: l.n.active ? 'yes' : 'no',
        }));
    }
    dr.children.push(layers);

    const board = kidOf(drawingRec, 'board');
    if (board) { dr.children.push(boardXml(board)); return root; }

    const schema = kidOf(drawingRec, 'schema');
    if (schema) { dr.children.push(schematicXml(schema)); return root; }

    // A .lbr holds one library straight under the drawing.
    const lib = librariesXml(libViews(drawingRec), true).children[0];
    dr.children.push(lib ?? node('library'));
    return root;
}
