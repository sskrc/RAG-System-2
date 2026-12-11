import React from 'react';
import type { Inode } from '../../../types';
import { KEYBOARD_INTERACTIVE_SELECTOR, isKeyboardEditableTarget } from '../../../shortcuts/editableTarget';
import useEventCallback from '../../../hooks/useEventCallback';
import { gridColumnCount } from './windowing';

// The check itself lives in `shortcuts/editableTarget.ts` so the dispatcher and
// the navigator can never disagree about who owns a key. Re-exported here for
// the callers that have always imported it from this module.
export { isKeyboardEditableTarget };

const fileKey = (file: Inode) => String(file.id);

/** The row or tile of `file` in `container`: one selector, not a scan of every row. */
export const findFileElement = (container: HTMLElement | null, file: Inode) =>
    container?.querySelector<HTMLElement>(`[data-file-id="${fileKey(file)}"]`) ?? null;

const isFileNavigatorEmptyTarget = (container: HTMLElement | null, target: EventTarget | null) => {
    if (!(target instanceof Element)) return false;
    if (target.closest(`[data-file-id], ${KEYBOARD_INTERACTIVE_SELECTOR}, .file-list-header`)) {
        return false;
    }
    return Boolean(container?.contains(target));
};

export type FileNavigatorViewMode = 'list' | 'grid';

const getSequentialNavigationTarget = (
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

/**
 * The tile an arrow moves to in a grid of `columns` tiles a row, from the
 * files' order: Left and Right step one (across rows), Up and Down a row,
 * Down into a shorter last row lands on its last tile, and the edges stay
 * put. This read every tile's position from the page, a scan of the rows per
 * file for every key (explorer-huge-folders-2026-12-11.md), and with the
 * grid windowed the tiles out of view were not there to read.
 */
export const gridNavigationTarget = (
    files: Inode[],
    columns: number,
    direction: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
    currentFile: Inode | null
): Inode | null => {
    if (files.length === 0) return null;
    const last = files.length - 1;
    const index = currentFile ? files.findIndex(file => file.id === currentFile.id) : -1;
    if (index === -1) return direction === 'ArrowUp' || direction === 'ArrowLeft' ? files[last] : files[0];
    const perRow = Math.max(1, Math.floor(columns));
    switch (direction) {
        case 'ArrowLeft':
            return files[Math.max(0, index - 1)];
        case 'ArrowRight':
            return files[Math.min(last, index + 1)];
        case 'ArrowUp':
            return files[index - perRow >= 0 ? index - perRow : index];
        default:
            if (index + perRow <= last) return files[index + perRow];
            return Math.floor(last / perRow) > Math.floor(index / perRow) ? files[last] : files[index];
    }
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
                // Any tile's parent is the grid; with no columns read (not
                // laid out) the arrows step one at a time.
                : gridNavigationTarget(
                    files,
                    gridColumnCount(fileNavigatorRef.current?.querySelector('[data-file-id]')?.parentElement ?? null),
                    e.key as ArrowKey,
                    current,
                );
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
