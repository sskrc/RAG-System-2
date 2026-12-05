/**
 * The genomics viewers' data colours: tracks, signal plots, gene models,
 * tree labels. They are drawn on the fixed `STAGE.ground` (canvas) or carry
 * their own hue (SVG), so they do not follow the theme. Residue colours come
 * from the sequence viewer's palette (sequence/palette.ts).
 */

export const TRACK = {
    /** Signal area and the line on top of it. */
    signalFill: 'rgba(96, 165, 250, 0.45)',
    signalLine: '#60a5fa',
    /** The zoom summary's min..max envelope. */
    signalEnvelope: 'rgba(96, 165, 250, 0.18)',
    signalNegative: 'rgba(248, 113, 113, 0.5)',
    zeroLine: 'rgba(208, 208, 224, 0.35)',
    /** Plain intervals / variants. */
    feature: '#a78bfa',
    featureDim: 'rgba(167, 139, 250, 0.35)',
    variantSnv: '#34d399',
    variantIndel: '#fbbf24',
    variantOther: '#f87171',
    density: 'rgba(167, 139, 250, 0.7)',
    /** Gene models. */
    exon: '#38bdf8',
    cds: '#2563eb',
    utr: '#7dd3fc',
    intron: '#94a3b8',
    geneLabel: '#e2e8f0',
    ruler: '#94a3b8',
    rulerGrid: 'rgba(148, 163, 184, 0.12)',
    selected: '#fb7185',
    plus: '#34d399',
    minus: '#fb923c',
} as const;

/** Conservation bars and the ruler of the alignment view. */
export const ALIGN = {
    conservation: '#64748b',
    conservationHigh: '#22c55e',
    ruler: '#94a3b8',
    consensusInk: '#e2e8f0',
    gapInk: '#64748b',
} as const;

/** Tree: the support value, the selected clade, a tip's label tint. */
export const TREE = {
    support: '#f59e0b',
    highlight: '#6366f1',
    cladeFill: 'rgba(99, 102, 241, 0.14)',
} as const;
