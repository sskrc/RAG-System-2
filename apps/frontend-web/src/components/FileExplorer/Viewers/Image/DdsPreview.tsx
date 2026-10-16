import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import styles from './DdsPreview.module.css';

interface DdsPreviewProps {
    fileUuid: string;
    filename?: string;
    shareToken?: string;
}

const DdsPreview: React.FC<DdsPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { thumbnailUrl } = useFileUrls({ shareToken });
    const [failed, setFailed] = useState(false);

    if (failed) {
        return (
            <div className={`status-pane status-pane--filled ${styles.unavailableNote}`}>
                {t('preview.image.ddsUnavailable')}
            </div>
        );
    }

    return (
        <img
            src={thumbnailUrl(fileUuid)}
            alt={filename || t('preview.image.ddsAlt')}
            onError={() => setFailed(true)}
            className={styles.ddsImage}
        />
    );
};

export default DdsPreview;
