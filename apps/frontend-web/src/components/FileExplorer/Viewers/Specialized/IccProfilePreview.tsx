import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import { SPECTRAL_LOCUS, SRGB_PRIMARIES } from './icc/locus';
import { CHANNEL_COLORS, NEUTRAL_CURVE } from './icc/palette';
import { parseIcc, type IccProfile, type ToneCurve, type Xyz } from './icc/parse';
import styles from './IccProfilePreview.module.css';

// ICC colour profile (.icc .icm): the header, the colorants on the CIE xy
// chromaticity diagram, the tone curves, and the tag table.

interface IccProfilePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 16 * 1024 * 1024;
const SCALE = 400;

const xy = (v: Xyz): [number, number] => {
    const sum = v[0] + v[1] + v[2];
    return sum > 0 ? [v[0] / sum, v[1] / sum] : [0, 0];
};
const gx = (x: number) => x * SCALE;
const gy = (y: number) => (0.9 - y) * SCALE;
const points = (list: readonly (readonly [number, number])[]) => list.map(([x, y]) => `${gx(x).toFixed(1)},${gy(y).toFixed(1)}`).join(' ');

const GamutDiagram: React.FC<{ profile: IccProfile }> = ({ profile }) => {
    const { t } = useTranslation();
    const triangle = profile.primaries ? profile.primaries.map(xy) : null;
    const white = profile.whitePoint ? xy(profile.whitePoint) : null;
    return (
        <svg className={styles.diagram} viewBox={`0 0 ${0.8 * SCALE} ${0.9 * SCALE}`} role="img" aria-label={t('preview.imageExtra.icc.gamut')}>
            {[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7].map((v) => <line key={`x${v}`} className={styles.grid} x1={gx(v)} x2={gx(v)} y1={0} y2={0.9 * SCALE} />)}
            {[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map((v) => <line key={`y${v}`} className={styles.grid} y1={gy(v)} y2={gy(v)} x1={0} x2={0.8 * SCALE} />)}
            <polygon className={styles.locus} points={points(SPECTRAL_LOCUS)} />
            <polygon className={styles.srgb} points={points(SRGB_PRIMARIES)} />
            {triangle && <polygon className={styles.gamut} points={points(triangle)} />}
            {triangle?.map(([x, y], i) => <circle key={i} className={styles.primary} cx={gx(x)} cy={gy(y)} r={4} fill={CHANNEL_COLORS[i]} />)}
            {white && <circle className={styles.white} cx={gx(white[0])} cy={gy(white[1])} r={4} />}
            <text className={styles.axis} x={gx(0.7)} y={gy(0) - 4}>x</text>
            <text className={styles.axis} x={4} y={gy(0.85)}>y</text>
        </svg>
    );
};

const CurveGraph: React.FC<{ curves: ToneCurve[] }> = ({ curves }) => {
    const { t } = useTranslation();
    return (
        <svg className={styles.curveGraph} viewBox="0 0 200 200" role="img" aria-label={t('preview.imageExtra.icc.curves')}>
            {[0, 50, 100, 150, 200].map((v) => (
                <React.Fragment key={v}>
                    <line className={styles.grid} x1={v} x2={v} y1={0} y2={200} />
                    <line className={styles.grid} y1={v} y2={v} x1={0} x2={200} />
                </React.Fragment>
            ))}
            <line className={styles.srgb} x1={0} y1={200} x2={200} y2={0} />
            {curves.map((c, i) => (
                <polyline
                    key={c.sig}
                    className={styles.curve}
                    stroke={c.sig === 'kTRC' ? NEUTRAL_CURVE : CHANNEL_COLORS[i % 3]}
                    points={c.samples.map((v, k) => `${((k / (c.samples.length - 1)) * 200).toFixed(1)},${(200 - v * 200).toFixed(1)}`).join(' ')}
                />
            ))}
        </svg>
    );
};

const IccProfilePreview: React.FC<IccProfilePreviewProps> = ({ fileUuid, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const parsed = useMemo(() => {
        if (state.status !== 'ready') return null;
        try { return { profile: parseIcc(state.bytes) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    }, [state]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!parsed) return null;
    if ('error' in parsed) return <StatusPane tone="error">{t('preview.imageExtra.icc.unreadable', { reason: parsed.error })}</StatusPane>;
    const p = parsed.profile;
    const fmt = (v: Xyz | null) => (v ? v.map((n) => n.toFixed(4)).join(', ') : '');
    const rows: [string, string][] = [
        ['description', p.description],
        ['copyright', p.copyright],
        ['version', p.version],
        ['class', p.profileClass],
        ['colorSpace', p.colorSpace],
        ['pcs', p.pcs],
        ['intent', p.intent],
        ['created', p.created],
        ['cmm', p.cmm],
        ['platform', p.platform],
        ['manufacturer', [p.manufacturer, p.deviceMfg].filter(Boolean).join(' / ')],
        ['model', [p.model, p.deviceModel].filter(Boolean).join(' / ')],
        ['creator', p.creator],
        ['flags', p.flags.join(', ')],
        ['whitePoint', p.whitePoint ? `XYZ ${fmt(p.whitePoint)}  (x, y) ${xy(p.whitePoint).map((n) => n.toFixed(4)).join(', ')}` : ''],
        ['size', `${p.size} B`],
    ];
    return (
        <div className={`vw-ground vw-scroll ${styles.scroll}`}>
            <div className={styles.stack}>
                <div className="vw-card">
                    <div className="vw-card-label">{t('preview.imageExtra.icc.header')}</div>
                    <div className={`vw-kv ${styles.kv}`}>
                        {rows.filter(([, v]) => v).map(([k, v]) => (
                            <React.Fragment key={k}>
                                <span className="vw-kv-key">{t(`preview.imageExtra.icc.field.${k}`)}</span>
                                <span className="vw-kv-value">{v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                </div>
                <div className={styles.graphs}>
                    {p.primaries && (
                        <div className="vw-card">
                            <div className="vw-card-label">{t('preview.imageExtra.icc.gamut')}</div>
                            <GamutDiagram profile={p} />
                            <ul className={styles.legend}>
                                {p.primaries.map((v, i) => (
                                    <li key={i}>
                                        <span className={styles.key} style={{ background: CHANNEL_COLORS[i] }} />
                                        {['R', 'G', 'B'][i]} (x, y) {xy(v).map((n) => n.toFixed(4)).join(', ')}
                                    </li>
                                ))}
                            </ul>
                            <p className="vw-note">{t('preview.imageExtra.icc.gamutNote')}</p>
                        </div>
                    )}
                    {p.curves.length > 0 && (
                        <div className="vw-card">
                            <div className="vw-card-label">{t('preview.imageExtra.icc.curves')}</div>
                            <CurveGraph curves={p.curves} />
                            <ul className={styles.legend}>
                                {p.curves.map((c, i) => (
                                    <li key={c.sig}>
                                        <span className={styles.key} style={{ background: c.sig === 'kTRC' ? NEUTRAL_CURVE : CHANNEL_COLORS[i % 3] }} />
                                        {c.sig}: {t(`preview.imageExtra.icc.curveKind.${c.kind}`)}{c.gamma ? `, γ ≈ ${c.gamma.toFixed(2)}` : ''}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
                {!p.primaries && p.curves.length === 0 && <p className="vw-note">{t('preview.imageExtra.icc.lutBased')}</p>}
                <div className="vw-card">
                    <div className="vw-card-label">{t('preview.imageExtra.icc.tags', { count: p.tags.length })}</div>
                    <table className="vw-table">
                        <thead><tr><th className={styles.headCell}>{t('preview.imageExtra.icc.tag')}</th><th className={styles.headCell}>{t('preview.imageExtra.icc.type')}</th><th className={styles.headCell}>{t('preview.imageExtra.icc.bytes')}</th><th className={styles.headCell}>{t('preview.imageExtra.icc.value')}</th></tr></thead>
                        <tbody>
                            {p.tags.map((tag, i) => (
                                <tr key={i}>
                                    <td className={`${styles.cell} ${styles.mono}`}>{tag.sig}</td>
                                    <td className={`${styles.cell} ${styles.mono}`}>{tag.type}</td>
                                    <td className={`${styles.cell} ${styles.mono}`}>{tag.size}</td>
                                    <td className={`${styles.cell} ${styles.value}`}>{tag.summary}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

export default IccProfilePreview;
