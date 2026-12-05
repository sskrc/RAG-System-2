import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import ImageStage from '../Image/ImageStage';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import PictureCanvas from './imageExtra/PictureCanvas';
import { parseSlice, type SliceModel } from './slice';
import { loadPicture } from './slice/picture';
import styles from './SlicePreview.module.css';

// Resin-printer slices and Prusa binary G-code (.sl1 .sl1s .ctb .cbddlp .bgcode):
// the layers one at a time (the run-length coded masks decoded here), the preview
// pictures stored in the file, and its settings. A binary G-code's toolpath is not drawn.

interface SlicePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 192 * 1024 * 1024;

const LayerStage: React.FC<{ model: SliceModel; filename: string }> = ({ model, filename }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const [shown, setShown] = useState<{ model: SliceModel; index: number; canvas: HTMLCanvasElement | null } | null>(null);
    useEffect(() => {
        let alive = true;
        const picture = model.layer?.(index) ?? null;
        const done = (canvas: HTMLCanvasElement | null) => { if (alive) setShown({ model, index, canvas }); };
        if (!picture) done(null);
        else loadPicture(picture).then(done, () => done(null));
        return () => { alive = false; };
    }, [model, index]);
    const current = shown?.model === model && shown.index === index ? shown : null;
    const step = (d: number) => setIndex((i) => Math.min(model.layerCount - 1, Math.max(0, i + d)));
    return (
        <div className={styles.layerArea}>
            <div className={styles.stage}>
                <div className={styles.fill}>
                    {current?.canvas ? (
                        <ImageStage
                            source={{ canvas: current.canvas }}
                            width={current.canvas.width}
                            height={current.canvas.height}
                            alt={filename}
                            info={t('preview.imageExtra.slice.layerOf', { n: index + 1, total: model.layerCount })}
                        />
                    ) : (
                        <StatusPane tone={current ? 'error' : 'loading'}>{current ? t('preview.imageExtra.slice.layerUnreadable') : t('common.loading')}</StatusPane>
                    )}
                </div>
            </div>
            <div className={`vw-bar vw-bar--bottom ${styles.slider}`}>
                <button type="button" className="ui-icon-button" aria-label={t('preview.imageExtra.slice.prev')} title={t('preview.imageExtra.slice.prev')} disabled={index === 0} onClick={() => step(-1)}>
                    <ChevronLeft size={16} />
                </button>
                <input
                    type="range"
                    className={styles.range}
                    min={1}
                    max={model.layerCount}
                    value={index + 1}
                    aria-label={t('preview.imageExtra.slice.layer')}
                    onChange={(e) => setIndex(Number(e.target.value) - 1)}
                />
                <button type="button" className="ui-icon-button" aria-label={t('preview.imageExtra.slice.next')} title={t('preview.imageExtra.slice.next')} disabled={index >= model.layerCount - 1} onClick={() => step(1)}>
                    <ChevronRight size={16} />
                </button>
                <span className="vw-bar-note">{index + 1} / {model.layerCount}</span>
            </div>
        </div>
    );
};

const Previews: React.FC<{ model: SliceModel }> = ({ model }) => {
    const { t } = useTranslation();
    const [canvases, setCanvases] = useState<{ model: SliceModel; list: { name: string; canvas: HTMLCanvasElement }[] } | null>(null);
    useEffect(() => {
        let alive = true;
        void Promise.all(model.previews.map(async (p) => ({ name: p.name, canvas: await loadPicture(p.picture).catch(() => null) })))
            .then((list) => { if (alive) setCanvases({ model, list: list.flatMap((x) => (x.canvas ? [{ name: x.name, canvas: x.canvas }] : [])) }); });
        return () => { alive = false; };
    }, [model]);
    const list = canvases?.model === model ? canvases.list : [];
    if (!list.length) return null;
    return (
        <div className="vw-card">
            <div className="vw-card-label">{t('preview.imageExtra.slice.previews')}</div>
            <div className={styles.previews}>
                {list.map((p) => (
                    <figure key={p.name} className={styles.figure}>
                        <PictureCanvas source={p.canvas} label={p.name} />
                        <figcaption className={styles.caption}>{p.name}</figcaption>
                    </figure>
                ))}
            </div>
        </div>
    );
};

const SlicePreview: React.FC<SlicePreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const parsed = useMemo(() => {
        if (state.status !== 'ready') return null;
        try { return { model: parseSlice(state.bytes) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    }, [state]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!parsed) return null;
    if ('error' in parsed) return <StatusPane tone="error">{t('preview.imageExtra.slice.unreadable', { reason: parsed.error })}</StatusPane>;
    const { model } = parsed;
    return (
        <div className="vw-shell vw-shell--row">
            {model.layer && model.layerCount > 0 && <LayerStage model={model} filename={filename} />}
            <aside className={`vw-ground vw-scroll ${styles.side}${model.layer ? '' : ` ${styles.sideAlone}`}`}>
                <div className={styles.chips}>
                    <span className={styles.chip}>{model.format}</span>
                    {model.layerCount > 0 && <span className={styles.chip}>{t('preview.imageExtra.slice.layers', { count: model.layerCount })}</span>}
                </div>
                <Previews model={model} />
                {model.groups.map((g) => (
                    <div key={g.title} className="vw-card">
                        <div className="vw-card-label">{t(`preview.imageExtra.slice.group.${g.title}`, { defaultValue: g.title })}</div>
                        <div className={`vw-kv ${styles.kv}`}>
                            {g.rows.map(([k, v], i) => (
                                <React.Fragment key={`${k}-${i}`}>
                                    <span className="vw-kv-key">{t(`preview.imageExtra.slice.field.${k}`, { defaultValue: k })}</span>
                                    <span className="vw-kv-value">{v}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    </div>
                ))}
                {model.notes.map((n, i) => <p key={i} className="vw-note">{t(`preview.imageExtra.slice.note.${n.key}`, n.params)}</p>)}
                {state.truncated && <p className="vw-note">{t('preview.imageExtra.truncated')}</p>}
            </aside>
        </div>
    );
};

export default SlicePreview;
