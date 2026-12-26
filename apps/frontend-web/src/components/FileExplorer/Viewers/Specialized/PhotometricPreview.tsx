import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lightbulb } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { apiFetch } from '../../../../lib/api';
import { peakIntensity, sectionCurve, spreadAngle, type Distribution } from './photometric/distribution';
import { parseIes, parseLdt, type Photometry } from './photometric/parse';
import styles from './PhotometricPreview.module.css';

// Luminaire photometry (.ies IESNA LM-63, .ldt EULUMDAT): the polar curves of
// the two main sections, the facts of the header, the table of intensities.

interface PhotometricPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type View = 'chart' | 'table' | 'text';

const MAX_BYTES = 4 * 1024 * 1024;
const TABLE_ROWS = 60;
const TABLE_COLUMNS = 13;
const PLOT = 150;

const niceCeil = (v: number): number => {
    if (v <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    const m = v / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
};

const roundText = (v: number): string => String(Math.round(v * 10) / 10);

const Polar: React.FC<{ distribution: Distribution; unit: string }> = ({ distribution, unit }) => {
    const { t } = useTranslation();
    const peak = peakIntensity(distribution);
    const scale = niceCeil(peak);
    const curves = [0, 90].map((c) => sectionCurve(distribution, c));
    const point = (angle: number, value: number) => {
        const r = (value / scale) * (PLOT - 20);
        const a = (angle * Math.PI) / 180;
        return `${(r * Math.sin(a)).toFixed(1)},${(r * Math.cos(a)).toFixed(1)}`;
    };
    const rings = [0.25, 0.5, 0.75, 1];
    const spokes = [0, 30, 60, 90, 120, 150, 180, -30, -60, -90, -120, -150];
    return (
        <svg
            className={styles.polar}
            viewBox={`${-PLOT} ${-PLOT} ${PLOT * 2} ${PLOT * 2}`}
            role="img"
            aria-label={t('preview.model3d.photometric.polarLabel')}
        >
            {rings.map((f) => (
                <g key={f}>
                    <circle className={styles.ring} r={f * (PLOT - 20)} />
                    <text className={styles.label} fontSize={7} x={4} y={-f * (PLOT - 20) + 10}>{roundText(f * scale)}</text>
                </g>
            ))}
            {spokes.map((a) => {
                const rad = (a * Math.PI) / 180;
                const x = (PLOT - 20) * Math.sin(rad);
                const y = (PLOT - 20) * Math.cos(rad);
                return (
                    <g key={a}>
                        <line className={styles.spoke} x1={0} y1={0} x2={x} y2={y} />
                        <text className={styles.label} fontSize={7} x={(PLOT - 8) * Math.sin(rad)} y={(PLOT - 8) * Math.cos(rad) + 3} textAnchor="middle">{Math.abs(a)}</text>
                    </g>
                );
            })}
            <polygon className={styles.curveB} points={curves[1].map((p) => point(p.angle, p.value)).join(' ')} />
            <polygon className={styles.curveA} points={curves[0].map((p) => point(p.angle, p.value)).join(' ')} />
            <text className={styles.label} fontSize={7} x={-PLOT + 6} y={-PLOT + 14}>{unit}</text>
        </svg>
    );
};

const Chart: React.FC<{ photometry: Photometry }> = ({ photometry }) => {
    const { t } = useTranslation();
    const d = photometry.distribution;
    const stats = useMemo(() => {
        const c0 = sectionCurve(d, 0, 1);
        const c90 = sectionCurve(d, 90, 1);
        const angle = (v: number | null) => (v === null ? '-' : `${Math.round(v)}°`);
        return {
            peak: peakIntensity(d),
            beam: `${angle(spreadAngle(c0, 0.5))} / ${angle(spreadAngle(c90, 0.5))}`,
            field: `${angle(spreadAngle(c0, 0.1))} / ${angle(spreadAngle(c90, 0.1))}`,
        };
    }, [d]);
    const facts = [
        ...photometry.facts.map((f) => ({ label: t(`preview.model3d.photometric.fact.${f.key}`), value: f.value })),
        { label: t('preview.model3d.photometric.fact.peak'), value: `${roundText(stats.peak)} ${photometry.unit}` },
        { label: t('preview.model3d.photometric.fact.beam'), value: stats.beam },
        { label: t('preview.model3d.photometric.fact.field'), value: stats.field },
    ];
    return (
        <div className={styles.chartLayout}>
            <div className={styles.plot}>
                <Polar distribution={d} unit={photometry.unit} />
                <div className={styles.legend}>
                    <span className={styles.keyA}>C0 - C180</span>
                    <span className={styles.keyB}>C90 - C270</span>
                </div>
            </div>
            <div className={styles.side}>
                <dl className={styles.facts}>
                    {facts.map((f) => (
                        <React.Fragment key={f.label}>
                            <dt className={styles.term}>{f.label}</dt>
                            <dd className={styles.def}>{f.value}</dd>
                        </React.Fragment>
                    ))}
                </dl>
                {photometry.keywords.length > 0 && (
                    <dl className={styles.facts}>
                        {photometry.keywords.map((k, i) => (
                            <React.Fragment key={`${k.key}${i}`}>
                                <dt className={styles.term}>{k.key}</dt>
                                <dd className={styles.def}>{k.value}</dd>
                            </React.Fragment>
                        ))}
                    </dl>
                )}
            </div>
        </div>
    );
};

const Table: React.FC<{ photometry: Photometry }> = ({ photometry }) => {
    const { t } = useTranslation();
    const d = photometry.distribution;
    const rows = Math.min(d.gammas.length, TABLE_ROWS);
    const columns = Math.min(d.planes.length, TABLE_COLUMNS);
    return (
        <div className={styles.tableWrap}>
            <table className={`vw-table ${styles.table}`}>
                <thead>
                    <tr>
                        <th>{'γ \\ C'}</th>
                        {d.planes.slice(0, columns).map((c) => <th key={c} className={styles.head}>{roundText(c)}</th>)}
                    </tr>
                </thead>
                <tbody>
                    {Array.from({ length: rows }, (_, g) => (
                        <tr key={d.gammas[g]}>
                            <th className={styles.head}>{roundText(d.gammas[g])}</th>
                            {d.intensity.slice(0, columns).map((plane, p) => <td key={p} className={styles.cell}>{roundText(plane[g])}</td>)}
                        </tr>
                    ))}
                </tbody>
            </table>
            {(rows < d.gammas.length || columns < d.planes.length) && (
                <p className={styles.note}>{t('preview.model3d.photometric.truncated', { rows, columns, totalRows: d.gammas.length, totalColumns: d.planes.length })}</p>
            )}
        </div>
    );
};

type State =
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; text: string; photometry: Photometry };

const PhotometricPreview: React.FC<PhotometricPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const url = urls.contentUrl(fileUuid);
    const [state, setState] = useState<State>({ status: 'loading' });
    const [view, setView] = useState<View>('chart');

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const res = await apiFetch(url, { signal });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const buffer = await res.arrayBuffer();
                if (buffer.byteLength > MAX_BYTES) throw new Error(t('preview.model3d.photometric.tooLarge'));
                const text = new TextDecoder('utf-8').decode(buffer);
                const photometry = filename.toLowerCase().endsWith('.ldt') ? parseLdt(text) : parseIes(text);
                if (!signal.aborted) setState({ status: 'ready', text, photometry });
            } catch (e) {
                if (!signal.aborted) setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [url, filename, t]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t('preview.model3d.photometric.unreadable', { reason: state.message })}</StatusPane>;
    const { photometry, text } = state;

    return (
        <div className="vw-shell">
            <div className={`vw-bar ${styles.header}`}>
                <span className={styles.chip}><Lightbulb size={13} />{photometry.format}</span>
                {photometry.title && <span className="vw-bar-title">{photometry.title}</span>}
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={view}
                        onChange={setView}
                        items={[
                            { key: 'chart', label: t('preview.model3d.photometric.chart') },
                            { key: 'table', label: t('preview.model3d.photometric.table') },
                            { key: 'text', label: t('preview.model3d.photometric.text') },
                        ]}
                    />
                </div>
            </div>
            <div className={`vw-ground vw-scroll ${styles.body}`}>
                {view === 'chart' && <Chart photometry={photometry} />}
                {view === 'table' && <Table photometry={photometry} />}
                {view === 'text' && <pre className={styles.raw}>{text}</pre>}
            </div>
        </div>
    );
};

export default PhotometricPreview;
