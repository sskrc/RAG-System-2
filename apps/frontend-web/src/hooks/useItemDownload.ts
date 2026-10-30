import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, errorMessage, routes } from '../lib/api';
import type { Inode } from '../types';

/**
 * Downloading what is selected: one file (as an attachment) or one folder
 * (as a ZIP) streams to disk by the browser; several go into one ZIP built
 * by the server. The explorer and a share's page do the same thing with
 * their own routes: `share` is the share's token, read from the owner's
 * routes through it.
 */
export const useItemDownload = (share?: string) => {
    const { t } = useTranslation();
    const [downloadLoading, setDownloadLoading] = useState(false);

    const handleDownload = useCallback(async (items: Inode[]) => {
        if (items.length === 0) return;
        setDownloadLoading(true);

        try {
            const uuids = items.map((item) => item.file_uuid?.trim()).filter((uuid): uuid is string => Boolean(uuid));
            if (uuids.length === 0) {
                alert(t('hooks.noContent'));
            } else if (uuids.length === 1) {
                const link = document.createElement('a');
                link.href = apiUrl(routes.download, { share, query: { uuid: uuids[0] } });
                link.download = items[0].kind === 'File' ? items[0].name : `${items[0].name}.zip`;
                document.body.appendChild(link);
                link.click();
                link.remove();
            } else {
                const response = await apiClient.post(apiUrl(routes.download, { share }), { uuids }, { responseType: 'blob' });
                const url = window.URL.createObjectURL(new Blob([response.data]));
                const link = document.createElement('a');
                link.href = url;
                link.setAttribute('download', 'selected.zip');
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.URL.revokeObjectURL(url);
            }
        } catch (error) {
            console.error('Download failed:', error);
            // A share's visitor is told what the server said (apiClient reads a blob request's error body itself).
            alert(share ? errorMessage(error, t('shared.actions.downloadSelectedFailed')) : t('hooks.downloadFailed'));
        } finally {
            setDownloadLoading(false);
        }
    }, [share, t]);

    return { downloadLoading, handleDownload };
};
