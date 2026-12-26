import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { useContentUrl } from '../Common/ShareContext';
import ImageStage from '../Image/ImageStage';
import { readEmbeddedThumb } from './embeddedThumb/read';
import { ThumbError, type ThumbDoc } from './embeddedThumb/types';
import styles from './EmbeddedThumbPreview.module.css';

// Design, CAD and DTP files whose content this viewer cannot draw (3ds Max,
// SOLIDWORKS, Inventor, Fusion 360, SketchUp, Revit, DWG, ArcGIS, Affinity,
// Figma, CorelDRAW, InDesign, Publisher, OmniGraffle, Flash). What it shows is
// the preview image the file stores of itself, labelled as such, with the facts
// kept beside it and the names inside the container.

interface EmbeddedThumbPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
    fileSizeBytes?: number;
}

/** A container is read whole up to this size; beyond it only the formats whose picture is near the start are read. */
const MAX_BYTES = 128 * 1024 * 1024;

interface Loaded {
    key: string;
    doc?: ThumbDoc;
    url?: string;
    errorCode?: ThumbError['code'] | 'failed';
    message?: string;
}

const formatBytes = (n: number): string =>
    n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MiB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${n} B`;

const EmbeddedThumbPreview: React.FC<EmbeddedThumbPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid, fileSizeBytes }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken, shareParentUuid });
    const key = `${contentUrl}\u0000${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let objectUrl: string | null = null;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (signal.aborted) return;
                await new Promise(r => setTimeout(r, 0));
                const ext = filename.split('.').pop()?.toLowerCase() ?? '';
                const doc = readEmbeddedThumb(head.bytes, ext, head.truncated);
                if (doc.image) {
                    objectUrl = URL.createObjectURL(new Blob([doc.image.bytes as BlobPart], { type: doc.image.mime }));
                }
                if (signal.aborted) {
                    if (objectUrl) URL.revokeObjectURL(objectUrl);
                    return;
                }
                setLoaded({ key, doc, url: objectUrl ?? undefined });
            } catch (e) {
                if (signal.aborted) return;
                if (e instanceof ThumbError) setLoaded({ key, errorCode: e.code });
                else setLoaded({ key, errorCode: 'failed', message: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => {
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [contentUrl, filename, key]);

    const current = loaded && loaded.key === key ? loaded : null;
    if (!current) return <StatusPane tone="loading">{t('preview.embeddedThumb.loading')}</StatusPane>;
    if (current.errorCode || !current.doc) {
        const code = current.errorCode ?? 'failed';
        return <StatusPane tone="error">{t(`preview.embeddedThumb.error.${code}`, { message: current.message ?? '' })}</StatusPane>;
    }
    const { doc, url } = current;
    const image = doc.image;
    const size = fileSizeBytes ?? null;

    const facts: Array<{ label: string; value: string }> = [
        { label: t('preview.embeddedThumb.fact.format'), value: doc.format },
        ...(size !== null ? [{ label: t('preview.embeddedThumb.fact.size'), value: formatBytes(size) }] : []),
        ...doc.facts.map(f => ({ label: f.label ?? t(`preview.embeddedThumb.fact.${f.id}`), value: f.value })),
    ];
    if (image) {
        facts.push({ label: t('preview.embeddedThumb.fact.source'), value: image.source });
        if (image.width && image.height) {
            facts.push({ label: t('preview.embeddedThumb.fact.dimensions'), value: `${image.width} x ${image.height} (${image.mime})` });
        }
    }

    return (
        <div className="vw-shell">
            <div className="vw-notice-bar">
                <Info size={14} />
                <span>{t(image ? 'preview.embeddedThumb.notDrawnImage' : 'preview.embeddedThumb.notDrawnNoImage')}</span>
            </div>
            {image && url && (
                image.width && image.height ? (
                    <div className={styles.imageWrap}>
                        <ImageStage
                            source={{ src: url }}
                            width={image.width}
                            height={image.height}
                            alt={t('preview.embeddedThumb.imageAlt', { name: filename })}
                            info={doc.format}
                        />
                    </div>
                ) : (
                    <div className={`vw-stage vw-stage--checker ${styles.plainStage}`}>
                        <img src={url} alt={t('preview.embeddedThumb.imageAlt', { name: filename })} className={styles.plainImage} />
                    </div>
                )
            )}
            <div className={`vw-scroll ${styles.facts} ${image ? '' : styles.factsOnly}`}>
                <div className="vw-kv">
                    {facts.map((f, i) => (
                        <React.Fragment key={`${f.label}-${i}`}>
                            <span className="vw-kv-key">{f.label}</span>
                            <span className={`vw-kv-value ${styles.factValue}`}>{f.value}</span>
                        </React.Fragment>
                    ))}
                </div>
                {doc.entries.length > 0 && (
                    <>
                        <div className={styles.entriesHeading}>{t('preview.embeddedThumb.fact.entries')}</div>
                        <ul className={styles.entries}>
                            {doc.entries.map(name => <li key={name}>{name}</li>)}
                        </ul>
                    </>
                )}
            </div>
        </div>
    );
};

export default EmbeddedThumbPreview;
