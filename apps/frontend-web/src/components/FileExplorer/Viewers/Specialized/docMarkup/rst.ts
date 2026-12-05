import { linkNode, scanInline, URL_RULE, joinLines, type InlineRule } from './inline';
import { text, type Block, type Doc, type Inline, type ListItem } from './types';

// reStructuredText: sections, paragraphs, lists, tables (grid and simple),
// literal blocks, the common directives and the inline markup. Roles and
// references are shown as their text; images are named, never fetched.

const ADORN = /^([!-/:-@[-`{-~])\1{2,}\s*$/;
const BULLET = /^([*+\-•‣⁃])\s+(.*)$/;
const ENUM = /^(?:\(?(\d+|[a-zA-Z]|#|[ivxlcdmIVXLCDM]+)[.)])\s+(.*)$/;
const ADMONITIONS = new Set(['note', 'warning', 'tip', 'important', 'caution', 'danger', 'attention', 'hint', 'error', 'seealso', 'admonition', 'versionadded', 'versionchanged', 'deprecated']);
const CODE_DIRECTIVES = new Set(['code-block', 'code', 'sourcecode', 'parsed-literal', 'highlight', 'literalinclude', 'math']);
const MAX_DEPTH = 12;

const indentOf = (s: string): number => s.length - s.trimStart().length;

function inlineRules(targets: Map<string, string>): InlineRule[] {
    return [
        { re: /``(.+?)``/g, make: (m) => ({ k: 'code', c: [text(m[1])] }) },
        { re: /\*\*(\S(?:.*?\S)?)\*\*/g, make: (m, rec) => ({ k: 'strong', c: rec(m[1]) }) },
        { re: /(?<![\w*])\*(?![\s*])(.+?)(?<!\s)\*(?![\w*])/g, make: (m, rec) => ({ k: 'em', c: rec(m[1]) }) },
        {
            re: /:([\w.+-]+):`([^`]+)`/g,
            make: (m) => {
                const body = m[2].replace(/\s*<[^>]*>$/, '') || m[2];
                return m[1] === 'sub' ? { k: 'sub', c: [text(body)] } : m[1] === 'sup' ? { k: 'sup', c: [text(body)] } : { k: 'code', c: [text(body)] };
            },
        },
        {
            re: /`([^`]+?)`__?/g,
            make: (m, rec) => {
                const embedded = /^(.*?)\s*<([^<>]+)>$/.exec(m[1]);
                if (embedded) return linkNode(embedded[2], rec(embedded[1] || embedded[2]));
                const target = targets.get(m[1].toLowerCase().replace(/\s+/g, ' '));
                return target ? linkNode(target, rec(m[1])) : { k: 'em', c: rec(m[1]) };
            },
        },
        {
            re: /(?<![\w`])([A-Za-z][\w.-]*)__?(?![\w])/g,
            make: (m) => {
                const target = targets.get(m[1].toLowerCase());
                return target ? linkNode(target, [text(m[1])]) : text(m[1]);
            },
        },
        { re: /`([^`\n]+)`/g, make: (m) => ({ k: 'em', c: [text(m[1])] }) },
        { re: /\\(.)/g, make: (m) => text(m[1]) },
        URL_RULE,
    ];
}

interface Ctx {
    rules: InlineRule[];
    levels: string[];
}

const inl = (ctx: Ctx, s: string): Inline => scanInline(s, ctx.rules);

/** Cells of a text table, cut at the given column starts. */
function sliceCells(line: string, cols: number[]): string[] {
    return cols.map((start, i) => line.slice(start, i + 1 < cols.length ? cols[i + 1] : undefined).trim());
}

function parseGrid(ctx: Ctx, lines: string[]): Block {
    const border = lines.find((l) => l.startsWith('+')) ?? '';
    const plus: number[] = [];
    for (let i = 0; i < border.length; i++) if (border[i] === '+') plus.push(i);
    const rows: string[][] = [];
    let current: string[] | null = null;
    let headRows = 0;
    for (const line of lines) {
        if (line.startsWith('+')) {
            if (current) rows.push(current);
            current = null;
            if (line.includes('=') && headRows === 0) headRows = rows.length;
        } else if (line.startsWith('|')) {
            const cells = plus.slice(0, -1).map((p, i) => line.slice(p + 1, plus[i + 1]).trim());
            current = current ? current.map((c, i) => `${c} ${cells[i]}`.trim()) : cells;
        }
    }
    if (current) rows.push(current);
    const toInline = (r: string[]) => r.map((c) => inl(ctx, c));
    return headRows > 0
        ? { k: 'table', head: toInline(rows[0]), rows: rows.slice(1).map(toInline) }
        : { k: 'table', rows: rows.map(toInline) };
}

function parseSimpleTable(ctx: Ctx, lines: string[]): Block {
    const borders = lines.map((l, i) => (/^=+(\s+=+)+\s*$/.test(l) ? i : -1)).filter((i) => i >= 0);
    const cols: number[] = [];
    const first = lines[borders[0]];
    for (const m of first.matchAll(/=+/g)) cols.push(m.index ?? 0);
    const rows: string[][] = [];
    let headRows = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (borders.includes(i)) {
            if (i === borders[1] && borders.length >= 3) headRows = rows.length;
            continue;
        }
        if (!line.trim() || /^-+(\s+-+)*$/.test(line.trim())) continue;
        const cells = sliceCells(line, cols);
        if (cells[0] === '' && rows.length > 0 && !(headRows === 0 && i < (borders[1] ?? 0))) rows[rows.length - 1] = rows[rows.length - 1].map((c, k) => `${c} ${cells[k]}`.trim());
        else rows.push(cells);
    }
    const toInline = (r: string[]) => r.map((c) => inl(ctx, c));
    return headRows > 0
        ? { k: 'table', head: toInline(rows[0]), rows: rows.slice(1).map(toInline) }
        : { k: 'table', rows: rows.map(toInline) };
}

/** The lines of an indented block starting at `i` (blank lines inside kept), and the next index. */
function takeIndented(lines: string[], i: number, minIndent: number): { body: string[]; next: number } {
    const body: string[] = [];
    let j = i;
    while (j < lines.length && (lines[j].trim() === '' || indentOf(lines[j]) >= minIndent)) {
        body.push(lines[j]);
        j++;
    }
    while (body.length && body[body.length - 1].trim() === '') body.pop();
    return { body, next: j };
}

function dedent(lines: string[]): string[] {
    const ind = Math.min(...lines.filter((l) => l.trim()).map(indentOf), Infinity);
    return lines.map((l) => (Number.isFinite(ind) ? l.slice(Math.min(ind, indentOf(l))) : l));
}

function parseDirective(ctx: Ctx, lines: string[], i: number, depth: number): { block: Block | null; next: number } {
    const m = /^\.\. ([\w:+-]+)::\s?(.*)$/.exec(lines[i]);
    if (!m) return { block: null, next: i + 1 };
    const name = m[1].toLowerCase();
    const arg = m[2].trim();
    const { body, next } = takeIndented(lines, i + 1, 1);
    const content = dedent(body);
    // Option lines (`:name: value`) come before the content.
    let k = 0;
    while (k < content.length && /^:[\w-]+:/.test(content[k])) k++;
    const options = content.slice(0, k);
    let rest = content.slice(k);
    while (rest.length && rest[0].trim() === '') rest = rest.slice(1);
    const lang = /^:language:\s*(\S+)/.exec(options.join('\n'))?.[1];
    if (CODE_DIRECTIVES.has(name)) return { block: { k: 'code', text: rest.join('\n'), lang: lang ?? (name === 'code-block' || name === 'code' || name === 'sourcecode' ? arg || undefined : undefined) }, next };
    if (ADMONITIONS.has(name)) {
        const inner = parseBlocks(ctx, arg && name !== 'admonition' ? [arg, '', ...rest] : rest, depth + 1);
        return { block: { k: 'note', kind: name === 'admonition' ? arg || 'note' : name, c: inner }, next };
    }
    if (name === 'image' || name === 'figure') return { block: { k: 'figure', alt: arg }, next };
    if (name === 'table' || name === 'list-table' || name === 'csv-table') return { block: rest.length ? { k: 'code', text: rest.join('\n') } : null, next };
    if (name === 'toctree' || name === 'contents' || name === 'index' || name === 'include' || name === 'raw' || name === 'only' || name === 'rubric') {
        return { block: name === 'rubric' && arg ? { k: 'para', c: [{ k: 'strong', c: inl(ctx, arg) }] } : null, next };
    }
    return { block: rest.length ? { k: 'quote', c: parseBlocks(ctx, rest, depth + 1) } : null, next };
}

function parseBlocks(ctx: Ctx, lines: string[], depth = 0): Block[] {
    const out: Block[] = [];
    if (depth > MAX_DEPTH) return [{ k: 'code', text: lines.join('\n') }];
    let i = 0;
    let pendingLiteral = false;
    const para = (ls: string[]) => {
        let s = joinLines(ls);
        const literal = /::$/.test(s);
        if (literal) s = /(?:^|\s)::$/.test(s) ? s.replace(/\s*::$/, '') : s.replace(/::$/, ':');
        if (s) out.push({ k: 'para', c: inl(ctx, s) });
        pendingLiteral = literal;
    };
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            i++;
            continue;
        }
        const ind = indentOf(line);
        // A literal block follows a paragraph that ended with "::".
        if (pendingLiteral && ind > 0) {
            const { body, next } = takeIndented(lines, i, 1);
            out.push({ k: 'code', text: dedent(body).join('\n') });
            pendingLiteral = false;
            i = next;
            continue;
        }
        pendingLiteral = false;
        if (ind > 0) {
            const { body, next } = takeIndented(lines, i, 1);
            out.push({ k: 'quote', c: parseBlocks(ctx, dedent(body), depth + 1) });
            i = next;
            continue;
        }
        // Comments, targets and directives.
        if (/^\.\. /.test(line) || line === '..') {
            const dir = /^\.\. [\w:+-]+::/.test(line);
            if (dir) {
                const r = parseDirective(ctx, lines, i, depth);
                if (r.block) out.push(r.block);
                i = r.next;
            } else {
                i = takeIndented(lines, i + 1, 1).next;
            }
            continue;
        }
        // Sections: an underline, or an overline and an underline.
        const nextLine = lines[i + 1] ?? '';
        if (ADORN.test(line) && lines[i + 1]?.trim() && ADORN.test(lines[i + 2] ?? '') && line[0] === (lines[i + 2] ?? '')[0] && !ADORN.test(nextLine)) {
            const key = `o${line[0]}`;
            if (!ctx.levels.includes(key)) ctx.levels.push(key);
            out.push({ k: 'heading', level: Math.min(6, ctx.levels.indexOf(key) + 1), c: inl(ctx, nextLine.trim()) });
            i += 3;
            continue;
        }
        if (ADORN.test(nextLine) && !ADORN.test(line) && nextLine.trim().length >= Math.min(line.trim().length, 3) && !/^\s/.test(line)) {
            const key = `u${nextLine[0]}`;
            if (!ctx.levels.includes(key)) ctx.levels.push(key);
            out.push({ k: 'heading', level: Math.min(6, ctx.levels.indexOf(key) + 1), c: inl(ctx, line.trim()) });
            i += 2;
            continue;
        }
        if (ADORN.test(line)) {
            out.push({ k: 'hr' });
            i++;
            continue;
        }
        // Tables.
        if (/^\+[-=+]+\+\s*$/.test(line)) {
            let j = i;
            while (j < lines.length && /^[+|]/.test(lines[j])) j++;
            out.push(parseGrid(ctx, lines.slice(i, j)));
            i = j;
            continue;
        }
        if (/^=+(\s+=+)+\s*$/.test(line)) {
            let j = i + 1;
            let seen = 1;
            while (j < lines.length && seen < 3) {
                if (/^=+(\s+=+)+\s*$/.test(lines[j])) seen++;
                else if (!lines[j].trim() && seen >= 2) break;
                j++;
            }
            out.push(parseSimpleTable(ctx, lines.slice(i, j)));
            i = j;
            continue;
        }
        // Lists.
        const bullet = BULLET.exec(line);
        const num = ENUM.exec(line);
        if (bullet || (num && !/^[a-zA-Z]\)/.test(line) && (lines[i + 1]?.trim() === '' || indentOf(lines[i + 1] ?? '') > 0 || ENUM.test(lines[i + 1] ?? '') || /^\d/.test(num[1]) || num[1] === '#'))) {
            const ordered = !bullet;
            const items: ListItem[] = [];
            let j = i;
            while (j < lines.length) {
                const lm = ordered ? ENUM.exec(lines[j]) : BULLET.exec(lines[j]);
                if (!lm || indentOf(lines[j]) !== 0) break;
                const width = lines[j].length - lm[2].length;
                const itemLines = [lm[2]];
                let k = j + 1;
                while (k < lines.length && (lines[k].trim() === '' || indentOf(lines[k]) >= 1)) {
                    itemLines.push(lines[k].trim() === '' ? '' : lines[k].slice(Math.min(width, indentOf(lines[k]))));
                    k++;
                }
                while (itemLines.length && itemLines[itemLines.length - 1] === '') itemLines.pop();
                items.push({ blocks: parseBlocks(ctx, itemLines, depth + 1) });
                j = k;
                while (j < lines.length && lines[j].trim() === '' && (j + 1 >= lines.length || !(ordered ? ENUM : BULLET).test(lines[j + 1]))) j++;
                if (j < lines.length && lines[j].trim() === '') j++;
            }
            out.push({ k: 'list', ordered, items });
            i = Math.max(j, i + 1);
            continue;
        }
        // Field list.
        if (/^:[^:\s][^:]*:(\s|$)/.test(line)) {
            const items: { term: Inline; def: Block[] }[] = [];
            let j = i;
            while (j < lines.length && /^:[^:\s][^:]*:(\s|$)/.test(lines[j])) {
                const fm = /^:([^:]+):\s*(.*)$/.exec(lines[j]);
                const defLines = [fm?.[2] ?? ''];
                j++;
                while (j < lines.length && indentOf(lines[j]) > 0 && lines[j].trim()) {
                    defLines.push(lines[j].trim());
                    j++;
                }
                items.push({ term: inl(ctx, fm?.[1] ?? ''), def: [{ k: 'para', c: inl(ctx, joinLines(defLines)) }] });
            }
            out.push({ k: 'dl', items });
            i = j;
            continue;
        }
        // Line block.
        if (/^\|( |$)/.test(line)) {
            const c: Inline = [];
            let j = i;
            while (j < lines.length && /^\|( |$)/.test(lines[j])) {
                if (c.length) c.push({ k: 'br' });
                c.push(...inl(ctx, lines[j].slice(2)));
                j++;
            }
            out.push({ k: 'para', c });
            i = j;
            continue;
        }
        // Paragraph, or a definition list when an indented line follows directly.
        const buf = [line];
        let j = i + 1;
        if (j < lines.length && indentOf(lines[j]) > 0 && lines[j].trim()) {
            const items: { term: Inline; def: Block[] }[] = [];
            let k = i;
            while (k < lines.length && lines[k].trim() && indentOf(lines[k]) === 0 && indentOf(lines[k + 1] ?? '') > 0 && (lines[k + 1] ?? '').trim()) {
                const { body, next } = takeIndented(lines, k + 1, 1);
                items.push({ term: inl(ctx, lines[k].trim()), def: parseBlocks(ctx, dedent(body), depth + 1) });
                k = next;
                while (k < lines.length && !lines[k].trim()) k++;
            }
            if (items.length) {
                out.push({ k: 'dl', items });
                i = k;
                continue;
            }
        }
        while (j < lines.length && lines[j].trim() && indentOf(lines[j]) === 0 && !ADORN.test(lines[j + 1] ?? '')) {
            buf.push(lines[j]);
            j++;
        }
        para(buf);
        i = j;
    }
    return out;
}

export function parseRst(source: string): Doc {
    const lines = source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
    const targets = new Map<string, string>();
    for (const l of lines) {
        const m = /^\.\. _`?([^:`]+)`?:\s*(\S+)\s*$/.exec(l);
        if (m) targets.set(m[1].toLowerCase().replace(/\s+/g, ' '), m[2]);
    }
    const ctx: Ctx = { rules: inlineRules(targets), levels: [] };
    return { blocks: parseBlocks(ctx, lines) };
}
