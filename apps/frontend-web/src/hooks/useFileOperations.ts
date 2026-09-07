import { useState, useRef, useCallback } from 'react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../types';
import { useFileUploadGlobal } from '../contexts/FileUploadContext';

type CreateItemKind = 'folder' | 'file';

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

        if (!silent) {
            setLoading(true);
            setFiles([]);
        }

        const receivedItems: Inode[] = [];
        const eventSource = new EventSource(`/api/fs/metadata/${ino}/children/events`, { withCredentials: true });
        activeEventSourceRef.current = eventSource;

        const updateState = () => {
            const sorted = [...receivedItems].sort((a, b) => {
                if (a.kind === b.kind) return a.name.localeCompare(b.name);
                return a.kind === 'Directory' ? -1 : 1;
            });
            setFiles(sorted);
        };

        eventSource.onmessage = (e) => {
            try {
                const data = JSON.parse(e.data);
                receivedItems.push(data);
                updateState();
            } catch (err) {
                console.error('Failed to parse SSE item:', err);
            }
        };

        eventSource.addEventListener('end', () => {
            eventSource.close();
            if (activeEventSourceRef.current === eventSource) {
                activeEventSourceRef.current = null;
            }
            if (!silent) setLoading(false);
        });

        eventSource.onerror = async (err) => {
            console.warn('SSE failed or closed, falling back to JSON check:', err);
            eventSource.close();
            if (activeEventSourceRef.current === eventSource) {
                activeEventSourceRef.current = null;
            }
            
            // If we already have items, maybe it just finished without 'end' or failed halfway
            if (receivedItems.length > 0) {
                if (!silent) setLoading(false);
                return;
            }

            // Fallback to JSON
            try {
                const resp = await axios.get(`/api/fs/metadata/${ino}/children`);
                const sorted = resp.data.sort((a: Inode, b: Inode) => {
                    if (a.kind === b.kind) return a.name.localeCompare(b.name);
                    return a.kind === 'Directory' ? -1 : 1;
                });
                setFiles(sorted);
            } catch (jsonErr) {
                console.error('Failed to fetch files (JSON fallback):', jsonErr);
            }
            if (!silent) setLoading(false);
        };
    }, [setLoading, setFiles]);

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
                const formData = new FormData();
                formData.append('parent_id', currentIno.toString());
                formData.append('file', new File([''], name, { type: 'text/plain' }));
                formData.append('overwrite', overwrite.toString());
                const response = await axios.post<Inode>('/api/fs/fs/upload', formData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                });
                createdInode = response.data;
            } else {
                const response = await axios.post<Inode>('/api/fs/fs/directories', {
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
            if (axios.isAxiosError(err) && err.response?.status === 409) {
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
                    link.href = `/api/fs/files/${items[0].file_uuid}`;
                    link.download = items[0].name;
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                } else {
                    alert(t('hooks.noContent'));
                }
            } else {
                // Batch or Directory download (ZIP)
                const response = await axios.post('/api/fs/files/download_batch', {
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
            await axios.post(`/api/fs/files/${ino}/rename`, {
                new_name: newName
            });
        } catch (err) {
            console.error("Rename failed:", err);
            if (axios.isAxiosError(err) && err.response?.status === 409) {
                throw createRenameConflictError(
                    t('shared.actions.renameConflict.message', {
                        name: newName,
                        defaultValue: `"${newName}" already exists. Please choose a different name.`,
                    }) as string
                );
            }
            throw new Error(t('hooks.renameFailed', { defaultValue: 'Rename failed' }) as string);
        }
    }, [t]);

    const handleBatchMove = useCallback(async (inos: number[], destParentIno: number) => {
        try {
            await axios.post('/api/fs/files/batch-move', {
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
        try {
            const response = await axios.post('/api/fs/files/batch-copy', {
                inos,
                destination_parent_ino: destParentIno
            });
            const copied = response.data?.copied || [];
            setSelectedFiles(copied);
            return copied;
        } catch (err) {
            console.error("Batch copy failed:", err);
            alert(t('hooks.copyFailed') || 'Copy failed');
            return [];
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
