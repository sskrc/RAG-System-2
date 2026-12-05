/**
 * Data colours of the plasmid map: one hue per feature type, used when the
 * file gives no colour of its own (SnapGene paints promoters and many others
 * white, which is invisible on a light page). Hues stay legible on both
 * themes; they do not follow the theme.
 */

const BY_TYPE: Record<string, string> = {
    CDS: '#2f7ed8',
    gene: '#2f7ed8',
    promoter: '#d9822b',
    terminator: '#c0392b',
    rep_origin: '#7d8c3a',
    primer_bind: '#8e5ea2',
    protein_bind: '#16a085',
    misc_binding: '#7f8c8d',
    misc_feature: '#7f8c8d',
    misc_recomb: '#b9770e',
    enhancer: '#d4ac0d',
    polyA_signal: '#a04000',
    RBS: '#117a65',
    sig_peptide: '#5dade2',
    tag: '#c2185b',
    regulatory: '#d4ac0d',
    LTR: '#6c3483',
};

const PLASMID_FALLBACK = '#7f8c8d';

export const featureColor = (type: string): string => BY_TYPE[type] ?? PLASMID_FALLBACK;

/** The primer arrows and the selected-feature halo of the map. */
export const PLASMID_PRIMER = '#e84393';
