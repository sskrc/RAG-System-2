import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import { wholeThumbnailUrl } from '../Common/fileUrls';
import StatusPane from '../../../common/StatusPane';
import ImageStage from './ImageStage';
import styles from './DdsPreview.module.css';

interface DdsPreviewProps {
    fileUuid: string;
    filename?: string;
    shareToken?: string;
}

/**
 * A DDS texture, as the server draws it (its thumbnail: the GPU block formats
 * are not decoded in the page), on the same stage as the other pictures. The
 * picture's size is read first, for the stage to fit it.
 */
const DdsPreview: React.FC<DdsPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { thumbnailUrl } = useFileUrls({ shareToken });
    // The whole texture, not the lists' square.
    const src = wholeThumbnailUrl(thumbnailUrl(fileUuid));
    const [picture, setPicture] = useState<{ src: string; width: number; height: number } | { src: string; failed: true } | null>(null);

    useEffect(() => {
        const image = new Image();
        image.onload = () => setPicture({ src, width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => setPicture({ src, failed: true });
        image.src = src;
        return () => {
            image.onload = null;
            image.onerror = null;
        };
    }, [src]);

    const current = picture?.src === src ? picture : null;
    if (!current) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if ('failed' in current) {
        return (
            <div className={`status-pane status-pane--filled ${styles.unavailableNote}`}>
                {t('preview.image.ddsUnavailable')}
            </div>
        );
    }
    return (
        <ImageStage
            source={{ src: current.src }}
            width={current.width}
            height={current.height}
            alt={filename || t('preview.image.ddsAlt')}
        />
    );
};

export default DdsPreview;
