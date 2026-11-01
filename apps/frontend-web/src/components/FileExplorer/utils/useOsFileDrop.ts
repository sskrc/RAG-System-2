import { useState } from 'react';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import { collectDroppedFiles, isOsFileDrag, readDroppedEntries, type DroppedFiles } from './droppedFiles';

interface OsFileDropOptions {
    /** Files (and empty folders) the drop carried. */
    upload: (files: DroppedFiles['files'], emptyDirs: string[]) => void;
    /** Off, a file drag over the page is held back (the browser does not open the file) but nothing is raised or uploaded. */
    enabled?: boolean;
}

/**
 * Files or folders dragged in from the OS onto a page: the overlay's flag
 * and the handlers that raise it, take it down and read what was dropped.
 * The explorer's page and a share's file list both use it.
 */
export const useOsFileDrop = ({ upload, enabled = true }: OsFileDropOptions) => {
    const [isDragging, setIsDragging] = useState(false);

    const dropHandlers = {
        onDragOver: useEventCallback((event: React.DragEvent) => {
            event.preventDefault();
            event.stopPropagation();
            if (enabled && event.dataTransfer.types.includes('Files')) setIsDragging(true);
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
            if (!enabled || !isOsFileDrag(event.dataTransfer)) return;
            // Read the items before the first await: they are gone afterwards.
            const { files, emptyDirs } = await collectDroppedFiles(readDroppedEntries(event.dataTransfer));
            if (files.length > 0 || emptyDirs.length > 0) upload(files, emptyDirs);
        }),
    };

    return { isDragging, setIsDragging, dropHandlers };
};
