import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import { wholeThumbnailUrl } from '../Common/fileUrls';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import ImageStage from './ImageStage';
import styles from './TgaPreview.module.css';

interface TgaPreviewProps {
    fileUuid: string;
    filename?: string;
    shareToken?: string;
}

/** The TGA decoded in the browser (three's TGALoader returns the RGBA pixels), at its pixel size. */
const decodeTga = (buf: ArrayBuffer): HTMLCanvasElement => {
    const parsed = new TGALoader().parse(buf) as unknown as { data?: Uint8Array; width?: number; height?: number };
    const { data, width, height } = parsed ?? {};
    if (!data || !width || !height) throw new Error('Invalid TGA payload');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
    return canvas;
};

const TgaPreview: React.FC<TgaPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const url = urls.contentUrl(fileUuid);
    const [result, setResult] = useState<{ url: string; canvas?: HTMLCanvasElement } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            try {
                const canvas = decodeTga(await (await apiFetch(url, { signal })).arrayBuffer());
                if (!signal.aborted) setResult({ url, canvas });
            } catch {
                if (!signal.aborted) setResult({ url });
            }
        })();
        return () => controller.abort();
    }, [url]);

    const current = result?.url === url ? result : null;
    if (!current) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    // What the browser cannot decode, the server's thumbnail may still show.
    if (!current.canvas) {
        return (
            <img
                src={wholeThumbnailUrl(urls.thumbnailUrl(fileUuid))}
                alt={filename || t('preview.image.tgaAlt')}
                className={styles.fallbackThumbnail}
            />
        );
    }
    return (
        <ImageStage
            source={{ canvas: current.canvas }}
            width={current.canvas.width}
            height={current.canvas.height}
            alt={filename || t('preview.image.tgaAlt')}
        />
    );
};

export default TgaPreview;
