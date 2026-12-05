import { firstKid, kids, kidsNamed, parseXml, textOf } from './xml';

// Bibliographies: BibTeX / BibLaTeX (.bib), RIS, EndNote refer (.enw),
// PubMed MEDLINE (.nbib) and CSL (.csl: CSL-JSON items, or a style's
// description). Every format becomes the same entry shape; the fields that
// did not map to a named one are kept by their own tag.

export interface BibEntry {
    id: string;
    type: string;
    authors: string[];
    year: string;
    title: string;
    venue: string;
    doi: string;
    url: string;
    abstract: string;
    /** Everything else as [field key, value], in file order. */
    fields: [string, string][];
}

export interface BibData {
    entries: BibEntry[];
    /** A CSL style file: what it says about itself. */
    style?: [string, string][];
}

const MAX_ENTRIES = 20000;

const emptyEntry = (id = '', type = 'misc'): BibEntry => ({ id, type, authors: [], year: '', title: '', venue: '', doi: '', url: '', abstract: '', fields: [] });
const yearOf = (s: string): string => /\b(1[5-9]\d\d|20\d\d|21\d\d)\b/.exec(s)?.[1] ?? '';
const cleanDoi = (s: string): string => s.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '');

// ------------------------------------------------------------------ LaTeX

const ACCENTS: Record<string, string> = { '"': '̈', "'": '́', '`': '̀', '^': '̂', '~': '̃', '=': '̄', '.': '̇', u: '̆', v: '̌', H: '̋', c: '̧', k: '̨', r: '̊' };
const LETTERS: Record<string, string> = { ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ', dh: 'ð', DH: 'Ð', th: 'þ', TH: 'Þ' };

/** LaTeX in a BibTeX value as plain text: accents, the usual escapes, braces removed. */
function latex(src: string): string {
    let s = src;
    // `\"o`, `\"{o}`, `{\"o}`, `\'{\i}`.
    s = s.replace(/\\(["'`^~=.])\s*(?:\{\s*\\?([A-Za-z])\s*\}|\\?([A-Za-z]))/g, (_, a: string, l1?: string, l2?: string) => `${l1 ?? l2}${ACCENTS[a]}`);
    s = s.replace(/\\([uvHckr])(?:\s*\{\s*([A-Za-z])\s*\}|\s+([A-Za-z]))/g, (_, a: string, l1?: string, l2?: string) => `${l1 ?? l2}${ACCENTS[a]}`);
    s = s.replace(/\\(ss|ae|AE|oe|OE|aa|AA|dh|DH|th|TH|o|O|l|L|i|j)(?![A-Za-z])\s?/g, (_, k: string) => LETTERS[k]);
    s = s.replace(/\\([&%_$#{}])/g, '$1').replace(/---/g, '—').replace(/--/g, '–').replace(/~/g, ' ');
    // Formatting commands keep their argument: \emph{x}, \textit{x}, \url{x}.
    s = s.replace(/\\(?:emph|textit|textbf|textsc|texttt|textrm|textsf|mathrm|mathbf|mathit|url|href|bibinfo)\*?\s*\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\[A-Za-z]+\*?\s*/g, '').replace(/[{}]/g, '');
    return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

const MONTHS: Record<string, string> = { jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June', jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December' };

/** One name as "First Last" from "Last, First". */
function personName(raw: string): string {
    const s = raw.trim();
    const comma = s.split(/\s*,\s*/);
    return comma.length >= 2 ? `${comma.slice(1).join(' ')} ${comma[0]}`.trim() : s;
}

// ----------------------------------------------------------------- BibTeX

function skipBalanced(s: string, i: number, open: string, close: string): number {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
        if (s[j] === '\\') j++;
        else if (s[j] === open) depth++;
        else if (s[j] === close && --depth === 0) return j + 1;
    }
    return s.length;
}

function readValue(s: string, from: number, macros: Map<string, string>): { value: string; end: number } {
    let i = from;
    const parts: string[] = [];
    for (;;) {
        while (/\s/.test(s[i] ?? '')) i++;
        const c = s[i];
        if (c === '{') {
            const end = skipBalanced(s, i, '{', '}');
            parts.push(s.slice(i + 1, end - 1));
            i = end;
        } else if (c === '"') {
            let j = i + 1;
            let depth = 0;
            while (j < s.length && !(s[j] === '"' && depth === 0)) {
                if (s[j] === '\\') j++;
                else if (s[j] === '{') depth++;
                else if (s[j] === '}') depth--;
                j++;
            }
            parts.push(s.slice(i + 1, j));
            i = j + 1;
        } else {
            const m = /^[\w:.+/-]+/.exec(s.slice(i, i + 80));
            if (!m) break;
            const word = m[0];
            parts.push(/^\d+$/.test(word) ? word : (macros.get(word.toLowerCase()) ?? MONTHS[word.toLowerCase()] ?? word));
            i += word.length;
        }
        while (/\s/.test(s[i] ?? '')) i++;
        if (s[i] === '#') i++;
        else break;
    }
    return { value: parts.join(''), end: i };
}

function parseBibtex(source: string): BibData {
    const entries: BibEntry[] = [];
    const macros = new Map<string, string>();
    const s = source.replace(/\r\n?/g, '\n');
    let i = 0;
    while (i < s.length && entries.length < MAX_ENTRIES) {
        const at = s.indexOf('@', i);
        if (at < 0) break;
        const head = /^@\s*(\w+)\s*([{(])/.exec(s.slice(at, at + 60));
        if (!head) {
            i = at + 1;
            continue;
        }
        const type = head[1].toLowerCase();
        const open = head[2];
        const bodyStart = at + head[0].length;
        const close = open === '{' ? '}' : ')';
        if (type === 'comment' || type === 'preamble') {
            i = skipBalanced(s, bodyStart - 1, open, close);
            continue;
        }
        if (type === 'string') {
            const m = /^\s*([\w:.-]+)\s*=/.exec(s.slice(bodyStart, bodyStart + 120));
            if (m) {
                const v = readValue(s, bodyStart + m[0].length, macros);
                macros.set(m[1].toLowerCase(), v.value);
            }
            i = skipBalanced(s, bodyStart - 1, open, close);
            continue;
        }
        const end = skipBalanced(s, bodyStart - 1, open, close);
        const keyEnd = s.indexOf(',', bodyStart);
        const e = emptyEntry(keyEnd > 0 && keyEnd < end ? s.slice(bodyStart, keyEnd).trim() : s.slice(bodyStart, end - 1).trim(), type);
        const raw = new Map<string, string>();
        let j = keyEnd > 0 && keyEnd < end ? keyEnd + 1 : end;
        while (j < end - 1) {
            const fm = /^[\s,]*([\w:-]+)\s*=/.exec(s.slice(j, Math.min(end, j + 100)));
            if (!fm) break;
            const v = readValue(s, j + fm[0].length, macros);
            raw.set(fm[1].toLowerCase(), v.value);
            j = Math.max(v.end, j + fm[0].length);
        }
        const get = (...keys: string[]) => keys.map((k) => raw.get(k)).find((v) => v) ?? '';
        e.authors = (get('author') || get('editor')).split(/\s+and\s+/i).map((a) => personName(latex(a))).filter(Boolean);
        e.title = latex(get('title'));
        e.year = yearOf(get('year', 'date')) || yearOf(latex(get('year', 'date')));
        e.venue = latex(get('journal', 'journaltitle', 'booktitle', 'publisher', 'school', 'institution', 'howpublished'));
        e.doi = cleanDoi(latex(get('doi')));
        e.url = latex(get('url'));
        e.abstract = latex(get('abstract'));
        const used = new Set(['author', 'title', 'year', 'journal', 'journaltitle', 'booktitle', 'doi', 'url', 'abstract']);
        if (!raw.has('author')) used.add('editor');
        for (const [k, v] of raw) {
            const clean = latex(v);
            if (!used.has(k) && clean && !(k === 'date' && e.year) && !(k === 'publisher' && clean === e.venue)) e.fields.push([k, clean]);
        }
        entries.push(e);
        i = end;
    }
    if (!entries.length) throw new Error('empty');
    return { entries };
}

// -------------------------------------------------- tagged-line formats

const RIS_TYPES: Record<string, string> = { JOUR: 'article', BOOK: 'book', CHAP: 'chapter', CONF: 'conference', CPAPER: 'conference', THES: 'thesis', RPRT: 'report', GEN: 'misc', ELEC: 'webpage', MGZN: 'magazine', NEWS: 'newspaper', PAT: 'patent', DATA: 'dataset', COMP: 'software' };
const RIS_FIELDS: Record<string, string> = { VL: 'volume', IS: 'issue', SP: 'startpage', EP: 'endpage', PB: 'publisher', SN: 'issn', KW: 'keywords', A2: 'editor', ED: 'editor', N1: 'note', LA: 'language', CY: 'address', ET: 'edition', AN: 'accession', DB: 'database' };

function parseRis(source: string): BibData {
    const entries: BibEntry[] = [];
    let cur: BibEntry | null = null;
    let last = '';
    const kw: string[] = [];
    const set = (e: BibEntry, tag: string, v: string) => {
        if (tag === 'TY') e.type = RIS_TYPES[v] ?? v.toLowerCase();
        else if (tag === 'AU' || tag === 'A1') e.authors.push(personName(v));
        else if (tag === 'TI' || tag === 'T1') e.title ||= v;
        else if (tag === 'T2' || tag === 'JO' || tag === 'JF' || tag === 'BT' || tag === 'JA' || tag === 'J2') e.venue ||= v;
        else if (tag === 'PY' || tag === 'Y1' || tag === 'DA') e.year ||= yearOf(v);
        else if (tag === 'DO') e.doi = cleanDoi(v);
        else if (tag === 'UR' || tag === 'L1' || tag === 'L2') e.url ||= v;
        else if (tag === 'AB' || tag === 'N2') e.abstract ||= v;
        else if (tag === 'ID') e.id = v;
        else if (tag === 'KW') kw.push(v);
        else if (RIS_FIELDS[tag]) e.fields.push([RIS_FIELDS[tag], v]);
    };
    const finish = () => {
        if (cur) {
            if (kw.length) cur.fields.push(['keywords', kw.join('; ')]);
            const pages = cur.fields.filter(([k]) => k === 'startpage' || k === 'endpage').map(([, v]) => v);
            if (pages.length) cur.fields = [...cur.fields.filter(([k]) => k !== 'startpage' && k !== 'endpage'), ['pages', pages.join('–')]];
            entries.push(cur);
        }
        cur = null;
        kw.length = 0;
    };
    for (const line of source.split(/\r?\n/)) {
        const m = /^([A-Z][A-Z0-9]) {2}-\s?(.*)$/.exec(line);
        if (!m) {
            if (cur && line.trim() && last === 'AB') cur.abstract += ` ${line.trim()}`;
            continue;
        }
        last = m[1];
        if (m[1] === 'TY') {
            finish();
            cur = emptyEntry('', 'misc');
        }
        if (m[1] === 'ER') finish();
        else if (cur) set(cur, m[1], m[2].trim());
        if (entries.length >= MAX_ENTRIES) break;
    }
    finish();
    if (!entries.length) throw new Error('empty');
    entries.forEach((e, i) => (e.id ||= String(i + 1)));
    return { entries };
}

const ENW_FIELDS: Record<string, string> = { V: 'volume', N: 'issue', P: 'pages', I: 'publisher', K: 'keywords', C: 'address', '@': 'isbn', L: 'label', Z: 'note', S: 'series', E: 'editor', '7': 'edition', G: 'language' };

function parseEndnoteRefer(source: string): BibData {
    const entries: BibEntry[] = [];
    for (const rec of source.split(/\r?\n\s*\r?\n/)) {
        if (!/^%/m.test(rec)) continue;
        const e = emptyEntry('', 'misc');
        let last = '';
        for (const line of rec.split(/\r?\n/)) {
            const m = /^%(.) (.*)$/.exec(line);
            if (!m) {
                if (line.trim() && last === 'X') e.abstract += ` ${line.trim()}`;
                continue;
            }
            last = m[1];
            const v = m[2].trim();
            if (m[1] === '0') e.type = v.toLowerCase().replace(/\s+/g, '-').replace('journal-article', 'article').replace('conference-paper', 'conference').replace('book-section', 'chapter');
            else if (m[1] === 'A') e.authors.push(personName(v));
            else if (m[1] === 'T') e.title ||= v;
            else if (m[1] === 'D') e.year ||= yearOf(v);
            else if (m[1] === 'J' || m[1] === 'B') e.venue ||= v;
            else if (m[1] === 'R') e.doi = cleanDoi(v);
            else if (m[1] === 'U') e.url ||= v;
            else if (m[1] === 'X') e.abstract ||= v;
            else if (m[1] === 'F') e.id = v;
            else if (ENW_FIELDS[m[1]]) e.fields.push([ENW_FIELDS[m[1]], v]);
        }
        entries.push(e);
        if (entries.length >= MAX_ENTRIES) break;
    }
    if (!entries.length) throw new Error('empty');
    entries.forEach((e, i) => (e.id ||= String(i + 1)));
    return { entries };
}

function parseNbib(source: string): BibData {
    const entries: BibEntry[] = [];
    const text = source.replace(/\r\n?/g, '\n');
    for (const rec of text.split(/\n\s*\n/)) {
        if (!/^[A-Z]{2,4}\s*- /m.test(rec)) continue;
        const rows: [string, string][] = [];
        for (const line of rec.split('\n')) {
            const m = /^([A-Z]{2,4})\s*- (.*)$/.exec(line);
            if (m) rows.push([m[1], m[2].trim()]);
            else if (/^\s{4,}\S/.test(line) && rows.length) rows[rows.length - 1][1] += ` ${line.trim()}`;
        }
        const e = emptyEntry('', 'article');
        const kw: string[] = [];
        const fau: string[] = [];
        const au: string[] = [];
        for (const [tag, v] of rows) {
            if (tag === 'PMID') e.id = v;
            else if (tag === 'TI') e.title ||= v;
            else if (tag === 'AB') e.abstract ||= v;
            else if (tag === 'FAU') fau.push(personName(v));
            else if (tag === 'AU') au.push(v);
            else if (tag === 'DP') e.year ||= yearOf(v);
            else if (tag === 'JT') e.venue = v;
            else if (tag === 'TA' && !e.venue) e.venue = v;
            else if (tag === 'AID' && /\[doi\]/.test(v)) e.doi = cleanDoi(v.replace(/\s*\[doi\]/, ''));
            else if (tag === 'MH') kw.push(v.replace(/\*/g, ''));
            else if (tag === 'VI') e.fields.push(['volume', v]);
            else if (tag === 'IP') e.fields.push(['issue', v]);
            else if (tag === 'PG') e.fields.push(['pages', v]);
            else if (tag === 'LA') e.fields.push(['language', v]);
            else if (tag === 'PT' && e.type === 'article' && !/journal article/i.test(v)) e.type = v.toLowerCase();
            else if (tag === 'IS') e.fields.push(['issn', v.replace(/\s*\(.*\)$/, '')]);
        }
        e.authors = fau.length ? fau : au;
        if (kw.length) e.fields.push(['keywords', kw.join('; ')]);
        if (e.id) e.url = `https://pubmed.ncbi.nlm.nih.gov/${e.id}/`;
        entries.push(e);
        if (entries.length >= MAX_ENTRIES) break;
    }
    if (!entries.length) throw new Error('empty');
    entries.forEach((e, i) => (e.id ||= String(i + 1)));
    return { entries };
}

// -------------------------------------------------------------------- CSL

interface CslName { family?: string; given?: string; literal?: string }

function cslEntries(items: unknown[]): BibEntry[] {
    return items.slice(0, MAX_ENTRIES).map((raw, i) => {
        const it = (raw ?? {}) as Record<string, unknown>;
        const str = (k: string) => (typeof it[k] === 'string' ? (it[k] as string) : typeof it[k] === 'number' ? String(it[k]) : '');
        const e = emptyEntry(str('id') || str('citation-key') || String(i + 1), str('type') || 'misc');
        const names = (k: string) => (Array.isArray(it[k]) ? (it[k] as CslName[]).map((n) => n.literal ?? `${n.given ?? ''} ${n.family ?? ''}`.trim()).filter(Boolean) : []);
        e.authors = names('author');
        e.title = str('title');
        const issued = it.issued as { 'date-parts'?: unknown[][]; raw?: string } | undefined;
        e.year = String(issued?.['date-parts']?.[0]?.[0] ?? '') || yearOf(issued?.raw ?? '');
        e.venue = str('container-title') || str('publisher');
        e.doi = cleanDoi(str('DOI'));
        e.url = str('URL');
        e.abstract = str('abstract');
        for (const [k, name] of [['volume', 'volume'], ['issue', 'issue'], ['page', 'pages'], ['publisher', 'publisher'], ['ISSN', 'issn'], ['ISBN', 'isbn']] as const) {
            if (str(k) && !(k === 'publisher' && e.venue === str(k))) e.fields.push([name, str(k)]);
        }
        const ed = names('editor');
        if (ed.length) e.fields.push(['editor', ed.join(', ')]);
        return e;
    });
}

/** A .csl file is a citation style (XML) or, from some tools, CSL-JSON items. */
function parseCsl(source: string): BibData {
    const s = source.trimStart();
    if (s.startsWith('[') || s.startsWith('{')) {
        const json: unknown = JSON.parse(s);
        const items = Array.isArray(json) ? json : Array.isArray((json as { items?: unknown[] }).items) ? (json as { items: unknown[] }).items : [json];
        return { entries: cslEntries(items) };
    }
    const root = parseXml(s).documentElement;
    const info = firstKid(root, 'info');
    const rows: [string, string][] = [];
    if (info) {
        for (const c of kids(info)) {
            const n = c.localName;
            if (n === 'title' || n === 'id' || n === 'updated' || n === 'rights' || n === 'summary' || n === 'title-short' || n === 'published') rows.push([n, textOf(c)]);
            else if (n === 'link') rows.push([`link ${c.getAttribute('rel') ?? ''}`.trim(), c.getAttribute('href') ?? '']);
            else if (n === 'category') rows.push([`category ${c.getAttribute('citation-format') ? 'citation-format' : 'field'}`, c.getAttribute('citation-format') ?? c.getAttribute('field') ?? '']);
            else if (n === 'author' || n === 'contributor') rows.push([n, textOf(firstKid(c, 'name'))]);
        }
    }
    rows.push(['class', root.getAttribute('class') ?? '']);
    rows.push(['version', root.getAttribute('version') ?? '']);
    rows.push(['macros', String(kidsNamed(root, 'macro').length)]);
    return { entries: [], style: rows.filter(([, v]) => v) };
}

export function parseBibliography(bytes: Uint8Array, filename: string): { data: BibData; text: string } {
    const text = new TextDecoder('utf-8').decode(bytes);
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    const data = ext === 'bib' ? parseBibtex(text) : ext === 'ris' ? parseRis(text) : ext === 'enw' ? parseEndnoteRefer(text) : ext === 'nbib' ? parseNbib(text) : parseCsl(text);
    return { data, text };
}
