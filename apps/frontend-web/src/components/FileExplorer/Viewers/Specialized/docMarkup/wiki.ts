import { ENTITY_RULE, linkNode, scanInline, URL_RULE, type InlineRule } from './inline';
import { text, type Block, type Doc, type Inline, type ListItem } from './types';

// Wiki-style markups: MediaWiki, Creole, Textile and Perl POD. Templates,
// categories and references are left out; internal links show their label.

const strip = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '');

/** Nested lists from lines whose marker characters give the depth (`*`, `#`, `**`, `*#`). */
function nestedList(rows: { marks: string; body: string; inl: (s: string) => Inline }[]): Block {
    const build = (from: number, depth: number): { block: Block; next: number } => {
        const ordered = rows[from].marks[depth - 1] === '#';
        const items: ListItem[] = [];
        let i = from;
        while (i < rows.length && rows[i].marks.length >= depth && (rows[i].marks[depth - 1] === '#') === ordered) {
            if (rows[i].marks.length === depth) {
                const item: ListItem = { blocks: [{ k: 'para', c: rows[i].inl(rows[i].body) }] };
                i++;
                if (i < rows.length && rows[i].marks.length > depth) {
                    const sub = build(i, depth + 1);
                    item.blocks.push(sub.block);
                    i = sub.next;
                }
                items.push(item);
            } else {
                const sub = build(i, depth + 1);
                items.push({ blocks: [sub.block] });
                i = sub.next;
            }
        }
        return { block: { k: 'list', ordered, items }, next: Math.max(i, from + 1) };
    };
    return build(0, 1).block;
}

// ---------------------------------------------------------------- MediaWiki

const WIKI_RULES: InlineRule[] = [
    { re: /<nowiki>([\s\S]*?)<\/nowiki>/g, make: (m) => text(m[1]) },
    { re: /<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>|\{\{[^{}]*\}\}/g, make: () => text('') },
    { re: /'''''(.+?)'''''/g, make: (m, rec) => ({ k: 'strong', c: [{ k: 'em', c: rec(m[1]) }] }) },
    { re: /'''(.+?)'''/g, make: (m, rec) => ({ k: 'strong', c: rec(m[1]) }) },
    { re: /''(.+?)''/g, make: (m, rec) => ({ k: 'em', c: rec(m[1]) }) },
    { re: /<(code|tt|kbd)>(.*?)<\/\1>/g, make: (m) => ({ k: 'code', c: [text(m[2])] }) },
    { re: /<(s|del|strike)>(.*?)<\/\1>/g, make: (m, rec) => ({ k: 'del', c: rec(m[2]) }) },
    { re: /<(u|ins)>(.*?)<\/\1>/g, make: (m, rec) => ({ k: 'u', c: rec(m[2]) }) },
    { re: /<(b|strong)>(.*?)<\/\1>/g, make: (m, rec) => ({ k: 'strong', c: rec(m[2]) }) },
    { re: /<(i|em)>(.*?)<\/\1>/g, make: (m, rec) => ({ k: 'em', c: rec(m[2]) }) },
    { re: /<sup>(.*?)<\/sup>/g, make: (m) => ({ k: 'sup', c: [text(m[1])] }) },
    { re: /<sub>(.*?)<\/sub>/g, make: (m) => ({ k: 'sub', c: [text(m[1])] }) },
    { re: /<br\s*\/?>/gi, make: () => ({ k: 'br' }) },
    {
        re: /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g,
        make: (m, rec) => (/^(?:Category|Kategorie|Catégorie):/i.test(m[1]) ? text('') : /^(?:File|Image):/i.test(m[1]) ? { k: 'em', c: [text(m[1])] } : { k: 'em', c: rec(m[2] || m[1].replace(/^:/, '')) }),
    },
    { re: /\[((?:https?:\/\/|mailto:)[^\s\]]+)(?:\s+([^\]]*))?\]/g, make: (m, rec) => linkNode(m[1], m[2] ? rec(m[2]) : [text(m[1])]) },
    { re: /<\/?[a-zA-Z][^>]*>/g, make: () => text('') },
    ENTITY_RULE,
    URL_RULE,
];

const wikiInline = (s: string): Inline => scanInline(s, WIKI_RULES);

function parseWikiTable(lines: string[], from: number): { block: Block; next: number } {
    const rows: Inline[][] = [];
    let head: Inline[] | undefined;
    let cur: { cells: Inline[]; header: boolean } | null = null;
    const done = () => {
        if (!cur || !cur.cells.length) return;
        if (cur.header && !head && rows.length === 0) head = cur.cells;
        else rows.push(cur.cells);
    };
    let i = from + 1;
    for (; i < lines.length; i++) {
        const l = lines[i].trim();
        if (l.startsWith('|}')) {
            i++;
            break;
        }
        if (l.startsWith('|+')) continue;
        if (l.startsWith('|-')) {
            done();
            cur = null;
            continue;
        }
        const cellLine = /^([|!])(.*)$/.exec(l);
        if (cellLine) {
            cur ??= { cells: [], header: false };
            const header = cellLine[1] === '!';
            if (header && cur.cells.length === 0) cur.header = true;
            for (const part of cellLine[2].split(header ? /!!|\|\|/ : /\|\|/)) {
                // `attrs | text`: drop what is before a single bar.
                const bar = part.indexOf('|');
                cur.cells.push(wikiInline((bar > 0 && !part.includes('[[') ? part.slice(bar + 1) : part).trim()));
            }
        } else if (cur && cur.cells.length) {
            const last = cur.cells[cur.cells.length - 1];
            last.push(text(' '), ...wikiInline(l));
        }
    }
    done();
    return { block: head ? { k: 'table', head, rows } : { k: 'table', rows }, next: i };
}

export function parseMediaWiki(source: string): Doc {
    const lines = strip(source.replace(/\r\n?/g, '\n')).split('\n');
    const out: Block[] = [];
    let para: string[] = [];
    const flush = () => {
        if (para.length) out.push({ k: 'para', c: wikiInline(para.join(' ')) });
        para = [];
    };
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        const t = line.trim();
        let m: RegExpExecArray | null;
        if (!t) {
            flush();
            i++;
        } else if ((m = /^(={1,6})\s*(.*?)\s*\1\s*$/.exec(t))) {
            flush();
            out.push({ k: 'heading', level: m[1].length, c: wikiInline(m[2]) });
            i++;
        } else if (/^-{4,}$/.test(t)) {
            flush();
            out.push({ k: 'hr' });
            i++;
        } else if (t.startsWith('{|')) {
            flush();
            const r = parseWikiTable(lines, i);
            out.push(r.block);
            i = r.next;
        } else if ((m = /^<(pre|syntaxhighlight|source)([^>]*)>([\s\S]*)$/i.exec(t))) {
            flush();
            const lang = /lang="?(\w+)/.exec(m[2])?.[1];
            const body: string[] = [];
            let rest = m[3];
            const end = new RegExp(`</${m[1]}>`, 'i');
            while (!end.test(rest) && i + 1 < lines.length) {
                body.push(rest);
                rest = lines[++i];
            }
            body.push(rest.replace(end, ''));
            out.push({ k: 'code', text: body.join('\n').replace(/^\n/, ''), lang });
            i++;
        } else if (/^[*#]/.test(t)) {
            flush();
            const rows: { marks: string; body: string; inl: (s: string) => Inline }[] = [];
            while (i < lines.length && /^[*#]/.test(lines[i].trim())) {
                const lm = /^([*#]+)\s*(.*)$/.exec(lines[i].trim());
                if (lm) rows.push({ marks: lm[1], body: lm[2], inl: wikiInline });
                i++;
            }
            out.push(nestedList(rows));
        } else if (/^[;:]/.test(t)) {
            flush();
            const items: { term: Inline; def: Block[] }[] = [];
            while (i < lines.length && /^[;:]/.test(lines[i].trim())) {
                const l = lines[i].trim();
                if (l.startsWith(';')) {
                    const split = /^;\s*(.*?)\s+:\s+(.*)$/.exec(l);
                    items.push(split ? { term: wikiInline(split[1]), def: [{ k: 'para', c: wikiInline(split[2]) }] } : { term: wikiInline(l.slice(1).trim()), def: [] });
                } else {
                    const last = items[items.length - 1];
                    const c = wikiInline(l.replace(/^:+\s*/, ''));
                    if (last) last.def.push({ k: 'para', c });
                    else items.push({ term: [], def: [{ k: 'para', c }] });
                }
                i++;
            }
            out.push({ k: 'dl', items });
        } else if (/^ /.test(line)) {
            flush();
            const body: string[] = [];
            while (i < lines.length && /^ /.test(lines[i])) body.push(lines[i++].slice(1));
            out.push({ k: 'code', text: body.join('\n') });
        } else {
            para.push(t);
            i++;
        }
    }
    flush();
    return { blocks: out };
}

// ------------------------------------------------------------------- Creole

const CREOLE_RULES: InlineRule[] = [
    { re: /\{\{\{(.*?)\}\}\}/g, make: (m) => ({ k: 'code', c: [text(m[1])] }) },
    { re: /\{\{([^}|]+)(?:\|([^}]*))?\}\}/g, make: (m) => ({ k: 'em', c: [text(m[2] || m[1])] }) },
    { re: /\*\*(.+?)(?:\*\*|$)/g, make: (m, rec) => ({ k: 'strong', c: rec(m[1]) }) },
    { re: /(?<!:)\/\/(.+?)(?:\/\/|$)/g, make: (m, rec) => ({ k: 'em', c: rec(m[1]) }) },
    { re: /\\\\/g, make: () => ({ k: 'br' }) },
    { re: /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, make: (m, rec) => (/^https?:|^mailto:/i.test(m[1]) ? linkNode(m[1], m[2] ? rec(m[2]) : [text(m[1])]) : { k: 'em', c: rec(m[2] || m[1]) }) },
    ENTITY_RULE,
    URL_RULE,
];

const creoleInline = (s: string): Inline => scanInline(s, CREOLE_RULES);

export function parseCreole(source: string): Doc {
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const out: Block[] = [];
    let para: string[] = [];
    const flush = () => {
        if (para.length) out.push({ k: 'para', c: creoleInline(para.join(' ')) });
        para = [];
    };
    let i = 0;
    while (i < lines.length) {
        const t = lines[i].trim();
        let m: RegExpExecArray | null;
        if (!t) {
            flush();
            i++;
        } else if (t === '{{{') {
            flush();
            const body: string[] = [];
            i++;
            while (i < lines.length && lines[i].trim() !== '}}}') body.push(lines[i++]);
            i++;
            out.push({ k: 'code', text: body.join('\n') });
        } else if ((m = /^(={1,6})\s*(.*?)\s*=*\s*$/.exec(t))) {
            flush();
            out.push({ k: 'heading', level: m[1].length, c: creoleInline(m[2]) });
            i++;
        } else if (/^-{4,}$/.test(t)) {
            flush();
            out.push({ k: 'hr' });
            i++;
        } else if (/^\|/.test(t)) {
            flush();
            const rows: Inline[][] = [];
            let head: Inline[] | undefined;
            while (i < lines.length && /^\s*\|/.test(lines[i])) {
                const cells = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
                const isHead = cells.every((c) => c.startsWith('='));
                const row = cells.map((c) => creoleInline(c.replace(/^=\s*/, '').trim()));
                if (isHead && !head && rows.length === 0) head = row;
                else rows.push(row);
                i++;
            }
            out.push(head ? { k: 'table', head, rows } : { k: 'table', rows });
        } else if (/^[*#]+\s/.test(t)) {
            flush();
            const rows: { marks: string; body: string; inl: (s: string) => Inline }[] = [];
            while (i < lines.length && /^[*#]+\s/.test(lines[i].trim())) {
                const lm = /^([*#]+)\s+(.*)$/.exec(lines[i].trim());
                if (lm) rows.push({ marks: lm[1], body: lm[2], inl: creoleInline });
                i++;
            }
            out.push(nestedList(rows));
        } else {
            para.push(t);
            i++;
        }
    }
    flush();
    return { blocks: out };
}

// ------------------------------------------------------------------ Textile

const TEXTILE_RULES: InlineRule[] = [
    { re: /@([^@\n]+)@/g, make: (m) => ({ k: 'code', c: [text(m[1])] }) },
    { re: /\*\*?(?=\S)([^*\n]+?)\*\*?/g, make: (m, rec) => ({ k: 'strong', c: rec(m[1]) }) },
    { re: /(?<!\w)__?(?=\S)([^_\n]+?)__?(?!\w)/g, make: (m, rec) => ({ k: 'em', c: rec(m[1]) }) },
    { re: /(?<=\s|^)-(?=\S)([^-\n]+?)-(?=\s|$|[.,;])/g, make: (m, rec) => ({ k: 'del', c: rec(m[1]) }) },
    { re: /"([^"\n]+)":(https?:\/\/[^\s)<]+)/g, make: (m, rec) => linkNode(m[2], rec(m[1].replace(/\([^)]*\)$/, ''))) },
    { re: /!([^\s!]+)(?:\(([^)]*)\))?!/g, make: (m) => ({ k: 'em', c: [text(m[2] || m[1])] }) },
    ENTITY_RULE,
    URL_RULE,
];

const textileInline = (s: string): Inline => scanInline(s, TEXTILE_RULES);

export function parseTextile(source: string): Doc {
    const chunks = source.replace(/\r\n?/g, '\n').split(/\n{2,}/);
    const out: Block[] = [];
    for (const chunk of chunks) {
        const c = chunk.trim();
        if (!c) continue;
        // Block signature: `h2. `, `bq. `, `bc. `, `p. ` with optional attributes.
        const sig = /^(h[1-6]|bq|bc|p|pre|notextile|fn\d+)(?:[({[][^)}\]]*[)}\]]|[<>=]+)*\.(\.)?\s+([\s\S]*)$/.exec(c);
        if (sig) {
            const kind = sig[1];
            if (kind[0] === 'h') out.push({ k: 'heading', level: Number(kind[1]), c: textileInline(sig[3].replace(/\n/g, ' ')) });
            else if (kind === 'bq') out.push({ k: 'quote', c: [{ k: 'para', c: textileInline(sig[3].replace(/\n/g, ' ')) }] });
            else if (kind === 'bc' || kind === 'pre') out.push({ k: 'code', text: sig[3] });
            else if (kind !== 'notextile') out.push({ k: 'para', c: textileInline(sig[3].replace(/\n/g, ' ')) });
            continue;
        }
        const pre = /^<(?:pre|notextile)[^>]*>([\s\S]*?)(?:<\/(?:pre|notextile)>)?$/.exec(c);
        if (pre) {
            out.push({ k: 'code', text: pre[1].replace(/<\/?code>/g, '') });
            continue;
        }
        const lines = c.split('\n');
        if (lines.every((l) => /^[*#]+\s/.test(l))) {
            out.push(nestedList(lines.map((l) => {
                const m = /^([*#]+)\s+(.*)$/.exec(l);
                return { marks: m?.[1] ?? '*', body: m?.[2] ?? l, inl: textileInline };
            })));
            continue;
        }
        if (lines.every((l) => l.trim().startsWith('|'))) {
            const rows = lines.map((l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => textileInline(cell.replace(/^(?:_|[<>=^~]|\\\d+|\/\d+|[({[][^)}\]]*[)}\]])*\.?\s*/, '').trim())));
            const head = lines[0].includes('|_.') ? rows[0] : undefined;
            out.push(head ? { k: 'table', head, rows: rows.slice(1) } : { k: 'table', rows });
            continue;
        }
        out.push({ k: 'para', c: textileInline(lines.join(' ')) });
    }
    return { blocks: out };
}

// ---------------------------------------------------------------------- POD

function podInline(s: string): Inline {
    const rules: InlineRule[] = [
        { re: /([BIFCLSXEZ])<<+\s+(.+?)\s+>>+/g, make: (m, rec) => podNode(m[1], m[2], rec) },
        { re: /([BIFCLSXEZ])<([^<>]*(?:<[^<>]*>[^<>]*)*)>/g, make: (m, rec) => podNode(m[1], m[2], rec) },
        URL_RULE,
    ];
    return scanInline(s, rules);
}

const POD_ENTITY: Record<string, string> = { lt: '<', gt: '>', verbar: '|', sol: '/', amp: '&', quot: '"' };

function podNode(code: string, body: string, rec: (s: string) => Inline) {
    switch (code) {
        case 'B':
            return { k: 'strong' as const, c: rec(body) };
        case 'I':
            return { k: 'em' as const, c: rec(body) };
        case 'C':
        case 'F':
            return { k: 'code' as const, c: [text(body)] };
        case 'L': {
            const m = /^(?:(.*?)\|)?(.*)$/.exec(body);
            const target = m?.[2] ?? body;
            return /^https?:/i.test(target) ? linkNode(target, [text(m?.[1] || target)]) : { k: 'code' as const, c: [text(m?.[1] || target)] };
        }
        case 'E':
            return text(POD_ENTITY[body] ?? (/^\d+$/.test(body) ? String.fromCodePoint(Number(body)) : body));
        case 'X':
        case 'Z':
            return text('');
        default:
            return text(body);
    }
}

export function parsePod(source: string): Doc {
    const paragraphs = source.replace(/\r\n?/g, '\n').split(/\n{2,}/);
    const root: Block[] = [];
    // Each `=over` opens a list; items collect until `=back`.
    interface Frame { ordered: boolean; items: ListItem[]; dl: { term: Inline; def: Block[] }[]; kind: 'bullet' | 'number' | 'text' | null }
    const stack: Frame[] = [];
    // Text before the first command is not Pod.
    let inPod = false;
    const sink = (b: Block) => {
        const top = stack[stack.length - 1];
        if (!top) root.push(b);
        else if (top.kind === 'text' && top.dl.length) top.dl[top.dl.length - 1].def.push(b);
        else if (top.items.length) top.items[top.items.length - 1].blocks.push(b);
        else root.push(b);
    };
    const closeFrame = () => {
        const f = stack.pop();
        if (!f) return;
        sink(f.kind === 'text' ? { k: 'dl', items: f.dl } : { k: 'list', ordered: f.ordered, items: f.items });
    };
    let skipUntilEnd = false;
    for (const raw of paragraphs) {
        const p = raw.replace(/^\n+/, '');
        const cmd = /^=(\w+)[ \t]*([\s\S]*)$/.exec(p);
        if (!inPod) {
            if (cmd && cmd[1] !== 'cut') inPod = true;
            else continue;
        }
        if (cmd) {
            const [, name, arg] = cmd;
            if (name === 'cut') inPod = false;
            else if (name === 'begin') skipUntilEnd = !/^(?:text|:)/.test(arg);
            else if (name === 'end') skipUntilEnd = false;
            else if (/^head[1-4]$/.test(name)) sink({ k: 'heading', level: Number(name[4]), c: podInline(arg.replace(/\n/g, ' ')) });
            else if (name === 'over') stack.push({ ordered: false, items: [], dl: [], kind: null });
            else if (name === 'back') closeFrame();
            else if (name === 'item') {
                const top = stack[stack.length - 1];
                const label = arg.replace(/\n/g, ' ').trim();
                if (!top) sink({ k: 'para', c: podInline(label) });
                else {
                    const kind = /^\*$/.test(label) ? 'bullet' : /^\d+\.?$/.test(label) ? 'number' : 'text';
                    top.kind ??= kind;
                    top.ordered = top.kind === 'number';
                    if (top.kind === 'text') top.dl.push({ term: podInline(label), def: [] });
                    else top.items.push({ blocks: [] });
                }
            }
            continue;
        }
        if (skipUntilEnd) continue;
        if (/^[ \t]/.test(p)) sink({ k: 'code', text: p.replace(/\n$/, '').split('\n').map((l) => l.replace(/^(?: {1,8}|\t)/, '')).join('\n') });
        else sink({ k: 'para', c: podInline(p.replace(/\n/g, ' ')) });
    }
    while (stack.length) closeFrame();
    return { blocks: root };
}
