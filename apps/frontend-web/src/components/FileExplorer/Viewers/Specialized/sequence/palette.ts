/**
 * The sequence viewer's data colours: residues, quality, feature types and
 * the search highlights. These are the content, not the chrome, so they are
 * fixed across themes and live in this one file.
 *
 * Residues are painted as TRANSLUCENT tints behind the letter rather than as
 * the letter's own colour. The letter stays in the theme's ink, and a tint at
 * roughly a third opacity reads on both the dark and the light ground - the
 * same colour on both, which is the point of a nucleotide scheme (A is green
 * everywhere).
 */

import type { Alphabet } from './seqOps';

// ---------------------------------------------------------------------------
// Residues
// ---------------------------------------------------------------------------

/** Nucleotide classes: 1 A, 2 C, 3 G, 4 T/U, 5 N, 6 other IUPAC / gap. 0 = none. */
const NUC_TINT = ['', 'rgba(34, 197, 94, 0.32)', 'rgba(59, 130, 246, 0.32)', 'rgba(245, 158, 11, 0.36)', 'rgba(239, 68, 68, 0.32)', 'rgba(148, 163, 184, 0.28)', 'rgba(168, 85, 247, 0.26)'];
const NUC_SOLID = ['', '#22c55e', '#3b82f6', '#f59e0b', '#ef4444', '#94a3b8', '#a855f7'];

/**
 * Amino-acid classes, after the ClustalX grouping: 1 hydrophobic (AILMV),
 * 2 aromatic (FWY), 3 positive (KRH), 4 negative (DE), 5 polar (STNQ),
 * 6 glycine, 7 proline, 8 cysteine, 9 stop / gap / unknown.
 */
const AA_TINT = ['', 'rgba(59, 130, 246, 0.30)', 'rgba(6, 182, 212, 0.32)', 'rgba(239, 68, 68, 0.30)', 'rgba(217, 70, 239, 0.30)', 'rgba(34, 197, 94, 0.30)', 'rgba(249, 115, 22, 0.34)', 'rgba(234, 179, 8, 0.36)', 'rgba(244, 114, 182, 0.34)', 'rgba(148, 163, 184, 0.28)'];
const AA_SOLID = ['', '#3b82f6', '#06b6d4', '#ef4444', '#d946ef', '#22c55e', '#f97316', '#eab308', '#f472b6', '#94a3b8'];

const table = (groups: Record<string, number>) => {
    const t = new Uint8Array(256);
    for (const [letters, key] of Object.entries(groups)) {
        for (const ch of letters) {
            t[ch.charCodeAt(0)] = key;
            t[ch.toLowerCase().charCodeAt(0)] = key;
        }
    }
    return t;
};

const NUC_KEYS = table({ A: 1, C: 2, G: 3, TU: 4, N: 5, 'RYSWKMBDHV-.*': 6 });
const AA_KEYS = table({ AILMV: 1, FWY: 2, KRH: 3, DE: 4, STNQ: 5, G: 6, P: 7, C: 8, 'XBZJUO*-.': 9 });

/** Byte -> colour class for the alphabet (0 = unpainted). */
export const residueKeys = (alphabet: Alphabet): Uint8Array => (alphabet === 'protein' ? AA_KEYS : NUC_KEYS);

/** Background tint for a colour class. */
export const residueTint = (alphabet: Alphabet, key: number): string | undefined =>
    (alphabet === 'protein' ? AA_TINT : NUC_TINT)[key] || undefined;

/** Solid chip colour for one residue letter (composition bars, legends). */
export const residueSolid = (alphabet: Alphabet, residue: string): string => {
    const key = residueKeys(alphabet)[residue.charCodeAt(0) & 0xff];
    return (alphabet === 'protein' ? AA_SOLID : NUC_SOLID)[key] || NUC_SOLID[5];
};

/** The classes a legend lists, in order: [i18n suffix, colour]. */
export const residueLegend = (alphabet: Alphabet): [string, string][] =>
    alphabet === 'protein'
        ? [['hydrophobic', AA_SOLID[1]], ['aromatic', AA_SOLID[2]], ['positive', AA_SOLID[3]], ['negative', AA_SOLID[4]],
            ['polar', AA_SOLID[5]], ['glycine', AA_SOLID[6]], ['proline', AA_SOLID[7]], ['cysteine', AA_SOLID[8]]]
        : [['A', NUC_SOLID[1]], ['C', NUC_SOLID[2]], ['G', NUC_SOLID[3]], [alphabet === 'rna' ? 'U' : 'T', NUC_SOLID[4]], ['N', NUC_SOLID[5]]];

// ---------------------------------------------------------------------------
// Highlights (selected feature, motif matches)
// ---------------------------------------------------------------------------

/** Indexed by `Mark`: none, selected feature, match, current match. */
export const MARK_BG = ['', 'rgba(99, 102, 241, 0.34)', 'rgba(250, 204, 21, 0.50)', 'rgba(249, 115, 22, 0.80)'];
/** The selected feature's span: an underline under the residues, over their own tint. */
export const FEATURE_UNDERLINE = 'inset 0 -3px 0 #e11d48';

// ---------------------------------------------------------------------------
// Quality (Phred)
// ---------------------------------------------------------------------------

/** Five levels: <10, <20, <30, <35, >=35. */
export const qualityLevel = (q: number): number => (q < 10 ? 0 : q < 20 ? 1 : q < 30 ? 2 : q < 35 ? 3 : 4);
export const QUALITY_RAMP = ['#dc2626', '#f97316', '#eab308', '#84cc16', '#16a34a'];

/** The chart's background bands and marks. */
export const QUALITY_CHART = {
    poor: 'rgba(239, 68, 68, 0.14)',
    fair: 'rgba(234, 179, 8, 0.14)',
    good: 'rgba(34, 197, 94, 0.12)',
    whisker: 'rgba(59, 130, 246, 0.22)',
    box: 'rgba(59, 130, 246, 0.45)',
    median: '#1d4ed8',
    mean: '#f97316',
    read: '#a855f7',
};

// ---------------------------------------------------------------------------
// Feature types
// ---------------------------------------------------------------------------

const FEATURE_COLORS: Record<string, string> = {
    gene: '#22c55e',
    CDS: '#3b82f6',
    mRNA: '#06b6d4',
    tRNA: '#f59e0b',
    rRNA: '#f97316',
    ncRNA: '#eab308',
    exon: '#6366f1',
    intron: '#94a3b8',
    misc_feature: '#a855f7',
    repeat_region: '#ec4899',
    regulatory: '#ef4444',
    promoter: '#ef4444',
    rep_origin: '#14b8a6',
    primer_bind: '#84cc16',
    protein_bind: '#d946ef',
    sig_peptide: '#0ea5e9',
    mat_peptide: '#10b981',
    Protein: '#3b82f6',
    Region: '#a855f7',
    Site: '#ef4444',
    source: '#64748b',
};

export const featureColor = (type: string): string => FEATURE_COLORS[type] ?? '#8b5cf6';
