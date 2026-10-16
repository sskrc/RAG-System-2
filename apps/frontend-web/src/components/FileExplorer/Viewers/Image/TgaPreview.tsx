import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { apiFetch } from '../../../../lib/api';
import styles from './TgaPreview.module.css';

interface TgaPreviewProps {
    fileUuid: string;
    filename?: string;
    storageMode?: 'Object' | 'FileSystem' | 'GoogleDrive';
    shareToken?: string;
}

const TgaPreview: React.FC<TgaPreviewProps> = ({ fileUuid, filename, storageMode, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const [imageUrl, setImageUrl] = useState<string | null>(null);
    const isPhysicalStorage = storageMode === 'FileSystem';
    const [error, setError] = useState(false);
    const [loading, setLoading] = useState(true);
    const thumbnailUrl = useMemo(() => isPhysicalStorage ? '' : urls.thumbnailUrl(fileUuid), [fileUuid, isPhysicalStorage, urls]);

    useEffect(() => {
        let alive = true;
        let objectUrl: string | null = null;

        const load = async () => {
            setLoading(true);
            setError(false);
            setImageUrl(null);
            try {
                const res = await apiFetch(urls.contentUrl(fileUuid));
                const buf = await res.arrayBuffer();

                const loader = new TGALoader();
                // `parse` returns the decoded pixels, not the DataTexture its
                // type names: DataTextureLoader makes the texture of them in `load`.
                const parsed = loader.parse(buf) as unknown as { data?: Uint8Array; width?: number; height?: number };
                const data = parsed?.data;
                const width = parsed?.width;
                const height = parsed?.height;

                if (!data || !width || !height) throw new Error('Invalid TGA payload');

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                if (!ctx) throw new Error('Canvas unavailable');

                const imageData = new ImageData(new Uint8ClampedArray(data), width, height);
                ctx.putImageData(imageData, 0, 0);
                objectUrl = canvas.toDataURL('image/png');

                if (!alive) return;
                setImageUrl(objectUrl);
                setLoading(false);
            } catch {
                if (!alive) return;
                setError(true);
                setLoading(false);
            }
        };

        load();
        return () => {
            alive = false;
            if (objectUrl && objectUrl.startsWith('blob:')) URL.revokeObjectURL(objectUrl);
        };
    }, [fileUuid, urls]);

    if (error) {
        return (
            <img
                src={thumbnailUrl}
                alt={filename || t('preview.image.tgaAlt')}
                className={styles.fallbackThumbnail}
            />
        );
    }

    return (
        <div className={styles.imageStage}>
            {imageUrl && (
                <img
                    src={imageUrl}
                    alt={filename || t('preview.image.tgaAlt')}
                    className={styles.decodedImage}
                />
            )}
            {loading && (
                <div className={styles.loadingOverlay}>
                    {t('preview.image.tgaLoading')}
                </div>
            )}
        </div>
    );
};

export default TgaPreview;
