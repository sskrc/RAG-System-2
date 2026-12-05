import { linkNode, scanInline, URL_RULE, type InlineRule } from './inline';
import { text, type Block, type Inline, type ListItem } from './types';

// A light Markdown reader for the text of a canvas card: headings, lists,
// quotes, fenced code, emphasis, code, links and [[wiki links]].

const RULES: InlineRule[] = [
    { re: /`([^`\n]+)`/g, make: (m) => ({ k: 'code', c: [text(m[1])] }) },
    { re: /\*\*(.+?)\*\*|__(.+?)__/g, make: (m, rec) => ({ k: 'strong', c: rec(m[1] ?? m[2]) }) },
    { re: /(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])|(?<![\w_])_(?!\s)(.+?)(?<!\s)_(?![\w_])/g, make: (m, rec) => ({ k: 'em', c: rec(m[1] ?? m[2]) }) },
    { re: /~~(.+?)~~/g, make: (m, rec) => ({ k: 'del', c: rec(m[1]) }) },
    { re: /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, make: (m) => ({ k: 'em', c: [text(m[2] ?? m[1])] }) },
    { re: /!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, make: (m, rec) => (m[0].startsWith('!') ? { k: 'em', c: [text(m[1] || m[2])] } : linkNode(m[2], rec(m[1]))) },
    URL_RULE,
];

const inl = (s: string): Inline => scanInline(s, RULES);

export function markdownBlocks(source: string): Block[] {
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
        const t = line.trim();
        let m: RegExpExecArray | null;
        if (!t) {
            flush();
            i++;
        } else if ((m = /^(`{3,}|~{3,})\s*(\S*)/.exec(t))) {
            flush();
            const body: string[] = [];
            i++;
            while (i < lines.length && !lines[i].trim().startsWith(m[1])) body.push(lines[i++]);
            i++;
            out.push({ k: 'code', text: body.join('\n'), lang: m[2] || undefined });
        } else if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(t))) {
            flush();
            out.push({ k: 'heading', level: m[1].length, c: inl(m[2]) });
            i++;
        } else if (/^([-*_])(\s*\1){2,}$/.test(t)) {
            flush();
            out.push({ k: 'hr' });
            i++;
        } else if (t.startsWith('>')) {
            flush();
            const body: string[] = [];
            while (i < lines.length && lines[i].trim().startsWith('>')) body.push(lines[i++].trim().replace(/^>\s?/, ''));
            out.push({ k: 'quote', c: markdownBlocks(body.join('\n')) });
        } else if (/^([-*+]|\d+[.)])\s+/.test(t)) {
            flush();
            const ordered = /^\d/.test(t);
            const items: ListItem[] = [];
            while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
                const body = lines[i].trim().replace(/^([-*+]|\d+[.)])\s+/, '');
                const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
                items.push({ blocks: [{ k: 'para', c: inl(task ? task[2] : body) }], mark: task ? (task[1] === ' ' ? 'todo' : 'done') : undefined });
                i++;
            }
            out.push({ k: 'list', ordered, items });
        } else {
            para.push(t);
            i++;
        }
    }
    flush();
    return out;
}
