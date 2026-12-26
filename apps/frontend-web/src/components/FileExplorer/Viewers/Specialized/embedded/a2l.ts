/**
 * ASAM MCD-2 MC (A2L): the calibration description of an ECU. Blocks are
 * `/begin KIND … /end KIND`; the measurements, characteristics (calibratable
 * parameters) and conversion methods are listed, every other block is counted.
 */

import { EmbeddedError } from './error';

export interface A2lMeasurement {
    name: string;
    description: string;
    dataType: string;
    conversion: string;
    unit: string;
    min: string;
    max: string;
    address: string;
}

export interface A2lCharacteristic {
    name: string;
    description: string;
    type: string;
    address: string;
    conversion: string;
    unit: string;
    min: string;
    max: string;
}

export interface A2lMethod {
    name: string;
    description: string;
    type: string;
    format: string;
    unit: string;
}

export interface A2lDoc {
    version?: string;
    project?: string;
    module?: string;
    measurements: A2lMeasurement[];
    characteristics: A2lCharacteristic[];
    methods: A2lMethod[];
    /** Block kinds and how many of each: [kind, count], most first. */
    blocks: [string, number][];
}

const MAX_ROWS = 100_000;
const KEEP = new Set(['MEASUREMENT', 'CHARACTERISTIC', 'COMPU_METHOD', 'PROJECT', 'MODULE']);

/** Words and strings; comments dropped. */
function* tokens(src: string): Generator<string> {
    const n = src.length;
    let i = 0;
    while (i < n) {
        const c = src.charCodeAt(i);
        if (c <= 32) { i++; continue; }
        if (c === 47 && src.charCodeAt(i + 1) === 42) { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
        if (c === 47 && src.charCodeAt(i + 1) === 47) { while (i < n && src.charCodeAt(i) !== 10) i++; continue; }
        if (c === 34) {
            let j = i + 1;
            let s = '';
            while (j < n) {
                if (src.charCodeAt(j) === 34) { if (src.charCodeAt(j + 1) === 34) { s += '"'; j += 2; continue; } break; }
                if (src.charCodeAt(j) === 92 && j + 1 < n) j++;
                s += src[j++];
            }
            yield `"${s}`;
            i = j + 1;
            continue;
        }
        let j = i;
        while (j < n && src.charCodeAt(j) > 32) j++;
        yield src.slice(i, j);
        i = j;
    }
}

const str = (t: string | undefined): string => (t === undefined ? '' : t.startsWith('"') ? t.slice(1) : t);

export function parseA2l(bytes: Uint8Array): A2lDoc {
    const src = new TextDecoder('latin1').decode(bytes);
    if (!/\/begin\s+(PROJECT|MODULE)/.test(src.slice(0, 1 << 20)) && !/ASAP2_VERSION/.test(src.slice(0, 1 << 16))) throw new EmbeddedError('notA2l');
    const stack: { kind: string; args: string[] }[] = [];
    const root: string[] = [];
    const counts = new Map<string, number>();
    const meas: A2lMeasurement[] = [];
    const chars: A2lCharacteristic[] = [];
    const methods: A2lMethod[] = [];
    let project: string | undefined, module: string | undefined;
    const rawM: string[][] = [];
    const rawC: string[][] = [];
    let pendingBegin = false;
    let pendingEnd = false;
    for (const tok of tokens(src)) {
        if (pendingBegin) {
            pendingBegin = false;
            stack.push({ kind: tok, args: [] });
            continue;
        }
        if (pendingEnd) {
            pendingEnd = false;
            const top = stack.pop();
            if (!top) continue;
            counts.set(top.kind, (counts.get(top.kind) ?? 0) + 1);
            const a = top.args;
            if (top.kind === 'MEASUREMENT' && meas.length + rawM.length < MAX_ROWS) rawM.push(a);
            else if (top.kind === 'CHARACTERISTIC' && chars.length + rawC.length < MAX_ROWS) rawC.push(a);
            else if (top.kind === 'COMPU_METHOD' && methods.length < MAX_ROWS) methods.push({ name: str(a[0]), description: str(a[1]), type: str(a[2]), format: str(a[3]), unit: str(a[4]) });
            else if (top.kind === 'PROJECT') project = str(a[0]);
            else if (top.kind === 'MODULE') module = str(a[0]);
            continue;
        }
        if (tok === '/begin') { pendingBegin = true; continue; }
        if (tok === '/end') { pendingEnd = true; continue; }
        const top = stack[stack.length - 1];
        if (!top) { if (root.length < 24) root.push(tok); continue; }
        if (KEEP.has(top.kind) && top.args.length < 48) top.args.push(tok);
    }
    const unitOf = new Map(methods.map(m => [m.name, m.unit]));
    const after = (a: string[], key: string): string => { const i = a.indexOf(key); return i >= 0 ? str(a[i + 1]) : ''; };
    for (const a of rawM) {
        meas.push({
            name: str(a[0]), description: str(a[1]), dataType: str(a[2]), conversion: str(a[3]), unit: unitOf.get(str(a[3])) ?? '',
            min: str(a[6]), max: str(a[7]), address: after(a, 'ECU_ADDRESS'),
        });
    }
    for (const a of rawC) {
        chars.push({
            name: str(a[0]), description: str(a[1]), type: str(a[2]), address: str(a[3]), conversion: str(a[6]), unit: unitOf.get(str(a[6])) ?? '',
            min: str(a[7]), max: str(a[8]),
        });
    }
    const v = root.indexOf('ASAP2_VERSION');
    return {
        version: v >= 0 ? `${root[v + 1]}.${root[v + 2]}` : undefined,
        project, module, measurements: meas, characteristics: chars, methods,
        blocks: [...counts].sort((x, y) => y[1] - x[1]).slice(0, 20),
    };
}
