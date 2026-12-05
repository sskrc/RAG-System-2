// Fritzing: a sketch (.fzz: a zip with the .fz XML), a part (.fzpz: a zip with
// the .fzp and its SVGs) or a part definition (.fzp). A sketch is drawn per
// view (breadboard, schematic, PCB) with its wires as lines and its parts as
// labelled boxes: the part artwork of Fritzing's own library is not in the
// file. The connections are listed as nets.

import { strFromU8, unzipSync } from 'fflate';
import { CircuitError, makeTable, makeView, type CircuitDoc, type SceneLayer, type SceneView, type Table } from './model';
import { DRAWING } from './palette';

const VIEWS = [['breadboardView', 'breadboard'], ['schematicView', 'schematic'], ['pcbView', 'PCB']] as const;
const MAX_ENTRY_BYTES = 24 * 1024 * 1024;

function parseXml(text: string): Document {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) throw new CircuitError('FORMAT', 'XML');
    return doc;
}

const children = (el: Element, tag: string): Element[] => Array.from(el.children).filter(c => c.tagName === tag);
const textOf = (el: Element | undefined | null, tag: string): string => (el ? children(el, tag)[0]?.textContent?.trim() ?? '' : '');

/** An SVG as markup for `sanitizeSvgMarkup`: without its XML prolog and doctype. */
const svgMarkup = (text: string): string => text.replace(/<\?xml[\s\S]*?\?>/g, '').replace(/<!DOCTYPE[\s\S]*?>/gi, '').trim();

class Union {
    private parent = new Map<string, string>();
    find(a: string): string {
        let r = a;
        while ((this.parent.get(r) ?? r) !== r) r = this.parent.get(r)!;
        this.parent.set(a, r);
        return r;
    }
    join(a: string, b: string): void { this.parent.set(this.find(a), this.find(b)); }
    keys(): string[] { return [...this.parent.keys()]; }
}

function sketchTables(doc: Document, views: SceneView[]): { info: [string, string][]; tables: Table[]; views: SceneView[] } {
    const root = doc.documentElement;
    const instances = Array.from(root.getElementsByTagName('instance')).filter(i => i.parentElement?.tagName === 'instances');
    const layersByView = new Map<string, { wires: SceneLayer; parts: SceneLayer; labels: SceneLayer }>();
    for (const [tag] of VIEWS) {
        layersByView.set(tag, {
            wires: { id: `${tag}-wires`, label: 'wire', color: DRAWING.wire, items: [] },
            parts: { id: `${tag}-parts`, label: 'part', color: DRAWING.part, items: [] },
            labels: { id: `${tag}-labels`, label: 'label', color: DRAWING.text, items: [] },
        });
    }
    const titles = new Map<string, string>();
    const partRows: string[][] = [];
    const unions = new Map<string, { u: Union; connects: number }>();
    for (const [tag] of VIEWS) unions.set(tag, { u: new Union(), connects: 0 });
    const isWire = new Map<string, boolean>();
    // Breadboard strips only join holes: they carry the connection but are not a member of a net.
    const isBoard = new Set<string>();
    for (const inst of instances) {
        const module = inst.getAttribute('moduleIdRef') ?? '';
        const index = inst.getAttribute('modelIndex') ?? '';
        const title = textOf(inst, 'title') || module;
        const wire = module === 'WireModuleID';
        titles.set(index, title);
        isWire.set(index, wire);
        if (/Breadboard/i.test(module)) isBoard.add(index);
        if (!wire) {
            const props = children(inst, 'property').map(p => `${p.getAttribute('name')}=${p.getAttribute('value')}`).join(' ');
            partRows.push([title, module, props]);
        }
        const viewsEl = children(inst, 'views')[0];
        if (!viewsEl) continue;
        for (const [tag] of VIEWS) {
            const v = children(viewsEl, tag)[0];
            const geom = v ? children(v, 'geometry')[0] : undefined;
            if (!v || !geom) continue;
            const L = layersByView.get(tag)!;
            const g = (k: string) => Number(geom.getAttribute(k) ?? 0);
            if (wire) {
                // A wire has geometry in every view but is drawn in one: by its flags (64 breadboard, 128 schematic trace, 4 PCB trace).
                const flags = g('wireFlags');
                if (!(flags & (tag === 'breadboardView' ? 64 : tag === 'schematicView' ? 128 : 4))) continue;
                const x = g('x'), y = g('y');
                L.wires.items.push({ t: 'l', p: [x + g('x1'), y + g('y1'), x + g('x2'), y + g('y2')] });
            } else if (!/Breadboard/i.test(module)) {
                L.parts.items.push({ t: 'r', x: g('x'), y: g('y'), w: 26, h: 26 });
                L.labels.items.push({ t: 's', x: g('x') + 2, y: g('y') + 13, text: title, size: 9 });
            }
            const un = unions.get(tag)!;
            for (const con of children(v, 'connectors').flatMap(c => children(c, 'connector'))) {
                const self = `${index}:${con.getAttribute('connectorId')}`;
                for (const target of children(con, 'connects').flatMap(c => children(c, 'connect'))) {
                    un.u.join(self, `${target.getAttribute('modelIndex')}:${target.getAttribute('connectorId')}`);
                    un.connects += 1;
                }
            }
            if (wire) un.u.join(`${index}:connector0`, `${index}:connector1`);
        }
    }
    const best = [...unions.entries()].sort((a, b) => b[1].connects - a[1].connects)[0];
    const nets = new Map<string, string[]>();
    if (best && best[1].connects > 0) {
        for (const key of best[1].u.keys()) {
            const [idx, con] = key.split(':');
            if (isWire.get(idx) !== false || isBoard.has(idx)) continue;
            const root = best[1].u.find(key);
            const list = nets.get(root);
            const name = `${titles.get(idx) ?? idx}.${con}`;
            if (list) list.push(name); else nets.set(root, [name]);
        }
    }
    const netRows = [...nets.values()].filter(m => m.length >= 2).sort((a, b) => b.length - a.length).map((m, i) => [`N${i + 1}`, String(m.length), m.slice(0, 16).join(', ') + (m.length > 16 ? ' …' : '')]);
    const built = views.slice();
    for (const [tag, label] of VIEWS) {
        const L = layersByView.get(tag)!;
        built.push(makeView(tag, label, false, 'px', [L.parts, L.wires, L.labels]));
    }
    const boards = Array.from(root.getElementsByTagName('board')).map(b => b.getAttribute('title') ?? '').filter(Boolean);
    return {
        info: [['fritzingVersion', (root.getAttribute('fritzingVersion') ?? '').split('.').slice(0, 3).join('.')], ['boards', boards.join(', ')], ['parts', String(partRows.length)], ['wires', String([...isWire.values()].filter(Boolean).length)], ['nets', String(netRows.length)]],
        tables: [
            makeTable('parts', ['name', 'module', 'properties'], partRows),
            makeTable('nets', ['net', 'members', 'connectors'], netRows, [1]),
        ].filter(t => t.total > 0),
        views: built.filter(v => v.layers.length > 0),
    };
}

function partTables(doc: Document): { info: [string, string][]; tables: Table[] } {
    const mod = doc.documentElement;
    const props = Array.from(mod.getElementsByTagName('property')).map(p => [p.getAttribute('name') ?? '', p.textContent?.trim() ?? '']);
    const conns = Array.from(mod.getElementsByTagName('connector')).filter(c => c.parentElement?.tagName === 'connectors').map(c => [c.getAttribute('id') ?? '', c.getAttribute('name') ?? '', textOf(c, 'description')]);
    return {
        info: [
            ['title', textOf(mod, 'title')], ['moduleId', mod.getAttribute('moduleId') ?? ''], ['version', textOf(mod, 'version')], ['author', textOf(mod, 'author')],
            ['description', textOf(mod, 'description').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()], ['tags', Array.from(mod.getElementsByTagName('tag')).map(t => t.textContent?.trim()).filter(Boolean).join(', ')],
            ['connectors', String(conns.length)],
        ],
        tables: [makeTable('properties', ['name', 'value'], props), makeTable('connectors', ['id', 'name', 'description'], conns)].filter(t => t.total > 0),
    };
}

export function parseFritzing(filename: string, bytes: Uint8Array): CircuitDoc {
    const lower = filename.toLowerCase();
    let fz = '', fzp = '';
    const images: { name: string; markup: string }[] = [];
    if (lower.endsWith('.fzp')) fzp = strFromU8(bytes);
    else {
        let files: Record<string, Uint8Array>;
        try {
            files = unzipSync(bytes, { filter: f => f.originalSize <= MAX_ENTRY_BYTES && /\.(fz|fzp|svg)$/i.test(f.name) });
        } catch { throw new CircuitError('ZIP', 'not a zip archive'); }
        for (const [name, data] of Object.entries(files)) {
            if (/\.fz$/i.test(name) && !fz) fz = strFromU8(data);
            else if (/\.fzp$/i.test(name) && !fzp) fzp = strFromU8(data);
            else if (/\.svg$/i.test(name) && images.length < 8) images.push({ name, markup: svgMarkup(strFromU8(data)) });
        }
    }
    if (fz) {
        const s = sketchTables(parseXml(fz), []);
        return {
            format: 'Fritzing sketch', info: s.info, views: s.views, tables: s.tables, images: images.length ? images : undefined,
            text: fz.length > 400_000 ? fz.slice(0, 400_000) : fz, notes: ['PARTART'],
        };
    }
    if (fzp) {
        const p = partTables(parseXml(fzp));
        return { format: 'Fritzing part', info: p.info, views: [], tables: p.tables, images: images.length ? images : undefined, text: fzp.length > 400_000 ? fzp.slice(0, 400_000) : fzp, notes: [] };
    }
    throw new CircuitError('EMPTY', 'no .fz or .fzp inside');
}
