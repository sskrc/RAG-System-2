import { load as loadYaml } from 'js-yaml';
import { FormatError, asArray, asRecord, clip, section, str, type DocModel, type TableRow } from './model';

// API descriptions: OpenAPI / Swagger and AsyncAPI (YAML or JSON), and GraphQL
// SDL. Each lists its operations (or types) and, for a row opened, the detail.

const MAX_YAML_BYTES = 6 * 1024 * 1024;

type Obj = Record<string, unknown>;

const refName = (ref: string): string => ref.split('/').pop() ?? ref;

/** A schema as one short type phrase: `string`, `Pet[]`, `object{3}`, `A | B`. */
function typeOf(schema: unknown, depth = 0): string {
    const s = asRecord(schema);
    if (!s) return '';
    if (typeof s.$ref === 'string') return refName(s.$ref);
    if (depth > 4) return '…';
    if (s.type === 'array') return `${typeOf(s.items, depth + 1) || 'any'}[]`;
    for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
        const list = asArray(s[key]);
        if (list.length) return list.map(x => typeOf(x, depth + 1) || 'any').join(key === 'allOf' ? ' & ' : ' | ');
    }
    const t = Array.isArray(s.type) ? s.type.map(str).join(' | ') : str(s.type);
    const fmt = str(s.format);
    if (t === 'object' || (!t && s.properties)) return `object{${Object.keys(asRecord(s.properties) ?? {}).length}}`;
    if (asArray(s.enum).length) return `${t || 'enum'}(${asArray(s.enum).slice(0, 6).map(str).join(', ')}${asArray(s.enum).length > 6 ? ', …' : ''})`;
    return fmt ? `${t}<${fmt}>` : t;
}

function schemaDetail(name: string, schema: Obj): string {
    const lines: string[] = [];
    const required = new Set(asArray(schema.required).map(str));
    if (schema.description) lines.push(str(schema.description), '');
    const props = asRecord(schema.properties);
    if (props) {
        for (const [k, v] of Object.entries(props)) {
            const o = asRecord(v) ?? {};
            lines.push(`${k}${required.has(k) ? '*' : ''}: ${typeOf(o) || 'any'}${o.description ? `  — ${str(o.description).split('\n')[0]}` : ''}`);
        }
    } else {
        lines.push(`${name}: ${typeOf(schema) || 'any'}`);
    }
    return lines.join('\n');
}

function schemaRows(schemas: Obj | null): TableRow[] {
    if (!schemas) return [];
    return Object.entries(schemas).map(([name, v]) => {
        const o = asRecord(v) ?? {};
        const props = asRecord(o.properties);
        return {
            cells: [name, typeOf(o), props ? Object.keys(props).length : null, asArray(o.required).length || null, str(o.description).split('\n')[0]],
            detail: schemaDetail(name, o),
        };
    });
}

const schemaColumns = [{ key: 'name', mono: true }, { key: 'type', mono: true }, { key: 'properties', num: true }, { key: 'required', num: true }, { key: 'description' }];

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

function openApi(doc: Obj): DocModel {
    const info = asRecord(doc.info) ?? {};
    const ops: TableRow[] = [];
    const paths = asRecord(doc.paths) ?? {};
    for (const [path, item] of Object.entries(paths)) {
        const pi = asRecord(item);
        if (!pi) continue;
        const shared = asArray(pi.parameters);
        for (const m of HTTP_METHODS) {
            const op = asRecord(pi[m]);
            if (!op) continue;
            const params = [...shared, ...asArray(op.parameters)].map(p => asRecord(p) ?? {});
            const lines: string[] = [];
            if (op.description) lines.push(str(op.description), '');
            if (params.length) {
                lines.push('parameters');
                for (const p of params) lines.push(`  ${str(p.in) || '?'} ${str(p.name) || refName(str(p.$ref))}${p.required ? '*' : ''}: ${typeOf(p.schema) || str(p.type)}`);
            }
            const body = asRecord(asRecord(op.requestBody)?.content);
            if (body) {
                lines.push('requestBody');
                for (const [mt, v] of Object.entries(body)) lines.push(`  ${mt}: ${typeOf(asRecord(v)?.schema)}`);
            }
            const responses = asRecord(op.responses);
            if (responses) {
                lines.push('responses');
                for (const [code, r] of Object.entries(responses)) {
                    const ro = asRecord(r) ?? {};
                    const content = asRecord(ro.content);
                    const type = content ? Object.values(content).map(v => typeOf(asRecord(v)?.schema)).filter(Boolean)[0] ?? '' : typeOf(ro.schema);
                    lines.push(`  ${code}: ${str(ro.description).split('\n')[0]}${type ? `  [${type}]` : ''}`);
                }
            }
            ops.push({
                cells: [m.toUpperCase(), path, str(op.operationId), str(op.summary), asArray(op.tags).map(str).join(', '), op.deprecated ? '✓' : ''],
                detail: lines.join('\n'),
            });
        }
    }
    const version = str(doc.openapi) || str(doc.swagger);
    const summary: Array<[string, string]> = [['specVersion', version], ['title', str(info.title)], ['apiVersion', str(info.version)]];
    const servers = asArray(doc.servers).map(s => str(asRecord(s)?.url)).filter(Boolean);
    if (servers.length) summary.push(['servers', servers.join(', ')]);
    else if (doc.host) summary.push(['servers', `${str(doc.host)}${str(doc.basePath)}`]);
    if (info.description) summary.push(['description', str(info.description).split('\n')[0]]);
    const components = asRecord(doc.components);
    const schemas = asRecord(components?.schemas) ?? asRecord(doc.definitions);
    return {
        format: doc.swagger ? 'swagger' : 'openapi',
        summary: summary.filter(([, v]) => v),
        sections: [
            section('operations', [{ key: 'method', mono: true }, { key: 'path', mono: true }, { key: 'operationId', mono: true }, { key: 'summary' }, { key: 'tags' }, { key: 'deprecated' }], ops),
            section('schemas', schemaColumns, schemaRows(schemas)),
        ],
        notes: [],
    };
}

function asyncApi(doc: Obj): DocModel {
    const info = asRecord(doc.info) ?? {};
    const rows: TableRow[] = [];
    const channels = asRecord(doc.channels) ?? {};
    const messageName = (m: unknown): string => {
        const o = asRecord(m);
        if (!o) return '';
        if (typeof o.$ref === 'string') return refName(o.$ref);
        const oneOf = asArray(o.oneOf);
        if (oneOf.length) return oneOf.map(messageName).join(' | ');
        return str(o.name) || str(o.title) || str(o.summary);
    };
    for (const [name, ch] of Object.entries(channels)) {
        const c = asRecord(ch) ?? {};
        const address = str(c.address) || name;
        let found = false;
        for (const action of ['publish', 'subscribe'] as const) {
            const op = asRecord(c[action]);
            if (!op) continue;
            found = true;
            rows.push({ cells: [action, address, messageName(op.message), str(op.summary) || str(op.operationId)], detail: clip(JSON.stringify(op, null, 2), 20000) });
        }
        // AsyncAPI 3 puts the messages on the channel and the actions in `operations`.
        const msgs = asRecord(c.messages);
        if (!found && msgs) rows.push({ cells: ['', address, Object.keys(msgs).join(', '), str(c.description).split('\n')[0]] });
    }
    for (const [name, op] of Object.entries(asRecord(doc.operations) ?? {})) {
        const o = asRecord(op) ?? {};
        const chRef = str(asRecord(o.channel)?.$ref);
        rows.push({ cells: [str(o.action), refName(chRef) || name, '', str(o.summary) || name], detail: clip(JSON.stringify(o, null, 2), 20000) });
    }
    const components = asRecord(doc.components);
    const messages: TableRow[] = Object.entries(asRecord(components?.messages) ?? {}).map(([name, m]) => {
        const o = asRecord(m) ?? {};
        return { cells: [name, typeOf(o.payload), str(o.summary) || str(o.title)], detail: clip(JSON.stringify(o.payload ?? o, null, 2), 20000) };
    });
    const summary: Array<[string, string]> = [['specVersion', str(doc.asyncapi)], ['title', str(info.title)], ['apiVersion', str(info.version)]];
    const servers = asRecord(doc.servers);
    if (servers) summary.push(['servers', Object.entries(servers).map(([k, v]) => str(asRecord(v)?.url) || str(asRecord(v)?.host) || k).join(', ')]);
    return {
        format: 'asyncapi',
        summary: summary.filter(([, v]) => v),
        sections: [
            section('channels', [{ key: 'action', mono: true }, { key: 'channel', mono: true }, { key: 'message' }, { key: 'summary' }], rows),
            section('messages', [{ key: 'name', mono: true }, { key: 'payload', mono: true }, { key: 'summary' }], messages),
            section('schemas', schemaColumns, schemaRows(asRecord(components?.schemas))),
        ],
        notes: [],
    };
}

export function parseOpenApiLike(bytes: Uint8Array): DocModel {
    if (bytes.length > MAX_YAML_BYTES) throw new FormatError('tooBig');
    const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '');
    let doc: Obj | null;
    try {
        // JSON is YAML, but the JSON parser says what is wrong when it is JSON.
        doc = asRecord(text.trimStart().startsWith('{') ? JSON.parse(text) : loadYaml(text));
    } catch (e) {
        throw new FormatError('yaml', e instanceof Error ? e.message.split('\n')[0] : undefined);
    }
    if (!doc) throw new FormatError('notApi');
    let model: DocModel;
    if (doc.asyncapi !== undefined) model = asyncApi(doc);
    else if (doc.openapi !== undefined || doc.swagger !== undefined || doc.paths !== undefined) model = openApi(doc);
    else throw new FormatError('notApi');
    model.raw = text;
    return model;
}

// ───────────────────────── GraphQL SDL ─────────────────────────

interface GqlField { name: string; args: string; type: string; description: string }
interface GqlDef { kind: string; name: string; implements: string[]; fields: GqlField[]; values: string[]; members: string[]; description: string }

const BASE_SCALARS = new Set(['Int', 'Float', 'String', 'Boolean', 'ID']);

const baseType = (t: string): string => t.replace(/[[\]!]/g, '');

function parseSdl(text: string): GqlDef[] {
    const defs: GqlDef[] = [];
    let i = 0;
    const n = text.length;
    const skipWs = () => {
        while (i < n) {
            const c = text[i];
            if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ',' || c === '\uFEFF') i++;
            else if (c === '#') { while (i < n && text[i] !== '\n') i++; }
            else break;
        }
    };
    const readDescription = (): string => {
        skipWs();
        if (text.startsWith('"""', i)) {
            const end = text.indexOf('"""', i + 3);
            const body = text.slice(i + 3, end < 0 ? n : end);
            i = end < 0 ? n : end + 3;
            return body.trim();
        }
        if (text[i] === '"') {
            let j = i + 1;
            while (j < n && text[j] !== '"' && text[j] !== '\n') { if (text[j] === '\\') j++; j++; }
            const body = text.slice(i + 1, j);
            i = j + 1;
            return body;
        }
        return '';
    };
    const readName = (): string => {
        skipWs();
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i, i + 200));
        if (!m) return '';
        i += m[0].length;
        return m[0];
    };
    const skipBalanced = (open: string, close: string): string => {
        const start = i;
        let depth = 0;
        while (i < n) {
            const c = text[i];
            if (c === '"') { // a string inside: skip it whole
                if (text.startsWith('"""', i)) { const e = text.indexOf('"""', i + 3); i = e < 0 ? n : e + 3; continue; }
                i++; while (i < n && text[i] !== '"') { if (text[i] === '\\') i++; i++; } i++; continue;
            }
            if (c === open) depth++;
            else if (c === close) { depth--; if (depth === 0) { i++; break; } }
            i++;
        }
        return text.slice(start + 1, i - 1);
    };
    const skipDirectives = () => {
        for (;;) {
            skipWs();
            if (text[i] !== '@') return;
            i++; readName(); skipWs();
            if (text[i] === '(') skipBalanced('(', ')');
        }
    };
    const readType = (): string => {
        skipWs();
        const start = i;
        let depth = 0;
        while (i < n) {
            const c = text[i];
            if (c === '[') depth++;
            else if (c === ']') depth--;
            else if (!/[A-Za-z0-9_!]/.test(c)) break;
            i++;
            if (depth === 0 && c !== '[' && !/[A-Za-z0-9_!]/.test(text[i] ?? '')) break;
        }
        return text.slice(start, i);
    };
    let guard = 0;
    while (i < n && guard++ < 200000) {
        const description = readDescription();
        let kind = readName();
        if (!kind) { i++; continue; }
        if (kind === 'extend') kind = readName();
        const def: GqlDef = { kind, name: '', implements: [], fields: [], values: [], members: [], description };
        if (kind === 'schema') {
            skipDirectives(); skipWs();
            if (text[i] === '{') {
                const body = skipBalanced('{', '}');
                def.name = 'schema';
                def.values = body.split(/\n/).map(s => s.trim()).filter(Boolean);
                defs.push(def);
            }
            continue;
        }
        if (kind === 'directive') {
            skipWs(); if (text[i] === '@') i++;
            def.name = `@${readName()}`;
            skipWs(); if (text[i] === '(') skipBalanced('(', ')');
            skipWs();
            // `repeatable on A | B`: read to the end of the line.
            const e = text.indexOf('\n', i);
            const rest = text.slice(i, e < 0 ? n : e).trim();
            i = e < 0 ? n : e;
            def.members = rest.replace(/^(repeatable\s+)?on\s+/, '').split('|').map(s => s.trim()).filter(Boolean);
            defs.push(def);
            continue;
        }
        if (!['type', 'interface', 'input', 'enum', 'union', 'scalar'].includes(kind)) continue;
        def.name = readName();
        if (!def.name) continue;
        skipWs();
        if (text.startsWith('implements', i)) {
            i += 10;
            for (;;) {
                skipWs();
                if (text[i] === '&') { i++; continue; }
                if (text[i] === '{' || text[i] === '@' || i >= n) break;
                const name = readName();
                if (!name) break;
                def.implements.push(name);
            }
        }
        skipDirectives();
        skipWs();
        if (kind === 'union') {
            if (text[i] === '=') {
                i++;
                for (;;) {
                    skipWs();
                    if (text[i] === '|') { i++; continue; }
                    const before = i;
                    const name = readName();
                    if (!name) break;
                    def.members.push(name);
                    skipWs();
                    if (text[i] !== '|') break;
                    if (i === before) break;
                }
            }
        } else if (text[i] === '{') {
            const bodyStart = i;
            const body = skipBalanced('{', '}');
            if (kind === 'enum') {
                const sub = body;
                for (const raw of sub.split('\n')) {
                    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(raw);
                    if (m && !raw.trim().startsWith('#') && !raw.trim().startsWith('"')) def.values.push(m[1]);
                }
            } else {
                // Fields: reuse the scanner on the body.
                const saveI = i;
                i = bodyStart + 1;
                const end = bodyStart + 1 + body.length;
                while (i < end) {
                    const fd = readDescription();
                    const fname = readName();
                    if (!fname) { i++; continue; }
                    skipWs();
                    let args = '';
                    if (text[i] === '(') args = skipBalanced('(', ')').replace(/\s+/g, ' ').trim();
                    skipWs();
                    let type = '';
                    if (text[i] === ':') { i++; type = readType(); }
                    skipWs();
                    if (text[i] === '=') { // default value of an input field: to the end of the line
                        const e = text.indexOf('\n', i);
                        i = e < 0 ? n : e;
                    }
                    skipDirectives();
                    def.fields.push({ name: fname, args, type, description: fd });
                }
                i = Math.max(saveI, end + 1);
            }
        }
        defs.push(def);
    }
    return defs;
}

export function parseGraphql(bytes: Uint8Array): DocModel {
    const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '');
    const defs = parseSdl(text);
    if (defs.length === 0) throw new FormatError('notApi');
    const names = new Set(defs.map(d => d.name));
    const rows: TableRow[] = defs.map(d => {
        const lines: string[] = [];
        if (d.description) lines.push(d.description, '');
        for (const f of d.fields) lines.push(`${f.name}${f.args ? `(${f.args})` : ''}: ${f.type}${f.description ? `  — ${f.description.split('\n')[0]}` : ''}`);
        if (d.values.length) lines.push(...d.values);
        if (d.members.length) lines.push(d.members.join(' | '));
        return {
            cells: [d.kind, d.name, d.implements.join(', '), d.fields.length || d.values.length || d.members.length || null, d.description.split('\n')[0]],
            detail: lines.join('\n'),
        };
    });
    const relations: TableRow[] = [];
    for (const d of defs) {
        for (const f of d.fields) {
            const target = baseType(f.type);
            if (target && !BASE_SCALARS.has(target) && names.has(target)) relations.push({ cells: [d.name, f.name, f.type, target] });
        }
        for (const m of d.members) if (names.has(m)) relations.push({ cells: [d.name, '|', 'union', m] });
        for (const m of d.implements) if (names.has(m)) relations.push({ cells: [d.name, 'implements', '', m] });
    }
    const count = (k: string) => defs.filter(d => d.kind === k).length;
    const summary: Array<[string, string]> = [
        ['types', String(count('type'))], ['inputs', String(count('input'))], ['enums', String(count('enum'))],
        ['interfaces', String(count('interface'))], ['unions', String(count('union'))], ['scalars', String(count('scalar'))],
    ];
    return {
        format: 'graphql',
        summary: summary.filter(([, v]) => v !== '0'),
        sections: [
            section('types', [{ key: 'kind', mono: true }, { key: 'name', mono: true }, { key: 'implements' }, { key: 'members', num: true }, { key: 'description' }], rows),
            section('relations', [{ key: 'from', mono: true }, { key: 'field', mono: true }, { key: 'type', mono: true }, { key: 'to', mono: true }], relations),
        ],
        notes: [],
        raw: text,
    };
}
