/**
 * Device Tree: the source text (.dts, .dtsi) and the flattened binary (.dtb).
 * Both become the same node tree; a binary one can also be written back as
 * source. Preprocessor lines (`#include`, `#define`) are not expanded: the
 * includes are listed and everything else is left out of the tree.
 * https://devicetree-specification.readthedocs.io/
 */

import { hex, latin1Text } from './format';
import { EmbeddedError } from './error';
import type { TreeNode } from './TreeView';

export interface DtProp {
    name: string;
    /** The value as written (`<0x1 2>`, `"a", "b"`); empty for a flag property. */
    value: string;
}

export interface DtNode {
    name: string;
    labels: string[];
    props: DtProp[];
    children: DtNode[];
}

export interface DtDoc {
    roots: DtNode[];
    includes: string[];
    /** Directives such as `/dts-v1/` and `/plugin/`; for a blob the FDT header facts. */
    facts: [string, string][];
    /** Source text, written back from a blob. */
    text?: string;
}

const MAX_NODES = 200_000;

/* ───────────────────────── source ───────────────────────── */

/** Comments out; strings kept. */
function stripComments(src: string): string {
    let out = '';
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (c === '"') {
            let j = i + 1;
            while (j < src.length && src[j] !== '"' && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
            out += src.slice(i, j + 1);
            i = j + 1;
        } else if (c === '/' && src[i + 1] === '/') {
            while (i < src.length && src[i] !== '\n') i++;
        } else if (c === '/' && src[i + 1] === '*') {
            const end = src.indexOf('*/', i + 2);
            i = end < 0 ? src.length : end + 2;
            out += ' ';
        } else {
            out += c;
            i++;
        }
    }
    return out;
}

const PREPROCESSOR = /^[ \t]*#[ \t]*(include|define|undef|if|ifdef|ifndef|else|elif|endif|pragma|error|line)\b.*(?:\\\r?\n.*)*$/gm;

export function parseDts(bytes: Uint8Array): DtDoc {
    const src = stripComments(latin1Text(bytes));
    const includes: string[] = [];
    const facts: [string, string][] = [];
    let text = src.replace(/^[ \t]*\/include\/[ \t]*"([^"]*)"/gm, (_m, f: string) => { includes.push(f); return ''; });
    text = text.replace(PREPROCESSOR, line => {
        const m = /^[ \t]*#[ \t]*include[ \t]*[<"]([^>"]*)[>"]/.exec(line);
        if (m) includes.push(m[1]);
        return '';
    });
    const roots: DtNode[] = [];
    const stack: DtNode[] = [];
    let nodes = 0;
    let i = 0;
    const n = text.length;
    while (i < n) {
        // One statement: up to `{`, `;` or `}` outside a string.
        let j = i;
        let quoted = false;
        while (j < n) {
            const c = text[j];
            if (quoted) { if (c === '\\') j++; else if (c === '"') quoted = false; } else if (c === '"') quoted = true;
            else if (c === '{' || c === ';' || c === '}') break;
            j++;
        }
        const head = text.slice(i, j).replace(/\s+/g, ' ').trim();
        const term = text[j];
        i = j + 1;
        if (term === '}') {
            if (!stack.length) throw new EmbeddedError('badDts', 'unbalanced }');
            stack.pop();
            continue;
        }
        if (term === '{') {
            if (++nodes > MAX_NODES) throw new EmbeddedError('tooLarge');
            const m = /^((?:[A-Za-z_]\w*\s*:\s*)*)(.*)$/.exec(head);
            const node: DtNode = { name: (m?.[2] ?? head) || '/', labels: (m?.[1] ?? '').split(':').map(s => s.trim()).filter(Boolean), props: [], children: [] };
            if (stack.length) stack[stack.length - 1].children.push(node); else roots.push(node);
            stack.push(node);
            continue;
        }
        if (!head) continue;
        if (head.startsWith('/')) {
            const d = /^\/([\w-]+)\/\s*(.*)$/.exec(head);
            if (d && !stack.length && (d[1] === 'dts-v1' || d[1] === 'plugin' || d[1] === 'memreserve')) facts.push([d[1], d[2]]);
            else if (d && stack.length) stack[stack.length - 1].props.push({ name: `/${d[1]}/`, value: d[2] });
            continue;
        }
        if (!stack.length) continue;
        const eq = head.indexOf('=');
        stack[stack.length - 1].props.push(eq < 0 ? { name: head, value: '' } : { name: head.slice(0, eq).trim(), value: head.slice(eq + 1).trim() });
    }
    if (stack.length) throw new EmbeddedError('badDts', 'missing }');
    if (!roots.length) throw new EmbeddedError('badDts', 'no nodes');
    return { roots, includes, facts };
}

/** `.dts` that is a device tree and not a DTS audio file: the head holds `/dts-v1/` or a root / reference node. */
export function looksLikeDeviceTree(head: Uint8Array): boolean {
    for (let i = 0; i < Math.min(head.length, 1024); i++) if (head[i] === 0) return false;
    const text = latin1Text(head);
    return /\/dts-v1\//.test(text) || /^\s*\/\s*\{/m.test(text) || /^\s*&[\w-]+\s*\{/m.test(text);
}

/* ───────────────────────── binary ───────────────────────── */

const STRING_PROPS = new Set(['compatible', 'model', 'status', 'device_type', 'name', 'label', 'bootargs', 'stdout-path']);

function printableString(b: Uint8Array): string[] | null {
    if (b.length === 0 || b[b.length - 1] !== 0) return null;
    const out: string[] = [];
    let start = 0;
    for (let i = 0; i < b.length; i++) {
        if (b[i] === 0) {
            if (i === start) return null;
            out.push(latin1Text(b.subarray(start, i)));
            start = i + 1;
        } else if (b[i] < 0x20 || b[i] > 0x7e) return null;
    }
    return out;
}

function formatValue(name: string, b: Uint8Array): string {
    if (b.length === 0) return '';
    const strings = printableString(b);
    if (strings && (STRING_PROPS.has(name) || name.endsWith('-names') || b.length % 4 !== 0 || /[a-zA-Z]/.test(strings[0]))) {
        return strings.map(s => JSON.stringify(s)).join(', ');
    }
    if (b.length % 4 === 0) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
        const words: string[] = [];
        for (let o = 0; o < b.length && words.length < 256; o += 4) {
            const w = dv.getUint32(o, false);
            words.push(w < 10 ? String(w) : `0x${w.toString(16)}`);
        }
        return `<${words.join(' ')}${b.length / 4 > 256 ? ' …' : ''}>`;
    }
    return `[${Array.from(b.subarray(0, 512), v => hex(v, 2).toLowerCase()).join(' ')}${b.length > 512 ? ' …' : ''}]`;
}

/** Flattened Device Tree blob (version 17 and earlier layouts share these tokens). */
export function parseDtb(bytes: Uint8Array): DtDoc {
    if (bytes.length < 40) throw new EmbeddedError('notDtb');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, false) !== 0xd00dfeed) throw new EmbeddedError('notDtb');
    const total = dv.getUint32(4, false);
    const offStruct = dv.getUint32(8, false);
    const offStrings = dv.getUint32(12, false);
    const offRsv = dv.getUint32(16, false);
    const version = dv.getUint32(20, false);
    const bootCpu = dv.getUint32(28, false);
    const sizeStrings = dv.getUint32(32, false);
    const sizeStruct = version >= 17 ? dv.getUint32(36, false) : bytes.length - offStruct;
    if (offStruct >= bytes.length || offStrings >= bytes.length) throw new EmbeddedError('badDtb');
    const structEnd = Math.min(bytes.length, offStruct + sizeStruct);
    const stringAt = (off: number): string => {
        const p = offStrings + off;
        const end = Math.min(bytes.length, offStrings + sizeStrings);
        let q = p;
        while (q < end && bytes[q] !== 0) q++;
        return latin1Text(bytes.subarray(p, q));
    };
    const facts: [string, string][] = [
        ['fdtVersion', String(version)], ['totalSize', `${total} B`], ['bootCpu', String(bootCpu)],
    ];
    const rsv: string[] = [];
    for (let p = offRsv; p + 16 <= bytes.length && rsv.length < 64; p += 16) {
        const addr = dv.getBigUint64(p, false), size = dv.getBigUint64(p + 8, false);
        if (addr === 0n && size === 0n) break;
        rsv.push(`${addr.toString(16)} ${size.toString(16)}`);
    }
    for (const r of rsv) facts.push(['memreserve', r]);

    const roots: DtNode[] = [];
    const stack: DtNode[] = [];
    let p = offStruct;
    let nodes = 0;
    let done = false;
    while (p + 4 <= structEnd && !done) {
        const tok = dv.getUint32(p, false);
        p += 4;
        switch (tok) {
            case 1: {
                let q = p;
                while (q < structEnd && bytes[q] !== 0) q++;
                const name = latin1Text(bytes.subarray(p, q)) || '/';
                p = (q + 1 + 3) & ~3;
                if (++nodes > MAX_NODES) throw new EmbeddedError('tooLarge');
                const node: DtNode = { name, labels: [], props: [], children: [] };
                if (stack.length) stack[stack.length - 1].children.push(node); else roots.push(node);
                stack.push(node);
                break;
            }
            case 2:
                if (!stack.length) throw new EmbeddedError('badDtb');
                stack.pop();
                break;
            case 3: {
                if (p + 8 > structEnd || !stack.length) throw new EmbeddedError('badDtb');
                const len = dv.getUint32(p, false);
                const nameOff = dv.getUint32(p + 4, false);
                p += 8;
                if (p + len > structEnd) throw new EmbeddedError('badDtb');
                const name = stringAt(nameOff);
                stack[stack.length - 1].props.push({ name, value: formatValue(name, bytes.subarray(p, p + len)) });
                p = (p + len + 3) & ~3;
                break;
            }
            case 4: break;
            case 9: done = true; break;
            default: throw new EmbeddedError('badDtb');
        }
    }
    if (!roots.length) throw new EmbeddedError('badDtb');
    const doc: DtDoc = { roots, includes: [], facts };
    doc.text = dtsText(doc);
    return doc;
}

function writeNode(n: DtNode, depth: number, out: string[]) {
    const pad = '\t'.repeat(depth);
    out.push(`${pad}${n.labels.map(l => `${l}: `).join('')}${n.name} {`);
    for (const p of n.props) out.push(`${pad}\t${p.value ? `${p.name} = ${p.value}` : p.name};`);
    if (n.props.length && n.children.length) out.push('');
    n.children.forEach((c, i) => {
        writeNode(c, depth + 1, out);
        if (i < n.children.length - 1) out.push('');
    });
    out.push(`${pad}};`);
}

/** The tree as source text. */
function dtsText(doc: DtDoc): string {
    const out = ['/dts-v1/;', ''];
    for (const [k, v] of doc.facts) if (k === 'memreserve') out.push(`/memreserve/ ${v};`);
    for (const r of doc.roots) writeNode(r, 0, out);
    return out.join('\n');
}

/** The tree: nodes first with their labels, each node's properties as leaves. */
export function dtTree(roots: DtNode[]): TreeNode[] {
    const build = (n: DtNode, id: string): TreeNode => ({
        id,
        label: n.name,
        meta: n.labels.length ? n.labels.join(', ') : undefined,
        children: [
            ...n.children.map((c, i) => build(c, `${id}/${i}`)),
            ...n.props.map((p, i) => ({ id: `${id}#${i}`, label: p.value ? `${p.name} = ${p.value.length > 240 ? `${p.value.slice(0, 240)} …` : p.value}` : p.name })),
        ],
    });
    return roots.map((r, i) => build(r, String(i)));
}
