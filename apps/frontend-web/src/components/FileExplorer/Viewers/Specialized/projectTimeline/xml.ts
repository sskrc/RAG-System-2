// A small XML reader for project files.
//
// DOMParser is not there in the parser self-checks and would expand whatever
// entities a hostile file declares, so this reads the markup itself: tags,
// attributes, text, CDATA, comments and the five predefined entities plus
// numeric references. A DOCTYPE is skipped, never interpreted. Depth and node
// count are capped, because the input is untrusted.

export interface XmlNode {
    name: string;
    attrs: Record<string, string>;
    children: XmlNode[];
    text: string;
}

const MAX_NODES = 1_500_000;
const MAX_DEPTH = 400;

const ENTITY = /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g;

function decode(s: string): string {
    if (s.indexOf('&') < 0) return s;
    return s.replace(ENTITY, (_m, e: string) => {
        if (e[0] === '#') {
            const code = e[1] === 'x' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
            return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        }
        return e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : "'";
    });
}

const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function readAttrs(raw: string): Record<string, string> {
    const attrs: Record<string, string> = {};
    ATTR.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = ATTR.exec(raw)) !== null) attrs[m[1]] = decode(m[2] ?? m[3] ?? '');
    return attrs;
}

/** The text of a `<tag ...>` from `from` (just after `<`) to its closing `>`, quotes respected. */
function tagEnd(src: string, from: number): number {
    let quote = '';
    for (let i = from; i < src.length; i++) {
        const c = src[i];
        if (quote) {
            if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '>') return i;
    }
    return -1;
}

export function parseXml(src: string): XmlNode {
    const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' };
    const stack: XmlNode[] = [root];
    let nodes = 0;
    let i = 0;
    const n = src.length;
    while (i < n) {
        const lt = src.indexOf('<', i);
        const top = stack[stack.length - 1];
        if (lt < 0) {
            top.text += decode(src.slice(i));
            break;
        }
        if (lt > i) top.text += decode(src.slice(i, lt));
        if (src.startsWith('<!--', lt)) {
            const e = src.indexOf('-->', lt + 4);
            i = e < 0 ? n : e + 3;
        } else if (src.startsWith('<![CDATA[', lt)) {
            const e = src.indexOf(']]>', lt + 9);
            top.text += src.slice(lt + 9, e < 0 ? n : e);
            i = e < 0 ? n : e + 3;
        } else if (src.startsWith('<?', lt)) {
            const e = src.indexOf('?>', lt + 2);
            i = e < 0 ? n : e + 2;
        } else if (src.startsWith('<!', lt)) {
            // DOCTYPE, with an internal subset in brackets if it has one.
            let depth = 0;
            let j = lt + 2;
            for (; j < n; j++) {
                if (src[j] === '[') depth++;
                else if (src[j] === ']') depth--;
                else if (src[j] === '>' && depth <= 0) break;
            }
            i = j + 1;
        } else if (src[lt + 1] === '/') {
            const e = src.indexOf('>', lt + 2);
            if (stack.length > 1) stack.pop();
            i = e < 0 ? n : e + 1;
        } else {
            const e = tagEnd(src, lt + 1);
            if (e < 0) break;
            let body = src.slice(lt + 1, e);
            const selfClose = body.endsWith('/');
            if (selfClose) body = body.slice(0, -1);
            const sp = body.search(/\s/);
            const name = sp < 0 ? body : body.slice(0, sp);
            if (++nodes > MAX_NODES) throw new Error('XML: too many elements');
            const node: XmlNode = { name, attrs: sp < 0 ? {} : readAttrs(body.slice(sp)), children: [], text: '' };
            top.children.push(node);
            if (!selfClose) {
                if (stack.length > MAX_DEPTH) throw new Error('XML: nested too deeply');
                stack.push(node);
            }
            i = e + 1;
        }
    }
    const first = root.children[0];
    if (!first) throw new Error('XML: no root element');
    return first;
}

export const child = (n: XmlNode | undefined, name: string): XmlNode | undefined =>
    n?.children.find((c) => c.name === name);

export const kids = (n: XmlNode | undefined, name?: string): XmlNode[] =>
    n ? (name === undefined ? n.children : n.children.filter((c) => c.name === name)) : [];

/** Every descendant (document order) with the name, without descending into a match. */
export function find(n: XmlNode | undefined, name: string, into = true): XmlNode[] {
    const out: XmlNode[] = [];
    const walk = (x: XmlNode) => {
        for (const c of x.children) {
            if (c.name === name) {
                out.push(c);
                if (into) walk(c);
            } else walk(c);
        }
    };
    if (n) walk(n);
    return out;
}

export const attr = (n: XmlNode | undefined, key: string): string => n?.attrs[key] ?? '';

/** `<Foo Value="x"/>` -> "x": how Ableton writes its scalars. */
export const valueOf = (n: XmlNode | undefined): string => n?.attrs.Value ?? '';

export const textOf = (n: XmlNode | undefined): string => (n ? n.text.trim() : '');
