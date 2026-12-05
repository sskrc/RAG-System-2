// Reads the picture and the facts a design or CAD file keeps about itself.
// None of these formats is drawn: what the file stores is a preview image of
// the document, and the viewer says so. Each reader finds that image where the
// format keeps it (a property set, a stream, a zip entry, a header offset, an
// XMP packet, or, for the formats whose layout is not published, the first PNG
// in the body) and the facts that sit beside it.

import { unzipSync, type UnzipFileInfo } from 'fflate';
import { isCfb, parseCfb, type CfbFile } from '../cfb/cfbReader';
import { anyImage, dibAt, findPngs, imageAtStart, type FoundImage } from './images';
import { readSummaryInfo } from './propertySet';
import { findXmpPackets, xmpFacts } from './xmp';
import { ThumbError, type Fact, type ThumbDoc } from './types';

const MAX_ENTRY = 32 * 1024 * 1024;
const MAX_STREAM = 16 * 1024 * 1024;
const MAX_LISTED = 40;

type Located = (FoundImage & { source: string }) | null;

const located = (image: FoundImage | null, source: string): Located => (image ? { ...image, source } : null);

const startsWith = (b: Uint8Array, sig: readonly number[]) => sig.every((v, i) => b[i] === v);

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

const isZip = (b: Uint8Array) => b.length > 30 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5);

// ---- zip ---------------------------------------------------------------

interface ZipView {
    names: string[];
    read(name: string): Uint8Array | null;
}

function openZip(bytes: Uint8Array): ZipView {
    const names: string[] = [];
    const sizes = new Map<string, number>();
    try {
        unzipSync(bytes, {
            filter: (f: UnzipFileInfo) => {
                if (names.length < 20000) names.push(f.name);
                sizes.set(f.name, f.originalSize);
                return false;
            },
        });
    } catch {
        throw new ThumbError('unreadable');
    }
    return {
        names,
        read(name) {
            if ((sizes.get(name) ?? Infinity) > MAX_ENTRY) return null;
            try {
                return unzipSync(bytes, { filter: (f: UnzipFileInfo) => f.name === name })[name] ?? null;
            } catch {
                return null;
            }
        },
    };
}

/** The first entry (by pattern order, then archive order) whose name matches and which is a picture. */
function zipImage(zip: ZipView, patterns: readonly RegExp[]): Located {
    for (const pattern of patterns) {
        for (const name of zip.names) {
            if (!pattern.test(name)) continue;
            const data = zip.read(name);
            const image = data && anyImage(data, [0]);
            if (image) return { ...image, source: name };
        }
    }
    return null;
}

const listed = (names: readonly string[]) => names.slice(0, MAX_LISTED);

// ---- OLE ---------------------------------------------------------------

function utf16Lines(b: Uint8Array): string[] {
    const text = new TextDecoder('utf-16le').decode(b.subarray(0, b.length & ~1));
    return (text.match(/[\x20-\x7e぀-鿿]{4,}/g) ?? []).map(s => s.trim()).filter(Boolean);
}

function readOle(bytes: Uint8Array, format: string, ext: string): ThumbDoc {
    let cfb: CfbFile;
    try {
        cfb = parseCfb(bytes);
    } catch {
        throw new ThumbError('unreadable');
    }
    const facts: Fact[] = [];
    let image: Located = null;
    const streams = cfb.entries.filter(e => e.kind === 'stream');
    const summary = streams.find(e => e.name.endsWith('SummaryInformation') && !e.name.endsWith('DocumentSummaryInformation'));
    if (summary) {
        try {
            const info = readSummaryInfo(cfb.read(summary, MAX_STREAM));
            for (const id of ['title', 'subject', 'author', 'keywords', 'comments', 'lastAuthor', 'application'] as const) {
                if (info[id]) facts.push({ id, value: info[id] });
            }
            if (info.created) facts.push({ id: 'created', value: info.created.toISOString() });
            if (info.saved) facts.push({ id: 'saved', value: info.saved.toISOString() });
            image = located(info.thumbnail, 'SummaryInformation (PID 17)');
        } catch {
            // a damaged property set still leaves the other streams to look at
        }
    }
    if (ext === 'rvt' || ext === 'rfa') {
        const preview = streams.find(e => /^RevitPreview/i.test(e.name));
        if (preview && !image) {
            try {
                const found = findPngs(cfb.read(preview, MAX_STREAM), 1)[0];
                image = located(found ?? null, preview.name);
            } catch {
                // fall through to the scan below
            }
        }
        const basic = streams.find(e => /^BasicFileInfo$/i.test(e.name));
        if (basic) {
            try {
                const lines = utf16Lines(cfb.read(basic, MAX_STREAM));
                const format = lines.map(l => /Format:\s*(\d{4})/.exec(l)?.[1]).find(Boolean);
                if (format) facts.push({ id: 'version', value: format });
                if (lines.length) facts.push({ id: 'basicInfo', value: lines.slice(0, 12).join('\n') });
            } catch {
                // the facts are optional
            }
        }
    }
    if (!image) {
        // The layout of the other streams is not published: take the first stream that is, or holds, a PNG or JPEG.
        for (const entry of streams.slice(0, 96)) {
            if (entry.size < 64 || entry.size > MAX_STREAM) continue;
            try {
                const data = cfb.read(entry, MAX_STREAM);
                const found = imageAtStart(data) ?? findPngs(data, 1)[0] ?? null;
                if (found) {
                    image = located(found, entry.path);
                    break;
                }
            } catch {
                // next stream
            }
        }
    }
    return { format, image, facts, entries: listed(streams.map(e => e.path)) };
}

// ---- one reader per format --------------------------------------------

function readScanned(bytes: Uint8Array, format: string, limit: number): ThumbDoc {
    const found = findPngs(bytes, 1, 0, limit)[0] ?? null;
    return { format, image: located(found, 'PNG'), facts: [], entries: [] };
}

const DWG_VERSIONS: Record<string, string> = {
    AC1012: 'R13', AC1014: 'R14', AC1015: 'AutoCAD 2000', AC1018: 'AutoCAD 2004', AC1021: 'AutoCAD 2007',
    AC1024: 'AutoCAD 2010', AC1027: 'AutoCAD 2013', AC1032: 'AutoCAD 2018',
};
const DWG_SENTINEL = [0x1f, 0x25, 0x6d, 0x07, 0xd4, 0x36, 0x28, 0x28, 0x9d, 0x57, 0xca, 0x3f, 0x9d, 0x44, 0x10, 0x2b];

function readDwg(bytes: Uint8Array): ThumbDoc {
    const tag = String.fromCharCode(...bytes.subarray(0, 6));
    if (!/^AC10\d\d$/.test(tag)) throw new ThumbError('notFormat');
    const facts: Fact[] = [{ id: 'version', value: `${tag}${DWG_VERSIONS[tag] ? ` (${DWG_VERSIONS[tag]})` : ''}` }];
    let image: Located = null;
    const at = bytes.length > 0x11 ? u32(bytes, 0x0d) : 0;
    if (at > 0 && at + 21 < bytes.length && DWG_SENTINEL.every((v, i) => bytes[at + i] === v)) {
        const count = Math.min(bytes[at + 20], 8);
        let png: FoundImage | null = null;
        let bmp: FoundImage | null = null;
        for (let i = 0; i < count; i++) {
            const p = at + 21 + i * 9;
            if (p + 9 > bytes.length) break;
            const code = bytes[p];
            const start = u32(bytes, p + 1);
            const size = u32(bytes, p + 5);
            if (size === 0 || start + size > bytes.length) continue;
            const data = bytes.subarray(start, start + size);
            // 1 is the header record; 2 is a BMP (a bare DIB), 3 a WMF, 4 or 6 a PNG (2013 and later): the data says which.
            if (code === 1 || code === 3) continue;
            const found = imageAtStart(data) ?? dibAt(data, 0);
            if (found?.mime === 'image/bmp') bmp = bmp ?? found;
            else png = png ?? found;
        }
        image = located(png ?? bmp, png ? 'DWG header (PNG)' : 'DWG header (BMP)');
    }
    return { format: 'DWG', image, facts, entries: [] };
}

function readSketchUp(bytes: Uint8Array): ThumbDoc {
    if (!startsWith(bytes, [0xff, 0xfe, 0xff, 0x0e])) throw new ThumbError('notFormat');
    const head = new TextDecoder('utf-16le').decode(bytes.subarray(4, 124));
    const version = /\{([\d.]+)\}/.exec(head)?.[1];
    const doc = readScanned(bytes, 'SketchUp', Math.min(bytes.length, 8 * 1024 * 1024));
    if (version) doc.facts.push({ id: 'version', value: version });
    return doc;
}

function readAffinity(bytes: Uint8Array, format: string): ThumbDoc {
    if (!startsWith(bytes, [0x00, 0xff, 0x4b, 0x41])) throw new ThumbError('notFormat');
    return readScanned(bytes, format, Math.min(bytes.length, 8 * 1024 * 1024));
}

const INDD_GUID = [0x06, 0x06, 0xed, 0xf5, 0xd8, 0x1d, 0x46, 0xe5, 0xbd, 0x31, 0xef, 0xe7, 0xfe, 0x74, 0xb7, 0x1d];

function base64Bytes(text: string): Uint8Array | null {
    try {
        const raw = atob(text.replace(/&#x?[0-9A-Fa-f]+;|\s+/g, ''));
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

function readIndesign(bytes: Uint8Array): ThumbDoc {
    if (!startsWith(bytes, INDD_GUID)) throw new ThumbError('notFormat');
    const facts: Fact[] = [];
    let image: Located = null;
    for (const packet of findXmpPackets(bytes, 4)) {
        if (!facts.length) facts.push(...xmpFacts(packet));
        if (image) continue;
        // The document's own thumbnail sits in xmp:Thumbnails; the page thumbnails come after it.
        const block = /<xmp:Thumbnails>([\s\S]*?)<\/xmp:Thumbnails>/.exec(packet)?.[1] ?? packet;
        const m = /<xmpGImg:image>([\s\S]*?)<\/xmpGImg:image>/.exec(block);
        const data = m && base64Bytes(m[1]);
        const found = data && anyImage(data, [0]);
        if (found) image = { ...found, source: 'XMP xmpGImg:image' };
    }
    return { format: 'InDesign', image, facts, entries: [] };
}

function readFigma(bytes: Uint8Array): ThumbDoc {
    if (isZip(bytes)) {
        const zip = openZip(bytes);
        const image = zipImage(zip, [/^thumbnail\.(png|jpe?g)$/i, /thumbnail/i]);
        const facts: Fact[] = [];
        const metaRaw = zip.names.includes('meta.json') ? zip.read('meta.json') : null;
        if (metaRaw) {
            try {
                const meta = JSON.parse(new TextDecoder().decode(metaRaw)) as Record<string, unknown>;
                for (const [key, value] of Object.entries(meta)) {
                    if (facts.length >= 12) break;
                    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
                        facts.push({ id: 'meta', label: key, value: String(value) });
                    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
                        for (const [k2, v2] of Object.entries(value as Record<string, unknown>)) {
                            if (facts.length < 12 && (typeof v2 === 'string' || typeof v2 === 'number' || typeof v2 === 'boolean')) {
                                facts.push({ id: 'meta', label: `${key}.${k2}`, value: String(v2) });
                            }
                        }
                    }
                }
            } catch {
                // meta.json is optional
            }
        }
        return { format: 'Figma', image, facts, entries: listed(zip.names) };
    }
    const magic = new TextDecoder('latin1').decode(bytes.subarray(0, 8));
    if (/^fig-(kiwi|jam)/.test(magic)) {
        // The older single-file form is the canvas itself (a Kiwi-encoded scene): no preview is stored in it.
        const facts: Fact[] = [{ id: 'container', value: magic.replace(/\W+$/, '') }];
        if (bytes.length >= 12) facts.push({ id: 'version', value: String(u32(bytes, 8)) });
        return { format: 'Figma', image: null, facts, entries: [] };
    }
    throw new ThumbError('notFormat');
}

// RIFF (CorelDRAW up to X3, CMX): the picture is a DISP chunk holding a DIB.
function riffDisp(b: Uint8Array, from: number, to: number, depth: number, budget: { n: number }): FoundImage | null {
    let o = from;
    while (o + 8 <= to && budget.n-- > 0) {
        const id = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
        const size = u32(b, o + 4);
        const data = o + 8;
        const end = Math.min(to, data + size);
        if (id === 'DISP') {
            const body = b.subarray(data, end);
            const found = anyImage(body, [4, 0, 8, 12]);
            if (found) return found;
        } else if ((id === 'LIST' || id === 'RIFF') && depth < 4) {
            const found = riffDisp(b, data + 4, end, depth + 1, budget);
            if (found) return found;
        }
        o = data + size + (size & 1);
    }
    return null;
}

function readCorel(bytes: Uint8Array, ext: string): ThumbDoc {
    const format = ext === 'cmx' ? 'Corel Presentation Exchange' : 'CorelDRAW';
    if (isZip(bytes)) {
        const zip = openZip(bytes);
        const image = zipImage(zip, [/(^|\/)thumbnail\.(png|bmp|jpe?g)$/i, /thumbnail|preview/i]);
        return { format, image, facts: [], entries: listed(zip.names) };
    }
    if (bytes.length > 16 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF') {
        const facts: Fact[] = [{ id: 'container', value: `RIFF ${String.fromCharCode(...bytes.subarray(8, 12))}` }];
        const found = riffDisp(bytes, 0, bytes.length, 0, { n: 20000 });
        return { format, image: located(found, 'RIFF DISP'), facts, entries: [] };
    }
    throw new ThumbError('notFormat');
}

function readFusion(bytes: Uint8Array, format: string): ThumbDoc {
    if (!isZip(bytes)) throw new ThumbError('notFormat');
    const zip = openZip(bytes);
    const patterns = [/(^|\/)thumbnail[^/]*\.(png|jpe?g|bmp)$/i, /(thumb|preview)[^/]*\.(png|jpe?g|bmp)$/i];
    let image = zipImage(zip, patterns);
    if (!image) {
        // An .f3z holds .f3d archives, and the thumbnail is inside one of them.
        for (const name of zip.names.filter(n => /\.f3d$/i.test(n)).slice(0, 4)) {
            const inner = zip.read(name);
            if (!inner || !isZip(inner)) continue;
            const found = zipImage(openZip(inner), patterns);
            if (found) {
                image = { ...found, source: `${name}/${found.source}` };
                break;
            }
        }
    }
    return { format, image, facts: [], entries: listed(zip.names) };
}

function readGraffle(bytes: Uint8Array): ThumbDoc {
    if (isZip(bytes)) {
        const zip = openZip(bytes);
        const image = zipImage(zip, [/(^|\/)preview\.(jpe?g|png)$/i, /(^|\/)thumbnail\.(png|jpe?g)$/i, /QuickLook\/.*\.(png|jpe?g)$/i]);
        return { format: 'OmniGraffle', image, facts: [], entries: listed(zip.names) };
    }
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 8));
    if (head.startsWith('bplist') || head.startsWith('<?xml') || head.startsWith('<!DOCT')) {
        return { format: 'OmniGraffle', image: null, facts: [{ id: 'container', value: 'property list' }], entries: [] };
    }
    throw new ThumbError('notFormat');
}

function readFla(bytes: Uint8Array): ThumbDoc {
    if (isCfb(bytes)) return readOle(bytes, 'Flash (FLA)', 'fla');
    if (!isZip(bytes)) throw new ThumbError('notFormat');
    const zip = openZip(bytes);
    const image = zipImage(zip, [/(^|\/)thumbnail[^/]*\.(png|jpe?g)$/i, /(thumb|preview)[^/]*\.(png|jpe?g)$/i]);
    const facts: Fact[] = [];
    const dom = zip.names.includes('DOMDocument.xml') ? zip.read('DOMDocument.xml') : null;
    if (dom) {
        const head = new TextDecoder().decode(dom.subarray(0, 8192));
        const root = /<DOMDocument\b([^>]*)>/.exec(head)?.[1] ?? '';
        for (const key of ['width', 'height', 'frameRate', 'xflVersion']) {
            const v = new RegExp(`\\b${key}="([^"]*)"`).exec(root)?.[1];
            if (v) facts.push({ id: 'meta', label: key, value: v });
        }
    }
    const xmp = zip.names.includes('META-INF/metadata.xml') ? zip.read('META-INF/metadata.xml') : null;
    if (xmp) facts.push(...xmpFacts(new TextDecoder().decode(xmp.subarray(0, 1024 * 1024))));
    return { format: 'Flash (XFL)', image, facts, entries: listed(zip.names) };
}

const OLE_FORMATS: Record<string, string> = {
    max: '3ds Max', pub: 'Publisher', mxd: 'ArcGIS map document',
    ipt: 'Inventor part', iam: 'Inventor assembly', idw: 'Inventor drawing',
    rvt: 'Revit project', rfa: 'Revit family',
    sldprt: 'SOLIDWORKS part', sldasm: 'SOLIDWORKS assembly', slddrw: 'SOLIDWORKS drawing',
};

/** Reads `bytes` (the file, or its first part when `truncated`) as the preview-bearing format `ext` names. */
export function readEmbeddedThumb(bytes: Uint8Array, ext: string, truncated: boolean): ThumbDoc {
    const needsWhole = ext in OLE_FORMATS || ext === 'fla' || ext === 'f3d' || ext === 'f3z' || ext === 'fig' || ext === 'graffle';
    // A container cut short cannot be walked (its directory is at the end): say so rather than failing inside.
    if (truncated && needsWhole) throw new ThumbError('tooLarge');
    return ((): ThumbDoc => {
        switch (ext) {
            case 'dwg': return readDwg(bytes);
            case 'skp': return readSketchUp(bytes);
            case 'afdesign': return readAffinity(bytes, 'Affinity Designer');
            case 'afphoto': return readAffinity(bytes, 'Affinity Photo');
            case 'afpub': return readAffinity(bytes, 'Affinity Publisher');
            case 'indd': return readIndesign(bytes);
            case 'fig': return readFigma(bytes);
            case 'cdr':
            case 'cmx': return readCorel(bytes, ext);
            case 'f3d': return readFusion(bytes, 'Fusion 360 design');
            case 'f3z': return readFusion(bytes, 'Fusion 360 archive');
            case 'graffle': return readGraffle(bytes);
            case 'fla': return readFla(bytes);
            default: {
                const format = OLE_FORMATS[ext];
                if (!format) throw new ThumbError('notFormat');
                if (isCfb(bytes)) return readOle(bytes, format, ext);
                // Newer SOLIDWORKS files are not compound files: their preview is a PNG in the body.
                if (ext.startsWith('sld')) return readScanned(bytes, format, Math.min(bytes.length, 16 * 1024 * 1024));
                throw new ThumbError('notFormat');
            }
        }
    })();
}
