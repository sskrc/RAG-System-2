import React, { useState, useEffect, useRef, useCallback, useMemo, useEffectEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, errorMessage, errorStatus, apiUrl, routes } from '../lib/api';
import { motion } from 'framer-motion';
import { Download, Folder, Lock, AlertCircle, Share2, Loader2, UploadCloud, Trash2, Pencil } from 'lucide-react';
import { formatSize } from '../utils/fileUtils';
import { useIsMobile } from '../hooks/useIsMobile';
import { FileList } from '../components/FileExplorer/Components/FileList';
import { FileGrid } from '../components/FileExplorer/Components/FileGrid';
import ExplorerToolbar from '../components/FileExplorer/Components/ExplorerToolbar';
import DeleteConfirmModal from '../components/FileExplorer/Modals/DeleteConfirmModal';
import RenameModal from '../components/FileExplorer/Modals/RenameModal';
import ConflictModal from '../components/FileExplorer/Modals/ConflictModal';
import UploadJobMonitor from '../components/UploadJobMonitor';
import { FileUploadProvider } from '../contexts/FileUploadProvider';
import { useFileUploadGlobal } from '../contexts/FileUploadContext';
import useEventCallback from '../hooks/useEventCallback';
import { useFileNavigatorSelection } from '../components/FileExplorer/utils/fileNavigator';
import { useExplorerView } from '../components/FileExplorer/utils/useExplorerView';
import { useExplorerDialog } from '../components/FileExplorer/utils/useExplorerDialog';
import { usePageStrip } from '../hooks/usePageStrip';
import { useShowHidden } from '../hooks/useShowHidden';
import type { Inode } from '../types';
import { BREAKPOINT } from '../theme/breakpoints';
import { useOptionalConfig } from '../contexts/ConfigContext';
import styles from './SharedView.module.css';

const FullPreviewOverlay = React.lazy(() => import('../components/FileExplorer/FullPreviewOverlay'));
const PhotoExplorer = React.lazy(() => import('../components/Photos/PhotoExplorer'));

interface SharedItemInfo {
    name: string;
    is_dir: boolean;
    size: number;
    mtime: number;
    file_uuid?: string | null;
    preview_url?: string | null;
    has_password: boolean;
    expires_at?: number | null;
    mime_type?: string;
    allow_write?: boolean;
    allow_photo_mode?: boolean;
    is_photo_album?: boolean;
    /** False while a password-protected share is still locked: name / size /
     *  file_uuid / preview_url are redacted until the password is verified. */
    password_verified?: boolean;
    [key: string]: unknown;
}

interface SharedPreviewFile {
    file: Inode;
    parentUuid?: string;
}

/**
 * A shared file's bytes, thumbnail and photo preview are the owner's file
 * routes read from the share's root (`share` on `apiUrl`).
 */
const SHARED_FILE_ROUTES = { content: routes.file, thumbnail: routes.fileThumbnail, preview: routes.filePreview };
const publicShareFileUrl = (token: string, endpoint: keyof typeof SHARED_FILE_ROUTES, fileUuid: string) =>
    apiUrl(SHARED_FILE_ROUTES[endpoint], { uuid: fileUuid.trim() }, { share: token });

/** A shared file's preview has no close button (`hideCloseButton`). */
const keepSharedFileOpen = () => {};

/**
 * A share's entry as the explorer's lists show it. A share's entries have no
 * inode numbers for the visitor, so each path gets a number of its own
 * (`id`), kept for the page's life: the lists and the selection compare ids,
 * and a path read back from the number used to stand in for one.
 */
const toSharedInode = (item: SharedItemInfo, id: number, token: string): Inode => {
    const isDir = Boolean(item.is_dir);
    const fileUuid = item.file_uuid?.trim() || '';
    return {
        id,
        parent_id: 0,
        name: item.name,
        kind: isDir ? 'Directory' : 'File',
        size: Number(item.size) || 0,
        mtime: item.mtime ? new Date(Number(item.mtime) * 1000).toISOString() : '',
        file_uuid: fileUuid,
        acl: { entries: {}, inherit: true, inherit_owner: true },
        owner_uid: 0,
        owner_gid: 0,
        mode: 0,
        mime_type: item.mime_type || undefined,
        thumbnail_url: isDir || !fileUuid ? undefined : publicShareFileUrl(token, 'thumbnail', fileUuid),
        content_url: isDir || !fileUuid ? undefined : publicShareFileUrl(token, 'content', fileUuid),
        preview_url: isDir || !fileUuid ? undefined : (item.preview_url || publicShareFileUrl(token, 'preview', fileUuid)),
    };
};

const getUiText = (t: (key: string) => string) => ({
    password: {
        title: t('shared.password.title'),
        subtitle: t('shared.password.subtitle'),
        placeholder: t('shared.password.placeholder'),
        unlock: t('shared.password.unlock'),
        verifying: t('shared.password.verifying'),
        invalid: t('shared.password.invalid'),
        verifyFailed: t('shared.password.verifyFailed'),
        network: t('shared.password.network'),
    },
    error: {
        title: t('shared.error.title'),
        subtitle: t('shared.error.subtitle'),
        failedFetch: t('shared.error.failedFetch'),
        failedContents: t('shared.error.failedContents'),
    },
    actions: {
        downloadZip: t('shared.actions.downloadZip'),
        downloadSelected: t('shared.actions.downloadSelected'),
        upload: t('shared.actions.upload'),
        newFolder: t('shared.actions.newFolder'),
        rename: t('shared.actions.rename'),
        delete: t('shared.actions.delete'),
        filesMode: t('shared.actions.filesMode'),
        photosMode: t('shared.actions.photosMode'),
        newFolderDefault: t('shared.actions.newFolderDefault'),
        newFolderPrompt: t('shared.actions.newFolderPrompt'),
        renamePrompt: t('shared.actions.renamePrompt'),
        directoryContents: t('shared.actions.directoryContents'),
        items: t('shared.actions.items'),
        emptyDir: t('shared.actions.emptyDir'),
        dropToUpload: t('shared.actions.dropToUpload'),
        downloadSelectedFailed: t('shared.actions.downloadSelectedFailed'),
    },
    table: {
        name: t('shared.table.name'),
        size: t('shared.table.size'),
        modified: t('shared.table.modified'),
    },
    pages: {
        download: t('shared.pages.download'),
        files: t('shared.pages.files'),
        photos: t('shared.pages.photos'),
    }
});
/** A folder opened below the share's root: its name and its uuid. */
interface ShareStep {
    name: string;
    uuid: string;
}

/** What one read of a folder returned, and which folder it was. */
interface ShareListing {
    uuid: string;
    items: SharedItemInfo[];
}

/** The token is the last segment of the page's URL. */
const shareTokenFromLocation = () => {
    const pathParts = window.location.pathname.split('/');
    return pathParts[pathParts.length - 1];
};

const SharedView: React.FC = () => {
    const { t } = useTranslation();
    const { handleUpload } = useFileUploadGlobal();
    const [token] = useState(shareTokenFromLocation);
    const [info, setInfo] = useState<SharedItemInfo | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [password, setPassword] = useState('');
    // A folder's read answered 401: the unlock cookie ran out. Set by that
    // answer only, and cleared by the info that is read after a password
    // (`applyInfo`). Whether the password is asked for is derived from it
    // and from the info (`needsPassword`), not written.
    const [contentsDenied, setContentsDenied] = useState(false);
    const [verifying, setVerifying] = useState(false);
    const [contentsLoading, setContentsLoading] = useState(false);
    const [verifyError, setVerifyError] = useState<string>('');
    // The instance's name and language come with the shell settings, which
    // the app reads once for every page (ConfigProvider).
    const instanceName = useOptionalConfig()?.config?.instance_name?.trim() || 'RAG-System';
    // The folder open below the root, as the steps taken to get there. The
    // one place that says which folder is open: the path, the folder's uuid
    // and the way back are all read from it.
    const [trail, setTrail] = useState<ShareStep[]>([]);
    const [listing, setListing] = useState<ShareListing | null>(null);
    // The newest read of a folder: an older one that answers later is dropped.
    const latestReadRef = useRef(0);
    const [previewFile, setPreviewFile] = useState<SharedPreviewFile | null>(null);
    const [selectedFiles, setSelectedFiles] = useState<Inode[]>([]);
    const [writeBusy, setWriteBusy] = useState(false);
    const dialogs = useExplorerDialog();
    const dialog = dialogs.dialog;
    const [isCreatingFolder, setIsCreatingFolder] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');
    const [dragUploadActive, setDragUploadActive] = useState(false);
    const toolbarFileInputRef = useRef<HTMLInputElement | null>(null);
    const newFolderInputRef = useRef<HTMLInputElement | null>(null);
    const fileNavigatorRef = useRef<HTMLDivElement | null>(null);
    // A number per entry path (`toSharedInode`); 0 is the share itself.
    const rowIdByPathRef = useRef<Map<string, number>>(new Map([['', 0]]));
    const rowIdOf = useCallback((path: string) => {
        const ids = rowIdByPathRef.current;
        let id = ids.get(path);
        if (id === undefined) {
            id = ids.size;
            ids.set(path, id);
        }
        return id;
    }, []);
    const dragUploadDepthRef = useRef(0);
    const isMobile = useIsMobile(BREAKPOINT.COMPACT);

    const needsPassword = contentsDenied || Boolean(info?.has_password && !info.password_verified);
    const rootUuid = info?.file_uuid?.trim() || '';
    const currentPath = trail.map((step) => step.name).join('/');
    const currentDirectoryUuid = trail.length > 0 ? trail[trail.length - 1].uuid : rootUuid;
    // The rows of the folder that is open. An answer for another folder (the
    // one left a moment ago) is not this folder's rows.
    const contents = useMemo(
        () => (listing && listing.uuid === currentDirectoryUuid ? listing.items : []),
        [listing, currentDirectoryUuid],
    );
    // Built from the share's info, not kept in state: there is nothing that
    // closes it, so it is shown for as long as the share is a file.
    const sharedFile = useMemo(
        () => (info && !info.is_dir && !needsPassword ? toSharedInode(info, 0, token) : null),
        [info, needsPassword, token],
    );

    useEffect(() => {
        const baseTitle = instanceName.trim() || 'RAG-System';
        const shareName = info?.name?.trim() || '';
        document.title = shareName ? `${shareName} | ${baseTitle}` : baseTitle;
    }, [info?.name, instanceName]);

    /** Open another folder: nothing stays selected from the last one, and a new folder's name is no longer being asked for. */
    const goToFolder = useEventCallback((nextTrail: ShareStep[]) => {
        setTrail(nextTrail);
        setSelectedFiles([]);
        setIsCreatingFolder(false);
    });

    const applyInfo = (data: SharedItemInfo) => {
        setInfo(data);
        setContentsDenied(false);
    };

    const fetchInfo = async (shareTokenValue: string) => {
        setLoading(true);
        try {
            const res = await apiClient.get(apiUrl(routes.shareInfo, { token: shareTokenValue }));
            applyInfo(res.data as SharedItemInfo);
            setLoading(false);
        } catch (e) {
            setError(errorMessage(e, getUiText(t).error.failedFetch));
            setLoading(false);
        }
    };

    const initializeOnMount = useEffectEvent(() => {
        void fetchInfo(token);
    });

    useEffect(() => {
        initializeOnMount();
    }, []);

    const fetchContents = async (shareTokenValue: string, directoryUuid: string = '') => {
        const read = ++latestReadRef.current;
        setContentsLoading(true);
        try {
            const res = await apiClient.get(apiUrl(routes.shareChildren, { token: shareTokenValue }), {
                params: { uuid: directoryUuid || undefined }
            });
            if (read !== latestReadRef.current) return;
            if (Array.isArray(res.data)) {
                setListing({ uuid: directoryUuid, items: res.data });
            }
            setContentsLoading(false);
        } catch (e) {
            if (read !== latestReadRef.current) return;
            // 401 = the unlock cookie expired: ask for the password again
            // rather than showing an error page (PA-288).
            if (errorStatus(e) === 401) {
                setContentsDenied(true);
            } else {
                setError(errorMessage(e, getUiText(t).error.failedContents));
            }
            setContentsLoading(false);
        }
    };

    const loadDirectoryContents = useEffectEvent((shareTokenValue: string, directoryUuid: string) => {
        void fetchContents(shareTokenValue, directoryUuid);
    });

    useEffect(() => {
        if (token && info?.is_dir && currentDirectoryUuid && !needsPassword) {
            loadDirectoryContents(token, currentDirectoryUuid);
        }
    }, [token, info?.is_dir, currentDirectoryUuid, needsPassword]);

    useEffect(() => {
        if (!isCreatingFolder) return;
        const timer = window.setTimeout(() => newFolderInputRef.current?.select(), 50);
        return () => window.clearTimeout(timer);
    }, [isCreatingFolder]);

    const handleVerify = async (e: React.FormEvent) => {
        e.preventDefault();
        setVerifying(true);
        setVerifyError('');
        try {
            await apiClient.post(apiUrl(routes.shareVerify, { token }), { password });
            // The pre-verification info is redacted (no name / file_uuid /
            // preview_url); fetch the real one now that the cookie is set.
            // The folder that was open stays open.
            await fetchInfo(token);
        } catch (e) {
            const text = getUiText(t).password;
            if (errorStatus(e) === 401) {
                setVerifyError(text.invalid);
            } else {
                setVerifyError(text.verifyFailed);
            }
        } finally {
            setVerifying(false);
        }
    };

    /** Where an entry of the open folder is in the share. */
    const pathOf = useCallback((name: string) => (currentPath ? `${currentPath}/${name}` : name), [currentPath]);
    const mapToInode = useCallback((item: SharedItemInfo): Inode => toSharedInode(item, rowIdOf(pathOf(item.name)), token), [pathOf, rowIdOf, token]);

    const inodes = useMemo(() => contents.map(mapToInode), [contents, mapToInode]);
    // The explorer's search, sort and dot-file rule (the per-browser preference).
    const [showHidden] = useShowHidden();
    const { search, setSearch, sort, sortBy, viewMode, setViewMode, sortedFiles: filteredInodes } = useExplorerView(inodes, showHidden);

    /** The whole shared folder as a ZIP (a single file downloads from its preview's toolbar). */
    const handleDownload = () => {
        const uuid = info?.file_uuid?.trim() || currentDirectoryUuid;
        window.location.href = apiUrl(routes.download, { share: token, query: { uuid: uuid || undefined } });
    };

    const handleDownloadSelected = async () => {
        if (!info?.is_dir || selectedFiles.length === 0) return;
        const uuids = selectedFiles
            .map((file) => String(file.file_uuid || '').trim())
            .filter(Boolean);
        if (uuids.length === 0) return;

        if (uuids.length === 1) {
            window.location.href = apiUrl(routes.download, { share: token, query: { uuid: uuids[0] } });
            return;
        }

        try {
            const response = await apiClient.post(
                apiUrl(routes.download, { share: token }),
                { uuids },
                { responseType: 'blob' },
            );
            const blobUrl = window.URL.createObjectURL(response.data);
            const link = document.createElement('a');
            link.href = blobUrl;
            link.download = 'selected.zip';
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.URL.revokeObjectURL(blobUrl);
        } catch (e) {
            // apiClient reads a blob request's error body itself.
            alert(errorMessage(e, getUiText(t).actions.downloadSelectedFailed));
        }
    };

    const refreshCurrentDirectory = () => {
        if (token && info?.is_dir && currentDirectoryUuid) {
            fetchContents(token, currentDirectoryUuid);
        }
    };

    // Each file is a job of the corner's widget: its progress, a cancel, the
    // name that is taken asked about, a large file in chunks. The folder is
    // read again once they are all done, if it is still the one shown
    // (shared-upload-chunks-2026-10-18.md).
    const refreshIfShown = useEventCallback((folderUuid: string) => {
        if (folderUuid === currentDirectoryUuid) refreshCurrentDirectory();
    });
    const handleUploadFiles = (files: FileList | null) => {
        if (!files || files.length === 0 || !info?.allow_write || !token || !currentDirectoryUuid) return;
        const folderUuid = currentDirectoryUuid;
        void handleUpload(Array.from(files), { kind: 'share', token, folderUuid }, () => refreshIfShown(folderUuid));
    };

    const handleStartCreateDirectory = () => {
        if (!info?.allow_write) return;
        setNewFolderName(getUiText(t).actions.newFolderDefault);
        setIsCreatingFolder(true);
    };

    const confirmCreateDirectory = async () => {
        if (!info?.allow_write) return;
        const name = newFolderName.trim();
        if (!name) {
            setIsCreatingFolder(false);
            return;
        }
        setWriteBusy(true);
        try {
            await apiClient.post(apiUrl(routes.shareDirectories, { token }), {
                parent_uuid: currentDirectoryUuid,
                name,
                overwrite: false,
            });
            setIsCreatingFolder(false);
            setNewFolderName(getUiText(t).actions.newFolderDefault);
            refreshCurrentDirectory();
        } catch (e) {
            alert(errorMessage(e, getUiText(t).error.failedContents));
        } finally {
            setWriteBusy(false);
        }
    };

    const handleRenameSelected = () => {
        if (!info?.allow_write || selectedFiles.length !== 1 || !selectedFiles[0].file_uuid?.trim()) return;
        dialogs.rename(selectedFiles[0]);
    };

    /** Rename the row the dialog names (`ino` is its number in this page). */
    const handleConfirmRename = async (ino: number, nextName: string) => {
        const uuid = inodes.find((inode) => inode.id === ino)?.file_uuid?.trim();
        if (!uuid) return;
        setWriteBusy(true);
        try {
            await apiClient.post(apiUrl(routes.shareFilesRename, { token }), {
                uuid,
                new_name: nextName,
            });
            setSelectedFiles([]);
            refreshCurrentDirectory();
        } catch (e) {
            if (errorStatus(e) === 409) {
                throw Object.assign(
                    new Error(t('shared.actions.renameConflict.message', {
                        name: nextName,
                    }) as string),
                    { code: 'NAME_CONFLICT' }
                );
            }
            throw new Error(t('hooks.renameFailed') as string);
        } finally {
            setWriteBusy(false);
        }
    };

    const handleDeleteSelected = (files = selectedFiles) => {
        if (!info?.allow_write || files.length === 0) return;
        dialogs.open({ kind: 'delete', items: files });
    };

    const confirmDeleteSelected = async (items: Inode[]) => {
        if (!info?.allow_write || items.length === 0) return;
        dialogs.close();
        setWriteBusy(true);
        // Each item on its own, as uploads are (PA-258): one refused delete
        // used to throw out of the loop, leave the rest, say nothing and not
        // even re-read the folder (PA-327).
        const failures: string[] = [];
        try {
            for (const item of items) {
                try {
                    await apiClient.delete(apiUrl(routes.shareFiles, { token }), {
                        params: { uuid: String(item.file_uuid || '') },
                    });
                } catch (e) {
                    failures.push(`${item.name}: ${errorMessage(e, t('shared.actions.deleteFailedItem'))}`);
                }
            }
            setSelectedFiles([]);
            refreshCurrentDirectory();
        } finally {
            setWriteBusy(false);
        }
        if (failures.length > 0) {
            alert(`${t('shared.actions.deleteFailed', { count: failures.length })}\n${failures.join('\n')}`);
        }
    };

    const ui = useMemo(() => getUiText(t), [t]);
    const canWriteShare = Boolean(info?.is_dir && info.allow_write);
    const isPhotoAlbumShare = Boolean(info?.is_photo_album);
    const canUsePhotoMode = Boolean(info?.allow_photo_mode && (info.is_dir || isPhotoAlbumShare));
    const sharedPages = useMemo(() => {
        const pages: Array<{ key: 'download' | 'files' | 'photos'; label: string }> = [
            { key: 'download', label: ui.pages.download },
        ];

        if (info?.is_dir) {
            pages.push({ key: 'files', label: ui.pages.files });
            if (canUsePhotoMode) {
                pages.push({ key: 'photos', label: ui.pages.photos });
            }
        }

        return pages;
    }, [canUsePhotoMode, info?.is_dir, ui.pages.download, ui.pages.files, ui.pages.photos]);
    const { activePage, goTo: navigateToPage, stripRef: pageStripRef } = usePageStrip(sharedPages.length);
    const activePageKey = sharedPages[activePage]?.key || 'download';
    const canDropUpload = Boolean(canWriteShare && activePageKey === 'files' && !writeBusy);

    const dragHasFiles = (event: React.DragEvent<HTMLElement>) =>
        Array.from(event.dataTransfer.types || []).includes('Files');

    const handleUploadDragEnter = (event: React.DragEvent<HTMLElement>) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!canDropUpload) return;
        dragUploadDepthRef.current += 1;
        setDragUploadActive(true);
    };

    const handleUploadDragOver = (event: React.DragEvent<HTMLElement>) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!canDropUpload) return;
        event.dataTransfer.dropEffect = 'copy';
        setDragUploadActive(true);
    };

    const handleUploadDragLeave = (event: React.DragEvent<HTMLElement>) => {
        if (!dragUploadActive) return;
        event.preventDefault();
        event.stopPropagation();
        dragUploadDepthRef.current = Math.max(0, dragUploadDepthRef.current - 1);
        if (dragUploadDepthRef.current === 0) {
            setDragUploadActive(false);
        }
    };

    const handleUploadDrop = (event: React.DragEvent<HTMLElement>) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        dragUploadDepthRef.current = 0;
        setDragUploadActive(false);
        if (!canDropUpload) return;
        handleUploadFiles(event.dataTransfer.files);
    };

    const openSharedFile = useCallback((file: Inode) => {
        if (file.kind === 'Directory') {
            goToFolder([...trail, { name: file.name, uuid: file.file_uuid?.trim() || '' }]);
            return;
        }

        setPreviewFile({
            file,
            parentUuid: currentDirectoryUuid || info?.file_uuid || undefined,
        });
    }, [currentDirectoryUuid, goToFolder, info?.file_uuid, trail]);

    /** Back one folder, as the toolbar's arrow does. */
    const goUp = () => goToFolder(trail.slice(0, -1));
    /** A breadcrumb's `id` is the folder's path (the root's is empty). */
    const goToCrumb = (id: string) => {
        const depth = id ? id.split('/').length : 0;
        if (depth < trail.length) goToFolder(trail.slice(0, depth));
    };

    const previewableInodes = useMemo(
        () => filteredInodes.filter(file => file.kind !== 'Directory'),
        [filteredInodes]
    );

    const previewIndex = useMemo(() => {
        if (!previewFile) return -1;
        return previewableInodes.findIndex(file => file.id === previewFile.file.id);
    }, [previewFile, previewableInodes]);

    const hasPreviewPrev = previewIndex > 0;
    const hasPreviewNext = previewIndex !== -1 && previewIndex < previewableInodes.length - 1;

    const moveSharedPreview = useCallback((offset: -1 | 1) => {
        if (previewIndex === -1) return;
        const nextFile = previewableInodes[previewIndex + offset];
        if (!nextFile) return;
        setPreviewFile({
            file: nextFile,
            parentUuid: previewFile?.parentUuid || currentDirectoryUuid || info?.file_uuid || undefined,
        });
    }, [currentDirectoryUuid, info?.file_uuid, previewFile?.parentUuid, previewIndex, previewableInodes]);

    const {
        cursorId: focusedFileId,
        focusFile: focusFileWithoutSelection,
        handleFileClick,
        handleKeyDown: handleFileNavigatorKeyDown,
        handleMouseDownCapture: handleFileNavigatorMouseDownCapture,
    } = useFileNavigatorSelection({
        files: filteredInodes,
        selectedFiles,
        onSelect: setSelectedFiles,
        viewMode,
        fileNavigatorRef,
        disabled: !info?.is_dir || activePageKey !== 'files' || !!previewFile,
        onOpenFile: openSharedFile,
        onDeleteFiles: canWriteShare ? handleDeleteSelected : undefined,
    });

    if (loading && !info) {
        return (
            <div className={styles.loadingScreen}>
                <div className={styles.loadingCard}>
                    <Loader2 className={`animate-spin ${styles.loadingSpinner}`} size={48} />
                    <div className={styles.loadingText}>
                        {t('shared.loading')}
                    </div>
                </div>
            </div>
        );
    }

    if (error) {
        const text = getUiText(t);
        return (
            <div className={styles.errorScreen}>
                <div className={`glass ${styles.errorCard}`}>
                    <div className={styles.errorIconBadge}>
                        <AlertCircle size={40} className={styles.errorIcon} />
                    </div>
                    <h1 className={styles.errorTitle}>{text.error.title}</h1>
                    <p className={styles.errorSubtitle}>{text.error.subtitle}</p>
                    <p className={styles.errorDetail}>{error}</p>
                </div>
            </div>
        );
    }

    if (needsPassword) {
        const text = getUiText(t).password;
        return (
            <div
                className={styles.passwordScreen}
            >
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    className={styles.passwordCard}
                >
                    <div className={styles.passwordTitle}>
                        <Lock size={16} />
                        {text.title}
                    </div>
                    <div className={styles.passwordSubtitle}>
                        {text.subtitle}
                    </div>
                    <form onSubmit={handleVerify} className={styles.passwordForm}>
                        <input
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder={text.placeholder}
                            className={styles.passwordInput}
                            autoFocus
                        />
                        <button
                            type="submit"
                            disabled={verifying}
                            className={`${styles.unlockButton} ${verifying ? styles.unlockButtonVerifying : styles.unlockButtonIdle}`}
                        >
                            {verifying ? text.verifying : text.unlock}
                        </button>
                    </form>
                    <div className={styles.verifyError}>
                        {verifyError}
                    </div>
                </motion.div>
            </div>
        );
    }

    const pathStack = [
        { id: '', name: info?.name || 'Share' },
        ...trail.map((step, idx) => ({
            id: trail.slice(0, idx + 1).map((s) => s.name).join('/'),
            name: step.name,
        }))
    ];
    // A shared file is its preview, which cannot be closed and carries the
    // download button; there is no other page for it to fall back to.
    if (sharedFile) {
        return (
            <div className={styles.sharedFileScreen}>
                <React.Suspense fallback={<div className="ui-loading-note">{t('common.loading')}</div>}>
                    <FullPreviewOverlay
                        file={sharedFile}
                        fileUuid={sharedFile.file_uuid || undefined}
                        filename={sharedFile.name}
                        onClose={keepSharedFileOpen}
                        shareToken={token}
                        isPersistent={true}
                        hideCloseButton={true}
                    />
                </React.Suspense>
            </div>
        );
    }

    if (info?.is_dir) {
        return (
            <div className={styles.folderScreen}>
                <header className={`shared-header ${styles.portalHeader}`}
                >
                    <div className={styles.portalBrand}>
                        <Share2 color="var(--accent-primary)" size={18} strokeWidth={2.2} className={styles.portalIcon} />
                        <div className={styles.portalHeading}>
                            <h1 className={`ui-text-ellipsis ${styles.instanceName}`}>
                                {instanceName}
                            </h1>
                            <p className={styles.portalTagline}>
                                {t('shared.securePortal')}
                            </p>
                        </div>
                    </div>

                    <div
                        role="tablist"
                        aria-label={instanceName}
                        className={styles.pageTabs}
                    >
                        {sharedPages.map((page, index) => {
                            const isActive = activePage === index;
                            return (
                                <button className={`shared-tab ${styles.pageTab} ${isActive ? styles.pageTabActive : styles.pageTabInactive}`}
                                    key={page.key}
                                    onClick={() => navigateToPage(index)}
                                    aria-selected={isActive}
                                    role="tab"

                                >
                                    {page.label}
                                </button>
                            );
                        })}
                    </div>
                </header>

                <div
                    ref={pageStripRef}
                    className={`shared-pager-scroll ${styles.pageStrip}`}
                >
                    <section
                        className={styles.page}
                    >
                        <div className={`shared-body ${styles.downloadBody}`}>
                            <div
                                aria-hidden="true"
                                className={styles.downloadGlow}
                            />
                            <motion.div className={`shared-folder-layout ${styles.downloadLayout}`}
                                initial={{ opacity: 0, y: 12 }}
                                animate={{ opacity: 1, y: 0 }}
                            >
                                <div className={styles.folderSummary}>
                                    <div className={styles.folderHeading}>
                                        <div className={`shared-folder-icon ${styles.folderIconTile}`}>
                                            <Folder size={isMobile ? 30 : 38} color="var(--accent-primary)" strokeWidth={1.5} />
                                        </div>
                                        <div className={styles.folderTitleBlock}>
                                            <p className={styles.downloadEyebrow}>
                                                {ui.pages.download}
                                            </p>
                                            <h2 className={styles.folderName}>
                                                {info?.name}
                                            </h2>
                                        </div>
                                    </div>

                                    <p className={styles.downloadLead}>
                                        {t('shared.download.lead')}
                                    </p>

                                    <div className={styles.folderMeta}>
                                        <span className={styles.sizeBadge}>
                                            {formatSize(info?.size || 0)}
                                        </span>
                                        {info?.mtime && (
                                            <span className={styles.dateBadge}>
                                                {new Date(info.mtime * 1000).toLocaleDateString()}
                                            </span>
                                        )}
                                        {info?.expires_at && (
                                            <span
                                                title={new Date(info.expires_at * 1000).toLocaleString()}
                                                className={styles.expiryBadge}
                                            >
                                                {t('shared.expires')}: {new Date(info.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                                            </span>
                                        )}
                                    </div>
                                </div>

                                <div className={`shared-download-block ${styles.downloadActions}`}>
                                    <button
                                        onClick={handleDownload}
                                        className={`ui-primary-action shared-download-button ${styles.downloadZipButton}`}
                                    >
                                        <Download size={18} />
                                        {ui.actions.downloadZip}
                                    </button>

                                    <div className={`shared-download-note ${styles.downloadNote}`}>
                                        {canUsePhotoMode ? t('shared.download.noteWithPhotos') : t('shared.download.note')}
                                    </div>
                                </div>
                            </motion.div>
                        </div>
                    </section>

                    <section
                        className={styles.page}
                    >
                        <div
                            onDragEnter={handleUploadDragEnter}
                            onDragOver={handleUploadDragOver}
                            onDragLeave={handleUploadDragLeave}
                            onDrop={handleUploadDrop}
                            className={styles.filesDropZone}
                        >
                            <ExplorerToolbar
                                onBack={goUp}
                                canBack={trail.length > 0}
                                pathStack={pathStack}
                                onNavigate={goToCrumb}
                                search={search}
                                onSearchChange={setSearch}
                                viewMode={viewMode}
                                onViewModeChange={setViewMode}
                                toolbarActions={
                                    <div className={styles.toolbarActions}>
                                        <button
                                            onClick={() => void handleDownloadSelected()}
                                            disabled={selectedFiles.length === 0}
                                            className={`glass ${styles.selectionAction} ${(selectedFiles.length > 0) ? styles.selectionActionAvailable : styles.selectionActionUnavailable}`}
                                            title={ui.actions.downloadSelected}
                                        >
                                            <Download size={16} />
                                            {!isMobile && (
                                                <span className={styles.selectionActionLabel}>
                                                    {selectedFiles.length > 0
                                                        ? `${ui.actions.downloadSelected} (${selectedFiles.length})`
                                                        : ui.actions.downloadSelected}
                                                </span>
                                            )}
                                        </button>

                                        {canWriteShare && (
                                            <>
                                                <button
                                                    onClick={() => void handleRenameSelected()}
                                                    disabled={writeBusy || selectedFiles.length !== 1}
                                                    className={`glass ${styles.selectionAction} ${(selectedFiles.length === 1) ? styles.selectionActionAvailable : styles.selectionActionUnavailable}`}
                                                    title={ui.actions.rename}
                                                >
                                                    <Pencil size={16} />
                                                    {!isMobile && (
                                                        <span className={styles.selectionActionLabel}>{ui.actions.rename}</span>
                                                    )}
                                                </button>
                                                <button
                                                    onClick={() => handleDeleteSelected()}
                                                    disabled={writeBusy || selectedFiles.length === 0}
                                                    className={`glass ${styles.selectionAction} ${(selectedFiles.length > 0) ? styles.selectionActionAvailable : styles.selectionActionUnavailable}`}
                                                    title={ui.actions.delete}
                                                >
                                                    <Trash2 size={16} />
                                                    {!isMobile && (
                                                        <span className={styles.selectionActionLabel}>{ui.actions.delete}</span>
                                                    )}
                                                </button>
                                            </>
                                        )}
                                    </div>
                                }
                                onCreateFolder={canWriteShare ? handleStartCreateDirectory : undefined}
                                fileInputRef={toolbarFileInputRef}
                                onUpload={canWriteShare ? (event) => {
                                    handleUploadFiles(event.target.files);
                                    event.target.value = '';
                                } : undefined}
                                isMobile={isMobile}
                            />

                            {dragUploadActive && (
                                <div className={`shared-drop-overlay ${styles.dropOverlay}`}
                                >
                                    <div className={styles.dropMessage}>
                                        <UploadCloud size={24} />
                                        {ui.actions.dropToUpload}
                                    </div>
                                </div>
                            )}

                            <div className={styles.filesPane}>
                                <div className={styles.filesScroll}>
                                    <div
                                        ref={fileNavigatorRef}
                                        tabIndex={0}
                                        onMouseDownCapture={handleFileNavigatorMouseDownCapture}
                                        onKeyDown={handleFileNavigatorKeyDown}
                                        className={styles.fileNavigator}
                                    >
                                        {viewMode === 'list' ? (
                                            <FileList
                                                files={filteredInodes}
                                                selectedFiles={selectedFiles}
                                                focusedFileId={focusedFileId}
                                                sortConfig={sort}
                                                onSort={sortBy}
                                                onFileClick={handleFileClick}
                                                onFileDoubleClick={openSharedFile}
                                                onFileFocus={focusFileWithoutSelection}
                                                isCreatingFolder={canWriteShare && isCreatingFolder}
                                                newFolderName={newFolderName}
                                                setNewFolderName={setNewFolderName}
                                                newFolderInputRef={newFolderInputRef}
                                                onConfirmCreateFolder={confirmCreateDirectory}
                                                onCancelCreateFolder={() => setIsCreatingFolder(false)}
                                                loading={contentsLoading}
                                                isMobile={isMobile}
                                            />
                                        ) : (
                                            <FileGrid
                                                files={filteredInodes}
                                                selectedFiles={selectedFiles}
                                                focusedFileId={focusedFileId}
                                                loading={contentsLoading}
                                                onFileClick={handleFileClick}
                                                onFileDoubleClick={openSharedFile}
                                                onFileFocus={focusFileWithoutSelection}
                                                isCreatingFolder={canWriteShare && isCreatingFolder}
                                                newFolderName={newFolderName}
                                                setNewFolderName={setNewFolderName}
                                                newFolderInputRef={newFolderInputRef}
                                                onConfirmCreateFolder={confirmCreateDirectory}
                                                onCancelCreateFolder={() => setIsCreatingFolder(false)}
                                                isMobile={isMobile}
                                            />
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </section>

                    {canUsePhotoMode && (
                        <section
                            className={styles.page}
                        >
                            <div className={`vw-stage ${styles.photosStage}`}>
                                <React.Suspense fallback={<div className="ui-loading-note">{t('common.loading')}</div>}>
                                    <PhotoExplorer shareToken={token} />
                                </React.Suspense>
                            </div>
                        </section>
                    )}
                </div>

                {previewFile && (
                    <React.Suspense fallback={<div className="ui-loading-note">{t('common.loading')}</div>}>
                        <FullPreviewOverlay
                            file={previewFile.file}
                            fileUuid={previewFile.file.file_uuid || undefined}
                            filename={previewFile.file.name}
                            onClose={() => setPreviewFile(null)}
                            shareToken={token}
                            shareParentUuid={previewFile.parentUuid}
                            onPrev={hasPreviewPrev ? () => moveSharedPreview(-1) : undefined}
                            onNext={hasPreviewNext ? () => moveSharedPreview(1) : undefined}
                            hasPrev={hasPreviewPrev}
                            hasNext={hasPreviewNext}
                        />
                    </React.Suspense>
                )}
                {dialog?.kind === 'delete' && (
                    <DeleteConfirmModal
                        isOpen
                        onClose={dialogs.close}
                        onConfirm={() => confirmDeleteSelected(dialog.items)}
                        items={dialog.items}
                    />
                )}
                {dialog?.kind === 'rename' && (
                    <RenameModal
                        isOpen
                        onClose={dialogs.close}
                        initialName={dialog.name}
                        onConfirm={(nextName) => handleConfirmRename(dialog.ino, nextName)}
                    />
                )}
            </div>
        );
    }

    // Every share is a file or a folder, and loading ends with one of them
    // or with an error.
    return null;
};

/** A share's uploads: the corner's widget and the question about a taken name. */
const SharedUploads: React.FC = () => {
    const { conflictInfo, setConflictInfo } = useFileUploadGlobal();
    return (
        <>
            <UploadJobMonitor />
            {conflictInfo && (
                <ConflictModal
                    isOpen
                    onClose={() => setConflictInfo(null)}
                    onResolve={(action) => conflictInfo.onResolve(action)}
                    itemName={conflictInfo.name}
                />
            )}
        </>
    );
};

const SharedPage: React.FC = () => (
    <FileUploadProvider>
        <SharedView />
        <SharedUploads />
    </FileUploadProvider>
);

export default SharedPage;
