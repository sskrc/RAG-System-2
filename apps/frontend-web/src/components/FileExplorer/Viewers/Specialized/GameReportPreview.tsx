import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { describeGameFile } from './gameAsset/describe';
import { useGameFile } from './gameAsset/useGameFile';
import ReportView from './ReportView';

interface GameReportPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

// Godot scenes and the project file, Valve materials, ROM patches, TAS movies
// and demos, and virtual-machine descriptions: files that are read for what they
// say, as one report each.
const GameReportPreview: React.FC<GameReportPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const load = useMemo(() => (io: Parameters<typeof describeGameFile>[0]) => describeGameFile(io, filename), [filename]);
    const file = useGameFile(fileUuid, shareToken, filename, load);
    if (file.error) return <StatusPane tone="error">{t('preview.gameAsset.error', { detail: file.error })}</StatusPane>;
    if (file.loading || !file.value) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    return <ReportView filename={filename} report={file.value} />;
};

export default GameReportPreview;
