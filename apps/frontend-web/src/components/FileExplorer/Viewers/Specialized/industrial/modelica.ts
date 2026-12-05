// Modelica source (.mo): the classes as a tree (packages, models, connectors, functions...),
// each one's components, `extends` and equations. A light reader, not a compiler: it follows
// the language's block structure (`end Name;`, `end if;`) and the statement boundary `;`.

import { IndustrialError, makeTable, type IndustrialDoc, type InfoRow } from './types';

interface Tok {
    t: 'id' | 'str' | 'num' | 'sym';
    v: string;
    start: number;
    end: number;
}

const MAX_TOKENS = 3_000_000;

function tokenize(src: string): Tok[] {
    const out: Tok[] = [];
    const re = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"((?:[^"\\]|\\[\s\S])*)"|([A-Za-z_][\w]*|'(?:[^'\\]|\\.)*')|(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+)|(:=|==|<=|>=|<>|\.\+|\.-|\.\*|\.\/|\.\^|[^\s])/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
        if (m[0].startsWith('/*') || m[0].startsWith('//')) continue;
        const start = m.index;
        const end = start + m[0].length;
        if (m[1] !== undefined) out.push({ t: 'str', v: m[1], start, end });
        else if (m[2] !== undefined) out.push({ t: 'id', v: m[2], start, end });
        else if (m[3] !== undefined) out.push({ t: 'num', v: m[3], start, end });
        else out.push({ t: 'sym', v: m[4], start, end });
        if (out.length > MAX_TOKENS) throw new IndustrialError('TRUNCATED');
    }
    return out;
}

const CLASS_KINDS = new Set(['class', 'model', 'block', 'connector', 'record', 'package', 'function', 'type', 'operator']);
const PREFIXES = new Set(['encapsulated', 'partial', 'final', 'replaceable', 'redeclare', 'inner', 'outer', 'expandable', 'pure', 'impure']);
const SECTIONS = new Set(['equation', 'algorithm', 'initial', 'protected', 'public', 'external']);
const COMPONENT_PREFIXES = new Set(['flow', 'stream', 'input', 'output', 'parameter', 'constant', 'discrete', 'final', 'inner', 'outer', 'replaceable', 'each']);

interface ClassInfo {
    path: string;
    depth: number;
    kind: string;
    description: string;
    extendsList: string[];
    components: { prefix: string; type: string; name: string; modifier: string; description: string }[];
    equations: string[];
    algorithms: string[];
}

export function parseModelica(src: string): IndustrialDoc {
    const toks = tokenize(src);
    let i = 0;
    const classes: ClassInfo[] = [];
    const peek = (k = 0) => toks[i + k];
    const isId = (t: Tok | undefined, v?: string) => t?.t === 'id' && (v === undefined || t.v === v);
    const isSym = (t: Tok | undefined, v: string) => t?.t === 'sym' && t.v === v;
    const text = (a: number, b: number) => src.slice(toks[a].start, toks[b].end).replace(/\s+/g, ' ').trim();

    /** Index of the `;` that ends the statement starting at `from` (brackets balanced), or the token count. */
    const statementEnd = (from: number): number => {
        let depth = 0;
        for (let k = from; k < toks.length; k++) {
            const t = toks[k];
            if (t.t !== 'sym') continue;
            if (t.v === '(' || t.v === '[' || t.v === '{') depth++;
            else if (t.v === ')' || t.v === ']' || t.v === '}') depth--;
            else if (t.v === ';' && depth <= 0) return k;
        }
        return toks.length - 1;
    };

    const startsClass = (k: number): boolean => {
        let j = k;
        while (isId(toks[j]) && PREFIXES.has(toks[j].v)) j++;
        if (isId(toks[j], 'operator') && isId(toks[j + 1]) && ['function', 'record'].includes(toks[j + 1].v)) return true;
        return isId(toks[j]) && CLASS_KINDS.has(toks[j].v) && isId(toks[j + 1]);
    };

    const parseClass = (parent: string, depth: number): void => {
        const kinds: string[] = [];
        while (isId(peek()) && PREFIXES.has(peek().v)) kinds.push(toks[i++].v);
        let word = peek().v;
        i++;
        if (word === 'operator' && isId(peek()) && ['function', 'record'].includes(peek().v)) {
            word = `operator ${peek().v}`;
            i++;
        }
        const kind = [...kinds.filter(k => ['partial', 'expandable', 'pure', 'impure'].includes(k)), word].join(' ');
        const name = peek().v;
        i++;
        const path = parent ? `${parent}.${name}` : name;
        const info: ClassInfo = { path, depth, kind, description: '', extendsList: [], components: [], equations: [], algorithms: [] };
        if (classes.length < 5000) classes.push(info);
        // Short definition: `type T = Real(unit="m");`, `connector C = input Real;`
        if (isSym(peek(), '=')) {
            const e = statementEnd(i);
            let cut = e;
            let nest = 0;
            for (let k = i + 1; k < e; k++) {
                if (toks[k].t === 'sym') nest += toks[k].v === '(' || toks[k].v === '[' ? 1 : toks[k].v === ')' || toks[k].v === ']' ? -1 : 0;
                if (toks[k].t === 'str' && nest === 0) {
                    info.description = toks[k].v;
                    cut = k;
                    break;
                }
            }
            if (cut > i + 1) info.extendsList.push(text(i + 1, cut - 1).slice(0, 160));
            i = e + 1;
            return;
        }
        if (peek()?.t === 'str') {
            info.description = peek().v;
            i++;
        }
        let section: 'public' | 'equation' | 'algorithm' = 'public';
        let depthBlock = 0;
        while (i < toks.length) {
            const t = peek();
            if (isId(t, 'end') && depthBlock === 0 && isId(peek(1), name)) {
                i = statementEnd(i) + 1;
                return;
            }
            if (isId(t, 'end') && isId(peek(1)) && ['if', 'for', 'when', 'while'].includes(peek(1).v)) {
                depthBlock = Math.max(0, depthBlock - 1);
                i = statementEnd(i) + 1;
                continue;
            }
            if (section === 'public' && startsClass(i)) {
                parseClass(path, depth + 1);
                continue;
            }
            if (isId(t) && SECTIONS.has(t.v) && depthBlock === 0) {
                if (t.v === 'equation' || (t.v === 'initial' && isId(peek(1), 'equation'))) section = 'equation';
                else if (t.v === 'algorithm' || (t.v === 'initial' && isId(peek(1), 'algorithm'))) section = 'algorithm';
                else if (t.v === 'external') { i = statementEnd(i) + 1; continue; }
                else section = 'public';
                i += t.v === 'initial' ? 2 : 1;
                continue;
            }
            if (isId(t, 'annotation') && isSym(peek(1), '(')) {
                i = statementEnd(i) + 1;
                continue;
            }
            const e = statementEnd(i);
            if (section === 'public') {
                if (isId(t, 'extends')) {
                    info.extendsList.push(text(i + 1, e - 1 < i + 1 ? i + 1 : e - 1).replace(/\s*annotation.*$/, '').slice(0, 160));
                } else if (isId(t, 'import')) {
                    // imports are not listed
                } else {
                    const comp = parseComponent(i, e);
                    if (comp) info.components.push(comp);
                }
            } else {
                // `if ... then`, `for ... loop`, `when ... then` open a block that `end if;` closes.
                if (isId(t) && ['if', 'for', 'when', 'while'].includes(t.v)) depthBlock++;
                const body = text(i, Math.max(i, e - (isSym(toks[e], ';') ? 1 : 0)));
                if (body && !/^(else|elseif|elsewhen)\b/.test(body) || depthBlock > 0) {
                    (section === 'equation' ? info.equations : info.algorithms).push(body);
                }
                // A statement like `if c then a = 1;` ends at the first `;` but the block goes on.
            }
            i = e + 1;
        }
    };

    const parseComponent = (from: number, to: number): ClassInfo['components'][number] | null => {
        let k = from;
        const prefixes: string[] = [];
        while (k < to && isId(toks[k]) && COMPONENT_PREFIXES.has(toks[k].v)) prefixes.push(toks[k++].v);
        if (!isId(toks[k])) return null;
        // type name: dotted
        let typeEnd = k;
        while (isSym(toks[typeEnd + 1], '.') && isId(toks[typeEnd + 2])) typeEnd += 2;
        const typeText = text(k, typeEnd);
        k = typeEnd + 1;
        if (isSym(toks[k], '[')) {
            let d = 0;
            for (; k < to; k++) {
                if (isSym(toks[k], '[')) d++;
                else if (isSym(toks[k], ']') && --d === 0) { k++; break; }
            }
        }
        if (!isId(toks[k]) || k >= to + 0 && !isId(toks[k])) return null;
        const name = toks[k].v;
        k++;
        let modEnd = k;
        let description = '';
        let depth = 0;
        for (; modEnd < to; modEnd++) {
            const t = toks[modEnd];
            if (t.t === 'sym') {
                if (t.v === '(' || t.v === '[') depth++;
                else if (t.v === ')' || t.v === ']') depth--;
            }
            if (depth === 0 && t.t === 'str') { description = t.v; break; }
            if (depth === 0 && isId(t, 'annotation')) break;
        }
        const modifier = modEnd > k ? text(k, modEnd - 1) : '';
        return { prefix: prefixes.join(' '), type: typeText, name, modifier: modifier.slice(0, 200), description };
    };

    let within = '';
    if (isId(peek(), 'within')) {
        const e = statementEnd(i);
        within = e > i + 1 ? text(i + 1, e - 1) : '';
        i = e + 1;
    }
    let guard = 0;
    while (i < toks.length && guard++ < 100000) {
        if (startsClass(i)) parseClass('', 0);
        else i++;
    }
    if (!classes.length) throw new IndustrialError('FORMAT', 'no class found');

    const kindCount = new Map<string, number>();
    for (const c of classes) kindCount.set(c.kind, (kindCount.get(c.kind) ?? 0) + 1);
    const info: InfoRow[] = [];
    if (within) info.push(['within', within]);
    info.push(['classes', String(classes.length)]);
    for (const [k, v] of kindCount) info.push([k, String(v)]);
    const tables = [
        makeTable('classes', ['class', 'kind', 'description', 'extends', 'components', 'equations'], classes.map(c => [
            `${'  '.repeat(c.depth)}${c.path.split('.').pop()}`, c.kind, c.description, c.extendsList.join(', '), String(c.components.length), String(c.equations.length + c.algorithms.length),
        ])),
        makeTable('components', ['class', 'prefix', 'type', 'name', 'modifier', 'description'], classes.flatMap(c => c.components.map(x => [c.path, x.prefix, x.type, x.name, x.modifier, x.description]))),
        makeTable('equations', ['class', 'section', 'text'], classes.flatMap(c => [
            ...c.equations.map(e => [c.path, 'equation', e]),
            ...c.algorithms.map(e => [c.path, 'algorithm', e]),
        ])),
    ].filter(t => t.total > 0);
    return { format: 'Modelica', title: 'Modelica', info, scenes: [], tables, text: src, notes: [] };
}
