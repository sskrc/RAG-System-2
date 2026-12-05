// Godot: the text scene / resource formats (.tscn .tres), the project file
// (.godot / project.godot), the binary scene header (.scn) and the pack
// (.pck: the list of files inside).
// https://docs.godotengine.org/en/stable/contributing/development/file_formats/tscn.html

import { cstr, fail, hasMagic, view, type Io } from './binary';
import { kv, table, type Report, type Section, type TreeNode } from './report';

interface Tag { name: string; attrs: Map<string, string> }

/** `[node name="A" type="B" parent="."]` -> tag name and attributes (quotes removed). */
function parseTag(line: string): Tag | null {
    const m = /^\[(\w+)\s*(.*)\]\s*$/.exec(line);
    if (!m) return null;
    const attrs = new Map<string, string>();
    const re = /([\w:]+)=("(?:[^"\\]|\\.)*"|[^\s\]]+)/g;
    let a: RegExpExecArray | null;
    while ((a = re.exec(m[2]))) {
        const v = a[2];
        attrs.set(a[1], v.startsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v);
    }
    return { name: m[1], attrs };
}

interface Block { tag: Tag; props: [string, string][] }

/** Sections of a scene file; a property whose value spans lines (an array, a dictionary) is joined until its brackets balance. */
function blocksOf(text: string): Block[] {
    const blocks: Block[] = [];
    let cur: Block | null = null;
    let pending: { key: string; value: string; depth: number } | null = null;
    const depthOf = (s: string) => {
        let d = 0;
        let inStr = false;
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (c === '"' && s[i - 1] !== '\\') inStr = !inStr;
            else if (!inStr) { if (c === '[' || c === '{' || c === '(') d++; else if (c === ']' || c === '}' || c === ')') d--; }
        }
        return d;
    };
    for (const raw of text.split(/\r\n|\r|\n/)) {
        if (pending) {
            pending.value += ' ' + raw.trim();
            pending.depth += depthOf(raw);
            if (pending.depth <= 0) { cur?.props.push([pending.key, pending.value]); pending = null; }
            continue;
        }
        const line = raw.trim();
        if (!line || line.startsWith(';')) continue;
        if (line.startsWith('[') && /^\[\w+/.test(line)) {
            const tag = parseTag(line);
            if (tag) { cur = { tag, props: [] }; blocks.push(cur); continue; }
        }
        const eq = line.indexOf('=');
        if (eq > 0 && cur) {
            const key = line.slice(0, eq).trim();
            const value = line.slice(eq + 1).trim();
            const depth = depthOf(value);
            if (depth > 0) pending = { key, value, depth };
            else cur.props.push([key, value]);
        }
    }
    return blocks;
}

interface SceneNode { name: string; type: string; instance: string; props: [string, string][]; children: SceneNode[] }

/** A .tscn as a tree: parent="." is a child of the root, parent="A/B" is under that path. */
function sceneTree(blocks: Block[]): { root: SceneNode | null; count: number } {
    const byPath = new Map<string, SceneNode>();
    let root: SceneNode | null = null;
    let count = 0;
    for (const b of blocks) {
        if (b.tag.name !== 'node') continue;
        count++;
        const name = b.tag.attrs.get('name') ?? '?';
        const parent = b.tag.attrs.get('parent');
        const inst = b.tag.attrs.get('instance') ?? '';
        const node: SceneNode = { name, type: b.tag.attrs.get('type') ?? (inst ? 'instance' : ''), instance: inst, props: b.props, children: [] };
        if (parent === undefined) { root = node; byPath.set('.', node); continue; }
        const owner = byPath.get(parent);
        if (!owner) continue;
        owner.children.push(node);
        byPath.set(parent === '.' ? name : `${parent}/${name}`, node);
    }
    return { root, count };
}

const CHILD_LIMIT = 400;

/** A scene node as a tree node: its class, then its properties and child nodes. */
function treeOf(n: SceneNode, counter: { left: number }): TreeNode {
    const props: TreeNode[] = n.props.slice(0, 30).map(([k, v]) => ({ label: k, value: v.length > 200 ? v.slice(0, 200) + '...' : v }));
    if (n.instance) props.unshift({ label: 'instance', value: n.instance });
    const kids: TreeNode[] = [];
    for (const c of n.children) { if (counter.left-- <= 0) break; kids.push(treeOf(c, counter)); }
    const children = [...props, ...kids].slice(0, CHILD_LIMIT * 2);
    return { label: n.name, tag: n.type, children: children.length ? children : undefined };
}

/** `.tscn` / `.tres`: header, node tree, resources and connections. */
export function parseGodotScene(text: string): Report {
    const blocks = blocksOf(text);
    const head = blocks.find((b) => b.tag.name === 'gd_scene' || b.tag.name === 'gd_resource');
    if (!head) fail('not a Godot scene or resource: no [gd_scene] / [gd_resource] header');
    const isScene = head!.tag.name === 'gd_scene';
    const { root, count } = sceneTree(blocks);
    const ext = blocks.filter((b) => b.tag.name === 'ext_resource');
    const sub = blocks.filter((b) => b.tag.name === 'sub_resource');
    const conn = blocks.filter((b) => b.tag.name === 'connection');
    const sections: Section[] = [];
    sections.push(kv(undefined, [
        ['type', head!.tag.name],
        ['format', head!.tag.attrs.get('format')],
        ['load_steps', head!.tag.attrs.get('load_steps')],
        ['uid', head!.tag.attrs.get('uid')],
        ['script_class', head!.tag.attrs.get('script_class')],
        ['nodes', isScene ? count : undefined],
    ]));
    if (ext.length) {
        sections.push(table('ext_resource', ['id', 'type', 'path', 'uid'],
            ext.map((b) => [b.tag.attrs.get('id') ?? '', b.tag.attrs.get('type') ?? '', b.tag.attrs.get('path') ?? '', b.tag.attrs.get('uid') ?? ''])));
    }
    if (sub.length) {
        sections.push(table('sub_resource', ['id', 'type', 'properties'],
            sub.map((b) => [b.tag.attrs.get('id') ?? '', b.tag.attrs.get('type') ?? '', b.props.map(([k, v]) => `${k} = ${v}`).join('\n')])));
    }
    const res = blocks.find((b) => b.tag.name === 'resource');
    if (res) sections.push(table('[resource]', ['property', 'value'], res.props));
    if (conn.length) {
        sections.push(table('connection', ['signal', 'from', 'to', 'method'],
            conn.map((b) => [b.tag.attrs.get('signal') ?? '', b.tag.attrs.get('from') ?? '', b.tag.attrs.get('to') ?? '', b.tag.attrs.get('method') ?? ''])));
    }
    if (root) sections.splice(1, 0, { kind: 'tree', title: 'nodes', root: treeOf(root, { left: 5000 }) });
    const summary = isScene ? `${count} nodes / ${ext.length} ext / ${sub.length} sub` : `${head!.tag.attrs.get('type') ?? 'Resource'} / ${ext.length} ext / ${sub.length} sub`;
    return { summary, sections, source: text };
}

/** `project.godot`: `[section]` and `key=value` lines, shown as one table per section. */
export function parseGodotProject(text: string): Report {
    const sections: Section[] = [];
    let title = '';
    let rows: [string, string][] = [];
    let keys = 0;
    const flush = () => { if (rows.length) sections.push(kv(title || undefined, rows)); rows = []; };
    for (const raw of text.split(/\r\n|\r|\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith(';')) continue;
        const sec = /^\[(.+)\]$/.exec(line);
        if (sec) { flush(); title = sec[1]; continue; }
        const eq = line.indexOf('=');
        if (eq > 0) { rows.push([line.slice(0, eq).trim(), line.slice(eq + 1).trim()]); keys++; }
    }
    flush();
    if (!keys) fail('no project settings found');
    const name = /^config\/name="(.*)"$/m.exec(text)?.[1];
    return { summary: `${name ?? 'project.godot'} / ${keys} settings`, sections, source: text };
}

/** Headers of the binary resource (.scn / .res): the magic, the Godot version, the root class. */
export function parseGodotBinary(b: Uint8Array): Report {
    const compressed = hasMagic(b, 'RSCC');
    if (!compressed && !hasMagic(b, 'RSRC')) fail('not a Godot binary resource (no RSRC / RSCC)');
    if (compressed) {
        return { summary: 'RSCC', sections: [kv(undefined, [['magic', 'RSCC'], ['compressed', 'yes']])] };
    }
    const v = view(b);
    if (b.length < 28) fail('truncated header');
    const be = v.getUint32(4, true) !== 0;
    const u = (o: number) => v.getUint32(o, true);
    const len = u(24);
    return {
        summary: `RSRC / Godot ${u(12)}.${u(16)}`,
        sections: [kv(undefined, [
            ['magic', 'RSRC'], ['big endian', be ? 'yes' : 'no'], ['64-bit reals', u(8) ? 'yes' : 'no'],
            ['Godot', `${u(12)}.${u(16)}`], ['format', u(20)], ['resource type', cstr(b, 28, Math.min(len, 128))],
        ])],
    };
}

export interface PackEntry { path: string; offset: number; size: number }
export interface GodotPack { version: number; godot: string; files: PackEntry[]; encrypted: boolean }

const MAX_FILES = 200_000;

/** `.pck`: header and file table (formats 0 to 3). */
export async function parseGodotPack(io: Io): Promise<GodotPack> {
    const head = await io.read(0, 4096);
    if (!hasMagic(head, 'GDPC')) fail('not a Godot pack (no GDPC)');
    const hv = view(head);
    const version = hv.getUint32(4, true);
    const godot = `${hv.getUint32(8, true)}.${hv.getUint32(12, true)}.${hv.getUint32(16, true)}`;
    let p = 20;
    let flags = 0;
    let fileBase = 0;
    let dirAt = -1;
    if (version >= 2) {
        flags = hv.getUint32(p, true); p += 4;
        fileBase = Number(hv.getBigUint64(p, true)); p += 8;
        if (version >= 3) { dirAt = Number(hv.getBigUint64(p, true)); p += 8; }
    }
    if (version <= 2) p += 64; // 16 reserved u32
    if (version < 0 || version > 3) fail(`unsupported pack format ${version}`);
    const encrypted = (flags & 1) !== 0;
    if (encrypted) return { version, godot, files: [], encrypted };
    if (dirAt >= 0) p = dirAt;
    // The directory is read in pieces; an entry is at most 4 + path + 36 bytes.
    let buf = await io.read(p, p + (1 << 20));
    let at = 0;
    const rd = () => view(buf);
    const need = async (n: number) => {
        if (at + n <= buf.length) return;
        const more = await io.read(p + at, p + at + Math.max(n, 1 << 20));
        buf = more; p += at; at = 0;
        if (more.length < n) fail('truncated pack directory');
    };
    await need(4);
    const count = Math.min(rd().getUint32(at, true), MAX_FILES);
    at += 4;
    const files: PackEntry[] = [];
    for (let i = 0; i < count; i++) {
        await need(4);
        const sl = rd().getUint32(at, true);
        if (sl > 4096) fail('bad path length in pack directory');
        await need(4 + sl + 32 + (version >= 2 ? 4 : 0));
        const path = cstr(buf, at + 4, sl).replace(/^res:\/\//, '');
        at += 4 + sl;
        const offset = Number(rd().getBigUint64(at, true)) + fileBase;
        const size = Number(rd().getBigUint64(at + 8, true));
        at += 16 + 16; // + md5
        if (version >= 2) at += 4;
        files.push({ path, offset, size });
    }
    return { version, godot, files, encrypted };
}

export const godotPackHeader = (p: GodotPack): [string, string][] =>
    [['pack format', String(p.version)], ['Godot', p.godot], ['files', String(p.files.length)], ['encrypted directory', p.encrypted ? 'yes' : 'no']];

