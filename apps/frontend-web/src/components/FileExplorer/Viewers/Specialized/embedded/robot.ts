/**
 * Robot descriptions as links in a tree with the shapes they carry: URDF
 * (and xacro, whose `<xacro:property>` values are substituted but whose macros
 * are not expanded), SDF models and MuJoCo MJCF. Every link gets its pose with
 * all joints at zero, so the scene is a plain list of placed shapes. A mesh is
 * named, not drawn.
 */

import { EmbeddedError } from './error';

export type Vec3 = [number, number, number];
/** x, y, z, w. */
export type Quat = [number, number, number, number];

export interface Pose {
    pos: Vec3;
    quat: Quat;
}

export type Shape =
    | { kind: 'box'; size: Vec3 }
    | { kind: 'sphere'; radius: number }
    | { kind: 'cylinder'; radius: number; length: number }
    | { kind: 'capsule'; radius: number; length: number }
    | { kind: 'plane'; size: [number, number] }
    | { kind: 'mesh'; file: string };

export interface Visual {
    shape: Shape;
    /** In the world, with every joint at zero. */
    pose: Pose;
    rgba?: [number, number, number, number];
}

export interface RobotJoint {
    name: string;
    type: string;
    axis?: Vec3;
    lower?: number;
    upper?: number;
}

export interface RobotLink {
    name: string;
    pose: Pose;
    visuals: Visual[];
    /** The joint that carries this link. */
    joint?: RobotJoint;
    children: RobotLink[];
}

export interface RobotDoc {
    format: 'urdf' | 'xacro' | 'sdf' | 'mjcf';
    name: string;
    roots: RobotLink[];
    linkCount: number;
    jointCount: number;
    meshes: string[];
    notes: string[];
}

const MAX_LINKS = 20_000;

/* ───────────────────────── poses ───────────────────────── */

const IDENTITY: Pose = { pos: [0, 0, 0], quat: [0, 0, 0, 1] };

function quatMul(a: Quat, b: Quat): Quat {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
}

function rotate(q: Quat, v: Vec3): Vec3 {
    const [x, y, z, w] = q;
    const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
    return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** `parent` then `local`. */
function compose(parent: Pose, local: Pose): Pose {
    const r = rotate(parent.quat, local.pos);
    return { pos: [parent.pos[0] + r[0], parent.pos[1] + r[1], parent.pos[2] + r[2]], quat: quatMul(parent.quat, local.quat) };
}

/** Fixed-axis roll, pitch, yaw (URDF and SDF), radians. */
function rpyQuat(r: number, p: number, y: number): Quat {
    const cr = Math.cos(r / 2), sr = Math.sin(r / 2), cp = Math.cos(p / 2), sp = Math.sin(p / 2), cy = Math.cos(y / 2), sy = Math.sin(y / 2);
    return [sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy, cr * cp * cy + sr * sp * sy];
}

const axisQuat = (axis: Vec3, angle: number): Quat => {
    const n = Math.hypot(axis[0], axis[1], axis[2]) || 1;
    const s = Math.sin(angle / 2) / n;
    return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};

/** A quaternion taking the z axis (the way a cylinder stands) to `direction`. */
function zTo(direction: Vec3): Quat {
    const n = Math.hypot(direction[0], direction[1], direction[2]);
    if (n === 0) return [0, 0, 0, 1];
    const d: Vec3 = [direction[0] / n, direction[1] / n, direction[2] / n];
    if (d[2] > 0.999999) return [0, 0, 0, 1];
    if (d[2] < -0.999999) return [1, 0, 0, 0];
    return axisQuat([-d[1], d[0], 0], Math.acos(d[2]));
}

/* ───────────────────────── xml helpers ───────────────────────── */

const kids = (el: Element, tag: string): Element[] => Array.from(el.children).filter(c => c.tagName === tag);
const kid = (el: Element, tag: string): Element | undefined => Array.from(el.children).find(c => c.tagName === tag);

const numbers = (s: string | null | undefined, count: number, fallback = 0): number[] => {
    const v = (s ?? '').trim().split(/\s+/).map(Number);
    return Array.from({ length: count }, (_, i) => (Number.isFinite(v[i]) ? v[i] : fallback));
};

function parseXml(bytes: Uint8Array, root: string[]): Element {
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
    if (xml.getElementsByTagName('parsererror').length > 0 || !root.includes(xml.documentElement.tagName)) throw new EmbeddedError('notRobot');
    return xml.documentElement;
}

/* ───────────────────────── xacro expressions ───────────────────────── */

type Props = Map<string, string>;

/** `${a * 2 + pi / 2}`: numbers, properties, + - * / and parentheses. NaN when it is anything else. */
function evalExpression(src: string, props: Props, depth = 0): number {
    let i = 0;
    const ws = () => { while (src[i] === ' ') i++; };
    const primary = (): number => {
        ws();
        if (src[i] === '(') { i++; const v = sum(); ws(); i++; return v; }
        if (src[i] === '-') { i++; return -primary(); }
        if (src[i] === '+') { i++; return primary(); }
        const num = /^\d*\.?\d+(?:[eE][-+]?\d+)?|^\d+\.?/.exec(src.slice(i));
        if (num) { i += num[0].length; return Number(num[0]); }
        const id = /^[A-Za-z_]\w*/.exec(src.slice(i));
        if (!id) return NaN;
        i += id[0].length;
        if (id[0] === 'pi') return Math.PI;
        const value = props.get(id[0]);
        return value === undefined || depth > 8 ? NaN : evalExpression(substitute(value, props, depth + 1), props, depth + 1);
    };
    const product = (): number => {
        let v = primary();
        for (;;) {
            ws();
            if (src[i] === '*') { i++; v *= primary(); } else if (src[i] === '/') { i++; v /= primary(); } else return v;
        }
    };
    const sum = (): number => {
        let v = product();
        for (;;) {
            ws();
            if (src[i] === '+') { i++; v += product(); } else if (src[i] === '-') { i++; v -= product(); } else return v;
        }
    };
    const out = sum();
    ws();
    return i >= src.length ? out : NaN;
}

function substitute(text: string, props: Props, depth = 0): string {
    return text.replace(/\$\{([^}]*)\}/g, (m, expr: string) => {
        const v = evalExpression(expr.trim(), props, depth);
        return Number.isNaN(v) ? m : String(v);
    });
}

/* ───────────────────────── URDF / xacro ───────────────────────── */

function urdfShape(geom: Element | undefined, sub: (s: string | null) => string): Shape | null {
    if (!geom) return null;
    const box = kid(geom, 'box');
    if (box) return { kind: 'box', size: numbers(sub(box.getAttribute('size')), 3, 0.1) as Vec3 };
    const cyl = kid(geom, 'cylinder');
    if (cyl) return { kind: 'cylinder', radius: numbers(sub(cyl.getAttribute('radius')), 1, 0.05)[0], length: numbers(sub(cyl.getAttribute('length')), 1, 0.1)[0] };
    const sph = kid(geom, 'sphere');
    if (sph) return { kind: 'sphere', radius: numbers(sub(sph.getAttribute('radius')), 1, 0.05)[0] };
    const mesh = kid(geom, 'mesh');
    if (mesh) return { kind: 'mesh', file: mesh.getAttribute('filename') ?? '' };
    return null;
}

function urdfPose(el: Element | undefined, sub: (s: string | null) => string): Pose {
    const o = el ? kid(el, 'origin') : undefined;
    if (!o) return IDENTITY;
    const [x, y, z] = numbers(sub(o.getAttribute('xyz')), 3);
    const [r, p, w] = numbers(sub(o.getAttribute('rpy')), 3);
    return { pos: [x, y, z], quat: rpyQuat(r, p, w) };
}

function parseUrdf(bytes: Uint8Array, format: 'urdf' | 'xacro'): RobotDoc {
    const root = parseXml(bytes, ['robot']);
    const props: Props = new Map();
    const inMacro = (el: Element): boolean => {
        for (let p = el.parentElement; p; p = p.parentElement) if (p.tagName === 'xacro:macro') return true;
        return false;
    };
    for (const p of Array.from(root.getElementsByTagName('xacro:property'))) {
        const name = p.getAttribute('name');
        const value = p.getAttribute('value');
        if (name && value !== null && !inMacro(p)) props.set(name, value);
    }
    const sub = (s: string | null): string => substitute(s ?? '', props);
    const materials = new Map<string, [number, number, number, number]>();
    for (const m of kids(root, 'material')) {
        const c = kid(m, 'color');
        if (m.getAttribute('name') && c) materials.set(m.getAttribute('name') as string, numbers(c.getAttribute('rgba'), 4, 1) as [number, number, number, number]);
    }
    const linkEls = Array.from(root.getElementsByTagName('link')).filter(l => !inMacro(l)).slice(0, MAX_LINKS);
    const jointEls = Array.from(root.getElementsByTagName('joint')).filter(j => !inMacro(j));
    const links = new Map<string, RobotLink>();
    const raw = new Map<string, { el: Element }>();
    for (const l of linkEls) {
        const name = sub(l.getAttribute('name'));
        links.set(name, { name, pose: IDENTITY, visuals: [], children: [] });
        raw.set(name, { el: l });
    }
    // joint -> (parent, child, origin)
    const edges: { parent: string; child: string; origin: Pose; joint: RobotJoint }[] = [];
    for (const j of jointEls) {
        const parent = sub(kid(j, 'parent')?.getAttribute('link') ?? null);
        const child = sub(kid(j, 'child')?.getAttribute('link') ?? null);
        const lim = kid(j, 'limit');
        const axis = kid(j, 'axis');
        edges.push({
            parent, child, origin: urdfPose(j, sub),
            joint: {
                name: sub(j.getAttribute('name')), type: j.getAttribute('type') ?? 'fixed',
                axis: axis ? (numbers(sub(axis.getAttribute('xyz')), 3) as Vec3) : undefined,
                lower: lim?.getAttribute('lower') ? Number(sub(lim.getAttribute('lower'))) : undefined,
                upper: lim?.getAttribute('upper') ? Number(sub(lim.getAttribute('upper'))) : undefined,
            },
        });
    }
    const childOf = new Set<string>();
    const byParent = new Map<string, typeof edges>();
    for (const e of edges) {
        if (!links.has(e.parent) || !links.has(e.child)) continue;
        childOf.add(e.child);
        byParent.set(e.parent, [...(byParent.get(e.parent) ?? []), e]);
    }
    const meshes = new Set<string>();
    const place = (name: string, pose: Pose, seen: Set<string>): RobotLink => {
        const link = links.get(name) as RobotLink;
        link.pose = pose;
        seen.add(name);
        for (const v of kids((raw.get(name) as { el: Element }).el, 'visual')) {
            const shape = urdfShape(kid(v, 'geometry'), sub);
            if (!shape) continue;
            if (shape.kind === 'mesh') meshes.add(shape.file);
            const mat = kid(v, 'material');
            const color = mat ? kid(mat, 'color') : undefined;
            link.visuals.push({
                shape, pose: compose(pose, urdfPose(v, sub)),
                rgba: color ? (numbers(color.getAttribute('rgba'), 4, 1) as [number, number, number, number]) : materials.get(mat?.getAttribute('name') ?? ''),
            });
        }
        for (const e of byParent.get(name) ?? []) {
            if (seen.has(e.child)) continue;
            const child = place(e.child, compose(pose, e.origin), seen);
            child.joint = e.joint;
            link.children.push(child);
        }
        return link;
    };
    const seen = new Set<string>();
    const roots = [...links.keys()].filter(n => !childOf.has(n)).map(n => place(n, IDENTITY, seen));
    for (const n of links.keys()) if (!seen.has(n)) roots.push(place(n, IDENTITY, seen));
    const notes: string[] = [];
    if (format === 'xacro') {
        if (root.getElementsByTagName('xacro:macro').length) notes.push('xacroMacros');
        if (!roots.length) notes.push('xacroNoLinks');
    }
    return { format, name: sub(root.getAttribute('name')), roots, linkCount: links.size, jointCount: edges.length, meshes: [...meshes], notes };
}

/* ───────────────────────── SDF ───────────────────────── */

const sdfPose = (el: Element | undefined | null): Pose => {
    const p = el ? kid(el, 'pose') : undefined;
    if (!p) return IDENTITY;
    const [x, y, z, r, pt, yw] = numbers(p.textContent, 6);
    return { pos: [x, y, z], quat: rpyQuat(r, pt, yw) };
};

function sdfShape(geom: Element | undefined): Shape | null {
    if (!geom) return null;
    const box = kid(geom, 'box');
    if (box) return { kind: 'box', size: numbers(kid(box, 'size')?.textContent, 3, 1) as Vec3 };
    const cyl = kid(geom, 'cylinder');
    if (cyl) return { kind: 'cylinder', radius: numbers(kid(cyl, 'radius')?.textContent, 1, 0.5)[0], length: numbers(kid(cyl, 'length')?.textContent, 1, 1)[0] };
    const sph = kid(geom, 'sphere');
    if (sph) return { kind: 'sphere', radius: numbers(kid(sph, 'radius')?.textContent, 1, 0.5)[0] };
    const cap = kid(geom, 'capsule');
    if (cap) return { kind: 'capsule', radius: numbers(kid(cap, 'radius')?.textContent, 1, 0.5)[0], length: numbers(kid(cap, 'length')?.textContent, 1, 1)[0] };
    const plane = kid(geom, 'plane');
    if (plane) { const [x, y] = numbers(kid(plane, 'size')?.textContent, 2, 10); return { kind: 'plane', size: [x, y] }; }
    const mesh = kid(geom, 'mesh');
    if (mesh) return { kind: 'mesh', file: kid(mesh, 'uri')?.textContent?.trim() ?? '' };
    return null;
}

function parseSdf(bytes: Uint8Array): RobotDoc {
    const root = parseXml(bytes, ['sdf']);
    const meshes = new Set<string>();
    const roots: RobotLink[] = [];
    let linkCount = 0, jointCount = 0;
    let name = '';
    const model = (m: Element, parentPose: Pose) => {
        const mpose = compose(parentPose, sdfPose(m));
        const links = new Map<string, RobotLink>();
        for (const l of kids(m, 'link')) {
            const lname = l.getAttribute('name') ?? '';
            const pose = compose(mpose, sdfPose(l));
            const link: RobotLink = { name: lname, pose, visuals: [], children: [] };
            for (const v of kids(l, 'visual')) {
                const shape = sdfShape(kid(v, 'geometry'));
                if (!shape) continue;
                if (shape.kind === 'mesh') meshes.add(shape.file);
                const diffuse = kid(kid(v, 'material') ?? v, 'diffuse')?.textContent;
                link.visuals.push({ shape, pose: compose(pose, sdfPose(v)), rgba: diffuse ? (numbers(diffuse, 4, 1) as [number, number, number, number]) : undefined });
            }
            links.set(lname, link);
            linkCount++;
        }
        const childOf = new Set<string>();
        for (const j of kids(m, 'joint')) {
            jointCount++;
            const parent = links.get(kid(j, 'parent')?.textContent?.trim() ?? '');
            const child = links.get(kid(j, 'child')?.textContent?.trim() ?? '');
            if (!parent || !child || parent === child || childOf.has(child.name)) continue;
            const axis = kid(j, 'axis');
            const lim = axis ? kid(axis, 'limit') : undefined;
            child.joint = {
                name: j.getAttribute('name') ?? '', type: j.getAttribute('type') ?? 'fixed',
                axis: axis ? (numbers(kid(axis, 'xyz')?.textContent, 3) as Vec3) : undefined,
                lower: lim && kid(lim, 'lower') ? Number(kid(lim, 'lower')?.textContent) : undefined,
                upper: lim && kid(lim, 'upper') ? Number(kid(lim, 'upper')?.textContent) : undefined,
            };
            parent.children.push(child);
            childOf.add(child.name);
        }
        for (const [n, l] of links) if (!childOf.has(n)) roots.push(l);
        for (const sub of kids(m, 'model')) model(sub, mpose);
    };
    const world = kid(root, 'world');
    for (const m of kids(world ?? root, 'model')) {
        if (!name) name = m.getAttribute('name') ?? '';
        model(m, IDENTITY);
    }
    if (world) name = world.getAttribute('name') ?? name;
    if (!roots.length) throw new EmbeddedError('noRobot');
    return { format: 'sdf', name, roots, linkCount, jointCount, meshes: [...meshes], notes: [] };
}

/** `.sdf` that is a Simulation Description Format file and not a chemical SDF: an `<sdf` element near the top. */
export const looksLikeSdfModel = (head: Uint8Array): boolean => /<sdf[\s>]/.test(new TextDecoder('latin1').decode(head.subarray(0, 4096)));

/* ───────────────────────── MJCF ───────────────────────── */

function parseMjcf(bytes: Uint8Array): RobotDoc {
    const root = parseXml(bytes, ['mujoco']);
    const degrees = kid(root, 'compiler')?.getAttribute('angle') !== 'radian';
    const meshFiles = new Map<string, string>();
    for (const a of kids(root, 'asset')) for (const m of kids(a, 'mesh')) {
        const file = m.getAttribute('file') ?? m.getAttribute('name') ?? '';
        meshFiles.set(m.getAttribute('name') ?? file, file);
    }
    const meshes = new Set<string>();
    let linkCount = 0, jointCount = 0;
    const orient = (el: Element): Quat => {
        const quat = el.getAttribute('quat');
        if (quat) { const [w, x, y, z] = numbers(quat, 4); return [x, y, z, w]; }
        const aa = el.getAttribute('axisangle');
        if (aa) { const [x, y, z, a] = numbers(aa, 4); return axisQuat([x, y, z], degrees ? (a * Math.PI) / 180 : a); }
        const eu = el.getAttribute('euler');
        if (eu) { const k = degrees ? Math.PI / 180 : 1; const [x, y, z] = numbers(eu, 3); return rpyQuat(x * k, y * k, z * k); }
        return [0, 0, 0, 1];
    };
    const localPose = (el: Element): Pose => ({ pos: numbers(el.getAttribute('pos'), 3) as Vec3, quat: orient(el) });
    const geomVisual = (g: Element, world: Pose): Visual | null => {
        const type = g.getAttribute('type') ?? 'sphere';
        const size = numbers(g.getAttribute('size'), 3, 0.05);
        const ft = g.getAttribute('fromto');
        let pose = compose(world, localPose(g));
        let shape: Shape | null = null;
        if ((type === 'capsule' || type === 'cylinder') && ft) {
            const [x1, y1, z1, x2, y2, z2] = numbers(ft, 6);
            const d: Vec3 = [x2 - x1, y2 - y1, z2 - z1];
            const length = Math.hypot(...d);
            pose = compose(world, { pos: [(x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2], quat: zTo(d) });
            shape = type === 'capsule' ? { kind: 'capsule', radius: size[0], length } : { kind: 'cylinder', radius: size[0], length };
        } else if (type === 'box') shape = { kind: 'box', size: [size[0] * 2, size[1] * 2, size[2] * 2] };
        else if (type === 'capsule') shape = { kind: 'capsule', radius: size[0], length: size[1] * 2 };
        else if (type === 'cylinder') shape = { kind: 'cylinder', radius: size[0], length: size[1] * 2 };
        else if (type === 'plane') shape = { kind: 'plane', size: [size[0] > 0 ? size[0] * 2 : 10, size[1] > 0 ? size[1] * 2 : 10] };
        else if (type === 'mesh') {
            const m = g.getAttribute('mesh') ?? '';
            const file = meshFiles.get(m) ?? m;
            meshes.add(file);
            shape = { kind: 'mesh', file };
        } else shape = { kind: 'sphere', radius: size[0] };
        const rgba = g.getAttribute('rgba');
        return { shape, pose, rgba: rgba ? (numbers(rgba, 4, 1) as [number, number, number, number]) : undefined };
    };
    const body = (el: Element, parent: Pose, into: RobotLink[], depth: number) => {
        if (linkCount > MAX_LINKS || depth > 64) return;
        const pose = compose(parent, localPose(el));
        linkCount++;
        const link: RobotLink = { name: el.getAttribute('name') ?? `body ${linkCount}`, pose, visuals: [], children: [] };
        const joint = [...kids(el, 'joint'), ...kids(el, 'freejoint')][0];
        if (joint) {
            const range = numbers(joint.getAttribute('range'), 2, NaN);
            link.joint = {
                name: joint.getAttribute('name') ?? '', type: joint.tagName === 'freejoint' ? 'free' : joint.getAttribute('type') ?? 'hinge',
                axis: joint.getAttribute('axis') ? (numbers(joint.getAttribute('axis'), 3) as Vec3) : undefined,
                lower: Number.isNaN(range[0]) ? undefined : range[0], upper: Number.isNaN(range[1]) ? undefined : range[1],
            };
        }
        jointCount += kids(el, 'joint').length + kids(el, 'freejoint').length;
        for (const g of kids(el, 'geom')) {
            const v = geomVisual(g, pose);
            if (v) link.visuals.push(v);
        }
        for (const c of kids(el, 'body')) body(c, pose, link.children, depth + 1);
        into.push(link);
    };
    const roots: RobotLink[] = [];
    const wb = kid(root, 'worldbody');
    if (!wb) throw new EmbeddedError('noRobot');
    const worldLink: RobotLink = { name: 'worldbody', pose: IDENTITY, visuals: [], children: [] };
    for (const g of kids(wb, 'geom')) {
        const v = geomVisual(g, IDENTITY);
        if (v) worldLink.visuals.push(v);
    }
    for (const b of kids(wb, 'body')) body(b, IDENTITY, worldLink.children, 0);
    roots.push(worldLink);
    return { format: 'mjcf', name: root.getAttribute('model') ?? '', roots, linkCount, jointCount, meshes: [...meshes], notes: [] };
}

export function parseRobot(bytes: Uint8Array, filename: string): RobotDoc {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    if (ext === 'sdf') return parseSdf(bytes);
    if (ext === 'mjcf') return parseMjcf(bytes);
    return parseUrdf(bytes, ext === 'xacro' ? 'xacro' : 'urdf');
}
