import { useState, useRef, useCallback } from 'react';
import { api, apiClient, buildUploadForm, isApiError } from '../lib/api';
import { chunkInos, copyFailureKey } from './batchCopy';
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
    setSelectedFiles: (files: Inode[]) => void;
    onCreateSuccess?: (file: Inode) => void;
}

/**
 * What the explorer does to files: create, delete, download, rename, move,
 * copy. The folder's rows are `useDirectoryListing`'s; the live events bring
 * what these change back into them.
 */
export const useFileOperations = ({ currentIno, setSelectedFiles, onCreateSuccess }: UseFileOperationsProps) => {
    const { t } = useTranslation();
    const [isCreatingFolder, setIsCreatingFolder] = useState(false);
    const [createItemKind, setCreateItemKind] = useState<CreateItemKind>('folder');
    const [newFolderName, setNewFolderName] = useState(t('hooks.newFolderDefault'));
    const newFolderInputRef = useRef<HTMLInputElement>(null);

    const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
    const [itemsToDelete, setItemsToDelete] = useState<Inode[]>([]);

    const [downloadLoading, setDownloadLoading] = useState(false);

    const [conflictInfo, setConflictInfo] = useState<{
        name: string;
        type: 'folder' | 'file';
        onResolve: (action: 'overwrite' | 'cancel') => void;
    } | null>(null);

    const [moveToModalOpen, setMoveToModalOpen] = useState(false);
    const [itemsToMove, setItemsToMove] = useState<Inode[]>([]);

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
            const uuids = items.map((item) => item.file_uuid).filter((uuid): uuid is string => Boolean(uuid));
            if (uuids.length === 0) {
                alert(t('hooks.noContent'));
            } else if (uuids.length === 1) {
                // One file (as an attachment) or one folder (as a ZIP), streamed
                // to disk by the browser rather than held in memory.
                const link = document.createElement('a');
                link.href = api.download(undefined, uuids[0]);
                link.download = items[0].kind === 'File' ? items[0].name : `${items[0].name}.zip`;
                document.body.appendChild(link);
                link.click();
                link.remove();
            } else {
                const response = await apiClient.post(api.download(), { uuids }, { responseType: 'blob' });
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
    };
};
