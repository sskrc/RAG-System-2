import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Dna, Search, ZoomIn, ZoomOut } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementSize, useElementWidth } from '../Common/useElementWidth';
import { STAGE } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { overlapping, TrackParseError, type Feature, type SignalSpan } from './genomics/bed';
import { chooseZoom, queryBed, querySignal, type BigChrom } from './genomics/bigwig';
import { GffError, transcriptsOf, type Gene } from './genomics/gff';
import { VcfError, type Variant } from './genomics/vcf';
import { loadTrack, trackKindOf, type Loaded } from './genomics/loadTrack';
import {
    drawLocus, layerHeights, resolveItem, totalHeight, type GeneLayer, type Glyph, type GlyphLayer, type Hit, type ItemInfo, type Layer,
    type SignalLayer, type View,
} from './genomics/trackDraw';
import { TRACK } from './genomics/palette';
import styles from './GenomicsTrackPreview.module.css';

// Genome-browser style viewer for the tabular genomics formats: BED, bedGraph,
// WIG, bigWig / bigBed, VCF.gz / BCF and GFF / GTF. One canvas draws the
// chromosome you choose between a ruler and the tracks; wheel and drag zoom
// and pan. Big binary tracks are read by Range, window by window.

interface GenomicsTrackPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'track' | 'table' | 'info' | 'raw';

interface ChromInfo {
    name: string;
    length: number | null;
    count: number | null;
}

interface Locus {
    chrom: string;
    start: number;
    end: number;
}

const fmt = (n: number) => Math.round(n).toLocaleString();
const MIN_SPAN = 20;
const TABLE_PAGE = 300;
/** Features turned into glyphs per redraw at most (more are drawn as density from the first ones' counts). */
const GLYPH_CAP = 60_000;

function chromsOf(l: Loaded): ChromInfo[] {
    switch (l.kind) {
        case 'bed': return [...l.file.chroms].map(([name, list]) => ({ name, length: list.reduce((m, f) => Math.max(m, f.end), 0), count: list.length }));
        case 'signal': return [...l.file.chroms].map(([name, list]) => ({ name, length: list.reduce((m, f) => Math.max(m, f.end), 0), count: list.length }));
        case 'vcf': {
            const lens = new Map(l.file.contigs.map(c => [c.id, c.length]));
            return l.file.chromCounts.map(([name, count]) => ({
                name, count, length: lens.get(name) ?? (l.byChrom.get(name)?.reduce((m, v) => Math.max(m, v.end), 0) ?? null),
            }));
        }
        case 'gff': return [...l.file.genes].map(([name, list]) => ({ name, length: l.file.regions.get(name) ?? list.reduce((m, g) => Math.max(m, g.end), 0), count: list.length }));
        case 'big': return l.file.chroms.map(c => ({ name: c.name, length: c.length, count: null }));
    }
}

/** Where the data on a chromosome lies, as an initial view. */
function extentOf(l: Loaded, c: ChromInfo): View {
    let s = 0;
    let e = c.length ?? 1000;
    if (l.kind === 'bed') { const list = l.file.chroms.get(c.name); if (list?.length) { s = list[0].start; e = c.length ?? e; } }
    else if (l.kind === 'signal') { const list = l.file.chroms.get(c.name); if (list?.length) { s = list[0].start; e = c.length ?? e; } }
    else if (l.kind === 'vcf') { const list = l.byChrom.get(c.name); if (list?.length) { s = list[0].pos - 1; e = Math.max(...[list[list.length - 1].end, s + 1]); } }
    else if (l.kind === 'gff') { const list = l.file.genes.get(c.name); if (list?.length) { s = list[0].start; e = c.length ?? e; } }
    const pad = Math.max(10, Math.round((e - s) * 0.02));
    s = Math.max(0, s - pad);
    e = (c.length ? Math.min(c.length, e + pad) : e + pad);
    if (e - s < 100) e = s + 100;
    return { start: s, end: e };
}

const variantColor = (v: Variant): string => {
    const alts = v.alt.split(',');
    if (alts.some(a => a.startsWith('<') || a.includes('[') || a.includes(']') || a === '*')) return TRACK.variantOther;
    if (v.ref.length === 1 && alts.every(a => a.length === 1)) return TRACK.variantSnv;
    return TRACK.variantIndel;
};

const variantInfo = (v: Variant, t: (k: string) => string): ItemInfo => ({
    title: `${v.chrom}:${fmt(v.pos)} ${v.ref.length > 20 ? `${v.ref.slice(0, 20)}…` : v.ref}>${v.alt.length > 30 ? `${v.alt.slice(0, 30)}…` : v.alt}`,
    chrom: v.chrom, start: v.pos - 1, end: v.end,
    lines: [
        ['ID', v.id], ['REF', v.ref], ['ALT', v.alt], ['QUAL', v.qual === null ? '.' : String(+v.qual.toPrecision(7))], ['FILTER', v.filter],
        ...v.info.split(';').slice(0, 24).map(kv => { const i = kv.indexOf('='); return (i < 0 ? [kv, t('preview.genomics.flag')] : [kv.slice(0, i), kv.slice(i + 1)]) as [string, string]; }),
    ],
});

const featureInfo = (chrom: string, f: Feature): ItemInfo => ({
    title: f.name || `${chrom}:${fmt(f.start + 1)}-${fmt(f.end)}`, chrom, start: f.start, end: f.end,
    lines: [
        ['location', `${chrom}:${fmt(f.start + 1)}-${fmt(f.end)}`], ['length', `${fmt(f.end - f.start)} bp`],
        ...(f.score !== null ? [['score', String(f.score)] as [string, string]] : []), ['strand', f.strand],
        ...f.extra.map((x, i) => [`+${i + 1}`, x] as [string, string]),
    ],
});

const glyphOfFeature = (chrom: string, f: Feature): Glyph => ({
    start: f.start, end: f.end, label: f.name, strand: f.strand, color: f.rgb ?? undefined, blocks: f.blocks, thick: [f.thickStart, f.thickEnd],
    item: () => featureInfo(chrom, f),
});

function parseLocus(text: string, chroms: ChromInfo[]): Locus | null {
    const m = /^\s*([^:\s]+)(?::\s*([\d,]+)\s*(?:[-–]\s*([\d,]+))?)?\s*$/.exec(text);
    if (!m) return null;
    const c = chroms.find(x => x.name === m[1]) ?? chroms.find(x => x.name.toLowerCase() === m[1].toLowerCase());
    if (!c) return null;
    if (!m[2]) return { chrom: c.name, start: 0, end: c.length ?? 1000 };
    const s = Number(m[2].replace(/,/g, ''));
    const e = m[3] ? Number(m[3].replace(/,/g, '')) : s + 100;
    if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return null;
    return { chrom: c.name, start: Math.max(0, s - 1), end: Math.max(s, e) };
}

// ───────────────────────── Canvas ─────────────────────────

const LocusCanvas: React.FC<{
    width: number;
    view: View;
    bounds: View;
    layers: Layer[];
    selectedGene: string | null;
    onView: (v: View) => void;
    onPick: (item: ItemInfo | null) => void;
    label: string;
}> = ({ width, view, bounds, layers, selectedGene, onView, onPick, label }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const hitsRef = useRef<Hit[]>([]);
    const viewRef = useRef(view);
    const [hover, setHover] = useState<{ x: number; y: number; item: ItemInfo } | null>(null);
    useEffect(() => { viewRef.current = view; });
    const heights = useMemo(() => layerHeights(layers, view, width), [layers, view, width]);
    const height = Math.max(120, totalHeight(heights));

    useEffect(() => {
        const canvas = ref.current;
        if (!canvas || width <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        hitsRef.current = drawLocus(ctx, width, height, view, layers, heights, STAGE.ink, STAGE.ground, selectedGene);
    }, [width, height, view, layers, heights, selectedGene]);

    // Wheel zoom around the pointer, drag to pan: native listeners (the wheel one must not be passive).
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas) return;
        const clamp = (s: number, e: number): View => {
            let span = Math.min(e - s, bounds.end - bounds.start);
            span = Math.max(MIN_SPAN, span);
            let start = s;
            if (start < bounds.start) start = bounds.start;
            if (start + span > bounds.end) start = Math.max(bounds.start, bounds.end - span);
            return { start, end: start + span };
        };
        const onWheel = (ev: WheelEvent) => {
            ev.preventDefault();
            const v = viewRef.current;
            const rect = canvas.getBoundingClientRect();
            const frac = (ev.clientX - rect.left) / rect.width;
            const anchor = v.start + frac * (v.end - v.start);
            const f = Math.exp(Math.sign(ev.deltaY) * Math.min(1, Math.abs(ev.deltaY) / 100) * 0.35);
            const span = (v.end - v.start) * f;
            onView(clamp(anchor - frac * span, anchor + (1 - frac) * span));
        };
        let drag: { x: number; v: View; moved: boolean } | null = null;
        const onDown = (ev: PointerEvent) => {
            if (ev.button !== 0) return;
            drag = { x: ev.clientX, v: viewRef.current, moved: false };
            canvas.setPointerCapture(ev.pointerId);
        };
        const onMove = (ev: PointerEvent) => {
            const rect = canvas.getBoundingClientRect();
            if (drag) {
                const dx = ev.clientX - drag.x;
                if (Math.abs(dx) > 3) drag.moved = true;
                if (drag.moved) {
                    const bp = (-dx / rect.width) * (drag.v.end - drag.v.start);
                    onView(clamp(drag.v.start + bp, drag.v.end + bp));
                    setHover(null);
                    return;
                }
            }
            const x = ev.clientX - rect.left;
            const y = ev.clientY - rect.top;
            const hit = hitsRef.current.find(h => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
            setHover(hit ? { x, y, item: resolveItem(hit.item) } : null);
        };
        const onUp = (ev: PointerEvent) => {
            const moved = drag?.moved;
            drag = null;
            if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
            if (moved) return;
            const rect = canvas.getBoundingClientRect();
            const x = ev.clientX - rect.left;
            const y = ev.clientY - rect.top;
            const hit = hitsRef.current.find(h => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
            onPick(hit ? resolveItem(hit.item) : null);
        };
        const onLeave = () => setHover(null);
        const onDbl = (ev: MouseEvent) => {
            const v = viewRef.current;
            const rect = canvas.getBoundingClientRect();
            const frac = (ev.clientX - rect.left) / rect.width;
            const anchor = v.start + frac * (v.end - v.start);
            const span = (v.end - v.start) / 2;
            onView(clamp(anchor - frac * span, anchor + (1 - frac) * span));
        };
        canvas.addEventListener('wheel', onWheel, { passive: false });
        canvas.addEventListener('pointerdown', onDown);
        canvas.addEventListener('pointermove', onMove);
        canvas.addEventListener('pointerup', onUp);
        canvas.addEventListener('pointerleave', onLeave);
        canvas.addEventListener('dblclick', onDbl);
        return () => {
            canvas.removeEventListener('wheel', onWheel);
            canvas.removeEventListener('pointerdown', onDown);
            canvas.removeEventListener('pointermove', onMove);
            canvas.removeEventListener('pointerup', onUp);
            canvas.removeEventListener('pointerleave', onLeave);
            canvas.removeEventListener('dblclick', onDbl);
        };
    }, [bounds, onView, onPick]);

    return (
        <div className={styles.canvasWrap}>
            <canvas ref={ref} className={styles.canvas} style={{ width, height }} role="img" aria-label={label} />
            {hover && (
                <div className={`vw-plate ${styles.tooltip}`} style={{ left: Math.min(hover.x + 12, Math.max(0, width - 220)), top: hover.y + 14 }}>
                    <strong>{hover.item.title}</strong>
                    {hover.item.lines.slice(0, 6).map(([k, v]) => <div key={k}>{k}: {v.length > 60 ? `${v.slice(0, 60)}…` : v}</div>)}
                </div>
            )}
        </div>
    );
};

// ───────────────────────── Tables ─────────────────────────

const ShowMore: React.FC<{ shown: number; total: number; onMore: () => void }> = ({ shown, total, onMore }) => {
    const { t } = useTranslation();
    return (
        <div className={styles.showMore}>
            <span className="vw-note">{t('preview.genomics.rowsShown', { shown: fmt(shown), total: fmt(total) })}</span>
            {shown < total && <button type="button" className="ui-tab-btn" onClick={onMore}>{t('preview.genomics.showMore')}</button>}
        </div>
    );
};

const FilterBox: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
    const { t } = useTranslation();
    return (
        <div className={styles.filterRow}>
            <Search size={13} />
            <input className={`vw-field ${styles.filterInput}`} value={value} onChange={e => onChange(e.target.value)} placeholder={t('preview.genomics.filter')} aria-label={t('preview.genomics.filter')} />
        </div>
    );
};

const VariantTable: React.FC<{ rows: Variant[]; onGo: (v: Variant) => void }> = ({ rows, onGo }) => {
    const { t } = useTranslation();
    const [q, setQ] = useState('');
    const [limit, setLimit] = useState(TABLE_PAGE);
    const shown = useMemo(() => {
        const s = q.trim().toLowerCase();
        return s ? rows.filter(v => `${v.id} ${v.ref} ${v.alt} ${v.filter} ${v.info}`.toLowerCase().includes(s)) : rows;
    }, [rows, q]);
    return (
        <div className={`vw-scroll ${styles.tablePane}`}>
            <FilterBox value={q} onChange={v => { setQ(v); setLimit(TABLE_PAGE); }} />
            <table className="vw-table vw-table--numeric">
                <thead><tr>{['POS', 'ID', 'REF', 'ALT', 'QUAL', 'FILTER', 'INFO'].map(h => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>
                    {shown.slice(0, limit).map((v, i) => (
                        <tr key={i} className={styles.clickRow} role="row" tabIndex={0} onClick={() => onGo(v)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onGo(v); } }}>
                            <td>{fmt(v.pos)}</td>
                            <td className={`ui-text-ellipsis ${styles.cellClip}`} title={v.id}>{v.id}</td>
                            <td className={`ui-text-ellipsis ${styles.cellClip}`} title={v.ref}>{v.ref}</td>
                            <td className={`ui-text-ellipsis ${styles.cellClip}`} title={v.alt}>{v.alt}</td>
                            <td>{v.qual === null ? '.' : +v.qual.toPrecision(5)}</td>
                            <td>{v.filter}</td>
                            <td className={`ui-text-ellipsis ${styles.cellClip} ${styles.cellInfo}`} title={v.info}>{v.info}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {!shown.length && <div className="vw-note">{t('preview.genomics.noRows')}</div>}
            <ShowMore shown={Math.min(limit, shown.length)} total={shown.length} onMore={() => setLimit(l => l + TABLE_PAGE)} />
        </div>
    );
};

const FeatureTable: React.FC<{ chrom: string; rows: Feature[]; onGo: (f: Feature) => void }> = ({ chrom, rows, onGo }) => {
    const { t } = useTranslation();
    const [q, setQ] = useState('');
    const [limit, setLimit] = useState(TABLE_PAGE);
    const shown = useMemo(() => {
        const s = q.trim().toLowerCase();
        return s ? rows.filter(f => `${f.name} ${f.extra.join(' ')}`.toLowerCase().includes(s)) : rows;
    }, [rows, q]);
    return (
        <div className={`vw-scroll ${styles.tablePane}`}>
            <FilterBox value={q} onChange={v => { setQ(v); setLimit(TABLE_PAGE); }} />
            <table className="vw-table vw-table--numeric">
                <thead><tr><th>{t('preview.genomics.start')}</th><th>{t('preview.genomics.end')}</th><th>{t('preview.genomics.name')}</th><th>{t('preview.genomics.score')}</th><th>{t('preview.genomics.strand')}</th><th>{t('preview.genomics.more')}</th></tr></thead>
                <tbody>
                    {shown.slice(0, limit).map((f, i) => (
                        <tr key={i} className={styles.clickRow} role="row" tabIndex={0} onClick={() => onGo(f)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onGo(f); } }} title={chrom}>
                            <td>{fmt(f.start)}</td>
                            <td>{fmt(f.end)}</td>
                            <td className={`ui-text-ellipsis ${styles.cellClip}`} title={f.name}>{f.name}</td>
                            <td>{f.score ?? ''}</td>
                            <td>{f.strand}</td>
                            <td className={`ui-text-ellipsis ${styles.cellClip} ${styles.cellInfo}`} title={f.extra.join('\t')}>{f.extra.join(' · ')}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {!shown.length && <div className="vw-note">{t('preview.genomics.noRows')}</div>}
            <ShowMore shown={Math.min(limit, shown.length)} total={shown.length} onMore={() => setLimit(l => l + TABLE_PAGE)} />
        </div>
    );
};

const GeneTree: React.FC<{ genes: Gene[]; selected: string | null; onGo: (g: Gene) => void }> = ({ genes, selected, onGo }) => {
    const { t } = useTranslation();
    const [q, setQ] = useState('');
    const [limit, setLimit] = useState(TABLE_PAGE);
    const [open, setOpen] = useState<Set<number>>(new Set());
    const shown = useMemo(() => {
        const s = q.trim().toLowerCase();
        const idx = genes.map((_, i) => i);
        return s ? idx.filter(i => `${genes[i].name} ${genes[i].id} ${genes[i].type}`.toLowerCase().includes(s)) : idx;
    }, [genes, q]);
    const toggle = (i: number) => setOpen(prev => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; });
    return (
        <div className={`vw-scroll ${styles.tablePane}`}>
            <FilterBox value={q} onChange={v => { setQ(v); setLimit(TABLE_PAGE); }} />
            <ul className={styles.geneList}>
                {shown.slice(0, limit).map(i => {
                    const g = genes[i];
                    const isOpen = open.has(i);
                    return (
                        <li key={i}>
                            <div className={`vw-row${selected === g.id && g.id ? ' is-active' : ''} ${styles.geneRow}`}>
                                <button type="button" className="ui-tab-btn" aria-expanded={isOpen} aria-label={t('preview.genomics.expand')} title={t('preview.genomics.expand')} onClick={() => toggle(i)} disabled={!g.transcripts.length}>
                                    <ChevronRight size={12} className={isOpen ? styles.chevronOpen : undefined} />
                                </button>
                                <button type="button" className={styles.geneName} onClick={() => onGo(g)}>
                                    <span className="vw-row-name">{g.name}</span>
                                    <span className="vw-row-count">{g.type} · {g.strand} · {fmt(g.start + 1)}-{fmt(g.end)}</span>
                                </button>
                            </div>
                            {isOpen && (
                                <ul className={`vw-tree-children ${styles.transcriptList}`}>
                                    {transcriptsOf(g).map((tr, k) => (
                                        <li key={k} className={styles.transcriptRow}>
                                            <span>{tr.name}</span>
                                            <span className="vw-note">{tr.type} · {t('preview.genomics.exonCount', { count: tr.exons.length })}{tr.cds.length ? ` · CDS ${tr.cds.length}` : ''} · {fmt(tr.end - tr.start)} bp</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </li>
                    );
                })}
            </ul>
            {!shown.length && <div className="vw-note">{t('preview.genomics.noRows')}</div>}
            <ShowMore shown={Math.min(limit, shown.length)} total={shown.length} onMore={() => setLimit(l => l + TABLE_PAGE)} />
        </div>
    );
};

// ───────────────────────── Info ─────────────────────────

const KV: React.FC<{ rows: [string, React.ReactNode][] }> = ({ rows }) => (
    <div className="vw-kv">
        {rows.map(([k, v]) => (<React.Fragment key={k}><span className="vw-kv-key">{k}</span><span className="vw-kv-value">{v}</span></React.Fragment>))}
    </div>
);

const ChromBars: React.FC<{ chroms: ChromInfo[]; onGo: (c: ChromInfo) => void }> = ({ chroms, onGo }) => {
    const { t } = useTranslation();
    const peak = Math.max(1, ...chroms.map(c => c.count ?? 0));
    return (
        <div className="vw-card">
            <div className="vw-card-label">{t('preview.genomics.perChrom')}</div>
            <div className={styles.chromBars}>
                {chroms.slice(0, 80).map(c => (
                    <button key={c.name} type="button" className={styles.chromBar} onClick={() => onGo(c)}>
                        <span className="ui-text-ellipsis">{c.name}</span>
                        <span className={styles.chromTrack}><span className={styles.chromFill} style={{ width: `${((c.count ?? 0) / peak) * 100}%` }} /></span>
                        <span className={styles.chromCount}>{c.count === null ? (c.length ? `${fmt(c.length)} bp` : '') : fmt(c.count)}</span>
                    </button>
                ))}
            </div>
            {chroms.length > 80 && <div className="vw-note">{t('preview.genomics.chromsCut', { shown: 80, total: fmt(chroms.length) })}</div>}
        </div>
    );
};

const InfoTab: React.FC<{ loaded: Loaded; chroms: ChromInfo[]; onGo: (c: ChromInfo) => void }> = ({ loaded, chroms, onGo }) => {
    const { t } = useTranslation();
    const rows: [string, React.ReactNode][] = [];
    const extra: React.ReactNode[] = [];
    if (loaded.kind === 'vcf') {
        const f = loaded.file;
        rows.push([t('preview.genomics.format'), `${f.format.toUpperCase()} ${f.version}`], [t('preview.genomics.variants'), fmt(f.totalVariants)], [t('preview.genomics.samples'), fmt(f.samples.length)]);
        extra.push(
            <div className="vw-card" key="defs">
                <div className="vw-card-label">INFO / FORMAT / FILTER</div>
                <table className="vw-table">
                    <thead><tr><th>{t('preview.genomics.kind')}</th><th>ID</th><th>Number</th><th>Type</th><th>{t('preview.genomics.description')}</th></tr></thead>
                    <tbody>
                        {[...f.info.map(d => ['INFO', d] as const), ...f.formats.map(d => ['FORMAT', d] as const), ...f.filters.map(d => ['FILTER', d] as const)].slice(0, 400).map(([k, d], i) => (
                            <tr key={i}><td>{k}</td><td>{d.id}</td><td>{d.number}</td><td>{d.type}</td><td>{d.description}</td></tr>
                        ))}
                    </tbody>
                </table>
            </div>,
        );
        if (f.samples.length) extra.push(<div className="vw-card" key="samples"><div className="vw-card-label">{t('preview.genomics.samples')}</div><div className={styles.wrapText}>{f.samples.slice(0, 500).join(', ')}{f.samples.length > 500 ? ' …' : ''}</div></div>);
        if (f.meta.length) extra.push(<div className="vw-card" key="meta"><div className="vw-card-label">{t('preview.genomics.header')}</div><KV rows={f.meta.slice(0, 80).map(([k, v], i) => [`${k}${i ? '' : ''}`, v.length > 200 ? `${v.slice(0, 200)}…` : v] as [string, string]).map(([k, v], i) => [`${i}:${k}`, v])} /></div>);
    } else if (loaded.kind === 'bed') {
        rows.push([t('preview.genomics.features'), fmt(loaded.file.total)], [t('preview.genomics.columns'), `BED${loaded.file.columns}`]);
        if (loaded.file.trackLine) rows.push([t('preview.genomics.trackLine'), loaded.file.trackLine]);
    } else if (loaded.kind === 'signal') {
        rows.push([t('preview.genomics.format'), loaded.file.format === 'wig' ? 'WIG' : 'bedGraph'], [t('preview.genomics.records'), fmt(loaded.file.total)], [t('preview.genomics.range'), `${+loaded.file.min.toPrecision(5)} – ${+loaded.file.max.toPrecision(5)}`]);
        if (loaded.file.trackLine) rows.push([t('preview.genomics.trackLine'), loaded.file.trackLine]);
    } else if (loaded.kind === 'gff') {
        const f = loaded.file;
        rows.push([t('preview.genomics.format'), `${f.format.toUpperCase()}${f.version ? ` ${f.version}` : ''}`], [t('preview.genomics.genes'), fmt(f.total)], [t('preview.genomics.lines'), fmt(f.lineCount)]);
        extra.push(
            <div className="vw-card" key="types">
                <div className="vw-card-label">{t('preview.genomics.featureTypes')}</div>
                <KV rows={f.typeCounts.slice(0, 40).map(([k, n]) => [k, fmt(n)] as [string, string])} />
            </div>,
        );
    } else {
        const f = loaded.file;
        rows.push([t('preview.genomics.format'), `${f.kind === 'bigwig' ? 'bigWig' : 'bigBed'} v${f.version}`], [t('preview.genomics.byteOrder'), f.littleEndian ? 'little-endian' : 'big-endian'],
            [t('preview.genomics.zoomLevels'), f.zooms.length ? f.zooms.map(z => `${fmt(z.reductionLevel)} bp`).join(', ') : t('preview.genomics.none')],
            [t('preview.genomics.fields'), f.kind === 'bigbed' ? `${f.fieldCount} (${t('preview.genomics.defined', { count: f.definedFieldCount })})` : '']);
        if (f.summary) rows.push([t('preview.genomics.basesCovered'), fmt(f.summary.basesCovered)], [t('preview.genomics.range'), `${+f.summary.min.toPrecision(5)} – ${+f.summary.max.toPrecision(5)}`], [t('preview.genomics.mean'), f.summary.basesCovered ? String(+(f.summary.sum / f.summary.basesCovered).toPrecision(5)) : '']);
        if (f.autoSql) extra.push(<div className="vw-card" key="as"><div className="vw-card-label">autoSql</div><pre className={styles.pre}>{f.autoSql}</pre></div>);
    }
    return (
        <div className={`vw-scroll ${styles.infoPane}`}>
            <div className="vw-card"><KV rows={rows.filter(([, v]) => v !== '')} /></div>
            {chroms.length > 1 && <ChromBars chroms={chroms} onGo={onGo} />}
            {extra}
        </div>
    );
};

// ───────────────────────── Viewer ─────────────────────────

type ErrorState = { code: string; message?: string };

const GenomicsTrackPreview: React.FC<GenomicsTrackPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const kind = trackKindOf(filename);
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const rootRef = useRef<HTMLDivElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const rootWidth = useElementWidth(rootRef);
    const body = useElementSize(bodyRef);
    const narrow = rootWidth > 0 && rootWidth < NARROW_BREAKPOINT;

    const [load, setLoad] = useState<{ key: string; loaded?: Loaded; error?: ErrorState } | null>(null);
    const [stage, setStage] = useState<'fetch' | 'parse'>('fetch');
    const [tabPref, setTab] = useState<Tab>('track');
    const [locus, setLocus] = useState<{ key: string; value: Locus } | null>(null);
    const [locusText, setLocusText] = useState('');
    const [picked, setPicked] = useState<ItemInfo | null>(null);
    const [bigData, setBigData] = useState<{ sig: string; spans?: SignalSpan[]; features?: Feature[]; error?: string } | null>(null);
    const [bigBusy, setBigBusy] = useState(false);

    useEffect(() => {
        if (!kind) return;
        const controller = new AbortController();
        const { signal } = controller;
        loadTrack(kind, filename, url, signal, s => { if (!signal.aborted) setStage(s); }).then(
            loaded => { if (!signal.aborted) setLoad({ key: loadKey, loaded }); },
            (e: unknown) => {
                if (signal.aborted) return;
                const code = e instanceof TrackParseError || e instanceof VcfError || e instanceof GffError ? e.code : 'OTHER';
                setLoad({ key: loadKey, error: { code, message: e instanceof Error ? e.message : String(e) } });
            },
        );
        return () => controller.abort();
    }, [kind, filename, url, loadKey]);

    const current = load && load.key === loadKey ? load : null;
    const loaded = current?.loaded ?? null;
    const chroms = useMemo(() => (loaded ? chromsOf(loaded) : []), [loaded]);

    // The chromosome and window: the file's busiest chromosome until the user picks.
    const defaultLocus = useMemo<Locus | null>(() => {
        if (!loaded || !chroms.length) return null;
        const c = chroms.reduce((best, x) => ((x.count ?? 0) > (best.count ?? 0) ? x : best), chroms[0]);
        return { chrom: c.name, ...extentOf(loaded, c) };
    }, [loaded, chroms]);
    const view: Locus | null = locus && locus.key === loadKey ? locus.value : defaultLocus;
    const chromInfo = view ? chroms.find(c => c.name === view.chrom) ?? null : null;
    const chromLength = Math.max(chromInfo?.length ?? 0, view?.end ?? 0, 1);
    const bounds = useMemo<View>(() => ({ start: 0, end: chromLength }), [chromLength]);

    const setView = useCallback((v: View) => {
        setLocus(prev => {
            const base = prev && prev.key === loadKey ? prev.value : defaultLocus;
            return base ? { key: loadKey, value: { chrom: base.chrom, start: v.start, end: v.end } } : prev;
        });
    }, [loadKey, defaultLocus]);

    const goChrom = useCallback((name: string) => {
        if (!loaded) return;
        const c = chroms.find(x => x.name === name);
        if (!c) return;
        setLocus({ key: loadKey, value: { chrom: name, ...extentOf(loaded, c) } });
        setPicked(null);
        setTab('track');
    }, [loaded, chroms, loadKey]);

    const goRange = useCallback((chrom: string, start: number, end: number) => {
        const pad = Math.max(20, Math.round((end - start) * 0.15));
        setLocus({ key: loadKey, value: { chrom, start: Math.max(0, start - pad), end: end + pad } });
        setTab('track');
    }, [loadKey]);

    // Keep the locus box in step with the view.
    const locusLabel = view ? `${view.chrom}:${fmt(view.start + 1)}-${fmt(view.end)}` : '';
    const [shownLabel, setShownLabel] = useState('');
    if (locusLabel !== shownLabel) { setShownLabel(locusLabel); setLocusText(locusLabel); }

    // bigWig / bigBed: fetch the window (debounced) with the zoom level that fits.
    const width = Math.max(200, Math.floor(body.width) || 600);
    const bigFile = loaded?.kind === 'big' ? loaded.file : null;
    useEffect(() => {
        if (!bigFile || !view) return;
        const chrom: BigChrom | undefined = bigFile.chroms.find(c => c.name === view.chrom);
        if (!chrom) return;
        let cancelled = false;
        const sig = `${view.chrom}:${view.start}-${view.end}@${width}`;
        const timer = setTimeout(() => {
            setBigBusy(true);
            const start = Math.max(0, Math.floor(view.start));
            const end = Math.ceil(view.end);
            const job = bigFile.kind === 'bigwig'
                ? querySignal(bigFile, chrom, start, end, chooseZoom(bigFile, (end - start) / width)).then(spans => ({ sig, spans }))
                : queryBed(bigFile, chrom, start, end).then(features => ({ sig, features }));
            job.then(
                d => { if (!cancelled) { setBigData(d); setBigBusy(false); } },
                (e: unknown) => { if (!cancelled) { setBigData({ sig, error: e instanceof Error ? e.message : String(e) }); setBigBusy(false); } },
            );
        }, 140);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [bigFile, view, width]);

    // The layers for the window.
    const layers = useMemo<Layer[]>(() => {
        if (!loaded || !view) return [];
        const { chrom, start, end } = view;
        const name = filename;
        if (loaded.kind === 'bed') {
            const list = loaded.file.chroms.get(chrom) ?? [];
            const feats = overlapping(list, start, end, loaded.file.maxLen.get(chrom) ?? 0, GLYPH_CAP);
            return [{ type: 'glyphs', label: name, glyphs: feats.map(f => glyphOfFeature(chrom, f)) } satisfies GlyphLayer];
        }
        if (loaded.kind === 'signal') {
            const list = loaded.file.chroms.get(chrom) ?? [];
            return [{ type: 'signal', label: name, spans: overlapping(list, start, end, loaded.maxLen.get(chrom) ?? 0) } satisfies SignalLayer];
        }
        if (loaded.kind === 'vcf') {
            const list = loaded.byChrom.get(chrom) ?? [];
            const vs = overlapping(list.map(v => ({ start: v.pos - 1, end: v.end, v })), start, end, loaded.maxLen.get(chrom) ?? 1, GLYPH_CAP);
            const glyphs: Glyph[] = vs.map(({ v }) => ({ start: v.pos - 1, end: v.end, label: '', strand: '.', color: variantColor(v), item: () => variantInfo(v, t) }));
            return [{ type: 'glyphs', label: name, glyphs, marks: true } satisfies GlyphLayer];
        }
        if (loaded.kind === 'gff') {
            const list = loaded.file.genes.get(chrom) ?? [];
            const genes = overlapping(list, start, end, loaded.file.maxLen.get(chrom) ?? 0, 400);
            return [{ type: 'genes', label: name, genes: genes.map(g => ({ gene: g, transcripts: transcriptsOf(g) })) } satisfies GeneLayer];
        }
        if (!bigData || bigData.sig.split(':')[0] !== chrom) return [];
        if (bigData.spans) return [{ type: 'signal', label: name, spans: bigData.spans } satisfies SignalLayer];
        return [{ type: 'glyphs', label: name, glyphs: (bigData.features ?? []).map(f => glyphOfFeature(chrom, f)) } satisfies GlyphLayer];
    }, [loaded, view, bigData, filename, t]);

    const selectedGene = useMemo(() => {
        if (loaded?.kind !== 'gff' || !picked) return null;
        return loaded.file.genes.get(picked.chrom)?.find(g => g.start === picked.start && g.end === picked.end && g.name === picked.title)?.id ?? null;
    }, [loaded, picked]);

    const zoomBy = (f: number) => {
        if (!view) return;
        const mid = (view.start + view.end) / 2;
        const span = Math.min(chromLength, Math.max(MIN_SPAN, (view.end - view.start) * f));
        let s = mid - span / 2;
        s = Math.max(0, Math.min(s, chromLength - span));
        setView({ start: s, end: s + span });
    };
    const panBy = (f: number) => {
        if (!view) return;
        const span = view.end - view.start;
        const s = Math.max(0, Math.min(view.start + span * f, chromLength - span));
        setView({ start: s, end: s + span });
    };
    const submitLocus = (e: React.FormEvent) => {
        e.preventDefault();
        const l = parseLocus(locusText, chroms);
        if (l) { setLocus({ key: loadKey, value: l }); setPicked(null); }
    };

    if (!kind) return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{t('preview.genomics.errOther', { message: filename })}</StatusPane></div>;
    if (!current) {
        return <div ref={rootRef} className="vw-shell"><StatusPane tone="loading">{stage === 'fetch' ? t('preview.genomics.loading') : t('preview.genomics.parsing')}</StatusPane></div>;
    }
    if (current.error || !loaded || !view) {
        const code = current.error?.code ?? 'EMPTY';
        const text = ['EMPTY', 'NOT_BED', 'NOT_WIG', 'NOT_VCF', 'NOT_BCF', 'NOT_GFF', 'NOT_BIGWIG', 'BAD_BIGWIG', 'BAD_BCF'].includes(code)
            ? t(`preview.genomics.err_${code}`) : t('preview.genomics.errOther', { message: current.error?.message ?? '' });
        return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{text}</StatusPane></div>;
    }

    const hasRaw = loaded.kind !== 'big' && loaded.kind !== 'vcf';
    const tableLabel = loaded.kind === 'gff' ? t('preview.genomics.tabGenes') : t('preview.genomics.tabTable');
    const hasTable = loaded.kind === 'bed' || loaded.kind === 'vcf' || loaded.kind === 'gff';
    const tab: Tab = (tabPref === 'table' && !hasTable) || (tabPref === 'raw' && !hasRaw) ? 'track' : tabPref;
    const tabItems: { key: Tab; label: string }[] = [
        { key: 'track', label: t('preview.genomics.tabTrack') },
        ...(hasTable ? [{ key: 'table' as Tab, label: tableLabel }] : []),
        { key: 'info', label: t('preview.genomics.tabInfo') },
        ...(hasRaw ? [{ key: 'raw' as Tab, label: t('preview.genomics.tabRaw') }] : []),
    ];
    const truncated = loaded.kind !== 'big' && loaded.file.truncated;
    const summary = (() => {
        switch (loaded.kind) {
            case 'bed': return t('preview.genomics.sumFeatures', { count: fmt(loaded.file.total) });
            case 'signal': return t('preview.genomics.sumRecords', { count: fmt(loaded.file.total) });
            case 'vcf': return t('preview.genomics.sumVariants', { count: fmt(loaded.file.totalVariants) });
            case 'gff': return t('preview.genomics.sumGenes', { count: fmt(loaded.file.total) });
            case 'big': return loaded.file.kind === 'bigwig' ? 'bigWig' : 'bigBed';
        }
    })();

    const tableBody = (() => {
        if (loaded.kind === 'vcf') return <VariantTable rows={loaded.byChrom.get(view.chrom) ?? []} onGo={v => goRange(v.chrom, v.pos - 1, v.end)} />;
        if (loaded.kind === 'bed') return <FeatureTable chrom={view.chrom} rows={loaded.file.chroms.get(view.chrom) ?? []} onGo={f => goRange(view.chrom, f.start, f.end)} />;
        if (loaded.kind === 'gff') return <GeneTree genes={loaded.file.genes.get(view.chrom) ?? []} selected={selectedGene} onGo={g => { goRange(g.seqid, g.start, g.end); setPicked({ title: g.name, chrom: g.seqid, start: g.start, end: g.end, lines: [] }); }} />;
        return null;
    })();

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Dna size={15} />
                <span className="vw-bar-title">{filename}</span>
                {!narrow && <span className="vw-bar-note">{summary} · {t('preview.genomics.chromCount', { count: chroms.length })}</span>}
                <div className="vw-bar-tabs"><ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} /></div>
            </div>
            {truncated && <div className="vw-note vw-note--ruled">{t('preview.genomics.truncated')}</div>}
            {tab === 'track' && (
                <>
                    <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                        <select className="vw-field" value={view.chrom} onChange={e => goChrom(e.target.value)} aria-label={t('preview.genomics.chromosome')}>
                            {chroms.slice(0, 5000).map(c => <option key={c.name} value={c.name}>{c.name}{c.count !== null ? ` (${fmt(c.count)})` : ''}</option>)}
                        </select>
                        <form onSubmit={submitLocus} className={styles.locusForm}>
                            <input className={`vw-field ${styles.locusInput}`} value={locusText} onChange={e => setLocusText(e.target.value)} aria-label={t('preview.genomics.locus')} placeholder="chr1:1,000-2,000" />
                        </form>
                        <div className="vw-bar-actions">
                            <button type="button" className="ui-tab-btn" onClick={() => panBy(-0.4)} aria-label={t('preview.genomics.panLeft')} title={t('preview.genomics.panLeft')}><ChevronLeft size={13} /></button>
                            <button type="button" className="ui-tab-btn" onClick={() => panBy(0.4)} aria-label={t('preview.genomics.panRight')} title={t('preview.genomics.panRight')}><ChevronRight size={13} /></button>
                            <button type="button" className="ui-tab-btn" onClick={() => zoomBy(0.5)} aria-label={t('preview.genomics.zoomIn')} title={t('preview.genomics.zoomIn')}><ZoomIn size={13} /></button>
                            <button type="button" className="ui-tab-btn" onClick={() => zoomBy(2)} aria-label={t('preview.genomics.zoomOut')} title={t('preview.genomics.zoomOut')}><ZoomOut size={13} /></button>
                            <span className="vw-bar-note">{fmt(view.end - view.start)} bp{bigBusy ? ` · ${t('preview.genomics.loading')}` : ''}</span>
                        </div>
                    </div>
                    <div ref={bodyRef} className={`vw-scroll ${styles.trackBody}`}>
                        <LocusCanvas
                            width={width} view={view} bounds={bounds} layers={layers} selectedGene={selectedGene}
                            onView={setView} onPick={setPicked} label={t('preview.genomics.canvasLabel', { name: filename })}
                        />
                        {bigData?.error && <div className="vw-note">{bigData.error}</div>}
                    </div>
                    {picked && picked.lines.length > 0 && (
                        <div className={`vw-note vw-note--ruled-top ${styles.picked}`}>
                            <strong>{picked.title}</strong>
                            <KV rows={picked.lines.slice(0, 30).map(([k, v]) => [k, v.length > 200 ? `${v.slice(0, 200)}…` : v] as [string, string])} />
                        </div>
                    )}
                </>
            )}
            {tab === 'table' && tableBody}
            {tab === 'info' && <InfoTab loaded={loaded} chroms={chroms} onGo={c => goChrom(c.name)} />}
            {tab === 'raw' && 'raw' in loaded && <div className="vw-scroll"><pre className={styles.pre}>{loaded.raw}</pre></div>}
        </div>
    );
};

export default GenomicsTrackPreview;
