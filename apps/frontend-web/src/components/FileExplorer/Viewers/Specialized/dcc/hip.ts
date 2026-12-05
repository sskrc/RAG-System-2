import { DccError, MAX_TREE_NODES, emptyDoc, type DccDoc, type TreeNode } from './types';

// Houdini `.hip` / `.hiplc` / `.hipnc`: an archive of small text files named
// by node path (`obj/geo1.init`, `obj/geo1.parm`, `obj/geo1/grid1.def` ...).
// Two containers hold it: a cpio archive (the usual one) and the MIME
// multipart text of an ASCII save. The nodes come from the `.init` files
// (`type = box`), the scene facts from `.variables` and `.start`.

interface Entry { name: string; data: Uint8Array }

const MAX_ENTRIES = 200_000;

const ascii = (b: Uint8Array, from: number, to: number): string => {
    let s = '';
    for (let i = from; i < to && i < b.length; i++) s += String.fromCharCode(b[i]);
    return s;
};

function readCpio(b: Uint8Array): Entry[] {
    const entries: Entry[] = [];
    let p = 0;
    while (p + 76 <= b.length && entries.length < MAX_ENTRIES) {
        if (ascii(b, p, p + 6) !== '070707') throw new DccError('The archive is damaged');
        const nameSize = Number.parseInt(ascii(b, p + 59, p + 65), 8);
        const fileSize = Number.parseInt(ascii(b, p + 65, p + 76), 8);
        if (!Number.isFinite(nameSize) || !Number.isFinite(fileSize)) throw new DccError('The archive is damaged');
        const nameStart = p + 76;
        const dataStart = nameStart + nameSize;
        if (dataStart + fileSize > b.length) throw new DccError('The archive ends early');
        const name = ascii(b, nameStart, nameStart + nameSize - 1);
        if (name === 'TRAILER!!!') break;
        entries.push({ name: name.replace(/^\.\//, ''), data: b.subarray(dataStart, dataStart + fileSize) });
        p = dataStart + fileSize;
    }
    return entries;
}

function readMime(b: Uint8Array): Entry[] {
    const text = new TextDecoder('utf-8').decode(b).replace(/\r\n/g, '\n');
    const boundary = /boundary="([^"]+)"/.exec(text.slice(0, 1000))?.[1];
    if (!boundary) throw new DccError('The MIME boundary is missing');
    const entries: Entry[] = [];
    const encoder = new TextEncoder();
    for (const part of text.split(`--${boundary}`).slice(1)) {
        if (part.startsWith('--')) break;
        const split = part.indexOf('\n\n');
        if (split < 0) continue;
        const name = /filename="([^"]*)"/.exec(part.slice(0, split))?.[1];
        if (!name) continue;
        entries.push({ name, data: encoder.encode(part.slice(split + 2).replace(/\n$/, '')) });
        if (entries.length >= MAX_ENTRIES) break;
    }
    return entries;
}

const textOf = (e: Entry | undefined): string => (e ? new TextDecoder('utf-8').decode(e.data) : '');

/** `set -g NAME = 'value'` lines. */
function variablesOf(text: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const m of text.matchAll(/^set -g (\S+) = '([^']*)'/gm)) out.set(m[1], m[2]);
    return out;
}

export function parseHip(bytes: Uint8Array): DccDoc {
    const mime = ascii(bytes, 0, 12) === 'MIME-Version';
    const entries = mime ? readMime(bytes) : readCpio(bytes);
    if (entries.length === 0) throw new DccError('No files in the archive');
    const byName = new Map(entries.map((e) => [e.name, e]));
    const doc = emptyDoc('Houdini');
    doc.fields.push({ key: 'container', value: mime ? 'MIME text' : 'cpio' });
    const vars = variablesOf(textOf(byName.get('.variables')));
    const version = vars.get('_HIP_SAVEVERSION');
    if (version) doc.fields.push({ key: 'version', value: version });
    const time = vars.get('_HIP_SAVETIME');
    if (time) doc.fields.push({ key: 'date', value: time });
    const platform = vars.get('_HIP_SAVEPLATFORM');
    if (platform) doc.fields.push({ key: 'platform', value: platform });
    const start = textOf(byName.get('.start'));
    const fps = /^fps\s+(\S+)/m.exec(start)?.[1];
    if (fps) doc.fields.push({ key: 'fps', value: fps });
    const range = /^frange\s+(\S+)\s+(\S+)/m.exec(start);
    if (range) doc.fields.push({ key: 'frames', value: `${range[1]} - ${range[2]}` });

    // nodes: the path of each `.init`, its `type`, and the children in the order the `.order` file gives
    const nodes = new Map<string, TreeNode>();
    const root: TreeNode = { label: '/', children: [] };
    nodes.set('', root);
    const ensure = (path: string): TreeNode => {
        const known = nodes.get(path);
        if (known) return known;
        const cut = path.lastIndexOf('/');
        const parent = ensure(cut < 0 ? '' : path.slice(0, cut));
        const node: TreeNode = { label: cut < 0 ? path : path.slice(cut + 1), children: [] };
        (parent.children ??= []).push(node);
        nodes.set(path, node);
        return node;
    };
    let count = 0;
    for (const e of entries) {
        if (!e.name.endsWith('.init') || e.name.startsWith('.')) continue;
        if (++count > MAX_TREE_NODES) { doc.notes.push({ key: 'cutShort' }); break; }
        const node = ensure(e.name.slice(0, -'.init'.length));
        const type = /^type = (\S+)/m.exec(textOf(e))?.[1];
        if (type) node.detail = type;
    }
    for (const [path, node] of nodes) {
        const order = textOf(byName.get(`${path}.order`)).split('\n').slice(1).map((s) => s.trim()).filter(Boolean);
        if (order.length > 0 && node.children) {
            const rank = new Map(order.map((n, i) => [n, i]));
            node.children.sort((a, b) => (rank.get(a.label) ?? 1e9) - (rank.get(b.label) ?? 1e9));
        }
        if (node.children?.length === 0) delete node.children;
    }
    doc.fields.push({ key: 'nodes', value: String(count) });
    doc.fields.push({ key: 'files', value: String(entries.length) });
    doc.tree = { title: 'houdiniNodes', nodes: root.children ?? [] };
    return doc;
}
