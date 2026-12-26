import { useCallback } from 'react';
import { useEventCallback } from './useEventCallback';
import { apiClient, buildUploadForm, isApiError, apiUrl, routes } from '../lib/api';
import { BATCH_MOVE_MAX_INOS, chunkInos, chunked, copyFailureKey } from './batchCopy';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../types';
import { useFileUploadActions } from '../contexts/FileUploadContext';
import { useNewItemDraft } from './useNewItemDraft';
import { useItemDownload } from './useItemDownload';

/**
 * The error a rename's dialog shows: a taken name (409) is its own kind
 * (`NAME_CONFLICT`, with the sentence for it), anything else is the generic
 * one. The explorer's rename and a share's both end here.
 */
export const renameError = (err: unknown, newName: string, t: (key: string, options?: Record<string, unknown>) => unknown): Error => {
    if (isApiError(err) && err.status === 409) {
        const error = new Error(t('shared.actions.renameConflict.message', { name: newName }) as string) as Error & { code?: string };
        error.code = 'NAME_CONFLICT';
        return error;
    }
    return new Error(t('hooks.renameFailed') as string);
};

interface UseFileOperationsProps {
    currentIno: number;
    setSelectedFiles: (files: Inode[]) => void;
    onCreateSuccess?: (file: Inode) => void;
    /** The new item's name is taken: ask, and call `overwrite` to create it anyway. */
    onNameConflict: (name: string, overwrite: () => void) => void;
}

/**
 * What the explorer does to files: create, delete, download, rename, move,
 * copy. The folder's rows are `useDirectoryListing`'s; the live events bring
 * what these change back into them.
 */
export const useFileOperations = ({ currentIno, setSelectedFiles, onCreateSuccess, onNameConflict }: UseFileOperationsProps) => {
    const { t } = useTranslation();
    const draft = useNewItemDraft();
    const { creating: isCreatingFolder, kind: createItemKind, name: newFolderName, setName: setNewFolderName, inputRef: newFolderInputRef } = draft;
    const { cancel: stopCreating, finish: finishCreating, begin: beginCreating } = draft;

    const { downloadLoading, handleDownload } = useItemDownload();

    /** One try at creating `name` in the open folder (it throws what the server refused with). */
    const createOnce = async (name: string, overwrite: boolean): Promise<Inode> => {
        if (createItemKind === 'file') {
            const formData = buildUploadForm({
                parentId: currentIno,
                overwrite,
                file: new File([''], name, { type: 'text/plain' }),
            });
            const response = await apiClient.post<Inode>(apiUrl(routes.upload), formData, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            return response.data;
        }
        const response = await apiClient.post<Inode>(apiUrl(routes.directories), {
            parent_id: currentIno,
            name,
            overwrite
        });
        return response.data;
    };

    const reportCreateFailure = (err: unknown) => {
        console.error(err);
        alert(createItemKind === 'file' ? t('hooks.createFileFailed') : t('hooks.createFolderFailed'));
        finishCreating();
    };

    /** The name is taken and the answer to the question was "replace". */
    const createOverwriting = useEventCallback(async (name: string) => {
        try {
            const createdInode = await createOnce(name, true);
            finishCreating();
            onCreateSuccess?.(createdInode);
        } catch (err) {
            reportCreateFailure(err);
        }
    });

    const confirmCreateItem = useEventCallback(async () => {
        const name = newFolderName.trim();
        if (!name) {
            stopCreating();
            return;
        }
        try {
            const createdInode = await createOnce(name, false);
            finishCreating();
            onCreateSuccess?.(createdInode);
        } catch (err) {
            if (isApiError(err) && err.status === 409) {
                onNameConflict(name, () => { void createOverwriting(name); });
                return;
            }
            reportCreateFailure(err);
        }
    });

    const handleCreateFolder = useCallback(() => {
        beginCreating('folder');
    }, [beginCreating]);

    const handleCreateFile = useCallback(() => {
        beginCreating('file');
    }, [beginCreating]);

    const { handleDelete: handleJobDelete } = useFileUploadActions();

    /** Delete `items` (asked first by the caller, or not: Shift+Delete; there is no trash). */
    const deleteItems = useCallback(async (items: Inode[]) => {
        if (items.length === 0) return;
        await handleJobDelete(items);
        setSelectedFiles([]);
    }, [handleJobDelete, setSelectedFiles]);

    const handleRename = useCallback(async (ino: number, newName: string) => {
        try {
            await apiClient.post(apiUrl(routes.fileRename, { ino }), {
                new_name: newName
            });
        } catch (err) {
            console.error("Rename failed:", err);
            throw renameError(err, newName, t);
        }
    }, [t]);

    /** Move `inos` into folder `destParentIno`; whether it went through. */
    const handleBatchMove = useCallback(async (inos: number[], destParentIno: number): Promise<boolean> => {
        try {
            // バックエンドは 1 回に BATCH_MOVE_MAX_INOS 件までなので、超える分は要求を分ける。
            for (const chunk of chunked(inos, BATCH_MOVE_MAX_INOS)) {
                await apiClient.post(apiUrl(routes.batchMove), {
                    inos: chunk,
                    destination_parent_ino: destParentIno
                });
            }
            setSelectedFiles([]);
            return true;
        } catch (err) {
            console.error("Batch move failed:", err);
            alert(t('hooks.moveFailed') || 'Move failed');
            return false;
        }
    }, [setSelectedFiles, t]);

    const handleBatchCopy = useCallback(async (inos: number[], destParentIno: number) => {
        // バックエンドは 1 回に BATCH_COPY_MAX_INOS 件までなので、超える分は要求を分ける。
        // 途中で失敗したら、そこまでにコピーできた分を返す。
        const copied: Inode[] = [];
        try {
            for (const chunk of chunkInos(inos)) {
                const response = await apiClient.post(apiUrl(routes.batchCopy), {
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
        cancelCreateItem: stopCreating,
        createItemKind,
        newFolderName,
        setNewFolderName,
        newFolderInputRef,
        handleCreateFile,
        handleCreateFolder,
        confirmCreateItem,

        deleteItems,

        downloadLoading,
        handleDownload,

        handleBatchMove,
        handleBatchCopy,
        handleRename,
    };
};
