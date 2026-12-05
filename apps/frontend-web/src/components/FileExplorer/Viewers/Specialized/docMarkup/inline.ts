import { text, type Inline, type InlineNode } from './types';

// A small scanner shared by the inline parts of the converters: each rule is
// a global regular expression and a builder; the earliest match wins.

export interface InlineRule {
    re: RegExp;
    make: (m: RegExpExecArray, rec: (s: string) => Inline) => InlineNode | InlineNode[] | null;
}

/** Links a document may carry: web, mail and in-page anchors. Anything else is shown as text. */
export function safeHref(href: string): string | null {
    const h = href.trim();
    return /^(?:https?:\/\/|mailto:|#)/i.test(h) ? h : null;
}

export function scanInline(source: string, rules: InlineRule[], depth = 0): Inline {
    const out: InlineNode[] = [];
    const rec = (s: string): Inline => (depth > 6 ? [text(s)] : scanInline(s, rules, depth + 1));
    let pos = 0;
    const flush = (to: number) => {
        if (to > pos) out.push(text(source.slice(pos, to)));
    };
    while (pos < source.length) {
        let best: { m: RegExpExecArray; rule: InlineRule } | null = null;
        for (const rule of rules) {
            rule.re.lastIndex = pos;
            const m = rule.re.exec(source);
            if (m && m[0].length > 0 && (!best || m.index < best.m.index)) best = { m, rule };
        }
        if (!best) break;
        const made = best.rule.make(best.m, rec);
        if (!made) {
            // The rule declined: skip its first character and look again.
            flush(best.m.index + 1);
            pos = best.m.index + 1;
            continue;
        }
        flush(best.m.index);
        if (Array.isArray(made)) out.push(...made);
        else out.push(made);
        pos = best.m.index + best.m[0].length;
    }
    flush(source.length);
    return out;
}

/** A bare web address in running text. */
export const URL_RULE: InlineRule = {
    re: /https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g,
    make: (m) => ({ k: 'link', href: m[0], c: [text(m[0])] }),
};

export const linkNode = (href: string, c: Inline): InlineNode => {
    const safe = safeHref(href);
    return safe ? { k: 'link', href: safe, c } : { k: 'em', c };
};

/** Lines joined into one run of text, a line break kept as a space. */
export const joinLines = (lines: string[]): string => lines.map((l) => l.trim()).join(' ');

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', deg: '°', times: '×', euro: '€', ouml: 'ö', auml: 'ä', uuml: 'ü', Ouml: 'Ö', Auml: 'Ä', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', aacute: 'á', ccedil: 'ç', ntilde: 'ñ' };

/** `&amp;`, `&#233;` and a few dozen named entities, for markups that allow them in text. */
export const ENTITY_RULE: InlineRule = {
    re: /&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]{2,8});/g,
    make: (m) => {
        const body = m[1];
        if (body[0] === '#') {
            const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
            return code > 0 && code <= 0x10ffff ? text(String.fromCodePoint(code)) : null;
        }
        return body in NAMED_ENTITIES ? text(NAMED_ENTITIES[body]) : null;
    },
};
