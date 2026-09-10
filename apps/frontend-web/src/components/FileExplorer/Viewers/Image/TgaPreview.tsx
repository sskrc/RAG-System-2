import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
// @ts-expect-error local JS loader has no bundled d.ts
import { TGALoader } from '../../../../libs/mmd/loaders/TGALoader.js';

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
    const isPhysicalStorage = storageMode === 'FileSystem' || (!storageMode && fileUuid && /^\d+$/.test(fileUuid));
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
                const res = await fetch(urls.contentUrl(fileUuid));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const buf = await res.arrayBuffer();

                const loader = new TGALoader();
                const parsed = loader.parse(buf);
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
                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
            />
        );
    }

    return (
        <div style={{ width: '100%', height: '100%', minHeight: 220, position: 'relative' }}>
            {imageUrl && (
                <img
                    src={imageUrl}
                    alt={filename || t('preview.image.tgaAlt')}
                    style={{ maxWidth: '100%', maxHeight: '100%', width: '100%', height: '100%', objectFit: 'contain' }}
                />
            )}
            {loading && (
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--text-muted)',
                    fontSize: 13
                }}>
                    {t('preview.image.tgaLoading')}
                </div>
            )}
        </div>
    );
};

export default TgaPreview;
