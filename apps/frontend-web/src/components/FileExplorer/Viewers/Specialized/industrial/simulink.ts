// Simulink models: the block diagram drawn where the file puts the blocks. SLX is a zip of XML
// (simulink/systems/system_*.xml), MDL the older nested text (`Model { System { Block { ... } } }`).
// Both reduce to systems of blocks (a rectangle and its ports) and lines (a source, destinations,
// and the bends the file stores relative to the previous point).

import { unzipSync } from 'fflate';
import { IndustrialError, SceneBuilder, makeTable, type IndustrialDoc, type InfoRow, type Scene } from './types';

interface Endpoint {
    block: string;
    port: number;
}

interface LineNode {
    /** Bends as offsets from the previous point. */
    points: number[][];
    dst?: Endpoint;
    branches: LineNode[];
}

interface Block {
    key: string;
    name: string;
    type: string;
    pos: [number, number, number, number];
    inPorts: number;
    outPorts: number;
    mirror: boolean;
    shown: string;
    subsystem: boolean;
}

interface SimLine {
    src: Endpoint;
    root: LineNode;
}

interface System {
    name: string;
    blocks: Block[];
    lines: SimLine[];
}

const MAX_XML = 64 * 1024 * 1024;

function parseNumbers(s: string | undefined): number[][] {
    if (!s) return [];
    const inner = s.replace(/[[\]]/g, '');
    return inner.split(';').map(r => r.split(/[\s,]+/).filter(Boolean).map(Number)).filter(r => r.length >= 2 && r.every(Number.isFinite));
}

const SHOWN_KEYS = ['Gain', 'Value', 'Inputs', 'Operator', 'Expr', 'Numerator', 'Const', 'Threshold', 'Ts'];

function drawSystem(sys: System): Scene {
    const b = new SceneBuilder();
    const byKey = new Map(sys.blocks.map(bl => [bl.key, bl]));
    const portPoint = (ep: Endpoint, out: boolean): [number, number] | null => {
        const bl = byKey.get(ep.block);
        if (!bl) return null;
        const [l, t, r, bt] = bl.pos;
        const n = Math.max(1, out ? bl.outPorts : bl.inPorts);
        const y = t + ((bt - t) * (ep.port - 0.5)) / n;
        const right = out !== bl.mirror;
        return [right ? r : l, y];
    };
    for (const bl of sys.blocks) {
        const [l, t, r, bt] = bl.pos;
        b.rect(l, t, r - l, bt - t, bl.subsystem ? 'sheet' : 'body');
        const label = bl.name.replace(/\s+/g, ' ');
        b.text((l + r) / 2, bt + 12, label.length > 28 ? `${label.slice(0, 27)}…` : label, 10, 'ink', 'middle');
        const inside = bl.shown || bl.type;
        const size = Math.min(11, Math.max(7, ((r - l) / Math.max(1, inside.length)) * 1.6));
        b.text((l + r) / 2, (t + bt) / 2 + size / 3, inside.length > 18 ? `${inside.slice(0, 17)}…` : inside, size, 'muted', 'middle');
    }
    const walk = (node: LineNode, from: [number, number], r: SimLine) => {
        const pts: number[] = [from[0], from[1]];
        let [cx, cy] = from;
        for (const p of node.points) {
            cx += p[0];
            cy += p[1];
            pts.push(cx, cy);
        }
        if (node.dst) {
            const d = portPoint(node.dst, false);
            if (d) {
                if (node.points.length === 0) {
                    const mx = (cx + d[0]) / 2;
                    pts.push(mx, cy, mx, d[1]);
                }
                pts.push(d[0], d[1]);
                b.ellipse(d[0], d[1], 1.8, 1.8, 'wire', true);
            }
        }
        b.poly(pts, 'wire');
        for (const br of node.branches) walk(br, [cx, cy], r);
    };
    for (const line of sys.lines) {
        const s = portPoint(line.src, true);
        if (s) walk(line.root, s, line);
    }
    return b.build(sys.name, sys.blocks.length, 20);
}

function finish(format: string, title: string, systems: System[], info: InfoRow[], text?: string): IndustrialDoc {
    if (!systems.some(s => s.blocks.length)) throw new IndustrialError('EMPTY');
    const scenes = systems.filter(s => s.blocks.length).map(drawSystem);
    const kinds = new Map<string, number>();
    for (const s of systems) for (const bl of s.blocks) kinds.set(bl.type, (kinds.get(bl.type) ?? 0) + 1);
    const tables = [
        makeTable('systems', ['name', 'blocks', 'lines'], systems.map(s => [s.name, String(s.blocks.length), String(s.lines.length)])),
        makeTable('blockTypes', ['type', 'count'], [...kinds].sort((a, c) => c[1] - a[1]).map(([k, v]) => [k, String(v)])),
        makeTable('blocks', ['system', 'name', 'type', 'value'], systems.flatMap(s => s.blocks.map(bl => [s.name, bl.name, bl.type, bl.shown]))),
    ];
    info.push(['systems', String(systems.length)], ['blocks', String(systems.reduce((n, s) => n + s.blocks.length, 0))]);
    return { format, title, info, scenes, tables, text, notes: [] };
}

// ───────────────────────── SLX ─────────────────────────

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter(c => c.localName === tag);

function xml(text: string): Document {
    const doc = new DOMParser().parseFromString(text.replace(/^\uFEFF/, ''), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new IndustrialError('FORMAT', 'not well-formed XML');
    return doc;
}

const prop = (el: Element, name: string): string | undefined => kids(el, 'P').find(p => p.getAttribute('Name') === name)?.textContent?.trim();

/** `12#out:1` -> block key 12, port 1. */
function slxEndpoint(s: string | undefined): Endpoint | null {
    const m = /^([^#]+)#(?:out|in):(\d+)/.exec(s ?? '');
    return m ? { block: m[1], port: Number(m[2]) } : null;
}

function slxLine(el: Element): LineNode {
    const node: LineNode = { points: parseNumbers(prop(el, 'Points')), branches: [] };
    const dst = slxEndpoint(prop(el, 'Dst'));
    if (dst) node.dst = dst;
    for (const br of kids(el, 'Branch')) node.branches.push(slxLine(br));
    return node;
}

export function parseSlx(bytes: Uint8Array): IndustrialDoc {
    let raw: Record<string, Uint8Array>;
    try {
        raw = unzipSync(bytes, { filter: f => /^simulink\/.+\.xml$/i.test(f.name) && f.originalSize <= MAX_XML });
    } catch {
        throw new IndustrialError('FORMAT', 'not a zip');
    }
    const files: Record<string, string> = {};
    for (const [name, data] of Object.entries(raw)) files[name] = new TextDecoder().decode(data);
    return simulinkParts(files, 'Simulink SLX', 'SLX');
}

/** The XML parts of a model, by path without the leading slash (`simulink/blockdiagram.xml`). */
function simulinkParts(files: Record<string, string>, format: string, title: string, text?: string): IndustrialDoc {
    const names = Object.keys(files);
    const diagram = files['simulink/blockdiagram.xml'];
    if (!diagram) throw new IndustrialError('FORMAT', 'no blockdiagram.xml');
    const model = xml(diagram).documentElement;
    const modelName = kids(model, 'Model')[0]?.getAttribute('Name') ?? model.getAttribute('Name') ?? 'model';
    const info: InfoRow[] = [['model', modelName]];
    const modelEl = kids(model, 'Model')[0] ?? model;
    for (const [label, key] of [['solver', 'Solver'], ['stopTime', 'StopTime'], ['version', 'ModelVersion']] as const) {
        const v = prop(modelEl, key);
        if (v) info.push([label, v]);
    }
    const docs = new Map<string, Element>();
    const systemFiles = names.filter(n => /^simulink\/systems\/system_[^/]+\.xml$/i.test(n));
    for (const n of systemFiles) docs.set(n.replace(/^.*\/(system_[^/]+)\.xml$/i, '$1'), xml(files[n]).documentElement);
    // A system has no name of its own: it takes the name of the subsystem block that points at it.
    const refName = new Map<string, string>();
    for (const [, root] of docs) {
        for (const bl of Array.from(root.getElementsByTagName('Block'))) {
            const ref = kids(bl, 'System')[0]?.getAttribute('Ref');
            if (ref) refName.set(ref, bl.getAttribute('Name') ?? ref);
        }
    }
    const systems: System[] = [];
    const toSystem = (name: string, root: Element): System => {
        const blocks: Block[] = [];
        const sysEl = root.localName === 'System' ? root : (kids(root, 'System')[0] ?? root);
        for (const bl of kids(sysEl, 'Block')) {
            const flat = (prop(bl, 'Position') ?? '').replace(/[[\]]/g, '').split(/[\s,]+/).filter(Boolean).map(Number);
            const p = flat.length >= 4 && flat.every(Number.isFinite) ? (flat.slice(0, 4) as [number, number, number, number]) : null;
            if (!p) continue;
            const counts = kids(bl, 'PortCounts')[0];
            const type = bl.getAttribute('BlockType') ?? '';
            let shown = '';
            for (const k of SHOWN_KEYS) {
                shown = prop(bl, k) ?? '';
                if (shown) break;
            }
            blocks.push({
                key: bl.getAttribute('SID') ?? bl.getAttribute('Name') ?? '',
                name: bl.getAttribute('Name') ?? '',
                type,
                pos: p,
                inPorts: Number(counts?.getAttribute('in') ?? 0),
                outPorts: Number(counts?.getAttribute('out') ?? 0),
                mirror: prop(bl, 'BlockMirror') === 'on',
                shown,
                subsystem: type === 'SubSystem',
            });
        }
        const lines: SimLine[] = [];
        for (const ln of kids(sysEl, 'Line')) {
            const src = slxEndpoint(prop(ln, 'Src'));
            if (src) lines.push({ src, root: slxLine(ln) });
        }
        grow(blocks, lines);
        return { name, blocks, lines };
    };
    const rootDoc = docs.get('system_root') ?? [...docs.values()][0];
    if (rootDoc) {
        systems.push(toSystem(modelName, rootDoc));
        for (const [id, el] of docs) if (el !== rootDoc) systems.push(toSystem(`${modelName}/${refName.get(id) ?? id}`, el));
    } else {
        // Older files keep every system in blockdiagram.xml.
        for (const el of Array.from(model.getElementsByTagName('System'))) systems.push(toSystem(prop(el, 'Name') ?? modelName, el));
    }
    return finish(format, title, systems, info, text);
}

/** Ports a block has: at least as many as the lines use. */
function grow(blocks: Block[], lines: SimLine[]) {
    const byKey = new Map(blocks.map(b => [b.key, b]));
    const visit = (n: LineNode) => {
        const d = n.dst && byKey.get(n.dst.block);
        if (d) d.inPorts = Math.max(d.inPorts, n.dst!.port);
        n.branches.forEach(visit);
    };
    for (const l of lines) {
        const s = byKey.get(l.src.block);
        if (s) s.outPorts = Math.max(s.outPorts, l.src.port);
        visit(l.root);
    }
    for (const b of blocks) {
        b.inPorts = Math.max(b.inPorts, 1);
        b.outPorts = Math.max(b.outPorts, 1);
    }
}

// ───────────────────────── MDL ─────────────────────────

interface MdlNode {
    name: string;
    props: Map<string, string>;
    children: MdlNode[];
}

function tokenize(text: string): string[] {
    const tokens: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|([{}])|(\[[^\]]*\])|([^\s{}"[\]]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
        if (m[1] !== undefined) tokens.push(`"${m[1]}`);
        else tokens.push(m[2] ?? m[3] ?? m[4]);
        if (tokens.length > 4_000_000) throw new IndustrialError('TRUNCATED');
    }
    return tokens;
}

function parseMdlTree(tokens: string[]): MdlNode {
    let i = 0;
    const unquote = (t: string) => (t.startsWith('"') ? t.slice(1).replace(/\\(.)/g, (_m, c: string) => (c === 'n' ? '\n' : c)) : t);
    const object = (name: string): MdlNode => {
        const node: MdlNode = { name, props: new Map(), children: [] };
        while (i < tokens.length && tokens[i] !== '}') {
            const key = tokens[i++];
            if (tokens[i] === '{') {
                i++;
                node.children.push(object(key));
                i++; // the closing brace
            } else {
                let value = tokens[i] ?? '';
                i++;
                if (value.startsWith('"')) {
                    value = unquote(value);
                    while (tokens[i]?.startsWith('"')) value += unquote(tokens[i++]);
                } else if (value === '{' || value === '}') {
                    i--;
                    value = '';
                }
                node.props.set(key, value);
            }
        }
        return node;
    };
    return object('root');
}

function mdlLine(node: MdlNode): LineNode {
    const out: LineNode = { points: parseNumbers(node.props.get('Points')), branches: [] };
    const dst = node.props.get('DstBlock');
    if (dst) out.dst = { block: dst, port: Number(node.props.get('DstPort') ?? 1) || 1 };
    for (const c of node.children) if (c.name === 'Branch') out.branches.push(mdlLine(c));
    return out;
}

/** The text package of a model saved since R2021b: the parts of an SLX, one after another. */
function opcParts(text: string): Record<string, string> {
    const files: Record<string, string> = {};
    let name = '';
    let lines: string[] = [];
    const flush = () => {
        if (name) files[name] = lines.join('\n');
        name = '';
        lines = [];
    };
    for (const line of text.split(/\r?\n/)) {
        const begin = /^__MWOPC_PART_BEGIN__ \/?(.+)$/.exec(line);
        if (begin) {
            flush();
            name = begin[1].trim();
        } else if (line.startsWith('__MWOPC_PACKAGE_END__')) {
            flush();
        } else if (name) {
            lines.push(line);
        }
    }
    flush();
    return files;
}

export function parseMdl(text: string): IndustrialDoc {
    if (text.includes('__MWOPC_PACKAGE_BEGIN__')) return simulinkParts(opcParts(text), 'Simulink MDL (R2021b+)', 'MDL', text);
    const tree = parseMdlTree(tokenize(text));
    const model = tree.children.find(c => c.name === 'Model' || c.name === 'Library');
    if (!model) throw new IndustrialError('FORMAT', 'no Model section');
    const systems: System[] = [];
    const walk = (sys: MdlNode, path: string) => {
        const name = path ? `${path}/${sys.props.get('Name') ?? 'system'}` : (sys.props.get('Name') ?? model.props.get('Name') ?? 'model');
        const blocks: Block[] = [];
        const lines: SimLine[] = [];
        const nested: MdlNode[] = [];
        for (const c of sys.children) {
            if (c.name === 'Block') {
                const flat = (c.props.get('Position') ?? '').replace(/[[\]]/g, '').split(/[\s,]+/).filter(Boolean).map(Number);
                const sub = c.children.find(k => k.name === 'System');
                if (sub) nested.push(sub);
                if (flat.length < 4 || !flat.every(Number.isFinite)) continue;
                const type = c.props.get('BlockType') ?? '';
                let shown = '';
                for (const k of SHOWN_KEYS) {
                    shown = c.props.get(k) ?? '';
                    if (shown) break;
                }
                blocks.push({
                    key: c.props.get('Name') ?? '', name: c.props.get('Name') ?? '', type,
                    pos: flat.slice(0, 4) as [number, number, number, number],
                    inPorts: 0, outPorts: 0, mirror: c.props.get('BlockMirror') === 'on', shown, subsystem: type === 'SubSystem',
                });
                const ports = (c.props.get('Ports') ?? '').replace(/[[\]]/g, '').split(/[\s,]+/).filter(Boolean).map(Number);
                if (ports.length) {
                    blocks[blocks.length - 1].inPorts = ports[0] || 0;
                    blocks[blocks.length - 1].outPorts = ports[1] || 0;
                }
            } else if (c.name === 'Line') {
                const src = c.props.get('SrcBlock');
                if (src) lines.push({ src: { block: src, port: Number(c.props.get('SrcPort') ?? 1) || 1 }, root: mdlLine(c) });
            }
        }
        grow(blocks, lines);
        systems.push({ name, blocks, lines });
        for (const n of nested) walk(n, name);
    };
    for (const s of model.children.filter(c => c.name === 'System')) walk(s, '');
    const info: InfoRow[] = [['model', model.props.get('Name') ?? '']];
    for (const [label, key] of [['version', 'ModelVersion'], ['solver', 'Solver'], ['stopTime', 'StopTime'], ['created', 'Created'], ['creator', 'Creator']] as const) {
        const v = model.props.get(key);
        if (v) info.push([label, v]);
    }
    return finish('Simulink MDL', 'MDL', systems, info, text);
}
