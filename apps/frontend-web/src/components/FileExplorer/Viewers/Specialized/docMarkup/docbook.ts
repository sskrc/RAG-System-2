import { linkNode } from './inline';
import { text, type Block, type Doc, type Inline, type InlineNode, type ListItem } from './types';
import { firstKid, kids, kidsNamed, parseXml, textOf } from './xml';

// DocBook (article / book / chapter / section): titles become headings by
// nesting, with the usual block and inline elements. Figures are named only.

const SECTIONS = new Set(['book', 'part', 'article', 'chapter', 'appendix', 'preface', 'section', 'sect1', 'sect2', 'sect3', 'sect4', 'sect5', 'simplesect', 'bibliography', 'glossary', 'colophon', 'dedication', 'acknowledgements', 'refentry', 'reference']);
const ADMON = new Set(['note', 'warning', 'tip', 'important', 'caution']);
const CODE_BLOCK = new Set(['programlisting', 'screen', 'literallayout', 'synopsis', 'screenco', 'programlistingco']);
const CODE_INLINE = new Set(['code', 'literal', 'command', 'filename', 'option', 'varname', 'function', 'classname', 'methodname', 'parameter', 'envar', 'systemitem', 'userinput', 'computeroutput', 'keycap', 'replaceable', 'constant', 'type', 'application', 'tag', 'sgmltag', 'markup', 'prompt']);
const META = new Set(['info', 'bookinfo', 'articleinfo', 'chapterinfo', 'sectioninfo', 'title', 'subtitle', 'titleabbrev', 'indexterm', 'toc', 'index']);

function inlineOf(el: Element, depth = 0): Inline {
    const out: InlineNode[] = [];
    for (const n of Array.from(el.childNodes)) {
        if (n.nodeType === 3) {
            const v = (n.textContent ?? '').replace(/\s+/g, ' ');
            if (v) out.push(text(v));
        } else if (n.nodeType === 1 && depth < 40) {
            const c = n as Element;
            const name = c.localName;
            const sub = () => inlineOf(c, depth + 1);
            if (name === 'emphasis') out.push({ k: /bold|strong/.test(c.getAttribute('role') ?? '') ? 'strong' : 'em', c: sub() });
            else if (CODE_INLINE.has(name)) out.push({ k: 'code', c: [text(textOf(c))] });
            else if (name === 'ulink') out.push(linkNode(c.getAttribute('url') ?? '', sub()));
            else if (name === 'link' || name === 'xref') {
                const href = c.getAttribute('xlink:href') ?? c.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
                out.push(href ? linkNode(href, sub()) : { k: 'em', c: sub() });
            } else if (name === 'quote') out.push(text('“'), ...sub(), text('”'));
            else if (name === 'superscript') out.push({ k: 'sup', c: sub() });
            else if (name === 'subscript') out.push({ k: 'sub', c: sub() });
            else if (name === 'footnote' || name === 'indexterm' || name === 'anchor') continue;
            else if (name === 'inlinemediaobject' || name === 'imageobject') out.push({ k: 'em', c: [text(textOf(c) || name)] });
            else out.push(...sub());
        }
    }
    return out;
}

function blocksOf(el: Element, level: number, out: Block[], depth = 0): void {
    if (depth > 40) return;
    for (const c of kids(el)) {
        const name = c.localName;
        if (SECTIONS.has(name)) {
            const title = firstKid(c, 'title') ?? firstKid(firstKid(c, 'info') ?? c, 'title') ?? firstKid(firstKid(c, `${name}info`) ?? c, 'title');
            if (title) out.push({ k: 'heading', level: Math.min(6, level), c: inlineOf(title) });
            blocksOf(c, level + 1, out, depth + 1);
        } else if (name === 'para' || name === 'simpara' || name === 'formalpara' || name === 'remark' || name === 'attribution') {
            out.push({ k: 'para', c: inlineOf(c) });
        } else if (CODE_BLOCK.has(name)) out.push({ k: 'code', text: c.textContent ?? '', lang: c.getAttribute('language') ?? undefined });
        else if (name === 'itemizedlist' || name === 'orderedlist') {
            const items: ListItem[] = kidsNamed(c, 'listitem').map((li) => {
                const b: Block[] = [];
                blocksOf(li, level, b, depth + 1);
                return { blocks: b };
            });
            out.push({ k: 'list', ordered: name === 'orderedlist', items });
        } else if (name === 'variablelist') {
            out.push({
                k: 'dl',
                items: kidsNamed(c, 'varlistentry').map((e) => {
                    const def: Block[] = [];
                    const li = firstKid(e, 'listitem');
                    if (li) blocksOf(li, level, def, depth + 1);
                    return { term: kidsNamed(e, 'term').flatMap((t, i) => (i ? [text(', '), ...inlineOf(t)] : inlineOf(t))), def };
                }),
            });
        } else if (name === 'table' || name === 'informaltable') {
            const rowsOf = (sec: Element | undefined) => (sec ? kidsNamed(sec, 'row').map((r) => kidsNamed(r, 'entry').map((e) => inlineOf(e))) : []);
            const tg = firstKid(c, 'tgroup') ?? c;
            const headRows = rowsOf(firstKid(tg, 'thead'));
            const rows = rowsOf(firstKid(tg, 'tbody'));
            const cap = firstKid(c, 'title');
            if (cap) out.push({ k: 'para', c: [{ k: 'strong', c: inlineOf(cap) }] });
            out.push(headRows.length ? { k: 'table', head: headRows[0], rows: [...headRows.slice(1), ...rows] } : { k: 'table', rows });
        } else if (ADMON.has(name)) {
            const b: Block[] = [];
            blocksOf(c, level, b, depth + 1);
            out.push({ k: 'note', kind: name, c: b });
        } else if (name === 'blockquote' || name === 'epigraph') {
            const b: Block[] = [];
            blocksOf(c, level, b, depth + 1);
            out.push({ k: 'quote', c: b });
        } else if (name === 'figure' || name === 'mediaobject' || name === 'informalfigure') {
            out.push({ k: 'figure', alt: textOf(firstKid(c, 'title')) || textOf(firstKid(c, 'textobject')) || name });
        } else if (META.has(name)) continue;
        else if (name === 'example' || name === 'sidebar' || name === 'abstract' || name === 'procedure' || name === 'step' || name === 'substeps' || name === 'qandaset' || name === 'glossentry') blocksOf(c, level, out, depth + 1);
        else if (c.children.length === 0 && c.textContent?.trim()) out.push({ k: 'para', c: inlineOf(c) });
        else blocksOf(c, level, out, depth + 1);
    }
}

export function parseDocBook(source: string): Doc {
    const root = parseXml(source).documentElement;
    const out: Block[] = [];
    const info = firstKid(root, 'info') ?? firstKid(root, `${root.localName}info`);
    const title = firstKid(root, 'title') ?? (info ? firstKid(info, 'title') : undefined);
    if (title) out.push({ k: 'title', c: inlineOf(title) });
    if (SECTIONS.has(root.localName)) blocksOf(root, 1, out);
    else {
        const wrapper = root.ownerDocument.createElement('x');
        wrapper.appendChild(root.cloneNode(true));
        blocksOf(wrapper, 1, out);
    }
    return { blocks: out };
}
