import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import type { Inode } from '../../../types';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import { goBack } from '../../../router';
import { findFileElement, useFileNavigatorSelection, type FileNavigatorViewMode, type SelectionReason } from './fileNavigator';
import type { TouchSweepAction } from './useTouchMultiSelect';
import {
    getExplorerRouteKey,
    getExplorerUiHistoryEntry,
    pushExplorerUiHistoryEntry,
    removeExplorerUiHistoryMarker,
    type ExplorerUiHistoryEntry,
} from './explorerUrl';

/** A click's details wait this long, so a double-click opens the preview without first loading them. */
const SINGLE_CLICK_ACTIVATION_DELAY_MS = 300;

interface ExplorerSelectionOptions {
    /** The listing as shown. */
    files: Inode[];
    /** The folder's rows, shown or filtered out: a created file is waited for until it is in. */
    allFiles: Inode[];
    /** The selection itself (the host holds it: the details panel reads it too). */
    selectedFiles: Inode[];
    setSelectedFiles: React.Dispatch<React.SetStateAction<Inode[]>>;
    viewMode: FileNavigatorViewMode;
    fileNavigatorRef: React.RefObject<HTMLDivElement | null>;
    /**
     * The details panel. A page without one (the shared page) leaves these
     * out: a click then selects at once with nothing to wait for.
     */
    /** The details panel is on screen now. */
    detailsShown?: boolean;
    /** The details panel: shown or not. */
    setDetailsOpen?: (open: boolean) => void;
    /** The details panel loads `file` (and shows). */
    showDetails?: (file: Inode) => void;
    /** The details panel stops loading for the old selection (a multi-selection has none of its own). */
    detachDetails?: () => void;
    /** Everything else that belongs to a selection closes with it (the phone's details sheet, the context menu). */
    onCleared?: () => void;
}

/** What Back or Forward did to touch selection mode: left its entry (`sameFolder` when the folder in the URL did not change), or nothing. */
export type SelectionPop = { sameFolder: boolean } | null;

/**
 * The explorer's selection. The keyboard and mouse state machine is the
 * shared one (useFileNavigatorSelection); what is the explorer's own:
 *
 * - A click selects at once, and its details load after the double-click
 *   window, so a double-click opens the preview without first fetching the
 *   details of the same file. A modifier, a range or the keyboard shows them
 *   at once (several files: the summary), and so does a click while the
 *   panel is already on screen: it changes what it shows, as an arrow does,
 *   instead of closing for the window and sliding in again.
 * - Touch selection mode (a long press): taps toggle, a finger sweep adds or
 *   removes a range, and the mode is a history entry, so Back leaves it.
 * - A file just created, or files just uploaded, are selected and scrolled
 *   to once the listing has them.
 *
 * Enter and Delete are the host's: it opens and deletes.
 */
export const useExplorerSelection = (options: ExplorerSelectionOptions) => {
    const { files, allFiles, selectedFiles, setSelectedFiles, viewMode, fileNavigatorRef } = options;
    // Touch (long-press) selection mode: while active, plain taps toggle
    // membership like ctrl-click does on desktop. The ref answers inside
    // event handlers; the state shows the per-tile checkboxes.
    const touchModeRef = useRef(false);
    const [touchSelectionActive, setTouchSelectionActive] = useState(false);
    const historyEntryRef = useRef<ExplorerUiHistoryEntry | null>(null);
    // A sweep is an anchor-based range: the selection is recomputed from the
    // pre-sweep selection plus/minus the span between the long-pressed tile
    // and the finger, so backtracking un-applies tiles the finger left.
    const sweepBaseRef = useRef<Inode[]>([]);
    const sweepAnchorIdRef = useRef<number | null>(null);
    const pendingClickRef = useRef<{ timer: number; fileId: number } | null>(null);
    const pendingRevealIdRef = useRef<number | null>(null);
    const pendingUploadIdsRef = useRef<number[] | null>(null);

    const cancelPendingClick = useEventCallback(() => {
        if (pendingClickRef.current) window.clearTimeout(pendingClickRef.current.timer);
        pendingClickRef.current = null;
    });
    useEffect(() => cancelPendingClick, [cancelPendingClick]);

    const scrollFileIntoView = (file: Inode) => {
        window.requestAnimationFrame(() => {
            findFileElement(fileNavigatorRef.current, file)?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
        });
    };

    // The selection's own state; the anchor and the keyboard cursor are the
    // state machine's, and the public calls below move them too.
    const applyCleared = () => {
        cancelPendingClick();
        pendingRevealIdRef.current = null;
        pendingUploadIdsRef.current = null;
        setSelectedFiles([]);
        options.detachDetails?.();
        options.setDetailsOpen?.(false);
        options.onCleared?.();
    };
    const applyOnly = (file: Inode) => {
        options.detachDetails?.();
        pendingRevealIdRef.current = null;
        setSelectedFiles([file]);
    };
    const applySingle = (file: Inode) => {
        cancelPendingClick();
        applyOnly(file);
        options.showDetails?.(file);
    };

    const onSelect = (next: Inode[], reason: SelectionReason) => {
        cancelPendingClick();
        if (reason === 'click' && !options.detailsShown) {
            // Selection is visual feedback and must happen immediately; the
            // details wait briefly so a double-click can become the preview
            // without first flashing or fetching them for the same file.
            const file = next[0];
            applyOnly(file);
            options.setDetailsOpen?.(false);
            const showDetails = options.showDetails;
            if (!showDetails) return;
            const timer = window.setTimeout(() => {
                if (pendingClickRef.current?.fileId !== file.id) return;
                pendingClickRef.current = null;
                showDetails(file);
            }, SINGLE_CLICK_ACTIVATION_DELAY_MS);
            pendingClickRef.current = { timer, fileId: file.id };
            return;
        }
        if (next.length === 0) {
            applyCleared();
        } else if (next.length === 1) {
            applySingle(next[0]);
        } else {
            // Several files: the details panel summarises them.
            options.detachDetails?.();
            setSelectedFiles(next);
            options.setDetailsOpen?.(true);
        }
    };

    const nav = useFileNavigatorSelection({
        files,
        selectedFiles,
        onSelect,
        viewMode,
        fileNavigatorRef,
        clickToggles: () => touchModeRef.current,
    });

    /** Nothing selected, and nothing that came with the selection. */
    const clear = useEventCallback(() => {
        nav.place(null);
        applyCleared();
    });

    /** `file` alone, its details not loaded yet. */
    const selectOnly = useEventCallback((file: Inode) => {
        nav.place(file);
        applyOnly(file);
    });

    /** `file` alone, its details shown now. */
    const selectSingle = useEventCallback((file: Inode) => {
        nav.place(file);
        applySingle(file);
    });

    /** Leave touch selection mode (its history entry is already gone). */
    const exitTouchMode = useEventCallback(() => {
        touchModeRef.current = false;
        setTouchSelectionActive(false);
        clear();
    });

    // An emptied selection (cleared, deleted, gone from the folder) closes
    // the details and drops the range anchor. It ends touch selection mode
    // too, and with it the history entry the mode pushed: Back over it when
    // it is still on top.
    const onEmptied = useEventCallback(() => {
        options.setDetailsOpen?.(false);
        nav.clearAnchor();
        const wasInTouchMode = touchModeRef.current;
        touchModeRef.current = false;
        setTouchSelectionActive(false);
        const entry = historyEntryRef.current;
        const current = getExplorerUiHistoryEntry();
        if (wasInTouchMode && entry && current?.id === entry.id) {
            if (getExplorerRouteKey() === entry.routeKey) {
                goBack();
            } else {
                historyEntryRef.current = null;
                removeExplorerUiHistoryMarker();
            }
        } else if (entry && current?.id !== entry.id) {
            historyEntryRef.current = null;
        }
    });
    const empty = selectedFiles.length === 0;
    useEffect(() => {
        if (empty) onEmptied();
    }, [empty, onEmptied]);

    /** The phone toolbar's close: back over the mode's history entry, or just out. */
    const requestExitTouchMode = useEventCallback(() => {
        const entry = historyEntryRef.current;
        if (entry && getExplorerUiHistoryEntry()?.id === entry.id) {
            goBack();
            return;
        }
        historyEntryRef.current = null;
        exitTouchMode();
    });

    /** Back or Forward moved off the mode's entry: the mode ends. */
    const popState = useEventCallback((): SelectionPop => {
        const entry = historyEntryRef.current;
        if (!entry) return null;
        const routeKey = getExplorerRouteKey();
        if (getExplorerUiHistoryEntry()?.id === entry.id && routeKey === entry.routeKey) return null;
        historyEntryRef.current = null;
        exitTouchMode();
        return { sameFolder: routeKey === entry.routeKey };
    });

    /** A long press: touch selection mode starts (or, on a selected tile in the mode, a removing sweep does). */
    const beginTouchSelection = useEventCallback((fileId: number): TouchSweepAction | null => {
        const file = files.find((candidate) => candidate.id === fileId);
        if (!file) return null;
        cancelPendingClick();
        const wasSelected = selectedFiles.some((candidate) => candidate.id === fileId);
        const wasInMode = touchModeRef.current;
        if (!wasInMode) historyEntryRef.current = pushExplorerUiHistoryEntry('selection');
        touchModeRef.current = true;
        setTouchSelectionActive(true);
        sweepBaseRef.current = selectedFiles;
        sweepAnchorIdRef.current = fileId;
        if (wasSelected && wasInMode) {
            setSelectedFiles((prev) => prev.filter((candidate) => candidate.id !== fileId));
            return 'remove';
        }
        if (!wasSelected) {
            options.detachDetails?.();
            nav.focusFile(file);
            nav.anchorIfUnset(file);
            setSelectedFiles((prev) => (prev.some((candidate) => candidate.id === fileId) ? prev : [...prev, file]));
        }
        // Entering selection mode on an already-selected tile keeps it selected.
        return 'add';
    });

    /** The finger moved over `fileId`: anchor..finger, recomputed against the selection before the sweep. */
    const applyTouchSweep = useEventCallback((fileId: number, action: TouchSweepAction) => {
        const toIndex = files.findIndex((candidate) => candidate.id === fileId);
        if (toIndex === -1) return;
        // Sweeping 5→9 then back to 3 reverts 6–9 to their previous state
        // and applies the action to 3–5 instead.
        const anchorIndex = files.findIndex((candidate) => candidate.id === sweepAnchorIdRef.current);
        const from = anchorIndex === -1 ? toIndex : anchorIndex;
        const span = files.slice(Math.min(from, toIndex), Math.max(from, toIndex) + 1);
        const base = sweepBaseRef.current;
        let next: Inode[];
        if (action === 'add') {
            const have = new Set(base.map((candidate) => candidate.id));
            next = [...base, ...span.filter((candidate) => !have.has(candidate.id))];
        } else {
            const spanIds = new Set(span.map((candidate) => candidate.id));
            next = base.filter((candidate) => !spanIds.has(candidate.id));
        }
        setSelectedFiles((prev) => (prev.length === next.length && prev.every((candidate, i) => candidate.id === next[i].id) ? prev : next));
    });

    /** A file just created: selected, and scrolled to once the listing has it. */
    const revealCreated = useEventCallback((file: Inode) => {
        selectOnly(file);
        if (allFiles.some((candidate) => candidate.id === file.id)) {
            pendingRevealIdRef.current = null;
            scrollFileIntoView(file);
            return;
        }
        pendingRevealIdRef.current = file.id;
    });

    /** Files just uploaded into the shown folder: selected (several: all of them) and scrolled to. */
    const revealUploaded = useEventCallback((uploaded: Inode[]) => {
        const unique = uploaded.filter((file, index, list) => list.findIndex((candidate) => candidate.id === file.id) === index);
        if (unique.length === 0) return;
        pendingRevealIdRef.current = null;
        pendingUploadIdsRef.current = unique.map((file) => file.id);
        if (unique.length === 1) {
            selectOnly(unique[0]);
            return;
        }
        options.detachDetails?.();
        setSelectedFiles(unique);
    });

    // A created or uploaded file the listing did not have yet: shown when it arrives.
    const revealPending = useEventCallback(() => {
        const targetId = pendingRevealIdRef.current;
        const created = targetId == null ? undefined : files.find((file) => file.id === targetId);
        if (created) {
            pendingRevealIdRef.current = null;
            scrollFileIntoView(created);
        }
        const targetIds = pendingUploadIdsRef.current;
        if (!targetIds || targetIds.length === 0) return;
        const wanted = new Set(targetIds);
        const visible = files.filter((file) => wanted.has(file.id));
        if (visible.length === 0) {
            // In the folder but filtered out (the search): nothing to show.
            if (allFiles.some((file) => wanted.has(file.id))) pendingUploadIdsRef.current = null;
            return;
        }
        pendingUploadIdsRef.current = null;
        if (visible.length > 1) {
            options.detachDetails?.();
            nav.place(visible[0]);
            setSelectedFiles(visible);
        }
        scrollFileIntoView(visible[0]);
    });
    useEffect(() => {
        revealPending();
    }, [files, allFiles, revealPending]);

    /** A file is gone: out of the selection, the cursor, a pending click. */
    const forget = useEventCallback((ino: number) => {
        if (pendingClickRef.current?.fileId === ino) cancelPendingClick();
        setSelectedFiles((prev) => prev.filter((file) => file.id !== ino));
        nav.forget(ino);
    });

    /** A file was read again: the selection holds the new row, or lets go when it left the folder. */
    const follow = useEventCallback((inode: Inode, here: boolean) => {
        setSelectedFiles((prev) => (here
            ? prev.map((file) => (file.id === inode.id ? inode : file))
            : prev.filter((file) => file.id !== inode.id)));
        if (!here) nav.forget(inode.id);
    });

    const isTouchSelecting = useEventCallback(() => touchModeRef.current);

    return {
        cursorId: nav.cursorId,
        cursorFile: nav.cursorFile,
        focusFile: nav.focusFile,
        handleFileClick: nav.handleFileClick,
        handleKeyDown: nav.handleKeyDown,
        handleMouseDownCapture: nav.handleMouseDownCapture,
        touchSelectionActive,
        isTouchSelecting,
        cancelPendingClick,
        clear,
        selectOnly,
        selectSingle,
        revealCreated,
        revealUploaded,
        beginTouchSelection,
        applyTouchSweep,
        requestExitTouchMode,
        popState,
        forget,
        follow,
    };
};
