// A dependency-free XML reader, just enough for Eagle CAD files.
//
// `DOMParser` would do the job in a browser, but the viewer parsers are unit
// tested under vitest's node environment where it does not exist, and pulling a
// DOM shim in for one format is worse than 120 lines. Eagle XML has no
// namespaces and no mixed content beyond `<text>` bodies, so the subset here is
// the whole language as far as these files are concerned.

export interface XmlNode {
    tag: string;
    attrs: Record<string, string>;
    children: XmlNode[];
    /** Concatenated text content of this element (not of its children). */
    text: string;
}

const ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};

export function decodeEntities(s: string): string {
    if (!s.includes('&')) return s;
    return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, body: string) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X'
                ? parseInt(body.slice(2), 16)
                : parseInt(body.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        return ENTITIES[body] ?? m;
    });
}

const EMPTY: XmlNode = { tag: '', attrs: {}, children: [], text: '' };

/**
 * Parse a document and return its root element.
 *
 * Prolog, DOCTYPE, comments and CDATA are skipped; a malformed close tag is
 * tolerated by unwinding to the matching open tag, because a viewer should
 * still show what it can of a slightly broken file.
 */
export function parseXml(src: string): XmlNode {
    let i = 0;
    const n = src.length;
    const root: XmlNode = { tag: '#document', attrs: {}, children: [], text: '' };
    const stack: XmlNode[] = [root];
    // How many open elements of each name are on the stack. A close tag with
    // no open element of its name is dropped without looking: walking the
    // whole stack for it, once per stray close tag, was depth x close tags
    // (SD-39).
    const open = new Map<string, number>();

    const cur = () => stack[stack.length - 1];

    while (i < n) {
        const lt = src.indexOf('<', i);
        if (lt < 0) break;
        if (lt > i) {
            const chunk = src.slice(i, lt);
            if (/\S/.test(chunk)) cur().text += decodeEntities(chunk);
        }
        i = lt;

        if (src.startsWith('<!--', i)) {
            const end = src.indexOf('-->', i + 4);
            i = end < 0 ? n : end + 3;
            continue;
        }
        if (src.startsWith('<![CDATA[', i)) {
            const end = src.indexOf(']]>', i + 9);
            cur().text += src.slice(i + 9, end < 0 ? n : end);
            i = end < 0 ? n : end + 3;
            continue;
        }
        if (src.startsWith('<?', i)) {
            const end = src.indexOf('?>', i + 2);
            i = end < 0 ? n : end + 2;
            continue;
        }
        if (src.startsWith('<!', i)) {
            // DOCTYPE, possibly with an internal subset in brackets.
            let depth = 0;
            let j = i + 2;
            for (; j < n; j++) {
                const c = src[j];
                if (c === '[') depth++;
                else if (c === ']') depth--;
                else if (c === '>' && depth <= 0) break;
            }
            i = j + 1;
            continue;
        }
        if (src.startsWith('</', i)) {
            const end = src.indexOf('>', i);
            const name = src.slice(i + 2, end < 0 ? n : end).trim();
            i = end < 0 ? n : end + 1;
            if (!open.get(name)) continue;
            let s = stack.length - 1;
            for (; s > 0 && stack[s].tag !== name; s--) open.set(stack[s].tag, open.get(stack[s].tag)! - 1);
            // stack[s] is the element being closed.
            open.set(name, open.get(name)! - 1);
            stack.length = s;
            continue;
        }

        // Open (or self-closing) tag.
        const end = findTagEnd(src, i);
        const raw = src.slice(i + 1, end);
        i = end + 1;
        const selfClose = raw.endsWith('/');
        const inner = selfClose ? raw.slice(0, -1) : raw;
        const sp = inner.search(/[\s/>]/);
        const tag = (sp < 0 ? inner : inner.slice(0, sp)).trim();
        if (!tag) continue;
        const node: XmlNode = { tag, attrs: sp < 0 ? {} : readAttrs(inner.slice(sp)), children: [], text: '' };
        cur().children.push(node);
        if (!selfClose) { stack.push(node); open.set(tag, (open.get(tag) ?? 0) + 1); }
    }
    return root.children[0] ?? EMPTY;
}

/** Index of the `>` closing this tag, skipping any inside quoted attributes. */
function findTagEnd(src: string, start: number): number {
    let quote = '';
    for (let j = start + 1; j < src.length; j++) {
        const c = src[j];
        if (quote) { if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === '>') return j;
    }
    return src.length;
}

function readAttrs(s: string): Record<string, string> {
    const out: Record<string, string> = {};
    // A match starts only at the head of a run of name characters. Without the
    // look-behind, a run that no `=` follows was tried again from each of its
    // characters, and a tag's attributes took time in the square of their
    // length (SE-71). A start in the middle of a run never matched anyway.
    const re = /(?<![\w:.-])([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
        out[m[1]] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
    }
    return out;
}

/** Direct children with this tag. */
export const xKids = (n: XmlNode | null | undefined, tag: string): XmlNode[] =>
    n ? n.children.filter(c => c.tag === tag) : [];

/** First direct child with this tag. */
export const xKid = (n: XmlNode | null | undefined, tag: string): XmlNode | null =>
    n ? (n.children.find(c => c.tag === tag) ?? null) : null;

/** First descendant with this tag, breadth-first. */
export function xFind(n: XmlNode | null | undefined, tag: string): XmlNode | null {
    if (!n) return null;
    return findBreadthFirst(n, tag);
}

/**
 * Breadth-first descendant lookup. The queue is walked by an index: `shift()`
 * on a long array moves everything that is left, once per node, and
 * `push(...children)` passes every child as an argument, which fails outright
 * for an element with a few hundred thousand of them (SD-39).
 */
export function findBreadthFirst(n: XmlNode, tag: string): XmlNode | null {
    const queue: XmlNode[] = n.children.slice();
    for (let head = 0; head < queue.length; head++) {
        const c = queue[head];
        if (c.tag === tag) return c;
        for (let i = 0; i < c.children.length; i++) queue.push(c.children[i]);
    }
    return null;
}

export const xAttr = (n: XmlNode | null | undefined, name: string, def = ''): string =>
    n?.attrs[name] ?? def;

export function xNum(n: XmlNode | null | undefined, name: string, def: number): number {
    const v = parseFloat(n?.attrs[name] ?? '');
    return Number.isFinite(v) ? v : def;
}
