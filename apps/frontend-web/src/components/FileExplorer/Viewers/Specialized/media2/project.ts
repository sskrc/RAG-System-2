import { unzipSync } from 'fflate';
import { kv, table, type Report, type Section, type TreeNode } from '../gameAsset/report';
import { parseXml, type XmlNode } from '../projectTimeline/xml';

// Project and container files that are read for what they hold: After Effects
// (`.aep` is a RIFX chunk tree, `.aepx` its XML), Adobe Director (`.dir` `.dcr`,
// RIFX or the little-endian XFIR), Animate/Flash XFL (`.xfl`, or the zip around
// `DOMDocument.xml`) and DaVinci Resolve's `.drp` (a zip). Each becomes a Report.

const MAX_NODES = 3000;
const MAX_DEPTH = 8;
const MAX_ZIP_ENTRY = 64 * 1024 * 1024;
const MAX_STRINGS = 300;

const latin1 = (b: Uint8Array, s: number, e: number) => String.fromCharCode(...b.subarray(s, e));
const rev = (s: string) => [...s].reverse().join('');

// ------------------------------------------------------------------ RIFX

interface Chunk { tag: string; size: number; at: number; children: Chunk[]; list?: string }

interface RifxTree { little: boolean; kind: string; chunks: Chunk[]; count: number; totalSize: number }

function walkChunks(b: Uint8Array, dv: DataView, little: boolean, start: number, end: number, depth: number, budget: { n: number }): Chunk[] {
    const out: Chunk[] = [];
    let p = start;
    while (p + 8 <= end && budget.n > 0) {
        const raw = latin1(b, p, p + 4);
        const tag = little ? rev(raw) : raw;
        const size = dv.getUint32(p + 4, little);
        const body = p + 8;
        if (body + size > end) break;
        budget.n--;
        const chunk: Chunk = { tag, size, at: body, children: [] };
        if (tag === 'LIST' && size >= 4 && depth < MAX_DEPTH) {
            const lt = latin1(b, body, body + 4);
            chunk.list = little ? rev(lt) : lt;
            chunk.children = walkChunks(b, dv, little, body + 4, body + size, depth + 1, budget);
        }
        out.push(chunk);
        p = body + size + (size & 1);
    }
    return out;
}

function readRifx(b: Uint8Array): RifxTree {
    const head = latin1(b, 0, 4);
    if (head !== 'RIFX' && head !== 'XFIR') throw new Error('not a RIFX file');
    const little = head === 'XFIR';
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const total = dv.getUint32(4, little);
    const kind = latin1(b, 8, 12);
    const end = Math.min(b.length, 8 + total);
    const budget = { n: MAX_NODES };
    const chunks = walkChunks(b, dv, little, 12, end, 0, budget);
    return { little, kind: little ? rev(kind) : kind, chunks, count: MAX_NODES - budget.n, totalSize: total };
}

const printable = (b: Uint8Array, at: number, size: number): string => {
    const s = new TextDecoder('utf-8').decode(b.subarray(at, at + Math.min(size, 200))).replace(/\0+$/, '');
    // eslint-disable-next-line no-control-regex
    return /^[^\u0000-\u0008\u000e-\u001f]*$/.test(s) ? s : '';
};

function chunkNode(b: Uint8Array, c: Chunk): TreeNode {
    const node: TreeNode = { label: c.list ? `LIST ${c.list}` : c.tag, tag: `${c.size} B` };
    if (c.children.length) node.children = c.children.map((k) => chunkNode(b, k));
    else if (c.tag === 'Utf8' || c.tag === 'Fnam') node.value = printable(b, c.at, c.size);
    return node;
}

function collectStrings(b: Uint8Array, chunks: Chunk[], out: string[]) {
    for (const c of chunks) {
        if (out.length >= MAX_STRINGS) return;
        if (c.tag === 'Utf8') {
            const s = printable(b, c.at, c.size);
            if (s) out.push(s);
        }
        collectStrings(b, c.children, out);
    }
}

function chunkTable(chunks: Chunk[]): string[][] {
    const stat = new Map<string, { n: number; bytes: number }>();
    const visit = (list: Chunk[]) => {
        for (const c of list) {
            const key = c.list ? `LIST ${c.list}` : c.tag;
            const s = stat.get(key) ?? { n: 0, bytes: 0 };
            s.n++;
            s.bytes += c.size;
            stat.set(key, s);
            visit(c.children);
        }
    };
    visit(chunks);
    return [...stat].sort((a, c) => c[1].bytes - a[1].bytes).map(([k, v]) => [k, String(v.n), String(v.bytes)]);
}

export type Tr = (key: string) => string;

export function describeRifx(b: Uint8Array, filename: string, tr: Tr): Report {
    const tree = readRifx(b);
    const strings: string[] = [];
    collectStrings(b, tree.chunks, strings);
    const sections: Section[] = [
        kv(tr('info'), [[tr('chunkKind'), tree.kind], [tr('byteOrder'), tree.little ? tr('littleEndian') : tr('bigEndian')], [tr('chunkCount'), tree.count]]),
        { kind: 'tree', title: tr('chunkTree'), root: { label: filename, tag: tree.kind, children: tree.chunks.map((c) => chunkNode(b, c)) } },
        table(tr('chunkStats'), [tr('chunkTag'), tr('chunkCount'), tr('bytes')], chunkTable(tree.chunks)),
    ];
    if (strings.length) sections.splice(1, 0, table(tr('strings'), [tr('text')], strings.map((x) => [x])));
    return { summary: `${tree.kind} · ${tree.count}`, sections };
}

// ------------------------------------------------------------------ XML trees

function xmlNode(n: XmlNode, depth: number, budget: { n: number }): TreeNode {
    const keys = Object.keys(n.attrs);
    const shown = keys.slice(0, 3).map((k) => `${k}=${n.attrs[k].slice(0, 40)}`).join(' ');
    const node: TreeNode = { label: n.name, tag: shown || undefined };
    const text = n.text.trim();
    if (text) node.value = text.slice(0, 120);
    if (depth < MAX_DEPTH) {
        node.children = [];
        for (const c of n.children) {
            if (budget.n <= 0) break;
            budget.n--;
            node.children.push(xmlNode(c, depth + 1, budget));
        }
        node.total = n.children.length;
        if (!node.children.length) delete node.children;
    }
    return node;
}

const countNodes = (n: XmlNode): number => 1 + n.children.reduce((a, c) => a + countNodes(c), 0);

export function describeXmlTree(text: string, tr: Tr): Report {
    const root = parseXml(text);
    const nodes = countNodes(root);
    return {
        summary: `${root.name} · ${nodes}`,
        sections: [
            kv(tr('info'), [[tr('rootElement'), root.name], [tr('nodeCount'), nodes], ...Object.entries(root.attrs).slice(0, 8)]),
            { kind: 'tree', title: tr('xmlTree'), root: xmlNode(root, 0, { n: MAX_NODES }) },
        ],
        source: text,
    };
}

// ------------------------------------------------------------------ XFL and zips

const listZip = (b: Uint8Array): { name: string; size: number }[] => {
    const out: { name: string; size: number }[] = [];
    unzipSync(b, { filter: (f) => { out.push({ name: f.name, size: f.originalSize }); return false; } });
    return out;
};

export function describeZip(b: Uint8Array, tr: Tr): Report {
    const entries = listZip(b);
    const sections: Section[] = [
        kv(tr('info'), [[tr('entryCount'), entries.length]]),
        table(tr('entries'), [tr('name'), tr('bytes')], entries.map((e) => [e.name, String(e.size)])),
    ];
    const inner = entries.find((e) => /(^|\/)DOMDocument\.xml$/.test(e.name)) ?? entries.find((e) => /\.xml$/i.test(e.name) && e.size < MAX_ZIP_ENTRY / 16);
    let source: string | undefined;
    if (inner) {
        const data = unzipSync(b, { filter: (f) => f.name === inner.name && f.originalSize < MAX_ZIP_ENTRY })[inner.name];
        if (data) {
            source = new TextDecoder('utf-8').decode(data);
            try {
                sections.push(...describeXmlTree(source, tr).sections.slice(1));
            } catch {
                // Not XML: the text stays as the source tab.
            }
        }
    }
    return { summary: String(entries.length), sections, source };
}

export const isZip = (b: Uint8Array): boolean => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;
