import React from 'react';
import { useEventCallback } from '../../../hooks/useEventCallback';
import type { Inode } from '../../../types';
import { isInternalDrag, isOsFileDrag, readDroppedEntries } from './droppedFiles';
import { draggedRowInos } from './internalRowDrag';

interface FolderDropTargetOptions {
    /** Spring-loading: hovering a folder for a moment opens it (row moves only). */
    onOpenFolder: (folder: Inode) => void;
    /** Rows dragged onto a folder: move them there. */
    onDropToFolder?: (inos: number[], targetFolder: Inode) => void;
    /** Rows dropped on empty space or on a file: move them into the current directory. */
    onDropToCurrent?: (inos: number[]) => void;
    /**
     * Files from the OS dropped onto a folder's upload zone: upload them into
     * it. Without this, such a drop bubbles on to the page's own drop zone.
     */
    onUploadToFolder?: (entries: FileSystemEntry[], targetFolder: Inode) => void;
    /**
     * The folder OS files would now go into, or null for the open folder: the
     * page's overlay names it.
     */
    onUploadTargetChange?: (folder: Inode | null) => void;
}

const SPRING_LOAD_MS = 600;

/**
 * Put on the part of a folder's row or tile that takes files dragged in from
 * the OS. A list row takes them on its icon and name only: the row spans the
 * whole width, and taking them anywhere on it left the open folder almost
 * nowhere to drop into (explorer-upload-drop-target-2026-12-16.md).
 */
export const UPLOAD_DROP_ZONE_ATTR = 'data-upload-drop-zone';

const inUploadZone = (e: React.DragEvent) =>
    e.target instanceof Element
    && e.currentTarget instanceof Element
    && e.currentTarget.contains(e.target.closest(`[${UPLOAD_DROP_ZONE_ATTR}]`));

/**
 * Drag and drop onto the folder rows (FileList) and tiles (FileGrid), one
 * copy for both.
 *
 * A folder used to stop every drop, then read only the internal JSON payload:
 * files dragged in from the OS were silently dropped, and because the page's
 * drop zone never saw the event, its "drop to upload" overlay stayed up
 * (PA-105). Now a folder stops only the drags it handles — an internal move,
 * or OS files over its upload zone when the caller can upload into a folder —
 * and lets anything else through to the page. Dragover decides with the same
 * test as drop, so the highlight is where the drop goes.
 *
 * Hovering opens a folder only for a row move. OS files held still over a
 * folder used to open it too, and the drop then went into that folder
 * (explorer-upload-drop-target-2026-12-16.md).
 */
export function useFolderDropTargets(options: FolderDropTargetOptions) {
    const { onOpenFolder, onDropToFolder, onDropToCurrent, onUploadToFolder, onUploadTargetChange } = options;
    const [dragOverIno, setDragOverIno] = React.useState<number | null>(null);
    const springLoadTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const uploadTargetRef = React.useRef<Inode | null>(null);

    const cancelSpringLoad = () => {
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }
    };

    const setUploadTarget = (folder: Inode | null) => {
        if (uploadTargetRef.current === folder) return;
        uploadTargetRef.current = folder;
        onUploadTargetChange?.(folder);
    };

    const clearTarget = () => {
        setDragOverIno(null);
        cancelSpringLoad();
        setUploadTarget(null);
    };

    React.useEffect(() => {
        const timerRef = springLoadTimerRef;
        return () => {
            if (timerRef.current) clearTimeout(timerRef.current);
        };
    }, []);

    const handleDragOver = useEventCallback((e: React.DragEvent, target: Inode) => {
        if (target.kind !== 'Directory') return;
        const move = isInternalDrag(e.dataTransfer);
        const upload = !move && Boolean(onUploadToFolder) && isOsFileDrag(e.dataTransfer) && inUploadZone(e);
        if (!move && !upload) {
            // The pointer left the zone without a dragleave between them (the
            // rest of the row is still the same element's subtree).
            if (dragOverIno === target.id) clearTarget();
            return;
        }
        e.preventDefault();
        if (dragOverIno === target.id) return;
        setDragOverIno(target.id);
        cancelSpringLoad();
        setUploadTarget(upload ? target : null);
        if (!move) return;
        springLoadTimerRef.current = setTimeout(() => {
            onOpenFolder(target);
            setDragOverIno(null);
        }, SPRING_LOAD_MS);
    });

    const handleDragLeave = useEventCallback((e: React.DragEvent) => {
        // Moving between the row's own children (icon to name) sends the row
        // a dragleave too; only leaving the row ends the target, or the
        // overlay's name blinks back to the open folder on the way. Leaving
        // the upload zone for the rest of the row is dragover's to notice.
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        clearTarget();
    });

    const handleDrop = useEventCallback((e: React.DragEvent, target: Inode) => {
        e.preventDefault();
        clearTarget();
        if (target.kind !== 'Directory') return;

        if (isInternalDrag(e.dataTransfer)) {
            e.stopPropagation();
            const inos = draggedRowInos(e.dataTransfer).filter((id) => id !== target.id);
            if (inos.length > 0) onDropToFolder?.(inos, target);
            return;
        }
        if (isOsFileDrag(e.dataTransfer) && onUploadToFolder && inUploadZone(e)) {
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
        const inos = draggedRowInos(e.dataTransfer);
        if (inos.length > 0) onDropToCurrent(inos);
    });

    return { dragOverIno, handleDragOver, handleDragLeave, handleDrop, handleContainerDragOver, handleContainerDrop };
}
