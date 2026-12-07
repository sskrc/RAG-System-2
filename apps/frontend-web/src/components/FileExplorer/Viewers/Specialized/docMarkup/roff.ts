import { parseMdoc } from './mdoc';
import { inlineText, text, type Block, type Doc, type Inline, type InlineNode } from './types';

// man pages (roff `man` macros): .TH .SH .SS .PP .B .I .BR .TP .IP .nf/.fi
// .EX/.EE and the font escapes. Macros it does not know are skipped.

/** Looks like a man page: a `.TH` / `.SH` / `.\"` first line. For the `.1` to `.9` extensions other formats share. */
export function looksLikeManPage(head: Uint8Array): boolean {
    let s = '';
    for (let i = 0; i < Math.min(head.length, 4096); i++) s += String.fromCharCode(head[i]);
    return /^(?:\.\\"|'\\"|\.TH |\.SH |\.Dd |\.so )/m.test(s) && /^\.(?:TH|SH|SS|PP|TP|IP|LP|B|I|Sh|Nm|Dt)\b/m.test(s);
}

const SPECIAL: Record<string, string> = {
    em: '—', en: '–', hy: '-', bu: '•', aq: "'", cq: '’', oq: '‘', lq: '“', rq: '”', dq: '"', '```': '`', co: '©', rg: '®', tm: '™', de: '°', mu: '×', di: '÷', '->': '→', '<-': '←', '<=': '≤', '>=': '≥', '!=': '≠', pl: '+', mi: '−', ga: '`', ha: '^', ti: '~', sq: '□', lh: '☜', rh: '☞', Fi: 'ffi', ff: 'ff', fi: 'fi', fl: 'fl', ru: '_', ul: '_', sl: '/', bv: '|', '*a': 'α', '*b': 'β',
};

/** Splits a macro's arguments, honouring double quotes. */
function macroArgs(rest: string): string[] {
    const out: string[] = [];
    const re = /"((?:[^"]|"")*)"|(\S+)/g;
    for (const m of rest.matchAll(re)) out.push(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]);
    return out;
}

/** Text with `\fB`..`\fR` font escapes as inline nodes. */
export function fonts(s: string): Inline {
    const out: InlineNode[] = [];
    let font: 'R' | 'B' | 'I' | 'C' = 'R';
    let prev: 'R' | 'B' | 'I' | 'C' = 'R';
    let buf = '';
    const push = () => {
        if (!buf) return;
        const t = text(buf);
        out.push(font === 'B' ? { k: 'strong', c: [t] } : font === 'I' ? { k: 'em', c: [t] } : font === 'C' ? { k: 'code', c: [t] } : t);
        buf = '';
    };
    const set = (f: string) => {
        push();
        const next = f === 'P' ? prev : f === 'B' || f === 'I' || f === 'C' ? (f as 'B' | 'I' | 'C') : f === 'CW' ? 'C' : f === 'BI' ? 'B' : 'R';
        prev = font;
        font = next;
    };
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch !== '\\') {
            buf += ch;
            continue;
        }
        const n = s[++i];
        if (n === undefined) break;
        if (n === 'f') {
            if (s[i + 1] === '(') {
                set(s.slice(i + 2, i + 4));
                i += 3;
            } else if (s[i + 1] === '[') {
                const end = s.indexOf(']', i);
                set(s.slice(i + 2, end));
                i = end;
            } else set(s[++i] ?? 'R');
        } else if (n === '(') {
            buf += SPECIAL[s.slice(i + 1, i + 3)] ?? '';
            i += 2;
        } else if (n === '[') {
            const end = s.indexOf(']', i);
            if (end > 0) {
                buf += SPECIAL[s.slice(i + 1, end)] ?? '';
                i = end;
            }
        } else if (n === '*' || n === 'n') {
            // String and number registers: skip the name.
            if (s[i + 1] === '(') i += 3;
            else if (s[i + 1] === '[') i = s.indexOf(']', i);
            else i += 1;
        } else if (n === 's') {
            while (/[-+\d]/.test(s[i + 1] ?? '')) i++;
        } else if (n === '-' || n === 'e') buf += n === '-' ? '-' : '\\';
        else if (n === '~' || n === ' ' || n === '0') buf += ' ';
        else if (n === '&' || n === '|' || n === '^' || n === '/' || n === ',') continue;
        else buf += n;
    }
    push();
    return out;
}

/** Alternating-font macros (.BR, .IR, ...): arguments take the fonts in turn. */
function alternate(macro: string, args: string[]): Inline {
    const fontsOf = macro.split('').map((c) => (c === 'B' ? 'strong' : c === 'I' ? 'em' : null));
    const out: InlineNode[] = [];
    args.forEach((a, i) => {
        const k = fontsOf[i % fontsOf.length];
        const body = fonts(a);
        out.push(k ? { k, c: body } : { k: 'text', v: '' }, ...(k ? [] : body));
    });
    return out.filter((n) => !(n.k === 'text' && n.v === ''));
}

const ONE_FONT: Record<string, 'strong' | 'em' | null> = { B: 'strong', I: 'em', SM: null, SB: 'strong' };

export function parseMan(source: string): Doc {
    // BSD mdoc pages (.Dd/.Sh/.Nm) use another macro set.
    if (/^\.Dd\b/m.test(source)) return parseMdoc(source);
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const out: Block[] = [];
    let para: Inline = [];
    let literal: string[] | null = null;
    let dl: { term: Inline; def: Block[] }[] | null = null;
    let item: { term: Inline; def: Block[] } | null = null;
    let awaitTerm = false;
    let title = '';

    const target = (b: Block) => (item ? item.def.push(b) : out.push(b));
    const flushPara = () => {
        if (para.length) target({ k: 'para', c: para });
        para = [];
    };
    const endDl = () => {
        flushPara();
        if (dl) out.push({ k: 'dl', items: dl });
        dl = null;
        item = null;
    };
    const addInline = (c: Inline) => {
        if (awaitTerm && item) {
            item.term = c;
            awaitTerm = false;
            return;
        }
        if (para.length) para.push(text(' '));
        para.push(...c);
    };
    const newItem = (term: Inline) => {
        flushPara();
        dl ??= [];
        item = { term, def: [] };
        dl.push(item);
    };

    for (let idx = 0; idx < lines.length; idx++) {
        const raw = lines[idx];
        if (/^\.?\\"|^'\\"|^\.\s*\\"/.test(raw)) continue;
        const line = raw.replace(/\\".*$/, '').replace(/\\#.*$/, '');
        if (literal) {
            if (/^\.(fi|EE)\b/.test(line)) {
                const block: Block = { k: 'code', text: literal.join('\n') };
                literal = null;
                target(block);
            } else if (!/^\.(ft|ps|sp|br)\b/.test(line)) {
                literal.push(inlineText(fonts(line.startsWith('.') ? line.replace(/^\.\w+\s*/, '') : line)));
            }
            continue;
        }
        const m = /^[.'](\\?\w+)\s*(.*)$/.exec(line);
        if (!m) {
            if (!line.trim()) {
                if (!awaitTerm) flushPara();
                continue;
            }
            addInline(fonts(line.trim()));
            continue;
        }
        const macro = m[1];
        const args = macroArgs(m[2]);
        switch (macro) {
            case 'TH':
                title = [args[0], args[1] ? `(${args[1]})` : ''].join('');
                if (title) {
                    endDl();
                    out.push({ k: 'title', c: [text(title)] });
                }
                break;
            case 'SH':
            case 'SS':
                endDl();
                out.push({ k: 'heading', level: macro === 'SH' ? 1 : 2, c: fonts(args.join(' ') || (lines[++idx] ?? '').trim()) });
                break;
            case 'PP':
            case 'P':
            case 'LP':
                endDl();
                break;
            case 'sp':
            case 'br':
            case 'bp':
                if (macro === 'br') para.push({ k: 'br' });
                else flushPara();
                break;
            case 'TP':
            case 'TQ':
                flushPara();
                awaitTerm = true;
                newItem([]);
                break;
            case 'IP':
                newItem(args[0] ? fonts(args[0]) : []);
                break;
            case 'HP':
                flushPara();
                break;
            case 'nf':
            case 'EX':
                flushPara();
                literal = [];
                break;
            case 'B':
            case 'I':
            case 'SM':
            case 'SB': {
                const k = ONE_FONT[macro];
                const body = fonts(args.length ? args.join(' ') : (lines[++idx] ?? '').trim());
                addInline(k ? [{ k, c: body }] : body);
                break;
            }
            case 'BR':
            case 'RB':
            case 'IR':
            case 'RI':
            case 'BI':
            case 'IB':
                addInline(alternate(macro, args));
                break;
            default:
                break;
        }
    }
    if (literal) target({ k: 'code', text: literal.join('\n') });
    endDl();
    return { blocks: out };
}
