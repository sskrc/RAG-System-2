import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, Play } from 'lucide-react';
import { apiClient, errorMessage } from '../../../../lib/api';
import { useFileUrls } from '../Common/ShareContext';
import { ArchiveViewer } from '../ArchiveViewer';
import type { ArchiveContents } from '../../../../types/api.generated';
import styles from './ArchiveListingPreview.module.css';

const V86Preview = React.lazy(() => import('./V86Preview'));

interface ArchiveListingPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    fileSizeBytes?: number;
}

/** The disk images that the emulator can also boot: an ISO is a CD to look into, or to start. */
const BOOTABLE = /\.(iso|img)$/i;

/**
 * The listing of an archive that shares its extension with other files (ARC, a Quake PACK, an
 * optical image), once the registry's sniff has told it is one. The server lists it, as it does
 * any archive; an `.iso` or `.img` can also be started in the emulator, which was all it opened as
 * before.
 */
const ArchiveListingPreview: React.FC<ArchiveListingPreviewProps> = ({ fileUuid, filename, shareToken, fileSizeBytes }) => {
    const { t } = useTranslation();
    const { archiveListUrl } = useFileUrls({ shareToken });
    const [loaded, setLoaded] = useState<{ key: string; contents?: ArchiveContents; error?: string } | null>(null);
    const [emulate, setEmulate] = useState<string | null>(null);
    const key = `${fileUuid}\n${shareToken ?? ''}`;

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            try {
                const res = await apiClient.get<ArchiveContents>(archiveListUrl(fileUuid), { signal });
                if (!signal.aborted) setLoaded({ key, contents: res.data });
            } catch (e) {
                if (!signal.aborted) setLoaded({ key, error: errorMessage(e, t('preview.archiveListing.error')) });
            }
        })();
        return () => {
            controller.abort();
        };
    }, [fileUuid, key, archiveListUrl, t]);

    const current = loaded?.key === key ? loaded : null;
    if (emulate === key) {
        return (
            <React.Suspense fallback={null}>
                <V86Preview fileUuid={fileUuid} filename={filename} shareToken={shareToken} fileSizeBytes={fileSizeBytes} />
            </React.Suspense>
        );
    }
    if (!current) {
        return (
            <div className="status-pane status-pane--stacked">
                <Loader2 className="animate-spin" size={32} />
                <span>{t('preview.archiveListing.reading')}</span>
            </div>
        );
    }
    if (!current.contents) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{current.error}</span>
                {BOOTABLE.test(filename) && (
                    <button type="button" className="ui-primary-action" onClick={() => setEmulate(key)}>
                        {t('preview.archiveListing.boot')}
                    </button>
                )}
            </div>
        );
    }
    return (
        <div className={styles.shell}>
            {BOOTABLE.test(filename) && (
                <div className={`vw-note ${styles.bar}`}>
                    <button type="button" className="ui-primary-action" onClick={() => setEmulate(key)}>
                        <Play size={14} /> {t('preview.archiveListing.boot')}
                    </button>
                </div>
            )}
            <div className={styles.listing}>
                <ArchiveViewer {...current.contents} source={{ filename, fileUuid, shareToken }} />
            </div>
        </div>
    );
};

export default ArchiveListingPreview;
