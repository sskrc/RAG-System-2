import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';

interface DdsPreviewProps {
    fileUuid: string;
    filename?: string;
    storageMode?: 'Object' | 'FileSystem' | 'GoogleDrive';
    shareToken?: string;
}

const DdsPreview: React.FC<DdsPreviewProps> = ({ fileUuid, filename, storageMode, shareToken }) => {
    const { t } = useTranslation();
    const { thumbnailUrl } = useFileUrls({ shareToken });
    const [failed, setFailed] = useState(false);
    const isPhysicalStorage = storageMode === 'FileSystem' || (!storageMode && fileUuid && /^\d+$/.test(fileUuid));

    if (isPhysicalStorage) {
        return (
            <div style={{
                width: '100%',
                height: '100%',
                minHeight: 220,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--text-muted)',
                fontSize: 13
            }}>
                {t('preview.image.ddsPhysicalUnavailable')}
            </div>
        );
    }

    if (failed) {
        return (
            <div style={{
                width: '100%',
                height: '100%',
                minHeight: 220,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--text-muted)',
                fontSize: 13
            }}>
                {t('preview.image.ddsUnavailable')}
            </div>
        );
    }

    return (
        <img
            src={thumbnailUrl(fileUuid)}
            alt={filename || t('preview.image.ddsAlt')}
            onError={() => setFailed(true)}
            style={{ maxWidth: '100%', maxHeight: '100%', width: '100%', height: '100%', objectFit: 'contain' }}
        />
    );
};

export default DdsPreview;
