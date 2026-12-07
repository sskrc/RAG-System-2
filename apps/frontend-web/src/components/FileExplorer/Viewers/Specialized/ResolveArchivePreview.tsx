import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, FolderOpen } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useFolderReader, FolderFileTooLarge, type FolderEntry } from '../Common/useFolderReader';
import { kv, table, type Report } from './gameAsset/report';
import { describeZip, isZip } from './media2/project';
import ReportView from './ReportView';

// A DaVinci Resolve project archive (`x.dra`, a folder): the project exported
// as a `.drp` (a zip of XML) beside the media and the database the archive
// carries. The `.drp` is read through the folder's own routes and described
// as a `.drp` file is (`describeZip`, media2/project.ts); the folder's own
// entries are listed above it. "Open as folder" goes inside when there is none.

interface ResolveArchivePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    folderIno?: number;
    onOpenAsFolder?: () => void;
}

const MAX_DRP_BYTES = 128 * 1024 * 1024;

type Loaded = { key: string; report?: Report; error?: string };

const isDrp = (entry: FolderEntry) => !entry.isDir && /\.drp$/i.test(entry.name);

const ResolveArchivePreview: React.FC<ResolveArchivePreviewProps> = ({ fileUuid, filename, shareToken, folderIno, onOpenAsFolder }) => {
    const { t } = useTranslation();
    const reader = useFolderReader({ fileUuid, shareToken, listIno: folderIno, isFolder: true });
    const key = `${fileUuid}\n${shareToken ?? ''}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        void (async () => {
            try {
                const root = await reader.list('', controller.signal);
                // The project is a `.drp` in the folder, or in a folder of it (the archive may keep it in a subfolder).
                let drpPath: string | null = null;
                const direct = root.find(isDrp);
                if (direct) drpPath = direct.name;
                for (const dir of root.filter((e) => e.isDir).slice(0, 8)) {
                    if (drpPath) break;
                    const inner = (await reader.list(dir.name, controller.signal)).find(isDrp);
                    if (inner) drpPath = `${dir.name}/${inner.name}`;
                }
                if (!drpPath) {
                    if (!controller.signal.aborted) setLoaded({ key, error: t('preview.folderFormat.err.notDra') });
                    return;
                }
                const bytes = await reader.readBytes(drpPath, { signal: controller.signal, maxBytes: MAX_DRP_BYTES });
                if (!bytes || !isZip(bytes)) {
                    if (!controller.signal.aborted) setLoaded({ key, error: t('preview.folderFormat.err.notDra') });
                    return;
                }
                const report = describeZip(bytes, (k) => t(`preview.media2.project.${k}`));
                const listing = table(
                    t('preview.folderFormat.sec.files'),
                    [t('preview.folderFormat.col.name'), t('preview.folderFormat.col.size')],
                    root.map((e) => [e.isDir ? `${e.name}/` : e.name, e.isDir ? '' : String(e.size)]),
                );
                const merged: Report = {
                    ...report,
                    sections: [kv(t('preview.folderFormat.sec.archive'), [[t('preview.folderFormat.col.file'), drpPath]]), listing, ...report.sections],
                };
                if (!controller.signal.aborted) setLoaded({ key, report: merged });
            } catch (e) {
                if (controller.signal.aborted) return;
                setLoaded({ key, error: e instanceof FolderFileTooLarge ? t('preview.folderFormat.err.tooLarge') : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [key, reader, t]);

    const current = loaded?.key === key ? loaded : null;
    if (!current) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (!current.report) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{current.error}</span>
                {onOpenAsFolder && (
                    <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                        <FolderOpen size={14} />
                        {t('preview.folderFormat.openAsFolder')}
                    </button>
                )}
            </div>
        );
    }
    return <ReportView filename={filename} report={current.report} />;
};

export default ResolveArchivePreview;
