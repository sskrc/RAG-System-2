import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeftRight, Check, ChevronDown, ChevronUp, Copy, Dna, Palette, PanelRight, Search } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { copyTextToClipboard } from '../../../../utils/clipboard';
import { DEFAULT_LIMITS, SequenceParseError, parseSequenceFile, type Feature, type ParseWarning, type ParsedFile, type SeqRecord } from './sequence/parse';
import {
    bytesToString, extractSpans, findMotif, reverseComplement, translationTrack, type Alphabet, type Frame, type MotifResult,
} from './sequence/seqOps';
import { gcOfComposition, lengthHistogram, qualityProfile, residueComposition, summariseLengths, type QualityPosition } from './sequence/stats';
import { BLOCK, blockedText, buildRowSegments, qualityRuns } from './sequence/rows';
import { locationLength } from './sequence/location';
import { arrayMax } from '../../../../utils/arrayExtent';
import {
    FEATURE_UNDERLINE, MARK_BG, QUALITY_CHART, QUALITY_RAMP, featureColor, qualityLevel, residueKeys, residueLegend, residueSolid, residueTint,
} from './sequence/palette';

// FASTA / FASTQ / GenBank viewer: a record list, whole-file statistics, a
// virtualised sequence grid (colour, reverse complement, translation, motif
// search), a FASTQ quality profile and a GenBank feature map + table.

interface SequencePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
    /** Bytes already fetched by a dispatcher (GbDispatchPreview), so they are not fetched twice. */
    initialBytes?: Uint8Array;
}

type Tab = 'overview' | 'sequence' | 'quality' | 'features';

interface LoadState {
    key: string;
    file?: ParsedFile;
    error?: string;
}

const fmt = (n: number) => Math.round(n).toLocaleString();
const pct = (x: number | null | undefined, digits = 1) => (x == null ? '—' : `${(x * 100).toFixed(digits)}%`);
const unitOf = (a: Alphabet) => (a === 'protein' ? 'aa' : 'bp');
const isNuc = (a: Alphabet) => a !== 'protein';

/** Compact length for axis labels: 12,345 -> 12.3k. */
const shortLen = (n: number) => (n >= 1e6 ? `${+(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e4 ? `${+(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k` : fmt(n));

/** A round tick step giving roughly `target` ticks over `span`. */
const niceStep = (span: number, target: number) => {
    const raw = span / Math.max(1, target);
    const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
    const m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
};

/** Size of an element, from a ResizeObserver (state is only set from its callback). */
function useElementBox<T extends HTMLElement>(ref: React.RefObject<T | null>) {
    const [box, setBox] = useState({ w: 0, h: 0 });
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const ro = new ResizeObserver(entries => {
            for (const e of entries) setBox({ w: e.contentRect.width, h: e.contentRect.height });
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref]);
    return box;
}

/**
 * Scroll geometry for a fixed-row virtual list that may be taller than a
 * browser lets an element be (~33M px in Chrome, less elsewhere): past
 * MAX_SCROLL the scrollbar is scaled and rows are positioned relative to it.
 */
const MAX_SCROLL = 8_000_000;
/** Bytes of a sequence file read at most; statistics cover the records in them. */
const MAX_SEQUENCE_BYTES = 256 * 1024 * 1024;
function virtualRows(count: number, rowH: number, scrollTop: number, viewH: number, overscan = 4) {
    const total = count * rowH;
    const height = Math.min(total, MAX_SCROLL);
    const ratio = height > viewH ? Math.max(1, (total - viewH) / (height - viewH)) : 1;
    const virtualTop = scrollTop * ratio;
    const first = Math.max(0, Math.floor(virtualTop / rowH) - overscan);
    const last = Math.min(count, Math.ceil((virtualTop + viewH) / rowH) + overscan);
    /** y of row i inside the scroll content. */
    const y = (i: number) => scrollTop + (i * rowH - virtualTop);
    /** scrollTop that puts row i at the top. */
    const scrollFor = (i: number) => (i * rowH) / ratio;
    /** First row actually on screen (no overscan). */
    const top = Math.min(count, Math.floor(virtualTop / rowH));
    return { height, first, last, top, y, scrollFor };
}

// ───────────────────────── Records panel ─────────────────────────

const LIST_ROW_H = 30;

const RecordList: React.FC<{
    records: SeqRecord[];
    selected: number;
    onSelect: (i: number) => void;
}> = ({ records, selected, onSelect }) => {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [scrollTop, setScrollTop] = useState(0);
    const bodyRef = useRef<HTMLDivElement>(null);
    const box = useElementBox(bodyRef);
    const deferred = useDeferredValue(query);
    const shown = useMemo(() => {
        const q = deferred.trim().toLowerCase();
        const all = records.map((_, i) => i);
        if (!q) return all;
        return all.filter(i => records[i].id.toLowerCase().includes(q) || records[i].description.toLowerCase().includes(q));
    }, [records, deferred]);
    const v = virtualRows(shown.length, LIST_ROW_H, scrollTop, box.h || 400);
    const rows: React.ReactNode[] = [];
    for (let k = v.first; k < v.last; k++) {
        const i = shown[k];
        const r = records[i];
        rows.push(
            <button
                key={i}
                type="button"
                className={`vw-row${i === selected ? ' is-active' : ''}`}
                style={{ position: 'absolute', left: 0, right: 0, top: v.y(k), height: LIST_ROW_H - 2 }}
                onClick={() => onSelect(i)}
                title={r.description ? `${r.id} ${r.description}` : r.id}
            >
                <span className="vw-row-name">{r.id || t('preview.sequence.unnamed')}</span>
                <span className="vw-row-count">
                    {fmt(r.length)}
                    {r.gc != null && <> · {pct(r.gc, 0)}</>}
                </span>
            </button>,
        );
    }
    return (
        <>
            <div style={{ padding: 'var(--space-4)', borderBottom: '1px solid var(--border-hairline)' }}>
                <div className="vw-section">
                    {t('preview.sequence.records')}
                    <span style={{ flex: 1 }} />
                    <span>{shown.length === records.length ? fmt(records.length) : `${fmt(shown.length)} / ${fmt(records.length)}`}</span>
                </div>
                <input
                    className="vw-field"
                    style={{ width: '100%' }}
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder={t('preview.sequence.searchRecords')}
                    aria-label={t('preview.sequence.searchRecords')}
                />
            </div>
            <div
                ref={bodyRef}
                className="vw-scroll"
                style={{ flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative', padding: '0 var(--space-3)' }}
                onScroll={e => setScrollTop(e.currentTarget.scrollTop)}
            >
                <div style={{ height: v.height, position: 'relative' }}>{rows}</div>
                {!shown.length && <div className="vw-note">{t('preview.sequence.noMatchRecords')}</div>}
            </div>
        </>
    );
};

// ───────────────────────── Feature map ─────────────────────────

interface MapProps {
    length: number;
    features: Feature[];
    selected: number;
    onSelect: (i: number) => void;
    /** Stretch of the record drawn, 0-based half-open; the whole record by default. */
    domain?: [number, number];
    /** Visible window, 0-based half-open, in forward coordinates. */
    window?: [number, number];
    onJump?: (pos: number) => void;
    maxLanes?: number;
    /** Leave out the "N features not drawn" line (an overview with a local track under it). */
    quiet?: boolean;
}

const LANE_H = 14;
const RULER_H = 20;

const FeatureMap: React.FC<MapProps> = ({ length, features, selected, onSelect, domain, window: win, onJump, maxLanes = 8, quiet = false }) => {
    const { t } = useTranslation();
    const wrapRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(wrapRef);
    const W = Math.max(width, 100);
    const pad = 8;
    const d0 = domain ? domain[0] : 0;
    const d1 = Math.max(d0 + 1, domain ? domain[1] : length);
    const scale = (W - pad * 2) / (d1 - d0);
    const x = (pos: number) => pad + (pos - d0) * scale;
    /** Clamped for drawing, so a feature running off the domain ends just past the edge. */
    const cx = (pos: number) => Math.max(pad - 4, Math.min(W - pad + 4, x(pos)));

    const sorted = useMemo(
        () => features
            .map((f, i) => ({ f, i }))
            .filter(({ f }) => f.type !== 'source' && f.location.end > 0)
            .sort((a, b) => a.f.location.start - b.f.location.start || b.f.location.end - a.f.location.end),
        [features],
    );

    const layout = useMemo(() => {
        // Two pixels of air between neighbours on one lane, in sequence units.
        const gap = 3 / scale;
        const laneEnd: number[] = [];
        const placed: { i: number; lane: number }[] = [];
        let hidden = 0;
        for (const { f, i } of sorted) {
            const s = f.location.start - 1, e = f.location.end;
            if (e <= d0 || s >= d1) continue;
            let lane = laneEnd.findIndex(end => end <= s);
            if (lane < 0) {
                if (laneEnd.length >= maxLanes) { hidden++; continue; }
                lane = laneEnd.length;
                laneEnd.push(0);
            }
            laneEnd[lane] = e + gap;
            placed.push({ i, lane });
        }
        return { placed, lanes: Math.max(1, laneEnd.length), hidden };
    }, [sorted, d0, d1, scale, maxLanes]);

    const H = RULER_H + layout.lanes * LANE_H + 6;
    const step = niceStep(d1 - d0, Math.max(2, Math.floor(W / 90)));
    const ticks: number[] = [];
    for (let p = Math.ceil(d0 / step) * step; p <= d1; p += step) ticks.push(p);

    const onBackground = (e: React.MouseEvent<SVGSVGElement>) => {
        if (!onJump) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const pos = d0 + ((e.clientX - rect.left - pad) / (rect.width - pad * 2)) * (d1 - d0);
        onJump(Math.max(0, Math.min(length - 1, Math.floor(pos))));
    };

    return (
        <div ref={wrapRef} style={{ width: '100%', minWidth: 0 }}>
            <svg
                width={W}
                height={H}
                style={{ display: 'block', color: 'var(--text-muted)', cursor: onJump ? 'crosshair' : 'default' }}
                onClick={onBackground}
                role="img"
                aria-label={t('preview.sequence.featureMap')}
            >
                <line x1={cx(d0)} x2={cx(d1)} y1={RULER_H - 6} y2={RULER_H - 6} stroke="currentColor" strokeOpacity={0.5} />
                {ticks.map(p => (
                    <g key={p}>
                        <line x1={x(p)} x2={x(p)} y1={RULER_H - 9} y2={RULER_H - 3} stroke="currentColor" strokeOpacity={0.6} />
                        <text x={Math.min(x(p) + 2, W - 30)} y={RULER_H - 10} fill="currentColor" style={{ fontSize: 'var(--text-1)' }}>{shortLen(p || 1)}</text>
                    </g>
                ))}
                {win && (
                    <rect
                        x={cx(win[0])}
                        y={RULER_H - 2}
                        width={Math.max(2, cx(win[1]) - cx(win[0]))}
                        height={H - RULER_H}
                        fill="currentColor"
                        fillOpacity={0.1}
                        stroke="currentColor"
                        strokeOpacity={0.5}
                    />
                )}
                {layout.placed.map(({ i, lane }) => {
                    const f = features[i];
                    const color = featureColor(f.type);
                    const y0 = RULER_H + lane * LANE_H + 2;
                    const h = LANE_H - 5;
                    const spans = f.location.spans.filter(s => !s.remote && s.end > d0 && s.start - 1 < d1);
                    const isSel = i === selected;
                    const name = featureName(f);
                    const x0 = cx(f.location.start - 1), x1 = cx(f.location.end);
                    const tip = f.location.strand === 1 ? x(f.location.end) : f.location.strand === -1 ? x(f.location.start - 1) : null;
                    const arrowAt = tip != null && tip >= pad - 1 && tip <= W - pad + 1 ? tip : null;
                    return (
                        <g
                            key={i}
                            style={{ cursor: 'pointer' }}
                            onClick={e => { e.stopPropagation(); onSelect(i); onJump?.(f.location.start - 1); }}
                        >
                            <title>{`${f.type}${name ? ` ${name}` : ''} ${f.location.text}`}</title>
                            {f.location.spans.length > 1 && (
                                <line x1={x0} x2={x1} y1={y0 + h / 2} y2={y0 + h / 2} stroke={color} strokeWidth={1} />
                            )}
                            {spans.map((s, k) => (
                                <rect
                                    key={k}
                                    x={cx(s.start - 1)}
                                    y={y0}
                                    width={Math.max(1.5, cx(s.end) - cx(s.start - 1))}
                                    height={h}
                                    fill={color}
                                    fillOpacity={isSel ? 1 : 0.8}
                                    stroke={isSel ? 'currentColor' : 'none'}
                                    strokeWidth={isSel ? 2 : 0}
                                    style={isSel ? { color: 'var(--text-primary)' } : undefined}
                                />
                            ))}
                            {arrowAt != null && x1 - x0 > 8 && (
                                <path
                                    d={f.location.strand === 1
                                        ? `M${arrowAt - 5},${y0 - 1} L${arrowAt + 1},${y0 + h / 2} L${arrowAt - 5},${y0 + h + 1} Z`
                                        : `M${arrowAt + 5},${y0 - 1} L${arrowAt - 1},${y0 + h / 2} L${arrowAt + 5},${y0 + h + 1} Z`}
                                    fill={color}
                                />
                            )}
                        </g>
                    );
                })}
            </svg>
            {layout.hidden > 0 && !quiet && <div className="vw-note" style={{ padding: 'var(--space-1) 0' }}>{t('preview.sequence.featuresHidden', { count: layout.hidden })}</div>}
        </div>
    );
};

const qual = (f: Feature, key: string) => f.qualifiers.find(([k]) => k === key)?.[1];
const featureName = (f: Feature) => qual(f, 'gene') ?? qual(f, 'locus_tag') ?? qual(f, 'label') ?? qual(f, 'standard_name') ?? '';
const featureSummary = (f: Feature) => qual(f, 'product') ?? qual(f, 'note') ?? qual(f, 'regulatory_class') ?? qual(f, 'organism') ?? '';
const strandMark = (s: 1 | -1 | 0) => (s === 1 ? '+' : s === -1 ? '−' : '·');

// ───────────────────────── Sequence grid ─────────────────────────

const BASE_H = 22;
const QUAL_H = 8;
const TRANS_H = 18;

interface GridProps {
    record: SeqRecord;
    seq: Uint8Array;
    qual: Uint8Array | null;
    alphabet: Alphabet;
    colour: boolean;
    track: Uint8Array | null;
    frameLabel: string;
    featureSpans: [number, number][] | undefined;
    matches: MotifResult | null;
    currentMatch: number;
    /**
     * Scroll requests, each a position (displayed coordinates) and a key that
     * changes per request: the current motif match (scrolled to only when off
     * screen) and an explicit jump (always brought into view).
     */
    matchFocus: { pos: number; key: string } | null;
    jumpFocus: { pos: number; key: string } | null;
    /** GenBank map above the grid. */
    map?: { features: Feature[]; selected: number; onSelect: (i: number) => void; toForward: (a: number, b: number) => [number, number] };
    compact: boolean;
    /** Phone-width container: one map track, fewer lanes. */
    narrow: boolean;
}

const SequenceGrid: React.FC<GridProps> = ({ record, seq, qual, alphabet, colour, track, frameLabel, featureSpans, matches, currentMatch, matchFocus, jumpFocus, map, compact, narrow }) => {
    const { t } = useTranslation();
    const scrollRef = useRef<HTMLDivElement>(null);
    const measureRef = useRef<HTMLSpanElement>(null);
    const [geom, setGeom] = useState({ w: 0, h: 0, ch: 0 });
    const [scrollTop, setScrollTop] = useState(0);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const ro = new ResizeObserver(entries => {
            for (const e of entries) {
                const ch = (measureRef.current?.getBoundingClientRect().width ?? 0) / 10;
                setGeom({ w: e.contentRect.width, h: e.contentRect.height, ch: ch || 8.4 });
            }
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const n = seq.length;
    const digits = String(Math.max(1, n)).length;
    const gutter = digits + 2;
    const ch = geom.ch || 8.4;
    const avail = Math.max(0, (geom.w || 600) / ch - gutter - 2);
    const blocks = Math.max(1, Math.min(10, Math.floor((avail + 1) / (BLOCK + 1))));
    const lineLen = blocks * BLOCK;
    const rowCount = Math.ceil(n / lineLen);
    const rowH = BASE_H + (qual ? QUAL_H : 0) + (track ? TRANS_H : 0) + 4;
    const viewH = geom.h || 400;
    const v = virtualRows(rowCount, rowH, scrollTop, viewH);

    // Bring a requested position into view, once per request key. Waits for
    // the first measurement, since the row a position falls on depends on it.
    const lastMatch = useRef<string | null>(null);
    const lastJump = useRef<string | null>(null);
    const { scrollFor } = v;
    useEffect(() => {
        const el = scrollRef.current;
        if (!el || !geom.w) return;
        const reveal = (pos: number, always: boolean) => {
            const top = scrollFor(Math.floor(pos / lineLen));
            if (always || top < el.scrollTop || top + rowH > el.scrollTop + el.clientHeight) {
                el.scrollTop = Math.max(0, top - el.clientHeight / 3);
            }
        };
        if (jumpFocus && jumpFocus.key !== lastJump.current) {
            lastJump.current = jumpFocus.key;
            reveal(jumpFocus.pos, true);
        } else if (matchFocus && matchFocus.key !== lastMatch.current) {
            lastMatch.current = matchFocus.key;
            reveal(matchFocus.pos, false);
        }
    }, [matchFocus, jumpFocus, lineLen, rowH, scrollFor, geom.w]);

    const keys = residueKeys(alphabet);
    const keyOf = useMemo(() => (colour ? (b: number) => keys[b] : () => 0), [colour, keys]);
    const matchInput = matches && matches.starts.length ? { starts: matches.starts, length: matches.length, current: currentMatch } : undefined;

    const rows: React.ReactNode[] = [];
    for (let r = v.first; r < v.last; r++) {
        const from = r * lineLen;
        const to = Math.min(n, from + lineLen);
        const segs = buildRowSegments({ seq, from, to, key: keyOf, feature: featureSpans, matches: matchInput });
        rows.push(
            <div key={r} style={{ position: 'absolute', left: 0, right: 0, top: v.y(r), height: rowH, whiteSpace: 'pre' }}>
                <div style={{ height: BASE_H, display: 'flex', alignItems: 'center' }}>
                    <span style={{ display: 'inline-block', width: `${gutter}ch`, color: 'var(--text-muted)', textAlign: 'right', paddingRight: '1ch', flex: 'none' }}>
                        {from + 1}
                    </span>
                    <span>
                        {segs.map((s, k) => {
                            const tint = s.key > 0 ? residueTint(alphabet, s.key) : undefined;
                            // A match replaces the residue tint; the selected feature
                            // keeps it and is underlined, so it reads with colour on or off.
                            if (s.mark >= 2) return <span key={k} style={{ background: MARK_BG[s.mark] }}>{s.text}</span>;
                            if (s.mark === 1) return <span key={k} style={{ background: tint ?? MARK_BG[1], boxShadow: FEATURE_UNDERLINE }}>{s.text}</span>;
                            return tint ? <span key={k} style={{ background: tint }}>{s.text}</span> : <React.Fragment key={k}>{s.text}</React.Fragment>;
                        })}
                    </span>
                </div>
                {qual && (
                    <div style={{ height: QUAL_H, display: 'flex', alignItems: 'flex-end' }} aria-hidden>
                        <span style={{ display: 'inline-block', width: `${gutter}ch`, flex: 'none' }} />
                        {qualityRuns(qual, from, to, qualityLevel).map((q, k) => (
                            <span
                                key={k}
                                style={{
                                    display: 'inline-block',
                                    width: `${q.width}ch`,
                                    height: q.level < 0 ? 0 : 2 + q.level,
                                    background: q.level < 0 ? undefined : QUALITY_RAMP[q.level],
                                    flex: 'none',
                                }}
                            />
                        ))}
                    </div>
                )}
                {track && (
                    <div style={{ height: TRANS_H, display: 'flex', alignItems: 'center' }}>
                        <span style={{ display: 'inline-block', width: `${gutter}ch`, color: 'var(--text-muted)', textAlign: 'right', paddingRight: '1ch', flex: 'none' }}>
                            {frameLabel}
                        </span>
                        <span className="vw-syn-type">{blockedText(track, from, to)}</span>
                    </div>
                )}
            </div>,
        );
    }

    // Visible window for the map, in displayed coordinates -> forward.
    const winFrom = Math.min(n, v.top * lineLen);
    const winTo = Math.min(n, Math.ceil(winFrom + (viewH / rowH) * lineLen));

    const jumpTo = (pos: number) => {
        const el = scrollRef.current;
        if (!el) return;
        el.scrollTop = Math.max(0, v.scrollFor(Math.floor(pos / lineLen)) - el.clientHeight / 3);
    };

    return (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            {map && !compact && (() => {
                const [fa, fb] = map.toForward(winFrom, winTo);
                const total = record.seq.length;
                // A long record gets a second, local track: at whole-genome scale
                // thousands of features share a pixel.
                const local = total > (fb - fa) * 8;
                const pad = Math.max(0, Math.round((fb - fa) * 0.1));
                const onJump = (pos: number) => jumpTo(map.toForward(pos, pos + 1)[0]);
                return (
                    <div style={{ padding: 'var(--space-3) var(--space-5) 0', borderBottom: '1px solid var(--border-hairline)' }}>
                        {!(narrow && local) && (
                            <FeatureMap
                                length={total}
                                features={map.features}
                                selected={map.selected}
                                onSelect={map.onSelect}
                                window={[fa, fb]}
                                onJump={onJump}
                                maxLanes={local ? 2 : narrow ? 3 : 4}
                                quiet={local}
                            />
                        )}
                        {local && (
                            <FeatureMap
                                length={total}
                                features={map.features}
                                selected={map.selected}
                                onSelect={map.onSelect}
                                domain={[Math.max(0, fa - pad), Math.min(total, fb + pad)]}
                                window={[fa, fb]}
                                onJump={onJump}
                                maxLanes={narrow ? 3 : 4}
                            />
                        )}
                    </div>
                );
            })()}
            <div
                ref={scrollRef}
                className="vw-scroll vw-code"
                style={{ flex: 1, minHeight: 0, overflow: 'auto', position: 'relative', padding: '0 var(--space-4)' }}
                onScroll={e => setScrollTop(e.currentTarget.scrollTop)}
                aria-label={t('preview.sequence.sequenceGrid')}
            >
                <span ref={measureRef} aria-hidden style={{ position: 'absolute', visibility: 'hidden', whiteSpace: 'pre' }}>0000000000</span>
                <div style={{ height: v.height + 8, position: 'relative' }}>{rows}</div>
                {!n && <div className="vw-note">{record.length ? t('preview.sequence.notHeld') : t('preview.sequence.emptyRecord')}</div>}
            </div>
        </div>
    );
};

const FORMAT_LABEL = { fasta: 'FASTA', fastq: 'FASTQ', genbank: 'GenBank' } as const;

type TFn = ReturnType<typeof useTranslation>['t'];

// Literal keys, so the catalog test can see every one of them.
const alphabetLabel = (t: TFn, a: Alphabet) =>
    a === 'protein' ? t('preview.sequence.alphabet_protein') : a === 'rna' ? t('preview.sequence.alphabet_rna') : t('preview.sequence.alphabet_dna');

const aaClassLabel = (t: TFn, k: string) => {
    switch (k) {
        case 'hydrophobic': return t('preview.sequence.aa_hydrophobic');
        case 'aromatic': return t('preview.sequence.aa_aromatic');
        case 'positive': return t('preview.sequence.aa_positive');
        case 'negative': return t('preview.sequence.aa_negative');
        case 'polar': return t('preview.sequence.aa_polar');
        case 'glycine': return t('preview.sequence.aa_glycine');
        case 'proline': return t('preview.sequence.aa_proline');
        case 'cysteine': return t('preview.sequence.aa_cysteine');
        default: return k;
    }
};

const warningText = (t: TFn, w: ParseWarning) => {
    switch (w.code) {
        case 'fastqMalformed': return t('preview.sequence.warn_fastqMalformed', { count: w.count });
        case 'fastqLengthMismatch': return t('preview.sequence.warn_fastqLengthMismatch', { count: w.count });
        case 'phred64': return t('preview.sequence.warn_phred64');
        case 'noSequence': return t('preview.sequence.warn_noSequence', { count: w.count });
        case 'unterminated': return t('preview.sequence.warn_unterminated');
    }
};

// ───────────────────────── Overview ─────────────────────────

const Overview: React.FC<{ file: ParsedFile; record: SeqRecord | null }> = ({ file, record }) => {
    const { t } = useTranslation();
    const s = file.stats;
    const summary = useMemo(() => summariseLengths(s.getLengths()), [s]);
    const hist = useMemo(() => lengthHistogram(s.getLengths(), 30), [s]);
    const comp = useMemo(() => residueComposition(s.composition), [s]);
    const gc = isNuc(file.alphabet) ? gcOfComposition(s.composition) : null;
    const unit = unitOf(file.alphabet);
    const maxCount = Math.max(1, arrayMax(hist.counts));
    const topComp = comp.slice(0, 26);
    const maxFrac = Math.max(1e-9, arrayMax(topComp, c => c.fraction));

    const kv = (k: string, v: React.ReactNode) => (
        <React.Fragment key={k}>
            <span className="vw-kv-key">{k}</span>
            <span className="vw-kv-value">{v}</span>
        </React.Fragment>
    );

    return (
        <div className="vw-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 'var(--space-6)' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 'var(--space-5)', alignItems: 'start' }}>
                <div className="vw-card">
                    <div className="vw-card-label">{t('preview.sequence.fileStats')}</div>
                    <div className="vw-kv">
                        {kv(t('preview.sequence.format'), FORMAT_LABEL[file.format])}
                        {kv(t('preview.sequence.alphabet'), alphabetLabel(t, file.alphabet))}
                        {kv(t('preview.sequence.recordCount'), fmt(summary.count))}
                        {kv(t('preview.sequence.totalLength'), `${fmt(summary.total)} ${unit}`)}
                        {kv(t('preview.sequence.minMax'), `${fmt(summary.min)} – ${fmt(summary.max)} ${unit}`)}
                        {kv(t('preview.sequence.meanLength'), `${summary.mean.toFixed(1)} ${unit}`)}
                        {kv('N50', `${fmt(summary.n50)} ${unit}`)}
                        {kv('L50', fmt(summary.l50))}
                        {gc != null && kv(t('preview.sequence.gc'), pct(gc, 2))}
                        {file.format === 'fastq' && s.qualBases > 0 && (
                            <>
                                {kv(t('preview.sequence.meanQuality'), (s.qualSum / s.qualBases).toFixed(1))}
                                {kv('≥ Q20', pct(s.q20 / s.qualBases))}
                                {kv('≥ Q30', pct(s.q30 / s.qualBases))}
                                {kv(t('preview.sequence.qualityEncoding'), `Phred+${file.phredOffset}`)}
                            </>
                        )}
                    </div>
                </div>

                {record && (
                    <div className="vw-card">
                        <div className="vw-card-label">{t('preview.sequence.selectedRecord')}</div>
                        <div className="vw-kv">
                            {kv(t('preview.sequence.id'), record.id || t('preview.sequence.unnamed'))}
                            {record.description && kv(t('preview.sequence.description'), record.description)}
                            {kv(t('preview.sequence.length'), `${fmt(record.length)} ${unitOf(record.alphabet)}`)}
                            {kv(t('preview.sequence.alphabet'), alphabetLabel(t, record.alphabet))}
                            {record.gc != null && kv(t('preview.sequence.gc'), pct(record.gc, 2))}
                            {record.qual && record.qual.length > 0 && kv(t('preview.sequence.meanQuality'), (record.qual.reduce((a, b) => a + b, 0) / record.qual.length).toFixed(1))}
                            {record.genbank && (
                                <>
                                    {record.genbank.organism && kv(t('preview.sequence.organism'), record.genbank.organism)}
                                    {record.genbank.accession && kv(t('preview.sequence.accession'), record.genbank.accession)}
                                    {record.genbank.molType && kv(t('preview.sequence.molType'), [record.genbank.molType, record.genbank.topology].filter(Boolean).join(' · '))}
                                    {record.genbank.date && kv(t('preview.sequence.date'), record.genbank.date)}
                                    {record.features && kv(t('preview.sequence.featureCount'), fmt(record.features.length))}
                                    {record.genbank.taxonomy && kv(t('preview.sequence.taxonomy'), record.genbank.taxonomy)}
                                </>
                            )}
                        </div>
                    </div>
                )}

                <div className="vw-card">
                    <div className="vw-card-label">{t('preview.sequence.lengthHistogram')}</div>
                    {hist.counts.length <= 1 ? (
                        <div className="vw-note" style={{ padding: 0 }}>{t('preview.sequence.singleLength', { length: fmt(summary.min), unit })}</div>
                    ) : (
                        <>
                            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 'var(--space-1)', height: 120 }}>
                                {hist.counts.map((c, i) => (
                                    <div
                                        key={i}
                                        title={`${fmt(hist.edges[i])} – ${fmt(hist.edges[i + 1])} ${unit}: ${fmt(c)}`}
                                        style={{ flex: 1, minWidth: 0, height: `${(c / maxCount) * 100}%`, minHeight: c ? 2 : 0, background: 'var(--accent-solid)', borderRadius: 'var(--radius-1) var(--radius-1) 0 0' }}
                                    />
                                ))}
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: 'var(--text-1)', marginTop: 'var(--space-2)' }}>
                                <span>{fmt(hist.edges[0])} {unit}</span>
                                <span>{fmt(hist.edges[hist.edges.length - 1])} {unit}</span>
                            </div>
                        </>
                    )}
                </div>

                <div className="vw-card">
                    <div className="vw-card-label">{t('preview.sequence.composition')}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: 'var(--space-2) var(--space-4)', alignItems: 'center', fontSize: 'var(--text-2)' }}>
                        {topComp.map(c => (
                            <React.Fragment key={c.residue}>
                                <span style={{ fontFamily: 'var(--font-mono)' }}>{c.residue}</span>
                                <span style={{ height: 8, borderRadius: 'var(--radius-1)', background: 'var(--bar-sunken)', overflow: 'hidden' }}>
                                    <span style={{ display: 'block', height: '100%', width: `${(c.fraction / maxFrac) * 100}%`, background: residueSolid(file.alphabet, c.residue) }} />
                                </span>
                                <span style={{ color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>{pct(c.fraction)}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    {comp.length > topComp.length && <div className="vw-note" style={{ padding: 'var(--space-3) 0 0' }}>{t('preview.sequence.moreResidues', { count: comp.length - topComp.length })}</div>}
                </div>
            </div>
        </div>
    );
};


// ───────────────────────── Quality chart ─────────────────────────

const QualityChart: React.FC<{ profile: QualityPosition[]; read: Uint8Array | null; sampled: number }> = ({ profile, read, sampled }) => {
    const { t } = useTranslation();
    const wrapRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(wrapRef);
    const W = Math.max(width, 280);
    const H = 280;
    const m = { l: 34, r: 10, t: 10, b: 28 };
    const P = profile.length ? profile[profile.length - 1].position : 1;
    // Not spread into Math.max: a long read has more quality values than
    // fit as arguments, and the RangeError took the viewer down (PA-210).
    const maxQ = Math.max(41, arrayMax(profile, p => p.p90), read ? arrayMax(read) : 0);
    const px = (pos: number) => m.l + ((pos - 0.5) / P) * (W - m.l - m.r);
    const py = (q: number) => m.t + (1 - q / maxQ) * (H - m.t - m.b);
    const bw = Math.max(1, ((W - m.l - m.r) / P) * 0.7);
    const xStep = niceStep(P, Math.max(2, Math.floor(W / 80)));
    const xTicks: number[] = [];
    for (let p = xStep; p <= P; p += xStep) xTicks.push(p);
    if (!xTicks.length || xTicks[0] !== 1) xTicks.unshift(1);
    const mean = profile.map(p => `${px(p.position).toFixed(1)},${py(p.mean).toFixed(1)}`).join(' ');
    const readLine = read ? Array.from(read.subarray(0, P), (q, i) => `${px(i + 1).toFixed(1)},${py(q).toFixed(1)}`).join(' ') : '';

    return (
        <div className="vw-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 'var(--space-6)' }}>
            <div className="vw-card">
                <div className="vw-card-label">{t('preview.sequence.qualityByPosition')}</div>
                <div ref={wrapRef} style={{ width: '100%', minWidth: 0 }}>
                    <svg width={W} height={H} style={{ display: 'block', color: 'var(--text-muted)' }} role="img" aria-label={t('preview.sequence.qualityByPosition')}>
                        <rect x={m.l} width={W - m.l - m.r} y={py(maxQ)} height={py(30) - py(maxQ)} fill={QUALITY_CHART.good} />
                        <rect x={m.l} width={W - m.l - m.r} y={py(30)} height={py(20) - py(30)} fill={QUALITY_CHART.fair} />
                        <rect x={m.l} width={W - m.l - m.r} y={py(20)} height={py(0) - py(20)} fill={QUALITY_CHART.poor} />
                        {[0, 10, 20, 30, 40].filter(q => q <= maxQ).map(q => (
                            <g key={q}>
                                <line x1={m.l} x2={W - m.r} y1={py(q)} y2={py(q)} stroke="currentColor" strokeOpacity={q === 20 || q === 30 ? 0.5 : 0.18} strokeDasharray={q === 20 || q === 30 ? '4 3' : undefined} />
                                <text x={m.l - 6} y={py(q) + 3} textAnchor="end" fill="currentColor" style={{ fontSize: 'var(--text-1)' }}>{q}</text>
                            </g>
                        ))}
                        {profile.map(p => (
                            <g key={p.position}>
                                <rect x={px(p.position) - Math.max(0.5, bw / 6)} width={Math.max(1, bw / 3)} y={py(p.p90)} height={Math.max(0.5, py(p.p10) - py(p.p90))} fill={QUALITY_CHART.whisker} />
                                <rect x={px(p.position) - bw / 2} width={bw} y={py(p.q3)} height={Math.max(1, py(p.q1) - py(p.q3))} fill={QUALITY_CHART.box} />
                                <rect x={px(p.position) - bw / 2} width={bw} y={py(p.median) - 0.75} height={1.5} fill={QUALITY_CHART.median} />
                            </g>
                        ))}
                        <polyline points={mean} fill="none" stroke={QUALITY_CHART.mean} strokeWidth={1.5} />
                        {readLine && <polyline points={readLine} fill="none" stroke={QUALITY_CHART.read} strokeWidth={1} strokeOpacity={0.9} />}
                        <line x1={m.l} x2={W - m.r} y1={H - m.b} y2={H - m.b} stroke="currentColor" strokeOpacity={0.5} />
                        {xTicks.map(p => (
                            <text key={p} x={px(p)} y={H - m.b + 14} textAnchor="middle" fill="currentColor" style={{ fontSize: 'var(--text-1)' }}>{p}</text>
                        ))}
                        <text x={(m.l + W - m.r) / 2} y={H - 2} textAnchor="middle" fill="currentColor" style={{ fontSize: 'var(--text-1)' }}>{t('preview.sequence.positionAxis')}</text>
                    </svg>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3) var(--space-6)', marginTop: 'var(--space-4)', fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-3)' }}><span className="vw-swatch" style={{ background: QUALITY_CHART.box }} />{t('preview.sequence.legendIqr')}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-3)' }}><span className="vw-swatch" style={{ background: QUALITY_CHART.whisker }} />{t('preview.sequence.legendP10P90')}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-3)' }}><span className="vw-swatch" style={{ background: QUALITY_CHART.median }} />{t('preview.sequence.legendMedian')}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-3)' }}><span className="vw-swatch" style={{ background: QUALITY_CHART.mean }} />{t('preview.sequence.legendMean')}</span>
                    {read && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-3)' }}><span className="vw-swatch" style={{ background: QUALITY_CHART.read }} />{t('preview.sequence.legendRead')}</span>}
                </div>
                <div className="vw-note" style={{ padding: 'var(--space-3) 0 0' }}>{t('preview.sequence.qualitySampled', { count: sampled })}</div>
            </div>
        </div>
    );
};

// ───────────────────────── Feature table ─────────────────────────

const FEATURE_PAGE = 200;
/** The type cell holds a button, so the rest of the row centres on it rather than hanging from the top. */
const MIDDLE: React.CSSProperties = { verticalAlign: 'middle' };

const FeaturePanel: React.FC<{
    record: SeqRecord;
    selected: number;
    onSelect: (i: number) => void;
    onShow: (i: number) => void;
    onCopy: (i: number) => void;
    copied: boolean;
}> = ({ record, selected, onSelect, onShow, onCopy, copied }) => {
    const { t } = useTranslation();
    const features = useMemo(() => record.features ?? [], [record]);
    const [typeFilter, setTypeFilter] = useState<string | null>(null);
    const [limit, setLimit] = useState(FEATURE_PAGE);
    const types = useMemo(() => {
        const m = new Map<string, number>();
        for (const f of features) m.set(f.type, (m.get(f.type) ?? 0) + 1);
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
    }, [features]);
    const rows = useMemo(() => features.map((f, i) => ({ f, i })).filter(({ f }) => !typeFilter || f.type === typeFilter), [features, typeFilter]);
    const sel = selected >= 0 ? features[selected] : null;

    return (
        <div className="vw-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
            <div style={{ padding: 'var(--space-5) var(--space-6) var(--space-3)' }}>
                <FeatureMap length={record.seq.length || record.length} features={features} selected={selected} onSelect={onSelect} />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', padding: '0 var(--space-6) var(--space-4)' }}>
                <button type="button" className={`ui-tab-btn${typeFilter === null ? ' is-active' : ''}`} onClick={() => { setTypeFilter(null); setLimit(FEATURE_PAGE); }}>
                    {t('preview.sequence.allTypes')} {fmt(features.length)}
                </button>
                {types.map(([type, count]) => (
                    <button key={type} type="button" className={`ui-tab-btn${typeFilter === type ? ' is-active' : ''}`} onClick={() => { setTypeFilter(type); setLimit(FEATURE_PAGE); }}>
                        <span className="vw-swatch" style={{ background: featureColor(type) }} /> {type} {fmt(count)}
                    </button>
                ))}
            </div>

            {sel && (
                <div className="vw-card" style={{ margin: '0 var(--space-6) var(--space-5)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap', marginBottom: 'var(--space-4)' }}>
                        <span className="vw-swatch" style={{ background: featureColor(sel.type) }} />
                        <strong>{sel.type}</strong>
                        <span style={{ color: 'var(--text-muted)' }}>{featureName(sel)}</span>
                        <span style={{ flex: 1 }} />
                        <button type="button" className="ui-tab-btn" onClick={() => onShow(selected)}>{t('preview.sequence.showInSequence')}</button>
                        {record.seq.length > 0 && (
                            <button type="button" className="ui-tab-btn" onClick={() => onCopy(selected)}>
                                {copied ? <Check size={13} /> : <Copy size={13} />} {t('preview.sequence.copyFeature')}
                            </button>
                        )}
                    </div>
                    <div className="vw-kv">
                        <span className="vw-kv-key">{t('preview.sequence.location')}</span>
                        <span className="vw-kv-value" style={{ fontFamily: 'var(--font-mono)' }}>{sel.location.text}</span>
                        <span className="vw-kv-key">{t('preview.sequence.strand')}</span>
                        <span className="vw-kv-value">{strandMark(sel.location.strand)}</span>
                        <span className="vw-kv-key">{t('preview.sequence.length')}</span>
                        <span className="vw-kv-value">{fmt(locationLength(sel.location))} {unitOf(record.alphabet)}</span>
                        {sel.qualifiers.map(([k, v], i) => (
                            <React.Fragment key={i}>
                                <span className="vw-kv-key">/{k}</span>
                                <span className="vw-kv-value" style={k === 'translation' ? { fontFamily: 'var(--font-mono)', wordBreak: 'break-all' } : undefined}>{v || '✓'}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    {sel.location.error && <div className="vw-note" style={{ padding: 'var(--space-3) 0 0' }}>{t('preview.sequence.locationError')}</div>}
                </div>
            )}

            <table className="vw-table vw-table--numeric">
                <thead>
                    <tr>
                        <th>{t('preview.sequence.type')}</th>
                        <th>{t('preview.sequence.location')}</th>
                        <th>{t('preview.sequence.strand')}</th>
                        <th>{t('preview.sequence.length')}</th>
                        <th>{t('preview.sequence.name')}</th>
                        <th>{t('preview.sequence.productNote')}</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.slice(0, limit).map(({ f, i }) => (
                        <tr key={i} style={i === selected ? { background: 'var(--surface-active)' } : undefined}>
                            <td style={MIDDLE}>
                                <button type="button" className={`vw-row${i === selected ? ' is-active' : ''}`} onClick={() => onSelect(i)}>
                                    <span className="vw-swatch" style={{ background: featureColor(f.type) }} />
                                    <span className="vw-row-name">{f.type}</span>
                                </button>
                            </td>
                            <td className="ui-text-ellipsis" style={{ ...MIDDLE, fontFamily: 'var(--font-mono)', maxWidth: 260 }} title={f.location.text}>{f.location.text}</td>
                            <td style={MIDDLE}>{strandMark(f.location.strand)}</td>
                            <td style={MIDDLE}>{fmt(locationLength(f.location))}</td>
                            <td style={MIDDLE}>{featureName(f)}</td>
                            <td className="ui-text-ellipsis" style={{ ...MIDDLE, maxWidth: 360 }} title={featureSummary(f)}>{featureSummary(f)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {rows.length > limit && (
                <div style={{ padding: 'var(--space-4) var(--space-6)' }}>
                    <button type="button" className="ui-tab-btn" onClick={() => setLimit(l => l + FEATURE_PAGE)}>
                        {t('preview.sequence.showMore', { count: Math.min(FEATURE_PAGE, rows.length - limit), rest: rows.length - limit })}
                    </button>
                </div>
            )}
            {!features.length && <div className="vw-note">{t('preview.sequence.noFeatures')}</div>}
        </div>
    );
};

// ───────────────────────── Viewer ─────────────────────────

const FRAMES: (Frame | 0)[] = [0, 1, 2, 3, -1, -2, -3];
const frameText = (f: Frame | 0) => (f > 0 ? `+${f}` : f < 0 ? `−${-f}` : '');

const SequencePreview: React.FC<SequencePreviewProps> = ({ fileUuid, filename, shareToken, compact = false, initialBytes }) => {
    const { t } = useTranslation();
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const [load, setLoad] = useState<LoadState | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                // Only the head of a big file is downloaded; the statistics
                // then cover a prefix. The whole file used to be read first (PA-211).
                const head = initialBytes ? null : await fetchHead(buildContentUrl(fileUuid, shareToken), MAX_SEQUENCE_BYTES);
                const bytes = initialBytes ?? head!.bytes;
                if (cancelled) return;
                // Let the loading pane paint before a long synchronous parse.
                await new Promise(r => setTimeout(r, 0));
                if (cancelled) return;
                const file = parseSequenceFile(bytes, DEFAULT_LIMITS, head?.truncated ?? false);
                if (!cancelled) setLoad({ key: loadKey, file });
            } catch (e) {
                if (cancelled) return;
                setLoad({ key: loadKey, error: e instanceof SequenceParseError ? e.code : e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => { cancelled = true; };
    }, [fileUuid, shareToken, loadKey, initialBytes]);

    const current = load && load.key === loadKey ? load : null;
    const file = current?.file ?? null;

    // Selection and view settings.
    const [sel, setSel] = useState<{ key: string; index: number } | null>(null);
    const selIndex = sel && sel.key === loadKey ? sel.index : 0;
    const record = file?.records[selIndex] ?? null;
    const recKey = `${loadKey}#${selIndex}`;

    const [tabPref, setTab] = useState<Tab | null>(null);
    const hasQuality = file?.format === 'fastq';
    const hasFeatures = !!file && file.format === 'genbank';
    const defaultTab: Tab = file && (file.format === 'fastq' || file.records.length > 1) ? 'overview' : 'sequence';
    const tab: Tab = tabPref && (tabPref !== 'quality' || hasQuality) && (tabPref !== 'features' || hasFeatures) ? tabPref : defaultTab;

    const [colour, setColour] = useState(true);
    const [revcomp, setRevcomp] = useState(false);
    const [frame, setFrame] = useState<Frame | 0>(0);
    const [motif, setMotif] = useState('');
    const [iupac, setIupac] = useState(true);
    const [feat, setFeat] = useState<{ rec: string; i: number } | null>(null);
    const selectedFeature = feat && feat.rec === recKey ? feat.i : -1;
    const [jump, setJump] = useState<{ pos: number; key: string } | null>(null);
    const [copied, setCopied] = useState<string | null>(null);

    const alphabet: Alphabet = record?.alphabet ?? 'dna';
    const nuc = isNuc(alphabet);
    const rna = alphabet === 'rna';
    const showRev = revcomp && nuc;

    const displaySeq = useMemo(() => {
        if (!record) return new Uint8Array(0);
        return showRev ? reverseComplement(record.seq, rna) : record.seq;
    }, [record, showRev, rna]);
    const displayQual = useMemo(() => {
        if (!record?.qual) return null;
        return showRev ? record.qual.slice().reverse() : record.qual;
    }, [record, showRev]);
    const track = useMemo(() => (nuc && frame !== 0 && displaySeq.length ? translationTrack(displaySeq, frame, rna) : null), [nuc, frame, displaySeq, rna]);

    const L = record?.seq.length ?? 0;
    /** Forward [a, b) -> displayed [a, b), and its inverse (the same map). */
    const flip = useMemo(() => (a: number, b: number): [number, number] => (showRev ? [L - b, L - a] : [a, b]), [showRev, L]);

    const featureSpans = useMemo(() => {
        const f = selectedFeature >= 0 ? record?.features?.[selectedFeature] : undefined;
        if (!f) return undefined;
        return f.location.spans.filter(s => !s.remote).map(s => flip(s.start - 1, s.end));
    }, [record, selectedFeature, flip]);

    const deferredMotif = useDeferredValue(motif);
    const matches = useMemo(() => (deferredMotif.trim() && displaySeq.length ? findMotif(displaySeq, deferredMotif, { iupac: iupac && nuc }) : null), [displaySeq, deferredMotif, iupac, nuc]);
    const matchKey = `${recKey}|${deferredMotif}|${iupac}|${showRev}`;
    const [cur, setCur] = useState<{ key: string; i: number }>({ key: '', i: 0 });
    const curIdx = cur.key === matchKey ? cur.i : 0;
    const matchCount = matches?.starts.length ?? 0;

    const matchFocus = useMemo(
        () => (matches && matchCount ? { pos: matches.starts[curIdx], key: `${matchKey}:${curIdx}` } : null),
        [matches, matchCount, curIdx, matchKey],
    );

    const stepMatch = (d: number) => {
        if (!matchCount) return;
        setCur({ key: matchKey, i: (curIdx + d + matchCount) % matchCount });
    };

    const selectFeature = (i: number) => setFeat({ rec: recKey, i });
    const showFeature = (i: number) => {
        const f = record?.features?.[i];
        if (!f) return;
        selectFeature(i);
        const [a] = flip(f.location.start - 1, f.location.end);
        setJump(j => ({ pos: a, key: String(Number(j?.key ?? 0) + 1) }));
        setTab('sequence');
    };

    const flashCopied = (what: string) => {
        setCopied(what);
        window.setTimeout(() => setCopied(c => (c === what ? null : c)), 1500);
    };
    const copySequence = async () => {
        if (!displaySeq.length) return;
        if (await copyTextToClipboard(bytesToString(displaySeq))) flashCopied('seq');
    };
    const copyFeature = async (i: number) => {
        const f = record?.features?.[i];
        if (!f || !record) return;
        if (await copyTextToClipboard(bytesToString(extractSpans(record.seq, f.location.spans, rna)))) flashCopied('feature');
    };

    const profile = useMemo(() => (file?.format === 'fastq' ? qualityProfile(file.stats.posHist, file.stats.maxPosition) : []), [file]);

    // ── render ──
    const errorText = (code: string) => {
        switch (code) {
            case 'EMPTY': return t('preview.sequence.errorEmpty');
            case 'NOT_SEQUENCE': return t('preview.sequence.errorNotSequence');
            case 'GZIP': return t('preview.sequence.errorGzip');
            case 'BINARY': return t('preview.sequence.errorBinary');
            case 'NO_RECORDS': return t('preview.sequence.errorNoRecords');
            default: return t('preview.sequence.errorLoad', { message: code });
        }
    };

    if (!current) return <div ref={rootRef} className="vw-shell"><StatusPane tone="loading">{t('preview.sequence.parsing')}</StatusPane></div>;
    if (current.error || !file) return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{errorText(current.error ?? '')}</StatusPane></div>;

    const notes: string[] = [];
    if (file.recordsCut) notes.push(t('preview.sequence.noteRecordsCut', { shown: fmt(file.records.length), total: fmt(file.stats.recordCount) }));
    if (file.residuesCut) notes.push(t('preview.sequence.noteResiduesCut'));
    if (file.stoppedEarly) notes.push(t('preview.sequence.noteStoppedEarly', { records: fmt(file.stats.recordCount) }));
    for (const w of file.warnings) notes.push(warningText(t, w));

    const tabItems: { key: Tab; label: string }[] = [
        { key: 'overview', label: t('preview.sequence.tabOverview') },
        { key: 'sequence', label: t('preview.sequence.tabSequence') },
        ...(hasQuality ? [{ key: 'quality' as Tab, label: t('preview.sequence.tabQuality') }] : []),
        ...(hasFeatures ? [{ key: 'features' as Tab, label: t('preview.sequence.tabFeatures') }] : []),
    ];

    const legend = residueLegend(alphabet);
    const grid = record && (
        <SequenceGrid
            record={record}
            seq={displaySeq}
            qual={displayQual}
            alphabet={alphabet}
            colour={colour}
            track={track}
            frameLabel={frameText(frame)}
            featureSpans={featureSpans}
            matches={matches}
            currentMatch={curIdx}
            matchFocus={matchFocus}
            jumpFocus={jump}
            map={record.features?.length ? { features: record.features, selected: selectedFeature, onSelect: selectFeature, toForward: flip } : undefined}
            compact={compact}
            narrow={narrow}
        />
    );

    if (compact) {
        return <div ref={rootRef} className="vw-shell" style={{ minHeight: '250px' }}>{grid}</div>;
    }

    const multi = file.records.length > 1;
    const panelOpen = panel.open && multi;

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: '400px' }}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Dna size={15} />
                <span className="vw-bar-title">{filename}</span>
                {!narrow && (
                    <span className="vw-bar-note">
                        {FORMAT_LABEL[file.format]} · {alphabetLabel(t, file.alphabet)} · {t('preview.sequence.recordsCount', { formatted: fmt(file.stats.recordCount) })}
                    </span>
                )}
                <div className="vw-bar-tabs">
                    <ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} />
                </div>
                {multi && (
                    <div className="vw-bar-actions">
                        <button type="button" onClick={panel.toggle} title={t('preview.sequence.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                            <PanelRight size={13} />
                        </button>
                    </div>
                )}
            </div>
            {notes.length > 0 && <div className="vw-note vw-note--ruled">{notes.join(' · ')}</div>}

            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    {tab === 'overview' && <Overview file={file} record={record} />}

                    {tab === 'sequence' && record && (
                        <>
                            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                                <span className="vw-bar-title" title={record.description}>
                                    {record.id || t('preview.sequence.unnamed')}
                                    {!narrow && record.description && <span style={{ color: 'var(--text-muted)' }}> {record.description}</span>}
                                </span>
                                <span className="vw-bar-note">
                                    {fmt(record.length)} {unitOf(alphabet)}
                                    {record.gc != null && <> · GC {pct(record.gc)}</>}
                                    {showRev && <> · {t('preview.sequence.reverseShown')}</>}
                                </span>
                            </div>
                            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap', minWidth: 0 }}>
                                    <button type="button" className={`ui-tab-btn${colour ? ' is-active' : ''}`} onClick={() => setColour(c => !c)} title={t('preview.sequence.colour')}>
                                        <Palette size={13} /> {t('preview.sequence.colour')}
                                    </button>
                                    {nuc && (
                                        <button type="button" className={`ui-tab-btn${revcomp ? ' is-active' : ''}`} onClick={() => setRevcomp(r => !r)} title={t('preview.sequence.revcompHint')}>
                                            <ArrowLeftRight size={13} /> {t('preview.sequence.revcomp')}
                                        </button>
                                    )}
                                    {nuc && (
                                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', color: 'var(--text-muted)' }}>
                                            {t('preview.sequence.translate')}
                                            <select className="vw-field" value={frame} onChange={e => setFrame(Number(e.target.value) as Frame | 0)}>
                                                {FRAMES.map(f => <option key={f} value={f}>{f === 0 ? t('preview.sequence.translateOff') : frameText(f)}</option>)}
                                            </select>
                                        </label>
                                    )}
                                    <button type="button" className="ui-tab-btn" onClick={copySequence} title={t('preview.sequence.copySequence')} disabled={!displaySeq.length}>
                                        {copied === 'seq' ? <Check size={13} /> : <Copy size={13} />}{!narrow && <> {t('preview.sequence.copySequence')}</>}
                                    </button>
                                </div>
                                <div className="vw-bar-actions">
                                    <Search size={13} />
                                    <input
                                        className="vw-field"
                                        style={{ width: narrow ? '9em' : '12em', fontFamily: 'var(--font-mono)' }}
                                        value={motif}
                                        onChange={e => setMotif(e.target.value)}
                                        onKeyDown={e => { if (e.key === 'Enter') stepMatch(e.shiftKey ? -1 : 1); }}
                                        placeholder={t('preview.sequence.motifPlaceholder')}
                                        aria-label={t('preview.sequence.motif')}
                                    />
                                    {nuc && (
                                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', color: 'var(--text-muted)' }} title={t('preview.sequence.iupacHint')}>
                                            <input type="checkbox" checked={iupac} onChange={e => setIupac(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                                            IUPAC
                                        </label>
                                    )}
                                    {deferredMotif.trim() && (
                                        <span className="vw-bar-note">
                                            {matches?.invalid ? t('preview.sequence.motifInvalid') : matchCount ? `${curIdx + 1} / ${fmt(matchCount)}${matches?.capped ? '+' : ''}` : t('preview.sequence.noMatches')}
                                        </span>
                                    )}
                                    <button type="button" className="ui-tab-btn" onClick={() => stepMatch(-1)} disabled={!matchCount} title={t('preview.sequence.prevMatch')}><ChevronUp size={13} /></button>
                                    <button type="button" className="ui-tab-btn" onClick={() => stepMatch(1)} disabled={!matchCount} title={t('preview.sequence.nextMatch')}><ChevronDown size={13} /></button>
                                </div>
                            </div>
                            {colour && !narrow && (
                                <div className="vw-note vw-note--ruled" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2) var(--space-5)' }}>
                                    {legend.map(([k, c]) => (
                                        <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                            <span className="vw-swatch" style={{ background: c }} />
                                            {alphabet === 'protein' ? aaClassLabel(t, k) : k}
                                        </span>
                                    ))}
                                    {record.qual && <span>{t('preview.sequence.qualityUnder')}</span>}
                                    {record.seqTruncated && <span>{t('preview.sequence.seqTruncated', { shown: fmt(record.seq.length) })}</span>}
                                </div>
                            )}
                            {grid}
                        </>
                    )}

                    {tab === 'quality' && (
                        <QualityChart profile={profile} read={record?.qual ?? null} sampled={Math.min(file.stats.sampledReads, file.stats.recordCount)} />
                    )}

                    {tab === 'features' && record && (
                        <FeaturePanel
                            record={record}
                            selected={selectedFeature}
                            onSelect={selectFeature}
                            onShow={showFeature}
                            onCopy={copyFeature}
                            copied={copied === 'feature'}
                        />
                    )}
                </div>

                {panelOpen && (
                    <>
                        {narrow && <div className="vw-scrim" onClick={panel.close} />}
                        <aside className={narrow ? 'vw-panel vw-panel--stack vw-panel--drawer' : 'vw-panel vw-panel--stack vw-panel--wide'}>
                            <RecordList
                                records={file.records}
                                selected={selIndex}
                                onSelect={i => { setSel({ key: loadKey, index: i }); if (narrow) panel.close(); }}
                            />
                        </aside>
                    </>
                )}
            </div>
        </div>
    );
};

export default SequencePreview;
