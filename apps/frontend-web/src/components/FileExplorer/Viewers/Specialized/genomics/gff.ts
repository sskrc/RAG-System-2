// GFF3 / GFF2 / GTF: features grouped into the gene -> transcript -> exon
// tree a genome browser draws. GFF3 links by ID / Parent, GTF by gene_id and
// transcript_id. Coordinates are 0-based half-open here (GFF writes 1-based
// inclusive).

export interface Transcript {
    id: string;
    name: string;
    type: string;
    start: number;
    end: number;
    strand: string;
    exons: [number, number][];
    cds: [number, number][];
    utrs: [number, number][];
    attrs: Record<string, string>;
}

export interface Gene {
    id: string;
    name: string;
    type: string;
    seqid: string;
    source: string;
    start: number;
    end: number;
    strand: string;
    transcripts: Transcript[];
    attrs: Record<string, string>;
}

export interface GffFile {
    format: 'gff3' | 'gtf' | 'gff';
    version: string;
    genes: Map<string, Gene[]>;
    maxLen: Map<string, number>;
    total: number;
    lineCount: number;
    typeCounts: [string, number][];
    regions: Map<string, number>;
    truncated: boolean;
}

const MAX_GFF_LINES = 800_000;

interface Raw {
    seqid: string;
    source: string;
    type: string;
    start: number;
    end: number;
    strand: string;
    attrs: Record<string, string>;
}

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

function parseAttrs(text: string, gtf: boolean): Record<string, string> {
    const out: Record<string, string> = {};
    if (!text || text === '.') return out;
    if (gtf) {
        for (const m of text.matchAll(/([\w.-]+)\s+(?:"([^"]*)"|([^;\s]+))\s*;?/g)) {
            const k = m[1];
            const v = m[2] ?? m[3] ?? '';
            out[k] = k in out ? `${out[k]},${v}` : v;
        }
        return out;
    }
    for (const part of text.split(';')) {
        const eq = part.indexOf('=');
        if (eq > 0) out[part.slice(0, eq).trim()] = decode(part.slice(eq + 1).trim());
    }
    return out;
}

const EXON_TYPES = new Set(['exon', 'CDS', 'five_prime_UTR', 'three_prime_UTR', 'UTR', '5UTR', '3UTR', 'five_prime_utr', 'three_prime_utr', 'start_codon', 'stop_codon']);
const isGeneType = (t: string) => t === 'gene' || t.endsWith('_gene') || t === 'pseudogene' || t === 'gene_segment';
const isTranscriptType = (t: string) =>
    t === 'mRNA' || t === 'transcript' || t.endsWith('RNA') || t.endsWith('_RNA') || t.endsWith('_transcript') || t === 'pseudogenic_transcript' || t === 'primary_transcript';

const nameOf = (a: Record<string, string>, fallback: string) => a.Name ?? a.gene_name ?? a.transcript_name ?? a.ID ?? a.gene_id ?? a.transcript_id ?? fallback;

export class GffError extends Error {
    constructor(readonly code: 'EMPTY' | 'NOT_GFF') { super(code); }
}

export function parseGff(text: string, truncated: boolean, filename: string): GffFile {
    const rows: Raw[] = [];
    let version = '';
    let gtf = /\.gtf$/i.test(filename);
    let sawGff3Header = false;
    const regions = new Map<string, number>();
    let count = 0;
    const all = text.split('\n');
    if (truncated && all.length > 1) all.pop();
    let capped = false;
    for (const raw of all) {
        const line = raw.replace(/\r$/, '');
        if (!line) continue;
        if (line[0] === '#') {
            if (line.startsWith('##gff-version')) { version = line.slice(13).trim(); sawGff3Header = true; if (version.startsWith('3')) gtf = false; }
            else if (line.startsWith('##sequence-region')) {
                const p = line.split(/\s+/);
                if (p.length >= 4 && Number.isFinite(Number(p[3]))) regions.set(p[1], Number(p[3]));
            } else if (line === '##FASTA') break;
            continue;
        }
        const f = line.split('\t');
        if (f.length < 8) {
            if (!rows.length && !sawGff3Header) throw new GffError('NOT_GFF');
            continue;
        }
        const start = Number(f[3]);
        const end = Number(f[4]);
        if (!Number.isInteger(start) || !Number.isInteger(end)) {
            if (!rows.length && !sawGff3Header) throw new GffError('NOT_GFF');
            continue;
        }
        if (rows.length >= MAX_GFF_LINES) { capped = true; break; }
        if (!sawGff3Header && !rows.length && /gene_id\s+"/.test(f[8] ?? '')) gtf = true;
        count++;
        rows.push({ seqid: f[0], source: f[1], type: f[2], start: start - 1, end, strand: f[6] === '+' || f[6] === '-' ? f[6] : '.', attrs: parseAttrs(f[8] ?? '', gtf) });
    }
    if (!rows.length) throw new GffError(sawGff3Header || count ? 'EMPTY' : 'NOT_GFF');

    const typeCount = new Map<string, number>();
    for (const r of rows) typeCount.set(r.type, (typeCount.get(r.type) ?? 0) + 1);

    const genes: Gene[] = gtf ? buildGtf(rows) : buildGff3(rows);
    const byChrom = new Map<string, Gene[]>();
    const maxLen = new Map<string, number>();
    for (const g of genes) {
        let list = byChrom.get(g.seqid);
        if (!list) byChrom.set(g.seqid, (list = []));
        list.push(g);
        maxLen.set(g.seqid, Math.max(maxLen.get(g.seqid) ?? 0, g.end - g.start));
    }
    for (const list of byChrom.values()) list.sort((a, b) => a.start - b.start);
    return {
        format: gtf ? 'gtf' : version.startsWith('3') ? 'gff3' : 'gff', version, genes: byChrom, maxLen, total: genes.length, lineCount: rows.length,
        typeCounts: [...typeCount].sort((a, b) => b[1] - a[1]), regions, truncated: truncated || capped,
    };
}

const span = (xs: [number, number][]): [number, number] | null => {
    if (!xs.length) return null;
    let s = Infinity;
    let e = -Infinity;
    for (const [a, b] of xs) { if (a < s) s = a; if (b > e) e = b; }
    return [s, e];
};

const sorted = (xs: [number, number][]) => xs.sort((a, b) => a[0] - b[0]);

function finishTranscript(t: Transcript) {
    sorted(t.exons); sorted(t.cds); sorted(t.utrs);
    if (!t.exons.length && (t.cds.length || t.utrs.length)) t.exons = sorted([...t.cds, ...t.utrs].map(x => [...x] as [number, number]));
    const sp = span(t.exons);
    if (sp && (t.start >= t.end)) { t.start = sp[0]; t.end = sp[1]; }
}

function addPart(t: Transcript, r: Raw) {
    const range: [number, number] = [r.start, r.end];
    if (r.type === 'exon') t.exons.push(range);
    else if (r.type === 'CDS') t.cds.push(range);
    else if (/utr/i.test(r.type)) t.utrs.push(range);
}

function buildGtf(rows: Raw[]): Gene[] {
    const genes = new Map<string, Gene>();
    const transcripts = new Map<string, Transcript>();
    const geneOf = new Map<string, string>();
    const transcriptFor = (r: Raw, tid: string): Transcript => {
        let t = transcripts.get(tid);
        if (!t) {
            t = { id: tid, name: r.attrs.transcript_name ?? tid, type: r.attrs.transcript_biotype ?? r.attrs.transcript_type ?? 'transcript', start: r.start, end: r.end, strand: r.strand, exons: [], cds: [], utrs: [], attrs: r.attrs };
            transcripts.set(tid, t);
        }
        return t;
    };
    const geneFor = (r: Raw, gid: string): Gene => {
        const key = `${r.seqid}\u0000${gid}`;
        let g = genes.get(key);
        if (!g) {
            g = { id: gid, name: r.attrs.gene_name ?? gid, type: r.attrs.gene_biotype ?? r.attrs.gene_type ?? 'gene', seqid: r.seqid, source: r.source, start: r.start, end: r.end, strand: r.strand, transcripts: [], attrs: r.attrs };
            genes.set(key, g);
        }
        return g;
    };
    const geneKeys = new Map<string, Gene>();
    for (const r of rows) {
        const gid = r.attrs.gene_id;
        if (!gid) continue;
        const g = geneFor(r, gid);
        if (r.type === 'gene') { g.start = r.start; g.end = r.end; g.attrs = r.attrs; g.name = r.attrs.gene_name ?? g.name; continue; }
        const tid = r.attrs.transcript_id;
        if (!tid) continue;
        const tkey = `${r.seqid}\u0000${tid}`;
        const t = transcriptFor(r, tkey);
        t.id = tid;
        if (!geneOf.has(tkey)) { geneOf.set(tkey, `${r.seqid}\u0000${gid}`); g.transcripts.push(t); }
        if (r.type === 'transcript' || isTranscriptType(r.type)) { t.start = r.start; t.end = r.end; t.type = r.type === 'transcript' ? t.type : r.type; t.attrs = r.attrs; t.name = r.attrs.transcript_name ?? t.name; }
        else addPart(t, r);
    }
    for (const g of genes.values()) {
        const tx = g.transcripts;
        for (const t of tx) {
            finishTranscript(t);
            const sp = span(t.exons);
            if (sp) { t.start = Math.min(t.start, sp[0]); t.end = Math.max(t.end, sp[1]); }
        }
        if (tx.length) {
            const s = Math.min(...tx.map(t => t.start));
            const e = Math.max(...tx.map(t => t.end));
            g.start = Math.min(g.start, s); g.end = Math.max(g.end, e);
        }
        geneKeys.set(g.id, g);
    }
    return [...genes.values()];
}

function buildGff3(rows: Raw[]): Gene[] {
    const byId = new Map<string, number>();
    rows.forEach((r, i) => { const id = r.attrs.ID; if (id && !byId.has(id)) byId.set(id, i); });
    const children = new Map<number, number[]>();
    const roots: number[] = [];
    rows.forEach((r, i) => {
        const parents = r.attrs.Parent?.split(',') ?? [];
        let attached = false;
        for (const p of parents) {
            const pi = byId.get(p);
            if (pi !== undefined && pi !== i) {
                let c = children.get(pi);
                if (!c) children.set(pi, (c = []));
                c.push(i);
                attached = true;
            }
        }
        if (!attached) roots.push(i);
    });
    const newTranscript = (r: Raw): Transcript => ({ id: r.attrs.ID ?? '', name: nameOf(r.attrs, r.type), type: r.type, start: r.start, end: r.end, strand: r.strand, exons: [], cds: [], utrs: [], attrs: r.attrs });
    const fill = (t: Transcript, idx: number, depth: number) => {
        if (depth > 6) return;
        for (const c of children.get(idx) ?? []) {
            const cr = rows[c];
            if (EXON_TYPES.has(cr.type) || /utr/i.test(cr.type)) addPart(t, cr);
            else fill(t, c, depth + 1);
        }
    };
    const genes: Gene[] = [];
    const mkGene = (r: Raw, ts: Transcript[]): Gene => ({ id: r.attrs.ID ?? '', name: nameOf(r.attrs, r.type), type: r.type, seqid: r.seqid, source: r.source, start: r.start, end: r.end, strand: r.strand, transcripts: ts, attrs: r.attrs });
    for (const i of roots) {
        const r = rows[i];
        if (EXON_TYPES.has(r.type) && r.type !== 'exon' && !children.has(i)) {
            // A bare CDS / UTR with no parent: a feature of its own.
        }
        const kids = children.get(i) ?? [];
        const kidTranscripts = kids.filter(k => !EXON_TYPES.has(rows[k].type) && !/utr/i.test(rows[k].type));
        if (isGeneType(r.type) || (kidTranscripts.length && !isTranscriptType(r.type))) {
            const ts: Transcript[] = [];
            for (const k of kids) {
                const kr = rows[k];
                if (EXON_TYPES.has(kr.type) || /utr/i.test(kr.type)) continue;
                const t = newTranscript(kr);
                fill(t, k, 0);
                finishTranscript(t);
                ts.push(t);
            }
            const direct = newTranscript(r);
            fill(direct, i, 0);
            if (direct.exons.length || direct.cds.length) { finishTranscript(direct); ts.push(direct); }
            genes.push(mkGene(r, ts));
        } else if (isTranscriptType(r.type) || children.has(i)) {
            const t = newTranscript(r);
            fill(t, i, 0);
            finishTranscript(t);
            genes.push(mkGene(r, [t]));
        } else {
            genes.push(mkGene(r, []));
        }
    }
    return genes;
}

/** Transcripts shown for a gene: the whole gene as a block when it has none. */
export const transcriptsOf = (g: Gene): Transcript[] =>
    g.transcripts.length ? g.transcripts : [{ id: g.id, name: g.name, type: g.type, start: g.start, end: g.end, strand: g.strand, exons: [[g.start, g.end]], cds: [], utrs: [], attrs: g.attrs }];
