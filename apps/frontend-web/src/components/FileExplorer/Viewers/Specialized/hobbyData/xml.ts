// A small tolerant XML reader for the hobby formats (camt.053, OFX 2, GnuCash,
// MasterCook, OXS, GEDCOM X). Names lose their namespace prefix, entities are
// decoded, and nothing here ever fetches a DTD or an external entity.

export interface XNode {
    name: string;
    attrs: Record<string, string>;
    children: XNode[];
    text: string;
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s: string): string {
    if (!s.includes('&')) return s;
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
        if (e[0] === '#') {
            const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
        }
        return ENTITIES[e.toLowerCase()] ?? m;
    });
}

const local = (name: string) => name.slice(name.lastIndexOf(':') + 1);

const MAX_DEPTH = 256;

/** The returned node is a nameless root holding the document element. */
export function parseXml(src: string): XNode {
    const root: XNode = { name: '', attrs: {}, children: [], text: '' };
    const stack: XNode[] = [root];
    TOKEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TOKEN.exec(src))) {
        const top = stack[stack.length - 1];
        if (m[1] !== undefined) {
            top.text += m[1];
        } else if (m[2] !== undefined) {
            const name = local(m[2]);
            for (let i = stack.length - 1; i > 0; i--) {
                if (stack[i].name === name) { stack.length = i; break; }
            }
        } else if (m[3] !== undefined) {
            const node: XNode = { name: local(m[3]), attrs: {}, children: [], text: '' };
            ATTR.lastIndex = 0;
            let a: RegExpExecArray | null;
            while ((a = ATTR.exec(m[4] ?? ''))) node.attrs[local(a[1])] = decodeEntities(a[2] ?? a[3] ?? '');
            top.children.push(node);
            if (m[5] !== '/' && stack.length < MAX_DEPTH) stack.push(node);
        } else if (m[6] !== undefined) {
            top.text += decodeEntities(m[6]);
        }
    }
    return root;
}

export const kids = (n: XNode | undefined, name: string): XNode[] => (n ? n.children.filter(c => c.name === name) : []);
export const kid = (n: XNode | undefined, name: string): XNode | undefined => (n ? n.children.find(c => c.name === name) : undefined);

/** Follow `a/b/c`; the first match at each step. */
export function at(n: XNode | undefined, path: string): XNode | undefined {
    let cur = n;
    for (const step of path.split('/')) {
        cur = kid(cur, step);
        if (!cur) return undefined;
    }
    return cur;
}

export const txt = (n: XNode | undefined, path?: string): string => {
    const target = path ? at(n, path) : n;
    return target ? target.text.trim() : '';
};

/** Every descendant with this name, in document order. */
export function descendants(n: XNode, name: string, out: XNode[] = []): XNode[] {
    for (const c of n.children) {
        if (c.name === name) out.push(c);
        descendants(c, name, out);
    }
    return out;
}
