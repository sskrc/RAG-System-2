import * as THREE from 'three';
import { MAX_POINTS, fanTriangulate, plainMesh } from '../model3d/build';
import { DccError, MAX_TREE_NODES, emptyDoc, type DccDoc, type TreeNode } from './types';

// Maya. `.ma` is MEL text: `createNode type -n "name" -p "parent"` followed
// by the `setAttr` lines of that node, then the `connectAttr` lines. The tree
// is the DAG (by `-p`) and the other nodes by type; a mesh whose vertices,
// edges and faces are written out (`.vt`, `.ed`, `.fc`) is drawn under the
// transforms above it. `.mb` is an IFF file (FOR4 / FOR8): the chunk tree.

// ── .ma ──────────────────────────────────────────────────────────────

/** Splits MEL into statements of tokens: strings kept whole (quotes dropped), comments gone. */
function* statements(text: string): Generator<string[]> {
    let tokens: string[] = [];
    let i = 0;
    const n = text.length;
    let word = '';
    const flush = () => {
        if (word) { tokens.push(word); word = ''; }
    };
    while (i < n) {
        const c = text[i];
        if (c === '"') {
            flush();
            let s = '';
            i++;
            while (i < n && text[i] !== '"') {
                if (text[i] === '\\' && i + 1 < n) { s += text[i + 1] === 'n' ? '\n' : text[i + 1]; i += 2; } else s += text[i++];
            }
            i++;
            tokens.push(`"${s}`);
        } else if (c === '/' && text[i + 1] === '/') {
            flush();
            while (i < n && text[i] !== '\n') i++;
        } else if (c === '/' && text[i + 1] === '*') {
            flush();
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? n : end + 2;
        } else if (c === ';') {
            flush();
            if (tokens.length > 0) yield tokens;
            tokens = [];
            i++;
        } else if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
            flush();
            i++;
        } else {
            word += c;
            i++;
        }
    }
    flush();
    if (tokens.length > 0) yield tokens;
}

const isString = (t: string): boolean => t.startsWith('"');
const str = (t: string | undefined): string => (t && isString(t) ? t.slice(1) : (t ?? ''));
const isFlag = (t: string): boolean => /^-[A-Za-z]/.test(t);

/** Flags that take one argument in the commands read here; the rest take none. */
const ONE_ARG = new Set(['-n', '-p', '-s', '-type', '-k', '-cb', '-ch', '-l', '-ci', '-c', '-ns', '-dr', '-rfn', '-typ', '-lck', '-a', '-t']);
const TWO_ARG = new Set<string>();

interface MayaNode {
    type: string;
    name: string;
    parent: string;
    t?: number[];
    r?: number[];
    s?: number[];
    ro?: number;
    vt?: number[];
    ed?: number[];
    fc?: number[][];
}

/** After the flags of a setAttr: the attribute name and the value tokens. */
function setAttrParts(tokens: string[]): { attr: string; type: string; values: string[] } | null {
    let i = 1;
    let type = '';
    while (i < tokens.length && isFlag(tokens[i])) {
        if (tokens[i] === '-type') type = str(tokens[i + 1]);
        i += ONE_ARG.has(tokens[i]) ? 2 : TWO_ARG.has(tokens[i]) ? 3 : 1;
    }
    if (i >= tokens.length) return null;
    return { attr: str(tokens[i]), type, values: tokens.slice(i + 1) };
}

/** The first index of `.vt[3:7]` or `.vt[3]`: where the values start. */
const rangeStart = (attr: string): number => {
    const m = /\[(\d+)(?::\d+)?\]$/.exec(attr);
    return m ? Number(m[1]) : 0;
};

const numbers = (values: string[]): number[] => {
    const out: number[] = [];
    for (const v of values) {
        const x = Number(v);
        if (!Number.isNaN(x)) out.push(x);
    }
    return out;
};

/** `f 4 e0 e1 e2 e3 mu 0 4 ...` lists of edge indices, one per face. */
function polyFaces(values: string[]): number[][] {
    const faces: number[][] = [];
    for (let i = 0; i < values.length;) {
        const tag = values[i];
        if (tag === 'f') {
            const count = Number(values[i + 1]);
            faces.push(numbers(values.slice(i + 2, i + 2 + count)));
            i += 2 + count;
        } else if (tag === 'h' || tag === 'mu' || tag === 'mc') {
            // hole / uv / colour ids: `mu set count ids`, `h count edges`
            const skip = tag === 'h' ? 1 : 2;
            const count = Number(values[i + skip]);
            i += skip + 1 + (Number.isFinite(count) ? count : 0);
        } else {
            i++;
        }
    }
    return faces;
}

const EULER_ORDERS = ['ZYX', 'XZY', 'YXZ', 'YZX', 'ZXY', 'XYZ'] as const;

function nodeMatrix(node: MayaNode): THREE.Matrix4 {
    const deg = THREE.MathUtils.DEG2RAD;
    const t = node.t ?? [0, 0, 0];
    const r = node.r ?? [0, 0, 0];
    const s = node.s ?? [1, 1, 1];
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0] * deg, r[1] * deg, r[2] * deg, EULER_ORDERS[node.ro ?? 0] ?? 'ZYX'));
    return new THREE.Matrix4().compose(new THREE.Vector3(t[0], t[1], t[2]), q, new THREE.Vector3(s[0], s[1], s[2]));
}

const shortName = (n: string): string => n.slice(n.lastIndexOf('|') + 1);

function meshFrom(node: MayaNode): { positions: Float32Array; triangles: number[] } | null {
    if (!node.vt || !node.ed || !node.fc || node.vt.length < 9) return null;
    const vertexCount = node.vt.length / 3;
    const triangles: number[] = [];
    for (const face of node.fc) {
        const ring: number[] = [];
        for (const e of face) {
            const edge = e >= 0 ? e : -e - 1;
            if (edge * 3 + 1 >= node.ed.length) return null;
            ring.push(e >= 0 ? node.ed[edge * 3] : node.ed[edge * 3 + 1]);
        }
        if (ring.some((v) => v < 0 || v >= vertexCount)) return null;
        fanTriangulate(ring, triangles);
    }
    return triangles.length > 0 ? { positions: Float32Array.from(node.vt), triangles } : null;
}

export function parseMayaAscii(bytes: Uint8Array): DccDoc {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 400));
    if (!head.includes('//Maya ASCII') && !/^\s*(\/\/|requires|createNode|currentUnit|fileInfo)/m.test(head)) {
        throw new DccError('Not a Maya ASCII file');
    }
    const codeset = /\/\/Codeset: (\d+)/.exec(head)?.[1];
    let text: string;
    try {
        text = new TextDecoder(codeset === '932' ? 'shift_jis' : 'utf-8').decode(bytes);
    } catch {
        text = new TextDecoder('utf-8').decode(bytes);
    }
    const doc = emptyDoc('Maya');
    const info: [string, string][] = [];
    const nodes: MayaNode[] = [];
    let current: MayaNode | null = null;
    let connections = 0;
    let references = 0;
    let unit = '';
    for (const st of statements(text)) {
        const cmd = st[0];
        if (cmd === 'createNode') {
            let name = '';
            let parent = '';
            let type = '';
            for (let i = 1; i < st.length; i++) {
                if (st[i] === '-n') name = str(st[++i]);
                else if (st[i] === '-p') parent = str(st[++i]);
                else if (!isFlag(st[i]) && !type) type = str(st[i]);
            }
            current = { type, name, parent };
            nodes.push(current);
        } else if (cmd === 'setAttr' && current) {
            const part = setAttrParts(st);
            // only the `.attr` form belongs to the node just created
            if (!part || !part.attr.startsWith('.')) continue;
            const a = part.attr.replace(/^\./, '');
            if (a === 't' || a === 'r' || a === 's') current[a] = numbers(part.values).slice(0, 3);
            else if (a === 'ro') current.ro = Number(part.values[0]);
            else if (a.startsWith('vt[')) {
                const start = rangeStart(a);
                const values = numbers(part.values);
                if (start === 0 && !current.vt) current.vt = values;
                else if (current.vt && start * 3 <= current.vt.length) current.vt.push(...values);
            } else if (a.startsWith('ed[')) {
                if (!current.ed) current.ed = numbers(part.values);
                else current.ed.push(...numbers(part.values));
            } else if (a.startsWith('fc[')) {
                (current.fc ??= []).push(...polyFaces(part.values));
            }
        } else if (cmd === 'connectAttr') {
            connections++;
        } else if (cmd === 'fileInfo') {
            info.push([str(st[1]), str(st[2])]);
        } else if (cmd === 'requires' && st[1] === 'maya') {
            doc.fields.push({ key: 'version', value: str(st[2]) });
        } else if (cmd === 'currentUnit') {
            const l = st.indexOf('-l');
            const a = st.indexOf('-a');
            unit = [l >= 0 ? str(st[l + 1]) : '', a >= 0 ? str(st[a + 1]) : ''].filter(Boolean).join(' / ');
        } else if (cmd === 'file') {
            references++;
        }
    }
    const product = info.find(([k]) => k === 'product')?.[1];
    if (product) doc.fields.push({ key: 'application', value: product });
    if (unit) doc.fields.push({ key: 'unit', value: unit });
    const os = info.find(([k]) => k === 'osv')?.[1];
    if (os) doc.fields.push({ key: 'platform', value: os.trim() });
    const modified = /\/\/Last modified: (.*)/.exec(head)?.[1];
    if (modified) doc.fields.push({ key: 'date', value: modified.trim() });
    doc.fields.push({ key: 'nodes', value: String(nodes.length) });
    doc.fields.push({ key: 'connections', value: String(connections) });
    if (references > 0) doc.fields.push({ key: 'references', value: String(references) });

    // tree: the DAG by parent, then the other nodes by type
    const byName = new Map<string, MayaNode>();
    for (const n of nodes) byName.set(shortName(n.name), n);
    const treeOf = new Map<MayaNode, TreeNode>();
    let shown = 0;
    for (const n of nodes) {
        if (++shown > MAX_TREE_NODES) { doc.notes.push({ key: 'cutShort' }); break; }
        treeOf.set(n, { label: shortName(n.name) || '-', detail: n.type });
    }
    const dag: TreeNode[] = [];
    const others = new Map<string, TreeNode[]>();
    for (const n of nodes) {
        const node = treeOf.get(n);
        if (!node) continue;
        const parent = n.parent ? byName.get(shortName(n.parent)) : undefined;
        const parentNode = parent ? treeOf.get(parent) : undefined;
        if (parentNode) (parentNode.children ??= []).push(node);
        else if (n.type === 'transform') dag.push(node);
        else {
            const list = others.get(n.type) ?? [];
            list.push(node);
            others.set(n.type, list);
        }
    }
    const treeNodes: TreeNode[] = [...dag];
    const rest = [...others].sort((a, b) => b[1].length - a[1].length)
        .map(([type, children]) => ({ label: type, detail: String(children.length), children }));
    if (rest.length > 0) treeNodes.push({ label: '*', detail: String(rest.reduce((s, r) => s + (r.children?.length ?? 0), 0)), children: rest });
    doc.tree = { title: 'mayaNodes', nodes: treeNodes };

    // shapes
    const root = new THREE.Group();
    const worldOf = (n: MayaNode): THREE.Matrix4 => {
        const m = nodeMatrix(n);
        let up = n.parent ? byName.get(shortName(n.parent)) : undefined;
        for (let depth = 0; up && depth < 64; depth++) {
            m.premultiply(nodeMatrix(up));
            up = up.parent ? byName.get(shortName(up.parent)) : undefined;
        }
        return m;
    };
    let points = 0;
    for (const n of nodes) {
        if (n.type !== 'mesh') continue;
        const mesh = meshFrom(n);
        if (!mesh) continue;
        points += mesh.positions.length / 3;
        if (points > MAX_POINTS) break;
        const object = plainMesh(mesh.positions, mesh.triangles);
        const parent = n.parent ? byName.get(shortName(n.parent)) : undefined;
        object.applyMatrix4(parent ? worldOf(parent) : new THREE.Matrix4());
        root.add(object);
    }
    if (root.children.length > 0) doc.scene = root;
    else if (nodes.some((n) => n.type === 'mesh')) doc.notes.push({ key: 'noShape' });
    return doc;
}

// ── .mb ──────────────────────────────────────────────────────────────

const CONTAINERS = new Set(['FOR4', 'FOR8', 'LIS4', 'LIS8', 'CAT4', 'CAT8']);

function printableRuns(b: Uint8Array, from: number, to: number): string[] {
    const out: string[] = [];
    let run = '';
    for (let i = from; i < to; i++) {
        const c = b[i];
        if (c >= 0x20 && c < 0x7f) run += String.fromCharCode(c);
        else {
            if (run.length >= 2) out.push(run);
            run = '';
        }
    }
    if (run.length >= 2) out.push(run);
    return out;
}

export function parseMayaBinary(b: Uint8Array): DccDoc {
    const tag4 = (at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
    if (b.length < 16 || (tag4(0) !== 'FOR4' && tag4(0) !== 'FOR8')) throw new DccError('Not a Maya binary file');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let count = 0;
    const doc = emptyDoc('Maya');
    const info: [string, string][] = [];
    const header: Record<string, string> = {};

    const walk = (from: number, end: number, wide: boolean, depth: number): TreeNode[] => {
        const nodes: TreeNode[] = [];
        const headSize = wide ? 16 : 8;
        let p = from;
        while (p + headSize <= end && count < MAX_TREE_NODES) {
            const tag = tag4(p);
            const size = wide ? Number(dv.getBigUint64(p + 8, false)) : dv.getUint32(p + 4, false);
            const body = p + headSize;
            if (size < 0 || body + size > end + 8 || body + size > b.length) break;
            count++;
            if (CONTAINERS.has(tag)) {
                const form = tag4(body);
                const inner = walk(body + 4, body + size, tag.endsWith('8'), depth + 1);
                const create = inner.find((n) => n.label === 'CREA');
                nodes.push({ label: `${tag.slice(0, 3)} ${form}`, detail: create?.detail, children: inner });
            } else {
                const runs = printableRuns(b, body, Math.min(body + size, body + 160));
                const text = runs.slice(0, 3).join(' | ');
                if (tag === 'FINF' && runs.length >= 2) info.push([runs[0], runs[1]]);
                if (['VERS', 'CHNG', 'TUNI', 'AUNI', 'MADE'].includes(tag) && runs[0]) header[tag] = runs[0];
                nodes.push({ label: tag, detail: `${size} B${text ? ` · ${text}` : ''}` });
            }
            // a leaf's data is padded to the word size; a form's size already covers its children
            const align = wide ? 8 : 4;
            p = CONTAINERS.has(tag) ? body + size : body + Math.ceil(size / align) * align;
        }
        return nodes;
    };
    const wide = tag4(0) === 'FOR8';
    const tree = walk(0, b.length, wide, 0);
    if (header.VERS) doc.fields.push({ key: 'version', value: header.VERS });
    const product = info.find(([k]) => k === 'product')?.[1];
    if (product) doc.fields.push({ key: 'application', value: product });
    if (header.CHNG) doc.fields.push({ key: 'date', value: header.CHNG });
    const os = info.find(([k]) => k === 'osv')?.[1];
    if (os) doc.fields.push({ key: 'platform', value: os });
    doc.fields.push({ key: 'chunks', value: String(count) });
    if (count >= MAX_TREE_NODES) doc.notes.push({ key: 'cutShort' });
    doc.tree = { title: 'mayaChunks', nodes: tree };
    doc.notes.push({ key: 'noShape' });
    return doc;
}
