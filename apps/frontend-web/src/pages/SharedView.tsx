import React, { useState, useEffect, useRef, useCallback, useMemo, useEffectEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiClient, buildUploadForm, errorMessage, errorStatus } from '../lib/api';
import { motion } from 'framer-motion';
import { Download, File as FileIcon, Folder, Lock, AlertCircle, Share2, Loader2, UploadCloud, Trash2, Pencil } from 'lucide-react';
import { formatSize } from '../utils/fileUtils';
import { useIsMobile } from '../hooks/useIsMobile';
import { FileList } from '../components/FileExplorer/Components/FileList';
import { FileGrid } from '../components/FileExplorer/Components/FileGrid';
import ExplorerToolbar from '../components/FileExplorer/Components/ExplorerToolbar';
import DeleteConfirmModal from '../components/FileExplorer/Modals/DeleteConfirmModal';
import RenameModal from '../components/FileExplorer/Modals/RenameModal';
import { useFileNavigatorSelection } from '../components/FileExplorer/utils/fileNavigator';
import type { Inode } from '../types';
import { BREAKPOINT } from '../theme/breakpoints';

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
    subPath?: string;
    parentUuid?: string;
}

const publicShareFileUrl = (token: string, endpoint: 'content' | 'thumbnail' | 'preview', fileUuid?: string | null) => {
    let url = api.public(`shares/${token}/${endpoint}`);
    const uuid = fileUuid?.trim();
    if (uuid) {
        url += `?uuid=${encodeURIComponent(uuid)}`;
    }
    return url;
};

const toSharedInode = (item: SharedItemInfo, path: string, token: string): Inode => {
    const isDir = Boolean(item.is_dir);
    const fileUuid = item.file_uuid?.trim() || null;
    const inodeId = path || item.name || 'root';
    return {
        id: inodeId as any,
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
        downloadFile: t('shared.actions.downloadFile'),
        downloadSelected: t('shared.actions.downloadSelected'),
        viewPreview: t('shared.actions.viewPreview'),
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
        noPreview: t('shared.actions.noPreview'),
        noPreviewDesc: t('shared.actions.noPreviewDesc'),
        emptyDir: t('shared.actions.emptyDir'),
        dropToUpload: t('shared.actions.dropToUpload'),
        downloadSelectedFailed: t('shared.actions.downloadSelectedFailed'),
        uploadFailedItem: t('shared.actions.uploadFailedItem'),
    },
    table: {
        name: t('shared.table.name'),
        size: t('shared.table.size'),
        modified: t('shared.table.modified'),
    },
    footer: {
        secure: t('shared.footer.secure'),
    },
    pages: {
        download: t('shared.pages.download'),
        files: t('shared.pages.files'),
        photos: t('shared.pages.photos'),
    }
});
const SharedView: React.FC = () => {
    const { t, i18n } = useTranslation();
    const [token, setToken] = useState<string>('');
    const [info, setInfo] = useState<SharedItemInfo | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [password, setPassword] = useState('');
    const [needsPassword, setNeedsPassword] = useState(false);
    const [verifying, setVerifying] = useState(false);
    const [contentsLoading, setContentsLoading] = useState(false);
    const [verifyError, setVerifyError] = useState<string>('');
    const [instanceName, setInstanceName] = useState<string>('RAG-System');
    const [contents, setContents] = useState<any[]>([]);
    const [currentPath, setCurrentPath] = useState<string>('');
    const [currentDirectoryUuid, setCurrentDirectoryUuid] = useState<string>('');
    const [previewFile, setPreviewFile] = useState<SharedPreviewFile | null>(null);
    const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
    const [sortConfig, setSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' }>({ key: 'name', direction: 'asc' });
    const [search, setSearch] = useState('');
    const [selectedFiles, setSelectedFiles] = useState<Inode[]>([]);
    const [writeBusy, setWriteBusy] = useState(false);
    const [renameModalOpen, setRenameModalOpen] = useState(false);
    const [renameTarget, setRenameTarget] = useState<Inode | null>(null);
    const [isCreatingFolder, setIsCreatingFolder] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');
    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [itemsToDelete, setItemsToDelete] = useState<Inode[]>([]);
    const [dragUploadActive, setDragUploadActive] = useState(false);
    const toolbarFileInputRef = useRef<HTMLInputElement | null>(null);
    const newFolderInputRef = useRef<HTMLInputElement | null>(null);
    const fileNavigatorRef = useRef<HTMLDivElement | null>(null);
    const pageStripRef = useRef<HTMLDivElement | null>(null);
    const directoryUuidByPathRef = useRef<Map<string, string>>(new Map());
    const [activePage, setActivePage] = useState(0);
    const dragUploadDepthRef = useRef(0);
    const isMobile = useIsMobile(BREAKPOINT.COMPACT);

    useEffect(() => {
        document.documentElement.lang = i18n.language || 'en';
    }, [i18n.language]);

    useEffect(() => {
        const baseTitle = instanceName.trim() || 'RAG-System';
        const shareName = info?.name?.trim() || '';
        document.title = shareName ? `${shareName} | ${baseTitle}` : baseTitle;
    }, [info?.name, instanceName]);

    const setCurrentDirectory = useCallback((path: string, uuid?: string | null) => {
        const normalizedUuid = uuid?.trim() || '';
        directoryUuidByPathRef.current.set(path, normalizedUuid);
        setCurrentPath(path);
        setCurrentDirectoryUuid(normalizedUuid);
    }, []);

    const initializeOnMount = useEffectEvent(() => {
        const pathParts = window.location.pathname.split('/');
        const tokenFromUrl = pathParts[pathParts.length - 1];
        setToken(tokenFromUrl);
        fetchInfo(tokenFromUrl);
        fetchSystemLanguage();
    });

    useEffect(() => {
        initializeOnMount();
    }, []);

    useEffect(() => {
        const directoryUuid = directoryUuidByPathRef.current.get(currentPath);
        if (directoryUuid !== undefined) {
            setCurrentDirectoryUuid(directoryUuid);
        }
    }, [currentPath]);

    const loadDirectoryContents = useEffectEvent((shareTokenValue: string, directoryUuid: string) => {
        void fetchContents(shareTokenValue, directoryUuid);
    });

    useEffect(() => {
        if (token && info?.is_dir && currentDirectoryUuid && !needsPassword) {
            loadDirectoryContents(token, currentDirectoryUuid);
        }
    }, [token, info?.is_dir, currentDirectoryUuid, needsPassword]);

    useEffect(() => {
        setSelectedFiles([]);
        setIsCreatingFolder(false);
    }, [currentPath]);

    useEffect(() => {
        if (!isCreatingFolder) return;
        const timer = window.setTimeout(() => newFolderInputRef.current?.select(), 50);
        return () => window.clearTimeout(timer);
    }, [isCreatingFolder]);

    const fetchSystemLanguage = async () => {
        try {
            const res = await apiClient.get(api.public('config/language'));
            const lang = (res.data?.default_language || '').toString().trim();
            const name = (res.data?.instance_name || '').toString().trim();
            if (lang) {
                i18n.changeLanguage(lang);
            }
            if (name) {
                setInstanceName(name);
            }
        } catch {
            // Keep default ('ja') when endpoint is unavailable.
        }
    };

    const fetchInfo = async (shareTokenValue: string) => {
        setLoading(true);
        try {
            const res = await apiClient.get(api.public(`shares/${shareTokenValue}/info`));
            const data = res.data as SharedItemInfo;
            setInfo(data);
            const rootUuid = data.file_uuid?.trim() || '';
            setCurrentDirectory('', rootUuid);
            if (!data.has_password || data.password_verified) {
                setNeedsPassword(false);
                if (!data.is_dir) {
                    setPreviewFile({ file: toSharedInode(data, '', shareTokenValue) });
                }
            } else {
                setNeedsPassword(true);
            }
            setLoading(false);
        } catch (e) {
            setError(errorMessage(e, getUiText(t).error.failedFetch));
            setLoading(false);
        }
    };

    const fetchContents = async (shareTokenValue: string, directoryUuid: string = '') => {
        setContentsLoading(true);
        try {
            const res = await apiClient.get(api.public(`shares/${shareTokenValue}/content`), {
                params: { uuid: directoryUuid || undefined }
            });
            if (Array.isArray(res.data)) {
                setContents(res.data);
            }
            setNeedsPassword(false);
            setContentsLoading(false);
        } catch (e) {
            // 401 = the unlock cookie expired: ask for the password again
            // rather than showing an error page (PA-288).
            if (errorStatus(e) === 401) {
                setNeedsPassword(true);
            } else {
                setError(errorMessage(e, getUiText(t).error.failedContents));
            }
            setContentsLoading(false);
        }
    };

    const handleVerify = async (e: React.FormEvent) => {
        e.preventDefault();
        setVerifying(true);
        setVerifyError('');
        try {
            await apiClient.post(api.public(`shares/${token}/verify`), { password });
            setNeedsPassword(false);
            // The pre-verification info is redacted (no name / file_uuid /
            // preview_url); fetch the real one now that the cookie is set.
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

    const handleDownload = () => {
        if (info?.is_dir) {
            const uuid = info.file_uuid?.trim() || currentDirectoryUuid;
            window.location.href = api.public(`shares/${token}/download?uuid=${encodeURIComponent(uuid)}`);
        } else {
            const uuid = info?.file_uuid?.trim() || '';
            window.location.href = api.public(`shares/${token}/content?uuid=${encodeURIComponent(uuid)}`);
        }
    };

    const handleDownloadSelected = async () => {
        if (!info?.is_dir || selectedFiles.length === 0) return;
        const uuids = selectedFiles
            .map((file) => String(file.file_uuid || '').trim())
            .filter(Boolean);
        if (uuids.length === 0) return;

        if (uuids.length === 1) {
            window.location.href = api.public(`shares/${token}/download?uuid=${encodeURIComponent(uuids[0])}`);
            return;
        }

        try {
            const response = await apiClient.post(
                api.public(`shares/${token}/download`),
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

    const handleUploadFiles = async (files: FileList | null) => {
        if (!files || files.length === 0 || !info?.allow_write) return;
        setWriteBusy(true);
        // Each file on its own: one refused file (a name that exists, a
        // folder the share cannot write) must not silently stop the rest, and
        // the visitor hears about all of them once at the end (PA-258).
        const failures: string[] = [];
        try {
            for (const file of Array.from(files)) {
                try {
                    const formData = buildUploadForm({ parentUuid: currentDirectoryUuid, overwrite: false, file });
                    await apiClient.post(api.public(`shares/${token}/upload`), formData);
                } catch (e) {
                    failures.push(`${file.name}: ${errorMessage(e, getUiText(t).actions.uploadFailedItem)}`);
                }
            }
            refreshCurrentDirectory();
        } finally {
            setWriteBusy(false);
        }
        if (failures.length > 0) {
            alert(`${t('shared.actions.uploadFailed', { count: failures.length })}\n${failures.join('\n')}`);
        }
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
            await apiClient.post(api.public(`shares/${token}/directories`), {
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

    const selectedUuid = selectedFiles[0]?.file_uuid?.trim() || '';

    const handleRenameSelected = () => {
        if (!info?.allow_write || selectedFiles.length !== 1 || !selectedUuid) return;
        setRenameTarget(selectedFiles[0]);
        setRenameModalOpen(true);
    };

    const handleConfirmRename = async (nextName: string) => {
        if (!renameTarget?.file_uuid?.trim()) return;
        setWriteBusy(true);
        try {
            await apiClient.post(api.public(`shares/${token}/files/rename`), {
                uuid: renameTarget.file_uuid.trim(),
                new_name: nextName,
            });
            setSelectedFiles([]);
            refreshCurrentDirectory();
        } catch (e) {
            if (errorStatus(e) === 409) {
                throw Object.assign(
                    new Error(t('shared.actions.renameConflict.message', {
                        name: nextName,
                        defaultValue: `"${nextName}" already exists. Please choose a different name.`,
                    }) as string),
                    { code: 'NAME_CONFLICT' }
                );
            }
            throw new Error(t('hooks.renameFailed', { defaultValue: 'Rename failed' }) as string);
        } finally {
            setWriteBusy(false);
        }
    };

    const handleDeleteSelected = (files = selectedFiles) => {
        if (!info?.allow_write || files.length === 0) return;
        setItemsToDelete(files);
        setDeleteConfirmOpen(true);
    };

    const confirmDeleteSelected = async () => {
        const items = itemsToDelete;
        if (!info?.allow_write || items.length === 0) return;
        setDeleteConfirmOpen(false);
        setWriteBusy(true);
        // Each item on its own, as uploads are (PA-258): one refused delete
        // used to throw out of the loop, leave the rest, say nothing and not
        // even re-read the folder (PA-327).
        const failures: string[] = [];
        try {
            for (const item of items) {
                try {
                    await apiClient.delete(api.public(`shares/${token}/files`), {
                        params: { uuid: String(item.file_uuid || '') },
                    });
                } catch (e) {
                    failures.push(`${item.name}: ${errorMessage(e, t('shared.actions.deleteFailedItem'))}`);
                }
            }
            setItemsToDelete([]);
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
    const activePageKey = sharedPages[activePage]?.key || 'download';
    const canDropUpload = Boolean(canWriteShare && activePageKey === 'files' && !writeBusy);

    useEffect(() => {
        if (activePage >= sharedPages.length) {
            setActivePage(Math.max(0, sharedPages.length - 1));
        }
    }, [activePage, sharedPages.length]);

    useEffect(() => {
        const container = pageStripRef.current;
        if (!container) return;

        const syncPage = () => {
            const width = container.clientWidth || 1;
            const nextPage = Math.round(container.scrollLeft / width);
            if (nextPage !== activePage) {
                setActivePage(Math.max(0, Math.min(nextPage, sharedPages.length - 1)));
            }
        };

        const handleResize = () => {
            const width = container.clientWidth || 1;
            container.scrollTo({ left: width * activePage, behavior: 'auto' });
        };

        container.addEventListener('scroll', syncPage, { passive: true });
        window.addEventListener('resize', handleResize);
        window.visualViewport?.addEventListener('resize', handleResize);

        return () => {
            container.removeEventListener('scroll', syncPage);
            window.removeEventListener('resize', handleResize);
            window.visualViewport?.removeEventListener('resize', handleResize);
        };
    }, [activePage, sharedPages.length]);

    const navigateToPage = useCallback((index: number) => {
        const container = pageStripRef.current;
        if (!container) return;
        const nextPage = Math.max(0, Math.min(index, sharedPages.length - 1));
        setActivePage(nextPage);
        const width = container.clientWidth || 1;
        container.scrollTo({ left: width * nextPage, behavior: 'smooth' });
    }, [sharedPages.length]);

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
        void handleUploadFiles(event.dataTransfer.files);
    };

    const mapToInode = useCallback((item: any): Inode => {
        const itemPath = currentPath ? `${currentPath}/${item.name}` : item.name;
        return toSharedInode(item as SharedItemInfo, itemPath, token);
    }, [currentPath, token]);

    const inodes = useMemo(() => contents.map(mapToInode), [contents, mapToInode]);

    const filteredInodes = useMemo(() => {
        const needle = search.toLowerCase();
        const filtered = inodes.filter(f => f.name.toLowerCase().includes(needle));
        const items = [...filtered].sort((a, b) => {
            let aVal: any = a[sortConfig.key as keyof Inode];
            let bVal: any = b[sortConfig.key as keyof Inode];

            if (sortConfig.key === 'name') {
                aVal = (aVal || '').toLowerCase();
                bVal = (bVal || '').toLowerCase();
            } else if (sortConfig.key === 'mtime') {
                aVal = new Date(aVal).getTime();
                bVal = new Date(bVal).getTime();
            }

            if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
            if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
            return 0;
        });

        return items.sort((a, b) => {
            if (a.kind === 'Directory' && b.kind !== 'Directory') return -1;
            if (a.kind !== 'Directory' && b.kind === 'Directory') return 1;
            return 0;
        });
    }, [inodes, search, sortConfig]);

    const handleSort = useCallback((key: string) => {
        let direction: 'asc' | 'desc' = 'asc';
        if (sortConfig.key === key && sortConfig.direction === 'asc') {
            direction = 'desc';
        }
        setSortConfig({ key, direction });
    }, [sortConfig]);

    const openSharedFile = useCallback((file: Inode) => {
        const itemPath = String(file.id);
        if (file.kind === 'Directory') {
            setCurrentDirectory(itemPath, file.file_uuid || '');
            setSelectedFiles([]);
            return;
        }

        setPreviewFile({
            file,
            subPath: itemPath,
            parentUuid: currentDirectoryUuid || info?.file_uuid || undefined,
        });
    }, [currentDirectoryUuid, info?.file_uuid, setCurrentDirectory]);

    const previewableInodes = useMemo(
        () => filteredInodes.filter(file => file.kind !== 'Directory'),
        [filteredInodes]
    );

    const previewIndex = useMemo(() => {
        if (!previewFile) return -1;
        return previewableInodes.findIndex(file => String(file.id) === String(previewFile.file.id));
    }, [previewFile, previewableInodes]);

    const hasPreviewPrev = previewIndex > 0;
    const hasPreviewNext = previewIndex !== -1 && previewIndex < previewableInodes.length - 1;

    const moveSharedPreview = useCallback((offset: -1 | 1) => {
        if (previewIndex === -1) return;
        const nextFile = previewableInodes[previewIndex + offset];
        if (!nextFile) return;
        setPreviewFile({
            file: nextFile,
            subPath: String(nextFile.id),
            parentUuid: previewFile?.parentUuid || currentDirectoryUuid || info?.file_uuid || undefined,
        });
    }, [currentDirectoryUuid, info?.file_uuid, previewFile?.parentUuid, previewIndex, previewableInodes]);

    const {
        focusedFileId,
        focusFileWithoutSelection,
        handleFileClick,
        handleKeyDown: handleFileNavigatorKeyDown,
        handleMouseDownCapture: handleFileNavigatorMouseDownCapture,
    } = useFileNavigatorSelection({
        files: filteredInodes,
        selectedFiles,
        setSelectedFiles,
        viewMode,
        fileNavigatorRef,
        disabled: !info?.is_dir || activePageKey !== 'files' || !!previewFile,
        onOpenFile: openSharedFile,
        onDeleteFiles: canWriteShare ? handleDeleteSelected : undefined,
    });

    if (loading && !info) {
        return (
            <div style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                height: 'var(--app-viewport-height)',
                width: '100vw',
                background: 'var(--bg-color)',
                color: 'var(--text-primary)'
            }}>
                <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 'var(--space-8)',
                    padding: 'var(--space-10)',
                    borderRadius: 'var(--radius-5)',
                    background: 'var(--surface-color)',
                    backdropFilter: 'var(--glass-blur)',
                    border: '1px solid var(--border-color)',
                    boxShadow: 'var(--shadow-lg)'
                }}>
                    <Loader2 className="animate-spin" size={48} style={{ color: 'var(--accent-primary)' }} />
                    <div style={{
                        fontSize: 'var(--text-5)',
                        fontWeight: 'var(--weight-medium)',
                        color: 'var(--text-primary)',
                        letterSpacing: '0.5px'
                    }}>
                        {t('shared.loading')}
                    </div>
                </div>
            </div>
        );
    }

    if (error) {
        const text = getUiText(t);
        return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: 'var(--app-viewport-height)', width: '100vw', background: 'var(--bg-color)', color: 'var(--text-primary)', padding: 'var(--space-8)' }}>
                <div className="glass" style={{ padding: 'var(--space-12) var(--space-10)', borderRadius: 'var(--radius-5)', maxWidth: '500px', width: '100%', textAlign: 'center', border: '1px solid var(--danger-border)', boxShadow: 'var(--shadow-lg)' }}>
                    <div style={{ width: '80px', height: '80px', borderRadius: '50%', background: 'var(--danger-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto var(--space-8)' }}>
                        <AlertCircle size={40} style={{ color: 'var(--danger)' }} />
                    </div>
                    <h1 style={{ fontSize: 'var(--text-7)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-6)', color: 'var(--danger)' }}>{text.error.title}</h1>
                    <p style={{ color: 'var(--text-primary)', fontSize: 'var(--text-4)', lineHeight: 'var(--leading-normal)', marginBottom: 'var(--space-4)' }}>{text.error.subtitle}</p>
                    <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{error}</p>
                </div>
            </div>
        );
    }

    if (needsPassword) {
        const text = getUiText(t).password;
        return (
            <div
                style={{
                    position: 'fixed',
                    inset: 0,
                    margin: 0,
                    width: '100vw',
                    height: 'var(--app-viewport-height)',
                    background: 'var(--bg-color)',
                    color: 'var(--text-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 'var(--space-5)',
                    boxSizing: 'border-box',
                    zIndex: 'var(--z-overlay-backdrop)'
                }}
            >
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    style={{
                        width: 'min(92vw, 420px)',
                        background: 'var(--surface-hover)',
                        border: '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-3)',
                        padding: 'var(--space-6)'
                    }}
                >
                    <div style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                        <Lock size={16} />
                        {text.title}
                    </div>
                    <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-2)', marginBottom: 'var(--space-5)' }}>
                        {text.subtitle}
                    </div>
                    <form onSubmit={handleVerify} style={{ display: 'flex', gap: 'var(--space-4)' }}>
                        <input
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder={text.placeholder}
                            style={{
                                flex: 1,
                                background: 'var(--bg-inset)',
                                color: 'var(--text-primary)',
                                border: '1px solid var(--border-strong)',
                                borderRadius: 'var(--radius-2)',
                                padding: 'var(--space-4)',
                                fontSize: 'var(--text-3)'
                            }}
                            autoFocus
                        />
                        <button
                            type="submit"
                            disabled={verifying}
                            style={{
                                background: 'var(--accent-solid)',
                                color: 'var(--on-solid)',
                                border: 'none',
                                borderRadius: 'var(--radius-2)',
                                padding: 'var(--space-4) var(--space-5)',
                                cursor: verifying ? 'default' : 'pointer',
                                fontSize: 'var(--text-3)',
                                opacity: verifying ? 0.8 : 1
                            }}
                        >
                            {verifying ? text.verifying : text.unlock}
                        </button>
                    </form>
                    <div style={{ marginTop: 'var(--space-4)', color: 'var(--danger)', fontSize: 'var(--text-2)', minHeight: '16px' }}>
                        {verifyError}
                    </div>
                </motion.div>
            </div>
        );
    }

    const pathStack = [
        { id: '', name: info?.name || 'Share' },
        ...currentPath.split('/').filter(Boolean).map((part, idx, arr) => ({
            id: arr.slice(0, idx + 1).join('/'),
            name: part
        }))
    ];
    const rootFileUuid = info?.file_uuid?.trim() || '';
    const rootContentUrl = rootFileUuid ? publicShareFileUrl(token, 'content', rootFileUuid) : '';
    const rootPreviewUrl = rootFileUuid
        ? (info?.preview_url?.trim() || publicShareFileUrl(token, 'preview', rootFileUuid))
        : '';

    if (!info?.is_dir && previewFile) {
        return (
            <div style={{ height: 'var(--app-viewport-height)', width: '100%', background: 'var(--bg-color)' }}>
                <React.Suspense fallback={<div className="ui-loading-note">{t('common.loading')}</div>}>
                    <FullPreviewOverlay
                        file={previewFile.file}
                        fileUuid={previewFile.file.file_uuid || undefined}
                        filename={previewFile.file.name}
                        onClose={() => setPreviewFile(null)}
                        shareToken={token}
                        shareSubPath={previewFile.subPath}
                        shareParentUuid={previewFile.parentUuid}
                        isPersistent={true}
                        hideCloseButton={true}
                    />
                </React.Suspense>
            </div>
        );
    }

    if (info?.is_dir) {
        return (
            <div style={{
                height: 'var(--app-viewport-height)',
                width: '100%',
                background: 'var(--bg-color)',
                color: 'var(--text-primary)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden'
            }}>
                <header className="shared-header"
                    style={{
                        flexShrink: 0,
                        borderBottom: '1px solid var(--border-color)',
                        background: 'var(--panel-bg)',
                        backdropFilter: 'blur(18px)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 'var(--space-5)',
                        zIndex: 20
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0 }}>
                        <Share2 color="var(--accent-primary)" size={18} strokeWidth={2.2} style={{ flexShrink: 0 }} />
                        <div style={{ minWidth: 0 }}>
                            <h1 className="ui-text-ellipsis" style={{ fontSize: 'var(--text-title)', fontWeight: 'var(--weight-bold)', margin: 0, letterSpacing: '-0.5px', color: 'var(--text-primary)' }}>
                                {instanceName}
                            </h1>
                            <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-semibold)', margin: 0, letterSpacing: '1px', textTransform: 'uppercase' }}>
                                {t('shared.securePortal')}
                            </p>
                        </div>
                    </div>

                    <div
                        role="tablist"
                        aria-label={instanceName}
                        style={{
                            display: 'flex',
                            alignItems: 'stretch',
                            gap: 'var(--space-3)',
                            overflowX: 'auto',
                            scrollbarWidth: 'none',
                            minWidth: 0,
                            paddingBottom: 'var(--space-4)',
                            borderBottom: '1px solid var(--border-color)'
                        }}
                    >
                        {sharedPages.map((page, index) => {
                            const isActive = activePage === index;
                            return (
                                <button className="shared-tab"
                                    key={page.key}
                                    onClick={() => navigateToPage(index)}
                                    aria-selected={isActive}
                                    role="tab"
                                    style={{
                                        appearance: 'none',
                                        border: 'none',
                                        borderBottom: `2px solid ${isActive ? 'var(--accent-primary)' : 'transparent'}`,
                                        borderTopLeftRadius: 'var(--radius-3)',
                                        borderTopRightRadius: 'var(--radius-3)',
                                        background: isActive ? 'var(--accent-soft)' : 'transparent',
                                        color: isActive ? 'var(--text-primary)' : 'var(--text-muted)',
                                        fontSize: 'var(--text-3)',
                                        fontWeight: 'var(--weight-bold)',
                                        whiteSpace: 'nowrap',
                                        flexShrink: 0,
                                        cursor: 'pointer',
                                        transition: 'background var(--duration-base) var(--ease-standard), color var(--duration-base) var(--ease-standard), border-color var(--duration-base) var(--ease-standard), transform var(--duration-base) var(--ease-standard)'
                                    }}
                                >
                                    {page.label}
                                </button>
                            );
                        })}
                    </div>
                </header>

                <div
                    ref={pageStripRef}
                    className="shared-pager-scroll"
                    style={{
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        overflowX: 'auto',
                        overflowY: 'hidden',
                        scrollSnapType: 'x mandatory',
                        WebkitOverflowScrolling: 'touch',
                        background: 'var(--bg-color)'
                    }}
                >
                    <section
                        style={{
                            flex: '0 0 100%',
                            minWidth: '100%',
                            height: '100%',
                            scrollSnapAlign: 'start',
                            overflow: 'hidden'
                        }}
                    >
                        <div className="shared-body" style={{ position: 'relative', height: '100%', overflowY: 'auto' }}>
                            <div
                                aria-hidden="true"
                                style={{
                                    position: 'absolute',
                                    inset: '12% auto auto 50%',
                                    width: 'min(80vw, 860px)',
                                    height: 'min(80vw, 860px)',
                                    transform: 'translateX(-50%)',
                                    background: 'radial-gradient(circle, var(--accent-soft), var(--accent-soft) 35%, transparent 68%)',
                                    filter: 'blur(12px)',
                                    pointerEvents: 'none',
                                    opacity: 0.85
                                }}
                            />
                            <motion.div className="shared-folder-layout"
                                initial={{ opacity: 0, y: 12 }}
                                animate={{ opacity: 1, y: 0 }}
                                style={{
                                    minHeight: '100%',
                                    maxWidth: '1180px',
                                    margin: '0 auto',
                                    display: 'grid',
                                    alignItems: 'center',
                                    position: 'relative',
                                    zIndex: 1
                                }}
                            >
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--gap-section)' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)', minWidth: 0 }}>
                                        <div className="shared-folder-icon" style={{ background: 'var(--accent-soft)', borderRadius: 'var(--radius-5)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--accent-border)', boxShadow: 'var(--shadow-md)', flexShrink: 0 }}>
                                            <Folder size={isMobile ? 30 : 38} color="var(--accent-primary)" strokeWidth={1.5} />
                                        </div>
                                        <div style={{ minWidth: 0, flex: 1 }}>
                                            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                                                {ui.pages.download}
                                            </p>
                                            <h2 style={{ fontSize: 'var(--text-7)', fontWeight: 'var(--weight-bold)', margin: 'var(--space-4) 0 0', color: 'var(--text-primary)', wordBreak: 'break-all', lineHeight: 'var(--leading-none)' }}>
                                                {info?.name}
                                            </h2>
                                        </div>
                                    </div>

                                    <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 'var(--text-label)', lineHeight: 'var(--leading-loose)', maxWidth: '44rem' }}>
                                        {info?.is_dir
                                            ? '共有フォルダ全体をZIPでまとめてダウンロードできます。'
                                            : 'このファイルをそのままダウンロードできます。'}
                                    </p>

                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                                        <span style={{ background: 'var(--accent-soft)', color: 'var(--accent-primary)', padding: 'var(--space-3) var(--space-5)', borderRadius: 'var(--radius-2)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>
                                            {formatSize(info?.size || 0)}
                                        </span>
                                        {info?.mtime && (
                                            <span style={{ background: 'var(--surface-hover)', color: 'var(--text-muted)', padding: 'var(--space-3) var(--space-5)', borderRadius: 'var(--radius-2)', fontSize: 'var(--text-2)' }}>
                                                {new Date(info.mtime * 1000).toLocaleDateString()}
                                            </span>
                                        )}
                                        {info?.expires_at && (
                                            <span
                                                title={new Date(info.expires_at * 1000).toLocaleString()}
                                                style={{ background: 'var(--surface-active)', color: 'var(--text-secondary)', padding: 'var(--space-3) var(--space-5)', borderRadius: 'var(--radius-2)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}
                                            >
                                                {t('shared.expires')}: {new Date(info.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                                            </span>
                                        )}
                                    </div>
                                </div>

                                <div className="shared-download-block" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'stretch', gap: 'var(--space-5)', }}>
                                    <button
                                        onClick={handleDownload}
                                        className="ui-primary-action shared-download-button"
                                        style={{ width: '100%', fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', borderRadius: 'var(--radius-4)', boxShadow: 'var(--shadow-md)' }}
                                    >
                                        <Download size={18} />
                                        {ui.actions.downloadZip}
                                    </button>

                                    <div className="shared-download-note" style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', lineHeight: 'var(--leading-loose)' }}>
                                        {info?.is_dir
                                            ? '中身はファイルタブで確認できます。写真モードが許可された共有なら、写真タブでも見られます。'
                                            : 'ダウンロード後はそのまま開けます。'}
                                    </div>
                                </div>
                            </motion.div>
                        </div>
                    </section>

                    <section
                        style={{
                            flex: '0 0 100%',
                            minWidth: '100%',
                            height: '100%',
                            scrollSnapAlign: 'start',
                            overflow: 'hidden'
                        }}
                    >
                        <div
                            onDragEnter={handleUploadDragEnter}
                            onDragOver={handleUploadDragOver}
                            onDragLeave={handleUploadDragLeave}
                            onDrop={handleUploadDrop}
                            style={{ padding: 'var(--pad-section)', height: '100%', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', position: 'relative' }}
                        >
                            <ExplorerToolbar
                                onBack={() => {
                                    const parts = currentPath.split('/');
                                    parts.pop();
                                    const nextPath = parts.join('/');
                                    setCurrentDirectory(nextPath, directoryUuidByPathRef.current.get(nextPath));
                                }}
                                canBack={!!currentPath}
                                pathStack={pathStack}
                                onNavigate={(id) => setCurrentDirectory(id, directoryUuidByPathRef.current.get(id))}
                                search={search}
                                onSearchChange={setSearch}
                                viewMode={viewMode}
                                onViewModeChange={setViewMode}
                                toolbarActions={
                                    <div style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'center', flexWrap: 'nowrap' }}>
                                        <button
                                            onClick={() => void handleDownloadSelected()}
                                            disabled={selectedFiles.length === 0}
                                            className="glass"
                                            title={ui.actions.downloadSelected}
                                            style={{
                                                padding: 'var(--space-4)',
                                                borderRadius: 'var(--radius-2)',
                                                color: selectedFiles.length > 0 ? 'var(--text-primary)' : 'var(--text-muted)',
                                                cursor: selectedFiles.length > 0 ? 'pointer' : 'not-allowed',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 'var(--space-4)',
                                                background: 'var(--surface-hover)',
                                                opacity: selectedFiles.length > 0 ? 1 : 0.55,
                                                whiteSpace: 'nowrap',
                                            }}
                                        >
                                            <Download size={16} />
                                            {!isMobile && (
                                                <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>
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
                                                    className="glass"
                                                    title={ui.actions.rename}
                                                    style={{
                                                        padding: 'var(--space-4)',
                                                        borderRadius: 'var(--radius-2)',
                                                        color: selectedFiles.length === 1 ? 'var(--text-primary)' : 'var(--text-muted)',
                                                        cursor: selectedFiles.length === 1 ? 'pointer' : 'not-allowed',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        gap: 'var(--space-4)',
                                                        background: 'var(--surface-hover)',
                                                        opacity: selectedFiles.length === 1 ? 1 : 0.55,
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                >
                                                    <Pencil size={16} />
                                                    {!isMobile && (
                                                        <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>{ui.actions.rename}</span>
                                                    )}
                                                </button>
                                                <button
                                                    onClick={() => handleDeleteSelected()}
                                                    disabled={writeBusy || selectedFiles.length === 0}
                                                    className="glass"
                                                    title={ui.actions.delete}
                                                    style={{
                                                        padding: 'var(--space-4)',
                                                        borderRadius: 'var(--radius-2)',
                                                        color: selectedFiles.length > 0 ? 'var(--text-primary)' : 'var(--text-muted)',
                                                        cursor: selectedFiles.length > 0 ? 'pointer' : 'not-allowed',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        gap: 'var(--space-4)',
                                                        background: 'var(--surface-hover)',
                                                        opacity: selectedFiles.length > 0 ? 1 : 0.55,
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                >
                                                    <Trash2 size={16} />
                                                    {!isMobile && (
                                                        <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>{ui.actions.delete}</span>
                                                    )}
                                                </button>
                                            </>
                                        )}
                                    </div>
                                }
                                onCreateFolder={canWriteShare ? handleStartCreateDirectory : undefined}
                                fileInputRef={toolbarFileInputRef}
                                onUpload={canWriteShare ? (event) => {
                                    void handleUploadFiles(event.target.files);
                                    event.target.value = '';
                                } : undefined}
                                isMobile={isMobile}
                            />

                            {dragUploadActive && (
                                <div className="shared-drop-overlay"
                                    style={{
                                        position: 'absolute',
                                        border: '2px dashed var(--accent-border)',
                                        borderRadius: 'var(--radius-3)',
                                        background: 'var(--accent-soft)',
                                        color: 'var(--text-primary)',
                                        zIndex: 20,
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        pointerEvents: 'none',
                                        boxShadow: 'inset 0 0 0 1px var(--border-color)',
                                    }}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', fontWeight: 'var(--weight-bold)' }}>
                                        <UploadCloud size={24} />
                                        {ui.actions.dropToUpload}
                                    </div>
                                </div>
                            )}

                            <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                                <div style={{ flex: 1, overflowY: 'auto' }}>
                                    <div
                                        ref={fileNavigatorRef}
                                        tabIndex={0}
                                        onMouseDownCapture={handleFileNavigatorMouseDownCapture}
                                        onKeyDown={handleFileNavigatorKeyDown}
                                        // no-outline: focus target for the list's key handling, not a control the user aims at
                                        style={{ minHeight: '100%', outline: 'none', display: 'flex', flexDirection: 'column' }}
                                    >
                                        {viewMode === 'list' ? (
                                            <FileList
                                                files={filteredInodes}
                                                selectedFiles={selectedFiles}
                                                focusedFileId={focusedFileId}
                                                sortConfig={sortConfig}
                                                onSort={handleSort}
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
                            style={{
                                flex: '0 0 100%',
                                minWidth: '100%',
                                height: '100%',
                                scrollSnapAlign: 'start',
                                overflow: 'hidden'
                            }}
                        >
                            <div className="vw-stage" style={{ height: '100%', minHeight: 0 }}>
                                <React.Suspense fallback={<div className="ui-loading-note">{t('common.loading')}</div>}>
                                    <PhotoExplorer
                                        apiBase={api.public(`shares/${token}/photos`)}
                                        shareToken={token}
                                    />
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
                            shareSubPath={previewFile.subPath}
                            shareParentUuid={previewFile.parentUuid}
                            onPrev={hasPreviewPrev ? () => moveSharedPreview(-1) : undefined}
                            onNext={hasPreviewNext ? () => moveSharedPreview(1) : undefined}
                            hasPrev={hasPreviewPrev}
                            hasNext={hasPreviewNext}
                        />
                    </React.Suspense>
                )}
                <DeleteConfirmModal
                    isOpen={deleteConfirmOpen}
                    onClose={() => {
                        setDeleteConfirmOpen(false);
                        setItemsToDelete([]);
                    }}
                    onConfirm={confirmDeleteSelected}
                    items={itemsToDelete}
                />
                {renameModalOpen && renameTarget && (
                    <RenameModal
                        isOpen={renameModalOpen}
                        onClose={() => {
                            setRenameModalOpen(false);
                            setRenameTarget(null);
                        }}
                        initialName={renameTarget.name}
                        onConfirm={handleConfirmRename}
                    />
                )}
            </div>
        );
    }

    return (
        <div className="status-pane status-pane--stacked shared-status">
            <div style={{ width: '100%', maxWidth: '800px', background: 'var(--surface-color)', borderRadius: 'var(--radius-5)', padding: 'var(--pad-card)', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-lg)', overflow: 'hidden' }}>
                {info?.mime_type?.startsWith('image/') ? (
                    <img
                        src={rootPreviewUrl || rootContentUrl}
                        alt={info.name}
                        style={{ width: '100%', height: 'auto', display: 'block', borderRadius: 'var(--radius-3)' }}
                        onError={(event) => {
                            if (rootContentUrl && event.currentTarget.src !== rootContentUrl) {
                                event.currentTarget.src = rootContentUrl;
                            }
                        }}
                    />
                ) : (
                    <div className="shared-empty" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', color: 'var(--text-muted)', gap: 'var(--space-7)' }}>
                        <FileIcon size={isMobile ? 64 : 80} strokeWidth={1} opacity={0.3} />
                        <div style={{ textAlign: 'center' }}>
                            <p style={{ margin: '0 0 var(--space-4) 0', fontSize: 'var(--text-title)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-secondary)' }}>{ui.actions.noPreview}</p>
                            <p style={{ margin: 0, fontSize: 'var(--text-3)' }}>{ui.actions.noPreviewDesc}</p>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default SharedView;
