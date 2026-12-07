import type { FolderEntry, FolderReader } from '../../Common/useFolderReader';
import { col, section, type Row } from '../devForensic/model';
import { FolderDataError, type DataDoc } from './model';

// An Agilent MassHunter acquisition (`x.d`, a folder): `AcqData/` holds XML
// that describes the run (Contents.xml, Devices.xml, MSTS.xml time segments,
// sample_info.xml) and binary files for the data. MSScan.bin is the scan
// index: a header and one fixed-size record per scan, its fields in the order
// MSScan.xsd (shipped beside it) lists them, the total ion current among
// them. The spectra themselves are in MSPeak.bin and are not read here. The
// record layout comes from that schema; it is checked against the file's size
// and the scan numbers before any value is believed, and when the check fails
// the run is shown without a chromatogram. A Bruker `.d` (analysis.tdf / .baf)
// and an Agilent ChemStation `.D` are recognised by their files and listed.

const XML_BYTES_MAX = 4 * 1024 * 1024;
const SCAN_FILE_MAX = 64 * 1024 * 1024;
const CHART_POINTS = 1500;

const parseXml = (text: string): Document | null => {
    const doc = new DOMParser().parseFromString(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, 'application/xml');
    return doc.getElementsByTagName('parsererror').length ? null : doc;
};

const readXml = async (reader: FolderReader, path: string, signal: AbortSignal): Promise<Document | null> => {
    const text = await reader.readText(path, { signal, maxBytes: XML_BYTES_MAX }).catch(() => null);
    return text ? parseXml(text) : null;
};

const child = (el: Element | Document, tag: string): string => {
    for (const node of Array.from(el.getElementsByTagName(tag))) {
        const text = node.textContent?.trim();
        if (text) return text;
    }
    return '';
};

const SEPARATION = ['unspecified', 'none', 'gc', 'lc', 'ce'];
const MEASUREMENT = ['unknown', 'infusion', 'chromatographic'];

/** The scan record's fields from MSScan.xsd, in order, as [name, byte width]. */
function recordFields(xsd: Document): { name: string; width: number }[] | null {
    const type = Array.from(xsd.getElementsByTagName('xs:complexType')).find((el) => el.getAttribute('name') === 'ScanRecordType');
    if (!type) return null;
    const widths: Record<string, number> = { 'xs:int': 4, 'xs:double': 8, 'xs:long': 8, 'xs:byte': 1 };
    const complex = new Map<string, { name: string; width: number }[]>();
    for (const t of Array.from(xsd.getElementsByTagName('xs:complexType'))) {
        const name = t.getAttribute('name');
        if (!name || name === 'ScanRecordType') continue;
        const fields: { name: string; width: number }[] = [];
        for (const e of Array.from(t.getElementsByTagName('xs:element'))) {
            const w = widths[e.getAttribute('type') ?? ''];
            if (w) fields.push({ name: e.getAttribute('name') ?? '', width: w });
        }
        complex.set(name, fields);
    }
    const out: { name: string; width: number }[] = [];
    for (const e of Array.from(type.getElementsByTagName('xs:element'))) {
        // The comment block of the schema lists fields the files do not carry; DOM elements inside comments do not exist, so this is only what is live.
        const t = e.getAttribute('type') ?? '';
        const w = widths[t];
        if (w) out.push({ name: e.getAttribute('name') ?? '', width: w });
        else {
            const inner = complex.get(t);
            if (inner) out.push(...inner);
        }
    }
    return out;
}

interface ScanRun { times: number[]; tics: number[]; ms1: number; ms2: number; maxTic: number }

/** The scans of MSScan.bin, or null when the file does not fit the schema's record. */
function readScans(bin: Uint8Array, fields: { name: string; width: number }[], scans: number): ScanRun | null {
    if (scans <= 0) return null;
    const offsets = new Map<string, number>();
    let size = 0;
    for (const f of fields) { if (!offsets.has(f.name)) offsets.set(f.name, size); size += f.width; }
    const header = bin.length - scans * size;
    if (header < 0 || header > 4096) return null;
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const need = ['ScanID', 'ScanTime', 'MSLevel', 'TIC'];
    if (need.some((n) => !offsets.has(n))) return null;
    const at = (i: number, name: string) => header + i * size + (offsets.get(name) ?? 0);
    const times: number[] = []; const tics: number[] = [];
    let ms1 = 0; let ms2 = 0; let maxTic = 0;
    for (let i = 0; i < scans; i += 1) {
        const id = view.getInt32(at(i, 'ScanID'), true);
        const t = view.getFloat64(at(i, 'ScanTime'), true);
        const tic = view.getFloat64(at(i, 'TIC'), true);
        // Checked on every record: a layout that is off by a field fails at once.
        if (id !== i + 1 || !Number.isFinite(t) || !Number.isFinite(tic) || (i > 0 && t < times[i - 1])) return null;
        const level = view.getInt32(at(i, 'MSLevel'), true);
        if (level === 1) ms1 += 1; else if (level >= 2) ms2 += 1;
        times.push(t); tics.push(tic);
        if (tic > maxTic) maxTic = tic;
    }
    return { times, tics, ms1, ms2, maxTic };
}

/** The tallest value in each of `points` equal slices, so peaks survive the thinning. */
function thinMax(xs: number[], ys: number[], points: number): { xs: number[]; ys: number[] } {
    if (xs.length <= points) return { xs, ys };
    const ox: number[] = []; const oy: number[] = [];
    const step = xs.length / points;
    for (let b = 0; b < points; b += 1) {
        const from = Math.floor(b * step); const to = Math.min(xs.length, Math.floor((b + 1) * step));
        let best = from;
        for (let i = from; i < to; i += 1) if (ys[i] > ys[best]) best = i;
        ox.push(xs[best]); oy.push(ys[best]);
    }
    return { xs: ox, ys: oy };
}

const fileRows = (entries: FolderEntry[]): Row[] => entries.map((e) => ({ cells: [e.name, e.isDir ? '' : e.size] }));

export async function openAgilent(reader: FolderReader, signal: AbortSignal): Promise<DataDoc> {
    const root = await reader.list('', signal);
    if (root.length === 0) throw new FolderDataError('empty');
    const acq = root.find((e) => e.isDir && e.name.toLowerCase() === 'acqdata');
    const names = new Set(root.map((e) => e.name.toLowerCase()));
    if (!acq) {
        const bruker = names.has('analysis.tdf') || names.has('analysis.baf') || names.has('analysis.yep');
        const files = section('files', [col('name', { mono: true }), col('size', { num: true })], fileRows(root));
        return {
            format: bruker ? 'bruker' : 'chemstation',
            summary: [],
            sections: [files],
            notes: [bruker ? 'brukerNotRead' : 'chemstationNotRead'],
        };
    }
    const acqFiles = await reader.list(acq.name, signal);
    const read = (name: string) => readXml(reader, `${acq.name}/${name}`, signal);
    const [contents, devices, msts, sample] = await Promise.all([read('Contents.xml'), read('Devices.xml'), read('MSTS.xml'), read('sample_info.xml')]);

    const summary: Array<[string, string]> = [];
    if (contents) {
        const acquired = child(contents, 'AcquiredTime');
        if (acquired) summary.push(['acquired', acquired]);
        const instrument = child(contents, 'InstrumentName');
        if (instrument) summary.push(['instrument', instrument]);
        const sep = Number(child(contents, 'SeparationTechnique'));
        if (child(contents, 'SeparationTechnique')) summary.push(['separation', SEPARATION[sep] ?? String(sep)]);
        const mt = Number(child(contents, 'MeasurementType'));
        if (child(contents, 'MeasurementType')) summary.push(['measurement', MEASUREMENT[mt] ?? String(mt)]);
        const status = child(contents, 'AcqStatus');
        if (status) summary.push(['acqStatus', ['init', 'started', 'complete'][Number(status)] ?? status]);
    }
    const sampleRows: Row[] = [];
    if (sample) {
        for (const f of Array.from(sample.getElementsByTagName('Field'))) {
            const value = child(f, 'Value');
            const name = child(f, 'DisplayName') || child(f, 'Name');
            if (value && name) sampleRows.push({ cells: [name, value] });
        }
        const sampleName = sampleRows.find((r) => r.cells[0] === 'Sample Name');
        if (sampleName) summary.push(['sampleName', String(sampleName.cells[1])]);
    }
    const segmentRows: Row[] = [];
    let scans = 0;
    if (msts) {
        for (const seg of Array.from(msts.getElementsByTagName('TimeSegment'))) {
            const n = Number(child(seg, 'NumOfScans'));
            scans += Number.isFinite(n) ? n : 0;
            segmentRows.push({ cells: [seg.getAttribute('TimeSegmentID') ?? '', Number(child(seg, 'StartTime')), Number(child(seg, 'EndTime')), n] });
        }
        if (scans) summary.push(['scans', String(scans)]);
        if (segmentRows.length) summary.push(['runMinutes', String(Math.max(...segmentRows.map((r) => Number(r.cells[2]))))]);
    }
    const deviceRows: Row[] = devices
        ? Array.from(devices.getElementsByTagName('Device')).map((d) => ({ cells: [child(d, 'Name'), child(d, 'ModelNumber'), child(d, 'SerialNumber')] }))
        : [];
    if (deviceRows[0]) summary.push(['device', [deviceRows[0].cells[0], deviceRows[0].cells[1]].filter(Boolean).join(' ')]);

    // The chromatogram, when MSScan.bin matches the schema's record.
    let chart: DataDoc['chart'];
    const notes: string[] = [];
    const scanFile = acqFiles.find((e) => e.name.toLowerCase() === 'msscan.bin');
    const xsd = scanFile ? await reader.readText(`${acq.name}/MSScan.xsd`, { signal, maxBytes: XML_BYTES_MAX }).catch(() => null) : null;
    const fields = xsd ? (() => { const d = parseXml(xsd); return d ? recordFields(d) : null; })() : null;
    if (scanFile && fields && scans > 0 && scanFile.size <= SCAN_FILE_MAX) {
        const bin = await reader.readBytes(`${acq.name}/${scanFile.name}`, { signal, maxBytes: SCAN_FILE_MAX }).catch(() => null);
        const run = bin ? readScans(bin, fields, scans) : null;
        if (run) {
            const thin = thinMax(run.times, run.tics, CHART_POINTS);
            chart = { id: 'tic', xUnit: 'min', yUnit: '', xs: thin.xs, ys: thin.ys };
            summary.push(['ms1', String(run.ms1)], ['ms2', String(run.ms2)], ['maxTic', run.maxTic.toExponential(3)]);
        } else notes.push('ticNotMatched');
    } else if (scanFile) notes.push('ticNotRead');
    notes.push('spectraNotRead');

    return {
        format: 'agilent',
        summary,
        sections: [
            section('segments', [col('id'), col('start', { num: true }), col('end', { num: true }), col('scans', { num: true })], segmentRows),
            section('devices', [col('name'), col('model'), col('serial', { mono: true })], deviceRows),
            section('sample', [col('key'), col('value')], sampleRows),
            section('acqFiles', [col('name', { mono: true }), col('size', { num: true })], fileRows(acqFiles.filter((e) => !e.isDir))),
            section('files', [col('name', { mono: true }), col('size', { num: true })], fileRows(root)),
        ],
        notes,
        chart,
    };
}
