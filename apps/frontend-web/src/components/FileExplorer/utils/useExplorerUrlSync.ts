import { useEffect, useRef } from 'react';
import { api, apiClient } from '../../../lib/api';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';
import {
    DIR_QUERY_PARAM,
    FILE_QUERY_PARAM,
    PREVIEW_QUERY_PARAM,
    getDirTokenFromUrl,
    getDirectoryTokenForUrl,
    getDirectoryUrl,
    getFileUuidFromUrl,
    getPreviewOpenFromUrl,
    resolveInodeFromToken,
    seedInitialFolderHistory,
    setDirTokenInUrl,
    setFileUuidInUrl,
    setPreviewOpenInUrl,
} from './explorerUrl';
import type { Crumb, useFolderNavigation } from './useFolderNavigation';
import type { PreviewPop } from './useFullPreview';
import type { SelectionPop } from './useExplorerSelection';

interface ExplorerUrlSyncOptions {
    rootName: string;
    navigation: ReturnType<typeof useFolderNavigation>;
    /** The selection: one file (not a folder) is named in the URL. */
    selectedFiles: Inode[];
    /** The open preview: named in the URL with `&preview=1`. */
    previewFile: Inode | null;
    /** A folder or file the URL named: shown, with nothing selected or previewed from before. */
    clearView: () => void;
    /** The file the URL named, selected with its details. */
    selectFile: (file: Inode) => void;
    /** The file the URL named, selected and previewed. */
    previewFileFromUrl: (file: Inode) => void;
    /** Back or Forward over the preview's entry, or touch selection mode's. */
    popPreview: () => PreviewPop;
    popSelection: () => SelectionPop;
}

/**
 * The explorer and its URL, both ways. On load and on Back / Forward the
 * URL is read (`?file=`, `?dir=`, `?preview=1`) and the explorer moves
 * there, seeding one history entry per folder of a deep link so Back walks
 * up. Afterwards the explorer writes the URL: the folder's token, the
 * selected file, the open preview.
 *
 * One popstate listener: the preview and touch selection mode look first,
 * and Back over their own entry (the folder unchanged) is theirs alone; any
 * other move is a restore. A restore is stale once a newer one started or
 * the user moved by hand (PA-146).
 */
export const useExplorerUrlSync = (options: ExplorerUrlSyncOptions) => {
    const { navigation, rootName } = options;
    const hydratedRef = useRef(false);
    const restoringRef = useRef(false);

    // The folder's token in the URL follows the folder shown (after the
    // first restore, which reads the URL rather than writing it).
    const { currentIno } = navigation;
    useEffect(() => {
        if (!hydratedRef.current) return undefined;
        if (currentIno <= 1) {
            setDirTokenInUrl(null);
            return undefined;
        }
        let cancelled = false;
        void apiClient.get(api.fs(`metadata/${currentIno}`))
            .then((resp) => {
                if (cancelled) return;
                const inode = resp.data as Inode;
                setDirTokenInUrl(inode.kind === 'Directory' ? getDirectoryTokenForUrl(inode) : null);
            })
            .catch((err) => {
                if (cancelled) return;
                console.warn('Failed to sync directory URL token:', err);
                setDirTokenInUrl(null);
            });
        return () => {
            cancelled = true;
        };
    }, [currentIno]);

    const restore = useEventCallback(async (source: 'initial' | 'popstate') => {
        // Even the synchronous "back to the root" below must stop an older
        // restore that is still awaiting.
        const generation = navigation.nextGeneration();
        const isStale = () => generation !== navigation.generation();
        const seedHistory = source === 'initial';
        const fallbackCrumbs = (ino: number): Crumb[] => [{ id: 1, name: rootName }, { id: ino, name: `#${ino}` }];

        const showDirectory = async (directory: Inode) => {
            if (directory.kind !== 'Directory') return false;
            setFileUuidInUrl(null);
            setDirTokenInUrl(getDirectoryTokenForUrl(directory));
            setPreviewOpenInUrl(false);
            let crumbs: Crumb[];
            try {
                crumbs = await navigation.crumbsTo(directory.id);
                if (seedHistory) seedInitialFolderHistory(crumbs, getDirectoryUrl(getDirectoryTokenForUrl(directory)));
            } catch (pathError) {
                console.warn('Failed to restore directory path from URL:', pathError);
                crumbs = fallbackCrumbs(directory.parent_id || 1);
            }
            if (isStale()) return true;
            navigation.show(directory.id, crumbs);
            options.clearView();
            return true;
        };

        const showFile = async (file: Inode, openPreview: boolean) => {
            if (file.kind === 'Directory') return showDirectory(file);
            const parentIno = file.parent_id || 1;
            setFileUuidInUrl(file.file_uuid || null);
            let crumbs: Crumb[];
            try {
                crumbs = await navigation.crumbsTo(parentIno);
                if (seedHistory) {
                    const fileUrl = new URL(window.location.href);
                    fileUrl.searchParams.delete(PREVIEW_QUERY_PARAM);
                    if (file.file_uuid) fileUrl.searchParams.set(FILE_QUERY_PARAM, file.file_uuid);
                    if (parentIno > 1) fileUrl.searchParams.set(DIR_QUERY_PARAM, String(parentIno));
                    else fileUrl.searchParams.delete(DIR_QUERY_PARAM);
                    seedInitialFolderHistory(crumbs, fileUrl);
                }
            } catch (pathError) {
                console.warn('Failed to restore file path from URL:', pathError);
                crumbs = fallbackCrumbs(parentIno);
            }
            if (isStale()) return true;
            navigation.show(parentIno, crumbs);
            options.clearView();
            if (openPreview && file.file_uuid) {
                options.previewFileFromUrl(file);
            } else {
                options.selectFile(file);
                setPreviewOpenInUrl(false);
            }
            return true;
        };

        const fileToken = getFileUuidFromUrl();
        const dirToken = getDirTokenFromUrl();
        const previewRequested = getPreviewOpenFromUrl();
        if (!fileToken && !dirToken) {
            if (previewRequested) setPreviewOpenInUrl(false);
            if (source === 'popstate') {
                navigation.show(1, [{ id: 1, name: rootName }]);
                options.clearView();
            }
            return;
        }

        restoringRef.current = true;
        try {
            if (fileToken) {
                const file = await resolveInodeFromToken(fileToken);
                if (isStale()) return;
                if (await showFile(file, previewRequested)) return;
            }
            if (dirToken) {
                const directory = await resolveInodeFromToken(dirToken);
                if (isStale()) return;
                if (await showDirectory(directory)) return;
                if (!isStale()) setDirTokenInUrl(null);
            }
        } catch (err) {
            console.warn('Failed to restore explorer state from URL:', err);
            if (fileToken) {
                if (!isStale()) setFileUuidInUrl(null);
                if (dirToken) {
                    try {
                        const directory = await resolveInodeFromToken(dirToken);
                        if (!isStale() && !(await showDirectory(directory))) setDirTokenInUrl(null);
                    } catch (dirErr) {
                        console.warn('Failed to restore directory from URL:', dirErr);
                        if (!isStale()) setDirTokenInUrl(null);
                    }
                }
            } else if (dirToken && !isStale()) {
                setDirTokenInUrl(null);
            }
        } finally {
            if (!isStale()) restoringRef.current = false;
        }
    });

    const onPopState = useEventCallback(() => {
        const preview = options.popPreview();
        // Back over the preview's own entry, or touch selection mode's: the
        // folder in the URL is the one shown, so there is nothing to restore.
        if (preview) {
            if (preview.left && preview.sameFolder) return;
        } else if (options.popSelection()?.sameFolder) {
            return;
        }
        void restore('popstate');
    });

    useEffect(() => {
        hydratedRef.current = true;
        void restore('initial');
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, [onPopState, restore]);

    // The URL names the open preview, or else the one file selected.
    const { previewFile, selectedFiles } = options;
    useEffect(() => {
        if (restoringRef.current) return;
        if (previewFile?.kind !== 'Directory' && previewFile?.file_uuid) {
            setFileUuidInUrl(previewFile.file_uuid);
            setPreviewOpenInUrl(true);
            return;
        }
        setPreviewOpenInUrl(false);
        const single = selectedFiles.length === 1 && selectedFiles[0].kind !== 'Directory' ? selectedFiles[0].file_uuid : null;
        setFileUuidInUrl(single || null);
    }, [previewFile, selectedFiles]);
};
