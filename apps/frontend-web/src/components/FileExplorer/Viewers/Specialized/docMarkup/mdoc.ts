import { fonts } from './roff';
import { inlineText, text, type Block, type Doc, type Inline, type InlineNode } from './types';

// BSD mdoc man pages (.Dd .Dt .Os, .Sh, .Nm .Nd, .Fl .Ar .Op .Xr, .Bl/.It/.El).
// Parsing macros run along the line: a word-like macro takes the words after it
// up to the next macro, an enclosure (.Op .Aq .Dq ...) takes the rest of the
// line. Closing punctuation sticks to the word before it.

const CLOSING = new Set(['.', ',', ':', ';', ')', ']', '?', '!']);
const OPENING = new Set(['(', '[']);

interface Part { n: InlineNode; noBefore?: boolean; noAfter?: boolean }

type Style = 'strong' | 'em' | 'code' | null;
const WORDS: Record<string, Style> = {
    Ar: 'em', Cm: 'strong', Em: 'em', Sy: 'strong', Li: 'code', Pa: 'em', Va: 'em', Vt: 'em', Ev: 'code', Er: 'code', Dv: 'code', Ic: 'strong',
    Ad: 'code', Cd: 'code', Fa: 'em', Ft: 'em', Fd: 'code', Tn: null, An: null, Mt: 'em', Sx: 'em', Ms: null, Nm: 'strong', Ap: null,
};
const ENCLOSURES: Record<string, [string, string]> = {
    Op: ['[', ']'], Aq: ['⟨', '⟩'], Bq: ['[', ']'], Brq: ['{', '}'], Dq: ['“', '”'], Sq: ['‘', '’'], Pq: ['(', ')'], Qq: ['"', '"'], Ql: ['‘', '’'],
};
const NAMES: Record<string, string> = { Ux: 'UNIX', Bx: 'BSD', Fx: 'FreeBSD', Nx: 'NetBSD', Ox: 'OpenBSD', Dx: 'DragonFly', Bsx: 'BSD/OS', At: 'AT&T UNIX' };
const SKIP = new Set(['Sm', 'Bk', 'Ek', 'Ta', 'Xo', 'Xc', 'Os', 'Dd', 'Dt', 'Bf', 'Ef', 'Rv', 'Ex', 'Pp', 'Lp', 'Tg']);
const isCallable = (t: string): boolean => t in WORDS || t in ENCLOSURES || t in NAMES || ['Fl', 'Xr', 'Fn', 'In', 'Lk', 'St', 'Pf', 'Ns', 'Nm', 'Nd', 'Sm'].includes(t);

const wrap = (style: Style, v: string): InlineNode => (style ? { k: style === 'code' ? 'code' : style, c: [text(v)] } : text(v));

function parseTokens(tk: string[], ctx: { name: string }): Part[] {
    const parts: Part[] = [];
    let glue = false;
    const push = (p: Part) => { if (glue) { p.noBefore = true; glue = false; } parts.push(p); };
    for (let i = 0; i < tk.length;) {
        const t = tk[i++];
        if (CLOSING.has(t)) { parts.push({ n: text(t), noBefore: true }); continue; }
        if (OPENING.has(t)) { push({ n: text(t), noAfter: true }); continue; }
        if (!isCallable(t)) { push({ n: fonts(t).length === 1 ? fonts(t)[0] : { k: 'text', v: t } }); continue; }
        // The words this macro owns: up to the next callable macro or closing delimiter.
        const take = (max = Infinity): string[] => {
            const out: string[] = [];
            while (i < tk.length && out.length < max && !isCallable(tk[i]) && !CLOSING.has(tk[i])) out.push(tk[i++]);
            return out;
        };
        if (t === 'Ns') { glue = true; continue; }
        if (t === 'Pf') { const a = take(1); if (a[0]) parts.push({ n: text(a[0]), noAfter: true }); continue; }
        if (t === 'Fl') {
            const a = take();
            if (a.length === 0) push({ n: wrap('code', '-') });
            for (const w of a) push({ n: wrap('code', `-${w}`) });
        } else if (t === 'Nm') {
            const a = take();
            if (a.length && !ctx.name) ctx.name = a[0];
            push({ n: wrap('strong', a.join(' ') || ctx.name) });
        } else if (t === 'Xr') {
            const a = take(2);
            push({ n: wrap('strong', `${a[0] ?? ''}${a[1] ? `(${a[1]})` : ''}`) });
        } else if (t === 'Fn') {
            const a = take();
            push({ n: wrap('code', `${a[0] ?? ''}(${a.slice(1).join(', ')})`) });
        } else if (t === 'In') {
            push({ n: wrap('code', `#include <${take(1)[0] ?? ''}>`) });
        } else if (t === 'Lk') {
            const a = take();
            if (a[0]) push({ n: { k: 'link', href: a[0], c: [text(a.slice(1).join(' ') || a[0])] } });
        } else if (t === 'St') {
            push({ n: text(take(1)[0] ?? '') });
        } else if (t === 'Nd') {
            push({ n: text('—') });
            for (const w of take()) push({ n: fonts(w)[0] ?? text(w) });
        } else if (t in NAMES) {
            const a = take(1);
            push({ n: text(`${NAMES[t]}${a[0] ? ` ${a[0]}` : ''}`) });
        } else if (t in ENCLOSURES) {
            let end = tk.length;
            while (end > i && CLOSING.has(tk[end - 1])) end--;
            const inner = parseTokens(tk.slice(i, end), ctx);
            const [open, close] = ENCLOSURES[t];
            push({ n: text(open), noAfter: true });
            parts.push(...inner);
            parts.push({ n: text(close), noBefore: true });
            i = end;
        } else {
            const style = WORDS[t];
            const a = take();
            const dflt = t === 'Ar' && a.length === 0 ? 'file ...' : '';
            for (const w of a.length ? a : dflt ? [dflt] : []) push({ n: wrap(style, w) });
        }
    }
    return parts;
}

function join(parts: Part[]): Inline {
    const out: InlineNode[] = [];
    parts.forEach((p, i) => {
        if (i > 0 && !parts[i - 1].noAfter && !p.noBefore) out.push(text(' '));
        out.push(p.n);
    });
    return out;
}

const split = (rest: string): string[] => {
    const out: string[] = [];
    for (const m of rest.matchAll(/"((?:[^"]|"")*)"|(\S+)/g)) out.push(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]);
    return out;
};

interface Bl { type: string; items: { term: Inline; def: Block[] }[]; cur: { term: Inline; def: Block[] } | null; rows: Inline[][] }

export function parseMdoc(source: string): Doc {
    const ctx = { name: '' };
    const out: Block[] = [];
    let para: Inline = [];
    const lists: Bl[] = [];
    let literal: string[] | null = null;
    let refs: string[] | null = null;
    let title = '';
    let synopsis = false;

    const target = (b: Block) => {
        const l = lists[lists.length - 1];
        if (l?.cur) l.cur.def.push(b); else out.push(b);
    };
    const flush = () => { if (para.length) target({ k: 'para', c: para }); para = []; };
    const addInline = (c: Inline) => { if (para.length) para.push(text(' ')); para.push(...c); };

    for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
        if (/^\.?\\"|^'\\"|^\.\s*\\"/.test(raw)) continue;
        const line = raw.replace(/\s\\".*$/, '').replace(/\\#.*$/, '');
        const m = /^\.\s*(%?\w+)\s*(.*)$/.exec(line);
        if (literal) {
            if (m && m[1] === 'Ed') { const block: Block = { k: 'code', text: literal.join('\n') }; literal = null; target(block); }
            else literal.push(m ? parseTokens([m[1], ...split(m[2])], ctx).map(p => inlineText([p.n])).join(' ') : inlineText(fonts(line)));
            continue;
        }
        if (!m) {
            if (!line.trim()) flush();
            else if (CLOSING.has(line.trim().split(/\s+/)[0]) && para.length) para.push(...fonts(line.trim()));
            else addInline(fonts(line.trim()));
            continue;
        }
        const [, macro, rest] = m;
        const args = split(rest);
        if (macro.startsWith('%')) { if (refs) refs.push(args.join(' ')); continue; }
        switch (macro) {
            case 'Dt':
                title = args[0] ? `${args[0]}${args[1] ? `(${args[1]})` : ''}` : '';
                if (title) out.push({ k: 'title', c: [text(title)] });
                break;
            case 'Sh': case 'Ss':
                flush();
                if (macro === 'Sh') synopsis = args.join(' ').toUpperCase() === 'SYNOPSIS';
                out.push({ k: 'heading', level: macro === 'Sh' ? 1 : 2, c: [text(args.join(' '))] });
                break;
            case 'Pp': case 'Lp': flush(); break;
            case 'Bl': {
                flush();
                const type = args.find(a => /^-(tag|bullet|dash|hyphen|item|enum|ohang|inset|hang|column|diag)$/.test(a)) ?? '-item';
                lists.push({ type, items: [], cur: null, rows: [] });
                break;
            }
            case 'It': {
                flush();
                const l = lists[lists.length - 1];
                if (!l) break;
                if (l.type === '-column') {
                    const cells: Inline[] = [];
                    let cur: string[] = [];
                    for (const t of [...rest.split('\t').flatMap((c, i) => (i ? ['Ta', ...split(c)] : split(c)))]) { if (t === 'Ta') { cells.push(join(parseTokens(cur, ctx))); cur = []; } else cur.push(t); }
                    cells.push(join(parseTokens(cur, ctx)));
                    l.rows.push(cells);
                } else {
                    const term = ['-tag', '-hang', '-ohang', '-inset', '-diag'].includes(l.type) ? join(parseTokens(args, ctx)) : [];
                    l.cur = { term, def: [] };
                    l.items.push(l.cur);
                    if (term.length === 0 && args.length) para = join(parseTokens(args, ctx));
                }
                break;
            }
            case 'El': {
                flush();
                const l = lists.pop();
                if (!l) break;
                let block: Block;
                if (l.type === '-column') block = { k: 'table', rows: l.rows };
                else if (['-tag', '-hang', '-ohang', '-inset', '-diag'].includes(l.type)) block = { k: 'dl', items: l.items };
                else block = { k: 'list', ordered: l.type === '-enum', items: l.items.map(it => ({ blocks: it.def })) };
                target(block);
                break;
            }
            case 'Bd':
                flush();
                if (args.some(a => a === '-literal' || a === '-unfilled')) literal = [];
                break;
            case 'Ed': flush(); break;
            case 'Dl': case 'D1': {
                flush();
                const c = join(parseTokens(args, ctx));
                target(macro === 'Dl' ? { k: 'code', text: inlineText(c) } : { k: 'quote', c: [{ k: 'para', c }] });
                break;
            }
            case 'Rs': flush(); refs = []; break;
            case 'Re': if (refs) { para = [text(`${refs.join(', ')}.`)]; flush(); } refs = null; break;
            case 'Dd': case 'Os': break;
            default: {
                // In the SYNOPSIS each command and function starts its own line.
                if (synopsis && (macro === 'Nm' || macro === 'Ft' || macro === 'In')) flush();
                if (SKIP.has(macro) && macro !== 'Nm' && macro !== 'Nd') break;
                const tokens = [macro, ...args];
                if (!isCallable(macro)) { if (/^[A-Z][a-z]$/.test(macro)) break; addInline(fonts(line.trim())); break; }
                addInline(join(parseTokens(tokens, ctx)));
            }
        }
    }
    flush();
    for (;;) { const l = lists.pop(); if (!l) break; /* an unclosed list is dropped after its items */ out.push(...l.items.flatMap(it => it.def)); }
    return { blocks: out };
}
