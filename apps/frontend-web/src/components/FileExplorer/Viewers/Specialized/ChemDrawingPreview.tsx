import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlaskConical, Maximize2, Minus, Plus } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { BOND, LABEL_RADIUS, type PreparedAtom, type PreparedDrawing } from './chemDraw/model';
import { CHEM_LIMITS, parseChem, type ChemFile } from './chemDraw/parse';
import { labelInk } from './chemDraw/palette';
import styles from './ChemDrawingPreview.module.css';

// Chemical structure diagrams: CDXML / CDX (ChemDraw), MRV (Marvin), RXN
// (reactions), SMILES and InChI. A drawing the file carries is drawn as the
// chemist laid it out; SMILES and InChI get a computed 2D layout.

interface ChemDrawingPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type View = 'diagram' | 'source';

interface Loaded {
    key: string;
    file: ChemFile | null;
    source: string | null;
    error: string | null;
}

const FORMAT_LABEL: Record<ChemFile['format'], string> = {
    cdxml: 'CDXML', cdx: 'CDX', mrv: 'MRV', rxn: 'RXN', smiles: 'SMILES', inchi: 'InChI',
};

/** Rows the entry list renders; a SMILES file can hold thousands of lines. */
const LIST_CAP = 1000;
/** Source text shown in the "source" view. */
const SOURCE_CAP = 512 * 1024;

const ZOOMS = [0.4, 0.6, 0.8, 1, 1.5, 2, 3, 4];

const FS = BOND * 0.55;
const SW = BOND * 0.055;
const GAP = BOND * 0.16;
const MARGIN = BOND;
const CHAR_W = FS * 0.6;

const SUBSCRIPT_DY = FS * 0.24;

/** Label runs: digits after the first character are subscripts (NH2, CO2Me). */
function labelRuns(text: string): { t: string; sub: boolean }[] {
    return text.split(/(\d+)/).filter(Boolean).map((t, i) => ({ t, sub: i > 0 && /^\d+$/.test(t) }));
}

const chargeText = (q: number) => (q === 0 ? '' : q > 0 ? (q === 1 ? '+' : `${q}+`) : (q === -1 ? '−' : `${-q}−`));

function AtomLabel({ a }: { a: PreparedAtom }) {
    if (a.text === null) return null;
    const idx = a.el === '*' ? 0 : Math.max(0, a.text.indexOf(a.el));
    const x = a.x - (idx + Math.min(a.el.length, 2) / 2) * CHAR_W;
    const runs = labelRuns(a.text);
    const charge = chargeText(a.charge);
    const ink = labelInk(a.el);
    const last = runs[runs.length - 1];
    return (
        <text x={x} y={a.y + FS * 0.35} fontSize={FS} className={styles.label} style={ink ? { fill: ink } : undefined}>
            {runs.map((r, i) => {
                // A subscript drops the baseline; the run after it climbs back.
                const dy = r.sub ? SUBSCRIPT_DY : runs[i - 1]?.sub ? -SUBSCRIPT_DY : undefined;
                return <tspan key={i} dy={dy} fontSize={r.sub ? FS * 0.75 : undefined}>{r.t}</tspan>;
            })}
            {charge && <tspan dy={last?.sub ? -SUBSCRIPT_DY - FS * 0.35 : -FS * 0.35} fontSize={FS * 0.7}>{charge}</tspan>}
        </text>
    );
}

function Bonds({ d }: { d: PreparedDrawing }) {
    const nbrs = useMemo(() => {
        const n: number[][] = d.atoms.map(() => []);
        for (const b of d.bonds) { n[b.a].push(b.b); n[b.b].push(b.a); }
        return n;
    }, [d]);
    const out: React.ReactNode[] = [];
    d.bonds.forEach((b, i) => {
        const A = d.atoms[b.a], B = d.atoms[b.b];
        const len = Math.hypot(B.x - A.x, B.y - A.y);
        if (len < 1e-6) return;
        const ux = (B.x - A.x) / len, uy = (B.y - A.y) / len;
        const nx = -uy, ny = ux;
        const ta = A.text !== null ? LABEL_RADIUS * 1.15 : 0;
        const tb = B.text !== null ? LABEL_RADIUS * 1.15 : 0;
        const x1 = A.x + ux * ta, y1 = A.y + uy * ta, x2 = B.x - ux * tb, y2 = B.y - uy * tb;
        const line = (k: string, off: number, shorten = 0, className = styles.bond, dash?: string) => (
            <line
                key={k} className={className} strokeWidth={SW} strokeDasharray={dash}
                x1={x1 + nx * off + ux * shorten} y1={y1 + ny * off + uy * shorten}
                x2={x2 + nx * off - ux * shorten} y2={y2 + ny * off - uy * shorten}
            />
        );
        // Which side the other bonds of both ends lie on: the double bond's inner line goes there.
        let score = 0;
        const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
        for (const c of [...nbrs[b.a].filter(c => c !== b.b), ...nbrs[b.b].filter(c => c !== b.a)]) {
            score += Math.sign((d.atoms[c].x - mx) * nx + (d.atoms[c].y - my) * ny);
        }
        const side = score > 0 ? 1 : score < 0 ? -1 : 0;

        if (b.style === 'wedge') {
            const w = BOND * 0.11;
            out.push(<polygon key={i} className={styles.wedge} points={`${x1},${y1} ${x2 + nx * w},${y2 + ny * w} ${x2 - nx * w},${y2 - ny * w}`} />);
        } else if (b.style === 'hash') {
            const steps = Math.max(3, Math.floor(Math.hypot(x2 - x1, y2 - y1) / (BOND * 0.1)));
            const lines: React.ReactNode[] = [];
            for (let k = 1; k <= steps; k++) {
                const t = k / steps, half = BOND * 0.11 * t;
                const cx = x1 + (x2 - x1) * t, cy = y1 + (y2 - y1) * t;
                lines.push(<line key={k} className={styles.bond} strokeWidth={SW} x1={cx + nx * half} y1={cy + ny * half} x2={cx - nx * half} y2={cy - ny * half} />);
            }
            out.push(<g key={i}>{lines}</g>);
        } else if (b.style === 'wavy') {
            const steps = Math.max(4, Math.round(Math.hypot(x2 - x1, y2 - y1) / (BOND * 0.1)));
            const pts: string[] = [];
            for (let k = 0; k <= steps; k++) {
                const t = k / steps, amp = k === 0 || k === steps ? 0 : (k % 2 ? 1 : -1) * BOND * 0.06;
                pts.push(`${x1 + (x2 - x1) * t + nx * amp},${y1 + (y2 - y1) * t + ny * amp}`);
            }
            out.push(<polyline key={i} className={styles.bondPath} strokeWidth={SW} points={pts.join(' ')} />);
        } else if (b.style === 'bold') {
            out.push(<line key={i} className={styles.bond} strokeWidth={SW * 3} x1={x1} y1={y1} x2={x2} y2={y2} />);
        } else if (b.order === 1.5) {
            out.push(<g key={i}>{line('a', 0)}{line('b', (side || 1) * GAP, GAP * 0.8, styles.bond, `${SW * 2} ${SW * 2}`)}</g>);
        } else if (b.order >= 3) {
            out.push(<g key={i}>{line('a', -GAP)}{line('b', 0)}{line('c', GAP)}</g>);
        } else if (b.order === 2) {
            out.push(<g key={i}>{side === 0 ? <>{line('a', -GAP / 2)}{line('b', GAP / 2)}</> : <>{line('a', 0)}{line('b', side * GAP, GAP * 0.8)}</>}</g>);
        } else out.push(line(String(i), 0, 0, styles.bond, b.style === 'dash' ? `${SW * 3} ${SW * 2.5}` : undefined));
    });
    return <>{out}</>;
}

function Diagram({ d, zoom, label }: { d: PreparedDrawing; zoom: number; label: string }) {
    const w = d.width + MARGIN * 2, h = d.height + MARGIN * 2;
    return (
        <svg
            className={`${styles.svg} ${zoom <= 1 ? styles.shrink : styles.grow}`} role="img" aria-label={label}
            viewBox={`${d.minX - MARGIN} ${d.minY - MARGIN} ${w} ${h}`}
            style={{ width: w * zoom }}
        >
            <Bonds d={d} />
            {d.arrows.map((r, i) => {
                const len = Math.hypot(r.x2 - r.x1, r.y2 - r.y1) || 1;
                const ux = (r.x2 - r.x1) / len, uy = (r.y2 - r.y1) / len;
                const hl = BOND * 0.28, hw = BOND * 0.1;
                const head = (x: number, y: number, s: number) =>
                    `${x},${y} ${x - ux * hl * s + uy * hw},${y - uy * hl * s - ux * hw} ${x - ux * hl * s - uy * hw},${y - uy * hl * s + ux * hw}`;
                return (
                    <g key={i}>
                        <line className={styles.bond} strokeWidth={SW} x1={r.x1 + (r.headStart ? ux * hl : 0)} y1={r.y1 + (r.headStart ? uy * hl : 0)} x2={r.x2 - ux * hl} y2={r.y2 - uy * hl} />
                        <polygon className={styles.wedge} points={head(r.x2, r.y2, 1)} />
                        {r.headStart && <polygon className={styles.wedge} points={head(r.x1, r.y1, -1)} />}
                    </g>
                );
            })}
            {d.atoms.map((a, i) => <AtomLabel key={i} a={a} />)}
            {d.texts.map((tx, i) => (
                <text key={i} className={styles.caption} x={tx.x} y={tx.y} fontSize={BOND * 0.5}>
                    {tx.lines.map((l, k) => <tspan key={k} x={tx.x} dy={k === 0 ? 0 : BOND * 0.6}>{l}</tspan>)}
                </text>
            ))}
        </svg>
    );
}

const ChemDrawingPreview: React.FC<ChemDrawingPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken, shareParentUuid });
    const key = `${contentUrl}\u0000${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [view, setView] = useState<View>('diagram');
    const [entryIdx, setEntryIdx] = useState(0);
    const [zoom, setZoom] = useState(1);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, CHEM_LIMITS.maxBytes, { signal });
                if (signal.aborted) return;
                const file = parseChem(head.bytes, filename, head.truncated);
                const isText = file.format !== 'cdx';
                const source = isText ? new TextDecoder('utf-8').decode(head.bytes.subarray(0, SOURCE_CAP)) : null;
                setLoaded({ key, file, source, error: null });
                setEntryIdx(0);
                setView('diagram');
            } catch (e) {
                if (!signal.aborted) setLoaded({ key, file: null, source: null, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, key]);

    const current = loaded?.key === key ? loaded : null;
    const file = current?.file ?? null;
    const entry = file ? file.entries[Math.min(entryIdx, file.entries.length - 1)] : null;
    const built = useMemo(() => {
        if (!entry) return null;
        try { return { drawing: entry.build(), error: null }; } catch (e) { return { drawing: null, error: e instanceof Error ? e.message : String(e) }; }
    }, [entry]);

    if (!current) return <StatusPane tone="loading">{t('preview.sciData.chem.loading')}</StatusPane>;
    if (current.error || !file || !entry) {
        return <StatusPane tone="error">{t('preview.sciData.chem.badFormat', { detail: current.error ?? '' })}</StatusPane>;
    }

    const drawing = built?.drawing ?? null;
    const fields = [...entry.fields];
    if (drawing?.formula && !fields.some(f => f[0] === 'formula')) fields.push(['formula', drawing.formula]);
    const entryLabel = (i: number) => file.entries[i].label || t('preview.sciData.chem.entryN', { n: i + 1 });
    const zoomIdx = ZOOMS.indexOf(zoom);
    const step = (dir: number) => setZoom(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (zoomIdx < 0 ? ZOOMS.indexOf(1) : zoomIdx) + dir))]);

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <FlaskConical size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {FORMAT_LABEL[file.format]}
                    {drawing?.formula ? ` · ${drawing.formula}` : ''}
                    {file.entries.length > 1 ? ` · ${t('preview.sciData.chem.count', { count: file.entries.length })}` : ''}
                </span>
                <div className="vw-bar-actions">
                    {current.source !== null && (
                        <ViewModeTabs
                            active={view}
                            onChange={setView}
                            items={[
                                { key: 'diagram', label: t('preview.sciData.chem.diagram') },
                                { key: 'source', label: t('preview.sciData.chem.source') },
                            ]}
                        />
                    )}
                    {view === 'diagram' && (
                        <>
                            <button type="button" className="ui-icon-button" aria-label={t('preview.sciData.chem.zoomOut')} title={t('preview.sciData.chem.zoomOut')} onClick={() => step(-1)}><Minus size={15} /></button>
                            <button type="button" className="ui-icon-button" aria-label={t('preview.sciData.chem.zoomIn')} title={t('preview.sciData.chem.zoomIn')} onClick={() => step(1)}><Plus size={15} /></button>
                            <button type="button" className="ui-icon-button" aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')} onClick={() => setZoom(1)}><Maximize2 size={15} /></button>
                        </>
                    )}
                </div>
            </div>
            {view === 'source' && current.source !== null ? (
                <pre className={`vw-scroll ${styles.source}`}>{current.source}</pre>
            ) : (
                <div className={styles.body}>
                    {file.entries.length > 1 && (
                        <div className={`vw-scroll ${styles.list}`}>
                            <div className="vw-section">{t('preview.sciData.chem.list')}</div>
                            {file.entries.slice(0, LIST_CAP).map((_, i) => (
                                <button key={i} type="button" className={`vw-row${i === entryIdx ? ' is-active' : ''}`} aria-pressed={i === entryIdx} onClick={() => setEntryIdx(i)}>
                                    <span className="vw-row-name">{i + 1}. {entryLabel(i)}</span>
                                </button>
                            ))}
                            {file.entries.length > LIST_CAP && <div className="vw-note">{t('preview.sciData.chem.moreRows', { count: file.entries.length - LIST_CAP })}</div>}
                        </div>
                    )}
                    <div className={styles.main}>
                        <div className={`vw-scroll ${styles.stage}`}>
                            {drawing && <Diagram d={drawing} zoom={zoom} label={entryLabel(entryIdx)} />}
                            {!drawing && !built?.error && <div className="vw-note">{t('preview.sciData.chem.noStructure')}</div>}
                            {built?.error && <div className={`vw-note ${styles.buildError}`}>{t('preview.sciData.chem.buildError', { detail: built.error })}</div>}
                        </div>
                        <div className={styles.info}>
                            {file.skeleton && drawing && <div className="vw-note">{t('preview.sciData.chem.skeletonNote')}</div>}
                            {file.truncated && <div className="vw-note">{t('preview.sciData.chem.truncated', { n: file.entries.length })}</div>}
                            {fields.length > 0 && (
                                <div className="vw-kv">
                                    {fields.map(([k, v]) => (
                                        <React.Fragment key={k}>
                                            <span className="vw-kv-key">{t(`preview.sciData.chem.f_${k}`, { defaultValue: k })}</span>
                                            <span className="vw-kv-value">{v}</span>
                                        </React.Fragment>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ChemDrawingPreview;
