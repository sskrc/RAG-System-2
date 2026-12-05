import { gunzipSync, strFromU8 } from 'fflate';
import { linkNode } from './inline';
import { text, type Block, type Doc, type Inline, type InlineNode, type ListItem } from './types';
import { descendants, kids, kidsNamed, parseXml } from './xml';

// AbiWord (.abw XML, .zabw gzipped): paragraphs with their bold / italic /
// underline runs, headings and list styles, links and tables.

function runStyle(props: string): { strong: boolean; em: boolean; u: boolean; del: boolean; sup: boolean; sub: boolean; code: boolean } {
    const has = (re: RegExp) => re.test(props);
    return {
        strong: has(/font-weight:\s*bold/),
        em: has(/font-style:\s*italic/),
        u: has(/text-decoration:[^;]*underline/),
        del: has(/text-decoration:[^;]*line-through/),
        sup: has(/text-position:\s*superscript/),
        sub: has(/text-position:\s*subscript/),
        code: has(/font-family:\s*(?:Courier|Monospace|Consolas)/i),
    };
}

function wrap(c: Inline, props: string): Inline {
    const s = runStyle(props);
    let out = c;
    if (s.strong) out = [{ k: 'strong', c: out }];
    if (s.em) out = [{ k: 'em', c: out }];
    if (s.u) out = [{ k: 'u', c: out }];
    if (s.del) out = [{ k: 'del', c: out }];
    if (s.sup) out = [{ k: 'sup', c: out }];
    if (s.sub) out = [{ k: 'sub', c: out }];
    if (s.code) out = [{ k: 'code', c: out }];
    return out;
}

function inlineOf(p: Element, depth = 0): Inline {
    const out: InlineNode[] = [];
    for (const n of Array.from(p.childNodes)) {
        if (n.nodeType === 3) {
            const v = n.textContent ?? '';
            if (v) out.push(text(v));
        } else if (n.nodeType === 1 && depth < 8) {
            const e = n as Element;
            if (e.localName === 'c') out.push(...wrap([text(e.textContent ?? '')], e.getAttribute('props') ?? ''));
            else if (e.localName === 'br') out.push({ k: 'br' });
            else if (e.localName === 'a') {
                const href = e.getAttribute('xlink:href') ?? e.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
                out.push(linkNode(href, inlineOf(e, depth + 1)));
            }
        }
    }
    return out;
}

function paragraphs(container: Element, out: Block[]): void {
    let list: { ordered: boolean; items: ListItem[] } | null = null;
    const closeList = () => {
        if (list) out.push({ k: 'list', ordered: list.ordered, items: list.items });
        list = null;
    };
    for (const el of kids(container)) {
        if (el.localName === 'table') {
            closeList();
            const cells = kidsNamed(el, 'cell').map((c) => {
                const props = c.getAttribute('props') ?? '';
                return { r: Number(/top-attach:(\d+)/.exec(props)?.[1] ?? 0), col: Number(/left-attach:(\d+)/.exec(props)?.[1] ?? 0), c: kidsNamed(c, 'p').map(inlineOf).flatMap((x, i) => (i ? [text(' '), ...x] : x)) };
            });
            const rows: Inline[][] = [];
            for (const cell of cells) (rows[cell.r] ??= [])[cell.col] = cell.c;
            out.push({ k: 'table', rows: rows.filter(Boolean).map((r) => Array.from(r, (c) => c ?? [])) });
        } else if (el.localName === 'p' || el.localName === 'h') {
            const style = el.getAttribute('style') ?? '';
            const c = inlineOf(el);
            const heading = /^Heading\s+(\d)/i.exec(style);
            const isList = el.hasAttribute('listid') && Number(el.getAttribute('listid')) > 0;
            if (heading) {
                closeList();
                out.push({ k: 'heading', level: Number(heading[1]), c });
            } else if (isList || /^List\b|Bullet|Numbered/i.test(style)) {
                const ordered = /Number|Numbered/i.test(style) || /^\d/.test(el.getAttribute('listid') ?? '') && /decimal|number/i.test(el.getAttribute('props') ?? '');
                if (!list || list.ordered !== ordered) {
                    closeList();
                    list = { ordered, items: [] };
                }
                list.items.push({ blocks: [{ k: 'para', c }] });
            } else {
                closeList();
                if (c.length) out.push(style === 'Title' ? { k: 'title', c } : { k: 'para', c });
            }
        } else if (el.localName === 'section' || el.localName === 'cell') paragraphs(el, out);
    }
    closeList();
}

export function parseAbw(bytes: Uint8Array): Doc {
    const gz = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    const root = parseXml(strFromU8(gz ? gunzipSync(bytes) : bytes)).documentElement;
    const out: Block[] = [];
    const sections = descendants(root, 'section').filter((s) => !s.getAttribute('type') || s.getAttribute('type') === 'doc');
    for (const s of sections.length ? sections : [root]) paragraphs(s, out);
    return { blocks: out };
}
