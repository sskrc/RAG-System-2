import type { FolderReader } from '../../Common/useFolderReader';
import { MicroscopyError, type InfoRows, type MicroFile, type MicroSeries } from '../microscopy/types';
import { decodeFitting, jpegSize, num, parseIni, pictureSeries } from './slide';

// A Hamamatsu NanoZoomer VMS slide: `x.vms` is an ini text naming the JPEG
// files beside it. The slide itself is a few JPEGs of hundreds of megabytes
// (a grid of NoJpegColumns x NoJpegRows), which a browser cannot take whole;
// what is read is the map file (the whole slide at low resolution), the macro
// picture of the slide as the scanner saw it, and the size of the main image
// from its JPEG header. The `.opt` file is the scanner's own index into the
// main JPEGs and is not read.

const PICTURE_SIDE = 2048;
const MAP_BYTES_MAX = 64 * 1024 * 1024;
const HEAD_BYTES = 128 * 1024;

export async function openVms(reader: FolderReader, vmsName: string, signal: AbortSignal): Promise<MicroFile> {
    const text = await reader.readText(vmsName, { signal, maxBytes: 1024 * 1024 });
    if (!text) throw new MicroscopyError('NOT_FORMAT', 'the .vms file cannot be read');
    const ini = parseIni(text);
    const spec = ini['Virtual Microscope Specimen'];
    if (!spec || !spec.ImageFile) throw new MicroscopyError('NOT_FORMAT', 'not a Hamamatsu VMS description');

    const info: InfoRows = [];
    const lens = num(spec.SourceLens);
    if (lens > 0) info.push(['Objective', `${lens}x`]);
    const physW = num(spec.PhysicalWidth); const physH = num(spec.PhysicalHeight);
    if (physW > 0 && physH > 0) info.push(['Physical size', `${(physW / 1e6).toFixed(2)} x ${(physH / 1e6).toFixed(2)} mm`]);
    if (spec.Reference) info.push(['Reference', spec.Reference]);
    const columns = num(spec.NoJpegColumns) || 1; const rows = num(spec.NoJpegRows) || 1;
    info.push(['Main image files', `${columns} x ${rows}`]);

    // The main image's size, from the first file's header only.
    const mainHead = await reader.readBytes(spec.ImageFile, { signal, range: { start: 0, end: HEAD_BYTES - 1 } });
    const mainSize = mainHead ? jpegSize(mainHead) : null;
    if (mainSize) {
        info.push(['Tile size', `${mainSize.width} x ${mainSize.height}`]);
        info.push(['Full size', `${mainSize.width * columns} x ${mainSize.height * rows}`]);
        if (physW > 0) info.push(['Microns per pixel', (physW / 1000 / (mainSize.width * columns)).toPrecision(4)]);
    }

    const series: MicroSeries[] = [];
    const add = async (label: string, file: string | undefined, extra: InfoRows) => {
        if (!file) return;
        let bytes: Uint8Array | null;
        try { bytes = await reader.readBytes(file, { signal, maxBytes: MAP_BYTES_MAX }); } catch { return; }
        if (!bytes) return;
        const size = jpegSize(bytes.subarray(0, HEAD_BYTES));
        if (!size) return;
        const k = Math.min(1, PICTURE_SIDE / Math.max(size.width, size.height));
        series.push(pictureSeries(label, Math.round(size.width * k), Math.round(size.height * k), [['Original size', `${size.width} x ${size.height}`], ...extra], () => decodeFitting(bytes, PICTURE_SIDE, size)));
    };
    await add('Map', spec.MapFile, []);
    const macroW = num(spec.PhysicalMacroWidth);
    await add('Macro', spec.MacroImage, macroW > 0 ? [['Physical size', `${(macroW / 1e6).toFixed(1)} x ${(num(spec.PhysicalMacroHeight) / 1e6).toFixed(1)} mm`]] : []);
    if (series.length === 0) throw new MicroscopyError('UNSUPPORTED', 'no map or macro picture to show; the main image is too large to read in the browser');
    return { format: 'Hamamatsu VMS', info, series };
}
