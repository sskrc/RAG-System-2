import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize, Scissors, ZoomIn, ZoomOut } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { useStagePanZoom } from '../../../../hooks/useStagePanZoom';
import { useParsedHead } from '../Common/useFileLoad';
import { parseSeamly, solvePattern, variablesOf, type SeamlyDoc } from './seamly/parse';
import styles from './SeamlyPreview.module.css';

// Seamly2D / Valentina: a pattern (.val) drawn from its points, lines and curves, with the measurement
// names it uses as numbers the reader can fill in (they live in the .vit); individual measurements
// (.vit) as a table.

interface SeamlyPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const SIZE = 900;
const PAD = 40;
const RAW_LIMIT = 2_000_000;

type Mode = 'drawing' | 'points' | 'increments' | 'source';

const parse = (bytes: Uint8Array) => parseSeamly(bytes);

const Drawing: React.FC<{ doc: SeamlyDoc; values: Record<string, number> }> = ({ doc, values }) => {
    const { t } = useTranslation();
    const solved = useMemo(() => solvePattern(doc, values), [doc, values]);
    const geo = useMemo(() => {
        const pts = [...solved.pos.values()];
        if (pts.length === 0) return null;
        const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
        const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
        const k = SIZE / Math.max(maxX - minX, maxY - minY, 1e-9);
        const at = (id: string) => { const p = solved.pos.get(id); return p ? { x: (p.x - minX) * k + PAD, y: (p.y - minY) * k + PAD } : null; };
        return { at, width: Math.ceil((maxX - minX) * k + PAD * 2), height: Math.ceil((maxY - minY) * k + PAD * 2) };
    }, [solved]);
    const { stageRef, contentRef, fit, zoomBy } = useStagePanZoom({ contentSize: geo ? { width: geo.width, height: geo.height } : null, maxZoom: 12 });
    if (!geo) return <StatusPane tone="info">{t('preview.smallFormats.seamly.nothing')}</StatusPane>;
    return (
        <div className={styles.stageBody}>
            <div ref={stageRef} className={`vw-stage vw-stage--grab vw-stage--gesture ${styles.stage}`}>
                <div ref={contentRef} className={styles.content} data-theme="light">
                    <svg className={`vw-paper ${styles.paper}`} width={geo.width} height={geo.height} viewBox={`0 0 ${geo.width} ${geo.height}`} role="img" aria-label={t('preview.smallFormats.seamly.drawingLabel')}>
                        {doc.lines.map((l, i) => {
                            const a = geo.at(l.a), b = geo.at(l.b);
                            if (!a || !b) return null;
                            return <line key={`l${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`${styles.line} ${l.style === 'dotLine' || l.style === 'dashLine' ? styles.dashed : ''} ${l.style === 'hair' || l.style === 'none' ? styles.faint : ''}`} />;
                        })}
                        {doc.splines.map((s, i) => {
                            const [a, b, c, d] = s.ids.map(geo.at);
                            if (!a || !b || !c || !d) return null;
                            return <path key={`s${i}`} d={`M${a.x} ${a.y} C${b.x} ${b.y} ${c.x} ${c.y} ${d.x} ${d.y}`} className={styles.curve} />;
                        })}
                        {doc.points.map(p => {
                            const a = geo.at(p.id);
                            if (!a) return null;
                            return (
                                <g key={p.id}>
                                    <circle cx={a.x} cy={a.y} r={2.5} className={styles.dot} />
                                    <text x={a.x + 4} y={a.y - 4} className={styles.label}>{p.name}</text>
                                </g>
                            );
                        })}
                    </svg>
                </div>
            </div>
            <div className={`vw-plate vw-plate--bottom ${styles.controls}`}>
                <button type="button" onClick={() => zoomBy(1.2)} className="vw-media-btn" aria-label={t('preview.zoomIn')} title={t('preview.zoomIn')}><ZoomIn size={18} /></button>
                <button type="button" onClick={() => zoomBy(1 / 1.2)} className="vw-media-btn" aria-label={t('preview.zoomOut')} title={t('preview.zoomOut')}><ZoomOut size={18} /></button>
                <button type="button" onClick={() => fit()} className="vw-media-btn" aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')}><Maximize size={18} /></button>
            </div>
            <div className="vw-note">{t('preview.smallFormats.seamly.drawn', { drawn: solved.pos.size, total: doc.points.length })}</div>
        </div>
    );
};

const SeamlyPreview: React.FC<SeamlyPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const state = useParsedHead(url, MAX_BYTES, parse);
    const [mode, setMode] = useState<Mode>('drawing');
    const [values, setValues] = useState<Record<string, number>>({});
    const doc = state.status === 'ready' ? state.value : null;
    const variables = useMemo(() => (doc?.kind === 'pattern' ? variablesOf(doc) : []), [doc]);
    const solved = useMemo(() => (doc?.kind === 'pattern' ? solvePattern(doc, values) : null), [doc, values]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.seamly.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!doc) return null;

    const tabs: Array<{ key: Mode; label: string }> = doc.kind === 'pattern'
        ? [
            { key: 'drawing', label: t('preview.smallFormats.seamly.tabs.drawing') },
            { key: 'points', label: t('preview.smallFormats.seamly.tabs.points') },
            { key: 'increments', label: t('preview.smallFormats.seamly.tabs.increments') },
            { key: 'source', label: t('preview.smallFormats.source') },
        ]
        : [
            { key: 'drawing', label: t('preview.smallFormats.seamly.tabs.measurements') },
            { key: 'source', label: t('preview.smallFormats.source') },
        ];
    const active: Mode = tabs.some(x => x.key === mode) ? mode : 'drawing';
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Scissors size={16} />
                <span className="vw-bar-title">{doc.meta.find(([k]) => k === 'patternName')?.[1] || filename}</span>
                <span className="vw-bar-note">
                    {doc.kind === 'pattern' ? t('preview.smallFormats.seamly.patternSummary', { points: doc.points.length, unit: doc.unit }) : t('preview.smallFormats.seamly.measurementsSummary', { n: doc.measurements.length, unit: doc.unit })}
                </span>
                <div className="vw-bar-actions"><ViewModeTabs active={active} onChange={setMode} items={tabs} /></div>
            </div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.truncated')}</div>}
            {doc.kind === 'pattern' && active === 'drawing' && (
                <div className={styles.split}>
                    <Drawing doc={doc} values={values} />
                    {variables.length > 0 && (
                        <aside className={styles.variables}>
                            <div className={styles.variablesTitle}>{t('preview.smallFormats.seamly.variables')}</div>
                            {doc.measurementsFile && <div className="vw-bar-note">{t('preview.smallFormats.seamly.measurementsFile', { file: doc.measurementsFile })}</div>}
                            {variables.map(v => (
                                <label key={v} className={styles.variable}>
                                    <span className={styles.variableName}>{v}</span>
                                    <input
                                        type="number"
                                        className="vw-field vw-field--numeric"
                                        value={values[v] ?? ''}
                                        onChange={e => setValues(prev => {
                                            const next = { ...prev };
                                            if (e.target.value === '' || !Number.isFinite(Number(e.target.value))) delete next[v];
                                            else next[v] = Number(e.target.value);
                                            return next;
                                        })}
                                    />
                                </label>
                            ))}
                        </aside>
                    )}
                </div>
            )}
            {doc.kind === 'measurements' && active === 'drawing' && (
                <div className="vw-scroll">
                    {doc.meta.length > 0 && (
                        <div className="vw-kv">
                            {doc.meta.map(([k, v]) => <React.Fragment key={k}><span className="vw-kv-key">{k}</span><span className="vw-kv-value">{v}</span></React.Fragment>)}
                        </div>
                    )}
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>
                            <th>{t('preview.smallFormats.seamly.col.name')}</th>
                            <th>{t('preview.smallFormats.seamly.col.fullName')}</th>
                            <th>{t('preview.smallFormats.seamly.col.value')}</th>
                            <th>{t('preview.smallFormats.seamly.col.description')}</th>
                        </tr></thead>
                        <tbody>
                            {doc.measurements.map(m => <tr key={m.name}><td className={styles.mono}>{m.name}</td><td>{m.fullName}</td><td>{m.value}</td><td className={styles.desc}>{m.description}</td></tr>)}
                        </tbody>
                    </table>
                </div>
            )}
            {active === 'points' && (
                <div className="vw-scroll">
                    <table className="vw-table">
                        <thead><tr>
                            <th>{t('preview.smallFormats.seamly.col.name')}</th>
                            <th>{t('preview.smallFormats.seamly.col.type')}</th>
                            <th>{t('preview.smallFormats.seamly.col.length')}</th>
                            <th>{t('preview.smallFormats.seamly.col.angle')}</th>
                            <th>{t('preview.smallFormats.seamly.col.position')}</th>
                        </tr></thead>
                        <tbody>
                            {doc.points.slice(0, 3000).map(p => {
                                const at = solved?.pos.get(p.id);
                                return (
                                    <tr key={p.id}>
                                        <td className={styles.mono}>{p.name}</td>
                                        <td>{p.type}</td>
                                        <td className={styles.mono}>{p.attrs.length ?? ''}</td>
                                        <td className={styles.mono}>{p.attrs.angle ?? ''}</td>
                                        <td className={styles.mono}>{at ? `${at.x.toFixed(2)}, ${at.y.toFixed(2)}` : '—'}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            {active === 'increments' && (
                <div className="vw-scroll">
                    {doc.meta.length > 0 && (
                        <div className="vw-kv">
                            {doc.meta.map(([k, v]) => <React.Fragment key={k}><span className="vw-kv-key">{k}</span><span className="vw-kv-value">{v}</span></React.Fragment>)}
                        </div>
                    )}
                    <table className="vw-table">
                        <thead><tr><th>{t('preview.smallFormats.seamly.col.name')}</th><th>{t('preview.smallFormats.seamly.col.formula')}</th><th>{t('preview.smallFormats.seamly.col.description')}</th></tr></thead>
                        <tbody>{doc.increments.map(i => <tr key={i.name}><td className={styles.mono}>{i.name}</td><td className={styles.mono}>{i.formula}</td><td className={styles.desc}>{i.description}</td></tr>)}</tbody>
                    </table>
                </div>
            )}
            {active === 'source' && <pre className={`vw-code ${styles.source}`}>{doc.raw.length > RAW_LIMIT ? `${doc.raw.slice(0, RAW_LIMIT)}\n…` : doc.raw}</pre>}
        </div>
    );
};

export default SeamlyPreview;
