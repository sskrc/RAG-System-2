// Interface definition files: Protocol Buffers (.proto), Thrift (.thrift), FlatBuffers (.fbs) and
// Avro schemas (.avsc). Each is read into the same tree: messages / structs / tables / records with
// their fields, enums with their values, services with their calls, and the file's own settings
// (syntax, package, namespace, imports). This is a reader, not a validator: what it does not
// understand it skips.

import { FormatError } from '../devArtifact/model';

export interface IdlField { number?: string; name: string; type: string; label?: string; extra?: string }
export interface IdlNode { kind: string; name: string; fields: IdlField[]; children: IdlNode[]; extra?: string }
export interface IdlDoc {
    language: 'proto' | 'thrift' | 'fbs' | 'avro';
    meta: Array<[string, string]>;
    nodes: IdlNode[];
    raw: string;
}

interface Tok { t: string; kind: 'id' | 'num' | 'str' | 'sym' }

const MAX_TOKENS = 600_000;
const MAX_DEPTH = 64;

function lex(src: string, hashComments: boolean): Tok[] {
    const out: Tok[] = [];
    const n = src.length;
    let i = 0;
    while (i < n && out.length < MAX_TOKENS) {
        const c = src[i];
        if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
        if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
        if (c === '#' && hashComments) { while (i < n && src[i] !== '\n') i++; continue; }
        if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
        if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < n && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
            out.push({ t: src.slice(i + 1, j), kind: 'str' });
            i = j + 1;
            continue;
        }
        const id = /^[A-Za-z_][\w.]*/.exec(src.slice(i, i + 300));
        if (id) { out.push({ t: id[0], kind: 'id' }); i += id[0].length; continue; }
        const num = /^[-+]?(?:0[xX][0-9a-fA-F]+|\d[\w.+-]*)/.exec(src.slice(i, i + 60));
        if (num) { out.push({ t: num[0], kind: 'num' }); i += num[0].length; continue; }
        out.push({ t: c, kind: 'sym' });
        i++;
    }
    return out;
}

class Cursor {
    i = 0;
    constructor(readonly toks: Tok[]) { }
    get eof(): boolean { return this.i >= this.toks.length; }
    peek(k = 0): string | undefined { return this.toks[this.i + k]?.t; }
    peekTok(): Tok | undefined { return this.toks[this.i]; }
    next(): string { return this.toks[this.i++]?.t ?? ''; }
    /** The tokens up to a terminator at nesting depth 0 (braces, brackets and parentheses nest); the terminator is left in place. */
    until(stops: string[]): Tok[] {
        const out: Tok[] = [];
        let depth = 0;
        while (!this.eof) {
            const tok = this.toks[this.i];
            if (tok.kind === 'sym') {
                if (depth === 0 && stops.includes(tok.t)) break;
                if ('{[('.includes(tok.t)) depth++;
                else if ('}])'.includes(tok.t)) { if (depth === 0) break; depth--; }
            }
            out.push(tok);
            this.i++;
        }
        return out;
    }
    skip(sym: string): void { if (this.peek() === sym) this.i++; }
}

const text = (ts: Tok[]): string => ts.map(t => (t.kind === 'str' ? JSON.stringify(t.t) : t.t)).join(' ').replace(/\s*([.,<>])\s*/g, (_, s: string) => (s === ',' ? ', ' : s)).replace(/\s+/g, ' ').trim();
const node = (kind: string, name: string): IdlNode => ({ kind, name, fields: [], children: [] });

// ---- Protocol Buffers ----

const PROTO_BLOCKS = new Set(['message', 'enum', 'service', 'extend']);

function protoFieldOrValue(ts: Tok[], owner: IdlNode): void {
    if (ts.length === 0) return;
    let extra = '';
    const open = ts.findIndex(t => t.t === '[' && t.kind === 'sym');
    if (open >= 0) { extra = text(ts.slice(open + 1, ts.length - (ts[ts.length - 1].t === ']' ? 1 : 0))); ts = ts.slice(0, open); }
    const eq = ts.findIndex(t => t.t === '=');
    if (eq < 0) return;
    const number = ts[eq + 1]?.t;
    const head = ts.slice(0, eq);
    if (owner.kind === 'enum') {
        owner.fields.push({ number, name: head.map(t => t.t).join(''), type: '', extra: extra || undefined });
        return;
    }
    let label: string | undefined;
    if (['repeated', 'optional', 'required'].includes(head[0]?.t)) label = head.shift()?.t;
    const name = head.pop()?.t ?? '';
    owner.fields.push({ number, name, type: text(head), label, extra: extra || undefined });
}

function protoBlock(c: Cursor, owner: IdlNode, meta: Array<[string, string]> | null, depth: number): void {
    if (depth > MAX_DEPTH) throw new FormatError('tooDeep');
    while (!c.eof && c.peek() !== '}') {
        const first = c.peek();
        if (first === ';') { c.next(); continue; }
        if (first && PROTO_BLOCKS.has(first) && c.peekTok()?.kind === 'id') {
            c.next();
            const name = c.until(['{']).map(t => t.t).join('');
            c.skip('{');
            const child = node(first, name);
            owner.children.push(child);
            protoBlock(c, child, null, depth + 1);
            c.skip('}');
            continue;
        }
        if (first === 'oneof') {
            c.next();
            const name = c.next();
            c.skip('{');
            const tmp = node('oneof', name);
            protoBlock(c, tmp, null, depth + 1);
            c.skip('}');
            for (const f of tmp.fields) owner.fields.push({ ...f, label: `oneof ${name}` });
            owner.children.push(...tmp.children);
            continue;
        }
        if (first === 'rpc') {
            c.next();
            const name = c.next();
            c.skip('(');
            const req = text(c.until([')']));
            c.skip(')');
            c.next(); // returns
            c.skip('(');
            const res = text(c.until([')']));
            c.skip(')');
            if (c.peek() === '{') { c.next(); c.until(['}']); c.skip('}'); } else c.skip(';');
            owner.fields.push({ name, type: `${req} → ${res}`, extra: /\bstream\b/.test(`${req} ${res}`) ? 'stream' : undefined });
            continue;
        }
        if (first === 'option' || first === 'syntax' || first === 'package' || first === 'import' || first === 'edition') {
            c.next();
            const ts = c.until([';']);
            c.skip(';');
            if (meta) meta.push([first, text(ts).replace(/^=\s*/, '').replace(/^(public|weak)\s/, '$1 ')]);
            continue;
        }
        if (first === 'reserved' || first === 'extensions') {
            c.next();
            const ts = c.until([';']);
            c.skip(';');
            owner.extra = `${owner.extra ? `${owner.extra}; ` : ''}${first} ${text(ts)}`;
            continue;
        }
        const ts = c.until([';', '{']);
        if (c.peek() === '{') { c.next(); c.until(['}']); c.skip('}'); } else c.skip(';');
        protoFieldOrValue(ts, owner);
    }
}

// ---- Thrift ----

function thriftType(c: Cursor): string {
    let s = c.next();
    if (c.peek() === '<') {
        let depth = 0;
        do {
            const t = c.next();
            if (t === '<') depth++;
            else if (t === '>') depth--;
            s += t === ',' ? ', ' : t;
        } while (depth > 0 && !c.eof);
    }
    return s;
}

function thriftFields(c: Cursor, owner: IdlNode, close: string): void {
    while (!c.eof && c.peek() !== close) {
        if (c.peek() === ',' || c.peek() === ';') { c.next(); continue; }
        let number: string | undefined;
        if (c.peekTok()?.kind === 'num' && c.peek(1) === ':') { number = c.next(); c.next(); }
        let label: string | undefined;
        if (c.peek() === 'required' || c.peek() === 'optional') label = c.next();
        const type = thriftType(c);
        const name = c.next();
        let extra: string | undefined;
        if (c.peek() === '=') { c.next(); extra = `= ${text(c.until([',', ';', close]).slice(0, 1))}`; }
        if (c.peek() === '(') { c.next(); c.until([')']); c.skip(')'); }
        owner.fields.push({ number, name, type, label, extra });
    }
}

function thriftBlock(c: Cursor, root: IdlNode, meta: Array<[string, string]>): void {
    while (!c.eof) {
        const kw = c.next();
        if (kw === ';' || kw === ',') continue;
        if (kw === 'namespace') { const lang = c.next(); meta.push([`namespace ${lang}`, c.next()]); continue; }
        if (kw === 'include' || kw === 'cpp_include') { meta.push(['include', c.next()]); continue; }
        if (kw === 'typedef') {
            const type = thriftType(c);
            const name = c.next();
            const n = node('typedef', name);
            n.extra = type;
            root.children.push(n);
            continue;
        }
        if (kw === 'const') {
            const type = thriftType(c);
            const name = c.next();
            c.skip('=');
            const value = text(c.until([';', ',', 'const', 'struct', 'enum', 'service', 'typedef']).slice(0, 12));
            const n = node('const', name);
            n.extra = `${type} = ${value}`;
            root.children.push(n);
            continue;
        }
        if (['struct', 'union', 'exception', 'enum', 'senum', 'service'].includes(kw)) {
            const name = c.next();
            const n = node(kw, name);
            if (c.peek() === 'extends') { c.next(); n.extra = `extends ${c.next()}`; }
            c.skip('{');
            if (kw === 'enum' || kw === 'senum') {
                while (!c.eof && c.peek() !== '}') {
                    if (c.peek() === ',' || c.peek() === ';') { c.next(); continue; }
                    const vname = c.next();
                    let number: string | undefined;
                    if (c.peek() === '=') { c.next(); number = c.next(); }
                    if (c.peek() === '(') { c.next(); c.until([')']); c.skip(')'); }
                    n.fields.push({ number, name: vname, type: '' });
                }
            } else if (kw === 'service') {
                while (!c.eof && c.peek() !== '}') {
                    if (c.peek() === ',' || c.peek() === ';') { c.next(); continue; }
                    let oneway = false;
                    if (c.peek() === 'oneway') { c.next(); oneway = true; }
                    const ret = thriftType(c);
                    const fname = c.next();
                    c.skip('(');
                    const args = node('args', '');
                    thriftFields(c, args, ')');
                    c.skip(')');
                    let throwsText = '';
                    if (c.peek() === 'throws') {
                        c.next(); c.skip('(');
                        const th = node('throws', '');
                        thriftFields(c, th, ')');
                        c.skip(')');
                        throwsText = th.fields.map(f => f.type).join(', ');
                    }
                    if (c.peek() === '(') { c.next(); c.until([')']); c.skip(')'); }
                    n.fields.push({ name: fname, type: `(${args.fields.map(f => `${f.type} ${f.name}`).join(', ')}) → ${ret}`, extra: [oneway ? 'oneway' : '', throwsText ? `throws ${throwsText}` : ''].filter(Boolean).join(' ') || undefined });
                }
            } else thriftFields(c, n, '}');
            c.skip('}');
            if (c.peek() === '(') { c.next(); c.until([')']); c.skip(')'); }
            root.children.push(n);
            continue;
        }
    }
}

// ---- FlatBuffers ----

function fbsBlock(c: Cursor, root: IdlNode, meta: Array<[string, string]>): void {
    while (!c.eof) {
        const kw = c.next();
        if (kw === ';') continue;
        if (['namespace', 'include', 'attribute', 'file_identifier', 'file_extension', 'root_type'].includes(kw)) {
            meta.push([kw, text(c.until([';']))]);
            c.skip(';');
            continue;
        }
        if (['table', 'struct', 'enum', 'union', 'rpc_service'].includes(kw)) {
            const n = node(kw, c.next());
            if (c.peek() === ':') { c.next(); n.extra = text(c.until(['{', '('])); }
            if (c.peek() === '(') { c.next(); c.until([')']); c.skip(')'); }
            c.skip('{');
            while (!c.eof && c.peek() !== '}') {
                const ts = c.until(kw === 'enum' || kw === 'union' ? [',', '}'] : [';', '}']);
                c.skip(',');
                c.skip(';');
                if (ts.length === 0) continue;
                if (kw === 'enum' || kw === 'union') {
                    const eq = ts.findIndex(t => t.t === '=');
                    const colon = ts.findIndex(t => t.t === ':');
                    n.fields.push({ name: (colon >= 0 ? ts[colon + 1] : ts[0]).t === ':' ? ts[0].t : ts[0].t, number: eq >= 0 ? ts[eq + 1]?.t : undefined, type: colon >= 0 ? ts.slice(colon + 1, eq >= 0 ? eq : undefined).map(t => t.t).join('') : '' });
                } else if (kw === 'rpc_service') {
                    // Call(Request):Response (attrs)
                    const open = ts.findIndex(t => t.t === '(');
                    const close = ts.findIndex(t => t.t === ')');
                    const res = ts.findIndex((t, k) => k > close && t.t === ':');
                    n.fields.push({ name: ts[0].t, type: `${ts.slice(open + 1, close).map(t => t.t).join('')} → ${res >= 0 ? ts[res + 1]?.t : ''}` });
                } else {
                    const colon = ts.findIndex(t => t.t === ':');
                    if (colon < 0) continue;
                    const eq = ts.findIndex((t, k) => k > colon && t.t === '=');
                    const attrs = ts.findIndex((t, k) => k > colon && t.t === '(');
                    const typeEnd = Math.min(...[eq, attrs, ts.length].filter(v => v >= 0));
                    const extraParts = [eq >= 0 ? `= ${ts[eq + 1]?.t}` : '', attrs >= 0 ? text(ts.slice(attrs + 1, ts.length - 1)) : ''].filter(Boolean);
                    n.fields.push({ name: ts.slice(0, colon).map(t => t.t).join(''), type: ts.slice(colon + 1, typeEnd).map(t => t.t).join(''), extra: extraParts.join(' ') || undefined });
                }
            }
            c.skip('}');
            root.children.push(n);
        }
    }
}

// ---- Avro ----

type Json = unknown;

function avroTypeText(t: Json, owner: IdlNode, ns: string): string {
    if (typeof t === 'string') return t;
    if (Array.isArray(t)) return t.map(x => avroTypeText(x, owner, ns)).join(' | ');
    if (t && typeof t === 'object') {
        const o = t as Record<string, unknown>;
        switch (o.type) {
            case 'array': return `array<${avroTypeText(o.items, owner, ns)}>`;
            case 'map': return `map<${avroTypeText(o.values, owner, ns)}>`;
            case 'record': case 'error': case 'enum': case 'fixed': {
                const child = avroNamed(o, ns);
                owner.children.push(child);
                return child.name;
            }
            default: return avroTypeText(o.type, owner, ns) + (o.logicalType ? ` (${String(o.logicalType)})` : '');
        }
    }
    return '?';
}

function avroNamed(o: Record<string, unknown>, ns: string): IdlNode {
    const own = typeof o.namespace === 'string' ? o.namespace : ns;
    const n = node(String(o.type), String(o.name ?? ''));
    if (typeof o.doc === 'string') n.extra = o.doc;
    if (o.type === 'enum' && Array.isArray(o.symbols)) n.fields = o.symbols.map(s => ({ name: String(s), type: '' }));
    else if (o.type === 'fixed') n.extra = `size ${String(o.size)}`;
    else if (Array.isArray(o.fields)) {
        for (const f of o.fields as Array<Record<string, unknown>>) {
            n.fields.push({
                name: String(f.name ?? ''), type: avroTypeText(f.type, n, own),
                extra: [typeof f.default !== 'undefined' ? `default ${JSON.stringify(f.default)}` : '', typeof f.doc === 'string' ? f.doc : ''].filter(Boolean).join(' · ') || undefined,
            });
        }
    }
    return n;
}

function parseAvro(src: string): IdlDoc {
    let json: Json;
    try { json = JSON.parse(src); } catch { throw new FormatError('notJson'); }
    const nodes: IdlNode[] = [];
    const meta: Array<[string, string]> = [];
    const visit = (j: Json): void => {
        if (Array.isArray(j)) { j.forEach(visit); return; }
        if (!j || typeof j !== 'object') return;
        const o = j as Record<string, unknown>;
        if (Array.isArray(o.types) && o.protocol) {
            meta.push(['protocol', String(o.protocol)]);
            if (o.namespace) meta.push(['namespace', String(o.namespace)]);
            (o.types as Json[]).forEach(visit);
            const msgs = o.messages as Record<string, Record<string, unknown>> | undefined;
            if (msgs) {
                const svc = node('protocol', String(o.protocol));
                for (const [name, m] of Object.entries(msgs)) {
                    const dummy = node('x', '');
                    const req = Array.isArray(m.request) ? (m.request as Array<Record<string, unknown>>).map(r => `${avroTypeText(r.type, dummy, '')} ${String(r.name)}`).join(', ') : '';
                    svc.fields.push({ name, type: `(${req}) → ${avroTypeText(m.response, dummy, '')}`, extra: m['one-way'] ? 'one-way' : undefined });
                }
                nodes.push(svc);
            }
            return;
        }
        if (o.type === 'record' || o.type === 'error' || o.type === 'enum' || o.type === 'fixed') {
            if (typeof o.namespace === 'string') meta.push(['namespace', o.namespace]);
            nodes.push(avroNamed(o, ''));
            return;
        }
        const wrapper = node('schema', '');
        wrapper.extra = avroTypeText(o, wrapper, '');
        nodes.push(wrapper);
    };
    visit(json);
    if (nodes.length === 0) throw new FormatError('noDefinitions');
    return { language: 'avro', meta: [...new Map(meta.map(([k, v]) => [`${k}\0${v}`, [k, v] as [string, string]])).values()], nodes, raw: src };
}

export function parseIdl(bytes: Uint8Array, filename: string): IdlDoc {
    const src = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
    const name = filename.toLowerCase();
    if (name.endsWith('.avsc')) return parseAvro(src);
    const meta: Array<[string, string]> = [];
    const root = node('file', '');
    if (name.endsWith('.thrift')) thriftBlock(new Cursor(lex(src, true)), root, meta);
    else if (name.endsWith('.fbs')) fbsBlock(new Cursor(lex(src, false)), root, meta);
    else protoBlock(new Cursor(lex(src, false)), root, meta, 0);
    if (root.children.length === 0 && meta.length === 0) throw new FormatError('noDefinitions');
    return { language: name.endsWith('.thrift') ? 'thrift' : name.endsWith('.fbs') ? 'fbs' : 'proto', meta, nodes: root.children, raw: src };
}
