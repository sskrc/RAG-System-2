import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { parseCubeHeader } from './cubeHeader';

interface VolumePreviewProps {
    value: string;
    filename: string;
}

// Only the header. The volume itself is not drawn yet: this used to show a
// made-up cloud, twenty fixed white dots and a slider that moved the cloud,
// labelled as the slice view, whatever the file held (PA-276). A real slice
// view reads the voxels; until then the preview says only what it knows.
export const VolumePreview: React.FC<VolumePreviewProps> = ({ value, filename }) => {
    const { t } = useTranslation();
    const header = useMemo(() => parseCubeHeader(value), [value]);

    if (!header) {
        return <StatusPane tone="error">{t('preview.specialized.volumeHeaderError')}</StatusPane>;
    }

    const { nx, ny, nz } = header;

    return (
        <div className="vw-shell">
            <div
                className="vw-scroll"
                style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-7)', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}
            >
                <div>
                    <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-2)' }}>{header.title}</div>
                    {/* `--text-muted` rather than the opacity this had: fading
                        dark ink on a light panel costs far more legibility than
                        fading light ink on a dark one. */}
                    <div style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>{header.comment}</div>
                </div>

                <div className="vw-card" style={{ maxWidth: '360px' }}>
                    <div className="vw-card-label">{t('preview.specialized.gridInfo')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', fontSize: 'var(--text-2)' }}>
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
