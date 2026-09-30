import { describe, expect, it } from 'vitest';

import { defaultHdu, imageShape, looksLikeFits, parseCard, parseFits, FitsError } from '../fitsParser';
import { decodePlane, readPixel, strideFor } from '../fitsImage';
import { clipRange, histogram, quantile, renderRGBA, stretchTable, zscale, LEVELS } from '../fitsStretch';
import { formatDegrees, formatHours, parseTanWcs, pixToWorld, worldToPix } from '../fitsWcs';
import { parseTable, readRows } from '../fitsTable';
import { colormapGradient, colormapLut } from '../palette';
import { card, concat, header, imageHdu, padData, type CardSpec } from './fitsBuilder';

describe('header cards', () => {
    it('parses strings with escaped quotes, logicals, integers and D exponents', () => {
        expect(parseCard(card('OBJECT', "M31 'core'", 'target'))).toMatchObject({ key: 'OBJECT', value: "M31 'core'", comment: 'target', isString: true });
        expect(parseCard(card('SIMPLE', true)).value).toBe(true);
        expect(parseCard(card('EXTEND', false)).value).toBe(false);
        expect(parseCard(card('NAXIS1', 512)).value).toBe(512);
        expect(parseCard('EXPTIME =              1.5D+02 / seconds').value).toBe(150);
        expect(parseCard('CRVAL1  =  -1.234E-3').value).toBeCloseTo(-0.001234);
        expect(parseCard('COMMENT   this is a comment').value).toBeNull();
        expect(parseCard('HISTORY a / b').comment).toBe('a / b');
    });

    it('keeps a slash inside a string out of the comment', () => {
        const c = parseCard("DATE-OBS= '2020/01/02'         / date");
        expect(c.value).toBe('2020/01/02');
        expect(c.comment).toBe('date');
    });

    it('supports HIERARCH keywords', () => {
        const c = parseCard('HIERARCH ESO DET CHIP TEMP = 173.2 / K');
        expect(c.key).toBe('ESO DET CHIP TEMP');
        expect(c.value).toBeCloseTo(173.2);
    });

    it('joins CONTINUE long strings', () => {
        const buf = concat([
            header([
                ['SIMPLE', true], ['BITPIX', 8], ['NAXIS', 0],
                "LONGSTR = 'This is a long &'",
                "CONTINUE  'string value &'",
                "CONTINUE  'that ends here'  / trailing comment",
            ]),
        ]);
        const f = parseFits(buf);
        expect(f.hdus[0].values.get('LONGSTR')).toBe('This is a long string value that ends here');
        expect(f.hdus[0].cards.find(c => c.key === 'LONGSTR')?.comment).toBe('trailing comment');
        expect(f.hdus[0].kind).toBe('empty');
    });
});

describe('HDU walk', () => {
    it('rejects files that are not FITS', () => {
        const buf = new TextEncoder().encode('Garmin FIT would not start like this'.padEnd(3000)).buffer;
        expect(looksLikeFits(buf)).toBe(false);
        expect(() => parseFits(buf)).toThrow(FitsError);
    });

    it('walks the primary image, an IMAGE extension and a BINTABLE', () => {
        const buf = concat([
            ...imageHdu(8, [3, 2], [1, 2, 3, 4, 5, 6], [['EXTEND', true]]),
            ...imageHdu(-32, [2, 2], [0.5, 1.5, 2.5, 3.5], [['EXTNAME', 'SCI']], true),
            ...binTable(),
        ]);
        const f = parseFits(buf);
        expect(f.hdus.map(h => h.kind)).toEqual(['image', 'image', 'bintable']);
        expect(f.hdus[1].name).toBe('SCI');
        expect(f.hdus[1].xtension).toBe('IMAGE');
        expect(f.hdus[2].name).toBe('EVENTS');
        expect(f.stoppedEarly).toBe(false);
        expect(readPixel(buf, f.hdus[1], 1, 1)).toBe(3.5);
        expect(readPixel(buf, f.hdus[0], 2, 1)).toBe(6);
    });

    it('opens on the first image with pixels, skipping an empty primary', () => {
        const buf = concat([
            header([['SIMPLE', true], ['BITPIX', 8], ['NAXIS', 0], ['EXTEND', true]]),
            ...imageHdu(16, [2, 2], [1, 2, 3, 4], [], true),
        ]);
        expect(defaultHdu(parseFits(buf))).toBe(1);
    });

    it('keeps a truncated HDU and reads what is there', () => {
        const full = new Uint8Array(concat(imageHdu(16, [100, 100], Array.from({ length: 10000 }, (_, i) => i % 1000))));
        const cut = full.slice(0, 2880 + 1000).buffer;
        const f = parseFits(cut);
        expect(f.hdus[0].truncated).toBe(true);
        expect(readPixel(cut, f.hdus[0], 5, 0)).toBe(5);
        expect(readPixel(cut, f.hdus[0], 5, 99)).toBeNaN();
        const d = decodePlane(cut, f.hdus[0]);
        expect(d.finite).toBe(500);
    });
});

describe('image decode', () => {
    it('BITPIX 16 with BZERO = 32768 reads as unsigned 16-bit', () => {
        const raw = [-32768, -1, 0, 32767];
        const buf = concat(imageHdu(16, [2, 2], raw, [['BZERO', 32768], ['BSCALE', 1]]));
        const f = parseFits(buf);
        const d = decodePlane(buf, f.hdus[0]);
        expect(Array.from(d.data)).toEqual([0, 32767, 32768, 65535]);
        expect(d.min).toBe(0);
        expect(d.max).toBe(65535);
    });

    it('applies BSCALE and turns BLANK into NaN', () => {
        const buf = concat(imageHdu(32, [3, 1], [10, -999, 20], [['BSCALE', 0.5], ['BZERO', 1], ['BLANK', -999]]));
        const f = parseFits(buf);
        const d = decodePlane(buf, f.hdus[0]);
        expect(d.data[0]).toBe(6);
        expect(d.data[1]).toBeNaN();
        expect(d.data[2]).toBe(11);
        expect(d.finite).toBe(2);
    });

    it('BITPIX -32 keeps NaN pixels out of the statistics', () => {
        const buf = concat(imageHdu(-32, [2, 2], [1.25, NaN, -3.5, 7]));
        const f = parseFits(buf);
        const d = decodePlane(buf, f.hdus[0]);
        expect(d.data[1]).toBeNaN();
        expect([d.min, d.max, d.finite]).toEqual([-3.5, 7, 3]);
        expect(Array.from(d.sample)).toEqual([-3.5, 1.25, 7]);
    });

    it('decodes BITPIX 64 and -64', () => {
        const a = concat(imageHdu(64, [2, 1], [-5, 1234567890123]));
        expect(readPixel(a, parseFits(a).hdus[0], 1, 0)).toBe(1234567890123);
        const b = concat(imageHdu(-64, [2, 1], [Math.PI, -1e300]));
        expect(readPixel(b, parseFits(b).hdus[0], 0, 0)).toBe(Math.PI);
    });

    it('splits a 3D cube into planes', () => {
        const vals = Array.from({ length: 2 * 2 * 3 }, (_, i) => i);
        const buf = concat(imageHdu(16, [2, 2, 3], vals));
        const h = parseFits(buf).hdus[0];
        expect(imageShape(h)).toEqual({ width: 2, height: 2, planes: 3 });
        expect(Array.from(decodePlane(buf, h, 2).data)).toEqual([8, 9, 10, 11]);
        expect(readPixel(buf, h, 1, 0, 1)).toBe(5);
    });

    it('strides a plane over the display budget but keeps the readout exact', () => {
        const w = 10, hgt = 6;
        const vals = Array.from({ length: w * hgt }, (_, i) => i);
        const buf = concat(imageHdu(16, [w, hgt], vals));
        const h = parseFits(buf).hdus[0];
        expect(strideFor(w, hgt, 20)).toBe(2);
        const d = decodePlane(buf, h, 0, 20);
        expect([d.dw, d.dh, d.stride]).toEqual([5, 3, 2]);
        expect(d.data[1 * 5 + 1]).toBe(2 * w + 2);
        expect(readPixel(buf, h, 3, 1)).toBe(13);
    });

    it('renders row 0 at the bottom and NaN transparent', () => {
        const buf = concat(imageHdu(-32, [1, 2], [0, NaN]));
        const d = decodePlane(buf, parseFits(buf).hdus[0]);
        const rgba = renderRGBA(d, 0, 1, stretchTable('linear'), colormapLut('grayscale'), false);
        // Output row 0 is FITS row 1 (NaN), output row 1 is FITS row 0 (value 0 -> black).
        expect(Array.from(rgba)).toEqual([0, 0, 0, 0, 0, 0, 0, 255]);
        const inv = renderRGBA(d, 0, 1, stretchTable('linear'), colormapLut('grayscale'), true);
        expect(inv[4]).toBe(255);
    });
});

describe('scaling', () => {
    it('quantile interpolates', () => {
        expect(quantile([0, 10], 0.5)).toBe(5);
        expect(quantile([1, 2, 3], 1)).toBe(3);
    });

    it('zscale of a ramp spans it', () => {
        const ramp = Array.from({ length: 1000 }, (_, i) => i);
        const [lo, hi] = zscale(ramp);
        expect(lo).toBe(0);
        expect(hi).toBe(999);
    });

    it('zscale of sky noise with bright stars ignores the stars', () => {
        // Deterministic pseudo-noise around 100 +- 5, plus 2 % saturated pixels.
        let seed = 1;
        const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
        const vals: number[] = [];
        for (let i = 0; i < 5000; i++) {
            const g = (rnd() + rnd() + rnd() + rnd() - 2) * 5;
            vals.push(i % 50 === 0 ? 60000 : 100 + g);
        }
        const [lo, hi] = zscale(vals);
        expect(lo).toBeGreaterThan(85);
        expect(lo).toBeLessThan(100);
        expect(hi).toBeGreaterThan(100);
        expect(hi).toBeLessThan(130);
    });

    it('zscale of a flat image collapses to the median and clipRange widens it', () => {
        expect(zscale(new Array(100).fill(7))).toEqual([7, 7]);
        const buf = concat(imageHdu(16, [4, 4], new Array(16).fill(7)));
        const d = decodePlane(buf, parseFits(buf).hdus[0]);
        expect(clipRange(d, 'zscale')).toEqual([7, 8]);
    });

    it('percentile clips cut the tails', () => {
        const vals = Array.from({ length: 1000 }, (_, i) => (i === 999 ? 1e6 : i));
        const buf = concat(imageHdu(-32, [1000, 1], vals));
        const d = decodePlane(buf, parseFits(buf).hdus[0]);
        expect(clipRange(d, 'minmax')[1]).toBe(1e6);
        expect(clipRange(d, 'p99')[1]).toBeLessThan(1000);
    });

    it('stretch tables are monotone and span 0..255', () => {
        for (const m of ['linear', 'log', 'sqrt', 'asinh'] as const) {
            const t = stretchTable(m);
            expect(t[0]).toBe(0);
            expect(t[LEVELS - 1]).toBe(255);
            for (let i = 1; i < LEVELS; i++) expect(t[i]).toBeGreaterThanOrEqual(t[i - 1]);
        }
        expect(stretchTable('sqrt')[LEVELS >> 2]).toBeGreaterThan(stretchTable('linear')[LEVELS >> 2]);
    });

    it('histogram equalisation follows the sample distribution', () => {
        // 90 % of the sample in the bottom tenth of the range.
        const sample = [...Array.from({ length: 900 }, (_, i) => i / 9000), ...Array.from({ length: 100 }, (_, i) => 0.1 + (i / 100) * 0.9)];
        const t = stretchTable('histeq', sample, 0, 1);
        expect(t[Math.floor(LEVELS * 0.1)]).toBeGreaterThan(220);
    });

    it('histogram counts the sample', () => {
        const h = histogram(Array.from({ length: 1000 }, (_, i) => i), 10);
        expect(h.counts.reduce((a, b) => a + b, 0)).toBeGreaterThan(990);
    });

    it('colormaps have 256 entries and a CSS gradient', () => {
        for (const id of ['grayscale', 'inferno', 'viridis', 'heat'] as const) expect(colormapLut(id).length).toBe(768);
        expect(Array.from(colormapLut('viridis').slice(0, 3))).toEqual([0x44, 0x01, 0x54]);
        expect(colormapGradient('grayscale')).toMatch(/^linear-gradient/);
    });
});

describe('TAN WCS', () => {
    const wcsHeader = (extra: CardSpec[]) => parseFits(concat(imageHdu(8, [100, 100], new Array(10000).fill(0), [
        ['CTYPE1', 'RA---TAN'], ['CTYPE2', 'DEC--TAN'],
        ['CRPIX1', 50.5], ['CRPIX2', 50.5], ['CRVAL1', 10.684708], ['CRVAL2', 41.26875],
        ...extra,
    ]))).hdus[0];

    it('maps CRPIX to CRVAL', () => {
        const w = parseTanWcs(wcsHeader([['CD1_1', -2.8e-4], ['CD1_2', 0], ['CD2_1', 0], ['CD2_2', 2.8e-4]]))!;
        expect(w).not.toBeNull();
        const [ra, dec] = pixToWorld(w, 50.5, 50.5);
        expect(ra).toBeCloseTo(10.684708, 9);
        expect(dec).toBeCloseTo(41.26875, 9);
    });

    it('matches the gnomonic projection at a known offset', () => {
        // 1 degree north of the reference along the meridian: eta = tan(1 deg).
        const w = parseTanWcs(wcsHeader([['CDELT1', -1], ['CDELT2', 1]]))!;
        const [ra, dec] = pixToWorld(w, 50.5, 50.5 + Math.tan(Math.PI / 180) * 180 / Math.PI);
        expect(ra).toBeCloseTo(10.684708, 9);
        expect(dec).toBeCloseTo(42.26875, 9);
        // East is left (CDELT1 < 0): a positive xi means pixel x decreases.
        const [raE] = pixToWorld(w, 49.5, 50.5);
        expect(raE).toBeGreaterThan(10.684708);
    });

    it('round-trips pixel -> world -> pixel with a rotated CD matrix', () => {
        const rho = 30 * Math.PI / 180, s = 1e-3;
        const w = parseTanWcs(wcsHeader([
            ['CD1_1', -s * Math.cos(rho)], ['CD1_2', s * Math.sin(rho)], ['CD2_1', s * Math.sin(rho)], ['CD2_2', s * Math.cos(rho)],
        ]))!;
        for (const [x, y] of [[1, 1], [100, 3], [77.25, 12.5], [50.5, 99]]) {
            const [ra, dec] = pixToWorld(w, x, y);
            const back = worldToPix(w, ra, dec)!;
            expect(back[0]).toBeCloseTo(x, 7);
            expect(back[1]).toBeCloseTo(y, 7);
        }
    });

    it('accepts CROTA2 and PC forms and reports SIP', () => {
        expect(parseTanWcs(wcsHeader([['CDELT1', -1e-3], ['CDELT2', 1e-3], ['CROTA2', 15]]))).not.toBeNull();
        expect(parseTanWcs(wcsHeader([['CDELT1', -1e-3], ['CDELT2', 1e-3], ['PC1_1', 1], ['PC2_2', 1]]))).not.toBeNull();
        const sip = parseFits(concat(imageHdu(8, [1, 1], [0], [['CTYPE1', 'RA---TAN-SIP'], ['CTYPE2', 'DEC--TAN-SIP'], ['CDELT1', 1], ['CDELT2', 1]]))).hdus[0];
        expect(parseTanWcs(sip)?.distortion).toBe('SIP');
        const lin = parseFits(concat(imageHdu(8, [1, 1], [0], [['CTYPE1', 'LINEAR'], ['CTYPE2', 'LINEAR']]))).hdus[0];
        expect(parseTanWcs(lin)).toBeNull();
    });

    it('handles swapped axes (DEC first)', () => {
        const h = parseFits(concat(imageHdu(8, [1, 1], [0], [
            ['CTYPE1', 'DEC--TAN'], ['CTYPE2', 'RA---TAN'], ['CRVAL1', -30], ['CRVAL2', 200], ['CRPIX1', 1], ['CRPIX2', 1], ['CDELT1', 1e-3], ['CDELT2', 1e-3],
        ]))).hdus[0];
        const w = parseTanWcs(h)!;
        expect(w.lonAxis).toBe(1);
        const [ra, dec] = pixToWorld(w, 1, 1);
        expect(ra).toBeCloseTo(200, 9);
        expect(dec).toBeCloseTo(-30, 9);
    });

    it('formats sexagesimal', () => {
        expect(formatHours(10.684708)).toBe('00:42:44.33');
        expect(formatDegrees(41.26875)).toBe('+41:16:07.5');
        expect(formatDegrees(-0.5)).toBe('-00:30:00.0');
    });
});

function binTable(): Uint8Array[] {
    // Columns: FLAG L, COUNTS J (TZERO 2^31 -> unsigned), ENERGY E, NAME 6A, VEC 3I, BITS 10X, CPLX C, VLA PE, DBL D, BYTE B
    const rows = 3;
    const rowBytes = 1 + 4 + 4 + 6 + 6 + 2 + 8 + 8 + 8 + 1;
    const heap = new Uint8Array(3 * 4 * 3);
    const hv = new DataView(heap.buffer);
    const data = new Uint8Array(rowBytes * rows);
    const dv = new DataView(data.buffer);
    for (let r = 0; r < rows; r++) {
        let o = r * rowBytes;
        data[o] = r % 2 ? 70 : 84; o += 1;
        dv.setInt32(o, r - 2147483648 + 7, false); o += 4;
        dv.setFloat32(o, 1.5 * (r + 1), false); o += 4;
        const name = `ROW${r}`;
        for (let i = 0; i < 6; i++) data[o + i] = i < name.length ? name.charCodeAt(i) : 32;
        o += 6;
        for (let i = 0; i < 3; i++) dv.setInt16(o + i * 2, r * 10 + i, false);
        o += 6;
        data[o] = 0b10100000; data[o + 1] = 0b01000000; o += 2;
        dv.setFloat32(o, r, false); dv.setFloat32(o + 4, -r, false); o += 8;
        // VLA: r + 1 floats at heap offset r * 12
        dv.setUint32(o, r + 1, false); dv.setUint32(o + 4, r * 12, false); o += 8;
        for (let i = 0; i <= r; i++) hv.setFloat32(r * 12 + i * 4, 0.25 * (i + 1), false);
        dv.setFloat64(o, NaN, false); o += 8;
        data[o] = 200 + r;
    }
    const cards: CardSpec[] = [
        ['XTENSION', 'BINTABLE'], ['BITPIX', 8], ['NAXIS', 2], ['NAXIS1', rowBytes], ['NAXIS2', rows],
        ['PCOUNT', heap.length], ['GCOUNT', 1], ['TFIELDS', 10],
        ['TTYPE1', 'FLAG'], ['TFORM1', 'L'],
        ['TTYPE2', 'COUNTS'], ['TFORM2', 'J'], ['TZERO2', 2147483648],
        ['TTYPE3', 'ENERGY'], ['TFORM3', 'E'], ['TUNIT3', 'keV'],
        ['TTYPE4', 'NAME'], ['TFORM4', '6A'],
        ['TTYPE5', 'VEC'], ['TFORM5', '3I'],
        ['TTYPE6', 'BITS'], ['TFORM6', '10X'],
        ['TTYPE7', 'CPLX'], ['TFORM7', 'C'],
        ['TTYPE8', 'VLA'], ['TFORM8', 'PE(3)'],
        ['TTYPE9', 'DBL'], ['TFORM9', 'D'],
        ['TTYPE10', 'BYTE'], ['TFORM10', 'B'],
        ['EXTNAME', 'EVENTS'],
    ];
    const body = new Uint8Array(data.length + heap.length);
    body.set(data);
    body.set(heap, data.length);
    return [header(cards), padData(body)];
}

describe('tables', () => {
    it('reads BINTABLE columns of every basic type', () => {
        const buf = concat([header([['SIMPLE', true], ['BITPIX', 8], ['NAXIS', 0], ['EXTEND', true]]), ...binTable()]);
        const f = parseFits(buf);
        const h = f.hdus[1];
        const t = parseTable(h);
        expect(t.columns.map(c => c.name)).toEqual(['FLAG', 'COUNTS', 'ENERGY', 'NAME', 'VEC', 'BITS', 'CPLX', 'VLA', 'DBL', 'BYTE']);
        expect(t.columns[2].unit).toBe('keV');
        const rows = readRows(buf, h, t, 0, 10);
        expect(rows.length).toBe(3);
        expect(rows[0]).toEqual(['T', '7', '1.5', 'ROW0', '[0, 1, 2]', '1010000001', '(0, 0)', '0.25', 'NaN', '200']);
        expect(rows[1][0]).toBe('F');
        expect(rows[2][4]).toBe('[20, 21, 22]');
        expect(rows[2][7]).toBe('[0.25, 0.5, 0.75]');
        expect(rows[1][6]).toBe('(1, -1)');
        expect(readRows(buf, h, t, 1, 2)).toHaveLength(1);
    });

    it('reads an ASCII TABLE', () => {
        const lines = ['  12   3.50 abc', '  -4 1.0E+2 xyz'].map(l => l.padEnd(15));
        const data = new TextEncoder().encode(lines.join(''));
        const buf = concat([
            header([['SIMPLE', true], ['BITPIX', 8], ['NAXIS', 0]]),
            header([
                ['XTENSION', 'TABLE'], ['BITPIX', 8], ['NAXIS', 2], ['NAXIS1', 15], ['NAXIS2', 2], ['PCOUNT', 0], ['GCOUNT', 1], ['TFIELDS', 3],
                ['TTYPE1', 'N'], ['TFORM1', 'I4'], ['TBCOL1', 1],
                ['TTYPE2', 'X'], ['TFORM2', 'E7.2'], ['TBCOL2', 5],
                ['TTYPE3', 'S'], ['TFORM3', 'A3'], ['TBCOL3', 13],
            ]),
            padData(data),
        ]);
        const f = parseFits(buf);
        expect(f.hdus[1].kind).toBe('table');
        const t = parseTable(f.hdus[1]);
        expect(readRows(buf, f.hdus[1], t, 0, 5)).toEqual([['12', '3.50', 'abc'], ['-4', '1.0E+2', 'xyz']]);
    });
});

describe('huge axes (PA-205)', () => {
    it('finds the stride in a few steps for a 10^15 x 10^15 plane', () => {
        // Counting up one by one needed about 2.4 x 10^11 steps here.
        const t0 = performance.now();
        const s = strideFor(1e15, 1e15);
        expect(performance.now() - t0).toBeLessThan(50);
        const pixels = (k: number) => Math.ceil(1e15 / k) ** 2;
        expect(pixels(s)).toBeLessThanOrEqual(4096 * 4096);
        expect(pixels(s - 1)).toBeGreaterThan(4096 * 4096);
    });

    it('returns the smallest stride that fits, as the old count did', () => {
        for (const [w, h, budget] of [[10, 6, 20], [4096, 4096, 4096 * 4096], [4097, 4096, 4096 * 4096], [100_000, 3, 1000], [7, 7, 1]]) {
            let slow = 1;
            while (Math.ceil(w / slow) * Math.ceil(h / slow) > budget) slow++;
            expect(strideFor(w, h, budget)).toBe(slow);
        }
    });

    it('keeps an image HDU with an absurd axis as header only', () => {
        // A truncated header claiming NAXIS1 = 10^12: dataBytes is finite, so it used to be an image.
        const buf = concat([header([['SIMPLE', true], ['BITPIX', 8], ['NAXIS', 2], ['NAXIS1', 1e12], ['NAXIS2', 1]])]);
        const file = parseFits(buf);
        expect(file.hdus[0].kind).toBe('unknown');
        expect(file.hdus[0].truncated).toBe(true);
    });
});
