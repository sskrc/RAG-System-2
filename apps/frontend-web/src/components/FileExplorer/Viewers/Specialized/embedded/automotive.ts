// The automotive and simulation files as one document: header rows plus
// sections, each a table (or the AUTOSAR tree). One reader per extension; a
// CAN log also looks for a .dbc next to it to decode its frames.

import { parseA2l } from './a2l';
import { parseArxml } from './arxml';
import { parseCanLog, type CanFrame } from './canLog';
import { dbcKey, decodeFrame, parseDbc, type DbcDoc } from './dbc';
import { hex, num } from './format';
import { parseFmu } from './fmu';
import { EmbeddedError } from './error';
import type { TreeNode } from './TreeView';

export interface Column {
    /** Header word (`preview.embedded.col.<key>`). */
    key: string;
    num?: boolean;
    mono?: boolean;
}

export interface TableRow {
    cells: string[];
    /** A DBC message: the index into `AutoDoc.dbc.messages`, which opens its bit layout. */
    message?: number;
}

export type Section =
    | { id: string; kind: 'table'; columns: Column[]; rows: TableRow[]; total: number }
    | { id: 'tree'; kind: 'tree'; nodes: TreeNode[]; total: number };

export interface AutoDoc {
    format: 'dbc' | 'arxml' | 'a2l' | 'blf' | 'trc' | 'asc' | 'fmu';
    info: [string, string][];
    notes: string[];
    sections: Section[];
    /** The network description of a DBC file, or of the .dbc found next to a CAN log. */
    dbc?: DbcDoc;
}

const MAX_ROWS = 20_000;

const table = (id: string, columns: Column[], rows: TableRow[], total = rows.length): Section => ({ id, kind: 'table', columns, rows: rows.slice(0, MAX_ROWS), total });
const cells = (...c: (string | number)[]): TableRow => ({ cells: c.map(String) });

/** How much of the file each reader takes; a zip needs all of it. */
export const maxBytesFor = (filename: string): number => {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    if (ext === 'fmu') return 256 * 1024 * 1024;
    if (ext === 'blf') return 160 * 1024 * 1024;
    if (ext === 'dbc') return 16 * 1024 * 1024;
    return 64 * 1024 * 1024;
};

function dbcDoc(dbc: DbcDoc): AutoDoc {
    const signalTotal = dbc.messages.reduce((s, m) => s + m.signals.length, 0);
    const signals: TableRow[] = [];
    dbc.messages.forEach(m => m.signals.forEach(s => signals.push(cells(
        m.name, s.name, s.start, s.length, s.intel ? 'Intel' : 'Motorola', s.signed ? '±' : '+', num(s.factor), num(s.offset), num(s.min), num(s.max), s.unit, s.mux ?? '', s.receivers.join(', '),
    ))));
    const sends = new Map<string, number>();
    const hears = new Map<string, number>();
    for (const m of dbc.messages) {
        sends.set(m.sender, (sends.get(m.sender) ?? 0) + 1);
        for (const r of new Set(m.signals.flatMap(s => s.receivers))) hears.set(r, (hears.get(r) ?? 0) + 1);
    }
    const info: [string, string][] = [];
    if (dbc.version) info.push(['version', dbc.version]);
    info.push(['messages', String(dbc.messages.length)], ['signals', String(signalTotal)], ['nodes', String(dbc.nodes.length)]);
    return {
        format: 'dbc', info, notes: [], dbc,
        sections: [
            {
                id: 'messages', kind: 'table', total: dbc.messages.length,
                columns: [{ key: 'id', mono: true }, { key: 'name' }, { key: 'dlc', num: true }, { key: 'sender' }, { key: 'signals', num: true }, { key: 'description' }],
                rows: dbc.messages.slice(0, MAX_ROWS).map((m, i) => ({
                    message: i,
                    cells: [`0x${hex(m.id, m.ext ? 8 : 3)}${m.ext ? ' (ext)' : ''}`, m.name, String(m.dlc), m.sender, String(m.signals.length), m.comment ?? ''],
                })),
            },
            table('signals', [
                { key: 'message' }, { key: 'name' }, { key: 'startBit', num: true }, { key: 'length', num: true }, { key: 'order' }, { key: 'sign' },
                { key: 'factor', num: true }, { key: 'offset', num: true }, { key: 'min', num: true }, { key: 'max', num: true }, { key: 'unit' }, { key: 'mux' }, { key: 'receivers' },
            ], signals),
            table('nodes', [{ key: 'name' }, { key: 'sends', num: true }, { key: 'receives', num: true }],
                dbc.nodes.map(n => cells(n, sends.get(n) ?? 0, hears.get(n) ?? 0))),
        ],
    };
}

function arxmlDoc(bytes: Uint8Array): AutoDoc {
    const a = parseArxml(bytes);
    const info: [string, string][] = a.version ? [['schema', a.version]] : [];
    for (const [tag, n] of a.counts) info.push([tag, String(n)]);
    const sections: Section[] = [
            { id: 'tree', kind: 'tree', nodes: a.tree, total: a.tree.length },
            table('pdus', [{ key: 'name' }, { key: 'type' }, { key: 'lengthBytes', num: true }, { key: 'signals', num: true }], a.pdus.map(p => cells(p.name, p.kind, p.length, p.signals))),
            table('signals', [{ key: 'name' }, { key: 'lengthBits', num: true }, { key: 'pdu' }], a.signals.map(s => cells(s.name, s.length, s.pdu))),
            table('frames', [{ key: 'name' }, { key: 'lengthBytes', num: true }], a.frames.map(f => cells(f.name, f.length))),
    ];
    return { format: 'arxml', info, notes: [], sections: sections.filter(s => s.total > 0) };
}

function a2lDoc(bytes: Uint8Array): AutoDoc {
    const a = parseA2l(bytes);
    const info: [string, string][] = [];
    if (a.version) info.push(['schema', a.version]);
    if (a.project) info.push(['project', a.project]);
    if (a.module) info.push(['module', a.module]);
    info.push(['blocks', a.blocks.map(([k, n]) => `${k} ${n}`).join(', ')]);
    const sections: Section[] = [
            table('measurements', [{ key: 'name' }, { key: 'dataType' }, { key: 'conversion' }, { key: 'unit' }, { key: 'min', num: true }, { key: 'max', num: true }, { key: 'address', mono: true }, { key: 'description' }],
                a.measurements.map(m => cells(m.name, m.dataType, m.conversion, m.unit, m.min, m.max, m.address, m.description))),
            table('characteristics', [{ key: 'name' }, { key: 'type' }, { key: 'address', mono: true }, { key: 'conversion' }, { key: 'unit' }, { key: 'min', num: true }, { key: 'max', num: true }, { key: 'description' }],
                a.characteristics.map(c => cells(c.name, c.type, c.address, c.conversion, c.unit, c.min, c.max, c.description))),
            table('methods', [{ key: 'name' }, { key: 'type' }, { key: 'format' }, { key: 'unit' }, { key: 'description' }],
                a.methods.map(m => cells(m.name, m.type, m.format, m.unit, m.description))),
    ];
    return { format: 'a2l', info, notes: [], sections: sections.filter(s => s.total > 0) };
}

function fmuDoc(bytes: Uint8Array, truncated: boolean): AutoDoc {
    const f = parseFmu(bytes, truncated);
    const info = [...f.info];
    for (const i of f.interfaces) info.push([i.kind, i.identifier]);
    if (f.platforms.length) info.push(['platforms', f.platforms.join(', ')]);
    info.push(['variables', String(f.total)]);
    return {
        format: 'fmu', info, notes: [],
        sections: [table('variables', [{ key: 'name' }, { key: 'type' }, { key: 'causality' }, { key: 'variability' }, { key: 'unit' }, { key: 'start' }, { key: 'description' }],
            f.variables.map(v => cells(v.name, v.type, v.causality, v.variability, v.unit, v.start, v.description)), f.total)],
    };
}

const dataHex = (d: Uint8Array): string => Array.from(d, v => hex(v, 2)).join(' ');

function frameText(dbc: DbcDoc | undefined, f: CanFrame): string {
    if (!dbc) return '';
    const dec = decodeFrame(dbc, f.id, f.ext, f.data);
    if (!dec) return '';
    return `${dec.message.name}: ${dec.values.slice(0, 8).map(v => `${v.name}=${v.text ?? num(v.value, 6)}${v.unit && !v.text ? ` ${v.unit}` : ''}`).join(', ')}`;
}

async function logDoc(bytes: Uint8Array, filename: string, truncated: boolean, sibling: (name: string) => Promise<Uint8Array | null>): Promise<AutoDoc> {
    const log = parseCanLog(bytes, filename, truncated);
    const stem = filename.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
    let dbc: DbcDoc | undefined;
    for (const name of [`${stem}.dbc`, `${stem}.DBC`]) {
        const b = await sibling(name);
        if (b) { try { dbc = parseDbc(b); break; } catch { /* a .dbc that does not parse is left out */ } }
    }
    const idKey = (f: CanFrame) => `${f.channel}:${f.ext ? 'x' : 's'}:${f.id}`;
    const byId = new Map<string, { f: CanFrame; n: number; first: number; last: number }>();
    for (const f of log.frames) {
        const e = byId.get(idKey(f));
        if (e) { e.n++; e.last = f.t; } else byId.set(idKey(f), { f, n: 1, first: f.t, last: f.t });
    }
    const info = [...log.info];
    info.push(['frames', String(log.total)]);
    if (log.frames.length) info.push(['duration', `${num(log.frames[log.frames.length - 1].t, 6)} s`]);
    if (log.other.length) info.push(['otherObjects', log.other.map(([k, n]) => `${k} ${n}`).join(', ')]);
    if (dbc) info.push(['dbcUsed', `${stem}.dbc`]);
    const frameRows: TableRow[] = log.frames.slice(0, MAX_ROWS).map((f, i) => cells(
        i + 1, f.t.toFixed(6), f.channel, `0x${hex(f.id, f.ext ? 8 : 3)}`, f.dir, f.rtr ? 'RTR' : f.fd ? `${f.data.length} FD` : f.data.length, dataHex(f.data), frameText(dbc, f),
    ));
    const idRows = [...byId.values()].sort((a, b) => a.f.id - b.f.id).map(e => cells(
        `0x${hex(e.f.id, e.f.ext ? 8 : 3)}`, e.f.channel, e.n, e.n > 1 ? num((e.last - e.first) / (e.n - 1) * 1000, 4) : '', dbc?.byKey.get(dbcKey(e.f.id, e.f.ext))?.name ?? '',
    ));
    return {
        format: log.format, info, notes: log.notes, dbc,
        sections: [
            table('frames', [{ key: 'no', num: true }, { key: 'time', num: true }, { key: 'channel', num: true }, { key: 'id', mono: true }, { key: 'dir' }, { key: 'dlc', num: true }, { key: 'data', mono: true }, { key: 'decoded' }], frameRows, log.total),
            table('ids', [{ key: 'id', mono: true }, { key: 'channel', num: true }, { key: 'count', num: true }, { key: 'periodMs', num: true }, { key: 'name' }], idRows),
        ],
    };
}

export async function openAutomotive(
    bytes: Uint8Array, filename: string, truncated: boolean, sibling: (name: string) => Promise<Uint8Array | null>,
): Promise<AutoDoc> {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    switch (ext) {
        case 'dbc': return dbcDoc(parseDbc(bytes));
        case 'arxml': return arxmlDoc(bytes);
        case 'a2l': return a2lDoc(bytes);
        case 'fmu': return fmuDoc(bytes, truncated);
        case 'blf': case 'trc': case 'asc': return logDoc(bytes, filename, truncated, sibling);
        default: throw new EmbeddedError('unsupported');
    }
}
