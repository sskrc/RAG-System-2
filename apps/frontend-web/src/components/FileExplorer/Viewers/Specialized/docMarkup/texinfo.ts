import { linkNode, joinLines } from './inline';
import { inlineText, text, type Block, type Doc, type Inline, type InlineNode, type ListItem } from './types';

// Texinfo: chapters and sections, paragraphs, examples, quotations, itemize /
// enumerate / table / multitable, and the inline commands (@code, @var,
// @emph, @uref, ...). Indexing, nodes and menus are left out.

const SECTION_LEVEL: Record<string, number> = {
    top: 1, chapter: 1, unnumbered: 1, appendix: 1, majorheading: 1, chapheading: 1,
    section: 2, unnumberedsec: 2, appendixsec: 2, heading: 2,
    subsection: 3, unnumberedsubsec: 3, appendixsubsec: 3, subheading: 3,
    subsubsection: 4, unnumberedsubsubsec: 4, appendixsubsubsec: 4, subsubheading: 4,
};
const VERBATIM = new Set(['example', 'smallexample', 'lisp', 'smalllisp', 'display', 'smalldisplay', 'format', 'smallformat', 'verbatim']);
const SKIP_ENV = new Set(['menu', 'ignore', 'titlepage', 'copying', 'direntry', 'macro', 'tex', 'html', 'ifhtml', 'iftex', 'ifnottex', 'ifplaintext', 'ifdocbook', 'ifxml', 'detailmenu']);
const CODEY = new Set(['code', 'samp', 'file', 'command', 'option', 'kbd', 'env', 'key', 'verb', 'dfn', 'asis', 'sc', 'cite', 'abbr', 'acronym', 'url', 'email', 't']);
const EMPH = new Set(['emph', 'i', 'var', 'slanted', 'cite', 'dfn']);
const GLYPHS: Record<string, string> = { dots: '…', enddots: '...', copyright: '©', TeX: 'TeX', LaTeX: 'LaTeX', bullet: '•', result: '⇒', error: 'error→', expansion: '→', minus: '−', equiv: '≡', registeredsymbol: '®', pounds: '£', euro: '€', today: '' };

/** The text of a brace group starting after `{` at `i`, and the index after the closing brace. */
function braceGroup(s: string, i: number): { body: string; end: number } {
    let depth = 1;
    let j = i;
    while (j < s.length && depth > 0) {
        if (s[j] === '\\' || (s[j] === '@' && /[{}@]/.test(s[j + 1] ?? ''))) j += 2;
        else {
            if (s[j] === '{') depth++;
            else if (s[j] === '}') depth--;
            j++;
        }
    }
    return { body: s.slice(i, depth === 0 ? j - 1 : j), end: j };
}

function inline(s: string, depth = 0): Inline {
    const out: InlineNode[] = [];
    let buf = '';
    const flush = () => {
        if (buf) out.push(text(buf));
        buf = '';
    };
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch !== '@') {
            if (ch !== '{' && ch !== '}') buf += ch;
            continue;
        }
        const next = s[i + 1];
        if (next === '@' || next === '{' || next === '}') {
            buf += next;
            i++;
            continue;
        }
        const m = /^[A-Za-z]+/.exec(s.slice(i + 1));
        if (!m) {
            // `@\` / `@:` / `@.` and the like.
            i++;
            if (next === '*') {
                flush();
                out.push({ k: 'br' });
            }
            continue;
        }
        const name = m[0];
        i += name.length;
        if (s[i + 1] !== '{') {
            if (name in GLYPHS) buf += GLYPHS[name];
            continue;
        }
        const g = braceGroup(s, i + 2);
        i = g.end - 1;
        if (name in GLYPHS && !g.body) buf += GLYPHS[name];
        else if (name === 'uref' || name === 'url') {
            const [url, label] = g.body.split(/,(.*)/s);
            flush();
            out.push(linkNode(url.trim(), label?.trim() ? inline(label.trim(), depth + 1) : [text(url.trim())]));
        } else if (name === 'email') {
            flush();
            out.push(linkNode(`mailto:${g.body.split(',')[0]}`, [text(g.body.split(',')[0])]));
        } else if (name === 'xref' || name === 'ref' || name === 'pxref') {
            const parts = g.body.split(',');
            buf += (name === 'xref' ? 'See ' : '') + (parts[2]?.trim() || parts[1]?.trim() || parts[0].trim());
        } else if (name === 'strong' || name === 'b') {
            flush();
            out.push({ k: 'strong', c: depth > 6 ? [text(g.body)] : inline(g.body, depth + 1) });
        } else if (EMPH.has(name)) {
            flush();
            out.push({ k: 'em', c: depth > 6 ? [text(g.body)] : inline(g.body, depth + 1) });
        } else if (CODEY.has(name)) {
            flush();
            out.push({ k: 'code', c: [text(g.body.replace(/@([@{}])/g, '$1'))] });
        } else if (name === 'sub' || name === 'sup') {
            flush();
            out.push({ k: name, c: [text(g.body)] });
        } else if (name === 'footnote' || name === 'cindex' || name === 'findex' || name === 'vindex' || name === 'kindex' || name === 'pindex' || name === 'tindex' || name === 'anchor' || name === 'noindent') {
            continue;
        } else if (depth > 6) buf += g.body;
        else {
            flush();
            out.push(...inline(g.body, depth + 1));
        }
    }
    flush();
    return out;
}

/** Text of a whole paragraph: `@` commands resolved, lines joined. */
const para = (lines: string[]): Inline => inline(joinLines(lines));

function parseLines(lines: string[], from: number, endEnv: string | null): { blocks: Block[]; next: number } {
    const blocks: Block[] = [];
    let buf: string[] = [];
    const flush = () => {
        if (buf.length) blocks.push({ k: 'para', c: para(buf) });
        buf = [];
    };
    let i = from;
    while (i < lines.length) {
        const line = lines[i];
        const cmd = /^@(\w+)\s*(.*)$/.exec(line);
        if (/^@c(omment)?(\s|$)/.test(line) || line.startsWith('\\input')) {
            i++;
            continue;
        }
        if (!cmd) {
            if (!line.trim()) flush();
            else buf.push(line);
            i++;
            continue;
        }
        const name = cmd[1];
        const rest = cmd[2];
        if (name === 'end') {
            flush();
            if (rest.trim().split(/\s+/)[0] === endEnv) return { blocks, next: i + 1 };
            i++;
            continue;
        }
        if (name in SECTION_LEVEL) {
            flush();
            blocks.push({ k: 'heading', level: SECTION_LEVEL[name], c: inline(rest) });
            i++;
        } else if (name === 'settitle' || name === 'title') {
            flush();
            if (name === 'title' || !blocks.some((b) => b.k === 'title')) blocks.push({ k: 'title', c: inline(rest) });
            i++;
        } else if (SKIP_ENV.has(name)) {
            flush();
            let depth = 1;
            i++;
            while (i < lines.length && depth > 0) {
                if (new RegExp(`^@${name}\\b`).test(lines[i])) depth++;
                else if (new RegExp(`^@end\\s+${name}\\b`).test(lines[i])) depth--;
                i++;
            }
        } else if (VERBATIM.has(name)) {
            flush();
            const body: string[] = [];
            i++;
            while (i < lines.length && !new RegExp(`^@end\\s+${name}\\b`).test(lines[i])) body.push(lines[i++]);
            i++;
            blocks.push({ k: 'code', text: name === 'verbatim' ? body.join('\n') : body.map((l) => inlineText(inline(l))).join('\n') });
        } else if (name === 'quotation' || name === 'smallquotation') {
            flush();
            const r = parseLines(lines, i + 1, name);
            blocks.push({ k: 'quote', c: r.blocks });
            i = r.next;
        } else if (name === 'itemize' || name === 'enumerate') {
            flush();
            const r = parseLines(lines, i + 1, name);
            const items: ListItem[] = [];
            let cur: Block[] | null = null;
            for (const b of r.blocks) {
                if (b.k === 'dl' && b.items.length === 1 && b.items[0].def.length === 0) {
                    cur = b.items[0].term.length ? [{ k: 'para', c: b.items[0].term }] : [];
                    items.push({ blocks: cur });
                } else if (cur) cur.push(b);
                else items.push({ blocks: [b] });
            }
            blocks.push({ k: 'list', ordered: name === 'enumerate', items });
            i = r.next;
        } else if (name === 'table' || name === 'ftable' || name === 'vtable') {
            flush();
            const r = parseLines(lines, i + 1, name);
            blocks.push({ k: 'dl', items: collectTerms(r.blocks) });
            i = r.next;
        } else if (name === 'multitable') {
            flush();
            const rows: Inline[][] = [];
            i++;
            while (i < lines.length && !/^@end\s+multitable/.test(lines[i])) {
                const l = lines[i];
                if (/^@(item|headitem)\b/.test(l)) {
                    const cells = l.replace(/^@(item|headitem)\s*/, '').split(/@tab\s*/);
                    rows.push(cells.map((c) => inline(c.trim())));
                } else if (rows.length && l.trim() && !l.startsWith('@columnfractions')) {
                    const cells = l.split(/@tab\s*/);
                    const last = rows[rows.length - 1];
                    cells.forEach((c, k) => {
                        if (k === 0 && last.length) last[last.length - 1].push(text(' '), ...inline(c.trim()));
                        else last.push(inline(c.trim()));
                    });
                }
                i++;
            }
            i++;
            const head = rows.length > 1 && lines.slice(0, i).some((l) => l.startsWith('@headitem')) ? rows[0] : undefined;
            blocks.push(head ? { k: 'table', head, rows: rows.slice(1) } : { k: 'table', rows });
        } else if (name === 'item' || name === 'itemx') {
            flush();
            // The term is on the line; what follows is its body until the next @item.
            blocks.push({ k: 'dl', items: [{ term: rest.trim() ? inline(rest) : [], def: [] }] });
            i++;
        } else if (name === 'sp' || name === 'noindent' || name === 'need' || name === 'page' || name === 'refill') {
            if (name === 'sp') flush();
            i++;
        } else if (/^(?:node|menu|setfilename|include|set|clear|contents|shortcontents|summarycontents|insertcopying|bye|setchapternewpage|paragraphindent|exampleindent|documentencoding|documentlanguage|syncodeindex|synindex|defindex|dircategory|finalout|fonttextsize|headings|afourpaper|c|top|\w*index|vskip|center|subtitle|author|titlefont|shorttitlepage)$/.test(name)) {
            if (name === 'center' && rest.trim()) {
                flush();
                blocks.push({ k: 'para', c: [{ k: 'strong', c: inline(rest) }] });
            }
            i++;
        } else {
            buf.push(line);
            i++;
        }
    }
    flush();
    return { blocks, next: i };
}

/** `@item term` markers (dl blocks with an empty body) take the blocks after them as their body. */
function collectTerms(bs: Block[]): { term: Inline; def: Block[] }[] {
    const items: { term: Inline; def: Block[] }[] = [];
    for (const b of bs) {
        if (b.k === 'dl' && b.items.length === 1 && b.items[0].def.length === 0) items.push({ term: b.items[0].term, def: [] });
        else if (items.length) items[items.length - 1].def.push(b);
        else items.push({ term: [], def: [b] });
    }
    return items;
}

export function parseTexinfo(source: string): Doc {
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    return { blocks: parseLines(lines, 0, null).blocks };
}
