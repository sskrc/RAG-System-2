import React from 'react';
import type { Inode } from '../../../types';
import { KEYBOARD_INTERACTIVE_SELECTOR, isKeyboardEditableTarget } from '../../../shortcuts/editableTarget';
import useEventCallback from '../../../hooks/useEventCallback';

// The check itself lives in `shortcuts/editableTarget.ts` so the dispatcher and
// the navigator can never disagree about who owns a key. Re-exported here for
// the callers that have always imported it from this module.
export { isKeyboardEditableTarget };

export const fileKey = (file: Inode) => String(file.id);

export const findFileElement = (container: HTMLElement | null, file: Inode) => {
    if (!container) return null;
    const key = fileKey(file);
    return Array.from(container.querySelectorAll<HTMLElement>('[data-file-id]'))
        .find((element) => element.dataset.fileId === key) ?? null;
};

export const isFileNavigatorEmptyTarget = (container: HTMLElement | null, target: EventTarget | null) => {
    if (!(target instanceof Element)) return false;
    if (target.closest(`[data-file-id], ${KEYBOARD_INTERACTIVE_SELECTOR}, .file-list-header`)) {
        return false;
    }
    return Boolean(container?.contains(target));
};

export type FileNavigatorViewMode = 'list' | 'grid';

export type GridNavItem = {
    file: Inode;
    element: HTMLElement;
    rect: DOMRect;
};

export const getSequentialNavigationTarget = (
    files: Inode[],
    direction: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
    currentFile: Inode | null
) => {
    if (files.length === 0) return null;

    const currentIndex = currentFile ? files.findIndex(file => fileKey(file) === fileKey(currentFile)) : -1;
    if (currentIndex === -1) {
        return direction === 'ArrowUp' || direction === 'ArrowLeft'
            ? files[files.length - 1]
            : files[0];
    }

    const offset = direction === 'ArrowUp' || direction === 'ArrowLeft' ? -1 : 1;
    const nextIndex = Math.max(0, Math.min(files.length - 1, currentIndex + offset));
    return files[nextIndex] ?? null;
};

export const getGridNavigationTarget = (
    files: Inode[],
    container: HTMLElement | null,
    direction: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
    currentFile: Inode | null
) => {
    if (!container || files.length === 0) return null;

    const items = files
        .map((file) => {
            const element = findFileElement(container, file);
            if (!element) return null;
            return {
                file,
                element,
                rect: element.getBoundingClientRect(),
            } satisfies GridNavItem;
        })
        .filter((item): item is GridNavItem => Boolean(item));

    if (items.length === 0) return null;

    if (!currentFile) {
        return direction === 'ArrowUp' || direction === 'ArrowLeft'
            ? items[items.length - 1]?.file ?? null
            : items[0]?.file ?? null;
    }

    const currentItem = items.find(item => fileKey(item.file) === fileKey(currentFile));
    if (!currentItem) {
        return direction === 'ArrowUp' || direction === 'ArrowLeft'
            ? items[items.length - 1]?.file ?? null
            : items[0]?.file ?? null;
    }

    const sortedByPosition = [...items].sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
    const rows: GridNavItem[][] = [];
    const rowThreshold = 12;

    for (const item of sortedByPosition) {
        const currentRow = rows[rows.length - 1];
        if (currentRow && Math.abs(item.rect.top - currentRow[0].rect.top) <= rowThreshold) {
            currentRow.push(item);
        } else {
            rows.push([item]);
        }
    }

    const rowIndex = rows.findIndex(row => row.some(item => fileKey(item.file) === fileKey(currentFile)));
    if (rowIndex === -1) return null;

    const row = rows[rowIndex];
    const colIndex = row.findIndex(item => fileKey(item.file) === fileKey(currentFile));
    if (colIndex === -1) return null;

    if (direction === 'ArrowLeft') {
        if (colIndex > 0) return row[colIndex - 1].file;
        if (rowIndex > 0) return rows[rowIndex - 1][rows[rowIndex - 1].length - 1].file;
        return row[0].file;
    }

    if (direction === 'ArrowRight') {
        if (colIndex < row.length - 1) return row[colIndex + 1].file;
        if (rowIndex < rows.length - 1) return rows[rowIndex + 1][0].file;
        return row[row.length - 1].file;
    }

    if (direction === 'ArrowUp') {
        if (rowIndex === 0) return row[colIndex].file;
        const prevRow = rows[rowIndex - 1];
        return prevRow[Math.min(colIndex, prevRow.length - 1)].file;
    }

    const nextRow = rows[rowIndex + 1];
    if (!nextRow) return row[colIndex].file;
    return nextRow[Math.min(colIndex, nextRow.length - 1)].file;
};

/** How a selection change came about; a host decides from it what else to do (open details now, or after the double-click window). */
export type SelectionReason =
    /** A plain click: this file only. */
    | 'click'
    /** Ctrl/Cmd-click (or a tap in touch selection mode): in or out. */
    | 'toggle'
    /** Shift with a click, an arrow, Home or End: anchor to here. */
    | 'range'
    /** An arrow, Home or End: this file only. */
    | 'keyboard'
    /** Space: the file under the cursor joins. */
    | 'add'
    /** Ctrl+A. */
    | 'all'
    /** A click on empty space. */
    | 'clear';

type ArrowKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';
const ARROW_KEYS: readonly string[] = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

interface UseFileNavigatorSelectionProps {
    /** The listing as shown. */
    files: Inode[];
    selectedFiles: Inode[];
    /** Applies a change: the host sets its selection, and does what else the reason calls for. */
    onSelect: (next: Inode[], reason: SelectionReason) => void;
    viewMode: FileNavigatorViewMode;
    fileNavigatorRef: React.RefObject<HTMLDivElement | null>;
    disabled?: boolean;
    /** Enter (a host that handles Enter itself leaves it out). */
    onOpenFile?: (file: Inode) => void;
    /** Delete; `permanent` with Shift. */
    onDeleteFiles?: (files: Inode[], permanent: boolean) => void;
    /** Whether a plain click toggles, as a Ctrl-click does (touch selection mode). */
    clickToggles?: () => boolean;
}

/**
 * The keyboard and mouse selection of a file list or grid, shared by the
 * explorer and shared folders: the selection anchor, the keyboard cursor
 * (`cursorId`, the row aria-activedescendant names), clicks with and without
 * modifiers, arrows / Home / End (with Shift for a range, Ctrl to move the
 * cursor alone), Space, Enter, Delete and Ctrl+A. The host owns the
 * selection itself and applies each change through `onSelect`.
 */
export const useFileNavigatorSelection = ({
    files,
    selectedFiles,
    onSelect,
    viewMode,
    fileNavigatorRef,
    disabled = false,
    onOpenFile,
    onDeleteFiles,
    clickToggles,
}: UseFileNavigatorSelectionProps) => {
    const anchorIdRef = React.useRef<number | null>(null);
    const [cursorId, setCursorId] = React.useState<number | null>(null);

    const fileById = (id: number | null) => (id == null ? null : files.find((file) => file.id === id) ?? null);
    const cursorFile = useEventCallback(() => fileById(cursorId) ?? (selectedFiles.length > 0 ? selectedFiles[selectedFiles.length - 1] : null));
    const anchorFile = () => fileById(anchorIdRef.current) ?? cursorFile() ?? (selectedFiles.length > 0 ? selectedFiles[0] : null);

    const scrollIntoView = (file: Inode) => {
        window.requestAnimationFrame(() => {
            findFileElement(fileNavigatorRef.current, file)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
    };

    /** The host put `file` under the cursor (and the anchor, unless given): a selection it made itself. Null clears both. */
    const place = useEventCallback((file: Inode | null, anchor: Inode | null = file) => {
        anchorIdRef.current = anchor?.id ?? null;
        setCursorId(file?.id ?? null);
    });

    /** No range anchor: the selection emptied. */
    const clearAnchor = useEventCallback(() => {
        anchorIdRef.current = null;
    });

    /** The anchor, if there is none yet (a touch selection starting). */
    const anchorIfUnset = useEventCallback((file: Inode) => {
        if (anchorIdRef.current == null) anchorIdRef.current = file.id;
    });

    /** A file is gone: the cursor and the anchor let go of it. */
    const forget = useEventCallback((id: number) => {
        if (anchorIdRef.current === id) anchorIdRef.current = null;
        setCursorId((current) => (current === id ? null : current));
    });

    /** The cursor alone moves (Ctrl+arrow, a row taking focus). */
    const focusFile = useEventCallback((file: Inode) => {
        setCursorId(file.id);
    });

    const only = (file: Inode, reason: 'click' | 'keyboard') => {
        anchorIdRef.current = file.id;
        setCursorId(file.id);
        onSelect([file], reason);
    };

    const range = (target: Inode, anchor: Inode | null) => {
        if (!anchor) {
            only(target, 'keyboard');
            return;
        }
        anchorIdRef.current = anchor.id;
        const startIndex = files.findIndex((file) => file.id === anchor.id);
        const endIndex = files.findIndex((file) => file.id === target.id);
        if (startIndex === -1 || endIndex === -1) {
            only(target, 'keyboard');
            return;
        }
        setCursorId(target.id);
        onSelect(files.slice(Math.min(startIndex, endIndex), Math.max(startIndex, endIndex) + 1), 'range');
    };

    const handleFileClick = useEventCallback((e: React.MouseEvent, file: Inode) => {
        if (disabled) return;
        if (e.shiftKey) {
            const anchor = fileById(anchorIdRef.current) ?? fileById(cursorId) ?? selectedFiles[0] ?? file;
            range(file, anchor);
            return;
        }
        if (e.ctrlKey || e.metaKey || clickToggles?.()) {
            const isSelected = selectedFiles.some((selected) => selected.id === file.id);
            const next = isSelected
                ? selectedFiles.filter((selected) => selected.id !== file.id)
                : [...selectedFiles, file];
            if (next.length === 0) {
                anchorIdRef.current = null;
                setCursorId(null);
                onSelect([], 'clear');
                return;
            }
            if (!isSelected && (selectedFiles.length === 0 || anchorIdRef.current == null)) anchorIdRef.current = selectedFiles[0]?.id ?? file.id;
            setCursorId(file.id);
            onSelect(next, 'toggle');
            return;
        }
        only(file, 'click');
    });

    const handleMouseDownCapture = useEventCallback((e: React.MouseEvent<HTMLDivElement>) => {
        if (disabled) return;
        if (!isKeyboardEditableTarget(e.target)) fileNavigatorRef.current?.focus({ preventScroll: true });
        if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return;
        if (!isFileNavigatorEmptyTarget(fileNavigatorRef.current, e.target)) return;
        anchorIdRef.current = null;
        setCursorId(null);
        onSelect([], 'clear');
    });

    const handleKeyDown = useEventCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
        if (disabled || e.defaultPrevented) return;
        if (isKeyboardEditableTarget(e.target)) return;

        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            anchorIdRef.current = files[0]?.id ?? null;
            setCursorId(files[files.length - 1]?.id ?? null);
            onSelect(files, 'all');
            return;
        }

        if (e.key === 'Delete' && selectedFiles.length > 0 && onDeleteFiles) {
            e.preventDefault();
            onDeleteFiles(selectedFiles, e.shiftKey);
            return;
        }

        // Alt+Enter is the properties shortcut, the host's to handle.
        if (e.key === 'Enter' && !e.altKey && onOpenFile) {
            const current = cursorFile();
            if (!current) return;
            e.preventDefault();
            onOpenFile(current);
            return;
        }

        if (e.code === 'Space') {
            const current = cursorFile();
            if (!current) return;
            e.preventDefault();
            if (selectedFiles.some((file) => file.id === current.id)) return;
            if (selectedFiles.length === 0) {
                only(current, 'keyboard');
                return;
            }
            setCursorId(current.id);
            if (anchorIdRef.current == null) anchorIdRef.current = selectedFiles[0]?.id ?? current.id;
            onSelect([...selectedFiles, current], 'add');
            scrollIntoView(current);
            return;
        }

        let target: Inode | null = null;
        if (e.key === 'Home' || e.key === 'End') {
            target = (e.key === 'Home' ? files[0] : files[files.length - 1]) ?? null;
        } else if (ARROW_KEYS.includes(e.key)) {
            // Alt+arrow is history and parent navigation, not a selection move.
            if (e.altKey) return;
            const current = cursorFile();
            target = viewMode === 'list'
                ? getSequentialNavigationTarget(files, e.key as ArrowKey, current)
                : getGridNavigationTarget(files, fileNavigatorRef.current, e.key as ArrowKey, current);
        } else {
            return;
        }
        e.preventDefault();
        if (!target) return;

        if (e.shiftKey) range(target, anchorFile() ?? target);
        else if (e.ctrlKey || e.metaKey) focusFile(target);
        else only(target, 'keyboard');
        // Jumping to either end of a long listing is useless unless the
        // scroll position follows; an arrow step keeps the row in view.
        scrollIntoView(target);
    });

    return {
        cursorId,
        cursorFile,
        place,
        clearAnchor,
        anchorIfUnset,
        forget,
        focusFile,
        handleFileClick,
        handleKeyDown,
        handleMouseDownCapture,
    };
};
