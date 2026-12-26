import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleDot } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { PlasmidError, parsePlasmid, type Plasmid, type PlasmidFeature } from './lifeSci/snapgene';
import { PLASMID_PRIMER, featureColor } from './lifeSci/palette';
import styles from './PlasmidMapPreview.module.css';

// SnapGene `.dna` plasmid maps: a circular (or linear) map with the features
// as arrows in lanes, the feature list beside it, and the sequence.

interface PlasmidMapPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const SEQ_SHOWN = 200_000;
const SIZE = 640;
const C = SIZE / 2;
const R = 220;
const LANE = 16;

type Tab = 'map' | 'sequence';
type Shape = 'circular' | 'linear';
type Loaded = { key: string; plasmid?: Plasmid; error?: string };

const usable = (hex: string | null): string | null => {
    const m = hex ? /^#([0-9a-f]{6})$/i.exec(hex) : null;
    if (!m) return null;
    const n = parseInt(m[1], 16);
    const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    return lum > 0.85 || lum < 0.08 ? null : hex;
};

const colorOf = (f: PlasmidFeature) => usable(f.color) ?? featureColor(f.type);
const span = (f: PlasmidFeature) => f.segments.reduce((n, [a, b]) => n + (b - a), 0);

/** Lane per feature: the first lane whose last feature ended before this one starts (`reach` pushes that end on, for a label set beside the bar). */
function lanes(features: PlasmidFeature[], reach?: (i: number) => number): number[] {
    const order = features.map((_, i) => i).sort((a, b) => features[a].segments[0][0] - features[b].segments[0][0]);
    const ends: number[] = [];
    const out = new Array<number>(features.length).fill(0);
    for (const i of order) {
        const [a] = features[i].segments[0];
        const b = Math.max(...features[i].segments.map(s => s[1])) + (reach?.(i) ?? 0);
        let l = ends.findIndex(e => e <= a);
        if (l < 0) { l = ends.length; ends.push(0); }
        ends[l] = b;
        out[i] = l;
    }
    return out;
}

const polar = (pos: number, len: number, r: number): [number, number] => {
    const a = (pos / len) * 2 * Math.PI - Math.PI / 2;
    return [C + r * Math.cos(a), C + r * Math.sin(a)];
};

const arc = (a: number, b: number, len: number, r: number): string => {
    const [x0, y0] = polar(a, len, r);
    const [x1, y1] = polar(b, len, r);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 ${b - a > len / 2 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
};

/** A small triangle at one end of an arc, pointing along the strand. */
const head = (pos: number, dir: 1 | -1, len: number, r: number): string => {
    const tip = polar(pos + dir * Math.max(len / 120, 1), len, r);
    const base1 = polar(pos, len, r - LANE * 0.75);
    const base2 = polar(pos, len, r + LANE * 0.75);
    return `M${base1[0].toFixed(1)} ${base1[1].toFixed(1)}L${tip[0].toFixed(1)} ${tip[1].toFixed(1)}L${base2[0].toFixed(1)} ${base2[1].toFixed(1)}Z`;
};

const niceStep = (len: number): number => {
    const raw = len / 10;
    const pow = 10 ** Math.floor(Math.log10(raw));
    const f = raw / pow;
    return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * pow;
};

/** Approximate width of a label in map units (the map scales with its pane, so this is only for placement). */
const textWidth = (text: string) => text.length * 7.5;
const LABEL_GAP = 15;

interface Label { index: number; text: string; right: boolean; x: number; y: number; from: [number, number]; elbow: [number, number] }

/**
 * Labels in two columns outside the arrows, each joined to its feature by a line. A label wants the height of
 * its feature; where that would overlap the one before it is moved down (and back up at the bottom), so the
 * names never sit on an arrow or on each other.
 */
function placeLabels(plasmid: Plasmid, shown: number[], edge: number, labelR: number): Label[] {
    const len = plasmid.sequence.length;
    const items = shown.map((index) => {
        const f = plasmid.features[index];
        const seg = f.segments[0];
        const mid = (seg[0] + seg[1]) / 2;
        const theta = (mid / len) * 2 * Math.PI - Math.PI / 2;
        return { index, text: f.name || f.type, right: Math.cos(theta) >= 0, y: C + labelR * Math.sin(theta), from: polar(mid, len, edge) };
    });
    const out: Label[] = [];
    for (const right of [true, false]) {
        const side = items.filter((it) => it.right === right).sort((a, b) => a.y - b.y);
        const ys = side.map((it) => it.y);
        for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + LABEL_GAP);
        const bottom = C + labelR + LABEL_GAP;
        for (let i = ys.length - 1; i >= 0; i--) {
            const limit = i === ys.length - 1 ? bottom : ys[i + 1] - LABEL_GAP;
            if (ys[i] > limit) ys[i] = limit;
        }
        side.forEach((it, i) => {
            const y = ys[i];
            const dx = Math.sqrt(Math.max(labelR * labelR - (y - C) * (y - C), (labelR * 0.4) ** 2));
            const x = C + (right ? dx : -dx);
            out.push({ index: it.index, text: it.text, right, x, y, from: it.from, elbow: [x + (right ? -6 : 6), y] });
        });
    }
    return out;
}

const CircularMap: React.FC<{ plasmid: Plasmid; selected: number; onSelect: (i: number) => void; name: string }> = ({ plasmid, selected, onSelect, name }) => {
    const len = plasmid.sequence.length;
    const lane = useMemo(() => lanes(plasmid.features), [plasmid.features]);
    const step = niceStep(len);
    const ticks: number[] = [];
    for (let p = 0; p < len; p += step) ticks.push(p);
    const maxLane = Math.max(0, ...lane);
    // Outer edge of the outermost arrow, then the radius the labels hang at.
    const edge = R + 22 + maxLane * (LANE + 3) + LANE * 0.75;
    const labelR = edge + 14;
    const shownLabels = useMemo(() => {
        const all = plasmid.features.map((_, i) => i);
        // Many features: the long ones and the selected one, so the columns stay readable.
        return all.length <= 28 ? all : all.filter((i) => i === selected || span(plasmid.features[i]) / len > 0.012);
    }, [plasmid.features, selected, len]);
    const labels = useMemo(() => placeLabels(plasmid, shownLabels, edge, labelR), [plasmid, shownLabels, edge, labelR]);
    let minX = C - labelR - 10, maxX = C + labelR + 10, minY = C - labelR - 14, maxY = C + labelR + 14;
    for (const l of labels) {
        const w = textWidth(l.text) + 8;
        if (l.right) maxX = Math.max(maxX, l.x + w); else minX = Math.min(minX, l.x - w);
        minY = Math.min(minY, l.y - 10);
        maxY = Math.max(maxY, l.y + 10);
    }
    return (
        <svg className={styles.map} viewBox={`${minX.toFixed(0)} ${minY.toFixed(0)} ${(maxX - minX).toFixed(0)} ${(maxY - minY).toFixed(0)}`} role="group" aria-label={name}>
            <circle className={styles.backbone} cx={C} cy={C} r={R} />
            {ticks.map(p => {
                const [x0, y0] = polar(p, len, R - 6);
                const [x1, y1] = polar(p, len, R + 6);
                const [tx, ty] = polar(p, len, R - 18);
                return (
                    <g key={p}>
                        <path className={styles.tick} d={`M${x0.toFixed(1)} ${y0.toFixed(1)}L${x1.toFixed(1)} ${y1.toFixed(1)}`} />
                        {p > 0 && <text className={styles.tickText} x={tx} y={ty} textAnchor="middle" dominantBaseline="middle">{p}</text>}
                    </g>
                );
            })}
            {plasmid.primers.flatMap((pr, i) => pr.sites.map((s, k) => (
                <path key={`${i}-${k}`} className={styles.primer} d={arc(s.start, s.end, len, R - 30)} style={{ stroke: PLASMID_PRIMER }} />
            )))}
            {labels.map((l) => (
                <path key={`leader-${l.index}`} className={l.index === selected ? styles.leaderSelected : styles.leader} d={`M${l.from[0].toFixed(1)} ${l.from[1].toFixed(1)}L${l.elbow[0].toFixed(1)} ${l.elbow[1].toFixed(1)}L${(l.x + (l.right ? -2 : 2)).toFixed(1)} ${l.y.toFixed(1)}`} />
            ))}
            {plasmid.features.map((f, i) => {
                const r = R + 22 + lane[i] * (LANE + 3);
                const col = colorOf(f);
                const sel = i === selected;
                return (
                    <g
                        key={i} role="button" tabIndex={0} aria-pressed={sel} aria-label={`${f.name} ${f.type}`} className={styles.feature}
                        onClick={() => onSelect(sel ? -1 : i)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(sel ? -1 : i); } }}
                    >
                        <title>{`${f.name} (${f.type}) ${f.segments.map(([a, b]) => `${a + 1}..${((b - 1) % len) + 1}`).join(', ')}`}</title>
                        {f.segments.map(([a, b], k) => (
                            <path key={k} className={sel ? styles.arcSelected : styles.arc} d={arc(a, Math.max(a + 0.5, b), len, r)} style={{ stroke: col }} />
                        ))}
                        {f.strand !== 0 && (() => {
                            const seg = f.strand === 1 ? f.segments[f.segments.length - 1] : f.segments[0];
                            return <path d={head(f.strand === 1 ? seg[1] : seg[0], f.strand, len, r)} style={{ fill: col }} />;
                        })()}
                    </g>
                );
            })}
            {labels.map((l) => (
                <text key={`label-${l.index}`} className={l.index === selected ? styles.labelSelected : styles.label} x={l.x} y={l.y} textAnchor={l.right ? 'start' : 'end'} dominantBaseline="middle">{l.text}</text>
            ))}
            <text className={styles.centerName} x={C} y={C - 10} textAnchor="middle">{name}</text>
            <text className={styles.centerSize} x={C} y={C + 14} textAnchor="middle">{len.toLocaleString()} bp</text>
        </svg>
    );
};

const LINEAR_W = 1000;
const featureText = (f: PlasmidFeature) => f.name || f.type;
const barEnd = (f: PlasmidFeature, len: number) => Math.min(len, Math.max(...f.segments.map(s => s[1])));
/** A bar wide enough for its name carries it; a shorter one gets the name to its right. */
const nameFits = (f: PlasmidFeature, len: number) => ((barEnd(f, len) - f.segments[0][0]) / len) * LINEAR_W >= textWidth(featureText(f)) + 8;

const LinearMap: React.FC<{ plasmid: Plasmid; selected: number; onSelect: (i: number) => void; name: string }> = ({ plasmid, selected, onSelect, name }) => {
    const len = plasmid.sequence.length;
    const W = LINEAR_W;
    const x = (p: number) => (p / len) * W;
    // The lane stays taken for as long as a name set to the right of its bar runs.
    const lane = useMemo(
        () => lanes(plasmid.features, (i) => (nameFits(plasmid.features[i], len) ? 0 : ((textWidth(featureText(plasmid.features[i])) + 8) / W) * len)),
        [plasmid.features, len, W],
    );
    const rows = Math.max(1, ...lane.map(l => l + 1));
    const step = niceStep(len);
    const ticks: number[] = [];
    for (let p = 0; p <= len; p += step) ticks.push(p);
    const H = 40 + rows * (LANE + 6);
    let width = W;
    for (const f of plasmid.features) if (!nameFits(f, len)) width = Math.max(width, x(barEnd(f, len)) + 4 + textWidth(featureText(f)) + 4);
    return (
        <svg className={styles.linear} viewBox={`0 0 ${width.toFixed(0)} ${H}`} preserveAspectRatio="xMidYMin meet" role="group" aria-label={name}>
            <path className={styles.backbone} d={`M0 20H${W}`} />
            {ticks.map(p => (
                <g key={p}>
                    <path className={styles.tick} d={`M${x(p)} 14V26`} />
                    <text className={styles.tickText} x={Math.min(W - 10, Math.max(10, x(p)))} y={10} textAnchor="middle">{p}</text>
                </g>
            ))}
            {plasmid.features.map((f, i) => {
                const y = 34 + lane[i] * (LANE + 6);
                const col = colorOf(f);
                const sel = i === selected;
                const a = f.segments[0][0];
                const b = barEnd(f, len);
                const fits = nameFits(f, len);
                return (
                    <g
                        key={i} role="button" tabIndex={0} aria-pressed={sel} aria-label={`${f.name} ${f.type}`} className={styles.feature}
                        onClick={() => onSelect(sel ? -1 : i)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(sel ? -1 : i); } }}
                    >
                        <title>{`${f.name} (${f.type}) ${a + 1}..${b}`}</title>
                        <rect className={sel ? styles.barSelected : styles.bar} x={x(a)} y={y} width={Math.max(2, x(b) - x(a))} height={LANE} style={{ fill: col }} />
                        {fits
                            ? <text className={styles.barText} x={(x(a) + x(b)) / 2} y={y + LANE / 2} textAnchor="middle" dominantBaseline="middle">{featureText(f)}</text>
                            : <text className={styles.barTextOutside} x={Math.max(x(b), x(a) + 2) + 4} y={y + LANE / 2} textAnchor="start" dominantBaseline="middle">{featureText(f)}</text>}
                    </g>
                );
            })}
        </svg>
    );
};

const PlasmidMapPreview: React.FC<PlasmidMapPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const rootRef = useRef<HTMLDivElement>(null);
    const narrow = useElementWidth(rootRef) < NARROW_BREAKPOINT;
    const [load, setLoad] = useState<Loaded | null>(null);
    const [tab, setTab] = useState<Tab>('map');
    const [shape, setShape] = useState<Shape | null>(null);
    const [selected, setSelected] = useState(-1);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(url, MAX_BYTES, { signal });
                const plasmid = parsePlasmid(head.bytes, filename);
                if (!signal.aborted) setLoad({ key: loadKey, plasmid });
            } catch (e) {
                if (!signal.aborted) setLoad({ key: loadKey, error: e instanceof PlasmidError ? e.code : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [url, filename, loadKey]);

    const cur = load && load.key === loadKey ? load : null;
    const plasmid = cur?.plasmid;
    const name = filename.replace(/\.[^.]+$/, '');
    const seqText = useMemo(() => {
        if (!plasmid) return '';
        const s = plasmid.sequence.slice(0, SEQ_SHOWN);
        const lines: string[] = [];
        for (let i = 0; i < s.length; i += 60) {
            const chunk = s.slice(i, i + 60).replace(/(.{10})(?=.)/g, '$1 ');
            lines.push(`${String(i + 1).padStart(8)}  ${chunk}`);
        }
        return lines.join('\n');
    }, [plasmid]);

    if (!cur) return <div ref={rootRef} className="vw-shell"><StatusPane tone="loading">{t('preview.lifeSci.parsing')}</StatusPane></div>;
    if (cur.error || !plasmid) {
        const known = cur.error === 'notSnapGene' || cur.error === 'notXdna' || cur.error === 'noSequence';
        return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{known ? t(`preview.lifeSci.err_${cur.error}`) : t('preview.lifeSci.errOther', { message: cur.error ?? '' })}</StatusPane></div>;
    }
    const effShape: Shape = shape ?? (plasmid.circular ? 'circular' : 'linear');
    const sel = plasmid.features[selected];
    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <CircleDot size={15} />
                <span className="vw-bar-title">{filename}</span>
                {!narrow && <span className="vw-bar-note">{plasmid.sequence.length.toLocaleString()} bp · {t(plasmid.circular ? 'preview.lifeSci.circular' : 'preview.lifeSci.linear')} · GC {(plasmid.gc * 100).toFixed(1)}%</span>}
                <div className="vw-bar-tabs">
                    <ViewModeTabs active={tab} onChange={setTab} stretch={narrow} items={[{ key: 'map', label: t('preview.lifeSci.tabMap') }, { key: 'sequence', label: t('preview.lifeSci.tabSequence') }]} />
                </div>
                {tab === 'map' && (
                    <div className="vw-bar-actions">
                        <ViewModeTabs active={effShape} onChange={setShape} items={[{ key: 'circular', label: t('preview.lifeSci.circular') }, { key: 'linear', label: t('preview.lifeSci.linear') }]} />
                    </div>
                )}
            </div>
            {tab === 'sequence' ? (
                <div className="vw-scroll">
                    <pre className={styles.pre}>{seqText}</pre>
                    {plasmid.sequence.length > SEQ_SHOWN && <div className="vw-note">{t('preview.lifeSci.seqTruncated', { count: SEQ_SHOWN })}</div>}
                </div>
            ) : (
                <div className={narrow ? styles.bodyNarrow : styles.body}>
                    <div className={`vw-scroll ${styles.mapPane}`}>
                        {effShape === 'circular'
                            ? <CircularMap plasmid={plasmid} selected={selected} onSelect={setSelected} name={name} />
                            : <LinearMap plasmid={plasmid} selected={selected} onSelect={setSelected} name={name} />}
                        {!plasmid.circular && effShape === 'circular' && <div className="vw-note">{t('preview.lifeSci.linearAsCircle')}</div>}
                    </div>
                    <div className={`vw-scroll ${styles.side}`}>
                        {plasmid.description && <div className="vw-note">{plasmid.description}</div>}
                        <div className="vw-section">{t('preview.lifeSci.features')}<span className={styles.spacer} /><span>{plasmid.features.length}</span></div>
                        {plasmid.features.map((f, i) => (
                            <button key={i} type="button" className={`vw-row${i === selected ? ' is-active' : ''}`} onClick={() => setSelected(i === selected ? -1 : i)}>
                                <span className="vw-swatch" style={{ background: colorOf(f) }} />
                                <span className="vw-row-name ui-text-ellipsis" title={f.name}>{f.name || f.type}</span>
                                <span className="vw-row-count">{f.segments[0][0] + 1}..{Math.min(plasmid.sequence.length, f.segments[f.segments.length - 1][1])}{f.strand === 1 ? ' →' : f.strand === -1 ? ' ←' : ''}</span>
                            </button>
                        ))}
                        {sel && (
                            <div className="vw-kv">
                                <span className="vw-kv-key">{t('preview.lifeSci.featType')}</span><span className="vw-kv-value">{sel.type}</span>
                                <span className="vw-kv-key">{t('preview.lifeSci.featLength')}</span><span className="vw-kv-value">{span(sel).toLocaleString()} bp</span>
                                {sel.qualifiers.slice(0, 12).map(([k, v], i) => <React.Fragment key={i}><span className="vw-kv-key">{k}</span><span className="vw-kv-value">{v}</span></React.Fragment>)}
                            </div>
                        )}
                        {plasmid.primers.length > 0 && (
                            <>
                                <div className="vw-section">{t('preview.lifeSci.primers')}<span className={styles.spacer} /><span>{plasmid.primers.length}</span></div>
                                {plasmid.primers.map((pr, i) => (
                                    <div key={i} className={styles.primerRow}>
                                        <span className={styles.primerSwatch} style={{ background: PLASMID_PRIMER }} />
                                        <span>{pr.name}</span>
                                        <span className={styles.primerSeq}>{pr.sequence}</span>
                                    </div>
                                ))}
                            </>
                        )}
                        <div className="vw-note">{plasmid.version ? t('preview.lifeSci.snapGeneNote', { version: plasmid.version }) : t('preview.lifeSci.xdnaNote')}</div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default PlasmidMapPreview;
