/**
 * FreeCAD's .FCStd is a zip: Document.xml lists the objects (type, name,
 * label, which other objects each depends on, and the file of its shape) and
 * every shape is a `*.brp` (OpenCASCADE's B-rep text). This reads the object
 * tree and the shapes; meshing the shapes is occt-import-js's job.
 */
import { unzipSync } from 'fflate';

const MAX_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_SHAPES = 64;
const MAX_OBJECTS = 5000;

export interface FcstdNode {
    name: string;
    label: string;
    type: string;
    depth: number;
    hasShape: boolean;
}

export interface FcstdDocument {
    /** The object tree, depth first: an object, then what it is built from. */
    nodes: FcstdNode[];
    /** `*.brp` files, in the order of the objects that own them. */
    shapes: Uint8Array[];
    /** Shapes left out for the limit. */
    skippedShapes: number;
}

export function readFcstd(bytes: Uint8Array): FcstdDocument {
    const files = unzipSync(bytes, {
        filter: (f) => f.originalSize <= MAX_ENTRY_BYTES && (f.name === 'Document.xml' || /\.brp$/i.test(f.name)),
    });
    const xml = files['Document.xml'];
    if (!xml) throw new Error('Document.xml is missing');
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Document.xml is not valid XML');

    const types = new Map<string, string>();
    const order: string[] = [];
    for (const object of Array.from(doc.querySelectorAll('Objects > Object')).slice(0, MAX_OBJECTS)) {
        const name = object.getAttribute('name');
        if (!name) continue;
        types.set(name, object.getAttribute('type') ?? '');
        order.push(name);
    }
    const deps = new Map<string, string[]>();
    for (const entry of Array.from(doc.querySelectorAll('ObjectDeps')).slice(0, MAX_OBJECTS)) {
        const name = entry.getAttribute('Name');
        if (!name) continue;
        deps.set(name, Array.from(entry.querySelectorAll('Dep')).map((d) => d.getAttribute('Name') ?? '').filter((n) => types.has(n)));
    }
    const labels = new Map<string, string>();
    const shapeFiles = new Map<string, string>();
    for (const data of Array.from(doc.querySelectorAll('ObjectData > Object')).slice(0, MAX_OBJECTS)) {
        const name = data.getAttribute('name') ?? '';
        const label = data.querySelector('Property[name="Label"] > String')?.getAttribute('value');
        if (label) labels.set(name, label);
        const shape = data.querySelector('Property[name="Shape"] > Part')?.getAttribute('file');
        if (shape) shapeFiles.set(name, shape);
    }

    const used = new Set(Array.from(deps.values()).flat());
    const roots = order.filter((n) => !used.has(n));
    const nodes: FcstdNode[] = [];
    const shapes: Uint8Array[] = [];
    let skippedShapes = 0;
    const seen = new Set<string>();
    const walk = (name: string, depth: number) => {
        if (seen.has(name) || nodes.length >= MAX_OBJECTS) return;
        seen.add(name);
        const file = shapeFiles.get(name);
        const brp = file ? files[file] : undefined;
        if (brp) {
            if (shapes.length < MAX_SHAPES) shapes.push(brp);
            else skippedShapes++;
        }
        nodes.push({ name, label: labels.get(name) ?? name, type: types.get(name) ?? '', depth, hasShape: Boolean(brp) });
        for (const child of deps.get(name) ?? []) walk(child, depth + 1);
    };
    for (const root of roots.length > 0 ? roots : order) walk(root, 0);
    // A shape the tree does not reach (a document without ObjectData links) is still drawn.
    for (const [name, file] of shapeFiles) {
        if (!seen.has(name) && files[file] && shapes.length < MAX_SHAPES) shapes.push(files[file]);
    }
    return { nodes, shapes, skippedShapes };
}
