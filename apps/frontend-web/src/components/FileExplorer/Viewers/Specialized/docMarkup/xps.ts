import { strFromU8, unzipSync } from 'fflate';
import { kids, kidsNamed, parseXml } from './xml';

// XPS and OpenXPS (.xps, .oxps): a zip of FixedPage XAML. The pages are read
// into a small scene (paths, glyph runs, pictures) that the viewer draws as
// SVG. Fonts are not read: text uses a close generic family, placed by the
// advance widths the page gives. Gradients take their first colour; a picture
// brush's crop (Viewbox) and tiling are ignored.

interface XpsPaint {
    colour: string;
    opacity: number;
}

export type XpsNode =
    | { k: 'g'; transform?: string; clip?: string; opacity?: number; children: XpsNode[] }
    | {
          k: 'path';
          d: string;
          rule?: 'evenodd';
          fill?: XpsPaint;
          stroke?: XpsPaint;
          strokeWidth?: number;
          transform?: string;
          clip?: string;
          opacity?: number;
          image?: { href: string; x: number; y: number; w: number; h: number };
      }
    | {
          k: 'text';
          x: number;
          y: number;
          xs?: number[];
          size: number;
          family: string;
          bold: boolean;
          italic: boolean;
          fill?: XpsPaint;
          content: string;
          transform?: string;
          clip?: string;
          opacity?: number;
      };

export interface XpsPage {
    width: number;
    height: number;
    nodes: XpsNode[];
}

export interface XpsDocument {
    pageCount: number;
    page: (index: number) => XpsPage;
}

const MAX_PART = 48 * 1024 * 1024;
const MAX_NODES = 60000;
const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

const norm = (p: string): string => p.replace(/^\/+/, '').toLowerCase();

/** A part name resolved against the part that refers to it. */
function resolve(base: string, target: string): string {
    const t = target.split('#')[0].split('?')[0];
    const joined = t.startsWith('/') ? t : `${base.slice(0, base.lastIndexOf('/') + 1)}${t}`;
    const out: string[] = [];
    for (const seg of joined.split('/')) {
        if (seg === '..') out.pop();
        else if (seg && seg !== '.') out.push(seg);
    }
    return out.join('/').toLowerCase();
}

function toDataUrl(mime: string, bytes: Uint8Array): string {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${mime};base64,${btoa(bin)}`;
}

const toHex = (v: number): string => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
const gamma = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** `#RRGGBB`, `#AARRGGBB` and scRGB `sc#a,r,g,b`. */
function paint(value: string | null | undefined): XpsPaint | undefined {
    if (!value) return undefined;
    const v = value.trim();
    if (v.startsWith('sc#')) {
        const n = v.slice(3).split(',').map(Number);
        if (n.some(Number.isNaN)) return undefined;
        const [a, r, g, b] = n.length === 4 ? n : [1, n[0], n[1], n[2]];
        return { colour: `#${toHex(gamma(r))}${toHex(gamma(g))}${toHex(gamma(b))}`, opacity: a };
    }
    const m = /^#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})$/.exec(v);
    if (!m) return undefined;
    const hex = m[1];
    return hex.length === 8 ? { colour: `#${hex.slice(2)}`, opacity: parseInt(hex.slice(0, 2), 16) / 255 } : { colour: `#${hex}`, opacity: 1 };
}

/** XPS path mini-language to SVG path data (the commands match; `F0`/`F1` set the fill rule). */
function geometry(data: string): { d: string; rule?: 'evenodd' } {
    const m = /^\s*F\s*([01])\s*/.exec(data);
    return { d: (m ? data.slice(m[0].length) : data).trim(), rule: m?.[1] === '0' ? 'evenodd' : undefined };
}

const matrix = (m: string | null | undefined): string | undefined => {
    if (!m) return undefined;
    const n = m.split(/[\s,]+/).map(Number);
    return n.length === 6 && n.every(Number.isFinite) ? `matrix(${n.join(' ')})` : undefined;
};

const local = (el: Element, prop: string, child: string): Element | undefined => {
    const holder = kids(el).find((c) => c.localName === `${el.localName}.${prop}`);
    return holder ? kids(holder).find((c) => c.localName === child) : undefined;
};

function fontFamily(uri: string): string {
    const name = uri.split('/').pop() ?? '';
    if (/mono|courier|consol|menlo/i.test(name)) return 'monospace';
    if (/times|serif|georgia|garamond|mincho|song|batang/i.test(name) && !/sans/i.test(name)) return 'serif';
    return 'sans-serif';
}

/** Glyph x positions from the run's Indices (advances in 1/100 em), when every glyph states one. */
function glyphXs(indices: string | null, text: string, origin: number, em: number): number[] | undefined {
    if (!indices) return undefined;
    const chars = [...text].length;
    const entries = indices.split(';');
    if (entries.length !== chars) return undefined;
    const xs: number[] = [];
    let x = origin;
    for (const e of entries) {
        const adv = /^(?:\([^)]*\))?\d*,\s*(-?[\d.]+)/.exec(e.trim());
        if (!adv) return undefined;
        xs.push(x);
        x += (Number(adv[1]) / 100) * em;
    }
    return xs;
}

export function readXps(bytes: Uint8Array): XpsDocument {
    const entries = unzipSync(bytes, { filter: (f) => !/\.(?:odttf|ttf|otf|ttc)$/i.test(f.name) && f.originalSize < MAX_PART });
    const files = new Map<string, Uint8Array>();
    for (const [name, data] of Object.entries(entries)) files.set(norm(name), data);
    const xml = (key: string): Element | null => {
        const data = files.get(key);
        return data ? parseXml(strFromU8(data)).documentElement : null;
    };

    // The start part: the package's fixed-representation relationship, else any sequence.
    const rels = xml('_rels/.rels');
    const startRel = rels && kidsNamed(rels, 'Relationship').find((r) => /fixedrepresentation$/i.test(r.getAttribute('Type') ?? ''));
    const start = startRel ? resolve('/', startRel.getAttribute('Target') ?? '') : [...files.keys()].find((k) => k.endsWith('.fdseq'));
    const pages: string[] = [];
    const startRoot = start ? xml(start) : null;
    if (startRoot && start) {
        const docs = startRoot.localName === 'FixedDocumentSequence' ? kidsNamed(startRoot, 'DocumentReference').map((r) => resolve(`/${start}`, r.getAttribute('Source') ?? '')) : [start];
        for (const d of docs) {
            const doc = xml(d);
            if (doc) for (const p of kidsNamed(doc, 'PageContent')) pages.push(resolve(`/${d}`, p.getAttribute('Source') ?? ''));
        }
    }
    if (!pages.length) {
        pages.push(...[...files.keys()].filter((k) => k.endsWith('.fpage')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
    }
    if (!pages.length) throw new Error('format');

    const readPage = (index: number): XpsPage => {
        const key = pages[index];
        const root = xml(key);
        if (!root) throw new Error('format');
        let budget = MAX_NODES;
        const imageHref = (source: string): string | undefined => {
            const part = resolve(`/${key}`, source);
            const data = files.get(part);
            const mime = IMAGE_MIME[part.slice(part.lastIndexOf('.') + 1)];
            return data && mime ? toDataUrl(mime, data) : undefined;
        };
        const brush = (el: Element, prop: string): { paint?: XpsPaint; image?: { href: string; x: number; y: number; w: number; h: number } } => {
            const attr = el.getAttribute(prop);
            if (attr) return { paint: paint(attr) };
            const holder = kids(el).find((c) => c.localName === `${el.localName}.${prop}`);
            const b = holder && kids(holder)[0];
            if (!b) return {};
            if (b.localName === 'SolidColorBrush') return { paint: paint(b.getAttribute('Color')) };
            if (b.localName === 'ImageBrush') {
                const vp = (b.getAttribute('Viewport') ?? '').split(',').map(Number);
                const href = imageHref(b.getAttribute('ImageSource') ?? '');
                return href && vp.length === 4 && vp.every(Number.isFinite) ? { image: { href, x: vp[0], y: vp[1], w: vp[2], h: vp[3] } } : {};
            }
            // Gradients: the first stop.
            const stop = descendantsOf(b).find((s) => s.localName === 'GradientStop');
            return { paint: paint(stop?.getAttribute('Color')) };
        };
        const opacityOf = (el: Element): number | undefined => {
            const o = el.getAttribute('Opacity');
            return o !== null && Number(o) < 1 ? Number(o) : undefined;
        };
        const transformOf = (el: Element): string | undefined =>
            matrix(el.getAttribute('RenderTransform')) ?? matrix(local(el, 'RenderTransform', 'MatrixTransform')?.getAttribute('Matrix'));
        const clipOf = (el: Element): string | undefined => {
            const a = el.getAttribute('Clip');
            if (a) return geometry(a).d;
            const fig = local(el, 'Clip', 'PathGeometry')?.getAttribute('Figures');
            return fig ? geometry(fig).d : undefined;
        };
        const walk = (parent: Element, depth: number): XpsNode[] => {
            const out: XpsNode[] = [];
            for (const el of kids(parent)) {
                if (budget-- <= 0 || depth > 40) break;
                if (el.localName === 'Canvas') {
                    out.push({ k: 'g', transform: transformOf(el), clip: clipOf(el), opacity: opacityOf(el), children: walk(el, depth + 1) });
                } else if (el.localName === 'Path') {
                    const data = el.getAttribute('Data') ?? local(el, 'Data', 'PathGeometry')?.getAttribute('Figures');
                    if (!data) continue;
                    const g = geometry(data);
                    const fill = brush(el, 'Fill');
                    const stroke = brush(el, 'Stroke');
                    out.push({
                        k: 'path', d: g.d, rule: g.rule, fill: fill.paint, stroke: stroke.paint, strokeWidth: Number(el.getAttribute('StrokeThickness') ?? 1),
                        image: fill.image, transform: transformOf(el), clip: clipOf(el), opacity: opacityOf(el),
                    });
                } else if (el.localName === 'Glyphs') {
                    const content = el.getAttribute('UnicodeString') ?? '';
                    if (!content) continue;
                    const em = Number(el.getAttribute('FontRenderingEmSize') ?? 12);
                    const x = Number(el.getAttribute('OriginX') ?? 0);
                    const sim = el.getAttribute('StyleSimulations') ?? '';
                    out.push({
                        k: 'text', x, y: Number(el.getAttribute('OriginY') ?? 0), xs: glyphXs(el.getAttribute('Indices'), content, x, em), size: em,
                        family: fontFamily(el.getAttribute('FontUri') ?? ''), bold: /bold/i.test(sim), italic: /italic/i.test(sim),
                        fill: brush(el, 'Fill').paint, content, transform: transformOf(el), clip: clipOf(el), opacity: opacityOf(el),
                    });
                }
            }
            return out;
        };
        return { width: Number(root.getAttribute('Width')) || 816, height: Number(root.getAttribute('Height')) || 1056, nodes: walk(root, 0) };
    };
    return { pageCount: pages.length, page: readPage };
}

function descendantsOf(el: Element): Element[] {
    return Array.from(el.getElementsByTagName('*'));
}
