import React from 'react';
import { useEventCallback } from '../../../hooks/useEventCallback';
import type { Inode } from '../../../types';
import { isInternalDrag, isOsFileDrag, readDroppedEntries } from './droppedFiles';

interface FolderDropTargetOptions {
    /** Spring-loading: hovering a folder for a moment opens it. */
    onOpenFolder: (folder: Inode) => void;
    /** Rows dragged onto a folder: move them there. */
    onDropToFolder?: (inos: number[], targetFolder: Inode) => void;
    /** Rows dropped on empty space or on a file: move them into the current directory. */
    onDropToCurrent?: (inos: number[]) => void;
    /**
     * Files from the OS dropped onto a folder: upload them into it. Without
     * this, such a drop bubbles on to the page's own drop zone.
     */
    onUploadToFolder?: (entries: FileSystemEntry[], targetFolder: Inode) => void;
}

const SPRING_LOAD_MS = 600;

const readDraggedInos = (dataTransfer: DataTransfer): number[] => {
    try {
        const data = dataTransfer.getData('application/json');
        if (!data) return [];
        return (JSON.parse(data) as unknown[]).map(Number).filter(Number.isFinite);
    } catch (err) {
        console.error('Drop failed:', err);
        return [];
    }
};

/**
 * Drag and drop onto the folder rows (FileList) and tiles (FileGrid), one
 * copy for both.
 *
 * A folder used to stop every drop, then read only the internal JSON payload:
 * files dragged in from the OS were silently dropped, and because the page's
 * drop zone never saw the event, its "drop to upload" overlay stayed up
 * (PA-105). Now a folder stops only the drags it handles — an internal move,
 * or OS files when the caller can upload into a folder — and lets anything
 * else through to the page.
 */
export function useFolderDropTargets(options: FolderDropTargetOptions) {
    const { onOpenFolder, onDropToFolder, onDropToCurrent, onUploadToFolder } = options;
    const [dragOverIno, setDragOverIno] = React.useState<number | null>(null);
    const springLoadTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    const cancelSpringLoad = () => {
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }
    };

    React.useEffect(() => {
        const timerRef = springLoadTimerRef;
        return () => {
            if (timerRef.current) clearTimeout(timerRef.current);
        };
    }, []);

    const handleDragOver = useEventCallback((e: React.DragEvent, target: Inode) => {
        if (target.kind !== 'Directory') return;
        e.preventDefault();
        if (dragOverIno === target.id) return;
        setDragOverIno(target.id);
        cancelSpringLoad();
        springLoadTimerRef.current = setTimeout(() => {
            onOpenFolder(target);
            setDragOverIno(null);
        }, SPRING_LOAD_MS);
    });

    const handleDragLeave = useEventCallback(() => {
        setDragOverIno(null);
        cancelSpringLoad();
    });

    const handleDrop = useEventCallback((e: React.DragEvent, target: Inode) => {
        e.preventDefault();
        setDragOverIno(null);
        cancelSpringLoad();
        if (target.kind !== 'Directory') return;

        if (isInternalDrag(e.dataTransfer)) {
            e.stopPropagation();
            const inos = readDraggedInos(e.dataTransfer).filter((id) => id !== target.id);
            if (inos.length > 0) onDropToFolder?.(inos, target);
            return;
        }
        if (isOsFileDrag(e.dataTransfer) && onUploadToFolder) {
            e.stopPropagation();
            // The items are gone once this handler returns; read them now.
            onUploadToFolder(readDroppedEntries(e.dataTransfer), target);
        }
    });

    // The container accepts internal drags only; OS file drags keep bubbling
    // to the page's upload zone.
    const handleContainerDragOver = useEventCallback((e: React.DragEvent) => {
        if (isInternalDrag(e.dataTransfer)) e.preventDefault();
    });

    // Drops on empty space or a file land in the current directory (folder
    // rows stopped their own drops before this runs).
    const handleContainerDrop = useEventCallback((e: React.DragEvent) => {
        if (!isInternalDrag(e.dataTransfer) || !onDropToCurrent) return;
        e.preventDefault();
        const inos = readDraggedInos(e.dataTransfer);
        if (inos.length > 0) onDropToCurrent(inos);
    });

    return { dragOverIno, handleDragOver, handleDragLeave, handleDrop, handleContainerDragOver, handleContainerDrop };
}
