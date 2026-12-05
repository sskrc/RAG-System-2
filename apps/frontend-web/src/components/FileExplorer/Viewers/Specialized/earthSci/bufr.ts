import { type EarthDoc, MAX_ROWS, emptyDoc } from './types';

// BUFR edition 3 and 4: the sections and the descriptor list of every message.
// The values need the WMO master tables (several MB), so they are not decoded:
// the descriptors are named from a short table of the common ones.

export const isBufr = (head: Uint8Array): boolean => head.length >= 8 && head[0] === 0x42 && head[1] === 0x55 && head[2] === 0x46 && head[3] === 0x52;

const be = (b: Uint8Array, o: number, n: number): number => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[o + i]; return v; };
const pad2 = (n: number) => String(n).padStart(2, '0');

const CENTERS: Record<number, string> = { 7: 'NCEP (Washington)', 34: 'JMA (Tokyo)', 74: 'UK Met Office (Exeter)', 78: 'DWD (Offenbach)', 84: 'Meteo-France (Toulouse)', 85: 'Meteo-France (Toulouse)', 98: 'ECMWF', 160: 'NESDIS (Washington)', 161: 'NOAA/OAR' };
const CATEGORY: Record<number, string> = { 0: 'Surface data - land', 1: 'Surface data - sea', 2: 'Vertical soundings (other than satellite)', 3: 'Vertical soundings (satellite)', 4: 'Single level upper-air (other than satellite)', 5: 'Single level upper-air (satellite)', 6: 'Radar data', 7: 'Synoptic features', 8: 'Physical/chemical constituents', 9: 'Dispersal and transport', 10: 'Radiological data', 12: 'Surface (satellite) data', 21: 'Radiances (satellite measured)', 31: 'Oceanographic data', 255: 'Other' };

const DESCRIPTORS: Record<string, string> = {
    '0-01-001': 'WMO block number', '0-01-002': 'WMO station number', '0-01-007': 'Satellite identifier', '0-01-011': 'Ship or mobile land station identifier', '0-01-015': 'Station or site name',
    '0-01-019': 'Long station or site name', '0-01-033': 'Identification of originating centre', '0-01-034': 'Identification of originating sub-centre', '0-02-001': 'Type of station', '0-02-002': 'Type of instrumentation for wind',
    '0-02-019': 'Satellite instruments', '0-04-001': 'Year', '0-04-002': 'Month', '0-04-003': 'Day', '0-04-004': 'Hour', '0-04-005': 'Minute', '0-04-006': 'Second', '0-04-024': 'Time period or displacement',
    '0-05-001': 'Latitude (high accuracy)', '0-05-002': 'Latitude (coarse accuracy)', '0-05-021': 'Bearing or azimuth', '0-05-022': 'Solar azimuth', '0-06-001': 'Longitude (high accuracy)', '0-06-002': 'Longitude (coarse accuracy)',
    '0-07-001': 'Height of station', '0-07-002': 'Height or altitude', '0-07-004': 'Pressure', '0-07-007': 'Height', '0-07-024': 'Satellite zenith angle', '0-07-025': 'Solar zenith angle', '0-07-030': 'Height of station ground above MSL',
    '0-07-031': 'Height of barometer above MSL', '0-07-032': 'Height of sensor above local ground', '0-08-001': 'Vertical sounding significance', '0-08-021': 'Time significance', '0-08-042': 'Extended vertical sounding significance',
    '0-10-004': 'Pressure', '0-10-009': 'Geopotential height', '0-10-051': 'Pressure reduced to mean sea level', '0-10-061': '3-hour pressure change', '0-10-063': 'Characteristic of pressure tendency',
    '0-11-001': 'Wind direction', '0-11-002': 'Wind speed', '0-11-011': 'Wind direction at 10 m', '0-11-012': 'Wind speed at 10 m', '0-11-016': 'Extreme counterclockwise wind direction', '0-11-041': 'Maximum wind gust speed',
    '0-12-001': 'Temperature/air temperature', '0-12-003': 'Dew-point temperature', '0-12-101': 'Temperature/air temperature', '0-12-103': 'Dew-point temperature', '0-12-061': 'Skin temperature', '0-13-003': 'Relative humidity',
    '0-13-011': 'Total precipitation/total water equivalent', '0-13-013': 'Total snow depth', '0-14-031': 'Total sunshine', '0-20-001': 'Horizontal visibility', '0-20-003': 'Present weather', '0-20-010': 'Cloud cover (total)',
    '0-20-011': 'Cloud amount', '0-20-012': 'Cloud type', '0-20-013': 'Height of base of cloud', '0-22-043': 'Sea/water temperature', '0-22-021': 'Height of waves', '0-22-011': 'Period of waves',
    '0-25-061': 'Software identification', '0-31-001': 'Delayed descriptor replication factor', '0-31-002': 'Extended delayed descriptor replication factor', '0-31-011': 'Delayed descriptor and data repetition factor',
    '0-33-007': 'Per cent confidence', '0-33-035': 'Manual/automatic quality control', '0-40-001': 'Surface soil moisture (ms)', '0-12-063': 'Brightness temperature',
    '3-01-001': 'WMO block and station number', '3-01-004': 'Surface station identification', '3-01-011': 'Year, month, day', '3-01-012': 'Hour, minute', '3-01-013': 'Year, month, day, hour, minute, second',
    '3-01-021': 'Latitude/longitude (high accuracy)', '3-01-022': 'Latitude/longitude, height of station', '3-07-080': 'Synoptic reports from land stations (sequence)', '3-09-052': 'Aircraft reports (sequence)',
};

const descriptorText = (f: number, x: number, y: number) => `${f}-${pad2(x)}-${String(y).padStart(3, '0')}`;
const fText = (f: number) => (f === 0 ? 'element' : f === 1 ? 'replication' : f === 2 ? 'operator' : 'sequence');

interface Message {
    offset: number;
    length: number;
    edition: number;
    center: number;
    subCenter: number;
    category: number;
    time: string;
    masterVersion: number;
    subsets: number;
    compressed: boolean;
    observed: boolean;
    descriptors: string[];
    dataBytes: number;
    hasLocal: boolean;
    complete: boolean;
}

function readMessage(b: Uint8Array, p: number): Message | null {
    const ed = b[p + 7];
    if (ed < 2 || ed > 4) return null;
    const length = be(b, p + 4, 3);
    if (length < 20) return null;
    const stop = Math.min(b.length, p + length);
    let q = p + 8;
    const len1 = be(b, q, 3);
    if (q + len1 > stop || len1 < 17) return null;
    let center: number; let subCenter: number; let category: number; let masterVersion: number; let time: string; let flags: number;
    if (ed >= 4) {
        center = be(b, q + 4, 2); subCenter = be(b, q + 6, 2); flags = b[q + 9]; category = b[q + 10]; masterVersion = b[q + 13];
        time = `${be(b, q + 15, 2)}-${pad2(b[q + 17])}-${pad2(b[q + 18])} ${pad2(b[q + 19])}:${pad2(b[q + 20])}:${pad2(b[q + 21])}Z`;
    } else {
        center = b[q + 5]; subCenter = b[q + 4]; flags = b[q + 7]; category = b[q + 8]; masterVersion = b[q + 10];
        const yy = b[q + 12];
        time = `${yy < 70 ? 2000 + yy : 1900 + yy}-${pad2(b[q + 13])}-${pad2(b[q + 14])} ${pad2(b[q + 15])}:${pad2(b[q + 16])}Z`;
    }
    q += len1;
    const hasLocal = (flags & 0x80) !== 0;
    if (hasLocal) q += be(b, q, 3);
    if (q + 7 > stop) return null;
    const len3 = be(b, q, 3);
    const subsets = be(b, q + 4, 2);
    const f3 = b[q + 6];
    const descriptors: string[] = [];
    for (let o = q + 7; o + 2 <= q + len3 && descriptors.length < 20000; o += 2) {
        const v = (b[o] << 8) | b[o + 1];
        descriptors.push(descriptorText(v >> 14, (v >> 8) & 63, v & 255));
    }
    q += len3;
    const dataBytes = q + 4 <= stop ? be(b, q, 3) - 4 : 0;
    const complete = p + length <= b.length && b[p + length - 4] === 0x37 && b[p + length - 1] === 0x37;
    return { offset: p, length, edition: ed, center, subCenter, category, time, masterVersion, subsets, compressed: (f3 & 0x40) !== 0, observed: (f3 & 0x80) !== 0, descriptors, dataBytes, hasLocal, complete };
}

export function readBufr(bytes: Uint8Array, truncated: boolean): EarthDoc {
    const doc = emptyDoc('BUFR');
    const messages: Message[] = [];
    let p = 0;
    while (p + 8 <= bytes.length && messages.length < 20000) {
        if (!(bytes[p] === 0x42 && bytes[p + 1] === 0x55 && bytes[p + 2] === 0x46 && bytes[p + 3] === 0x52)) {
            let q = p + 1;
            while (q + 4 <= bytes.length && !(bytes[q] === 0x42 && bytes[q + 1] === 0x55 && bytes[q + 2] === 0x46 && bytes[q + 3] === 0x52)) q++;
            p = q;
            continue;
        }
        const m = readMessage(bytes, p);
        if (!m) { p += 4; continue; }
        messages.push(m);
        p += m.length;
    }
    if (messages.length === 0) throw new Error('no BUFR message');
    const first = messages[0];
    doc.label = `BUFR ed.${first.edition}`;
    doc.facts.push({ label: 'messages', value: String(messages.length) });
    doc.facts.push({ label: 'center', value: CENTERS[first.center] ?? String(first.center) });
    doc.facts.push({ label: 'dataCategory', value: CATEGORY[first.category] ?? String(first.category) });
    doc.facts.push({ label: 'referenceTime', value: first.time });
    doc.facts.push({ label: 'subsets', value: String(first.subsets) });
    doc.facts.push({ label: 'compressed', value: first.compressed ? 'yes' : 'no' });
    doc.facts.push({ label: 'masterTable', value: String(first.masterVersion) });
    if (truncated) doc.notes.push('partial');
    doc.notes.push('bufrNoValues');
    const rows = messages.map((m, i) => [String(i + 1), String(m.edition), CENTERS[m.center] ?? String(m.center), CATEGORY[m.category] ?? String(m.category), m.time, String(m.subsets), m.compressed ? 'yes' : 'no', String(m.descriptors.length), String(m.length), m.complete ? '' : '!']);
    doc.tables.push({ title: 'bufrMessages', headers: ['no', 'edition', 'center', 'dataCategory', 'refTime', 'subsets', 'compressed', 'descriptors', 'bytes', 'damaged'], rows: rows.slice(0, MAX_ROWS), total: rows.length });
    const drows = first.descriptors.map((d, i) => {
        const [f, x, y] = d.split('-').map(Number);
        return [String(i + 1), d, fText(f), DESCRIPTORS[d] ?? (f === 1 ? `repeat ${x} descriptors ${y === 0 ? '(delayed)' : `${y} times`}` : f === 2 ? `operator ${x} (${y})` : '')];
    });
    doc.tables.push({ title: 'descriptors', headers: ['no', 'descriptor', 'kind', 'name'], rows: drows.slice(0, MAX_ROWS), total: drows.length });
    doc.raw = doc.facts.map(f => `${f.label}: ${f.value}`).join('\n');
    return doc;
}
