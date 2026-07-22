import React from 'react';
import type { Inode } from '../../../types';

const KEYBOARD_INTERACTIVE_SELECTOR = [
    'input',
    'textarea',
    'select',
    'button',
    'a',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[aria-multiline="true"]',
    '[contenteditable]',
    '.monaco-editor',
    '.cm-editor',
    '.ProseMirror',
    '.no-preview-key-nav',
    '.no-preview-swipe',
].join(',');

export const isKeyboardEditableTarget = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return false;
    if (target instanceof HTMLElement && target.isContentEditable) return true;
    return Boolean(target.closest(KEYBOARD_INTERACTIVE_SELECTOR));
};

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

interface UseFileNavigatorSelectionProps {
    files: Inode[];
    selectedFiles: Inode[];
    setSelectedFiles: React.Dispatch<React.SetStateAction<Inode[]>>;
    viewMode: FileNavigatorViewMode;
    fileNavigatorRef: React.RefObject<HTMLDivElement | null>;
    disabled?: boolean;
    onOpenFile: (file: Inode) => void;
    onDeleteFiles?: (files: Inode[]) => void;
}

export const useFileNavigatorSelection = ({
    files,
    selectedFiles,
    setSelectedFiles,
    viewMode,
    fileNavigatorRef,
    disabled = false,
    onOpenFile,
    onDeleteFiles,
}: UseFileNavigatorSelectionProps) => {
    const selectionAnchorKeyRef = React.useRef<string | null>(null);
    const [focusedFileKey, setFocusedFileKey] = React.useState<string | null>(null);

    const getFileByKey = React.useCallback((key: string | null | undefined) => {
        if (key == null) return null;
        return files.find(file => fileKey(file) === key) ?? null;
    }, [files]);

    const scrollFileIntoView = React.useCallback((file: Inode) => {
        window.requestAnimationFrame(() => {
            findFileElement(fileNavigatorRef.current, file)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        });
    }, [fileNavigatorRef]);

    const clearSelection = React.useCallback(() => {
        setSelectedFiles([]);
        selectionAnchorKeyRef.current = null;
        setFocusedFileKey(null);
    }, [setSelectedFiles]);

    const revealFileSelection = React.useCallback((file: Inode) => {
        selectionAnchorKeyRef.current = fileKey(file);
        setFocusedFileKey(fileKey(file));
        setSelectedFiles([file]);
        scrollFileIntoView(file);
    }, [scrollFileIntoView, setSelectedFiles]);

    const focusFileWithoutSelection = React.useCallback((file: Inode) => {
        setFocusedFileKey(fileKey(file));
        scrollFileIntoView(file);
    }, [scrollFileIntoView]);

    const getKeyboardCursorFile = React.useCallback(() => {
        return getFileByKey(focusedFileKey) ?? (selectedFiles.length > 0 ? selectedFiles[selectedFiles.length - 1] : null);
    }, [focusedFileKey, getFileByKey, selectedFiles]);

    const getSelectionAnchorFile = React.useCallback(() => {
        return getFileByKey(selectionAnchorKeyRef.current) ?? getKeyboardCursorFile() ?? (selectedFiles.length > 0 ? selectedFiles[0] : null);
    }, [getFileByKey, getKeyboardCursorFile, selectedFiles]);

    const selectRangeToFile = React.useCallback((targetFile: Inode, anchorFile = getSelectionAnchorFile()) => {
        if (!anchorFile) {
            revealFileSelection(targetFile);
            return;
        }

        selectionAnchorKeyRef.current = fileKey(anchorFile);

        const startIndex = files.findIndex(file => fileKey(file) === fileKey(anchorFile));
        const endIndex = files.findIndex(file => fileKey(file) === fileKey(targetFile));

        if (startIndex === -1 || endIndex === -1) {
            revealFileSelection(targetFile);
            return;
        }

        const start = Math.min(startIndex, endIndex);
        const end = Math.max(startIndex, endIndex);
        const range = files.slice(start, end + 1);

        setFocusedFileKey(fileKey(targetFile));
        setSelectedFiles(range);
        scrollFileIntoView(targetFile);
    }, [files, getSelectionAnchorFile, revealFileSelection, scrollFileIntoView, setSelectedFiles]);

    const handleFileClick = React.useCallback((e: React.MouseEvent, file: Inode) => {
        if (disabled) return;
        const key = fileKey(file);
        const isSelected = selectedFiles.some(selected => fileKey(selected) === key);

        if (e.shiftKey) {
            const anchorFile =
                getFileByKey(selectionAnchorKeyRef.current) ||
                getFileByKey(focusedFileKey) ||
                (selectedFiles.length > 0 ? selectedFiles[0] : null) ||
                file;
            selectRangeToFile(file, anchorFile);
            return;
        }

        if (e.ctrlKey || e.metaKey) {
            let nextSelection: Inode[];
            if (isSelected) {
                nextSelection = selectedFiles.filter(selected => fileKey(selected) !== key);
                if (selectedFiles.length === 1) {
                    selectionAnchorKeyRef.current = null;
                }
            } else {
                nextSelection = [...selectedFiles, file];
                if (selectionAnchorKeyRef.current == null) {
                    selectionAnchorKeyRef.current = selectedFiles[0] ? fileKey(selectedFiles[0]) : key;
                }
            }

            setFocusedFileKey(key);
            if (nextSelection.length === 0) {
                clearSelection();
                return;
            }
            setSelectedFiles(nextSelection);
            return;
        }

        revealFileSelection(file);
    }, [clearSelection, disabled, focusedFileKey, getFileByKey, revealFileSelection, selectRangeToFile, selectedFiles, setSelectedFiles]);

    const handleMouseDownCapture = React.useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        if (disabled) return;
        if (!isKeyboardEditableTarget(e.target)) {
            fileNavigatorRef.current?.focus({ preventScroll: true });
        }

        if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return;
        if (!isFileNavigatorEmptyTarget(fileNavigatorRef.current, e.target)) return;

        clearSelection();
    }, [clearSelection, disabled, fileNavigatorRef]);

    const handleKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
        if (disabled || e.defaultPrevented) return;
        if (isKeyboardEditableTarget(e.target)) return;

        const isModifierShortcut = (e.ctrlKey || e.metaKey) && !e.altKey;
        if (isModifierShortcut && !e.shiftKey) {
            const key = e.key.toLowerCase();
            if (key === 'a') {
                e.preventDefault();
                setSelectedFiles(files);
                const anchorFile = files[0] ?? null;
                const focusFile = files[files.length - 1] ?? null;
                selectionAnchorKeyRef.current = anchorFile ? fileKey(anchorFile) : null;
                setFocusedFileKey(focusFile ? fileKey(focusFile) : null);
                if (focusFile) {
                    scrollFileIntoView(focusFile);
                }
                return;
            }
        }

        if (e.key === 'Delete' && selectedFiles.length > 0 && onDeleteFiles) {
            e.preventDefault();
            onDeleteFiles(selectedFiles);
            return;
        }

        if (e.key === 'Enter') {
            const currentFile = getKeyboardCursorFile();
            if (!currentFile) return;

            e.preventDefault();
            onOpenFile(currentFile);
            return;
        }

        if (e.code === 'Space') {
            const currentFile = getKeyboardCursorFile();
            if (!currentFile) return;

            e.preventDefault();
            if (selectedFiles.some(file => fileKey(file) === fileKey(currentFile))) {
                return;
            }

            if (selectedFiles.length === 0) {
                revealFileSelection(currentFile);
                return;
            }

            setFocusedFileKey(fileKey(currentFile));
            setSelectedFiles(prev => (prev.some(file => fileKey(file) === fileKey(currentFile)) ? prev : [...prev, currentFile]));
            if (selectionAnchorKeyRef.current == null) {
                selectionAnchorKeyRef.current = selectedFiles[0] ? fileKey(selectedFiles[0]) : fileKey(currentFile);
            }
            scrollFileIntoView(currentFile);
            return;
        }

        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;

        e.preventDefault();

        const currentFile = getKeyboardCursorFile();
        const nextFile = viewMode === 'list'
            ? getSequentialNavigationTarget(files, e.key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', currentFile)
            : getGridNavigationTarget(files, fileNavigatorRef.current, e.key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', currentFile);

        if (!nextFile) return;

        if (e.shiftKey) {
            selectRangeToFile(nextFile, getSelectionAnchorFile() ?? currentFile ?? nextFile);
            return;
        }

        if (e.ctrlKey || e.metaKey) {
            focusFileWithoutSelection(nextFile);
            return;
        }

        revealFileSelection(nextFile);
    }, [disabled, fileNavigatorRef, files, focusFileWithoutSelection, getKeyboardCursorFile, getSelectionAnchorFile, onDeleteFiles, onOpenFile, revealFileSelection, scrollFileIntoView, selectRangeToFile, selectedFiles, setSelectedFiles, viewMode]);

    return {
        clearSelection,
        focusedFileId: focusedFileKey,
        focusFileWithoutSelection,
        handleFileClick,
        handleKeyDown,
        handleMouseDownCapture,
    };
};
