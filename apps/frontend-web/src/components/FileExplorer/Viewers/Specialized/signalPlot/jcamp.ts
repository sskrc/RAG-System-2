// JCAMP-DX (.jdx .dx .jcamp): IR / Raman / UV-Vis / NMR / mass spectra.
// Labelled data records, nested link blocks, XYDATA in ASDF form (AFFN, PAC,
// SQZ, DIF, DUP), XYPOINTS, PEAK TABLE and NTUPLES pages.

import { SignalError, fmt, type InfoRow, type Peak, type Series, type SeriesDoc } from './types';

interface Ldr { label: string; value: string }

const norm = (s: string) => s.replace(/[\s\-_/]/g, '').toUpperCase();

function parseLdrs(text: string): Ldr[] {
    const out: Ldr[] = [];
    let cur: Ldr | null = null;
    // Comments ($$ to end of line) go; a record runs until the next "##".
    for (const raw0 of text.split(/\r\n|\r|\n/)) {
        const raw = raw0.trimStart();
        if (raw.startsWith('##')) {
            const eq = raw.indexOf('=');
            if (eq < 0) { cur = null; continue; }
            cur = { label: norm(raw.slice(2, eq)), value: raw.slice(eq + 1) };
            out.push(cur);
        } else if (cur) {
            cur.value += `\n${raw}`;
        }
    }
    for (const l of out) l.value = l.value.split('\n').map(x => { const i = x.indexOf('$$'); return i >= 0 ? x.slice(0, i) : x; }).join('\n').trim();
    return out;
}

/* ─────────────────────── ASDF decoding (X++(Y..Y)) ─────────────────────── */

const SQZ: Record<string, number> = { '@': 0, A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, I: 9, a: -1, b: -2, c: -3, d: -4, e: -5, f: -6, g: -7, h: -8, i: -9 };
const DIF: Record<string, number> = { '%': 0, J: 1, K: 2, L: 3, M: 4, N: 5, O: 6, P: 7, Q: 8, R: 9, j: -1, k: -2, l: -3, m: -4, n: -5, o: -6, p: -7, q: -8, r: -9 };
const DUP: Record<string, number> = { S: 1, T: 2, U: 3, V: 4, W: 5, X: 6, Y: 7, Z: 8, s: 9 };

const isDigitCh = (c: string) => c >= '0' && c <= '9';

interface Tok { v: number; dif: boolean }

/** One data line (without its abscissa) to tokens; `dif` marks differences. */
function lineTokens(s: string): Tok[] {
    const toks: Tok[] = [];
    let i = 0;
    const n = s.length;
    const readDigits = (start: string): [string, number] => {
        let j = i + 1;
        let str = start;
        while (j < n && (isDigitCh(s[j]) || s[j] === '.')) str += s[j++];
        return [str, j];
    };
    while (i < n) {
        const c = s[i];
        if (c === ' ' || c === '\t' || c === ',' || c === ';') { i++; continue; }
        if (c in SQZ || c in DIF) {
            const isDif = c in DIF;
            const lead = isDif ? DIF[c] : SQZ[c];
            const [digits, j] = readDigits(String(Math.abs(lead)));
            const v = parseFloat(digits) * (lead < 0 ? -1 : 1);
            toks.push({ v: Number.isNaN(v) ? 0 : v, dif: isDif });
            i = j;
        } else if (c in DUP) {
            const [digits, j] = readDigits(String(DUP[c]));
            const count = Math.max(1, Math.min(parseInt(digits, 10) || 1, 1_000_000));
            const prev = toks[toks.length - 1];
            if (prev) for (let k = 1; k < count && toks.length < 4_000_000; k++) toks.push({ v: prev.v, dif: prev.dif });
            i = j;
        } else if (c === '+' || c === '-' || c === '.' || isDigitCh(c)) {
            // AFFN / PAC number, with an exponent when "E" is followed by a sign or digit.
            let j = i + 1;
            while (j < n) {
                const d = s[j];
                if (isDigitCh(d) || d === '.') { j++; continue; }
                if ((d === 'E' || d === 'e') && j + 1 < n && (s[j + 1] === '+' || s[j + 1] === '-' || isDigitCh(s[j + 1]))) { j += 2; continue; }
                break;
            }
            const v = parseFloat(s.slice(i, j));
            if (!Number.isNaN(v)) toks.push({ v, dif: false });
            i = j;
        } else if (c === '?' ) {
            toks.push({ v: NaN, dif: false });
            i++;
        } else {
            i++;
        }
    }
    return toks;
}

/** Decode an `(X++(Y..Y))` table to its ordinates. Abscissas are only checked, not used. */
function decodeXyData(body: string, maxPoints = 4_000_000): number[] {
    const ys: number[] = [];
    let lastDif = false;
    for (const line of body.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        // The abscissa leads the line: AFFN number followed by a space or a compressed first ordinate.
        const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?/.exec(t);
        if (!m) continue;
        const toks = lineTokens(t.slice(m[0].length));
        if (!toks.length) continue;
        let k = 0;
        // After a DIF line the first ordinate is the repeated last value: a check only.
        let cur = ys.length ? ys[ys.length - 1] : 0;
        if (lastDif && toks[0] && !toks[0].dif) {
            k = 1;
            cur = toks[0].v;
        }
        for (; k < toks.length && ys.length < maxPoints; k++) {
            const tk = toks[k];
            cur = tk.dif ? cur + tk.v : tk.v;
            ys.push(cur);
        }
        lastDif = toks[toks.length - 1].dif;
    }
    return ys;
}

function numbersIn(s: string): number[] {
    const out: number[] = [];
    const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) && out.length < 2_000_000) out.push(parseFloat(m[0]));
    return out;
}

/* ───────────────────────── blocks ───────────────────────── */

interface Block { ldrs: Ldr[] }

function splitBlocks(ldrs: Ldr[]): { blocks: Block[]; title: string } {
    const blocks: Block[] = [];
    let cur: Block | null = null;
    let fileTitle = '';
    const flush = () => { if (cur && cur.ldrs.length) blocks.push(cur); cur = null; };
    for (const l of ldrs) {
        if (l.label === 'TITLE') {
            const hasTitle = cur !== null && (cur as Block).ldrs.some(x => x.label === 'TITLE');
            if (hasTitle) flush();
            if (!fileTitle) fileTitle = l.value.split('\n')[0];
        }
        if (l.label === 'END') { flush(); continue; }
        if (!cur) cur = { ldrs: [] };
        (cur as Block).ldrs.push(l);
    }
    flush();
    return { blocks, title: fileTitle };
}

const get = (b: Block, label: string): string | undefined => b.ldrs.find(l => l.label === label)?.value;
const getNum = (b: Block, label: string): number | undefined => {
    const v = get(b, label);
    if (v === undefined) return undefined;
    const x = parseFloat(v);
    return Number.isFinite(x) ? x : undefined;
};

interface Parsed { series: Series[]; peaks: Peak[]; xUnits: string; yUnits: string; sticks: boolean }

function blockSeries(b: Block, index: number): Parsed | null {
    const xFactor = getNum(b, 'XFACTOR') ?? 1;
    const yFactor = getNum(b, 'YFACTOR') ?? 1;
    const xUnits = get(b, 'XUNITS') ?? '';
    const yUnits = get(b, 'YUNITS') ?? '';
    const title = (get(b, 'TITLE') ?? '').split('\n')[0] || `block ${index + 1}`;
    const series: Series[] = [];
    const peaks: Peak[] = [];
    let sticks = false;

    const xy = b.ldrs.find(l => l.label === 'XYDATA');
    if (xy) {
        const nl = xy.value.indexOf('\n');
        const spec = (nl < 0 ? xy.value : xy.value.slice(0, nl)).replace(/\s/g, '');
        const body = nl < 0 ? '' : xy.value.slice(nl + 1);
        if (/^\(X\+\+\(Y\.\.Y\)\)/i.test(spec)) {
            const raw = decodeXyData(body);
            if (raw.length) {
                const first = getNum(b, 'FIRSTX') ?? 0;
                const last = getNum(b, 'LASTX');
                const np = getNum(b, 'NPOINTS');
                const n = raw.length;
                const denom = Math.max(1, (np && Math.abs(np - n) <= 1 ? np : n) - 1);
                const dx = getNum(b, 'DELTAX') !== undefined && last === undefined ? getNum(b, 'DELTAX')! : ((last ?? first + n - 1) - first) / denom;
                const x = new Float64Array(n), y = new Float64Array(n);
                for (let i = 0; i < n; i++) { x[i] = first + i * dx; y[i] = raw[i] * yFactor; }
                series.push({ name: title, x, y });
            }
        } else if (/^\(XY\.\.XY\)/i.test(spec)) {
            const v = numbersIn(body);
            const n = Math.floor(v.length / 2);
            const x = new Float64Array(n), y = new Float64Array(n);
            for (let i = 0; i < n; i++) { x[i] = v[2 * i] * xFactor; y[i] = v[2 * i + 1] * yFactor; }
            if (n) series.push({ name: title, x, y });
        }
    }
    for (const key of ['XYPOINTS']) {
        const l = b.ldrs.find(q => q.label === key);
        if (!l || series.length) continue;
        const nl = l.value.indexOf('\n');
        const v = numbersIn(nl < 0 ? '' : l.value.slice(nl + 1));
        const n = Math.floor(v.length / 2);
        const x = new Float64Array(n), y = new Float64Array(n);
        for (let i = 0; i < n; i++) { x[i] = v[2 * i] * xFactor; y[i] = v[2 * i + 1] * yFactor; }
        if (n) series.push({ name: title, x, y });
    }
    const pt = b.ldrs.find(l => l.label === 'PEAKTABLE');
    if (pt) {
        const nl = pt.value.indexOf('\n');
        const spec = (nl < 0 ? pt.value : pt.value.slice(0, nl)).replace(/\s/g, '');
        const w = /XYW/i.test(spec) ? 3 : /XYM/i.test(spec) ? 3 : 2;
        const v = numbersIn(nl < 0 ? '' : pt.value.slice(nl + 1));
        for (let i = 0; i + w - 1 < v.length && peaks.length < 200_000; i += w) peaks.push({ x: v[i] * xFactor, y: v[i + 1] * yFactor });
        const dt = (get(b, 'DATATYPE') ?? '').toUpperCase();
        if (!series.length && peaks.length) {
            sticks = true;
            const x = Float64Array.from(peaks, p => p.x), y = Float64Array.from(peaks, p => p.y);
            series.push({ name: title, x, y });
        } else if (dt.includes('MASS')) sticks = true;
    }
    if (!series.length && !peaks.length) return null;
    return { series, peaks, xUnits, yUnits, sticks };
}

/** NTUPLES (NMR FID / 2D, multi-variable) pages as one series per page and component. */
function ntupleSeries(b: Block, ldrs: Ldr[]): Parsed | null {
    const start = ldrs.findIndex(l => l.label === 'NTUPLES');
    if (start < 0) return null;
    const list = (label: string) => (ldrs.find(l => l.label === label)?.value ?? '').split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
    const symbols = list('SYMBOL');
    const factors = list('FACTOR').map(Number);
    const firsts = list('FIRST').map(Number);
    const lasts = list('LAST').map(Number);
    const units = (ldrs.find(l => l.label === 'UNITS')?.value ?? '').split(',').map(s => s.trim());
    const names = (ldrs.find(l => l.label === 'VARNAME')?.value ?? '').split(',').map(s => s.trim());
    const series: Series[] = [];
    let pageNo = 0;
    for (let i = start; i < ldrs.length; i++) {
        const l = ldrs[i];
        if (l.label === 'PAGE') pageNo++;
        if (l.label !== 'DATATABLE') continue;
        const nl = l.value.indexOf('\n');
        const spec = (nl < 0 ? l.value : l.value.slice(0, nl)).replace(/\s/g, '');
        const m = /^\((\w)\+\+\((\w)\.\.\2\)\)/.exec(spec);
        if (!m) continue;
        const xi = symbols.indexOf(m[1]), yi = symbols.indexOf(m[2]);
        if (xi < 0 || yi < 0) continue;
        const raw = decodeXyData(nl < 0 ? '' : l.value.slice(nl + 1));
        if (!raw.length) continue;
        const n = raw.length;
        const x = new Float64Array(n), y = new Float64Array(n);
        const fy = Number.isFinite(factors[yi]) ? factors[yi] : 1;
        const a = (firsts[xi] ?? 0), z = (lasts[xi] ?? n - 1);
        const dx = (z - a) / Math.max(1, n - 1);
        for (let k = 0; k < n; k++) { x[k] = a + k * dx; y[k] = raw[k] * fy; }
        series.push({ name: `${names[yi] || m[2]} ${pageNo > 1 || ldrs.filter(q => q.label === 'PAGE').length > 1 ? `p${pageNo}` : ''}`.trim(), x, y });
        if (series.length >= 64) break;
    }
    if (!series.length) return null;
    void b;
    const xi = symbols.indexOf('X');
    return { series, peaks: [], xUnits: units[xi >= 0 ? xi : 0] ?? '', yUnits: '', sticks: false };
}

export function parseJcamp(text: string, filename: string): SeriesDoc {
    const ldrs = parseLdrs(text);
    if (!ldrs.length) throw new SignalError('FORMAT', 'no ## records');
    const { blocks, title } = splitBlocks(ldrs);
    const series: Series[] = [];
    let peaks: Peak[] = [];
    let xUnits = '', yUnits = '';
    let sticks = false;
    let used = 0;
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        let r = blockSeries(b, i);
        if (!r && b.ldrs.some(l => l.label === 'NTUPLES')) r = ntupleSeries(b, b.ldrs);
        if (!r) continue;
        used++;
        if (!xUnits) { xUnits = r.xUnits; yUnits = r.yUnits; sticks = r.sticks; }
        if (!peaks.length) peaks = r.peaks;
        for (const s of r.series) {
            series.push({ ...s, colorIndex: series.length, name: blocks.length > 1 ? `${i + 1}. ${s.name}` : s.name });
            if (series.length >= 64) break;
        }
        if (series.length >= 64) break;
    }
    if (!series.length) throw new SignalError('EMPTY', 'no XYDATA, XYPOINTS or PEAK TABLE');

    const first = blocks.find(b => get(b, 'DATATYPE') && !/LINK/i.test(get(b, 'DATATYPE')!)) ?? blocks[0];
    const info: InfoRow[] = [];
    const add = (k: string, label: string) => { const v = first ? get(first, label) : undefined; if (v) info.push([k, v.split('\n')[0]]); };
    add('Title', 'TITLE');
    add('JCAMP-DX', 'JCAMPDX');
    add('Data type', 'DATATYPE');
    add('Origin', 'ORIGIN');
    add('Owner', 'OWNER');
    add('Date', 'DATE');
    add('Time', 'TIME');
    add('Sample', 'SAMPLEDESCRIPTION');
    add('Instrument', 'SPECTROMETER/DATASYSTEM');
    add('Instrument', 'INSTRUMENTPARAMETERS');
    add('Observe frequency (MHz)', '.OBSERVEFREQUENCY');
    add('Solvent', '.SOLVENTNAME');
    add('Molecular formula', 'MOLFORM');
    add('CAS', 'CASREGISTRYNO');
    add('X units', 'XUNITS');
    add('Y units', 'YUNITS');
    add('Points', 'NPOINTS');
    info.push(['Blocks', String(blocks.length)]);
    if (peaks.length) info.push(['Peak table', String(peaks.length)]);
    info.push(['X range', `${fmt(Math.min(...[series[0].x[0], series[0].x[series[0].x.length - 1]]))} – ${fmt(Math.max(series[0].x[0], series[0].x[series[0].x.length - 1]))}`]);
    void used;

    const up = xUnits.toUpperCase();
    const xReverse = up.includes('1/CM') || up.includes('PPM') || up.includes('WAVENUMBER');
    return {
        kind: 'series', format: 'JCAMP-DX', title: title || filename, series, select: blocks.length > 1 ? 'single' : 'overlay',
        xLabel: xUnits || 'x', yLabel: yUnits || 'y', xReverse, sticks, peaks, info, rawText: text, notes: [],
    };
}
