/**
 * SFZ: a text instrument. `<control> <global> <master> <group> <region>` headers open scopes;
 * opcodes (`key=value`) set up the scope, and a `<region>` inherits those of the group, master
 * and global above it. `sample=` may contain spaces, so a value runs up to the next `name=`.
 * https://sfzformat.com/
 */

import { MAX_ITEMS } from './bytes';
import { type Bank, type BankNode, type BankSample, keyRangeText } from './bankModel';
import { decodeWithWebAudio } from './pcm';

type Opcodes = Map<string, string>;

const NOTE_BASE: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** `60`, `c4`, `f#3`, `db2`; MIDI note 60 is C4. */
function noteNumber(v: string | undefined): number | null {
    if (v === undefined) return null;
    const t = v.trim().toLowerCase();
    if (/^-?\d+$/.test(t)) return Math.max(0, Math.min(127, Number(t)));
    const m = /^([a-g])(#|b)?(-?\d)$/.exec(t);
    if (!m) return null;
    const n = NOTE_BASE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (Number(m[3]) + 1) * 12;
    return Math.max(0, Math.min(127, n));
}

function stripComments(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function parseOpcodes(chunk: string, into: Opcodes): void {
    const re = /([A-Za-z_][\w$]*)=/g;
    const marks: { name: string; at: number; valueAt: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(chunk))) marks.push({ name: m[1].toLowerCase(), at: m.index, valueAt: m.index + m[0].length });
    marks.forEach((mk, i) => {
        const end = i + 1 < marks.length ? marks[i + 1].at : chunk.length;
        into.set(mk.name, chunk.slice(mk.valueAt, end).trim());
    });
}

interface SfzRegion { sample: string; ops: Opcodes; lo: number; hi: number; vlo: number; vhi: number; group: number }

export function parseSfz(text: string, loadSibling: (path: string) => Promise<Uint8Array | null>): Bank {
    const src = stripComments(text);
    const re = /<(control|global|master|group|region|curve|effect|midi|sample)>/g;
    const heads: { kind: string; at: number; end: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) heads.push({ kind: m[1], at: m.index, end: m.index + m[0].length });

    const control: Opcodes = new Map(), global: Opcodes = new Map();
    let master: Opcodes = new Map(), group: Opcodes = new Map();
    let groupNo = 0;
    const regions: SfzRegion[] = [];
    heads.forEach((h, i) => {
        const body = src.slice(h.end, i + 1 < heads.length ? heads[i + 1].at : src.length);
        if (h.kind === 'control') parseOpcodes(body, control);
        else if (h.kind === 'global') { global.clear(); parseOpcodes(body, global); master = new Map(); group = new Map(); }
        else if (h.kind === 'master') { master = new Map(); parseOpcodes(body, master); group = new Map(); }
        else if (h.kind === 'group') { group = new Map(); parseOpcodes(body, group); groupNo++; }
        else if (h.kind === 'region' && regions.length < MAX_ITEMS) {
            const ops: Opcodes = new Map([...global, ...master, ...group]);
            parseOpcodes(body, ops);
            const key = noteNumber(ops.get('key'));
            const lo = key ?? noteNumber(ops.get('lokey')) ?? 0, hi = key ?? noteNumber(ops.get('hikey')) ?? 127;
            regions.push({
                sample: ops.get('sample') ?? '', ops, lo, hi,
                vlo: Number(ops.get('lovel') ?? 0), vhi: Number(ops.get('hivel') ?? 127), group: groupNo,
            });
        }
    });

    const defaultPath = (control.get('default_path') ?? '').replace(/\\/g, '/');
    const samples: BankSample[] = [];
    const byName = new Map<string, number>();
    const tree: BankNode[] = [];
    const groups = new Map<number, BankNode>();
    regions.forEach((r) => {
        let id: number | undefined;
        if (r.sample) {
            const key = r.sample;
            id = byName.get(key);
            if (id === undefined) {
                id = samples.length;
                byName.set(key, id);
                const path = (defaultPath + key).replace(/\\/g, '/').replace(/^\.\//, '');
                const sm: BankSample = {
                    id, name: key.replace(/\\/g, '/'), sampleRate: 0, frames: 0, codec: 'sibling file',
                    load: async () => {
                        const bytes = await loadSibling(path);
                        if (!bytes) throw new Error('missing');
                        return decodeWithWebAudio(bytes);
                    },
                };
                samples.push(sm);
            }
        }
        const loop = r.ops.get('loop_mode');
        const node: BankNode = {
            label: r.sample ? r.sample.replace(/\\/g, '/').split('/').pop()! : '(generator)',
            meta: [keyRangeText(r.lo, r.hi), r.vlo > 0 || r.vhi < 127 ? `v${r.vlo}-${r.vhi}` : '', loop ? `loop:${loop}` : '']
                .filter(Boolean).join(' '),
            sampleId: id,
        };
        let g = groups.get(r.group);
        if (!g) {
            g = { label: r.group === 0 ? '(no group)' : `group ${r.group}`, children: [] };
            groups.set(r.group, g);
            tree.push(g);
        }
        g.children!.push(node);
    });

    const info: [string, string][] = [['regions', String(regions.length)], ['samples', String(samples.length)]];
    if (defaultPath) info.push(['default_path', defaultPath]);
    return { family: 'sfz', info, tree, treeKind: 'regions', samples, notes: [] };
}
