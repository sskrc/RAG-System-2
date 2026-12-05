import { DccError, emptyDoc, type DccDoc, type TreeNode } from './types';

// Alembic `.abc` in the Ogawa container: the archive's metadata and the
// hierarchy of objects with their schemas (Xform, PolyMesh, Camera ...). The
// file is read with a handful of small range reads (a cache scene is
// gigabytes); the sample data of the geometry is not read.

export interface ByteSource {
    byteLength: number;
    slice(start: number, end: number): Promise<ArrayBuffer>;
}

const FLAG = 1n << 63n;
const MAX_OBJECTS = 1500;
const MAX_GROUP_CHILDREN = 200_000;
const MAX_DATA = 16 * 1024 * 1024;
const PARALLEL = 8;

interface Child { data: boolean; pos: number }

const parseOffset = (v: bigint): Child => ({ data: (v & FLAG) !== 0n, pos: Number(v & (FLAG - 1n)) });

class Ogawa {
    private inFlight = 0;
    private waiting: (() => void)[] = [];
    constructor(private readonly src: ByteSource) {}

    private async read(start: number, size: number): Promise<DataView> {
        if (start < 0 || start + size > this.src.byteLength) throw new DccError('The archive is damaged');
        while (this.inFlight >= PARALLEL) await new Promise<void>((resolve) => this.waiting.push(resolve));
        this.inFlight++;
        try {
            return new DataView(await this.src.slice(start, start + size));
        } finally {
            this.inFlight--;
            this.waiting.shift()?.();
        }
    }

    async group(pos: number): Promise<Child[]> {
        const head = await this.read(pos, Math.min(8 + 8 * 32, this.src.byteLength - pos));
        const count = Number(head.getBigUint64(0, true));
        if (count > MAX_GROUP_CHILDREN) throw new DccError('The archive is damaged');
        const out: Child[] = [];
        const have = Math.min(count, (head.byteLength - 8) / 8);
        for (let i = 0; i < have; i++) out.push(parseOffset(head.getBigUint64(8 + i * 8, true)));
        if (count > have) {
            const rest = await this.read(pos + 8 + have * 8, (count - have) * 8);
            for (let i = 0; i < count - have; i++) out.push(parseOffset(rest.getBigUint64(i * 8, true)));
        }
        return out;
    }

    async data(child: Child): Promise<Uint8Array> {
        if (!child.data || child.pos === 0) return new Uint8Array(0);
        const size = Number((await this.read(child.pos, 8)).getBigUint64(0, true));
        if (size > MAX_DATA) throw new DccError('The archive is damaged');
        if (size === 0) return new Uint8Array(0);
        const body = await this.read(child.pos + 8, size);
        return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    }
}

const utf8 = new TextDecoder('utf-8');

/** The indexed metadata strings: a length byte and the text, repeated (index 0 is the empty one). */
function indexedMetadata(bytes: Uint8Array): string[] {
    const out = [''];
    let p = 0;
    while (p < bytes.length) {
        const n = bytes[p];
        out.push(utf8.decode(bytes.subarray(p + 1, p + 1 + n)));
        p += 1 + n;
    }
    return out;
}

function metadataPairs(meta: string): [string, string][] {
    return meta.split(';').filter(Boolean).map((s) => {
        const cut = s.indexOf('=');
        return cut < 0 ? [s, ''] : [s.slice(0, cut), s.slice(cut + 1)];
    });
}

/** `AbcGeom_PolyMesh_v1` becomes `PolyMesh`. */
const schemaName = (meta: string): string => {
    const m = /(?:^|;)schema=([^;]*)/.exec(meta);
    if (!m) return '';
    return m[1].replace(/^AbcGeom_|^AbcCollection_|^AbcMaterial_/, '').replace(/_v\d+$/, '');
};

interface ObjectHeader { name: string; meta: string }

function objectHeaders(bytes: Uint8Array, meta: string[]): ObjectHeader[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out: ObjectHeader[] = [];
    let p = 0;
    // the headers are followed by a 32 byte hash
    while (p + 4 <= bytes.length - 32) {
        const n = view.getUint32(p, true);
        if (p + 4 + n + 1 > bytes.length) break;
        const name = utf8.decode(bytes.subarray(p + 4, p + 4 + n));
        p += 4 + n;
        const index = bytes[p++];
        let text = meta[index] ?? '';
        if (index === 255) {
            const size = view.getUint32(p, true);
            text = utf8.decode(bytes.subarray(p + 4, p + 4 + size));
            p += 4 + size;
        }
        out.push({ name, meta: text });
    }
    return out;
}

export async function parseAlembic(src: ByteSource): Promise<DccDoc> {
    const head = new Uint8Array(await src.slice(0, Math.min(16, src.byteLength)));
    if (head.length < 16 || new TextDecoder().decode(head.subarray(0, 5)) !== 'Ogawa') throw new DccError('Not an Ogawa archive');
    if (head[5] !== 0xff) throw new DccError('The archive was not closed properly');
    const rootPos = Number(new DataView(head.buffer).getBigUint64(8, true));
    const ogawa = new Ogawa(src);
    const root = await ogawa.group(rootPos);
    if (root.length < 3) throw new DccError('The archive has no objects');
    const [archiveMeta, indexed] = await Promise.all([
        root[3] ? ogawa.data(root[3]) : Promise.resolve(new Uint8Array(0)),
        root[5] ? ogawa.data(root[5]) : Promise.resolve(new Uint8Array(0)),
    ]);
    const meta = indexedMetadata(indexed);

    const doc = emptyDoc('Alembic');
    const archive = metadataPairs(utf8.decode(archiveMeta));
    const find = (key: string) => archive.find(([k]) => k === key)?.[1];
    const version = find('_ai_AlembicVersion');
    if (version) doc.fields.push({ key: 'version', value: version });
    const app = find('_ai_Application');
    if (app) doc.fields.push({ key: 'application', value: app });
    const fps = find('FramesPerTimeUnit');
    if (fps) doc.fields.push({ key: 'fps', value: String(Number.parseFloat(fps)) });
    const date = find('_ai_DateWritten');
    if (date) doc.fields.push({ key: 'date', value: date });
    doc.fields.push({ key: 'size', value: `${(src.byteLength / 1048576).toFixed(1)} MiB` });

    const schemas = new Map<string, number>();
    let count = 0;
    let cut = false;
    const walk = async (pos: number): Promise<TreeNode[]> => {
        const children = await ogawa.group(pos);
        const last = children[children.length - 1];
        if (children.length < 2 || !last?.data) return [];
        const headers = objectHeaders(await ogawa.data(last), meta);
        const nodes: TreeNode[] = [];
        const jobs: Promise<void>[] = [];
        headers.forEach((h, i) => {
            const child = children[i + 1];
            const schema = schemaName(h.meta);
            schemas.set(schema || 'Object', (schemas.get(schema || 'Object') ?? 0) + 1);
            const node: TreeNode = { label: h.name, detail: schema || undefined };
            nodes.push(node);
            if (++count > MAX_OBJECTS) { cut = true; return; }
            if (child && !child.data && child.pos) {
                jobs.push(walk(child.pos).then((sub) => { if (sub.length > 0) node.children = sub; }));
            }
        });
        await Promise.all(jobs);
        return nodes;
    };
    const tree = await walk(root[2].pos);
    doc.fields.push({ key: 'objects', value: String(count) });
    doc.fields.push({
        key: 'schemas',
        value: [...schemas].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', '),
    });
    if (cut) doc.notes.push({ key: 'cutShort' });
    const nodes: TreeNode[] = [{ label: 'ABC', children: tree }];
    if (archive.length > 0) {
        nodes.push({ label: 'metadata', children: archive.map(([k, v]) => ({ label: k, detail: v })) });
    }
    doc.tree = { title: 'alembicObjects', nodes };
    doc.notes.push({ key: 'noShape' });
    return doc;
}
