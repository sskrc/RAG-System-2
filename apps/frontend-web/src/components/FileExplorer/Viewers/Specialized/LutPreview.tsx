import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import PictureCanvas from './imageExtra/PictureCanvas';
import { CHANNEL_COLORS } from './icc/palette';
import { applyLut, buildSample, parseLut, type LutModel } from './lut/parse';
import styles from './LutPreview.module.css';

// Colour look-up tables (.cube .3dl .csp .look): a test picture (a hue disc and
// colour ramps) before and after the table, and the response along the gray axis.

interface LutPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const SAMPLE = 192;
const GRAPH_STEPS = 64;

const toCanvas = (rgba: Uint8ClampedArray<ArrayBuffer>, w: number, h: number): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')?.putImageData(new ImageData(rgba, w, h), 0, 0);
    return c;
};

const makePictures = (lut: LutModel) => {
    const before = buildSample(SAMPLE);
    const after = new Uint8ClampedArray(before.length);
    for (let i = 0; i < before.length; i += 4) {
        const out = applyLut(lut, [before[i] / 255, before[i + 1] / 255, before[i + 2] / 255]);
        after[i] = out[0] * 255; after[i + 1] = out[1] * 255; after[i + 2] = out[2] * 255; after[i + 3] = 255;
    }
    return { before: toCanvas(before, SAMPLE * 2, SAMPLE), after: toCanvas(after, SAMPLE * 2, SAMPLE) };
};

const LutPreview: React.FC<LutPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const parsed = useMemo(() => {
        if (state.status !== 'ready') return null;
        try {
            const lut = parseLut(state.bytes, filename);
            const hasTable = Boolean(lut.cube || lut.curves);
            const pictures = hasTable ? makePictures(lut) : null;
            const curves = hasTable
                ? [0, 1, 2].map((c) => Array.from({ length: GRAPH_STEPS + 1 }, (_, i) => {
                    const v = lut.domainMin[c] + ((lut.domainMax[c] - lut.domainMin[c]) * i) / GRAPH_STEPS;
                    const gray: [number, number, number] = [v, v, v];
                    return applyLut(lut, gray)[c];
                }))
                : null;
            return { lut, pictures, curves };
        } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [state, filename]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!parsed) return null;
    if ('error' in parsed) return <StatusPane tone="error">{t('preview.imageExtra.lut.unreadable', { reason: parsed.error })}</StatusPane>;
    const { lut, pictures, curves } = parsed;
    const facts: [string, string][] = [
        ['format', lut.format],
        ['title', lut.title],
        ['cube', lut.cube ? `${lut.cube.size}³ (${lut.cube.size ** 3})` : ''],
        ['curve', lut.curves ? t('preview.imageExtra.lut.curvePoints', { count: lut.curves[0].xs.length }) : ''],
        ['domain', `${lut.domainMin.join(', ')} → ${lut.domainMax.join(', ')}`],
        ['bitDepth', lut.bitDepth ? `${lut.bitDepth} bit` : ''],
    ];
    return (
        <div className={`vw-ground vw-scroll ${styles.scroll}`}>
            <div className={styles.stack}>
                <div className="vw-card">
                    <div className="vw-card-label">{t('preview.imageExtra.lut.info')}</div>
                    <div className={`vw-kv ${styles.kv}`}>
                        {facts.filter(([, v]) => v).map(([k, v]) => (
                            <React.Fragment key={k}>
                                <span className="vw-kv-key">{t(`preview.imageExtra.lut.field.${k}`)}</span>
                                <span className="vw-kv-value">{v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    {lut.notes.map((n, i) => <p key={i} className="vw-note">{n}</p>)}
                </div>
                {pictures ? (
                    <div className={styles.compare}>
                        <figure className={styles.figure}>
                            <PictureCanvas source={pictures.before} label={t('preview.imageExtra.lut.before')} />
                            <figcaption className={styles.caption}>{t('preview.imageExtra.lut.before')}</figcaption>
                        </figure>
                        <figure className={styles.figure}>
                            <PictureCanvas source={pictures.after} label={t('preview.imageExtra.lut.after')} />
                            <figcaption className={styles.caption}>{t('preview.imageExtra.lut.after')}</figcaption>
                        </figure>
                    </div>
                ) : (
                    <p className="vw-note">{t('preview.imageExtra.lut.noTable')}</p>
                )}
                {curves && (
                    <div className="vw-card">
                        <div className="vw-card-label">{t('preview.imageExtra.lut.response')}</div>
                        <svg className={styles.graph} viewBox="0 0 200 200" role="img" aria-label={t('preview.imageExtra.lut.response')}>
                            {[0, 50, 100, 150, 200].map((v) => (
                                <React.Fragment key={v}>
                                    <line className={styles.grid} x1={v} x2={v} y1={0} y2={200} />
                                    <line className={styles.grid} y1={v} y2={v} x1={0} x2={200} />
                                </React.Fragment>
                            ))}
                            <line className={styles.diagonal} x1={0} y1={200} x2={200} y2={0} />
                            {curves.map((c, ch) => (
                                <polyline
                                    key={ch}
                                    className={styles.curve}
                                    stroke={CHANNEL_COLORS[ch]}
                                    points={c.map((v, i) => `${((i / GRAPH_STEPS) * 200).toFixed(1)},${(200 - v * 200).toFixed(1)}`).join(' ')}
                                />
                            ))}
                        </svg>
                        <p className="vw-note">{t('preview.imageExtra.lut.responseNote')}</p>
                    </div>
                )}
            </div>
        </div>
    );
};

export default LutPreview;
