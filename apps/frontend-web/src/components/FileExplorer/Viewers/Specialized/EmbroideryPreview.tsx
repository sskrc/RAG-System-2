import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Scissors } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useElementSize } from '../Common/useElementWidth';
import { JUMP, STITCH, parseEmbroidery, type Embroidery } from './hobbyData/embroidery';
import { FABRIC, TRAVEL } from './hobbyData/palette';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import styles from './EmbroideryPreview.module.css';

// Machine embroidery (DST, EXP, JEF, SEW, XXX, PES, PEC, VP3): the needle
// path drawn on a canvas in each thread's colour, a slider to replay the
// stitching, and the counts a machine operator looks for.

interface EmbroideryPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MARGIN = 16;

function draw(canvas: HTMLCanvasElement, e: Embroidery, cssW: number, cssH: number, upTo: number, dark: boolean, travel: boolean) {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = dark ? FABRIC.dark : FABRIC.light;
    ctx.fillRect(0, 0, cssW, cssH);
    const w = Math.max(1, e.maxX - e.minX);
    const h = Math.max(1, e.maxY - e.minY);
    const scale = Math.min((cssW - MARGIN * 2) / w, (cssH - MARGIN * 2) / h);
    const ox = (cssW - w * scale) / 2 - e.minX * scale;
    const oy = (cssH - h * scale) / 2 - e.minY * scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.8, 3 * scale);
    let px = e.xs[0] * scale + ox;
    let py = e.ys[0] * scale + oy;
    let open = -1;
    const end = Math.min(upTo, e.kinds.length);
    for (let i = 0; i < end; i++) {
        const x = e.xs[i] * scale + ox;
        const y = e.ys[i] * scale + oy;
        const kind = e.kinds[i];
        if (kind === STITCH) {
            if (open !== e.thread[i]) {
                if (open >= 0) ctx.stroke();
                open = e.thread[i];
                ctx.strokeStyle = e.threads[open];
                ctx.beginPath();
                ctx.moveTo(px, py);
            }
            ctx.lineTo(x, y);
        } else {
            if (open >= 0) { ctx.stroke(); open = -1; }
            if (travel && kind === JUMP) {
                ctx.save();
                ctx.strokeStyle = dark ? TRAVEL.onDark : TRAVEL.onLight;
                ctx.lineWidth = 1;
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                ctx.moveTo(px, py);
                ctx.lineTo(x, y);
                ctx.stroke();
                ctx.restore();
            }
        }
        px = x;
        py = y;
    }
    if (open >= 0) ctx.stroke();
}

const EmbroideryCanvas: React.FC<{ e: Embroidery; filename: string }> = ({ e, filename }) => {
    const { t } = useTranslation();
    const areaRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const size = useElementSize(areaRef);
    const total = e.kinds.length;
    const [upTo, setUpTo] = useState(total);
    const [dark, setDark] = useState(false);
    const [travel, setTravel] = useState(true);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (canvas && size.width > 0 && size.height > 0) draw(canvas, e, size.width, size.height, upTo, dark, travel);
    }, [e, size.width, size.height, upTo, dark, travel]);

    const perThread = useMemo(() => {
        const counts = new Array<number>(e.threads.length).fill(0);
        for (let i = 0; i < e.kinds.length; i++) if (e.kinds[i] === STITCH) counts[e.thread[i]]++;
        return counts;
    }, [e]);

    const mm = (v: number) => (v / 10).toFixed(1);
    const rows: Array<[string, string]> = [
        ['format', e.format],
        ...(e.name ? [['name', e.name] as [string, string]] : []),
        ['stitches', e.stitchCount.toLocaleString()],
        ['colorChanges', String(e.colorChanges)],
        ['jumps', String(e.jumps)],
        ['trims', String(e.trims)],
        ['size', `${mm(e.maxX - e.minX)} × ${mm(e.maxY - e.minY)} mm`],
        ...e.meta,
    ];

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Scissors size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.hobbyData.emb.stats', { stitches: e.stitchCount.toLocaleString(), colors: e.threads.length })}
                    {` · ${mm(e.maxX - e.minX)} × ${mm(e.maxY - e.minY)} mm`}
                </span>
                <div className="vw-bar-actions">
                    <button type="button" className="ui-icon-button" aria-pressed={travel} aria-label={t('preview.hobbyData.emb.travel')} title={t('preview.hobbyData.emb.travel')} onClick={() => setTravel(v => !v)}>{t('preview.hobbyData.emb.travelShort')}</button>
                    <button type="button" className="ui-icon-button" aria-pressed={dark} aria-label={t('preview.hobbyData.emb.darkGround')} title={t('preview.hobbyData.emb.darkGround')} onClick={() => setDark(v => !v)}>{t('preview.hobbyData.emb.darkShort')}</button>
                </div>
            </div>
            <div className={styles.body}>
                <div className={styles.main}>
                    <div ref={areaRef} className={styles.canvasArea}>
                        <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={t('preview.hobbyData.emb.canvas')} />
                    </div>
                    <label className={styles.slider}>
                        <span>{t('preview.hobbyData.emb.progress')}</span>
                        <input className={styles.sliderInput} type="range" min={1} max={total} value={Math.min(upTo, total)} onChange={ev => setUpTo(Number(ev.target.value))} aria-label={t('preview.hobbyData.emb.progress')} />
                        <span className={styles.sliderValue}>{Math.round((Math.min(upTo, total) / total) * 100)}%</span>
                    </label>
                </div>
                <aside className={`vw-scroll ${styles.side}`}>
                    <div className="vw-kv">
                        {rows.map(([k, v]) => (
                            <React.Fragment key={k}>
                                <span className="vw-kv-key">{t(`preview.hobbyData.emb.info.${k}`, { defaultValue: k })}</span>
                                <span className="vw-kv-value">{v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    <div className="vw-section">{t('preview.hobbyData.emb.threads')}</div>
                    {e.threads.map((c, i) => (
                        <div key={i} className={styles.thread}>
                            <span className="vw-swatch" style={{ background: c }} />
                            <span>{t('preview.hobbyData.emb.block', { n: i + 1 })}</span>
                            <span className={styles.threadCount}>{perThread[i].toLocaleString()}</span>
                        </div>
                    ))}
                </aside>
            </div>
        </div>
    );
};

const EmbroideryPreview: React.FC<EmbroideryPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile<Embroidery>(props, parseEmbroidery);
    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    return <EmbroideryCanvas e={state.data} filename={props.filename} />;
};

export default EmbroideryPreview;
