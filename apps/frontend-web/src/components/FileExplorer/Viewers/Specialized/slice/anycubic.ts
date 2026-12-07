import { grayToRaster, type InfoGroup, type Note, type Picture, type SliceModel } from './types';

// Anycubic Photon Workshop files (.pwmo .pwmx .pwms .pwma .pwmb .pmsq .pm3 .pm3m .pm3r .dlp .dl2p .pm3n ...).
// One container for all of them: a file mark ("ANYCUBIC", a version and the address of each table),
// then HEADER, PREVIEW, the layer definitions and the layers' run-length coded images, and, from
// version 516, EXTRA / MACHINE, from 517 SOFTWARE / MODEL, and in 518 a second preview and sub-images.
// The layers are coded in the "pw0" form: one byte per run, the high nibble the grey (0 and 15 take a
// 12-bit run, the others a 4-bit one).

const MARK = 'ANYCUBIC';
const MAX_LAYERS = 200000;
const LAYER_DEF_BYTES = 32;
const SECTION_BYTES = 16;

export const isAnycubic = (b: Uint8Array): boolean => b.length >= 64 && [...MARK].every((c, i) => b[i] === c.charCodeAt(0));

const text = (b: Uint8Array, at: number, len: number): string => {
    let end = at;
    while (end < Math.min(b.length, at + len) && b[end] !== 0) end++;
    return new TextDecoder('utf-8').decode(b.subarray(at, end)).trim();
};

const rgb565 = (b: Uint8Array, at: number, w: number, h: number): Picture | null => {
    if (!w || !h || w * h > 4_000_000 || at + w * h * 2 > b.length) return null;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        const v = b[at + i * 2] | (b[at + i * 2 + 1] << 8);
        const r = (v >> 11) & 31, g = (v >> 5) & 63, bl = v & 31;
        rgba[i * 4] = (r << 3) | (r >> 2);
        rgba[i * 4 + 1] = (g << 2) | (g >> 4);
        rgba[i * 4 + 2] = (bl << 3) | (bl >> 2);
        rgba[i * 4 + 3] = 255;
    }
    return { kind: 'raster', width: w, height: h, rgba };
};

/** One layer's pw0 runs into `gray`; false unless the runs cover exactly the screen. */
const decodePw0 = (data: Uint8Array, gray: Uint8Array): boolean => {
    let pixel = 0;
    for (let i = 0; i < data.length && pixel < gray.length; i++) {
        const head = data[i];
        const code = head >> 4;
        let run = head & 15;
        let color: number;
        if (code === 0 || code === 15) {
            color = code === 0 ? 0 : 255;
            if (++i >= data.length) { run = gray.length - pixel; } else run = (run << 8) | data[i];
        } else color = (code << 4) | code;
        if (run === 0 || pixel + run > gray.length) return false;
        gray.fill(color, pixel, pixel + run);
        pixel += run;
    }
    return pixel === gray.length;
};

const fmtTime = (s: number): string => (s ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : '');

export const parseAnycubic = (b: Uint8Array): SliceModel => {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const u32 = (at: number) => (at + 4 <= b.length ? dv.getUint32(at, true) : 0);
    const f32 = (at: number) => (at + 4 <= b.length ? dv.getFloat32(at, true) : 0);
    const version = u32(12);
    // The address table: 7 entries in every version, then the ones later versions add.
    const addr: Record<string, number> = {
        header: u32(20), software: u32(24), preview: u32(28), layerColor: u32(32), layerDef: u32(36), extra: u32(40), machine: 0, image: 0, model: 0, subLayer: 0, preview2: 0,
    };
    let at = 44;
    if (version >= 516) { addr.machine = u32(at); at += 4; }
    addr.image = u32(at); at += 4;
    if (version >= 517) { addr.model = u32(at); at += 4; }
    if (version >= 518) { addr.subLayer = u32(at); addr.preview2 = u32(at + 4); }

    const notes: Note[] = [];
    const inFile = (a: number, need: number) => a > 0 && a + need <= b.length;

    // HEADER: the 16-byte section head, then floats and counts; later fields exist when the table is long enough.
    const groups: InfoGroup[] = [];
    let resX = 0, resY = 0, aa = 0;
    if (inFile(addr.header, SECTION_BYTES + 80)) {
        const h = addr.header + SECTION_BYTES;
        const len = u32(addr.header + 12);
        aa = u32(h + 40);
        resX = u32(h + 44);
        resY = u32(h + 48);
        const rows: [string, string][] = [
            ['version', String(version)],
            ['resolution', `${resX} × ${resY}`],
            ['pixelSize', `${f32(h).toFixed(2)} µm`],
            ['layerHeight', `${f32(h + 4).toFixed(3)} mm`],
            ['exposure', `${f32(h + 8).toFixed(2)} s`],
            ['waitBeforeCure', `${f32(h + 12).toFixed(2)} s`],
            ['bottomExposure', `${f32(h + 16).toFixed(2)} s (${Math.round(f32(h + 20))})`],
            ['liftHeight', `${f32(h + 24).toFixed(2)} mm`],
            ['liftSpeed', `${f32(h + 28).toFixed(2)} mm/s`],
            ['retractSpeed', `${f32(h + 32).toFixed(2)} mm/s`],
            ['volume', `${f32(h + 36).toFixed(2)} ml`],
            ['antiAlias', aa ? String(aa) : ''],
            ['weight', f32(h + 52) ? `${f32(h + 52).toFixed(2)} g` : ''],
            ['printTime', fmtTime(u32(h + 68))],
        ];
        if (len >= 86) rows.push(['greyLevel', String(dv.getUint16(h + 84, true))]);
        if (len >= 88) rows.push(['blur', String(dv.getUint16(h + 86, true))]);
        groups.push({ title: 'header', rows: rows.filter(([, v]) => v) });
    }

    // EXTRA (516+): the two-stage lift of bottom and normal layers.
    if (version >= 516 && inFile(addr.extra, SECTION_BYTES + 56)) {
        const e = addr.extra + SECTION_BYTES;
        const stage = (o: number, name: string): [string, string] => [name, `${f32(o).toFixed(1)} mm @ ${f32(o + 4).toFixed(1)} / ${f32(o + 8).toFixed(1)} mm/s`];
        groups.push({
            title: 'lift',
            rows: [
                stage(e + 4, 'bottomLift1'), stage(e + 16, 'bottomLift2'),
                stage(e + 32, 'lift1'), stage(e + 44, 'lift2'),
            ],
        });
    }

    // MACHINE (516+): name, the layer image format and the display.
    let imageFormat = '';
    if (version >= 516 && inFile(addr.machine, SECTION_BYTES + 140)) {
        const m = addr.machine + SECTION_BYTES;
        imageFormat = text(b, m + 96, 16);
        groups.push({
            title: 'machine',
            rows: ([
                ['machine', text(b, m, 96)],
                ['imageFormat', imageFormat],
                ['display', `${f32(m + 120).toFixed(2)} × ${f32(m + 124).toFixed(2)} × ${f32(m + 128).toFixed(2)} mm`],
                ['maxVersion', String(u32(m + 132))],
            ] as [string, string][]).filter(([, v]) => v),
        });
    }

    // SOFTWARE (517+): a table without a section head.
    if (version >= 517 && inFile(addr.software, 32 + 4 + 32 + 64 + 32)) {
        const s = addr.software;
        groups.push({
            title: 'software',
            rows: ([
                ['software', text(b, s, 32)],
                ['softwareVersion', text(b, s + 36, 32)],
                ['system', text(b, s + 68, 64)],
                ['opengl', text(b, s + 132, 32)],
            ] as [string, string][]).filter(([, v]) => v),
        });
    }

    // MODEL (517+): the bounding box of what was sliced.
    if (version >= 517 && inFile(addr.model, SECTION_BYTES + 24)) {
        const m = addr.model + SECTION_BYTES;
        const v = (o: number) => f32(m + o).toFixed(1);
        groups.push({ title: 'model', rows: [['bounds', `${v(0)}, ${v(4)}, ${v(8)} → ${v(12)}, ${v(16)}, ${v(20)} mm`]] });
    }

    const previews: { name: string; picture: Picture }[] = [];
    if (inFile(addr.preview, SECTION_BYTES + 12)) {
        const p = addr.preview + SECTION_BYTES;
        const picture = rgb565(b, p + 12, u32(p), u32(p + 8));
        if (picture) previews.push({ name: 'preview', picture });
    }
    if (version >= 518 && inFile(addr.preview2, SECTION_BYTES + 12)) {
        const p = addr.preview2 + SECTION_BYTES;
        const picture = rgb565(b, p + 12, u32(p), u32(p + 8));
        if (picture) previews.push({ name: 'preview2', picture });
    }

    const layerCount = inFile(addr.layerDef, SECTION_BYTES + 4) ? u32(addr.layerDef + SECTION_BYTES) : 0;
    const total = resX * resY;
    const plausible = layerCount > 0 && layerCount <= MAX_LAYERS && resX > 0 && resX < 40000 && resY > 0 && resY < 40000 && total > 0;
    if (!plausible) {
        notes.push({ key: 'headerUnreadable' });
        return { format: `Anycubic v${version}`, groups, layerCount: 0, layer: null, previews, notes };
    }
    if (/^pws/i.test(imageFormat)) {
        notes.push({ key: 'rleUnsupported' });
        return { format: `Anycubic v${version}`, groups, layerCount, layer: null, previews, notes };
    }
    const defsAt = addr.layerDef + SECTION_BYTES + 4;
    const count = Math.min(layerCount, Math.floor((b.length - defsAt) / LAYER_DEF_BYTES));
    if (count < layerCount) notes.push({ key: 'cutShort' });
    const layer = (i: number): Picture | null => {
        if (i < 0 || i >= count) return null;
        const d = defsAt + i * LAYER_DEF_BYTES;
        const from = u32(d), size = u32(d + 4);
        if (from + size > b.length || size === 0) return null;
        const gray = new Uint8Array(total);
        if (!decodePw0(b.subarray(from, from + size), gray)) return null;
        return grayToRaster(gray, resX, resY);
    };
    return { format: `Anycubic v${version}`, groups, layerCount: count, layer, previews, notes };
};
