import { linkNode, scanInline, URL_RULE, type InlineRule } from './inline';
import { text, type Block, type Doc, type Inline, type ListItem } from './types';

// Org-mode: headings (foldable in the viewer) with TODO state and tags,
// lists with checkboxes and descriptions, tables, source / example / quote
// blocks, and the inline emphasis and links.

const TODO_WORDS = new Set(['TODO', 'DONE', 'NEXT', 'WAITING', 'WAIT', 'STARTED', 'HOLD', 'CANCELED', 'CANCELLED', 'SOMEDAY']);
const ITEM = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/;

const emphasis = (marker: string, k: 'strong' | 'em' | 'u' | 'del' | 'code', verbatim: boolean): InlineRule => ({
    re: new RegExp(`(?<![\\w${marker === '/' ? '/' : ''}])\\${marker}(?=\\S)([^\\n]*?\\S)\\${marker}(?![\\w])`, 'g'),
    make: (m, rec) => ({ k, c: verbatim ? [text(m[1])] : rec(m[1]) }),
});

const RULES: InlineRule[] = [
    {
        re: /\[\[([^\]]+)\](?:\[([^\]]+)\])?\]/g,
        make: (m, rec) => {
            const target = m[1].replace(/^(?:file|https?):\/\/(?!\/)/, (p) => (p.startsWith('http') ? p : ''));
            const label = m[2] ? rec(m[2]) : [text(m[1])];
            return /^https?:|^mailto:/i.test(m[1]) ? linkNode(m[1], label) : { k: 'em', c: m[2] ? label : [text(target)] };
        },
    },
    emphasis('*', 'strong', false),
    emphasis('/', 'em', false),
    emphasis('_', 'u', false),
    emphasis('+', 'del', false),
    emphasis('=', 'code', true),
    emphasis('~', 'code', true),
    URL_RULE,
];

const inl = (s: string): Inline => scanInline(s, RULES);

function splitRow(line: string): string[] {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

function parseList(lines: string[], start: number, indentBase: number, depth: number): { block: Block; next: number } {
    const first = ITEM.exec(lines[start]);
    const ordered = Boolean(first && /^\d/.test(first[2]));
    const items: ListItem[] = [];
    const dl: { term: Inline; def: Block[] }[] = [];
    let i = start;
    while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || m[1].length !== indentBase || /^\d/.test(m[2]) !== ordered) break;
        let body = m[3];
        let mark: ListItem['mark'];
        const box = /^\[([ Xx-])\]\s+(.*)$/.exec(body);
        if (box) {
            mark = box[1] === ' ' ? 'todo' : box[1] === '-' ? 'partial' : 'done';
            body = box[2];
        }
        const desc = /^(.*?)\s+::\s+(.*)$/.exec(body);
        const blocks: Block[] = [];
        const cont: string[] = [];
        let j = i + 1;
        while (j < lines.length) {
            const l = lines[j];
            if (!l.trim()) {
                // A blank line ends the item unless more indented text follows.
                const nxt = lines[j + 1];
                if (nxt !== undefined && nxt.trim() && nxt.length - nxt.trimStart().length > indentBase) {
                    cont.push('');
                    j++;
                    continue;
                }
                break;
            }
            if (l.length - l.trimStart().length <= indentBase) break;
            cont.push(l);
            j++;
        }
        const head = desc ? desc[2] : body;
        const textLines = [head];
        let k = 0;
        while (k < cont.length) {
            const l = cont[k];
            if (ITEM.test(l)) {
                const sub = parseList(cont, k, ITEM.exec(l)?.[1].length ?? 0, depth + 1);
                blocks.push(sub.block);
                k = sub.next;
            } else if (l.trim()) {
                if (blocks.length === 0) textLines.push(l.trim());
                else blocks.push({ k: 'para', c: inl(l.trim()) });
                k++;
            } else k++;
        }
        const lead: Block = { k: 'para', c: inl(textLines.join(' ').trim()) };
        if (desc) dl.push({ term: inl(desc[1]), def: [lead, ...blocks] });
        else items.push({ blocks: [lead, ...blocks], mark });
        i = j;
        if (i < lines.length && !lines[i].trim()) i++;
    }
    return { block: dl.length && !items.length ? { k: 'dl', items: dl } : { k: 'list', ordered, items }, next: Math.max(i, start + 1) };
}

export function parseOrg(source: string): Doc {
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const out: Block[] = [];
    let para: string[] = [];
    const flush = () => {
        if (para.length) out.push({ k: 'para', c: inl(para.join(' ')) });
        para = [];
    };
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) {
            flush();
            i++;
            continue;
        }
        const begin = /^\s*#\+begin_(\w+)\s*(.*)$/i.exec(line);
        if (begin) {
            flush();
            const kind = begin[1].toLowerCase();
            const body: string[] = [];
            i++;
            while (i < lines.length && !new RegExp(`^\\s*#\\+end_${kind}`, 'i').test(lines[i])) body.push(lines[i++]);
            i++;
            const ind = Math.min(...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length), Infinity);
            const cut = body.map((l) => (Number.isFinite(ind) ? l.slice(Math.min(ind, l.length)) : l));
            if (kind === 'src') out.push({ k: 'code', text: cut.join('\n'), lang: begin[2].split(/\s+/)[0] || undefined });
            else if (kind === 'example' || kind === 'export') out.push({ k: 'code', text: cut.join('\n') });
            else if (kind === 'quote' || kind === 'verse' || kind === 'center') out.push({ k: 'quote', c: [{ k: 'para', c: inl(cut.join(' ')) }] });
            continue;
        }
        const meta = /^\s*#\+(\w+):\s*(.*)$/.exec(line);
        if (meta) {
            flush();
            const key = meta[1].toLowerCase();
            if (key === 'title') out.push({ k: 'title', c: inl(meta[2]) });
            else if (key === 'author' || key === 'date') out.push({ k: 'para', c: [{ k: 'em', c: [text(`${meta[1][0].toUpperCase()}${meta[1].slice(1).toLowerCase()}: ${meta[2]}`)] }] });
            i++;
            continue;
        }
        if (/^\s*#( |$)/.test(line)) {
            i++;
            continue;
        }
        const heading = /^(\*+)\s+(.*)$/.exec(line);
        if (heading) {
            flush();
            let title = heading[2];
            let tags: string[] | undefined;
            const tagM = /\s+:((?:[\w@#%]+:)+)\s*$/.exec(title);
            if (tagM) {
                tags = tagM[1].split(':').filter(Boolean);
                title = title.slice(0, tagM.index);
            }
            let todo: string | undefined;
            const word = /^(\S+)\s+(.*)$/.exec(title);
            if (word && TODO_WORDS.has(word[1])) {
                todo = word[1];
                title = word[2];
            }
            title = title.replace(/^\[#[A-Z]\]\s*/, '');
            out.push({ k: 'heading', level: Math.min(6, heading[1].length), c: inl(title), todo, tags });
            i++;
            continue;
        }
        if (/^\s*:(PROPERTIES|LOGBOOK|[A-Z_]+):\s*$/i.test(line) && !/^\s*:END:/i.test(line)) {
            flush();
            i++;
            while (i < lines.length && !/^\s*:END:\s*$/i.test(lines[i])) i++;
            i++;
            continue;
        }
        if (/^\s*(SCHEDULED|DEADLINE|CLOSED):/.test(line)) {
            flush();
            out.push({ k: 'para', c: [{ k: 'em', c: [text(trimmed)] }] });
            i++;
            continue;
        }
        if (/^\s*-{5,}\s*$/.test(line)) {
            flush();
            out.push({ k: 'hr' });
            i++;
            continue;
        }
        if (/^\s*\|/.test(line)) {
            flush();
            const rows: string[][] = [];
            let headRows = 0;
            while (i < lines.length && /^\s*\|/.test(lines[i])) {
                if (/^\s*\|[-+]+\|?\s*$/.test(lines[i])) {
                    if (headRows === 0) headRows = rows.length;
                } else rows.push(splitRow(lines[i]));
                i++;
            }
            const toInline = (r: string[]) => r.map(inl);
            out.push(headRows > 0 ? { k: 'table', head: toInline(rows[0]), rows: rows.slice(1, rows.length).map(toInline) } : { k: 'table', rows: rows.map(toInline) });
            continue;
        }
        if (/^\s*: /.test(line)) {
            flush();
            const body: string[] = [];
            while (i < lines.length && /^\s*:( |$)/.test(lines[i])) body.push(lines[i++].replace(/^\s*: ?/, ''));
            out.push({ k: 'code', text: body.join('\n') });
            continue;
        }
        const item = ITEM.exec(line);
        if (item && !(item[2] === '*' && item[1].length === 0)) {
            flush();
            const r = parseList(lines, i, item[1].length, 0);
            out.push(r.block);
            i = r.next;
            continue;
        }
        para.push(trimmed);
        i++;
    }
    flush();
    return { blocks: out, foldable: true };
}
