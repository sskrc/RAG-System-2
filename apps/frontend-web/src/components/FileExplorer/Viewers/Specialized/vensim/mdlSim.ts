// Vensim model compiler (AST -> closures, hidden stocks for SMOOTH/DELAY) and
// fixed-step simulator (Euler / RK4). Mirrors Vensim semantics for the common
// function set; unsupported functions surface as compile errors.

import { walk, TIMEFN, type Expr, type LookupNode, type MdlModel, type MdlVar } from './mdlModel';

export type IntegrationMethod = 'euler' | 'rk4';

interface Ctx { v: Float64Array; t: number; dt: number; t0: number }
type Fn = (c: Ctx) => number;

interface Stateful { init: boolean; reset: (c: Ctx) => void }

export interface SimVar {
    key: string;
    name: string;
    kind: 'aux' | 'stock' | 'lookup';
    expr: Expr | null;
    rate: Expr | null;
    init: Expr | null;
    lookup: LookupNode | null;
    hidden: boolean;
    idx: number;
    deps: Set<string>;
    initDeps: Set<string>;
    timeDep: boolean;
    isConst: boolean;
    f?: Fn;
    fRate?: Fn;
    fInit?: Fn;
}

export interface CompiledSim {
    vars: SimVar[];
    byKey: Map<string, SimVar>;
    errors: string[];
    stateful: Stateful[];
    n: number;
    rngSeed: number;
    constOrder: SimVar[];
    auxOrder: SimVar[];
    initOrder: SimVar[] | null;
    initFallback: boolean;
    stocks: SimVar[];
}

export interface SimResults {
    n: number;
    nsave: number;
    data: Float64Array;
    times: Float64Array;
    t0: number;
    tf: number;
    dt: number;
    sp: number;
    ms: number;
    badStep: number;
}

export function lookupFn(xs: number[], ys: number[], extrap: boolean): (x: number) => number {
    const n = xs.length;
    return x => {
        if (!n) return 0;
        if (Number.isNaN(x)) return NaN;
        if (x <= xs[0]) return extrap && n > 1 ? ys[0] + (x - xs[0]) * (ys[1] - ys[0]) / (xs[1] - xs[0] || 1) : ys[0];
        if (x >= xs[n - 1]) return extrap && n > 1 ? ys[n - 1] + (x - xs[n - 1]) * (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2] || 1) : ys[n - 1];
        let lo = 0, hi = n - 1;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
        const t = (x - xs[lo]) / (xs[hi] - xs[lo] || 1);
        return ys[lo] + t * (ys[hi] - ys[lo]);
    };
}

function mulberry32(a: number) {
    return () => {
        a |= 0; a = a + 0x6D2B79F5 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}


type BinaryNode = Extract<Expr, { k: 'and' | 'or' | 'cmp' | 'bin' }>;
const isBinaryNode = (n: Expr): n is BinaryNode =>
    n.k === 'and' || n.k === 'or' || n.k === 'cmp' || n.k === 'bin';

/**
 * The operands of the left-deep chain at `n` whose links satisfy `link`, left
 * to right (`a + b - c` gives [a, b, c]); the links' operators go to `ops`.
 * Iterative, for chains thousands of terms long (PA-325).
 */
function chainOperands(n: Expr, link: (x: Expr) => boolean, ops: string[] = []): Expr[] {
    const rights: Expr[] = [];
    let cur: Expr = n;
    while (link(cur) && isBinaryNode(cur)) {
        rights.push(cur.b);
        if ('o' in cur) ops.push(cur.o);
        cur = cur.a;
    }
    rights.push(cur);
    ops.reverse();
    return rights.reverse();
}

export function compileModel(m: MdlModel): CompiledSim {
    const sim: CompiledSim = {
        vars: [], byKey: new Map(), errors: [], stateful: [], n: 0, rngSeed: 12345,
        constOrder: [], auxOrder: [], initOrder: null, initFallback: false, stocks: [],
    };
    const hidden: SimVar[] = [];
    let hid = 0;
    const num = (v: number): Expr => ({ k: 'num', v });
    const bin = (o: string, a: Expr, b: Expr): Expr => ({ k: 'bin', o, a, b });
    const mkStock = (base: string, rate: Expr | null, init: Expr): { ref: Expr; sv: SimVar } => {
        const key = `${hid++} ${base}`;
        const sv: SimVar = {
            key, name: `(${base})`, kind: 'stock', expr: null, rate, init, lookup: null, hidden: true, idx: -1,
            deps: new Set(), initDeps: new Set(), timeDep: false, isConst: false,
        };
        hidden.push(sv);
        return { ref: { k: 'var', n: key, name: key }, sv };
    };
    const argOr = (args: Expr[], i: number, dflt: Expr) => (args[i] !== undefined ? args[i] : dflt);

    function lower(n: Expr | null, owner: string): Expr | null {
        if (!n) return n;
        if (n.k === 'neg' || n.k === 'not') return { ...n, a: lower(n.a, owner)! };
        if (isBinaryNode(n)) {
            // A flat sum or product is a left-deep chain as long as it has
            // terms: walk its left spine in a loop and recurse only into the
            // right operands, in the same order as before (PA-325).
            const spine: BinaryNode[] = [];
            let cur: Expr = n;
            while (isBinaryNode(cur)) { spine.push(cur); cur = cur.a; }
            let acc = lower(cur, owner)!;
            for (let i = spine.length - 1; i >= 0; i--) acc = { ...spine[i], a: acc, b: lower(spine[i].b, owner)! };
            return acc;
        }
        if (n.k !== 'call') return n;
        const a = n.args.map(x => lower(x, owner)!);
        const f = n.f;
        if (f === 'smooth' || f === 'smoothi') {
            const inp = a[0], d = a[1], init = argOr(a, 2, inp);
            const s = mkStock(owner + ' SMOOTH', null, init);
            s.sv.rate = bin('/', bin('-', inp, s.ref), d);
            return s.ref;
        }
        if (f === 'smooth3' || f === 'smooth3i') {
            const inp = a[0], d3 = bin('/', a[1], num(3)), init = argOr(a, 2, inp);
            let prev = inp, ref: Expr = inp;
            for (let i = 0; i < 3; i++) { const s = mkStock(owner + ' SMOOTH3', null, init); s.sv.rate = bin('/', bin('-', prev, s.ref), d3); prev = s.ref; ref = s.ref; }
            return ref;
        }
        if (f === 'delay1' || f === 'delay1i') {
            const inp = a[0], d = a[1], init = argOr(a, 2, inp);
            const s = mkStock(owner + ' DELAY1', null, bin('*', init, d));
            const out = bin('/', s.ref, d);
            s.sv.rate = bin('-', inp, out);
            return out;
        }
        if (f === 'delay3' || f === 'delay3i') {
            const inp = a[0], d3 = bin('/', a[1], num(3)), init = argOr(a, 2, inp);
            let prev = inp, out: Expr = inp;
            for (let i = 0; i < 3; i++) { const s = mkStock(owner + ' DELAY3', null, bin('*', init, d3)); out = bin('/', s.ref, d3); s.sv.rate = bin('-', prev, out); prev = out; }
            return out;
        }
        if (f === 'initial') return mkStock(owner + ' INITIAL', num(0), a[0]).ref;
        if (f === 'integ') return mkStock(owner + ' INTEG', a[0], a[1]).ref;
        return { ...n, args: a };
    }

    for (const key of m.order) {
        const v: MdlVar = m.vars.get(key)!;
        if (v.err) continue;
        let expr: Expr | null, rate: Expr | null, init: Expr | null;
        try {
            // No copy first: lower builds new nodes for everything but the
            // leaves, and nothing writes to a leaf. The JSON round trip it
            // used recursed as deep as the expression and overflowed on a
            // long sum (PA-325).
            expr = lower(v.expr, v.name);
            rate = lower(v.rate, v.name);
            init = lower(v.init, v.name);
        } catch (e) { sim.errors.push(`${v.name}: ${e instanceof Error ? e.message : String(e)}`); continue; }
        sim.vars.push({
            key, name: v.name, kind: v.kind, expr, rate, init, lookup: v.lookup, hidden: false, idx: -1,
            deps: new Set(), initDeps: new Set(), timeDep: false, isConst: false,
        });
    }
    for (const h of hidden) sim.vars.push(h);
    sim.vars.forEach((v, i) => { v.idx = i; sim.byKey.set(v.key, v); });
    sim.n = sim.vars.length;

    const depsOf = (n: Expr | null, set: Set<string>, tflag: { t: boolean }) => {
        walk(n, x => {
            if (x.k === 'var') { if (x.n === 'time') tflag.t = true; else set.add(x.n); }
            if (x.k === 'call') { if (sim.byKey.has(x.f)) set.add(x.f); else if (TIMEFN.has(x.f)) tflag.t = true; }
        });
    };
    for (const v of sim.vars) {
        const tf = { t: false };
        if (v.kind === 'stock') { depsOf(v.rate, v.deps, tf); depsOf(v.init, v.initDeps, tf); }
        else if (v.kind === 'aux') depsOf(v.expr, v.deps, tf);
        v.timeDep = tf.t;
        for (const d of [...v.deps, ...v.initDeps]) if (!sim.byKey.has(d)) sim.errors.push(`${v.name}: references undefined variable "${d}"`);
    }
    if (sim.errors.length) return sim;

    let ch = true;
    while (ch) {
        ch = false;
        for (const v of sim.vars) {
            if (v.kind !== 'aux' || v.isConst || v.timeDep) continue;
            let ok = true;
            for (const d of v.deps) { const dv = sim.byKey.get(d)!; if (!(dv.isConst || dv.kind === 'lookup')) { ok = false; break; } }
            if (ok) { v.isConst = true; ch = true; }
        }
    }

    let rngFn = mulberry32(sim.rngSeed);
    const rng = { fn: () => rngFn() };
    (sim as CompiledSim & { _resetRng?: () => void })._resetRng = () => { rngFn = mulberry32(sim.rngSeed); };

    function comp(n: Expr): Fn {
        switch (n.k) {
            case 'num': { const v = n.v; return () => v; }
            case 'var': {
                if (n.n === 'time') return c => c.t;
                const vv = sim.byKey.get(n.n)!;
                if (vv.kind === 'lookup') throw new Error(`lookup "${vv.name}" needs an argument`);
                const i = vv.idx;
                return c => c.v[i];
            }
            case 'neg': { const a = comp(n.a); return c => -a(c); }
            case 'not': { const a = comp(n.a); return c => (a(c) ? 0 : 1); }
            case 'and':
            case 'or': {
                // A chain of the same operator is evaluated in one loop (PA-325).
                const parts = chainOperands(n, x => x.k === n.k).map(comp);
                if (parts.length === 2) {
                    const [a, b] = parts;
                    return n.k === 'and' ? c => (a(c) && b(c) ? 1 : 0) : c => (a(c) || b(c) ? 1 : 0);
                }
                const all = n.k === 'and';
                return c => {
                    for (const part of parts) if (Boolean(part(c)) !== all) return all ? 0 : 1;
                    return all ? 1 : 0;
                };
            }
            case 'cmp': {
                const a = comp(n.a), b = comp(n.b);
                switch (n.o) {
                    case '=': return c => (a(c) === b(c) ? 1 : 0);
                    case '<>': return c => (a(c) !== b(c) ? 1 : 0);
                    case '<': return c => (a(c) < b(c) ? 1 : 0);
                    case '<=': return c => (a(c) <= b(c) ? 1 : 0);
                    case '>': return c => (a(c) > b(c) ? 1 : 0);
                    default: return c => (a(c) >= b(c) ? 1 : 0);
                }
            }
            case 'bin': {
                if (n.o !== '^') {
                    // A flat sum (+ / -) or product (* / /) is one left-deep
                    // chain: compiled in a loop and evaluated in a loop, left to
                    // right as before. Recursing per term overflowed the stack
                    // at a few thousand terms (PA-325).
                    const additive = n.o === '+' || n.o === '-';
                    const ops: string[] = [];
                    const operands = chainOperands(n, x => x.k === 'bin' && (additive ? x.o === '+' || x.o === '-' : x.o === '*' || x.o === '/'), ops);
                    if (operands.length > 2) {
                        const fs = operands.map(comp);
                        const codes = Uint8Array.from(ops, o => '+-*/'.indexOf(o));
                        return c => {
                            let v = fs[0](c);
                            for (let i = 1; i < fs.length; i++) {
                                const x = fs[i](c);
                                switch (codes[i - 1]) {
                                    case 0: v += x; break;
                                    case 1: v -= x; break;
                                    case 2: v *= x; break;
                                    default: v /= x;
                                }
                            }
                            return v;
                        };
                    }
                }
                const a = comp(n.a), b = comp(n.b);
                switch (n.o) {
                    case '+': return c => a(c) + b(c);
                    case '-': return c => a(c) - b(c);
                    case '*': return c => a(c) * b(c);
                    case '/': return c => a(c) / b(c);
                    default: return c => Math.pow(a(c), b(c));
                }
            }
            case 'lookup': throw new Error('lookup literal used as a value');
            case 'call': return compCall(n);
        }
    }
    function compCall(n: Expr & { k: 'call' }): Fn {
        const f = n.f;
        const lit = (x: Expr) => (x.k === 'lookup' ? null : comp(x));
        const A: Fn[] = n.args.map(x => lit(x) ?? (() => NaN));
        const need = (k: number) => { if (A.length < k) throw new Error(`${n.name}: not enough arguments`); };
        const vv = sim.byKey.get(f);
        if (vv) {
            if (vv.kind !== 'lookup' || !vv.lookup) throw new Error(`"${vv.name}" is not a function`);
            need(1);
            const lk = lookupFn(vv.lookup.xs, vv.lookup.ys, false);
            const x = A[0];
            return c => lk(x(c));
        }
        switch (f) {
            case 'if then else': need(3); return c => (A[0](c) ? A[1](c) : A[2](c));
            case 'min': need(2); return c => Math.min(A[0](c), A[1](c));
            case 'max': need(2); return c => Math.max(A[0](c), A[1](c));
            case 'abs': need(1); return c => Math.abs(A[0](c));
            case 'exp': need(1); return c => Math.exp(A[0](c));
            case 'ln': need(1); return c => Math.log(A[0](c));
            case 'log': need(2); return c => Math.log(A[0](c)) / Math.log(A[1](c));
            case 'sqrt': need(1); return c => Math.sqrt(A[0](c));
            case 'sin': need(1); return c => Math.sin(A[0](c));
            case 'cos': need(1); return c => Math.cos(A[0](c));
            case 'tan': need(1); return c => Math.tan(A[0](c));
            case 'arcsin': need(1); return c => Math.asin(A[0](c));
            case 'arccos': need(1); return c => Math.acos(A[0](c));
            case 'arctan': need(1); return c => Math.atan(A[0](c));
            case 'sinh': need(1); return c => Math.sinh(A[0](c));
            case 'cosh': need(1); return c => Math.cosh(A[0](c));
            case 'tanh': need(1); return c => Math.tanh(A[0](c));
            case 'integer': need(1); return c => Math.trunc(A[0](c));
            case 'modulo': need(2); return c => { const a = A[0](c), b = A[1](c); return a - b * Math.trunc(a / b); };
            case 'power': need(2); return c => Math.pow(A[0](c), A[1](c));
            case 'quantum': need(2); return c => { const a = A[0](c), b = A[1](c); return b <= 0 ? a : b * Math.trunc(a / b); };
            case 'zidz': need(2); return c => { const b = A[1](c); return b === 0 ? 0 : A[0](c) / b; };
            case 'xidz': need(3); return c => { const b = A[1](c); return b === 0 ? A[2](c) : A[0](c) / b; };
            case 'step': need(2); return c => (c.t >= A[1](c) - 1e-9 ? A[0](c) : 0);
            case 'pulse': need(2); return c => { const s = A[0](c), w = A[1](c); const e = w > 0 ? s + w : s + c.dt; return (c.t >= s - 1e-9 && c.t < e - 1e-9) ? 1 : 0; };
            case 'pulse train': need(4); return c => {
                const s = A[0](c), w = A[1](c), tb = A[2](c), e = A[3](c);
                if (c.t < s - 1e-9 || c.t > e + 1e-9 || tb <= 0) return 0;
                const k = Math.floor((c.t - s + 1e-9) / tb); const st = s + k * tb;
                return c.t < st + Math.max(w, c.dt) - 1e-9 ? 1 : 0;
            };
            case 'ramp': need(2); return c => { const sl = A[0](c), s = A[1](c), e = A.length > 2 ? A[2](c) : Infinity; if (c.t <= s) return 0; return sl * (Math.min(c.t, e) - s); };
            case 'random uniform': need(2); return c => { const a = A[0](c), b = A[1](c); return a + (b - a) * rng.fn(); };
            case 'random 0 1': return () => rng.fn();
            case 'random normal': need(4); return c => {
                const mn = A[0](c), mx = A[1](c), mu = A[2](c), sd = A[3](c);
                for (let i = 0; i < 20; i++) {
                    const u = 1 - rng.fn(), v = rng.fn();
                    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
                    const x = mu + sd * z;
                    if (x >= mn && x <= mx) return x;
                }
                return Math.min(mx, Math.max(mn, mu));
            };
            case 'with lookup': {
                need(2);
                const l = n.args[1];
                if (l.k !== 'lookup') throw new Error('WITH LOOKUP: second argument must be a lookup');
                const lk = lookupFn(l.xs, l.ys, false), x = A[0];
                return c => lk(x(c));
            }
            case 'lookup extrapolate': case 'lookup backward': case 'lookup forward': {
                need(2);
                const a0 = n.args[0];
                let lk: (x: number) => number;
                const ex = f === 'lookup extrapolate';
                if (a0.k === 'var' && sim.byKey.get(a0.n)?.kind === 'lookup') { const L = sim.byKey.get(a0.n)!.lookup!; lk = lookupFn(L.xs, L.ys, ex); }
                else if (a0.k === 'lookup') lk = lookupFn(a0.xs, a0.ys, ex);
                else throw new Error(n.name + ': first argument must be a lookup variable');
                const x = A[1];
                return c => lk(x(c));
            }
            case 'active initial': need(2); return c => (c.t === c.t0 ? A[1](c) : A[0](c));
            case 'sample if true': {
                need(3);
                const st: Stateful & { v: number } = { v: NaN, init: false, reset: c => { st.v = A[2](c); st.init = true; } };
                sim.stateful.push(st);
                return c => { if (!st.init) st.reset(c); if (A[0](c)) st.v = A[1](c); return st.v; };
            }
            case 'delay fixed': {
                need(3);
                const st: Stateful & { hist: [number, number][] } = { hist: [], init: false, reset: () => { st.hist = []; st.init = true; } };
                sim.stateful.push(st);
                return c => {
                    if (!st.init) st.reset(c);
                    const x = A[0](c), d = A[1](c), h = st.hist;
                    if (h.length && Math.abs(h[h.length - 1][0] - c.t) < 1e-9) h[h.length - 1][1] = x;
                    else if (!h.length || c.t > h[h.length - 1][0]) h.push([c.t, x]);
                    const tt = c.t - d;
                    if (tt < c.t0 - 1e-9) return A[2](c);
                    let lo = 0, hi = h.length - 1;
                    if (hi < 0) return A[2](c);
                    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (h[mid][0] <= tt + 1e-9) lo = mid; else hi = mid; }
                    return h[hi][0] <= tt + 1e-9 ? h[hi][1] : h[lo][1];
                };
            }
            case 'game': need(1); return A[0];
            case 'time base': return c => c.t;
            default: break;
        }
        throw new Error(`unsupported function: ${n.name}`);
    }

    for (const v of sim.vars) {
        try {
            if (v.kind === 'stock') { v.fRate = comp(v.rate!); v.fInit = comp(v.init!); }
            else if (v.kind === 'aux') v.f = comp(v.expr!);
        } catch (e) { sim.errors.push(`${v.name}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    if (sim.errors.length) return sim;

    const topo = (nodes: string[], edges: Map<string, string[]>, label: string) => {
        const out: string[] = [];
        const state = new Map<string, number>();
        let cyc: string[] | null = null;
        const visit = (k: string, path: string[]) => {
            if (cyc) return;
            const s = state.get(k);
            if (s === 2) return;
            if (s === 1) { cyc = path.slice(path.indexOf(k)).concat(k); return; }
            state.set(k, 1); path.push(k);
            for (const d of (edges.get(k) || [])) visit(d, path);
            path.pop(); state.set(k, 2); out.push(k);
        };
        for (const k of nodes) visit(k, []);
        if (cyc) throw new Error(label + ': simultaneous equations (circular reference): ' + (cyc as string[]).map(k => sim.byKey.get(k)!.name).join(' → '));
        return out;
    };
    const auxKeys = sim.vars.filter(v => v.kind === 'aux' && !v.isConst).map(v => v.key);
    const auxSet = new Set(auxKeys);
    const aEdges = new Map(auxKeys.map(k => [k, [...sim.byKey.get(k)!.deps].filter(d => auxSet.has(d))]));
    const cKeys = sim.vars.filter(v => v.kind === 'aux' && v.isConst).map(v => v.key);
    const cEdges = new Map(cKeys.map(k => [k, [...sim.byKey.get(k)!.deps].filter(d => sim.byKey.get(d)!.isConst)]));
    try {
        sim.constOrder = topo(cKeys, cEdges, 'constants').map(k => sim.byKey.get(k)!);
        sim.auxOrder = topo(auxKeys, aEdges, 'auxiliaries').map(k => sim.byKey.get(k)!);
    } catch (e) { sim.errors.push(e instanceof Error ? e.message : String(e)); return sim; }
    const stKeys = sim.vars.filter(v => v.kind === 'stock').map(v => v.key);
    const iNodes = [...stKeys, ...auxKeys];
    const iSet = new Set(iNodes);
    const iEdges = new Map(iNodes.map(k => { const v = sim.byKey.get(k)!; const ds = v.kind === 'stock' ? v.initDeps : v.deps; return [k, [...ds].filter(d => iSet.has(d))]; }));
    try { sim.initOrder = topo(iNodes, iEdges, 'initial values').map(k => sim.byKey.get(k)!); sim.initFallback = false; }
    catch { sim.initOrder = null; sim.initFallback = true; }
    sim.stocks = stKeys.map(k => sim.byKey.get(k)!);
    return sim;
}

export const CONTROL_KEYS = ['initial time', 'final time', 'time step', 'saveper'] as const;

function ctlValue(sim: CompiledSim, over: Map<string, number>, c: Ctx, key: string, dflt: number) {
    if (over.has(key)) return over.get(key)!;
    const v = sim.byKey.get(key);
    if (!v) return dflt;
    return c.v[v.idx];
}

export interface RunOutcome { results: SimResults | null; error: string | null }

/**
 * Wall-clock budget for one run. The step ceiling below counts steps x
 * variables but not the size of the equations each step evaluates, so a few
 * variables with one huge expression passed it and a 20 KB model held the
 * main thread for minutes - and runs again on every slider move (PA-228).
 */
export const SIM_TIME_BUDGET_MS = 2000;
/** Steps between clock reads; one read per step would cost small models more than their equations. */
const WATCH_EVERY = 16;

export function runSim(
    sim: CompiledSim, over: Map<string, number>, method: IntegrationMethod,
    timeBudgetMs: number = SIM_TIME_BUDGET_MS,
): RunOutcome {
    if (sim.errors.length) return { results: null, error: null };
    const t0s = performance.now();
    const deadline = t0s + timeBudgetMs;
    const n = sim.n;
    const v = new Float64Array(n);
    const c: Ctx = { v, t: 0, dt: 1, t0: 0 };
    (sim as CompiledSim & { _resetRng?: () => void })._resetRng?.();
    for (const st of sim.stateful) st.init = false;
    for (const k of sim.constOrder) v[k.idx] = over.has(k.key) ? over.get(k.key)! : k.f!(c);
    let t0 = ctlValue(sim, over, c, 'initial time', 0);
    let tf = ctlValue(sim, over, c, 'final time', 100);
    let dt = ctlValue(sim, over, c, 'time step', 1);
    let sp = ctlValue(sim, over, c, 'saveper', dt);
    if (!(dt > 0) || !Number.isFinite(dt)) dt = 1;
    if (!Number.isFinite(t0)) t0 = 0;
    if (!Number.isFinite(tf) || tf <= t0) tf = t0 + 100 * dt;
    if (!(sp > 0)) sp = dt;
    const nsteps = Math.round((tf - t0) / dt + 1e-9);
    const saveEvery = Math.max(1, Math.round(sp / dt));
    if (nsteps * n > 3e7 || nsteps > 2e6) return { results: null, error: `too many steps (${nsteps.toLocaleString()}); increase TIME STEP` };
    c.t = t0; c.t0 = t0; c.dt = dt;
    const computeAux = () => { for (const a of sim.auxOrder) v[a.idx] = a.f!(c); };
    if (sim.initOrder) { for (const x of sim.initOrder) v[x.idx] = x.kind === 'stock' ? x.fInit!(c) : x.f!(c); }
    else { for (let pass = 0; pass < 3; pass++) { for (const s of sim.stocks) v[s.idx] = s.fInit!(c); computeAux(); } }
    computeAux();
    const nsave = Math.floor(nsteps / saveEvery) + 1;
    const data = new Float64Array(nsave * n), times = new Float64Array(nsave);
    let row = 0;
    data.set(v, 0); times[0] = t0; row = 1;
    const stocks = sim.stocks, ns = stocks.length;
    const rates = new Float64Array(ns);
    const rk = method === 'rk4';
    const k1 = new Float64Array(rk ? ns : 0), k2 = new Float64Array(rk ? ns : 0), k3 = new Float64Array(rk ? ns : 0), k4 = new Float64Array(rk ? ns : 0), v0 = new Float64Array(rk ? ns : 0);
    let bad = -1;
    let stoppedAt = -1;
    for (let i = 1; i <= nsteps; i++) {
        // Stop with what has been computed so far; the graphs show the part
        // that ran and the error says where it stopped.
        if (i % WATCH_EVERY === 0 && performance.now() > deadline) { stoppedAt = i - 1; break; }
        if (!rk) {
            for (let j = 0; j < ns; j++) rates[j] = stocks[j].fRate!(c);
            for (let j = 0; j < ns; j++) v[stocks[j].idx] += rates[j] * dt;
        } else {
            const t = c.t;
            for (let j = 0; j < ns; j++) { v0[j] = v[stocks[j].idx]; k1[j] = stocks[j].fRate!(c); }
            for (let j = 0; j < ns; j++) v[stocks[j].idx] = v0[j] + 0.5 * dt * k1[j];
            c.t = t + dt / 2; computeAux();
            for (let j = 0; j < ns; j++) k2[j] = stocks[j].fRate!(c);
            for (let j = 0; j < ns; j++) v[stocks[j].idx] = v0[j] + 0.5 * dt * k2[j];
            computeAux();
            for (let j = 0; j < ns; j++) k3[j] = stocks[j].fRate!(c);
            for (let j = 0; j < ns; j++) v[stocks[j].idx] = v0[j] + dt * k3[j];
            c.t = t + dt; computeAux();
            for (let j = 0; j < ns; j++) k4[j] = stocks[j].fRate!(c);
            for (let j = 0; j < ns; j++) v[stocks[j].idx] = v0[j] + dt / 6 * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]);
        }
        c.t = t0 + i * dt; computeAux();
        if (i % saveEvery === 0 && row < nsave) { data.set(v, row * n); times[row] = c.t; row++; }
        if (bad < 0) { for (let j = 0; j < ns; j++) if (!Number.isFinite(v[stocks[j].idx])) { bad = i; break; } }
    }
    const results: SimResults = { n, nsave: row, data, times, t0, tf, dt, sp, ms: performance.now() - t0s, badStep: bad };
    const error = bad >= 0 ? `values diverged (NaN / ∞) at t = ${t0 + bad * dt}; reduce TIME STEP or check divisions by zero`
        : stoppedAt >= 0 ? `simulation stopped after ${(timeBudgetMs / 1000).toLocaleString()} s at t = ${t0 + stoppedAt * dt} (of ${tf}); the equations are too heavy for this many steps - increase TIME STEP`
            : null;
    return { results, error };
}

/** Cached per-variable time series over a result set. */
export class SeriesCache {
    private cache = new Map<string, Float64Array | null>();
    constructor(public sim: CompiledSim, public results: SimResults) {}
    series(key: string): Float64Array | null {
        if (this.cache.has(key)) return this.cache.get(key)!;
        const sv = this.sim.byKey.get(key);
        let out: Float64Array | null = null;
        if (sv) {
            const r = this.results;
            out = new Float64Array(r.nsave);
            for (let i = 0; i < r.nsave; i++) out[i] = r.data[i * r.n + sv.idx];
        }
        this.cache.set(key, out);
        return out;
    }
    valueAt(key: string, row: number): number | undefined {
        const sv = this.sim.byKey.get(key);
        if (!sv) return undefined;
        return this.results.data[row * this.results.n + sv.idx];
    }
    has(key: string) { return this.sim.byKey.has(key); }
    get times(): Float64Array { return this.results.times.subarray(0, this.results.nsave); }
}
