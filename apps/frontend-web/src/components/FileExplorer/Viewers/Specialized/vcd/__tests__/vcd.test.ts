import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_SCOPE_DEPTH, MAX_VAR_WIDTH, VcdError, countVars, indexAt, parseTimescale, parseVcd, valueAt, varPath, type VcdFile } from '../vcdParser';
import {
    MAX_FORMAT_BITS, MAX_FORMAT_CHARS, extendBits, formatBits, formatReal, formatTime, formatTimeIn, formatValue, niceStep, pickUnit, rowValues, rowWindow, valueClass,
} from '../vcdFormat';
import { drawWaves, segments } from '../vcdDraw';
import { countingContext } from '../../../Common/__tests__/fakeCanvas';

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');

const byPath = (f: VcdFile, path: string) => {
    const v = f.vars.find(x => varPath(x) === path);
    if (!v) throw new Error(`no var ${path}`);
    return { v, w: f.waves.get(v.id)! };
};

describe('header', () => {
    const f = parseVcd(fixture('counter.vcd'));

    it('reads date, version and timescale', () => {
        expect(f.date).toContain('2026');
        expect(f.version).toBe('Icarus Verilog');
        expect(f.timescale).toEqual({ mag: 1, unit: 'ns', seconds: 1e-9 });
    });

    it('builds the scope tree with types', () => {
        expect(f.root.scopes.map(s => s.name)).toEqual(['tb']);
        const tb = f.root.scopes[0];
        expect(tb.scopes.map(s => [s.name, s.type])).toEqual([['dut', 'module'], ['t_reset', 'task']]);
        expect(tb.scopes[0].path).toBe('tb.dut');
        expect(f.vars.length).toBe(11);
    });

    it('splits the bit range off the reference', () => {
        const { v } = byPath(f, 'tb.count[7:0]');
        expect(v.name).toBe('count');
        expect(v.range).toBe('[7:0]');
        expect(v.width).toBe(8);
        expect(v.type).toBe('reg');
    });

    it('shares one change list between aliases', () => {
        const a = byPath(f, 'tb.clk');
        const b = byPath(f, 'tb.dut.clk');
        expect(a.w).toBe(b.w);
        expect(byPath(f, 'tb.dut.q[7:0]').w).toBe(byPath(f, 'tb.count[7:0]').w);
        expect(f.waves.size).toBe(9);
    });

    it('reads the timescale in every spelling', () => {
        expect(parseTimescale('1ns')).toEqual({ mag: 1, unit: 'ns', seconds: 1e-9 });
        expect(parseTimescale(' 10 ps ')?.seconds).toBeCloseTo(1e-11, 20);
        expect(parseTimescale('100us')?.unit).toBe('us');
        expect(parseTimescale('1 µs')?.unit).toBe('us');
        expect(parseTimescale('1 fs')?.seconds).toBe(1e-15);
        expect(parseTimescale('3 ns')).toBeNull();
        const tiny = parseVcd(fixture('tiny.vcd'));
        expect(tiny.timescale).toEqual({ mag: 10, unit: 'ps', seconds: 1e-11 });
    });
});

describe('value changes', () => {
    const f = parseVcd(fixture('counter.vcd'));

    it('records scalar changes with their times', () => {
        const { w } = byPath(f, 'tb.clk');
        expect(w.kind).toBe('bit');
        expect([...w.times]).toEqual([0, 5, 10, 15, 20, 25, 25, 30]);
        expect(valueAt(w, 0)).toBe('0');
        expect(valueAt(w, 7)).toBe('1');
        expect(valueAt(w, 10)).toBe('0');
        // $dumpoff writes x for everything
        expect(valueAt(w, 27)).toBe('x');
        expect(valueAt(w, 99)).toBe('0');
    });

    it('lower-cases scalar x/z and keeps vector text', () => {
        expect(valueAt(byPath(f, 'tb.dut.oe').w, 0)).toBe('z');
        expect(valueAt(byPath(f, 'tb.dut.oe').w, 12)).toBe('x');
        expect(valueAt(byPath(f, 'tb.dut.oe').w, 20)).toBe('1');
        const bus = byPath(f, 'tb.dut.bus[3:0]').w;
        expect(bus.kind).toBe('vec');
        expect(valueAt(bus, 0)).toBe('zzzz');
        expect(valueAt(bus, 11)).toBe('1010');
        expect(valueAt(bus, 20)).toBe('1x10');
    });

    it('reads real values, both prefixes', () => {
        const { w } = byPath(f, 'tb.vref');
        expect(w.kind).toBe('real');
        expect(valueAt(w, 0)).toBe('0');
        expect(valueAt(w, 10)).toBe('1.5');
        expect(Number(valueAt(w, 21))).toBeCloseTo(-0.00225);
    });

    it('answers before-the-first-change as null', () => {
        const tiny = parseVcd(fixture('tiny.vcd'));
        const w = tiny.waves.get('a')!;
        expect(valueAt(w, -1)).toBeNull();
        expect(indexAt(w, 2.9)).toBe(0);
        expect(indexAt(w, 3)).toBe(1);
        expect(tiny.endTime).toBe(3);
    });

    it('tracks start / end time and the change count', () => {
        expect(f.startTime).toBe(0);
        expect(f.endTime).toBe(30);
        expect(f.changeCount).toBeGreaterThan(20);
        expect(f.truncated).toBeNull();
    });

    it('stops at the change cap with a flag', () => {
        const capped = parseVcd(fixture('counter.vcd'), { maxChanges: 5 });
        expect(capped.changeCount).toBe(5);
        expect(capped.truncated).toBe('changes');
    });

    it('gives the same result when fed in tiny slices', () => {
        const sliced = parseVcd(fixture('counter.vcd'), { chunk: 7 });
        expect(sliced.changeCount).toBe(f.changeCount);
        expect([...byPath(sliced, 'tb.clk').w.times]).toEqual([...byPath(f, 'tb.clk').w.times]);
    });

    it('rejects text that is not a VCD', () => {
        expect(() => parseVcd('BEGIN:VCARD\nVERSION:3.0\nEND:VCARD\n')).toThrow(VcdError);
        expect(() => parseVcd('$comment only $end\n')).toThrow(/NOT_VCD/);
        expect(() => parseVcd('$timescale 1ns $end $enddefinitions $end #0')).toThrow(/NO_SIGNALS/);
    });

    it('keeps a 1-bit signal written as a vector', () => {
        const f2 = parseVcd('$scope module m $end $var wire 1 ! a $end $upscope $end $enddefinitions $end #0 b1 ! #1 b0 !');
        const w = f2.waves.get('!')!;
        expect(valueAt(w, 0)).toBe('1');
        expect(valueAt(w, 1)).toBe('0');
    });
});

describe('radix formatting', () => {
    it('left-extends per the standard', () => {
        expect(extendBits('1', 4)).toBe('0001');
        expect(extendBits('x1', 4)).toBe('xxx1');
        expect(extendBits('z', 3)).toBe('zzz');
        expect(extendBits('110011', 4)).toBe('0011');
    });

    it('formats hex with x/z nibbles', () => {
        expect(formatBits('10100101', 8, 'hex')).toBe('a5');
        expect(formatBits('1', 8, 'hex')).toBe('01');
        expect(formatBits('xxxx0001', 8, 'hex')).toBe('x1');
        expect(formatBits('1x100000', 8, 'hex')).toBe('X0');
        expect(formatBits('zzzz', 4, 'hex')).toBe('z');
        expect(formatBits('10z1', 4, 'hex')).toBe('Z');
        expect(formatBits('101', 3, 'hex')).toBe('5');
    });

    it('formats decimal, signed and wide values', () => {
        expect(formatBits('11111111', 8, 'dec')).toBe('255');
        expect(formatBits('11111111', 8, 'sdec')).toBe('-1');
        expect(formatBits('10000000', 8, 'sdec')).toBe('-128');
        expect(formatBits('01111111', 8, 'sdec')).toBe('127');
        expect(formatBits('1x', 2, 'dec')).toBe('x');
        expect(formatBits('zz', 2, 'dec')).toBe('z');
        expect(formatBits('1'.repeat(64), 64, 'dec')).toBe('18446744073709551615');
        expect(formatBits('1'.repeat(64), 64, 'sdec')).toBe('-1');
        expect(formatBits('1010', 4, 'bin')).toBe('1010');
    });

    it('formats reals and bits', () => {
        expect(formatReal('1.5')).toBe('1.5');
        expect(formatReal('3')).toBe('3');
        expect(formatReal('0.333333333')).toBe('0.333333');
        expect(formatReal('abc')).toBe('abc');
        expect(formatValue('bit', 1, 'h', 'hex')).toBe('1');
        expect(formatValue('real', 64, '-2.25e-3', 'hex')).toBe('-0.00225');
    });

    it('classifies values for colour', () => {
        expect(valueClass('bit', '1')).toBe('1');
        expect(valueClass('bit', 'z')).toBe('z');
        expect(valueClass('bit', 'u')).toBe('x');
        expect(valueClass('vec', '1010')).toBe('v');
        expect(valueClass('vec', 'zzzz')).toBe('z');
        expect(valueClass('vec', '1x10')).toBe('x');
        expect(valueClass('real', 'nan')).toBe('v');
    });
});

describe('time formatting', () => {
    const ns = parseTimescale('1 ns');
    const ps10 = parseTimescale('10 ps');

    it('picks 1-2-5 steps', () => {
        expect(niceStep(0.3)).toBeCloseTo(0.5);
        expect(niceStep(3)).toBe(5);
        expect(niceStep(11)).toBe(20);
        expect(niceStep(100)).toBe(100);
    });

    it('labels the ruler in a readable unit', () => {
        const u = pickUnit(ps10, 50); // 500 ps per step
        expect(u.label).toBe('ns');
        expect(formatTimeIn(150, u)).toBe('1.5 ns');
        const u2 = pickUnit(ns, 2000);
        expect(u2.label).toBe('µs');
        expect(formatTimeIn(4000, u2)).toBe('4 µs');
        const bare = pickUnit(null, 10);
        expect(formatTimeIn(30, bare)).toBe('30');
    });

    it('prints a single time', () => {
        expect(formatTime(1500, ns)).toBe('1.5 µs');
        expect(formatTime(12, ns)).toBe('12 ns');
        expect(formatTime(0, ns)).toBe('0 ns');
        expect(formatTime(3, ps10)).toBe('30 ps');
        expect(formatTime(7, null)).toBe('7');
    });
});

describe('segments', () => {
    it('splits a clock into runs and packs dense edges', () => {
        const f = parseVcd(fixture('counter.vcd'));
        const w = byPath(f, 'tb.clk').w;
        // 10 px per ns over 0..30
        const s = segments(w, 0, 10, 300);
        expect(s.filter(x => !x.dense).map(x => [Math.round(x.x0), Math.round(x.x1)])).toEqual([
            [0, 50], [50, 100], [100, 150], [150, 200], [200, 250], [250, 300],
        ]);
        // Zoomed far out: 5 edges collapse into dense pixels.
        const out = segments(w, 0, 0.05, 100);
        expect(out.some(x => x.dense)).toBe(true);
        expect(out.length).toBeLessThan(6);
    });

    it('treats several changes at one instant as one transition', () => {
        const f = parseVcd('$scope module m $end $var wire 1 ! a $end $upscope $end $enddefinitions $end #0 x! 0! #10 1!');
        const s = segments(f.waves.get('!')!, 0, 1, 20);
        expect(s.some(x => x.dense)).toBe(false);
        expect(s.map(x => x.idx)).toEqual([1, 2]);
    });

    it('handles a huge dump zoomed out in pixel-bounded work', () => {
        let text = '$scope module m $end $var wire 1 ! clk $end $upscope $end $enddefinitions $end\n';
        const parts: string[] = [];
        for (let i = 0; i < 200000; i++) parts.push(`#${i}\n${i & 1}!`);
        text += parts.join('\n');
        const f = parseVcd(text);
        const s = segments(f.waves.get('!')!, 0, 1000 / 200000, 1000);
        expect(s.length).toBeLessThan(10);
        expect(s[0].dense).toBe(true);
    });
});

describe('ruler past 1.1e15 ticks (PA-235)', () => {
    it('draws the grid, ruler and minor ticks at t = 1.2e15, fully zoomed in, and returns', () => {
        // k = 400 px/tick: step 0.5, minor 0.1, and 1.2e15 + 0.1 === 1.2e15.
        const { ctx, calls } = countingContext();
        const t0 = performance.now();
        drawWaves(ctx, {
            w: 800, h: 300, t0: 1.2e15, k: 400, scrollTop: 0, rows: [], radix: 'hex',
            cursor: null, selected: -1, timescale: null, endTime: 1.2e15 + 10,
        });
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(calls.get('moveTo') ?? 0).toBeLessThan(1000);
    });

    it('still draws every major and minor tick on an ordinary view', () => {
        const { ctx, calls } = countingContext();
        drawWaves(ctx, {
            w: 900, h: 300, t0: 0, k: 1, scrollTop: 0, rows: [], radix: 'hex',
            cursor: null, selected: -1, timescale: null, endTime: 900,
        });
        // step 100 (0..900: 10 majors, labelled), minor 20 (0..900: 46).
        expect(calls.get('fillText')).toBe(10);
        expect(calls.get('moveTo')).toBe(10 + 10 + 46 + 1);
    });
});

describe('scope nesting (SD-85)', () => {
    const nested = (depth: number) => [
        '$timescale 1ns $end',
        ...Array.from({ length: depth }, (_, i) => `$scope module m${i} $end`),
        '$var wire 1 ! deep $end',
        ...Array.from({ length: depth }, () => '$upscope $end'),
        '$var wire 1 " after $end',
        '$enddefinitions $end',
        '#0', '1!', '0"',
    ].join('\n');

    it('keeps 100000 nested scopes off the call stack', () => {
        const f = parseVcd(nested(100_000));
        // Both vars are there; the deep one sits in the deepest scope that was kept.
        expect(f.vars.map(v => v.name)).toEqual(['deep', 'after']);
        let depth = 0;
        for (let s = f.root; s.scopes.length; s = s.scopes[0]) depth++;
        expect(depth).toBe(MAX_SCOPE_DEPTH);
        expect(f.vars[1].scope).toBe(f.root);
        expect(countVars(f.root)).toBe(2);
    });

    it('counts a scope chain thousands deep without recursing', () => {
        const root = { name: '', type: 'root', path: '', parent: null, scopes: [], vars: [] } as unknown as Parameters<typeof countVars>[0];
        let cur = root;
        for (let i = 0; i < 200_000; i++) {
            const c = { name: 'x', type: 'module', path: 'x', parent: cur, scopes: [], vars: [{}] } as unknown as typeof root;
            cur.scopes.push(c);
            cur = c;
        }
        expect(countVars(root)).toBe(200_000);
    });
});

describe('declared bit width (SE-11)', () => {
    /** 20 vectors of the declared width, each with a short value and a few segments. */
    const wide = (width: number) => [
        '$timescale 1ns $end', '$scope module m $end',
        ...Array.from({ length: 20 }, (_, i) => `$var wire ${width} v${i} bus${i} $end`),
        '$upscope $end', '$enddefinitions $end',
        '#0', ...Array.from({ length: 20 }, (_, i) => `b1010 v${i}`),
        '#10', ...Array.from({ length: 20 }, (_, i) => `b1 v${i}`),
        '#20', ...Array.from({ length: 20 }, (_, i) => `bx v${i}`),
        '#30', ...Array.from({ length: 20 }, (_, i) => `b11 v${i}`),
    ].join('\n');

    it('cuts a declared width at MAX_VAR_WIDTH and keeps ordinary ones', () => {
        for (const declared of [100_000, 1_000_000, 4_000_000, 1e12]) {
            const f = parseVcd(wide(declared));
            expect(f.vars[0].width).toBe(MAX_VAR_WIDTH);
            expect(f.waves.get('v0')!.width).toBe(MAX_VAR_WIDTH);
        }
        const normal = parseVcd(wide(1024));
        expect(normal.vars[0].width).toBe(1024);
        expect(parseVcd(wide(0)).vars[0].width).toBe(1);
        expect(parseVcd(wide(MAX_VAR_WIDTH)).vars[0].width).toBe(MAX_VAR_WIDTH);
    });

    it('formats a value of a very wide signal in a bounded string and time', () => {
        for (const radix of ['hex', 'bin', 'dec', 'sdec'] as const) {
            const t0 = performance.now();
            let out = '';
            for (let i = 0; i < 20; i++) out = formatBits('1010', 4_000_000, radix);
            expect(performance.now() - t0).toBeLessThan(500);
            expect(out.startsWith('…')).toBe(true);
            expect(out.length).toBeLessThanOrEqual(MAX_FORMAT_BITS + 1);
        }
    });

    it('does not walk a long value token either', () => {
        const long = '1'.repeat(2_000_000);
        const t0 = performance.now();
        const out = formatBits(long, 2_000_000, 'hex');
        expect(performance.now() - t0).toBeLessThan(200);
        expect(out).toBe('…' + 'f'.repeat(MAX_FORMAT_BITS / 4));
        expect(valueClass('vec', long)).toBe('v');
        expect(valueClass('vec', 'x' + long)).toBe('v');
    });

    it('cuts a long string or real value before it is parsed or measured', () => {
        const long = 'a'.repeat(2_000_000);
        const t0 = performance.now();
        let out = '';
        for (let i = 0; i < 20; i++) out = formatValue('real', 1, long, 'hex');
        expect(performance.now() - t0).toBeLessThan(200);
        expect(out).toBe('a'.repeat(MAX_FORMAT_CHARS) + '…');
        // Reals and short strings are as they were.
        expect(formatReal('a'.repeat(MAX_FORMAT_CHARS))).toBe('a'.repeat(MAX_FORMAT_CHARS));
        expect(formatReal('hello')).toBe('hello');
        expect(formatReal('0.' + '3'.repeat(MAX_FORMAT_CHARS - 2))).toBe('0.333333');
    });

    it('lets one frame of a dump of file-long string values finish in a bounded time', () => {
        const src = [
            '$timescale 1ns $end', '$scope module m $end', '$var string 1 ! s $end', '$upscope $end', '$enddefinitions $end',
            '#0', 's' + 'q'.repeat(1_000_000) + ' !', '#10', 's' + 'r'.repeat(1_000_000) + ' !', '#20', 's' + 'z'.repeat(1_000_000) + ' !',
        ].join('\n');
        const f = parseVcd(src);
        const rows = f.vars.map(v => ({ v, wave: f.waves.get(v.id)! }));
        const widths: number[] = [];
        const { ctx } = countingContext();
        const measure = ctx.measureText.bind(ctx);
        ctx.measureText = (s: string) => { widths.push(s.length); return measure(s); };
        const t0 = performance.now();
        drawWaves(ctx, {
            w: 1200, h: 200, t0: 0, k: 20, scrollTop: 0, rows, radix: 'hex',
            cursor: 15, selected: -1, timescale: f.timescale, endTime: 40,
        });
        expect(performance.now() - t0).toBeLessThan(300);
        expect(Math.max(0, ...widths)).toBeLessThanOrEqual(MAX_FORMAT_CHARS + 1);
    });

    it('marks what was cut and leaves a value that fits alone', () => {
        // The low MAX_FORMAT_BITS bits are what is shown, so a short value reads as itself, zero-extended.
        expect(formatBits('1010', 8192, 'bin')).toBe('…' + '0'.repeat(MAX_FORMAT_BITS - 4) + '1010');
        expect(formatBits('1010', 8192, 'hex')).toBe('…' + '0'.repeat(MAX_FORMAT_BITS / 4 - 1) + 'a');
        expect(formatBits('x1', 8192, 'hex')).toBe('…' + 'x'.repeat(MAX_FORMAT_BITS / 4 - 1) + 'X');
        expect(formatBits('1010', MAX_FORMAT_BITS, 'bin')).toBe('0'.repeat(MAX_FORMAT_BITS - 4) + '1010');
        expect(formatBits('1010', MAX_FORMAT_BITS, 'bin').startsWith('…')).toBe(false);
        expect(formatBits('10100101', 8, 'hex')).toBe('a5');
        expect(extendBits('110011', 4)).toBe('0011');
    });

    it('lets one frame of a wide-signal dump finish in a bounded time', () => {
        const f = parseVcd(wide(1_000_000));
        const rows = f.vars.map(v => ({ v, wave: f.waves.get(v.id)! }));
        const { ctx, calls } = countingContext();
        const t0 = performance.now();
        for (const radix of ['hex', 'dec', 'bin'] as const) {
            drawWaves(ctx, {
                w: 1200, h: 800, t0: 0, k: 20, scrollTop: 0, rows, radix,
                cursor: 15, selected: -1, timescale: f.timescale, endTime: 40,
            });
        }
        expect(performance.now() - t0).toBeLessThan(300);
        expect(calls.get('fillText') ?? 0).toBeGreaterThan(0);
    });
});

describe('value labels of the rows in view (47f)', () => {
    const f = parseVcd(fixture('counter.vcd'));
    const one = byPath(f, f.vars.map(varPath)[0]);
    const row = { v: one.v, wave: one.w };

    it('formats only the rows in the window', () => {
        const rows = Array.from({ length: 1000 }, () => row);
        const mid = Math.floor((f.startTime + f.endTime) / 2);
        const [from, to] = rowWindow(2400, 480, rows.length, 24);
        const labels = rowValues(rows, from, to, mid, 'hex');
        expect(labels.filter(l => l !== '')).toHaveLength(to - from);
        expect(to - from).toBeLessThan(80);
        expect(labels[0]).toBe('');
        expect(labels[from + 1]).not.toBe('');
        expect(labels[999]).toBe('');
    });

    it('gives the same labels as before for the rows in view', () => {
        const rows = f.vars.map(v => ({ v, wave: f.waves.get(v.id)! }));
        const t = f.endTime;
        const all = rowValues(rows, 0, rows.length, t, 'bin');
        expect(all.some(l => l !== '')).toBe(true);
        expect(rowValues(rows, 0, rows.length, null, 'bin').every(l => l === '')).toBe(true);
    });

    it('keeps the window inside the list', () => {
        expect(rowWindow(0, 600, 5, 24)).toEqual([0, 5]);
        expect(rowWindow(99_999, 600, 10, 24)).toEqual([10, 10]);
    });
});
