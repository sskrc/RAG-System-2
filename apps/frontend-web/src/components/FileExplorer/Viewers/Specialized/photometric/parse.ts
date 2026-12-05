import type { Distribution, Symmetry } from './distribution';

// IESNA LM-63 (.ies) and EULUMDAT (.ldt).

export interface Photometry {
    format: 'IES' | 'LDT';
    title: string;
    /** Label key and the value to show beside it (the table above the chart). */
    facts: { key: string; value: string }[];
    /** [KEYWORD] lines of an IES header. */
    keywords: { key: string; value: string }[];
    distribution: Distribution;
    unit: 'cd' | 'cd/klm';
}

const MAX_ANGLES = 4000;

const numbersOf = (lines: string[]): number[] => {
    const out: number[] = [];
    for (const line of lines) {
        for (const w of line.split(/[\s,]+/)) {
            if (w === '') continue;
            const n = Number(w);
            out.push(Number.isFinite(n) ? n : NaN);
        }
    }
    return out;
};

const fixed = (v: number, digits = 2): string => (Number.isFinite(v) ? String(Math.round(v * 10 ** digits) / 10 ** digits) : '-');

function iesSymmetry(planes: number[]): Symmetry {
    if (planes.length === 1) return 'axial';
    const first = planes[0];
    const last = planes[planes.length - 1];
    if (first === 0 && last === 90) return 'quadrant';
    if (first === 0 && last === 180) return 'mirror0';
    if (first === 90 && last === 270) return 'mirror90';
    return 'none';
}

export function parseIes(text: string): Photometry {
    const lines = text.split(/\r\n|\r|\n/);
    const tiltAt = lines.findIndex((l) => /^\s*TILT\s*=/i.test(l));
    if (tiltAt < 0) throw new Error('No TILT= line: not an IES file');
    const keywords: { key: string; value: string }[] = [];
    let format = '';
    for (const line of lines.slice(0, tiltAt)) {
        const k = /^\s*\[([^\]]*)\]\s*(.*)$/.exec(line);
        if (k) keywords.push({ key: k[1], value: k[2].trim() });
        else if (/^\s*IESNA/i.test(line)) format = line.trim();
    }
    let at = tiltAt + 1;
    const tilt = lines[tiltAt].split('=')[1]?.trim().toUpperCase() ?? '';
    if (tilt === 'INCLUDE') {
        // lamp-to-luminaire geometry, the number of angle pairs, the angles, the factors
        const head = numbersOf(lines.slice(at, at + 2));
        const pairs = head[1] ?? 0;
        let need = 2 + 2 * pairs;
        const body: string[] = [];
        let count = 0;
        while (at < lines.length && count < need) {
            const row = lines[at++];
            body.push(row);
            count = numbersOf(body).length;
            if (count >= 2 && Number.isFinite(numbersOf(body)[1])) need = 2 + 2 * numbersOf(body)[1];
        }
    }
    const n = numbersOf(lines.slice(at));
    if (n.length < 13) throw new Error('The photometric data is too short');
    const [lamps, lumens, multiplier, nV, nH, photoType, unitsType, width, length, height] = n;
    const ballast = n[10];
    const watts = n[12];
    if (!(nV >= 1 && nV <= MAX_ANGLES && nH >= 1 && nH <= MAX_ANGLES)) throw new Error('Bad angle counts');
    const base = 13;
    if (n.length < base + nV + nH + nV * nH) throw new Error('The photometric data is shorter than its header says');
    const gammas = n.slice(base, base + nV);
    const planes = n.slice(base + nV, base + nV + nH);
    const mult = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
    const intensity: number[][] = [];
    for (let h = 0; h < nH; h++) {
        const start = base + nV + nH + h * nV;
        intensity.push(n.slice(start, start + nV).map((v) => (Number.isFinite(v) ? v * mult : 0)));
    }
    const distribution: Distribution = { planes, gammas, intensity, symmetry: iesSymmetry(planes) };
    const title = keywords.find((k) => k.key.toUpperCase() === 'LUMINAIRE')?.value
        || keywords.find((k) => k.key.toUpperCase() === 'LUMCAT')?.value
        || keywords.find((k) => k.key.toUpperCase() === 'TEST')?.value
        || '';
    const unit = unitsType === 1 ? 'ft' : 'm';
    const facts = [
        { key: 'format', value: format || 'IES' },
        { key: 'photometry', value: photoType === 1 ? 'C' : photoType === 2 ? 'B' : photoType === 3 ? 'A' : String(photoType) },
        { key: 'lamps', value: String(lamps) },
        { key: 'lumens', value: lumens < 0 ? 'absolute' : fixed(lumens * lamps, 0) },
        { key: 'watts', value: fixed(watts * (Number.isFinite(ballast) ? ballast : 1)) },
        { key: 'size', value: `${fixed(Math.abs(width))} x ${fixed(Math.abs(length))} x ${fixed(Math.abs(height))} ${unit}` },
        { key: 'planes', value: String(nH) },
        { key: 'angles', value: String(nV) },
    ];
    return { format: 'IES', title, facts, keywords, distribution, unit: 'cd' };
}

export function parseLdt(text: string): Photometry {
    const lines = text.split(/\r\n|\r|\n/).map((l) => l.replace(/\s+$/, ''));
    if (lines.length < 30) throw new Error('Not an EULUMDAT file');
    const num = (i: number) => Number((lines[i] ?? '').trim().replace(',', '.'));
    const itype = num(1);
    const isym = num(2);
    const mc = num(3);
    const ng = num(5);
    if (!(itype >= 0 && itype <= 3) || !(isym >= 0 && isym <= 4) || !(mc >= 1 && mc <= MAX_ANGLES) || !(ng >= 1 && ng <= MAX_ANGLES)) {
        throw new Error('Not an EULUMDAT file');
    }
    const nSets = Math.max(1, Math.min(20, Math.round(num(25))));
    let at = 26;
    // each set of lamps has six lines: number, type, flux, colour, rendering, watts
    let flux = 0;
    let watts = 0;
    let lampCount = 0;
    const lampTypes: string[] = [];
    const lampBase = at;
    // six fields per set of lamps; the files in the wild list them set by set (lamps, type, flux, colour,
    // rendering, watts) or field by field across the sets, which a second set's type tells apart
    const setWise = nSets > 1 && Number.isNaN(num(lampBase + 1));
    const field = (set: number, k: number) => (setWise ? lampBase + set * 6 + k : lampBase + k * nSets + set);
    for (let s = 0; s < nSets; s++) {
        lampCount += Math.abs(num(field(s, 0))) || 0;
        lampTypes.push((lines[field(s, 1)] ?? '').trim());
        flux += num(field(s, 2)) || 0;
        watts += num(field(s, 5)) || 0;
    }
    at = lampBase + 6 * nSets;
    at += 10; // direct ratios
    const stored = isym === 0 ? mc : isym === 1 ? 1 : isym === 2 ? Math.floor(mc / 2) + 1 : isym === 3 ? Math.floor(mc / 2) + 1 : Math.floor(mc / 4) + 1;
    const rest = numbersOf(lines.slice(at).filter((l) => l.trim() !== ''));
    if (rest.length < stored + ng + stored * ng) throw new Error('The photometric data is shorter than its header says');
    let planes = rest.slice(0, stored);
    const gammas = rest.slice(stored, stored + ng);
    const values: number[][] = [];
    for (let p = 0; p < stored; p++) {
        values.push(rest.slice(stored + ng + p * ng, stored + ng + (p + 1) * ng).map((v) => (Number.isFinite(v) ? v : 0)));
    }
    // symmetry 3 lists planes from 270 round to 90: bring them in ascending order
    let order = planes.map((_, i) => i);
    if (isym === 3) {
        const start = planes[0];
        order = order.sort((a, b) => ((planes[a] - start + 360) % 360) - ((planes[b] - start + 360) % 360));
        planes = order.map((i) => (((planes[i] - start + 360) % 360) + start));
    }
    const intensity = order.map((i) => values[i]);
    const symmetry: Symmetry = isym === 0 ? 'none' : isym === 1 ? 'axial' : isym === 2 ? 'mirror0' : isym === 3 ? 'mirror90' : 'quadrant';
    const facts = [
        { key: 'format', value: 'EULUMDAT' },
        { key: 'photometry', value: ['', 'point (vertical axis)', 'linear', 'other'][itype] ?? String(itype) },
        { key: 'lamps', value: String(lampCount) },
        { key: 'lumens', value: fixed(flux, 0) },
        { key: 'watts', value: fixed(watts) },
        { key: 'size', value: `${fixed(num(12))} x ${fixed(num(13))} x ${fixed(num(14))} mm` },
        { key: 'planes', value: String(mc) },
        { key: 'angles', value: String(ng) },
        { key: 'lorl', value: `${fixed(num(22))} %` },
    ];
    const keywords = [
        { key: 'MANUFAC', value: (lines[0] ?? '').trim() },
        { key: 'LUMINAIRE', value: (lines[8] ?? '').trim() },
        { key: 'LUMCAT', value: (lines[9] ?? '').trim() },
        { key: 'FILE', value: (lines[10] ?? '').trim() },
        { key: 'DATE', value: (lines[11] ?? '').trim() },
        { key: 'LAMP', value: lampTypes.filter(Boolean).join(', ') },
    ].filter((k) => k.value !== '');
    return {
        format: 'LDT',
        title: (lines[8] ?? '').trim() || (lines[0] ?? '').trim(),
        facts,
        keywords,
        distribution: { planes, gammas, intensity, symmetry },
        unit: 'cd/klm',
    };
}
