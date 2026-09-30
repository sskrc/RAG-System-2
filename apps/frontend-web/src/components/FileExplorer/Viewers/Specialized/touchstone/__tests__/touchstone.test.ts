import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { MAX_PORTS, entry, parseOptionLine, parseTouchstone, portsFromFilename } from '../parser';
import { fromDbAngle, fromMagAngle, matInv, matMul, yToS, zToS } from '../complex';
import {
    createTraceCache, extractTrace, gammaToZ, groupDelay, nearestIndex, phaseDeg, returnLoss, stability2, unwrap, vswr,
} from '../derived';
import { drawXYPlot, fmtFreq, fmtNum } from '../plot';
import { countingContext } from '../../../Common/__tests__/fakeCanvas';
import { traceStyle } from '../palette';

// Fixtures are synthetic but follow the Touchstone 1.1 / 2.0 grammar: a
// 1-port in RI, a 2-port in DB with a noise block, a 4-port in MA wrapped one
// matrix row per line, and a 2.0 file with keywords and a 12_21 order.

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('option line', () => {
    it('defaults to GHz S MA R 50', () => {
        const o = parseOptionLine('');
        expect([o.unit, o.param, o.format, o.r]).toEqual(['GHz', 'S', 'MA', null]);
    });
    it('is case-insensitive and order-free', () => {
        const o = parseOptionLine(' r 75 ri z khz');
        expect([o.unit, o.mult, o.param, o.format, o.r]).toEqual(['kHz', 1e3, 'Z', 'RI', 75]);
    });
    it('reads the port count from the extension', () => {
        expect(portsFromFilename('a.S2P')).toBe(2);
        expect(portsFromFilename('x.s12p')).toBe(12);
        expect(portsFromFilename('x.snp')).toBeNull();
    });
});

describe('conversions', () => {
    it('DB / MA → RI', () => {
        const a = fromDbAngle(-6.0206, 90);
        close(a[0], 0, 1e-9); close(a[1], 0.5, 1e-4);
        const b = fromMagAngle(2, 180);
        close(b[0], -2); close(b[1], 0, 1e-9);
    });

    it('inverts a complex matrix', () => {
        const m = Float64Array.from([1, 1, 2, 0, 0, -1, 3, 2]);
        const inv = matInv(m, 2)!;
        const id = matMul(m, inv, 2);
        [1, 0, 0, 0, 0, 0, 1, 0].forEach((v, k) => close(id[k], v, 1e-12));
        expect(matInv(new Float64Array(8), 2)).toBeNull();
    });

    it('Z → S: a 1-port resistor', () => {
        const s = zToS(Float64Array.from([25, 0]), 1, [50])!;
        close(s[0], -1 / 3); close(s[1], 0);
    });

    it('Z → S: a 50 Ω shunt resistor between two 50 Ω ports', () => {
        // Z11 = Z12 = Z21 = Z22 = 50 Ω gives S11 = S22 = −1/3, S21 = S12 = 2/3.
        const z = Float64Array.from([50, 0, 50, 0, 50, 0, 50, 0]);
        const s = zToS(z, 2, [50, 50])!;
        close(s[0], -1 / 3); close(s[2], 2 / 3); close(s[4], 2 / 3); close(s[6], -1 / 3);
    });

    it('Y → S agrees with Z → S on the same network', () => {
        const z = Float64Array.from([60, 10, 20, -5, 20, -5, 80, 30]);
        const y = matInv(z, 2)!;
        const a = zToS(z, 2, [50, 75])!, b = yToS(y, 2, [50, 75])!;
        for (let k = 0; k < 8; k++) close(a[k], b[k], 1e-9);
    });
});

describe('parser', () => {
    it('reads a 1-port in RI and keeps the leading comments', () => {
        const ts = parseTouchstone(read('resistor.s1p'), 'resistor.s1p');
        expect(ts.nPorts).toBe(1);
        expect(ts.freqs.length).toBe(5);
        expect(ts.freqs[0]).toBe(100e6);
        expect(ts.format).toBe('RI');
        expect(ts.comments[0]).toContain('Synthetic 1-port');
        const z = gammaToZ(entry(ts.s!, 1, 0, 0, 0), ts.refs[0]);
        close(z[0], 25, 1e-3); close(z[1], 0, 1e-9);
        expect(ts.warnings).toEqual([]);
    });

    it('reads a 2-port in DB with the S11 S21 S12 S22 order and a noise block', () => {
        const ts = parseTouchstone(read('amp.s2p'), 'amp.s2p');
        expect(ts.nPorts).toBe(2);
        expect(ts.freqs.length).toBe(3);
        expect(ts.format).toBe('DB');
        // S21 is the second pair in the file: 20 dB ∠150°.
        const s21 = entry(ts.s!, 2, 0, 1, 0);
        close(Math.hypot(...s21), 10, 1e-9);
        close((Math.atan2(s21[1], s21[0]) * 180) / Math.PI, 150, 1e-9);
        // S12 is the third: −30 dB.
        close(20 * Math.log10(Math.hypot(...entry(ts.s!, 2, 0, 0, 1))), -30, 1e-9);
        expect(ts.noise.length).toBe(2);
        expect(ts.noise[1].f).toBe(2e9);
        close(ts.noise[1].nfMin, 0.6);
        close(Math.hypot(...ts.noise[1].gOpt), 0.55);
        // v1 writes Rn normalised to R: 0.18 · 50 Ω.
        close(ts.noise[1].rn, 9);
        expect(ts.warnings).toEqual([]);
    });

    it('reads a 4-port whose frequencies wrap over four lines', () => {
        const ts = parseTouchstone(read('coupler.s4p'), 'coupler.s4p');
        expect(ts.nPorts).toBe(4);
        expect(Array.from(ts.freqs)).toEqual([1e9, 2e9]);
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                const v = entry(ts.s!, 4, 0, i, j);
                close(Math.hypot(...v), 0.1 * (i + 1) + 0.01 * (j + 1), 1e-9);
                close((Math.atan2(v[1], v[0]) * 180) / Math.PI, 10 * (i + 1) + (j + 1), 1e-9);
            }
        }
        close(Math.hypot(...entry(ts.s!, 4, 1, 3, 2)), 0.431, 1e-9);
    });

    it('reads a 2.0 file: keywords, per-port reference, 12_21 order, wrapped line, noise', () => {
        const ts = parseTouchstone(read('v2.s2p'), 'v2.s2p');
        expect(ts.version).toBe(2);
        expect(ts.nPorts).toBe(2);
        expect(ts.refs).toEqual([50, 75]);
        expect(ts.twoPortOrder).toBe('12_21');
        expect(ts.freqs.length).toBe(2);
        // 12_21: the second pair is S12.
        close(entry(ts.s!, 2, 0, 0, 1)[0], 0.2);
        close(entry(ts.s!, 2, 0, 1, 0)[0], 0.3);
        close(entry(ts.s!, 2, 1, 1, 1)[1], 0.1);
        expect(ts.noise.length).toBe(1);
        // v2 writes Rn in ohms.
        close(ts.noise[0].rn, 15);
        expect(ts.warnings).toEqual([]);
    });

    it('fills a symmetric matrix from a v2 Lower format', () => {
        const text = [
            '[Version] 2.0', '# GHz S RI R 50', '[Number of Ports] 3', '[Number of Frequencies] 1',
            '[Matrix Format] Lower', '[Network Data]',
            '1  0.11 0', '   0.21 0  0.22 0', '   0.31 0  0.32 0  0.33 0', '[End]',
        ].join('\n');
        const ts = parseTouchstone(text, 'x.s3p');
        expect(ts.matrixFormat).toBe('Lower');
        close(entry(ts.s!, 3, 0, 0, 2)[0], 0.31);
        close(entry(ts.s!, 3, 0, 2, 0)[0], 0.31);
        close(entry(ts.s!, 3, 0, 1, 2)[0], 0.32);
    });

    it('de-normalises v1 Z data and converts it to S', () => {
        // z = 0.5 normalised to 50 Ω is a 25 Ω resistor: Γ = −1/3.
        const ts = parseTouchstone('# MHz Z RI R 50\n1 0.5 0\n2 0.5 0\n', 'r.s1p');
        close(ts.raw[0], 25);
        close(ts.s![0], -1 / 3);
    });

    it('infers the port count of an .snp', () => {
        const ts = parseTouchstone(read('coupler.s4p'), 'coupler.snp');
        expect(ts.nPorts).toBe(4);
        expect(ts.warnings).toContain('portsInferred');
    });

    it('caps the number of stored points', () => {
        const lines = ['# Hz S RI'];
        for (let k = 1; k <= 50; k++) lines.push(`${k} 0.5 0`);
        const ts = parseTouchstone(lines.join('\n'), 'a.s1p', { maxValues: 20 });
        expect(ts.freqs.length).toBe(10);
        expect(ts.truncated).toBe(true);
    });

    it('rejects text that is not Touchstone', () => {
        const prose = Array.from({ length: 30 }, (_, i) => `This is line ${i} of a README.`).join('\n');
        expect(() => parseTouchstone(prose, 'readme.s2p')).toThrow('NOT_TOUCHSTONE');
        expect(() => parseTouchstone('! only a comment\n', 'x.s2p')).toThrow();
    });

    it('flags a trailing incomplete record', () => {
        const ts = parseTouchstone('# GHz S MA\n1 0.1 0 0.9 0 0.9 0 0.1 0\n2 0.1 0 0.9\n', 'x.s2p');
        expect(ts.freqs.length).toBe(1);
        expect(ts.warnings).toContain('incomplete');
    });
});

describe('derived quantities', () => {
    it('VSWR and return loss', () => {
        close(vswr(1 / 3), 2);
        close(vswr(0), 1);
        expect(vswr(1)).toBe(Infinity);
        close(returnLoss(0.1), 20);
    });

    it('group delay of a linear-phase line is its length', () => {
        // A matched delay line: S21 = e^{−jωτ}, τ = 1.5 ns, 1–10 GHz.
        const tau = 1.5e-9;
        const nf = 201;
        const freqs = new Float64Array(nf);
        const arr = new Float64Array(nf * 8);
        for (let k = 0; k < nf; k++) {
            const f = 1e9 + (9e9 * k) / (nf - 1);
            freqs[k] = f;
            const ph = -2 * Math.PI * f * tau;
            arr[8 * k + 4] = Math.cos(ph);
            arr[8 * k + 5] = Math.sin(ph);
        }
        const tr = extractTrace(arr, 2, nf, 1, 0);
        const gd = groupDelay(tr, freqs);
        for (const v of gd) close(v, tau, 1e-15);
        // Unwrapped phase falls monotonically, wrapped stays in ±180°.
        const up = phaseDeg(tr, true), wp = phaseDeg(tr, false);
        for (let k = 1; k < nf; k++) expect(up[k]).toBeLessThan(up[k - 1]);
        for (const v of wp) expect(Math.abs(v)).toBeLessThanOrEqual(180 + 1e-9);
        const cache = createTraceCache(arr, 2, freqs);
        expect(cache.delay(1, 0)).toBe(cache.delay(1, 0));
    });

    it('unwraps a sawtooth', () => {
        const u = unwrap(Float64Array.from([3, -3, 3 - 2 * Math.PI + 0.1]));
        close(u[1], -3 + 2 * Math.PI);
    });

    it('stability of a unilateral matched amplifier is unconditional', () => {
        // S11 = S22 = 0, S12 = 0.01, S21 = 10: K = (1 + 0.01) / (2·0.1) = 5.05
        const s = Float64Array.from([0, 0, 0.01, 0, 10, 0, 0, 0]);
        const st = stability2(s, 1);
        close(st.k[0], 5.05, 1e-9);
        close(st.delta[0], 0.1, 1e-9);
        expect(st.mu[0]).toBeGreaterThan(1);
    });

    it('finds the nearest frequency', () => {
        const f = Float64Array.from([1, 2, 4, 8]);
        expect(nearestIndex(f, 0)).toBe(0);
        expect(nearestIndex(f, 3.1)).toBe(2);
        expect(nearestIndex(f, 100)).toBe(3);
    });
});

describe('formatting and palette', () => {
    it('formats numbers and frequencies', () => {
        expect(fmtNum(1.23456789, 4)).toBe('1.235');
        expect(fmtNum(2.5, 4)).toBe('2.5');
        expect(fmtFreq(2.45e9)).toBe('2.45 GHz');
        expect(fmtFreq(100e6)).toBe('100 MHz');
    });

    it('gives every trace of an 8-port a distinct style', () => {
        const seen = new Set<string>();
        for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
            const s = traceStyle(i, j, 8);
            seen.add(`${s.color}|${s.dash.join(',')}`);
        }
        expect(seen.size).toBe(64);
    });
});

describe('axes a few ulps wide (PA-206)', () => {
    it('draws two frequencies 1 ulp apart and dB values 2 ulps apart without stalling', () => {
        const f0 = 1e9;
        const f1 = f0 + 2 ** -22; // 1 ulp at 1e9
        const y0 = 6000;
        const y1 = y0 + 2 * 2 ** -40; // 2 ulps at 6000
        const { ctx, calls } = countingContext();
        const t0 = performance.now();
        const geometry = drawXYPlot(ctx, 800, 400, {
            freqs: new Float64Array([f0, f1]),
            series: [{ id: 's21', y: new Float64Array([y0, y1]), color: '#fff', dash: [] }],
            logX: false,
            yLabel: 'dB',
            xLabel: 'f',
            hoverIndex: null,
            pointer: null,
        });
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(geometry).not.toBeNull();
        expect(calls.get('fillText') ?? 0).toBeLessThan(100);
    });
});

describe('port count from [Number of Ports] (PA-207)', () => {
    const v2 = (ports: number, points: number) => {
        const lines = ['[Version] 2.0', '# GHz S RI R 50', `[Number of Ports] ${ports}`, '[Network Data]'];
        for (let p = 0; p < points; p++) {
            const vals: string[] = [String(1 + p)];
            for (let k = 0; k < ports * ports; k++) vals.push(k % (ports + 1) === 0 ? '0.5 0' : '0 0');
            lines.push(vals.join(' '));
        }
        lines.push('[End]');
        return lines.join('\n');
    };

    it('refuses a count above the limit before doing any matrix work', () => {
        const t0 = performance.now();
        expect(() => parseTouchstone(v2(300, 1), 'big.snp')).toThrow('TOO_MANY_PORTS:300');
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(portsFromFilename('x.s65p')).toBeNull();
        expect(MAX_PORTS).toBe(64);
    });

    it('still reads a 64-port file with one point', () => {
        const ts = parseTouchstone(v2(64, 1), 'big.snp');
        expect(ts.nPorts).toBe(64);
        expect(ts.freqs).toHaveLength(1);
    });
});
