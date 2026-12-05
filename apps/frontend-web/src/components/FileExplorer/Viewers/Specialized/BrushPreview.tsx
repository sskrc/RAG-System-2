import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import { parseBrushFile, type BrushTip } from './media2/brush';
import styles from './BrushPreview.module.css';

interface BrushPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 128 * 1024 * 1024;

/** Draws a tip: a one-channel mask in the text colour, a colour tip as it is. */
function drawTip(canvas: HTMLCanvasElement, tip: BrushTip) {
    canvas.width = Math.max(1, tip.width);
    canvas.height = Math.max(1, tip.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(canvas.width, canvas.height);
    if (tip.rgba) img.data.set(tip.rgba.subarray(0, img.data.length));
    else if (tip.mask) {
        const ink = getComputedStyle(canvas).color.match(/\d+(\.\d+)?/g)?.map(Number) ?? [0, 0, 0];
        for (let i = 0; i < tip.mask.length && i * 4 < img.data.length; i++) {
            img.data[i * 4] = ink[0];
            img.data[i * 4 + 1] = ink[1];
            img.data[i * 4 + 2] = ink[2];
            img.data[i * 4 + 3] = tip.mask[i];
        }
    }
    ctx.putImageData(img, 0, 0);
}

const TipCanvas: React.FC<{ tip: BrushTip; className: string }> = ({ tip, className }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        if (ref.current) drawTip(ref.current, tip);
    }, [tip]);
    return <canvas ref={ref} className={className} aria-label={tip.name} role="img" />;
};

// Brush files: GIMP .gbr and .gih (a pipe of tips), Photoshop .abr. A grid of the
// tips; a click shows one large with its size, spacing and name.
const BrushPreview: React.FC<BrushPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const [picked, setPicked] = useState(0);
    const result = useMemo(() => {
        if (state.status !== 'ready') return null;
        try {
            return { set: parseBrushFile(state.bytes, filename) };
        } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [state, filename]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!result) return null;
    if ('error' in result) return <StatusPane tone="error">{t('preview.media2.unreadable', { reason: result.error })}</StatusPane>;
    const { set } = result;
    const tip = set.tips[Math.min(picked, set.tips.length - 1)];
    if (!tip) return <StatusPane tone="info">{t('preview.media2.brush.empty')}</StatusPane>;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {set.format} · {t('preview.media2.brush.count', { count: set.tips.length + set.omitted })}
                    {set.name ? ` · ${set.name}` : ''}
                </span>
            </div>
            <div className={`vw-scroll ${styles.body}`}>
                <div className={styles.grid}>
                    {set.tips.map((tp, i) => (
                        <button key={i} type="button" className={styles.tip} aria-pressed={i === picked} onClick={() => setPicked(i)} title={tp.name}>
                            <TipCanvas tip={tp} className={styles.thumb} />
                            <span className={`ui-text-ellipsis ${styles.name}`}>{tp.name || `#${i + 1}`}</span>
                        </button>
                    ))}
                </div>
                {set.omitted > 0 && <p className="vw-note">{t('preview.media2.brush.omitted', { count: set.omitted })}</p>}
            </div>
            <div className={styles.detail}>
                <TipCanvas tip={tip} className={styles.big} />
                <dl className="vw-kv">
                    <dt className="vw-kv-key">{t('preview.media2.brush.name')}</dt>
                    <dd className="vw-kv-value">{tip.name}</dd>
                    <dt className="vw-kv-key">{t('preview.media2.brush.size')}</dt>
                    <dd className="vw-kv-value">{tip.width} × {tip.height}</dd>
                    {tip.spacing > 0 && (<><dt className="vw-kv-key">{t('preview.media2.brush.spacing')}</dt><dd className="vw-kv-value">{tip.spacing}%</dd></>)}
                    {tip.computed && (<><dt className="vw-kv-key">{t('preview.media2.brush.computed')}</dt><dd className="vw-kv-value">{tip.computed}</dd></>)}
                    {set.info.map(([k, v]) => (<React.Fragment key={k}><dt className="vw-kv-key">{k}</dt><dd className="vw-kv-value">{v}</dd></React.Fragment>))}
                </dl>
            </div>
        </div>
    );
};

export default BrushPreview;
