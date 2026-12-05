import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { FileImage } from 'lucide-react';
import ImageStage from '../Image/ImageStage';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import { renderMetafile } from './metafile/render';
import styles from './MetafilePreview.module.css';

// Windows Metafile (.wmf .emf .emz): the records are played into a canvas 2D
// (lines, polygons, curves, text, pens and brushes, the window/viewport mapping,
// DIB bitmaps). What cannot be drawn (EMF+ drawing, regions, palettes) is counted.

interface MetafilePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 32 * 1024 * 1024;
const LIST_LIMIT = 12;

const summarize = (rows: [string, number][]) =>
    rows.slice(0, LIST_LIMIT).map(([name, n]) => `${name} ×${n}`).join(', ') + (rows.length > LIST_LIMIT ? ', …' : '');

const MetafilePreview: React.FC<MetafilePreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const result = useMemo(() => {
        if (state.status !== 'ready') return null;
        try {
            return { ok: renderMetafile(state.bytes) };
        } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [state]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!result) return null;
    if ('error' in result) return <StatusPane tone="error">{t('preview.imageExtra.metafile.unreadable', { reason: result.error })}</StatusPane>;
    const m = result.ok;
    const skippedCount = m.skipped.reduce((a, [, n]) => a + n, 0);
    return (
        <div className="vw-shell">
            <div className={`vw-bar ${styles.header}`}>
                <span className={styles.chip}><FileImage size={13} />{m.format}</span>
                <span className={styles.chip}>{Math.round(m.width)} × {Math.round(m.height)}</span>
                <span className={styles.chip}>{t('preview.imageExtra.metafile.records', { count: m.records })}</span>
                {m.unitsPerInch > 0 && <span className={styles.chip}>{t('preview.imageExtra.metafile.unitsPerInch', { count: m.unitsPerInch })}</span>}
                {m.description && <span className={`vw-bar-note ${styles.description}`}>{m.description}</span>}
            </div>
            <div className={styles.stage}>
                <div className={styles.fill}>
                    <ImageStage source={{ canvas: m.canvas }} width={m.canvas.width} height={m.canvas.height} alt={filename} info={m.format} />
                </div>
            </div>
            {m.plusOnly && <p className="vw-note vw-note--ruled-top">{t('preview.imageExtra.metafile.plusOnly')}</p>}
            {m.plus.length > 0 && <p className="vw-note vw-note--ruled-top">{t('preview.imageExtra.metafile.plus', { list: summarize(m.plus) })}</p>}
            {skippedCount > 0 && <p className="vw-note vw-note--ruled-top">{t('preview.imageExtra.metafile.skipped', { count: skippedCount, list: summarize(m.skipped) })}</p>}
            {state.truncated && <p className="vw-note vw-note--ruled-top">{t('preview.imageExtra.truncated')}</p>}
        </div>
    );
};

export default MetafilePreview;
