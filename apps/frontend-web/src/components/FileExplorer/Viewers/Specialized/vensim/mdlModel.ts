// Vensim .mdl parser: equations (expression AST), sketch (stock/flow diagram
// objects) and :GRAPH / :TABLE definitions. Pure TypeScript, runs in the browser.

export type Expr =
    | { k: 'num'; v: number }
    | { k: 'var'; n: string; name: string }
    | { k: 'neg'; a: Expr }
    | { k: 'not'; a: Expr }
    | { k: 'and'; a: Expr; b: Expr }
    | { k: 'or'; a: Expr; b: Expr }
    | { k: 'cmp'; o: string; a: Expr; b: Expr }
    | { k: 'bin'; o: string; a: Expr; b: Expr }
    | LookupNode
    | CallNode;
export interface LookupNode { k: 'lookup'; xs: number[]; ys: number[] }
export interface CallNode { k: 'call'; f: string; name: string; args: Expr[] }

export type VarKind = 'aux' | 'stock' | 'lookup';
export type VarRole = 'stock' | 'flow' | 'aux' | 'const' | 'lookup';

export interface VarRange { min: number | null; max: number | null; step: number | null }

export interface MdlVar {
    name: string;
    key: string;
    kind: VarKind;
    expr: Expr | null;
    rate: Expr | null;
    init: Expr | null;
    eqText: string;
    units: string;
    range: VarRange | null;
    comment: string;
    group: string;
    err: string | null;
    lookup: LookupNode | null;
    deps: Set<string>;
    usedBy: Set<string>;
    timeDep: boolean;
    isFlow: boolean;
    isControl: boolean;
    isConst: boolean;
    role: VarRole;
}

export interface GraphVar { key: string; name: string; ymin: number | null; ymax: number | null }
export interface GraphDef { name: string; key: string; title: string; groups: GraphVar[][]; kind: 'graph' | 'table' }

export interface VarObj { type: 'var'; id: number; name: string; key: string; x: number; y: number; w: number; h: number; shape: number; bits: number; hid: boolean; valve?: ValveObj }
export interface ValveObj { type: 'valve'; id: number; x: number; y: number; w: number; h: number; label: VarObj | null; srcArrow?: ArrowObj; dstArrow?: ArrowObj; hid?: boolean }
export interface CloudObj { type: 'cloud'; id: number; x: number; y: number; w: number; h: number; hid?: boolean }
export interface CommentObj { type: 'comment'; id: number; x: number; y: number; w: number; h: number; shape: number; text: string; hid?: boolean }
export interface GraphObj { type: 'graph'; id: number; x: number; y: number; w: number; h: number; shape: number; text: string; def: GraphDef; hid?: boolean }
export interface ArrowObj { type: 'arrow'; id: number; from: number; to: number; shape: number; hid: number; pol: number; thick: number; color: string; pts: [number, number][] }
export type SketchObj = VarObj | ValveObj | CloudObj | CommentObj | GraphObj | ArrowObj;
export type NodeObj = VarObj | ValveObj | CloudObj | CommentObj | GraphObj;

export interface SketchView { name: string; objs: SketchObj[]; byId: Map<number, SketchObj> }

export interface MdlModel {
    name: string;
    vars: Map<string, MdlVar>;
    order: string[];
    groups: string[];
    views: SketchView[];
    graphs: GraphDef[];
    tables: GraphDef[];
    errors: string[];
    warnings: string[];
    src: string;
}

export const norm = (s: string) => String(s).replace(/^"|"$/g, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/* ============================================================
   Expression tokenizer / parser
   ============================================================ */
type Tok = { t: 'id'; v: string } | { t: 'num'; v: number } | { t: 'kw'; v: string } | { t: 'op'; v: string };
const ID_START = /[\p{L}_$]/u;
const ID_CHAR = /[\p{L}\p{N}_$']/u;

function tokenize(src: string): Tok[] {
    const toks: Tok[] = [];
    let i = 0;
    const n = src.length;
    while (i < n) {
        const c = src[i];
        if (/\s/.test(c)) { i++; continue; }
        if (c === '"') {
            let j = i + 1, s = '';
            while (j < n && src[j] !== '"') { if (src[j] === '\\') { s += src[j + 1] || ''; j += 2; continue; } s += src[j++]; }
            toks.push({ t: 'id', v: s }); i = j + 1; continue;
        }
        if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
            const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i))!;
            toks.push({ t: 'num', v: parseFloat(m[0]) }); i += m[0].length; continue;
        }
        if (c === ':') {
            const m = /^:([A-Za-z][A-Za-z ]*):/.exec(src.slice(i));
            if (m) { toks.push({ t: 'kw', v: m[1].trim().toUpperCase() }); i += m[0].length; continue; }
            if (src[i + 1] === '=') { toks.push({ t: 'op', v: ':=' }); i += 2; continue; }
            toks.push({ t: 'op', v: ':' }); i++; continue;
        }
        if (ID_START.test(c)) {
            let j = i;
            while (j < n) {
                if (ID_CHAR.test(src[j])) j++;
                else if (src[j] === ' ' && j + 1 < n && ID_CHAR.test(src[j + 1])) j++;
                else break;
            }
            toks.push({ t: 'id', v: src.slice(i, j) }); i = j; continue;
        }
        const two = src.substr(i, 2);
        if (two === '<=' || two === '>=' || two === '<>') { toks.push({ t: 'op', v: two }); i += 2; continue; }
        toks.push({ t: 'op', v: c }); i++;
    }
    return toks;
}

export function parseExpr(src: string): Expr {
    const toks = tokenize(src);
    let p = 0;
    const peek = () => toks[p];
    const next = () => toks[p++];
    const isOp = (v: string) => !!peek() && peek().t === 'op' && peek().v === v;
    const isKw = (v: string) => !!peek() && peek().t === 'kw' && peek().v === v;
    const expect = (v: string) => {
        if (!isOp(v)) throw new Error(`'${v}' expected (${peek() ? 'at "' + peek().v + '"' : 'end of expression'})`);
        p++;
    };
    function or(): Expr { let l = and(); while (isKw('OR')) { p++; l = { k: 'or', a: l, b: and() }; } return l; }
    function and(): Expr { let l = not(); while (isKw('AND')) { p++; l = { k: 'and', a: l, b: not() }; } return l; }
    function not(): Expr { if (isKw('NOT')) { p++; return { k: 'not', a: not() }; } return cmp(); }
    function cmp(): Expr {
        let l = add();
        while (peek() && peek().t === 'op' && ['=', '<', '>', '<=', '>=', '<>'].includes(peek().v as string)) {
            const o = next().v as string; l = { k: 'cmp', o, a: l, b: add() };
        }
        return l;
    }
    function add(): Expr { let l = mul(); while (isOp('+') || isOp('-')) { const o = next().v as string; l = { k: 'bin', o, a: l, b: mul() }; } return l; }
    function mul(): Expr { let l = unary(); while (isOp('*') || isOp('/')) { const o = next().v as string; l = { k: 'bin', o, a: l, b: unary() }; } return l; }
    function unary(): Expr { if (isOp('-')) { p++; return { k: 'neg', a: unary() }; } if (isOp('+')) { p++; return unary(); } return pow(); }
    function pow(): Expr { const b = primary(); if (isOp('^')) { p++; return { k: 'bin', o: '^', a: b, b: unary() }; } return b; }
    function num(): number {
        let s = 1;
        if (isOp('-')) { p++; s = -1; }
        const t = next();
        if (!t || t.t !== 'num') throw new Error('number expected');
        return s * t.v;
    }
    function pair(): [number, number] { expect('('); const x = num(); expect(','); const y = num(); expect(')'); return [x, y]; }
    function lookupPairs(first: [number, number] | null): LookupNode {
        const xs: number[] = [], ys: number[] = [];
        if (first) { xs.push(first[0]); ys.push(first[1]); }
        while (isOp(',')) { p++; const q = pair(); xs.push(q[0]); ys.push(q[1]); }
        return { k: 'lookup', xs, ys };
    }
    function lookupLiteral(): LookupNode { expect('['); pair(); expect('-'); pair(); expect(']'); return lookupPairs(null); }
    const pairAhead = () => {
        const a = toks[p], b = toks[p + 1], c = toks[p + 2], d = toks[p + 3];
        return !!a && a.t === 'op' && a.v === '(' && !!b && (b.t === 'num' || (b.t === 'op' && b.v === '-')) && !!c &&
            ((c.t === 'op' && c.v === ',') || (c.t === 'num' && !!d && d.t === 'op' && d.v === ','));
    };
    function isPairList(): boolean {
        let q = p, depth = 0;
        for (; q < toks.length; q++) {
            const t = toks[q];
            if (t.t === 'op' && t.v === '(') depth++;
            else if (t.t === 'op' && t.v === ')') { depth--; if (depth === 0) break; }
        }
        const after = toks[q + 1];
        return !!after && after.t === 'op' && (after.v === ')' || (after.v === ',' && !!toks[q + 2] && toks[q + 2].t === 'op' && toks[q + 2].v === '('));
    }
    function arg(): Expr {
        if (isOp('[')) return lookupLiteral();
        if (pairAhead() && isPairList()) return lookupPairs(pair());
        return or();
    }
    function primary(): Expr {
        const t = next();
        if (!t) throw new Error('unexpected end of expression');
        if (t.t === 'num') return { k: 'num', v: t.v };
        if (t.t === 'kw' && t.v === 'NA') return { k: 'num', v: NaN };
        if (t.t === 'id') {
            if (isOp('(')) {
                p++;
                const args: Expr[] = [];
                if (!isOp(')')) { args.push(arg()); while (isOp(',')) { p++; args.push(arg()); } }
                expect(')');
                return { k: 'call', f: norm(t.v), name: t.v, args };
            }
            if (isOp('[')) throw new Error('subscripted variables are not supported: ' + t.v);
            return { k: 'var', n: norm(t.v), name: t.v };
        }
        if (t.t === 'op' && t.v === '(') {
            if (isOp('[')) { const lk = lookupLiteral(); expect(')'); return lk; }
            if (pairAhead() && isPairList()) { const lk = lookupPairs(pair()); expect(')'); return lk; }
            const e = or(); expect(')'); return e;
        }
        throw new Error('unexpected token: ' + t.v);
    }
    const e = or();
    if (p < toks.length) throw new Error('unexpected trailing token: ' + toks[p].v);
    return e;
}

/**
 * Every node of `n`, parents before children. With an explicit stack: a sum
 * of a few thousand terms parses into a left-deep chain that deep, and the
 * recursive walk overflowed the call stack on it (PA-325).
 */
export function walk(n: Expr | null | undefined, f: (x: Expr) => void) {
    const stack: Expr[] = n ? [n] : [];
    while (stack.length) {
        const x = stack.pop()!;
        f(x);
        if (x.k === 'call') for (let i = x.args.length - 1; i >= 0; i--) stack.push(x.args[i]);
        if ('b' in x) stack.push(x.b);
        if ('a' in x) stack.push(x.a);
    }
}

/* ============================================================
   MDL parser
   ============================================================ */
const CONTROL = new Set(['initial time', 'final time', 'time step', 'saveper']);
export const TIMEFN = new Set(['step', 'pulse', 'pulse train', 'ramp', 'random uniform', 'random normal', 'random 0 1', 'random poisson', 'random exponential', 'time', 'delay fixed', 'sample if true', 'active initial']);

function parseRange(units: string): { units: string; range: VarRange | null } {
    const m = /\[\s*([^,\]]*)\s*,\s*([^,\]]*)\s*(?:,\s*([^\]]*))?\]/.exec(units);
    if (!m) return { units: units.trim(), range: null };
    const f = (s: string) => { const v = parseFloat(s); return Number.isFinite(v) ? v : null; };
    return { units: units.replace(m[0], '').trim(), range: { min: f(m[1]), max: f(m[2]), step: f(m[3] || '') } };
}

export function looksLikeMdl(text: string): boolean {
    const head = text.slice(0, 20000);
    return /~\s*[^~|]*~[^|]*\|/.test(head) || /\\\\\\---\/\/\//.test(text) || /\{UTF-8\}/.test(head);
}

export function parseMDL(text: string, fname: string): MdlModel {
    const m: MdlModel = { name: fname, vars: new Map(), order: [], groups: [], views: [], graphs: [], tables: [], errors: [], warnings: [], src: text };
    const si = text.indexOf('\\\\\\---///');
    let eqPart = si >= 0 ? text.slice(0, si) : text;
    const skPart = si >= 0 ? text.slice(si) : '';
    eqPart = eqPart.replace(/^\uFEFF/, '').replace(/^\s*\{UTF-8\}/, '').replace(/\{[^{}]*\}/g, '').replace(/\\\r?\n[ \t]*/g, ' ');
    let group = '';
    for (const raw of eqPart.split('|')) {
        const piece = raw.trim();
        if (!piece) continue;
        if (piece.startsWith('*')) { group = piece.split('~')[0].replace(/\*/g, '').trim(); m.groups.push(group); continue; }
        const parts = piece.split('~');
        const eq = parts[0].trim(), units0 = (parts[1] || '').trim();
        const comment = (parts[2] || '').trim().replace(/^\s*:SUPPLEMENTARY\s*/, '');
        if (!eq) continue;
        const { units, range } = parseRange(units0);
        const v: MdlVar = {
            name: '', key: '', kind: 'aux', expr: null, rate: null, init: null, eqText: '', units, range, comment, group, err: null, lookup: null,
            deps: new Set(), usedBy: new Set(), timeDep: false, isFlow: false, isControl: false, isConst: false, role: 'aux',
        };
        try {
            const ie = eq.indexOf('='), ip = eq.indexOf('('), ic = eq.indexOf(':=');
            if (ic >= 0 && (ie < 0 || ic <= ie)) {
                v.name = eq.slice(0, ic).trim(); v.eqText = eq.slice(ic + 2).trim(); v.err = 'data variables (:=) are not supported';
            } else if (ie < 0 || (ip >= 0 && ip < ie)) {
                const ast = parseExpr(eq);
                if (ast.k !== 'call' || ast.args.length !== 1 || ast.args[0].k !== 'lookup') throw new Error('cannot interpret equation form');
                v.name = ast.name; v.kind = 'lookup'; v.lookup = ast.args[0] as LookupNode; v.eqText = eq.slice(ip).trim();
            } else {
                const lhs = eq.slice(0, ie).trim(), rhs = eq.slice(ie + 1).trim();
                v.name = lhs; v.eqText = rhs;
                if (/[[\]]/.test(lhs) || /:\s*$/.test(lhs)) throw new Error('subscripted variables are not supported');
                if (lhs.includes(':') && !lhs.startsWith('"')) throw new Error('subscript definitions are not supported');
                const ast = parseExpr(rhs);
                if (ast.k === 'call' && ast.f === 'integ') {
                    if (ast.args.length < 2) throw new Error('INTEG needs 2 arguments');
                    v.kind = 'stock'; v.rate = ast.args[0]; v.init = ast.args[1];
                } else if (ast.k === 'call' && ast.f === 'a function of') {
                    v.err = 'equation is undefined (A FUNCTION OF)'; v.expr = { k: 'num', v: 0 };
                } else if (ast.k === 'lookup') {
                    v.kind = 'lookup'; v.lookup = ast;
                } else v.expr = ast;
            }
        } catch (e) {
            if (!v.name) v.name = eq.split(/[=(]/)[0].trim();
            v.err = e instanceof Error ? e.message : String(e);
        }
        v.name = v.name.replace(/^"|"$/g, '').replace(/_/g, ' ').trim();
        v.key = norm(v.name);
        if (!v.key) continue;
        if (m.vars.has(v.key)) { m.warnings.push(`duplicate variable "${v.name}"`); continue; }
        m.vars.set(v.key, v);
        m.order.push(v.key);
        if (v.err) m.errors.push(`${v.name}: ${v.err}`);
    }
    parseSketch(skPart, m);
    classify(m);
    return m;
}

function parseSketch(sk: string, m: MdlModel) {
    const lines = sk.split(/\r?\n/);
    let i = 0;
    let view: SketchView | null = null;
    for (; i < lines.length; i++) {
        const L = lines[i];
        if (L.startsWith('///---')) { i++; break; }
        if (L.startsWith('*')) { view = { name: L.slice(1).trim(), objs: [], byId: new Map() }; m.views.push(view); continue; }
        if (!view || L.startsWith('$') || L.startsWith('V300') || L.startsWith('\\\\\\')) continue;
        const f = L.split(',');
        const type = parseInt(f[0]);
        if (!Number.isFinite(type)) continue;
        let o: SketchObj | null = null;
        if (type === 10) {
            o = { type: 'var', id: +f[1], name: (f[2] || '').replace(/^"|"$/g, ''), key: norm(f[2] || ''), x: +f[3], y: +f[4], w: +f[5], h: +f[6], shape: +f[7], bits: +f[8], hid: f[9] === '1' };
        } else if (type === 11) {
            o = { type: 'valve', id: +f[1], x: +f[3], y: +f[4], w: +f[5] || 6, h: +f[6] || 8, label: null };
        } else if (type === 12) {
            if (f[2] === '48') o = { type: 'cloud', id: +f[1], x: +f[3], y: +f[4], w: +f[5] || 25, h: +f[6] || 15 };
            else { const text = (lines[++i] || '').trim(); o = { type: 'comment', id: +f[1], x: +f[3], y: +f[4], w: +f[5], h: +f[6], shape: +f[7], text }; }
        } else if (type === 1) {
            const [head, ...rest] = L.split('|');
            const g = head.split(',');
            const pts = rest
                .map(s => /\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/.exec(s))
                .filter((mm): mm is RegExpExecArray => !!mm)
                .map(mm => [+mm[1], +mm[2]] as [number, number])
                .filter(q => !(q[0] === 0 && q[1] === 0));
            o = { type: 'arrow', id: +g[1], from: +g[2], to: +g[3], shape: +g[4], hid: +g[5], pol: +g[6], thick: +g[7], color: g[11] || '', pts };
        }
        if (!o) continue;
        view.objs.push(o);
        view.byId.set(o.id, o);
    }
    for (const v of m.views) {
        for (let k = 0; k < v.objs.length; k++) {
            const o = v.objs[k];
            if (o.type === 'valve') {
                const nx = v.objs[k + 1];
                if (nx && nx.type === 'var' && nx.shape === 40) { o.label = nx; nx.valve = o; }
            }
        }
        for (const a of v.objs) {
            if (a.type !== 'arrow') continue;
            const fr = v.byId.get(a.from);
            if (fr && fr.type === 'valve') { if (a.shape === 100) fr.srcArrow = a; else fr.dstArrow = a; }
        }
    }
    /* graph / table definitions */
    let g: GraphDef | null = null;
    for (; i < lines.length; i++) {
        const L = lines[i].trim();
        if (!L) continue;
        if (L.startsWith(':L<%^E!@')) break;
        const mm = /^:([A-Z-]+)\s*(.*)$/.exec(L);
        if (!mm) continue;
        const key = mm[1], val = mm[2].trim();
        if (key === 'GRAPH' || key === 'TABLE') {
            g = { name: val, key: norm(val), title: val, groups: [], kind: key === 'GRAPH' ? 'graph' : 'table' };
            (key === 'GRAPH' ? m.graphs : m.tables).push(g);
            continue;
        }
        if (!g) continue;
        if (key === 'TITLE') g.title = val;
        else if (key === 'SCALE') g.groups.push([]);
        else if (key === 'VAR') { if (!g.groups.length) g.groups.push([]); g.groups[g.groups.length - 1].push({ key: norm(val), name: val, ymin: null, ymax: null }); }
        else if (key === 'Y-MIN' || key === 'Y-MAX') {
            const grp = g.groups[g.groups.length - 1];
            const last = grp && grp[grp.length - 1];
            if (last) { const x = parseFloat(val); if (Number.isFinite(x)) last[key === 'Y-MIN' ? 'ymin' : 'ymax'] = x; }
        }
    }
    for (const v of m.views) {
        for (let k = 0; k < v.objs.length; k++) {
            const o = v.objs[k];
            if (o.type === 'comment') {
                const key = norm(o.text);
                const gd = m.graphs.find(x => x.key === key) || m.tables.find(x => x.key === key);
                if (gd) {
                    const go: GraphObj = { type: 'graph', id: o.id, x: o.x, y: o.y, w: o.w, h: o.h, shape: o.shape, text: o.text, def: gd };
                    v.objs[k] = go;
                    v.byId.set(go.id, go);
                }
            }
        }
    }
}

/* which variables are flows (valve labels or direct terms of a stock rate) */
function classify(m: MdlModel) {
    const flows = new Set<string>();
    for (const v of m.views) for (const o of v.objs) if (o.type === 'valve' && o.label) flows.add(o.label.key);
    // The variables summed into a rate, through + / - and negation (a stack,
    // not recursion: see walk).
    const terms = (n: Expr | null, s: Set<string>) => {
        const stack: Expr[] = n ? [n] : [];
        while (stack.length) {
            const x = stack.pop()!;
            if (x.k === 'var') s.add(x.n);
            else if (x.k === 'bin' && (x.o === '+' || x.o === '-')) stack.push(x.b, x.a);
            else if (x.k === 'neg') stack.push(x.a);
        }
    };
    for (const v of m.vars.values()) if (v.kind === 'stock') {
        const s = new Set<string>(); terms(v.rate, s);
        for (const k of s) { const d = m.vars.get(k); if (d && d.kind === 'aux') flows.add(k); }
    }
    for (const v of m.vars.values()) {
        v.deps = new Set(); v.timeDep = false;
        const scan = (n: Expr | null) => walk(n, x => {
            if (x.k === 'var') { if (x.n === 'time') v.timeDep = true; else v.deps.add(x.n); }
            if (x.k === 'call') { if (m.vars.has(x.f)) v.deps.add(x.f); else if (TIMEFN.has(x.f)) v.timeDep = true; }
        });
        scan(v.expr); scan(v.rate); scan(v.init);
        v.isFlow = v.kind === 'aux' && flows.has(v.key);
        v.isControl = CONTROL.has(v.key) || v.group.toLowerCase() === '.control';
    }
    let changed = true;
    for (const v of m.vars.values()) v.isConst = false;
    while (changed) {
        changed = false;
        for (const v of m.vars.values()) {
            if (v.kind !== 'aux' || v.isConst || v.timeDep || v.err) continue;
            let ok = true;
            for (const d of v.deps) { const dv = m.vars.get(d); if (!dv || !dv.isConst) { ok = false; break; } }
            if (ok) { v.isConst = true; changed = true; }
        }
    }
    for (const v of m.vars.values()) v.usedBy = new Set();
    for (const v of m.vars.values()) for (const d of v.deps) { const dv = m.vars.get(d); if (dv) dv.usedBy.add(v.key); }
    for (const v of m.vars.values()) {
        v.role = v.kind === 'stock' ? 'stock' : v.kind === 'lookup' ? 'lookup' : v.isConst ? 'const' : v.isFlow ? 'flow' : 'aux';
    }
}

export function decodeMdl(buf: ArrayBuffer): string {
    const u8 = new Uint8Array(buf);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); }
    catch {
        try { return new TextDecoder('shift_jis').decode(u8); }
        catch { return new TextDecoder().decode(u8); }
    }
}

export const exprText = (t: string) => t.replace(/^\s*INTEG\s*\(/i, '').replace(/\)\s*$/, '').replace(/\s+/g, ' ').trim();
