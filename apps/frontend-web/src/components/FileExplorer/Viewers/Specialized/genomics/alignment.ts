// Multiple sequence alignments (Clustal, Stockholm, GCG MSF, MAF, NEXUS
// matrices) and the NEXUS container itself (TREES and DATA blocks). Every
// reader gives the same rows-of-equal-length shape; conservation is computed
// per column here.

import { parseNewick, TreeError, type ParsedTree } from './tree';

interface AlignedSeq {
    name: string;
    seq: string;
    /** MAF: 0-based start in the source sequence, and the strand. */
    start?: number;
    strand?: string;
    srcSize?: number;
}

export interface Alignment {
    /** A block's title (a Stockholm family, a MAF block score). */
    title: string;
    seqs: AlignedSeq[];
    length: number;
    protein: boolean;
    /** Annotation rows: Clustal's consensus line, Stockholm's `#=GC` lines. */
    annotations: [string, string][];
    /** Free-text header facts (`#=GF` lines, MAF score). */
    info: [string, string][];
}

export interface AlignmentFile {
    format: 'clustal' | 'stockholm' | 'msf' | 'maf' | 'nexus';
    alignments: Alignment[];
    truncated: boolean;
}

export class AlignmentError extends Error {
    constructor(readonly code: 'EMPTY' | 'NOT_ALIGNMENT' | 'MAF_MUTATION') { super(code); }
}

const MAX_ALIGN_ROWS = 20_000;
const MAX_ALIGN_BLOCKS = 5_000;

const isGapChar = (c: string) => c === '-' || c === '.' || c === '~' || c === '?';

const isProtein = (seqs: AlignedSeq[]): boolean => {
    let nuc = 0;
    let total = 0;
    for (const s of seqs) {
        const lim = Math.min(s.seq.length, 4000);
        for (let i = 0; i < lim; i++) {
            const c = s.seq.charCodeAt(i) | 32;
            if (c === 45 || c === 46 || c === 42 || c === 63 || c === 126) continue;
            total++;
            // a c g t u n
            if (c === 97 || c === 99 || c === 103 || c === 116 || c === 117 || c === 110) nuc++;
        }
    }
    return total > 0 && nuc / total < 0.9;
};

/** Pad the rows to one length and wrap them. */
const make = (title: string, seqs: AlignedSeq[], annotations: [string, string][] = [], info: [string, string][] = []): Alignment => {
    let length = 0;
    for (const s of seqs) length = Math.max(length, s.seq.length);
    for (const s of seqs) if (s.seq.length < length) s.seq += '-'.repeat(length - s.seq.length);
    return { title, seqs, length, protein: isProtein(seqs), annotations: annotations.map(([k, v]) => [k, v.length < length ? v + ' '.repeat(length - v.length) : v]), info };
};

/** Rows keyed by name, in first-seen order, with the text of each appended. */
class Rows {
    names: string[] = [];
    map = new Map<string, string[]>();
    add(name: string, text: string) {
        let parts = this.map.get(name);
        if (!parts) {
            if (this.names.length >= MAX_ALIGN_ROWS) return;
            this.map.set(name, (parts = []));
            this.names.push(name);
        }
        parts.push(text);
    }
    seqs(): AlignedSeq[] { return this.names.map(name => ({ name, seq: (this.map.get(name) as string[]).join('') })); }
}

const linesOf = (text: string, truncated: boolean): string[] => {
    const all = text.split('\n').map(l => l.replace(/\r$/, ''));
    if (truncated && all.length > 1) all.pop();
    return all;
};

export function parseClustal(text: string, truncated: boolean): AlignmentFile {
    const ls = linesOf(text, truncated);
    let i = 0;
    while (i < ls.length && !ls[i].trim()) i++;
    if (i >= ls.length || !/^(CLUSTAL|MUSCLE|MSAPROBS|PROBCONS|KALIGN|T-COFFEE|MAFFT)/i.test(ls[i])) throw new AlignmentError('NOT_ALIGNMENT');
    const title = ls[i].trim();
    const rows = new Rows();
    const cons: string[] = [];
    for (i++; i < ls.length; i++) {
        const l = ls[i];
        if (!l.trim()) continue;
        if (/^\s/.test(l)) {
            // The conservation line sits under the block, indented to the sequence column.
            if (/^[\s*:.]+$/.test(l)) cons.push(l);
            continue;
        }
        const m = /^(\S+)\s+(\S+)(?:\s+\d+)?\s*$/.exec(l);
        if (m) rows.add(m[1], m[2]);
    }
    const seqs = rows.seqs();
    if (!seqs.length) throw new AlignmentError('EMPTY');
    // Conservation lines are indented by the name column; keep the part under the sequences.
    const annotations: [string, string][] = [];
    if (cons.length) {
        const nameCol = (() => {
            const first = ls.find(l => l && !/^\s/.test(l) && /^\S+\s+\S+/.test(l));
            const m = first ? /^(\S+\s+)/.exec(first) : null;
            return m ? m[1].length : 0;
        })();
        annotations.push(['consensus', cons.map(c => c.slice(nameCol)).join('')]);
    }
    return { format: 'clustal', alignments: [make(title, seqs, annotations)], truncated };
}

export function parseStockholm(text: string, truncated: boolean): AlignmentFile {
    const ls = linesOf(text, truncated);
    const out: Alignment[] = [];
    let rows = new Rows();
    let gc = new Map<string, string[]>();
    let gf: [string, string][] = [];
    let any = false;
    const flush = () => {
        const seqs = rows.seqs();
        if (seqs.length) {
            const title = gf.find(([k]) => k === 'ID')?.[1] ?? gf.find(([k]) => k === 'DE')?.[1] ?? `#${out.length + 1}`;
            out.push(make(title, seqs, [...gc].map(([k, v]) => [k, v.join('')] as [string, string]), gf));
        }
        rows = new Rows(); gc = new Map(); gf = [];
    };
    for (const l of ls) {
        if (!l.trim()) continue;
        if (l.startsWith('# STOCKHOLM')) { if (any) flush(); any = true; continue; }
        if (l.startsWith('//')) { flush(); continue; }
        if (l.startsWith('#=GF')) { const m = /^#=GF\s+(\S+)\s+(.*)$/.exec(l); if (m) gf.push([m[1], m[2]]); continue; }
        if (l.startsWith('#=GC')) {
            const m = /^#=GC\s+(\S+)\s+(\S+)/.exec(l);
            if (m) { const a = gc.get(m[1]); if (a) a.push(m[2]); else gc.set(m[1], [m[2]]); }
            continue;
        }
        if (l[0] === '#') continue;
        const m = /^(\S+)\s+(\S+)\s*$/.exec(l);
        if (m) rows.add(m[1], m[2]);
        if (out.length >= MAX_ALIGN_BLOCKS) break;
    }
    flush();
    if (!any) throw new AlignmentError('NOT_ALIGNMENT');
    if (!out.length) throw new AlignmentError('EMPTY');
    return { format: 'stockholm', alignments: out, truncated };
}

export function parseMsf(text: string, truncated: boolean): AlignmentFile {
    const ls = linesOf(text, truncated);
    const slash = ls.findIndex(l => /^\s*\/\/\s*$/.test(l));
    if (slash < 0 || !ls.slice(0, slash).some(l => /\bMSF:|\bName:/i.test(l))) throw new AlignmentError('NOT_ALIGNMENT');
    const names = new Set<string>();
    const info: [string, string][] = [];
    for (const l of ls.slice(0, slash)) {
        const m = /Name:\s*(\S+)/.exec(l);
        if (m) names.add(m[1]);
        else if (/MSF:/.test(l) && !info.length) info.push(['header', l.trim()]);
    }
    const rows = new Rows();
    for (const l of ls.slice(slash + 1)) {
        if (!l.trim() || /^\s*\d/.test(l)) continue;
        const m = /^\s*(\S+)\s+(.+)$/.exec(l);
        if (!m || (names.size && !names.has(m[1]))) continue;
        rows.add(m[1], m[2].replace(/\s+/g, ''));
    }
    const seqs = rows.seqs();
    if (!seqs.length) throw new AlignmentError('EMPTY');
    return { format: 'msf', alignments: [make('MSF', seqs, [], info)], truncated };
}

/** `##maf` is a Multiple Alignment Format file; a `.maf` that is a table is the cancer Mutation Annotation Format. */
export const looksLikeMultipleAlignmentMaf = (head: Uint8Array): boolean =>
    head.length >= 5 && new TextDecoder().decode(head.subarray(0, Math.min(head.length, 64))).trimStart().startsWith('##maf');

export function parseMaf(text: string, truncated: boolean): AlignmentFile {
    const ls = linesOf(text, truncated);
    if (!ls.some(l => l.startsWith('##maf'))) throw new AlignmentError('MAF_MUTATION');
    const out: Alignment[] = [];
    let seqs: AlignedSeq[] = [];
    let info: [string, string][] = [];
    const flush = () => {
        if (seqs.length) out.push(make(`#${out.length + 1}`, seqs, [], info));
        seqs = []; info = [];
    };
    for (const l of ls) {
        if (l.startsWith('a')) {
            flush();
            if (out.length >= MAX_ALIGN_BLOCKS) break;
            for (const m of l.matchAll(/(\w+)=(\S+)/g)) info.push([m[1], m[2]]);
        } else if (l.startsWith('s')) {
            const f = l.split(/\s+/);
            if (f.length >= 7) seqs.push({ name: f[1], start: Number(f[2]), strand: f[4], srcSize: Number(f[5]), seq: f[6] });
        }
    }
    flush();
    if (!out.length) throw new AlignmentError('EMPTY');
    return { format: 'maf', alignments: out, truncated };
}

// ───────────────────────── NEXUS ─────────────────────────

interface NexusFile {
    trees: ParsedTree[];
    alignment: AlignmentFile | null;
    truncated: boolean;
}

const stripNexusComments = (s: string): string => {
    let out = '';
    let depth = 0;
    for (const ch of s) {
        if (ch === '[') depth++;
        else if (ch === ']') depth = Math.max(0, depth - 1);
        else if (!depth) out += ch;
    }
    return out;
};

/** Split on `;` outside quotes and comments. */
const commands = (body: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let quote = false;
    let depth = 0;
    for (const ch of body) {
        if (ch === "'" && !depth) quote = !quote;
        else if (!quote && ch === '[') depth++;
        else if (!quote && ch === ']') depth = Math.max(0, depth - 1);
        if (ch === ';' && !quote && !depth) { out.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out;
};

const unquote = (s: string) => (s.startsWith("'") && s.endsWith("'") ? s.slice(1, -1).replace(/''/g, "'") : s.replace(/_/g, ' '));

export function parseNexus(text: string, truncated: boolean): NexusFile {
    if (!/^\s*#NEXUS/i.test(text)) throw new AlignmentError('NOT_ALIGNMENT');
    const blockRe = /\bbegin\s+(\w+)\s*;([\s\S]*?)\bend(?:block)?\s*;/gi;
    const trees: ParsedTree[] = [];
    let alignment: AlignmentFile | null = null;
    for (const m of text.matchAll(blockRe)) {
        const kind = m[1].toLowerCase();
        const cmds = commands(m[2]);
        if (kind === 'trees') {
            const translate = new Map<string, string>();
            for (const c of cmds) {
                const t = c.trim();
                if (/^translate\b/i.test(t)) {
                    for (const pair of t.slice(9).split(',')) {
                        const p = pair.trim().match(/^(\S+)\s+([\s\S]+)$/);
                        if (p) translate.set(p[1], unquote(p[2].trim()));
                    }
                } else if (/^u?tree\b/i.test(t)) {
                    const mt = /^u?tree\s+\*?\s*('(?:[^']|'')*'|\S+?)\s*=\s*([\s\S]*)$/i.exec(t);
                    if (!mt) continue;
                    try {
                        const parsed = parseNewick(`${mt[2]};`);
                        for (const tree of parsed) {
                            tree.name = unquote(mt[1]);
                            if (translate.size) {
                                const st = [tree.root];
                                while (st.length) {
                                    const n = st.pop()!;
                                    if (!n.children.length && translate.has(n.name)) n.name = translate.get(n.name)!;
                                    st.push(...n.children);
                                }
                            }
                            trees.push(tree);
                        }
                    } catch (e) {
                        if (!(e instanceof TreeError)) throw e;
                    }
                }
            }
        } else if ((kind === 'data' || kind === 'characters') && !alignment) {
            const rows = new Rows();
            let gap = '-';
            for (const c of cmds) {
                const t = c.trim();
                if (/^format\b/i.test(t)) {
                    const g = /\bgap\s*=\s*(\S)/i.exec(t);
                    if (g) gap = g[1];
                } else if (/^matrix\b/i.test(t)) {
                    for (const line of stripNexusComments(t.slice(6)).split('\n')) {
                        const l = line.trim();
                        if (!l) continue;
                        const q = /^('(?:[^']|'')*')\s*(.*)$/.exec(l);
                        const nm = q ? [q[1], q[2]] : /^(\S+)\s*(.*)$/.exec(l)?.slice(1, 3);
                        if (nm) rows.add(unquote(nm[0]), (nm[1] ?? '').replace(/\s+/g, ''));
                    }
                }
            }
            const seqs = rows.seqs();
            if (seqs.length) {
                if (gap !== '-') for (const s of seqs) s.seq = s.seq.split(gap).join('-');
                alignment = { format: 'nexus', alignments: [make(m[1].toUpperCase(), seqs)], truncated };
            }
        }
    }
    if (!trees.length && !alignment) throw new AlignmentError('EMPTY');
    return { trees, alignment, truncated };
}

// ───────────────────────── Conservation ─────────────────────────

interface ColumnStats {
    /** Fraction of rows holding the most common residue (gaps count as non-matching). */
    identity: Float32Array;
    consensus: string;
}

export function columnStats(a: Alignment, maxRows = 2000): ColumnStats {
    const n = a.length;
    const identity = new Float32Array(n);
    const consensus: string[] = new Array(n);
    const rows = a.seqs.length > maxRows ? a.seqs.slice(0, maxRows) : a.seqs;
    const counts = new Uint16Array(128);
    for (let c = 0; c < n; c++) {
        counts.fill(0);
        let best = 0;
        let bestCh = 45;
        for (const r of rows) {
            const ch = r.seq.charCodeAt(c) & 127;
            if (isGapChar(String.fromCharCode(ch))) continue;
            const up = ch >= 97 && ch <= 122 ? ch - 32 : ch;
            const v = ++counts[up];
            if (v > best) { best = v; bestCh = up; }
        }
        identity[c] = rows.length ? best / rows.length : 0;
        consensus[c] = best * 2 >= rows.length ? String.fromCharCode(bestCh) : '-';
    }
    return { identity, consensus: consensus.join('') };
}
