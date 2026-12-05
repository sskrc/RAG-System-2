import React from 'react';
import FmMusicSource from '../Audio/FmMusic/FmMusicSource';

// A `.pmd` that is a PMD song (PC-98 FM music), not a MikuMikuDance model: the
// FM music viewer plays PMD songs by the extensions `.m`, `.m2` and `.mz`, so
// the song is handed to it under the name `.m`. The file is the same bytes.

interface PmdSongPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
    fileSizeBytes?: number;
}

const PmdSongPreview: React.FC<PmdSongPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid, fileSizeBytes }) => (
    <FmMusicSource
        fileUuid={fileUuid}
        filename={filename.replace(/\.pmd$/i, '.m')}
        shareToken={shareToken}
        shareParentUuid={shareParentUuid}
        fileSizeBytes={fileSizeBytes ?? 0}
    />
);

export default PmdSongPreview;
