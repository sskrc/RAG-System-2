import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { buildContentUrl } from '../Common/fileUrls';
import VideoPlayer from './VideoPlayer';
import { attachMpegts } from './mediaSources';

// MPEG-TS (.m2ts/.mts, AVCHD camcorder clips) and FLV: the app's video player
// with mpegts.js feeding it (architecture-review-video-source-2026-10-18.md).

interface MpegtsPlayerProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MpegtsPlayer: React.FC<MpegtsPlayerProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const unsupported = t('preview.mpegts.unsupported');
    const attach = useMemo(
        () => attachMpegts(new URL(buildContentUrl(fileUuid, shareToken), window.location.href).href, filename, unsupported),
        [fileUuid, filename, shareToken, unsupported],
    );
    return <VideoPlayer fileUuid={fileUuid} filename={filename} shareToken={shareToken} attach={attach} />;
};

export default MpegtsPlayer;
