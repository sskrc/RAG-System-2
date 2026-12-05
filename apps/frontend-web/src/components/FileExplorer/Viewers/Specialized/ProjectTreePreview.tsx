import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import { describeRifx, describeXmlTree, describeZip, isZip } from './media2/project';
import { kv } from './gameAsset/report';
import ReportView from './ReportView';

interface ProjectTreePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 128 * 1024 * 1024;

// After Effects projects (.aep chunk tree, .aepx XML), Director movies (.dir .dcr),
// Animate/Flash XFL (.xfl) and DaVinci Resolve projects (.drp): the structure of
// the file as a tree and tables, as the source for the XML ones.
const ProjectTreePreview: React.FC<ProjectTreePreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const result = useMemo(() => {
        if (state.status !== 'ready') return null;
        const tr = (key: string) => t(`preview.media2.project.${key}`);
        const ext = filename.toLowerCase().split('.').pop() ?? '';
        try {
            const bytes = state.bytes;
            if (ext === 'drp' || isZip(bytes)) return { report: describeZip(bytes, tr) };
            if (ext === 'aepx' || ext === 'xfl') {
                const text = new TextDecoder('utf-8').decode(bytes);
                // An `.xfl` beside a folder is a one-line marker ("PROXY-CS5"); the document is DOMDocument.xml in that folder.
                if (ext === 'xfl' && !text.trimStart().startsWith('<')) {
                    return { report: { summary: text.trim().slice(0, 80), sections: [kv(tr('info'), [[tr('marker'), text.trim().slice(0, 200)]])], source: text } };
                }
                return { report: describeXmlTree(text, tr) };
            }
            return { report: describeRifx(bytes, filename, tr) };
        } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [state, filename, t]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!result) return null;
    if ('error' in result) return <StatusPane tone="error">{t('preview.media2.unreadable', { reason: result.error })}</StatusPane>;
    return <ReportView filename={filename} report={result.report} />;
};

export default ProjectTreePreview;
