import { useState, useRef, useCallback, useEffect } from 'react';
import { api, apiClient, buildUploadForm, isApiError } from '../lib/api';
import { chunkInos, copyFailureKey } from './batchCopy';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../types';
import { useFileUploadGlobal } from '../contexts/FileUploadContext';

type CreateItemKind = 'folder' | 'file';

/** Directories first, then case-insensitive name order. */
const sortInodes = (items: Inode[]): Inode[] => [...items].sort((a, b) => {
    if (a.kind === b.kind) return a.name.localeCompare(b.name);
    return a.kind === 'Directory' ? -1 : 1;
});

const createRenameConflictError = (message: string) => {
    const error = new Error(message) as Error & { code?: string };
    error.code = 'NAME_CONFLICT';
    return error;
};

interface UseFileOperationsProps {
    currentIno: number;
    setFiles: (files: Inode[]) => void;
    setLoading: (loading: boolean) => void;
    setSelectedFiles: (files: Inode[]) => void;
    onCreateSuccess?: (file: Inode) => void;
}

export const useFileOperations = ({ currentIno, setFiles, setLoading, setSelectedFiles, onCreateSuccess }: UseFileOperationsProps) => {
    const { t } = useTranslation();
    const [isCreatingFolder, setIsCreatingFolder] = useState(false);
    const [createItemKind, setCreateItemKind] = useState<CreateItemKind>('folder');
    const [newFolderName, setNewFolderName] = useState(t('hooks.newFolderDefault'));
    const newFolderInputRef = useRef<HTMLInputElement>(null);

    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [itemsToDelete, setItemsToDelete] = useState<Inode[]>([]);

    const [downloadLoading, setDownloadLoading] = useState(false);
    const activeEventSourceRef = useRef<EventSource | null>(null);
    const flushHandleRef = useRef<number | null>(null);

    const cancelPendingFlush = useCallback(() => {
        if (flushHandleRef.current !== null) {
            cancelAnimationFrame(flushHandleRef.current);
            flushHandleRef.current = null;
        }
    }, []);

    // Stop a frame callback from firing into an unmounted component.
    useEffect(() => cancelPendingFlush, [cancelPendingFlush]);

    const [conflictInfo, setConflictInfo] = useState<{
        name: string;
        type: 'folder' | 'file';
        onResolve: (action: 'overwrite' | 'cancel') => void;
    } | null>(null);

    const [moveToModalOpen, setMoveToModalOpen] = useState(false);
    const [itemsToMove, setItemsToMove] = useState<Inode[]>([]);

    const fetchFiles = useCallback(async (ino: number, silent = false) => {
        if (activeEventSourceRef.current) {
            activeEventSourceRef.current.close();
        }
        cancelPendingFlush();

        if (!silent) {
            setLoading(true);
            setFiles([]);
        }

        // A silent reload (tab regained focus, after a paste) keeps the list on
        // screen and swaps it once, when the stream ends. It used to render
        // every frame's partial list like a first load does, so a large folder
        // shrank to its first few entries, refilled, and lost its scroll
        // position (PA-243).
        const receivedItems: Inode[] = [];
        const eventSource = new EventSource(api.fs(`metadata/${ino}/children/events`), { withCredentials: true });
        activeEventSourceRef.current = eventSource;

        // The stream delivers one entry per message. Sorting and re-rendering
        // per entry is O(N^2 log N) — a 5,000-file folder froze the tab. Batch
        // instead: coalesce arrivals into a single flush per animation frame.
        const flush = () => {
            flushHandleRef.current = null;
            setFiles(sortInodes(receivedItems));
        };

        const scheduleFlush = () => {
            if (flushHandleRef.current !== null) return;
            flushHandleRef.current = requestAnimationFrame(flush);
        };

        eventSource.onmessage = (e) => {
            try {
                const data = JSON.parse(e.data);
                receivedItems.push(data);
                if (!silent) scheduleFlush();
            } catch (err) {
                console.error('Failed to parse SSE item:', err);
            }
        };

        eventSource.addEventListener('end', () => {
            eventSource.close();
            if (activeEventSourceRef.current === eventSource) {
                activeEventSourceRef.current = null;
            }
            // Render whatever the last frame did not pick up.
            cancelPendingFlush();
            setFiles(sortInodes(receivedItems));
            if (!silent) setLoading(false);
        });

        eventSource.onerror = async (err) => {
            console.warn('SSE failed or closed, falling back to JSON check:', err);
            eventSource.close();
            if (activeEventSourceRef.current === eventSource) {
                activeEventSourceRef.current = null;
            }
            cancelPendingFlush();

            // If we already have items, maybe it just finished without 'end' or
            // failed halfway. A silent reload does not trade the whole list on
            // screen for a part of it: it asks for the full list below.
            if (receivedItems.length > 0 && !silent) {
                setFiles(sortInodes(receivedItems));
                if (!silent) setLoading(false);
                return;
            }

            // Fallback to JSON
            try {
                const resp = await apiClient.get(api.fs(`metadata/${ino}/children`));
                setFiles(sortInodes(resp.data));
            } catch (jsonErr) {
                // A silent reload keeps what is on screen.
                console.error('Failed to fetch files (JSON fallback):', jsonErr);
            }
            if (!silent) setLoading(false);
        };
    }, [cancelPendingFlush, setLoading, setFiles]);

    const getDefaultCreateName = useCallback((kind: CreateItemKind) => (
        kind === 'file' ? t('hooks.newFileDefault') : t('hooks.newFolderDefault')
    ), [t]);

    const confirmCreateItem = useCallback(async (overwrite = false) => {
        if (!newFolderName.trim()) {
            setIsCreatingFolder(false);
            return;
        }
        const name = newFolderName.trim();
        try {
            let createdInode: Inode;
            if (createItemKind === 'file') {
                const formData = buildUploadForm({
                    parentId: currentIno,
                    overwrite,
                    file: new File([''], name, { type: 'text/plain' }),
                });
                const response = await apiClient.post<Inode>(api.fs('fs/upload'), formData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                });
                createdInode = response.data;
            } else {
                const response = await apiClient.post<Inode>(api.fs('fs/directories'), {
                    parent_id: currentIno,
                    name,
                    overwrite
                });
                createdInode = response.data;
            }
            setIsCreatingFolder(false);
            setNewFolderName(getDefaultCreateName(createItemKind));
            onCreateSuccess?.(createdInode);
        } catch (err) {
            if (isApiError(err) && err.status === 409) {
                setConflictInfo({
                    name,
                    type: createItemKind,
                    onResolve: (action) => {
                        if (action === 'overwrite') {
                            confirmCreateItem(true);
                        }
                        setConflictInfo(null);
                    }
                });
                return;
            }
            console.error(err);
            alert(createItemKind === 'file' ? t('hooks.createFileFailed') : t('hooks.createFolderFailed'));
            setIsCreatingFolder(false);
            setNewFolderName(getDefaultCreateName(createItemKind));
        }
    }, [newFolderName, currentIno, createItemKind, getDefaultCreateName, onCreateSuccess, t]);

    const handleCreateItem = useCallback((kind: CreateItemKind) => {
        setCreateItemKind(kind);
        setIsCreatingFolder(true);
        setNewFolderName(getDefaultCreateName(kind));
        setTimeout(() => newFolderInputRef.current?.select(), 50);
    }, [getDefaultCreateName]);

    const handleCreateFolder = useCallback(() => {
        handleCreateItem('folder');
    }, [handleCreateItem]);

    const handleCreateFile = useCallback(() => {
        handleCreateItem('file');
    }, [handleCreateItem]);

    const handleDelete = useCallback(async (items: Inode[]) => {
        if (items.length === 0) return;
        setItemsToDelete(items);
        setDeleteConfirmOpen(true);
    }, []);

    const { handleDelete: handleJobDelete } = useFileUploadGlobal();

    // Shift+Delete deletes straight away: there is no trash to fall back on, so
    // the confirmation modal is the only thing being skipped here.
    const deleteImmediately = useCallback(async (items: Inode[]) => {
        if (items.length === 0) return;
        await handleJobDelete(items);
        setSelectedFiles([]);
    }, [handleJobDelete, setSelectedFiles]);

    const confirmDelete = useCallback(async () => {
        setDeleteConfirmOpen(false);
        const items = itemsToDelete;
        if (items.length === 0) return;

        await handleJobDelete(items);
        setSelectedFiles([]);
    }, [itemsToDelete, setSelectedFiles, handleJobDelete]);

    const handleDownload = useCallback(async (items: Inode[]) => {
        if (items.length === 0) return;
        setDownloadLoading(true);

        try {
            if (items.length === 1 && items[0].kind === 'File') {
                // Single file download - use direct link for efficiency
                if (items[0].file_uuid) {
                    const link = document.createElement('a');
                    link.href = api.fs(`files/${items[0].file_uuid}`);
                    link.download = items[0].name;
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                } else {
                    alert(t('hooks.noContent'));
                }
            } else {
                // Batch or Directory download (ZIP)
                const response = await apiClient.post(api.fs('files/download_batch'), {
                    ids: items.map(f => f.id)
                }, { responseType: 'blob' });

                const url = window.URL.createObjectURL(new Blob([response.data]));
                const link = document.createElement('a');
                link.href = url;
                const filename = items.length === 1 ? `${items[0].name}.zip` : 'download.zip';
                link.setAttribute('download', filename);
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.URL.revokeObjectURL(url);
            }
        } catch (error) {
            console.error('Download failed:', error);
            alert(t('hooks.downloadFailed'));
        } finally {
            setDownloadLoading(false);
        }
    }, [t]);

    const handleRename = useCallback(async (ino: number, newName: string) => {
        try {
            await apiClient.post(api.fs(`files/${ino}/rename`), {
                new_name: newName
            });
        } catch (err) {
            console.error("Rename failed:", err);
            if (isApiError(err) && err.status === 409) {
                throw createRenameConflictError(
                    t('shared.actions.renameConflict.message', {
                        name: newName,
                    }) as string
                );
            }
            throw new Error(t('hooks.renameFailed') as string);
        }
    }, [t]);

    const handleBatchMove = useCallback(async (inos: number[], destParentIno: number) => {
        try {
            await apiClient.post(api.fs('files/batch-move'), {
                inos,
                destination_parent_ino: destParentIno
            });
            setMoveToModalOpen(false);
            setSelectedFiles([]);
        } catch (err) {
            console.error("Batch move failed:", err);
            alert(t('hooks.moveFailed') || 'Move failed');
        }
    }, [setSelectedFiles, t]);

    const handleBatchCopy = useCallback(async (inos: number[], destParentIno: number) => {
        // バックエンドは 1 回に BATCH_COPY_MAX_INOS 件までなので、超える分は要求を分ける。
        // 途中で失敗したら、そこまでにコピーできた分を返す。
        const copied: Inode[] = [];
        try {
            for (const chunk of chunkInos(inos)) {
                const response = await apiClient.post(api.fs('files/batch-copy'), {
                    inos: chunk,
                    destination_parent_ino: destParentIno
                });
                copied.push(...(response.data?.copied || []));
            }
            setSelectedFiles(copied);
            return copied;
        } catch (err) {
            console.error("Batch copy failed:", err);
            alert(t(copyFailureKey(err)) || 'Copy failed');
            if (copied.length > 0) setSelectedFiles(copied);
            return copied;
        }
    }, [setSelectedFiles, t]);

    return {
        isCreatingFolder,
        setIsCreatingFolder, // Exposed for external control if needed
        createItemKind,
        newFolderName,
        setNewFolderName,
        newFolderInputRef,
        handleCreateFile,
        handleCreateFolder,
        confirmCreateItem,

        itemsToDelete,
        deleteConfirmOpen,
        setDeleteConfirmOpen, // Exposed for modal
        handleDelete,
        confirmDelete,
        deleteImmediately,

        downloadLoading,
        handleDownload,

        moveToModalOpen,
        setMoveToModalOpen,
        itemsToMove,
        setItemsToMove,
        handleBatchMove,
        handleBatchCopy,
        handleRename,

        conflictInfo,
        setConflictInfo,

        fetchFiles,
    };
};
