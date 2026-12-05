import type { OudDia, OudTrain } from './oudia';

// The train graph of one OuDia diagram: time across, stations down, one polyline
// per train. Lines are merged into one path per train type so a diagram of two
// thousand trains is a handful of SVG elements.

export interface DiagramPaths {
    /** Path data per train type index. */
    byType: Map<number, string>;
    minHour: number;
    maxHour: number;
}

const DAY = 86400;

type Run = Array<[number, number]>;

/** The train's timed points in travel order, split where the route breaks. Times keep climbing past midnight. */
function runsOf(train: OudTrain, stationCount: number, up: boolean): Run[] {
    const runs: Run[] = [];
    let cur: Run | null = null;
    let offset = 0;
    let prev = -1;
    const point = (sec: number, st: number) => {
        let t = sec + offset;
        if (prev >= 0 && t < prev - 60) { offset += DAY; t = sec + offset; }
        prev = t;
        if (!cur) { cur = []; runs.push(cur); }
        cur.push([t, st]);
    };
    for (let k = 0; k < train.stops.length && k < stationCount; k++) {
        const st = up ? stationCount - 1 - k : k;
        const s = train.stops[k];
        if (s.kind === 1) {
            if (s.arr !== null) point(s.arr, st);
            if (s.dep !== null && s.dep !== s.arr) point(s.dep, st);
        } else if (s.kind === 2) {
            if (s.dep !== null) point(s.dep, st);
        } else {
            cur = null;
        }
    }
    return runs;
}

export function buildDiagram(dia: OudDia, stationCount: number, pxPerHour: number, rowHeight: number): DiagramPaths {
    const all: Array<{ type: number; runs: Run[] }> = [];
    let min = Infinity;
    let max = -Infinity;
    for (const [list, up] of [[dia.down, false], [dia.up, true]] as const) {
        for (const train of list) {
            const runs = runsOf(train, stationCount, up);
            for (const run of runs) for (const [t] of run) { if (t < min) min = t; if (t > max) max = t; }
            all.push({ type: train.type, runs });
        }
    }
    if (!Number.isFinite(min)) { min = 0; max = 3600; }
    const minHour = Math.floor(min / 3600);
    const maxHour = Math.max(minHour + 1, Math.ceil(max / 3600));
    const byType = new Map<number, string>();
    for (const { type, runs } of all) {
        let d = byType.get(type) ?? '';
        for (const run of runs) {
            run.forEach(([t, st], i) => {
                d += `${i === 0 ? 'M' : 'L'}${(((t / 3600) - minHour) * pxPerHour).toFixed(1)} ${(st * rowHeight).toFixed(1)}`;
            });
        }
        byType.set(type, d);
    }
    return { byType, minHour, maxHour };
}
