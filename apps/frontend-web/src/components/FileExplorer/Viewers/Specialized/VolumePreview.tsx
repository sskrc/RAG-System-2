import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '@rag-system/ui-kit/components/StatusPane';
import { parseCubeHeader } from './cubeHeader';
import styles from './VolumePreview.module.css';

interface VolumePreviewProps {
    value: string;
    filename: string;
}

// Only the header. The volume itself is not drawn yet: this used to show a
// made-up cloud, twenty fixed white dots and a slider that moved the cloud,
// labelled as the slice view, whatever the file held (PA-276). A real slice
// view reads the voxels; until then the preview says only what it knows.
const VolumePreview: React.FC<VolumePreviewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const header = useMemo(() => parseCubeHeader(value), [value]);

    if (!header) {
        return <StatusPane tone="error">{t('preview.specialized.volumeHeaderError')}</StatusPane>;
    }

    const { nx, ny, nz } = header;

    return (
        <div className="vw-shell">
            <div
                className={`vw-scroll ${styles.headerScroll}`}
            >
                <div>
                    <div className={styles.cubeTitle}>{header.title}</div>
                    {/* `--text-muted` rather than the opacity this had: fading
                        dark ink on a light panel costs far more legibility than
                        fading light ink on a dark one. */}
                    <div className={styles.cubeComment}>{header.comment}</div>
                </div>

                <div className={`vw-card ${styles.gridCard}`}>
                    <div className="vw-card-label">{t('preview.specialized.gridInfo')}</div>
                    <div className={styles.gridFacts}>
                        <div>{t('preview.specialized.grid')}: {nx} × {ny} × {nz}</div>
                        <div>{t('preview.specialized.atoms')}: {header.natoms}</div>
                        <div>{t('preview.specialized.file')}: {filename}</div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default VolumePreview;
