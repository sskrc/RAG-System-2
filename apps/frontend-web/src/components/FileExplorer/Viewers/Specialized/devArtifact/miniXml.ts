import { FormatError } from './model';

// A small XML reader for the report formats (JUnit, TRX, JaCoCo, CycloneDX).
// It works in the browser and in a plain script alike (DOMParser does not), keeps
// local names only (a TRX file's default namespace and CycloneDX's prefixes drop
// out), reads the five entities and numeric references, and nothing else: a
// DOCTYPE is skipped, never fetched, so a report cannot pull a file in.

export interface XNode {
    name: string;
    attrs: Record<string, string>;
    children: XNode[];
    /** The text directly inside the element, joined. */
    text: string;
}

const MAX_DEPTH = 256;
const MAX_NODES = 2_000_000;

const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const unescapeXml = (s: string): string =>
    s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
        if (e[0] === '#') {
            const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        }
        return ENTITY[e.toLowerCase()] ?? m;
    });

const local = (name: string): string => {
    const i = name.indexOf(':');
    return i < 0 ? name : name.slice(i + 1);
};

export function parseXml(source: string): XNode {
    const root: XNode = { name: '#document', attrs: {}, children: [], text: '' };
    const stack: XNode[] = [root];
    let i = 0;
    let count = 0;
    const n = source.length;
    while (i < n) {
        const lt = source.indexOf('<', i);
        if (lt < 0) break;
        if (lt > i) {
            const top = stack[stack.length - 1];
            const t = source.slice(i, lt);
            if (top !== root && t.trim()) top.text += unescapeXml(t);
        }
        if (source.startsWith('<!--', lt)) {
            const end = source.indexOf('-->', lt + 4);
            i = end < 0 ? n : end + 3;
        } else if (source.startsWith('<![CDATA[', lt)) {
            const end = source.indexOf(']]>', lt + 9);
            const body = source.slice(lt + 9, end < 0 ? n : end);
            stack[stack.length - 1].text += body;
            i = end < 0 ? n : end + 3;
        } else if (source.startsWith('<?', lt)) {
            const end = source.indexOf('?>', lt + 2);
            i = end < 0 ? n : end + 2;
        } else if (source.startsWith('<!', lt)) {
            // DOCTYPE, possibly with an internal subset in [ ].
            let depth = 0;
            let j = lt + 2;
            for (; j < n; j++) {
                const c = source[j];
                if (c === '[') depth++;
                else if (c === ']') depth--;
                else if (c === '>' && depth <= 0) break;
            }
            i = j + 1;
        } else if (source[lt + 1] === '/') {
            const end = source.indexOf('>', lt + 2);
            if (stack.length > 1) stack.pop();
            i = end < 0 ? n : end + 1;
        } else {
            // A start tag: find its end outside quotes.
            let j = lt + 1;
            let quote = '';
            for (; j < n; j++) {
                const c = source[j];
                if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c;
                else if (c === '>') break;
            }
            let body = source.slice(lt + 1, j);
            const selfClose = body.endsWith('/');
            if (selfClose) body = body.slice(0, -1);
            const m = /^[^\s/>]+/.exec(body);
            if (!m) throw new FormatError('xml');
            const attrs: Record<string, string> = {};
            const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
            const rest = body.slice(m[0].length);
            let am: RegExpExecArray | null;
            while ((am = re.exec(rest))) {
                const key = local(am[1]);
                if (am[1].startsWith('xmlns')) continue;
                attrs[key] = unescapeXml(am[3] ?? am[4] ?? '');
            }
            if (++count > MAX_NODES) throw new FormatError('tooBig');
            const node: XNode = { name: local(m[0]), attrs, children: [], text: '' };
            stack[stack.length - 1].children.push(node);
            if (!selfClose) {
                if (stack.length >= MAX_DEPTH) throw new FormatError('tooDeep');
                stack.push(node);
            }
            i = j + 1;
        }
    }
    const first = root.children[0];
    if (!first) throw new FormatError('xml');
    return first;
}

/** The direct children named `name`. */
export const kids = (node: XNode | undefined, name: string): XNode[] =>
    node ? node.children.filter(c => c.name === name) : [];

export const kid = (node: XNode | undefined, name: string): XNode | undefined =>
    node?.children.find(c => c.name === name);

export const kidText = (node: XNode | undefined, name: string): string => kid(node, name)?.text.trim() ?? '';

/** Every descendant named `name`, depth first (an explicit stack). */
export function descendants(node: XNode, name: string): XNode[] {
    const out: XNode[] = [];
    const stack: XNode[] = [node];
    while (stack.length) {
        const cur = stack.pop()!;
        for (let k = cur.children.length - 1; k >= 0; k--) stack.push(cur.children[k]);
        if (cur !== node && cur.name === name) out.push(cur);
    }
    return out;
}
