import * as THREE from 'three';
import { MAX_POINTS, MAX_TRIANGLES, fanTriangulate, plainMesh, standardMaterial } from '../model3d/build';
import { DccError, MAX_TREE_NODES, emptyDoc, type DccDoc, type TreeNode } from './types';

// OpenUSD `.usda` (the text form): the prim tree, the stage's metadata, and
// the shapes: meshes (points / faceVertexCounts / faceVertexIndices) and the
// Cube, Sphere, Cylinder, Cone and Capsule primitives, placed by their
// xformOp stacks. References, payloads and variants are not followed.

interface Prim {
    spec: string;
    type: string;
    name: string;
    /** Raw text of the attributes this reader uses, by name. */
    attrs: Map<string, string>;
    children: Prim[];
}

const WANTED = new Set([
    'points', 'faceVertexCounts', 'faceVertexIndices', 'xformOpOrder', 'size', 'radius', 'height', 'axis', 'bottomRadius', 'topRadius',
]);

class Parser {
    p = 0;
    count = 0;
    constructor(readonly s: string) {}

    /** Skips blanks and comments; true when a newline was crossed. */
    blanks(newlines: boolean): boolean {
        const s = this.s;
        let crossed = false;
        while (this.p < s.length) {
            const c = s[this.p];
            if (c === '\n') {
                if (!newlines) return true;
                crossed = true;
                this.p++;
            } else if (c === ' ' || c === '\t' || c === '\r' || c === ',' || c === ';') {
                this.p++;
            } else if (c === '#') {
                while (this.p < s.length && s[this.p] !== '\n') this.p++;
            } else {
                break;
            }
        }
        return crossed;
    }

    private string(): string {
        const s = this.s;
        const quote = s[this.p];
        const triple = s.startsWith(quote.repeat(3), this.p);
        const delim = triple ? quote.repeat(3) : quote;
        this.p += delim.length;
        const start = this.p;
        for (; this.p < s.length; this.p++) {
            if (s[this.p] === '\\') { this.p++; continue; }
            if (s.startsWith(delim, this.p)) break;
        }
        const out = s.slice(start, this.p);
        this.p += delim.length;
        return out;
    }

    /** `(...)`, `[...]` or `{...}` as raw text, strings and comments inside respected. */
    group(): string {
        const s = this.s;
        const start = this.p;
        let depth = 0;
        for (; this.p < s.length; this.p++) {
            const c = s[this.p];
            if (c === '"' || c === "'") { this.string(); this.p--; continue; }
            if (c === '@') { this.asset(); this.p--; continue; }
            if (c === '#') { while (this.p < s.length && s[this.p] !== '\n') this.p++; continue; }
            if (c === '(' || c === '[' || c === '{') depth++;
            else if (c === ')' || c === ']' || c === '}') {
                depth--;
                if (depth === 0) { this.p++; break; }
            }
        }
        return s.slice(start, this.p);
    }

    private asset(): string {
        const s = this.s;
        const triple = s.startsWith('@@@', this.p);
        const delim = triple ? '@@@' : '@';
        const end = s.indexOf(delim, this.p + delim.length);
        const stop = end < 0 ? s.length : end;
        const out = s.slice(this.p + delim.length, stop);
        this.p = stop + delim.length;
        return out;
    }

    private word(): string {
        const s = this.s;
        const start = this.p;
        while (this.p < s.length && !/[\s=(){}[\],;"'@<#]/.test(s[this.p])) this.p++;
        return s.slice(start, this.p);
    }

    /** The prim bodies below the stage header, up to the closing brace (or the end of the file). */
    body(prim: Prim | null, depth: number): Prim[] {
        const out: Prim[] = [];
        if (depth > 256) throw new DccError('The prims are nested too deeply');
        for (;;) {
            this.blanks(true);
            if (this.p >= this.s.length) return out;
            const c = this.s[this.p];
            if (c === '}') { this.p++; return out; }
            if (c === '"' || c === "'") { this.string(); continue; }
            const first = this.word();
            if (!first) { this.p++; continue; }
            if (first === 'def' || first === 'over' || first === 'class') {
                this.blanks(true);
                let type = '';
                if (this.s[this.p] !== '"') type = this.word();
                this.blanks(true);
                const name = this.s[this.p] === '"' ? this.string() : '';
                this.blanks(true);
                if (this.s[this.p] === '(') this.group();
                this.blanks(true);
                const child: Prim = { spec: first, type, name, attrs: new Map(), children: [] };
                if (++this.count > 400_000) throw new DccError('Too many prims');
                if (this.s[this.p] === '{') {
                    this.p++;
                    child.children = this.body(child, depth + 1);
                }
                out.push(child);
                continue;
            }
            // an attribute, relationship or metadata line
            const words = [first];
            let hasValue = false;
            for (;;) {
                this.blanks(false);
                const n = this.s[this.p];
                if (n === '=') { this.p++; hasValue = true; break; }
                if (n === undefined || n === '\n' || n === '}' || n === '(') break;
                if (n === '"') { words.push(this.string()); continue; }
                const w = this.word();
                if (!w) { this.p++; continue; }
                words.push(w);
            }
            let raw = '';
            if (hasValue) {
                this.blanks(true);
                const v = this.s[this.p];
                if (v === '[' || v === '(' || v === '{') raw = this.group();
                else if (v === '"' || v === "'") raw = this.string();
                else if (v === '@') raw = this.asset();
                else if (v === '<') { const end = this.s.indexOf('>', this.p); raw = this.s.slice(this.p, end + 1); this.p = end + 1; } else raw = this.word();
                // trailing path or asset on the same line (`@a@</Prim>`)
                for (;;) {
                    this.blanks(false);
                    const n = this.s[this.p];
                    if (n === '<') { const end = this.s.indexOf('>', this.p); this.p = end < 0 ? this.s.length : end + 1; } else if (n === '@') this.asset();
                    else break;
                }
            }
            this.blanks(true);
            if (this.s[this.p] === '(') this.group();
            if (prim && hasValue) {
                const name = words[words.length - 1];
                if (WANTED.has(name) || name.startsWith('xformOp:')) prim.attrs.set(name, raw);
            }
        }
    }
}

const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|-?inf|nan/g;
const numbersIn = (raw: string | undefined): number[] => (raw ? Array.from(raw.matchAll(NUMBER), (m) => Number(m[0])).filter((n) => !Number.isNaN(n)) : []);

const ROTATE_ORDER: Record<string, THREE.EulerOrder> = {
    XYZ: 'ZYX', XZY: 'YZX', YXZ: 'ZXY', YZX: 'XZY', ZXY: 'YXZ', ZYX: 'XYZ',
};

function localMatrix(prim: Prim): THREE.Matrix4 {
    const m = new THREE.Matrix4();
    const order = Array.from((prim.attrs.get('xformOpOrder') ?? '').matchAll(/"([^"]+)"/g), (x) => x[1]);
    const deg = THREE.MathUtils.DEG2RAD;
    for (const full of order) {
        const inverted = full.startsWith('!invert!');
        const key = full.replace(/^!invert!/, '');
        const raw = prim.attrs.get(key);
        if (raw === undefined) continue;
        const v = numbersIn(raw);
        const kind = key.split(':')[1] ?? '';
        const op = new THREE.Matrix4();
        if (kind === 'translate' && v.length >= 3) op.makeTranslation(v[0], v[1], v[2]);
        else if (kind === 'scale' && v.length >= 3) op.makeScale(v[0], v[1], v[2]);
        else if (kind === 'scale' && v.length === 1) op.makeScale(v[0], v[0], v[0]);
        else if (kind === 'transform' && v.length >= 16) op.set(...(v.slice(0, 16) as Parameters<THREE.Matrix4['set']>)).transpose();
        else if (kind === 'rotateX') op.makeRotationX(v[0] * deg);
        else if (kind === 'rotateY') op.makeRotationY(v[0] * deg);
        else if (kind === 'rotateZ') op.makeRotationZ(v[0] * deg);
        else if (kind.startsWith('rotate') && ROTATE_ORDER[kind.slice(6)] && v.length >= 3) {
            op.makeRotationFromEuler(new THREE.Euler(v[0] * deg, v[1] * deg, v[2] * deg, ROTATE_ORDER[kind.slice(6)]));
        } else continue;
        if (inverted) op.invert();
        m.multiply(op);
    }
    return m;
}

function shapeOf(prim: Prim): THREE.Mesh | null {
    const num = (key: string, fallback: number): number => numbersIn(prim.attrs.get(key))[0] ?? fallback;
    const axis = (prim.attrs.get('axis') ?? '"Z"').replace(/"/g, '');
    const alongAxis = (geometry: THREE.BufferGeometry): THREE.BufferGeometry => {
        // three's cylinders stand on Y; USD's default axis is Z
        if (axis === 'Z') geometry.rotateX(Math.PI / 2);
        else if (axis === 'X') geometry.rotateZ(-Math.PI / 2);
        return geometry;
    };
    switch (prim.type) {
        case 'Cube': { const s = num('size', 2); return new THREE.Mesh(new THREE.BoxGeometry(s, s, s), standardMaterial()); }
        case 'Sphere': return new THREE.Mesh(new THREE.SphereGeometry(num('radius', 1), 32, 16), standardMaterial());
        case 'Cylinder': {
            const r = num('radius', 1);
            return new THREE.Mesh(alongAxis(new THREE.CylinderGeometry(r, r, num('height', 2), 32)), standardMaterial());
        }
        case 'Cone': return new THREE.Mesh(alongAxis(new THREE.ConeGeometry(num('radius', 1), num('height', 2), 32)), standardMaterial());
        case 'Capsule': return new THREE.Mesh(alongAxis(new THREE.CapsuleGeometry(num('radius', 0.5), num('height', 1), 8, 24)), standardMaterial());
        case 'Mesh': {
            const points = numbersIn(prim.attrs.get('points'));
            const counts = numbersIn(prim.attrs.get('faceVertexCounts'));
            const indices = numbersIn(prim.attrs.get('faceVertexIndices'));
            if (points.length < 9 || points.length / 3 > MAX_POINTS || counts.length === 0) return null;
            const triangles: number[] = [];
            let at = 0;
            for (const n of counts) {
                if (at + n > indices.length || triangles.length > MAX_TRIANGLES * 3) break;
                fanTriangulate(indices.slice(at, at + n), triangles);
                at += n;
            }
            const vertexCount = points.length / 3;
            if (triangles.length === 0 || triangles.some((i) => i < 0 || i >= vertexCount)) return null;
            return plainMesh(points, triangles);
        }
        default: return null;
    }
}

export function parseUsda(bytes: Uint8Array): DccDoc {
    const text = new TextDecoder('utf-8').decode(bytes);
    if (!/^#usda\s/.test(text)) throw new DccError('Not a USD text file');
    const doc = emptyDoc('OpenUSD');
    const header = /^#usda\s+(\S+)/.exec(text)?.[1] ?? '';
    doc.fields.push({ key: 'version', value: header });
    const parser = new Parser(text);
    parser.p = text.indexOf('\n') + 1;
    parser.blanks(true);
    // stage metadata
    let upAxis = 'Y';
    if (text[parser.p] === '(') {
        const meta = parser.group();
        const get = (k: string): string | undefined => {
            const m = new RegExp(`${k}\\s*=\\s*(?:"""([\\s\\S]*?)"""|"([^"]*)"|(\\S+))`).exec(meta);
            return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
        };
        upAxis = get('upAxis') ?? upAxis;
        doc.fields.push({ key: 'upAxis', value: upAxis });
        for (const [k, key] of [['metersPerUnit', 'unit'], ['defaultPrim', 'defaultPrim'], ['doc', 'comment'], ['startTimeCode', 'firstFrame'], ['endTimeCode', 'lastFrame'], ['timeCodesPerSecond', 'fps']] as const) {
            const v = get(k);
            if (v) doc.fields.push({ key, value: v });
        }
    }
    const roots = parser.body(null, 0);

    const types = new Map<string, number>();
    let nodes = 0;
    const toTree = (prim: Prim): TreeNode => {
        nodes++;
        types.set(prim.type || '-', (types.get(prim.type || '-') ?? 0) + 1);
        const node: TreeNode = { label: prim.name, detail: prim.spec === 'def' ? prim.type : `${prim.spec} ${prim.type}`.trim() };
        if (prim.children.length > 0 && nodes < MAX_TREE_NODES) node.children = prim.children.map(toTree);
        return node;
    };
    doc.tree = { title: 'usdPrims', nodes: roots.map(toTree) };
    doc.fields.push({ key: 'prims', value: String(nodes) });
    doc.fields.push({ key: 'primTypes', value: [...types].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ${n}`).join(', ') });
    if (nodes >= MAX_TREE_NODES) doc.notes.push({ key: 'cutShort' });

    const scene = new THREE.Group();
    let triangles = 0;
    const place = (prim: Prim, parent: THREE.Matrix4, depth: number) => {
        if (depth > 128 || triangles > MAX_TRIANGLES) return;
        const world = parent.clone().multiply(localMatrix(prim));
        const mesh = shapeOf(prim);
        if (mesh) {
            triangles += mesh.geometry.index ? mesh.geometry.index.count / 3 : 0;
            mesh.applyMatrix4(world);
            scene.add(mesh);
        }
        for (const child of prim.children) place(child, world, depth + 1);
    };
    for (const root of roots) if (root.spec !== 'class') place(root, new THREE.Matrix4(), 0);
    if (scene.children.length > 0) {
        if (upAxis === 'Z') scene.rotation.x = -Math.PI / 2;
        doc.scene = scene;
    } else if (nodes > 0) {
        doc.notes.push({ key: 'noShape' });
    }
    doc.text = text;
    return doc;
}
