// Liberty timing libraries (.liberty): the cells, their pins and timing arcs.
// The syntax is groups `name (args) { ... }` of attributes `key : value ;`
// and complex attributes `key (a, b) ;`.

import { CircuitError, makeTable, type CircuitDoc, type Table } from './model';
import { fmt } from './text';

interface Group { type: string; args: string; attrs: Map<string, string>; children: Group[] }

const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

class Reader {
    i = 0;
    constructor(readonly s: string) {}

    skip(): void {
        const s = this.s;
        for (;;) {
            const c = s.charCodeAt(this.i);
            if (isSpace(c)) this.i++;
            else if (c === 92 && isSpace(s.charCodeAt(this.i + 1))) this.i += 2; // backslash + newline
            else if (c === 47 && s.charCodeAt(this.i + 1) === 42) { const e = s.indexOf('*/', this.i + 2); this.i = e < 0 ? s.length : e + 2; }
            else if (c === 47 && s.charCodeAt(this.i + 1) === 47) { const e = s.indexOf('\n', this.i); this.i = e < 0 ? s.length : e + 1; }
            else return;
        }
    }

    /** Text up to `stop` outside quotes, `i` left on the stop character. */
    until(stop: string): string {
        const s = this.s;
        const from = this.i;
        let depth = 0;
        while (this.i < s.length) {
            const c = s[this.i];
            if (c === '"') { const e = s.indexOf('"', this.i + 1); this.i = e < 0 ? s.length : e + 1; continue; }
            if (c === '(' && stop === ')') depth++;
            if (c === stop) { if (depth === 0) break; depth--; }
            this.i++;
        }
        return s.slice(from, this.i);
    }

    ident(): string {
        const s = this.s;
        const from = this.i;
        while (this.i < s.length) {
            const c = s[this.i];
            if (isSpace(s.charCodeAt(this.i)) || c === ':' || c === '(' || c === ';' || c === '{' || c === '}') break;
            this.i++;
        }
        return s.slice(from, this.i);
    }

    body(node: Group, depth: number): void {
        const s = this.s;
        while (this.i < s.length) {
            this.skip();
            const c = s[this.i];
            if (c === '}') { this.i++; return; }
            if (this.i >= s.length) return;
            const key = this.ident();
            if (!key) { this.i++; continue; }
            this.skip();
            const d = s[this.i];
            if (d === ':') {
                this.i++;
                this.skip();
                node.attrs.set(key, this.until(';').trim().replace(/^"|"$/g, ''));
                this.i++;
            } else if (d === '(') {
                this.i++;
                const args = this.until(')');
                this.i++;
                this.skip();
                if (s[this.i] === '{') {
                    this.i++;
                    const child: Group = { type: key, args: args.trim().replace(/^"|"$/g, ''), attrs: new Map(), children: [] };
                    if (depth < 24) this.body(child, depth + 1);
                    node.children.push(child);
                } else {
                    if (s[this.i] === ';') this.i++;
                    node.attrs.set(key, args);
                }
            } else this.i++;
        }
    }
}

const kids = (g: Group, type: string) => g.children.filter(c => c.type === type);
const attr = (g: Group, k: string) => g.attrs.get(k) ?? '';

const numbers = (s: string): number[] => s.replace(/["\\]/g, ' ').split(/[\s,]+/).filter(Boolean).map(Number);

/** The rows of a `values (...)` attribute: one quoted string per row. */
const matrix = (s: string): number[][] => [...s.matchAll(/"([^"]*)"/g)].map(m => numbers(m[1]));

function pinsOf(cell: Group): Group[] {
    const out: Group[] = [];
    const walk = (g: Group) => { for (const c of g.children) { if (c.type === 'pin') out.push(c); else if (c.type === 'bus' || c.type === 'bundle') walk(c); } };
    walk(cell);
    return out;
}

function cellTables(cell: Group): Table[] {
    const pins = pinsOf(cell);
    const arcs: string[][] = [];
    const grids: Table[] = [];
    for (const pin of pins) {
        for (const tm of kids(pin, 'timing')) {
            const mid: string[] = [];
            for (const kind of ['cell_rise', 'cell_fall', 'rise_transition', 'fall_transition', 'rise_constraint', 'fall_constraint']) {
                for (const tab of kids(tm, kind)) {
                    const m = matrix(attr(tab, 'values'));
                    if (m.length === 0) continue;
                    const v = m[Math.floor(m.length / 2)][Math.floor(m[0].length / 2)];
                    mid.push(`${kind} ${fmt(v, 5)}`);
                    if (grids.length < 6 && (kind === 'cell_rise' || kind === 'rise_constraint')) {
                        const i1 = numbers(attr(tab, 'index_1')), i2 = numbers(attr(tab, 'index_2'));
                        const cols = m[0].map((_, c) => (i2[c] !== undefined ? fmt(i2[c], 4) : String(c)));
                        grids.push({
                            title: `${attr(tm, 'related_pin')} → ${pin.args} · ${kind}${attr(tm, 'when') ? ` · ${attr(tm, 'when')}` : ''}`,
                            columns: ['index_1', ...cols],
                            rows: m.slice(0, 40).map((row, r) => [i1[r] !== undefined ? fmt(i1[r], 4) : String(r), ...row.map(x => fmt(x, 5))]),
                            total: m.length,
                            numeric: cols.map((_, c) => c),
                        });
                    }
                }
            }
            arcs.push([pin.args, attr(tm, 'related_pin'), attr(tm, 'timing_type') || 'combinational', attr(tm, 'timing_sense'), attr(tm, 'when'), mid.join(' · ')]);
        }
    }
    return [
        makeTable('pins', ['pin', 'direction', 'capacitance', 'maxCapacitance', 'function'], pins.map(p => [p.args, attr(p, 'direction'), attr(p, 'capacitance'), attr(p, 'max_capacitance'), attr(p, 'function')]), [2, 3]),
        makeTable('timingArcs', ['pin', 'relatedPin', 'timingType', 'sense', 'when', 'middleOfTable'], arcs),
        ...grids,
    ].filter(t => t.total > 0);
}

export function parseLiberty(text: string): CircuitDoc {
    const reader = new Reader(text);
    reader.skip();
    const root: Group = { type: '', args: '', attrs: new Map(), children: [] };
    reader.body(root, 0);
    const lib = root.children.find(c => c.type === 'library');
    if (!lib) throw new CircuitError('FORMAT', 'no library group');
    const cells = kids(lib, 'cell');
    const info: [string, string][] = [['library', lib.args]];
    for (const k of ['time_unit', 'voltage_unit', 'current_unit', 'capacitive_load_unit', 'leakage_power_unit', 'pulling_resistance_unit', 'delay_model', 'nom_process', 'nom_voltage', 'nom_temperature', 'default_operating_conditions']) {
        if (lib.attrs.has(k)) info.push([k, attr(lib, k).replace(/\s+/g, ' ')]);
    }
    info.push(['cells', String(cells.length)]);
    const byName = new Map(cells.map(c => [c.args, c]));
    return {
        format: 'Liberty',
        info,
        views: [],
        tables: [
            makeTable('cells', ['cell', 'area', 'leakage', 'pins', 'footprint'], cells.map(c => [c.args, attr(c, 'area'), attr(c, 'cell_leakage_power'), String(pinsOf(c).length), attr(c, 'cell_footprint')]), [1, 2, 3]),
            makeTable('operatingConditions', ['name', 'process', 'voltage', 'temperature'], kids(lib, 'operating_conditions').map(o => [o.args, attr(o, 'process'), attr(o, 'voltage'), attr(o, 'temperature')])),
            makeTable('templates', ['name', 'variable1', 'variable2'], kids(lib, 'lu_table_template').map(o => [o.args, attr(o, 'variable_1'), attr(o, 'variable_2')])),
        ].filter(t => t.total > 0),
        detail: cells.length > 0 ? { label: 'cell', keys: cells.map(c => c.args).slice(0, 5000), build: key => { const c = byName.get(key); return c ? cellTables(c) : []; } } : undefined,
        text: text.length > 400_000 ? text.slice(0, 400_000) : text,
        notes: [],
    };
}
