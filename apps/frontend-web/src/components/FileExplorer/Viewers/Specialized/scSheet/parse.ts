// Unix `sc` (Spreadsheet Calculator) files (.sc): a script of commands that rebuilds the sheet.
// `let A0 = 10`, `let B0 = A0 * 2 + @sum(C0:C9)` set a number or a formula; `label`, `leftstring` and
// `rightstring` set a text; `format A 12 2 0` sets a column's width and precision. Rows count from 0.
// Formulas are evaluated when they use what is easy (arithmetic, comparisons, `?:`, cell references,
// `@sum @avg @min @max @count @prod @abs @int @sqrt @pi @if`); one that needs more is shown as written.

import { FormatError } from '../devArtifact/model';

export interface ScCell {
    col: number;
    row: number;
    kind: 'number' | 'formula' | 'text';
    /** The number or the formula text. */
    expr: string;
    text: string;
    align: 'left' | 'right' | 'center';
}

export interface ScSheet {
    cells: Map<string, ScCell>;
    maxCol: number;
    maxRow: number;
    /** Per column: [width, precision]. */
    formats: Map<number, [number, number]>;
    names: Array<[string, string]>;
    commands: number;
    raw: string;
}

const MAX_CELLS = 200_000;
const COMMAND = /^(let|label|leftstring|rightstring|format|define|goto|fmt|set|color|abbrev|lock|frame|nb)\b/;

export const colName = (c: number): string => (c < 26 ? String.fromCharCode(65 + c) : String.fromCharCode(64 + Math.floor(c / 26)) + String.fromCharCode(65 + (c % 26)));
const colIndex = (s: string): number => {
    const u = s.toUpperCase();
    return u.length === 1 ? u.charCodeAt(0) - 65 : (u.charCodeAt(0) - 64) * 26 + (u.charCodeAt(1) - 65);
};
const keyOf = (col: number, row: number): string => `${col},${row}`;

/** `.sc` is also a Scala worksheet, a SuperCollider file and a Sass-like stylesheet: it is a sheet when its commands are sc's. */
export function sniffScSheet(head: Uint8Array): boolean {
    if (head.indexOf(0) >= 0) return false;
    const text = new TextDecoder('utf-8').decode(head);
    if (/Spreadsheet Calculator/i.test(text.slice(0, 400))) return true;
    let hits = 0;
    for (const line of text.split('\n').slice(0, 400)) {
        const l = line.trim();
        if (l === '' || l.startsWith('#')) continue;
        if (/^(let|label|leftstring|rightstring)\s+\$?[A-Za-z]{1,2}\$?\d+\s*=/.test(l) || /^format\s+[A-Za-z]{1,2}\s+\d+\s+\d+/.test(l)) hits++;
        else if (!COMMAND.test(l)) return false;
    }
    return hits > 0;
}

export function parseSc(raw: string): ScSheet {
    const src = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const cells = new Map<string, ScCell>();
    const formats = new Map<number, [number, number]>();
    const names: Array<[string, string]> = [];
    let maxCol = 0, maxRow = 0, commands = 0;
    for (const line of src.split('\n')) {
        const l = line.trim();
        if (!l || l.startsWith('#')) continue;
        let m = /^(let|label|leftstring|rightstring)\s+\$?([A-Za-z]{1,2})\$?(\d+)\s*=\s*(.*)$/.exec(l);
        if (m && cells.size < MAX_CELLS) {
            commands++;
            const col = colIndex(m[2]), row = Number(m[3]);
            let body = m[4].trim();
            const entry: ScCell = { col, row, kind: 'text', expr: '', text: '', align: 'left' };
            if (m[1] === 'let') {
                if (/^"/.test(body) && body.endsWith('"')) { entry.text = body.slice(1, -1); } else {
                    entry.kind = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(body) ? 'number' : 'formula';
                    entry.expr = body;
                    entry.align = 'right';
                }
            } else {
                if (/^"/.test(body) && body.endsWith('"')) body = body.slice(1, -1);
                entry.text = body.replace(/\\"/g, '"');
                entry.align = m[1] === 'rightstring' ? 'right' : m[1] === 'label' ? 'left' : 'left';
                if (m[1] === 'label') entry.align = 'center';
            }
            cells.set(keyOf(col, row), entry);
            maxCol = Math.max(maxCol, col);
            maxRow = Math.max(maxRow, row);
            continue;
        }
        m = /^format\s+([A-Za-z]{1,2})\s+(\d+)\s+(\d+)/.exec(l);
        if (m) { commands++; formats.set(colIndex(m[1]), [Number(m[2]), Number(m[3])]); continue; }
        m = /^define\s+"([^"]+)"\s+(.+)$/.exec(l);
        if (m) { commands++; names.push([m[1], m[2].trim()]); continue; }
        if (COMMAND.test(l)) commands++;
    }
    if (cells.size === 0) throw new FormatError('noCells');
    return { cells, maxCol, maxRow, formats, names, commands, raw: src };
}

// ---- evaluation ----

type Value = number | string;

interface Tok { k: 'num' | 'str' | 'ref' | 'fn' | 'op'; v: string }

function tokenize(s: string): Tok[] {
    const out: Tok[] = [];
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (c === ' ' || c === '\t') { i++; continue; }
        let m: RegExpExecArray | null;
        const rest = s.slice(i, i + 80);
        if ((m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(rest))) { out.push({ k: 'num', v: m[0] }); i += m[0].length; continue; }
        if (c === '"') { const e = s.indexOf('"', i + 1); if (e < 0) throw new Error('str'); out.push({ k: 'str', v: s.slice(i + 1, e) }); i = e + 1; continue; }
        if ((m = /^@([A-Za-z_]\w*)/.exec(rest))) { out.push({ k: 'fn', v: m[1].toLowerCase() }); i += m[0].length; continue; }
        if ((m = /^\$?([A-Za-z]{1,2})\$?(\d+)/.exec(rest))) { out.push({ k: 'ref', v: `${m[1].toUpperCase()}${m[2]}` }); i += m[0].length; continue; }
        if ((m = /^(<=|>=|!=|<>|==|&&|\|\||[-+*/^%()<>=!?:,&|])/.exec(rest))) { out.push({ k: 'op', v: m[0] }); i += m[0].length; continue; }
        throw new Error(`unexpected ${c}`);
    }
    return out;
}

class Evaluator {
    private cache = new Map<string, Value>();
    private stack = new Set<string>();
    constructor(readonly sheet: ScSheet) { }

    cell(col: number, row: number): Value {
        const key = keyOf(col, row);
        const hit = this.cache.get(key);
        if (hit !== undefined) return hit;
        const c = this.sheet.cells.get(key);
        if (!c) return 0;
        let v: Value;
        if (c.kind === 'number') v = Number(c.expr);
        else if (c.kind === 'text') v = c.text;
        else {
            if (this.stack.has(key) || this.stack.size > 200) throw new Error('cycle');
            this.stack.add(key);
            try { v = new Parser(tokenize(c.expr), this).expression(); } finally { this.stack.delete(key); }
        }
        this.cache.set(key, v);
        return v;
    }

    value(col: number, row: number): Value | null {
        try { return this.cell(col, row); } catch { return null; }
    }
}

const num = (v: Value): number => (typeof v === 'number' ? v : Number(v) || 0);

class Parser {
    private i = 0;
    constructor(private readonly t: Tok[], private readonly ev: Evaluator) { }

    private peek(): Tok | undefined { return this.t[this.i]; }
    private isOp(v: string): boolean { const t = this.peek(); return t?.k === 'op' && t.v === v; }
    private eat(v: string): void { if (!this.isOp(v)) throw new Error(`expected ${v}`); this.i++; }

    expression(): Value {
        const v = this.ternary();
        if (this.i < this.t.length) throw new Error('trailing');
        return v;
    }

    private ternary(): Value {
        const c = this.or();
        if (!this.isOp('?')) return c;
        this.i++;
        const a = this.ternary();
        this.eat(':');
        const b = this.ternary();
        return num(c) !== 0 ? a : b;
    }

    private or(): Value {
        let v = this.and();
        while (this.isOp('||') || this.isOp('|')) { this.i++; const r = this.and(); v = num(v) !== 0 || num(r) !== 0 ? 1 : 0; }
        return v;
    }

    private and(): Value {
        let v = this.compare();
        while (this.isOp('&&') || this.isOp('&')) { this.i++; const r = this.compare(); v = num(v) !== 0 && num(r) !== 0 ? 1 : 0; }
        return v;
    }

    private compare(): Value {
        let v = this.add();
        for (;;) {
            const t = this.peek();
            if (t?.k !== 'op' || !['<', '>', '<=', '>=', '=', '==', '!=', '<>'].includes(t.v)) return v;
            this.i++;
            const r = this.add();
            const a = num(v), b = num(r);
            v = (t.v === '<' ? a < b : t.v === '>' ? a > b : t.v === '<=' ? a <= b : t.v === '>=' ? a >= b : t.v === '=' || t.v === '==' ? a === b : a !== b) ? 1 : 0;
        }
    }

    private add(): Value {
        let v = this.mul();
        while (this.isOp('+') || this.isOp('-')) {
            const op = this.t[this.i++].v;
            const r = this.mul();
            if (op === '+' && (typeof v === 'string' || typeof r === 'string')) v = `${v}${r}`;
            else v = op === '+' ? num(v) + num(r) : num(v) - num(r);
        }
        return v;
    }

    private mul(): Value {
        let v = this.pow();
        while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
            const op = this.t[this.i++].v;
            const r = num(this.pow());
            v = op === '*' ? num(v) * r : op === '/' ? num(v) / r : num(v) % r;
        }
        return v;
    }

    private pow(): Value {
        const base = this.unary();
        if (this.isOp('^')) { this.i++; return num(base) ** num(this.pow()); }
        return base;
    }

    private unary(): Value {
        if (this.isOp('-')) { this.i++; return -num(this.unary()); }
        if (this.isOp('+')) { this.i++; return num(this.unary()); }
        if (this.isOp('!')) { this.i++; return num(this.unary()) === 0 ? 1 : 0; }
        return this.primary();
    }

    private refValues(): Value[] {
        const a = this.t[this.i++].v;
        const am = /^([A-Z]+)(\d+)$/.exec(a)!;
        if (this.isOp(':') && this.t[this.i + 1]?.k === 'ref') {
            this.i++;
            const bm = /^([A-Z]+)(\d+)$/.exec(this.t[this.i++].v)!;
            const c0 = Math.min(colIndex(am[1]), colIndex(bm[1])), c1 = Math.max(colIndex(am[1]), colIndex(bm[1]));
            const r0 = Math.min(Number(am[2]), Number(bm[2])), r1 = Math.max(Number(am[2]), Number(bm[2]));
            if ((c1 - c0 + 1) * (r1 - r0 + 1) > 100_000) throw new Error('range');
            const out: Value[] = [];
            for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) if (this.ev.sheet.cells.has(keyOf(c, r))) out.push(this.ev.cell(c, r));
            return out;
        }
        return [this.ev.cell(colIndex(am[1]), Number(am[2]))];
    }

    private primary(): Value {
        const t = this.peek();
        if (!t) throw new Error('end');
        if (t.k === 'num') { this.i++; return Number(t.v); }
        if (t.k === 'str') { this.i++; return t.v; }
        if (t.k === 'ref') return this.refValues()[0] ?? 0;
        if (t.k === 'op' && t.v === '(') { this.i++; const v = this.ternary(); this.eat(')'); return v; }
        if (t.k === 'fn') {
            this.i++;
            if (t.v === 'pi') { if (this.isOp('(')) { this.i++; this.eat(')'); } return Math.PI; }
            this.eat('(');
            const args: Value[] = [];
            while (!this.isOp(')')) {
                if (this.peek()?.k === 'ref') {
                    const save = this.i;
                    const vals = this.refValues();
                    if (this.isOp(',') || this.isOp(')')) args.push(...vals);
                    else { this.i = save; args.push(this.ternary()); }
                } else args.push(this.ternary());
                if (this.isOp(',')) this.i++;
                else break;
            }
            this.eat(')');
            const ns = args.map(num);
            switch (t.v) {
                case 'sum': return ns.reduce((a, b) => a + b, 0);
                case 'prod': return ns.reduce((a, b) => a * b, 1);
                case 'avg': return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : 0;
                case 'min': return Math.min(...ns);
                case 'max': return Math.max(...ns);
                case 'count': return args.length;
                case 'abs': return Math.abs(ns[0]);
                case 'int': return Math.trunc(ns[0]);
                case 'sqrt': return Math.sqrt(ns[0]);
                case 'if': return ns[0] !== 0 ? args[1] : args[2];
                case 'exp': return Math.exp(ns[0]);
                case 'ln': return Math.log(ns[0]);
                case 'floor': return Math.floor(ns[0]);
                case 'ceil': return Math.ceil(ns[0]);
                case 'rnd': return Math.round(ns[0]);
                default: throw new Error(`function ${t.v}`);
            }
        }
        throw new Error('syntax');
    }
}

/** The value of every cell that has one; null where the formula could not be worked out. */
export function evaluate(sheet: ScSheet): Map<string, Value | null> {
    const ev = new Evaluator(sheet);
    const out = new Map<string, Value | null>();
    for (const [key, c] of sheet.cells) out.set(key, ev.value(c.col, c.row));
    return out;
}

export const cellKey = keyOf;

export function formatValue(v: Value | null, precision: number | undefined): string {
    if (v === null) return '';
    if (typeof v === 'string') return v;
    if (!Number.isFinite(v)) return Number.isNaN(v) ? 'NaN' : v > 0 ? 'Inf' : '-Inf';
    return precision !== undefined && Number.isInteger(precision) ? v.toFixed(precision) : String(Number(v.toPrecision(10)));
}
