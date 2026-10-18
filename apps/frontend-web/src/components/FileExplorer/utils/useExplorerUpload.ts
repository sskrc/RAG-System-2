import type React from 'react';
import { useRef, useState } from 'react';
import type { Inode } from '../../../types';
import useEventCallback from '../../../hooks/useEventCallback';
import { useFileUploadGlobal, type FileWithOrWithoutPath } from '../../../contexts/FileUploadContext';
import { collectDroppedFiles, isOsFileDrag, readDroppedEntries } from './droppedFiles';
import { scanDirectoryHandle, type FileSystemHandleLike } from './directoryHandles';

interface ExplorerUploadOptions {
    /** The folder shown now (read after the awaits: the user may have moved on). */
    currentIno: () => number;
    /** Each finished upload's row, into the listing. */
    putUploaded: (inode: Inode) => void;
    /** What one drop or pick uploaded, selected once it is all in, if the folder is still shown. */
    reveal: (uploaded: Inode[]) => void;
}

/**
 * Uploading into the explorer: OS files dropped on the page or on a folder
 * row, the file and folder pickers, and pastes (which go through `upload`).
 * Empty folders come along: they are created first, since no file carries
 * their path.
 */
export const useExplorerUpload = ({ currentIno, putUploaded, reveal }: ExplorerUploadOptions) => {
    const { handleUpload, createDirectories, conflictInfo, setConflictInfo } = useFileUploadGlobal();
    const [isDragging, setIsDragging] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const folderInputRef = useRef<HTMLInputElement>(null);

    /** Files (and empty folders) into `targetIno`, the open folder when not given. */
    const upload = useEventCallback(async (
        files: FileList | File[] | FileWithOrWithoutPath[],
        emptyDirPaths: string[] = [],
        targetIno: number = currentIno(),
    ) => {
        if (files.length === 0 && emptyDirPaths.length === 0) return;
        const uploaded: Inode[] = [];
        if (emptyDirPaths.length > 0) {
            const created = await createDirectories(emptyDirPaths, targetIno);
            created.forEach((dir) => {
                uploaded.push(dir);
                putUploaded(dir);
            });
        }
        if (files.length > 0) {
            await handleUpload(files, { kind: 'folder', ino: targetIno }, undefined, (_jobId, file) => {
                if (!file) return;
                uploaded.push(file);
                putUploaded(file);
            });
        }
        if (currentIno() === targetIno) reveal(uploaded);
    });

    // The folder <input webkitdirectory> only ever reports files, so empty
    // directories inside the picked folder -- or a picked folder that is itself
    // empty -- never reach us. showDirectoryPicker() hands over real directory
    // handles, which do list them. It wants Chromium and a secure context, so
    // the input stays as the fallback.
    const uploadFolder = useEventCallback(async () => {
        const openFolderInput = () => {
            const input = folderInputRef.current;
            if (!input) return;
            input.value = '';
            input.click();
        };
        const picker = (window as Window & {
            showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemHandleLike>;
        }).showDirectoryPicker;
        if (typeof picker !== 'function') {
            openFolderInput();
            return;
        }
        let handle: FileSystemHandleLike;
        try {
            handle = await picker.call(window, { mode: 'read' });
        } catch (err) {
            // AbortError is the user dismissing the picker; anything else means
            // the API refused, and the input can still do most of the job.
            if ((err as DOMException | undefined)?.name !== 'AbortError') openFolderInput();
            return;
        }
        const files: FileWithOrWithoutPath[] = [];
        const emptyDirs: string[] = [];
        await scanDirectoryHandle(handle, `${handle.name}/`, files, emptyDirs);
        await upload(files, emptyDirs);
    });

    /** The file picker's (and the folder input's) choice. */
    const uploadFromInput = useEventCallback((event: React.ChangeEvent<HTMLInputElement>) => {
        const files = event.currentTarget.files ? Array.from(event.currentTarget.files) : [];
        if (files.length > 0) void upload(files);
        event.currentTarget.value = '';
    });

    /** On the whole explorer: files dragged in from the OS raise the overlay and upload into the open folder. */
    const dropHandlers = {
        onDragOver: useEventCallback((event: React.DragEvent) => {
            event.preventDefault();
            event.stopPropagation();
            if (event.dataTransfer.types.includes('Files')) setIsDragging(true);
        }),
        onDragLeave: useEventCallback((event: React.DragEvent) => {
            event.preventDefault();
            event.stopPropagation();
            setIsDragging(false);
        }),
        onDrop: useEventCallback(async (event: React.DragEvent) => {
            event.preventDefault();
            event.stopPropagation();
            setIsDragging(false);
            if (!isOsFileDrag(event.dataTransfer)) return;
            // Read the items before the first await: they are gone afterwards.
            const { files, emptyDirs } = await collectDroppedFiles(readDroppedEntries(event.dataTransfer));
            if (files.length > 0 || emptyDirs.length > 0) void upload(files, emptyDirs);
        }),
    };

    // OS files dropped on a folder row or tile go into that folder (PA-105).
    // The row stops the event, so the overlay the page's drop zone raised is
    // taken down here.
    const uploadToFolder = useEventCallback(async (entries: FileSystemEntry[], target: Inode) => {
        setIsDragging(false);
        const { files, emptyDirs } = await collectDroppedFiles(entries);
        if (files.length > 0 || emptyDirs.length > 0) void upload(files, emptyDirs, target.id);
    });

    return {
        upload,
        uploadFolder,
        uploadFromInput,
        uploadToFolder,
        dropHandlers,
        isDragging,
        fileInputRef,
        folderInputRef,
        conflict: conflictInfo,
        setConflict: setConflictInfo,
    };
};
