import { gunzipSync } from 'fflate';
import { Gdi } from './gdi';
import { PAPER } from './palette';
import { isEmf, parseEmf, playEmf } from './emf';
import { isWmf, parseWmf, playWmf } from './wmf';
import { renderCgm } from './cgm';
import { looksLikeCgm } from '../media2/sniff';

export interface MetafileResult {
    format: 'WMF' | 'EMF' | 'CGM';
    canvas: HTMLCanvasElement;
    /** The picture's size in the file's own units. */
    width: number;
    height: number;
    records: number;
    drawn: number;
    description: string;
    placeable: boolean;
    unitsPerInch: number;
    version: number;
    skipped: [string, number][];
    plus: [string, number][];
    plusOnly: boolean;
}

const MAX_SIDE = 1600;
const MAX_UNGZIP = 64 * 1024 * 1024;

const sorted = (m: Map<string, number>): [string, number][] => [...m].sort((a, b) => b[1] - a[1]);

/** The metafile (WMF, EMF, or either gzipped as .emz/.wmz) played onto a canvas. */
export const renderMetafile = (input: Uint8Array): MetafileResult => {
    let bytes = input;
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
    if (bytes.length > MAX_UNGZIP) throw new Error('metafile too large');
    const emf = isEmf(bytes);
    if (!emf && !isWmf(bytes) && looksLikeCgm(bytes)) {
        const c = renderCgm(bytes);
        return {
            format: 'CGM', canvas: c.canvas, width: c.width, height: c.height, records: c.records, drawn: c.drawn,
            description: c.description, placeable: false, unitsPerInch: 0, version: 0,
            skipped: c.skipped, plus: [], plusOnly: false,
        };
    }
    if (!emf && !isWmf(bytes)) throw new Error('not a Windows metafile');
    const file = emf ? parseEmf(bytes) : parseWmf(bytes);
    const [x, y, w, h] = file.frame;
    const k = Math.min(8, MAX_SIDE / Math.max(w, h, 1e-6));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(w * k));
    canvas.height = Math.max(1, Math.ceil(h * k));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const gdi = new Gdi(ctx, { x, y, k });
    let plus = new Map<string, number>();
    if (emf) plus = playEmf(file as ReturnType<typeof parseEmf>, gdi).plus;
    else playWmf(file as ReturnType<typeof parseWmf>, gdi);
    return {
        format: emf ? 'EMF' : 'WMF',
        canvas, width: w, height: h,
        records: file.recordCount,
        drawn: gdi.drawn,
        description: emf ? (file as ReturnType<typeof parseEmf>).description : '',
        placeable: !emf && (file as ReturnType<typeof parseWmf>).placeable,
        unitsPerInch: emf ? 0 : (file as ReturnType<typeof parseWmf>).unitsPerInch,
        version: file.version,
        skipped: sorted(gdi.skipped),
        plus: sorted(plus),
        plusOnly: emf && (file as ReturnType<typeof parseEmf>).plusOnly,
    };
};
