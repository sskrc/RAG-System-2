import React, { useEffect, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileOperations } from '../../hooks/useFileOperations';
import { useUserJobActions } from '../../contexts/UserJobsContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useUser } from '../UserContext';
import { useShowHidden } from '../../hooks/useShowHidden';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useEventCallback } from '../../hooks/useEventCallback';
import { useShortcutScope, useShortcuts } from '../../shortcuts';
import { goBack as historyBack, goForward as historyForward } from '../../router';
import { BREAKPOINT } from '../../theme/breakpoints';
import type { Inode } from '../../types';
import { isFolderFormatName } from './Viewers/folderFormats';

import FileList from './Components/FileList';
import FileGrid from './Components/FileGrid';
import FileContextMenu from './Components/FileContextMenu';
import ExplorerToolbar from './Components/ExplorerToolbar';
import ExplorerSearchRow from './Components/ExplorerSearchRow';
import UploadDropOverlay from './Components/UploadDropOverlay';
import TouchDragGhost from './Components/TouchDragGhost';
import MobileActionToolbar from './Components/MobileActionToolbar';
import { fileOptionId } from './Components/fileOptionId';
import { isKeyboardEditableTarget } from './utils/fileNavigator';
import { getDirectoryTokenForUrl } from './utils/explorerUrl';
import { useExplorerView } from './utils/useExplorerView';
import { useFolderNavigation, type FolderNavigateOptions } from './utils/useFolderNavigation';
import { usePageVisibility } from './utils/usePageVisibility';
import { useExplorerSelection } from './utils/useExplorerSelection';
import { useSidebarFileDetails } from './utils/useSidebarFileDetails';
import { useFullPreview } from './utils/useFullPreview';
import { useLiveInodeSync } from './utils/useLiveInodeSync';
import { useDirectoryListing, withSizes } from './utils/useDirectoryListing';
import { useExplorerUpload } from './utils/useExplorerUpload';
import { useExplorerClipboard } from './utils/useExplorerClipboard';
import { useExplorerUrlSync } from './utils/useExplorerUrlSync';
import { useExplorerDialog } from './utils/useExplorerDialog';
import { useTouchDragMove } from './utils/useTouchDragMove';
import { useTouchMultiSelect } from './utils/useTouchMultiSelect';
import { useRowSwipeActions } from './utils/useRowSwipeActions';
import { useFileDragAutoScroll } from './utils/useFileDragAutoScroll';
import type { OpenAs } from './Preview/archiveRoute';
import { preloadTextEditorWhenIdle } from './Preview/textEditorModule';
import { preparePreviewWhenIdle } from './previewPart';
import styles from './FileExplorer.module.css';
import LazyPreviewOverlay from './LazyPreviewOverlay';

const UtaformatixModal = React.lazy(() => import('./Modals/UtaformatixModal'));
const AclEditor = React.lazy(() => import('./Modals/AclEditor'));
const AiIndexModal = React.lazy(() => import('./Modals/AiIndexModal'));
const DeleteConfirmModal = React.lazy(() => import('./Modals/DeleteConfirmModal'));
const ConflictModal = React.lazy(() => import('./Modals/ConflictModal'));
const MoveToModal = React.lazy(() => import('./Modals/MoveToModal').then((module) => ({ default: module.MoveToModal })));
const RenameModal = React.lazy(() => import('./Modals/RenameModal'));
const LeftOutModal = React.lazy(() => import('./Modals/LeftOutModal'));
const ShareModal = React.lazy(() => import('./Modals/ShareModal'));
const FileDetailsSidebar = React.lazy(() => import('./FileDetailsSidebar'));
const ConversionModal = React.lazy(() => import('./Modals/ConversionModal'));
const ImageUpscaleModal = React.lazy(() => import('./Modals/ImageUpscaleModal'));
const SeparationModal = React.lazy(() => import('./Modals/SeparationModal'));

interface FileExplorerProps {
    onMenuClick?: () => void;
}

/**
 * The file explorer: one folder's listing (list or grid), the toolbar and
 * breadcrumbs, the details panel, the full-screen preview and the dialogs.
 * Each concern is its own hook — the folder and its history, the selection,
 * the preview, the URL, uploads, the clipboard, live updates, touch drags —
 * and this component wires them to each other and to the screen.
 */
const FileExplorer: React.FC<FileExplorerProps> = ({ onMenuClick }) => {
    const { t } = useTranslation();
    const isMobile = useIsMobile(BREAKPOINT.WIDE);
    const { user } = useUser();
    const [showHidden] = useShowHidden();
    const { config } = useConfig();
    const allowSharing = config?.allow_sharing !== false;
    const mediaConversionEnabled = config?.media_conversion_enabled !== false;
    const imageUpscaleEnabled = config?.image_upscale_enabled !== false;

    const navigation = useFolderNavigation(t('explorer.root'));
    const { currentIno, pathStack } = navigation;
    // The open folder and those above it, whose renaming, deletion or loss of access moves the explorer (L8).
    const shownFolders = React.useMemo(() => new Set(pathStack.map((crumb) => crumb.id).filter((id) => id > 1)), [pathStack]);
    const listing = useDirectoryListing(navigation.pending ? null : currentIno);
    // The folder or file a link named was not there (Issue #24-6): said above
    // the list until the user moves on.
    const [restoreFailure, setRestoreFailure] = useState<'dir' | 'file' | null>(null);
    if (restoreFailure !== null && currentIno !== 1) setRestoreFailure(null);
    const { files, loading } = listing;
    // The text editor's code, once the first folder is on screen: opening a
    // text file no longer waits for it (editor-open-speed-2026-12-15.md S2).
    // Not on a phone, which would download it for every visit; the preview
    // still starts it as the file opens.
    const preloadsEditor = !loading && !isMobile;
    useEffect(() => (preloadsEditor ? preloadTextEditorWhenIdle() : undefined), [preloadsEditor]);
    // The viewer around it is small, and any file needs it: on a phone too.
    useEffect(() => (loading ? undefined : preparePreviewWhenIdle()), [loading]);
    const { search, setSearch, sort, sortBy, viewMode, setViewMode, sortedFiles } = useExplorerView(files, showHidden);
    const scrollContainerRef = React.useRef<HTMLDivElement>(null);
    const fileNavigatorRef = React.useRef<HTMLDivElement>(null);
    // Only one search box is mounted at a time (toolbar on desktop, inline on
    // mobile), so a single ref is enough for Ctrl+F.
    const searchInputRef = React.useRef<HTMLInputElement>(null);
    // The rows' ids, so the key-handling container can name the one under
    // the keyboard cursor for assistive technology (aria-activedescendant).
    const fileOptionPrefix = React.useId();
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [mobileInfoOpen, setMobileInfoOpen] = useState(false);
    const [fileContextMenu, setFileContextMenu] = useState<{ file: Inode; x: number; y: number } | null>(null);
    const dialogs = useExplorerDialog();
    const page = usePageVisibility();

    const [selectedFiles, setSelectedFiles] = useState<Inode[]>([]);
    // A folder's size comes after its row (`useDirectoryListing`): a folder
    // selected before then takes it up, or the details would say 0 B.
    const [sizedFrom, setSizedFrom] = useState(files);
    if (sizedFrom !== files) {
        setSizedFrom(files);
        if (selectedFiles.some((file) => file.kind === 'Directory')) {
            const listed = new Map(files.filter((file) => file.kind === 'Directory').map((file) => [file.id, file.size]));
            const resized = withSizes(selectedFiles, listed);
            if (resized !== selectedFiles) setSelectedFiles(resized);
        }
    }
    const selectedPreviewableFile = selectedFiles.length === 1 && selectedFiles[0].kind !== 'Directory' ? selectedFiles[0] : null;
    // The grid lays its tiles out again whenever a panel beside it comes or
    // goes, so on a wide screen the details panel is the list's alone. The
    // phone's sheet covers the listing instead and opens in either view.
    const sidebarDetailsVisible = selectedFiles.length > 0 && (isMobile ? mobileInfoOpen : sidebarOpen && viewMode === 'list');
    const sidebarDetails = useSidebarFileDetails({
        aiProcessingEnabled: config?.ai_processing_enabled !== false,
        selectedFiles,
        sidebarDetailsVisible,
        pageVisible: page.visible,
    });
    const selection = useExplorerSelection({
        files: sortedFiles,
        allFiles: files,
        selectedFiles,
        setSelectedFiles,
        viewMode,
        fileNavigatorRef,
        detailsShown: sidebarDetailsVisible,
        setDetailsOpen: setSidebarOpen,
        showDetails: (file) => {
            setSidebarOpen(true);
            sidebarDetails.beginSidebarActivation(file);
        },
        detachDetails: sidebarDetails.detachSidebarDetails,
        onCleared: () => {
            setMobileInfoOpen(false);
            setFileContextMenu(null);
        },
    });

    const {
        handleCreateFile,
        handleCreateFolder,
        confirmCreateItem,
        deleteItems,
        handleDownload,
        isCreatingFolder,
        cancelCreateItem,
        createItemKind,
        newFolderName,
        setNewFolderName,
        newFolderInputRef,
        downloadLoading,
        handleBatchMove,
        handleBatchCopy,
        handleRename,
    } = useFileOperations({
        currentIno,
        setSelectedFiles,
        onCreateSuccess: selection.revealCreated,
        onNameConflict: (name, overwrite) => dialogs.open({ kind: 'nameConflict', name, overwrite }),
        onLeftOut: (left) => dialogs.open({ kind: 'leftOut', left }),
    });

    // Explorer-wide keys. The dispatcher skips this scope whenever something
    // above it claims the keyboard: an open preview, or a dialog (each holds
    // the `modal` scope through useModalLayer while it is open).
    const explorerScope = useShortcutScope('explorer');
    const preview = useFullPreview(sortedFiles);

    // The selection, the keyboard cursor and the preview let go of a file
    // that is gone, and follow one that changed (or drop it if it moved out).
    const { putUploaded, refresh: refreshInode } = useLiveInodeSync({
        currentIno,
        enabled: page.visible,
        rows: listing,
        onGone: (ino) => {
            selection.forget(ino);
            preview.forget(ino);
        },
        onChanged: (inode, here) => {
            selection.follow(inode, here);
            preview.follow(inode, here);
        },
        reload: () => listing.reload({ silent: true }),
        shown: shownFolders,
        onShownFolderChanged: () => void navigation.followShownFolder(),
    });

    const uploads = useExplorerUpload({
        currentIno: () => navigation.currentInoRef.current,
        putUploaded,
        reveal: selection.revealUploaded,
    });

    const clipboard = useExplorerClipboard({
        selection: () => selectedFiles,
        currentIno: () => currentIno,
        move: handleBatchMove,
        copy: handleBatchCopy,
        reload: () => listing.reload({ silent: true }),
        upload: uploads.upload,
        scope: explorerScope,
        refocus: () => fileNavigatorRef.current?.focus({ preventScroll: true }),
    });

    // A folder entered by hand starts with nothing selected; a URL restore
    // shows the folder and selects what the URL names itself.
    const goToFolder = useEventCallback((ino: number, name: string, options?: FolderNavigateOptions) => {
        if (navigation.navigate(ino, name, options)) selection.clear();
    });
    const goBack = useEventCallback(() => {
        if (navigation.back()) selection.clear();
    });
    const goUp = useEventCallback(() => {
        if (navigation.up()) selection.clear();
    });

    // Coming back to the page reads the folder again.
    const reloadOnResume = useEventCallback(() => listing.reload({ silent: true }));
    useEffect(() => {
        if (page.resumes > 0) reloadOnResume();
    }, [page.resumes, reloadOnResume]);

    /** The preview's arrows: the next or previous file opens as a double-click would. */
    const stepPreview = (delta: -1 | 1) => {
        const target = preview.neighbour(delta);
        if (target) openFile(target);
    };

    /** A save that went through reads the row again. */
    const previewSaved = () => {
        const saved = preview.file;
        if (saved) void refreshInode(saved.id);
    };

    const openPreview = useEventCallback((file: Inode, openAs?: OpenAs) => {
        selection.cancelPendingClick();
        setSidebarOpen(false);
        preview.open(file, { openAs });
    });

    /** Double-click, Enter: a folder opens, a file previews. While touch-selecting, a double tap is two toggles instead. */
    const openFile = useEventCallback((file: Inode) => {
        if (selection.isTouchSelecting()) return;
        selection.cancelPendingClick();
        selection.selectOnly(file);
        if (file.kind === 'Directory' && !isFolderFormatName(file.name)) {
            goToFolder(file.id, file.name, { dirToken: getDirectoryTokenForUrl(file) });
            return;
        }
        // A folder of a format (a Zarr store, a UFO font) is read as one file; the preview offers going into it.
        openPreview(file);
    });

    /** The preview of a folder that opens as a file (a Zarr store, a UFO font): leave it and go in. */
    const openPreviewedFolder = useEventCallback(() => {
        const folder = preview.file;
        if (!folder || folder.kind !== 'Directory') return;
        preview.reset();
        goToFolder(folder.id, folder.name, { dirToken: getDirectoryTokenForUrl(folder) });
    });

    useExplorerUrlSync({
        rootName: t('explorer.root'),
        navigation,
        selectedFiles,
        previewFile: preview.file,
        clearView: () => {
            preview.reset();
            selection.clear();
        },
        selectFile: selection.selectSingle,
        previewFileFromUrl: (file) => {
            selection.selectOnly(file);
            openPreview(file);
        },
        popPreview: preview.popState,
        popSelection: selection.popState,
        onRestoreFailed: setRestoreFailure,
    });

    const touchDrag = useTouchDragMove({
        files: () => sortedFiles,
        selection: () => selectedFiles,
        selecting: selection.isTouchSelecting,
        currentIno: () => navigation.currentInoRef.current,
        crumbs: () => pathStack,
        onDragStart: selection.cancelPendingClick,
        move: handleBatchMove,
        // Spring-loading opens the folder (or breadcrumb) the finger holds, as a click on it would.
        open: (target) => {
            if (target.kind === 'crumb') {
                goToFolder(target.ino, target.name);
                return;
            }
            const file = sortedFiles.find((candidate) => candidate.id === target.ino);
            if (file?.kind === 'Directory') goToFolder(file.id, file.name, { dirToken: getDirectoryTokenForUrl(file) });
        },
    });

    // iOS-style swipe-to-delete on list rows. Selection mode owns the row
    // instead (checkbox taps and drag-moves), so the two never overlap.
    const rowSwipe = useRowSwipeActions(viewMode === 'list' && !selection.touchSelectionActive);
    useTouchMultiSelect(fileNavigatorRef, scrollContainerRef, {
        isSelectionMode: selection.isTouchSelecting,
        onSweepBegin: selection.beginTouchSelection,
        onSweepOver: selection.applyTouchSweep,
        onDragStart: touchDrag.onDragStart,
        onDragMove: touchDrag.onDragMove,
        onDragEnd: touchDrag.onDragEnd,
        swipe: rowSwipe.callbacks,
    });
    // The swiped row can vanish under the panel: navigation, a refresh, or the
    // delete it just started.
    const swipedFileId = rowSwipe.state.fileId;
    const closeRowSwipe = rowSwipe.close;
    useEffect(() => {
        if (swipedFileId !== null && !files.some((file) => file.id === swipedFileId)) closeRowSwipe();
    }, [closeRowSwipe, files, swipedFileId]);
    useFileDragAutoScroll(fileNavigatorRef, scrollContainerRef);

    // The folder shown is read again when a conversion or an upscale saves
    // into storage (`useDirectoryListing` reads it when it changes).
    const { onJobSaved } = useUserJobActions();
    const reloadListing = listing.reload;
    useEffect(() => onJobSaved(() => reloadListing()), [onJobSaved, reloadListing]);

    // On a phone the listing opens scrolled past the search row (about 54px).
    useEffect(() => {
        if (isMobile && scrollContainerRef.current) scrollContainerRef.current.scrollTop = 54;
    }, [currentIno, isMobile, viewMode]);

    // The row being named scrolls into view as the create row appears.
    useEffect(() => {
        if (!isCreatingFolder) return undefined;
        const frame = window.requestAnimationFrame(() => {
            fileNavigatorRef.current?.querySelector<HTMLElement>('[data-file-create-row="true"]')?.scrollIntoView({
                block: 'nearest',
                inline: 'nearest',
                behavior: 'smooth',
            });
        });
        return () => window.cancelAnimationFrame(frame);
    }, [isCreatingFolder, viewMode]);

    const handleShare = (file: Inode) => {
        if (allowSharing) dialogs.open({ kind: 'share', file });
    };

    const openMobileDetails = (file: Inode) => {
        selection.selectSingle(file);
        setMobileInfoOpen(true);
    };

    const openMoveDialog = (targets: Inode[]) => dialogs.open({ kind: 'move', items: targets });
    /** Delete, after the confirmation. */
    const requestDelete = (targets: Inode[]) => {
        if (targets.length > 0) dialogs.open({ kind: 'delete', items: targets });
    };

    const handleFileContextMenu = useEventCallback((e: React.MouseEvent, file: Inode) => {
        // Android can synthesize contextmenu during the touch-selection gesture.
        // The touch handler marks that event as prevented, so do not turn it into
        // a mouse-style action menu.
        if (e.defaultPrevented || e.nativeEvent.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        selection.selectSingle(file);
        setFileContextMenu({ file, x: e.clientX, y: e.clientY });
    });

    // The navigator's own keys, ahead of the selection's: cut and copy, and
    // Space on a single file as the quick preview. Running in the bubble
    // phase, ahead of the dispatcher, means a `preventDefault` here is enough
    // to keep a key to ourselves.
    const handleNavigatorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.defaultPrevented || explorerScope.isBlocked()) return;
        if (isKeyboardEditableTarget(e.target)) return;
        selection.cancelPendingClick();
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
            const key = e.key.toLowerCase();
            if (key === 'c' || key === 'x') {
                e.preventDefault();
                clipboard.takeSelection(key === 'c' ? 'copy' : 'cut');
                return;
            }
        }
        if (e.code === 'Space' && selectedPreviewableFile) {
            e.preventDefault();
            openFile(selectedPreviewableFile);
            return;
        }
        // Plain Enter opens; Alt+Enter is the properties shortcut and belongs
        // to the explorer-wide listener.
        if (e.key === 'Enter' && !e.altKey) {
            const target = selection.cursorFile();
            if (!target) return;
            e.preventDefault();
            openFile(target);
            return;
        }
        if (e.key === 'Delete' && selectedFiles.length > 0) {
            e.preventDefault();
            if (e.shiftKey) void deleteItems(selectedFiles);
            else requestDelete(selectedFiles);
            return;
        }
        selection.handleKeyDown(e);
    };

    const focusSearchInput = () => {
        const input = searchInputRef.current;
        if (!input) return;
        input.focus({ preventScroll: true });
        input.select();
    };

    const openDetailsFromKeyboard = () => {
        const target = selection.cursorFile();
        if (!target) return false;
        if (isMobile) {
            openMobileDetails(target);
            return true;
        }
        // The grid has no details panel (`sidebarDetailsVisible`).
        if (viewMode === 'grid') return false;
        // Alt+Enter on a multi-selection shows the whole selection, matching the
        // way the sidebar already summarises several files at once.
        if (!selectedFiles.some((file) => file.id === target.id)) selection.selectSingle(target);
        setSidebarOpen(true);
        return true;
    };

    // Explorer-wide shortcuts. These fire even when the file grid does not hold
    // focus, so they go through the dispatcher rather than the navigator's own
    // `onKeyDown`. Scope precedence handles the "is something else open?"
    // question; the handlers only describe the action.
    useShortcuts(explorerScope, {
        'explorer.focusSearch': () => focusSearchInput(),
        // Ctrl+Shift+1..8 mirrors Explorer's eight layouts. This app has two, so
        // the icon-style half maps to the grid and the list-style half to the list.
        'explorer.viewGrid': () => setViewMode('grid'),
        'explorer.viewList': () => setViewMode('list'),
        'explorer.goUp': () => goUp(),
        'explorer.historyBack': () => historyBack(),
        'explorer.historyForward': () => historyForward(),
        'explorer.details': () => openDetailsFromKeyboard(),
        'explorer.rename': () => {
            const target = selection.cursorFile();
            if (!target) return false;
            dialogs.rename(target);
            return true;
        },
        'explorer.quickPreview': () => {
            if (!selectedPreviewableFile) return false;
            openFile(selectedPreviewableFile);
        },
    });

    // FileGrid/FileList and their rows are memoized: they only skip re-rendering
    // while every callback prop keeps a stable identity.
    const stableDropToFolder = useEventCallback((inos: number[], target: Inode) => handleBatchMove(inos, target.id));
    // A drop on empty space or a non-folder tile moves the items into the
    // folder shown. Items already in it (or the folder itself) stay.
    const stableDropToCurrent = useEventCallback((inos: number[]) => {
        const here = new Set(files.map((file) => file.id));
        const pending = inos.filter((ino) => ino !== currentIno && !here.has(ino));
        if (pending.length > 0) void handleBatchMove(pending, currentIno);
    });
    const stableConfirmCreateItem = useEventCallback(() => { void confirmCreateItem(); });
    const stableCancelCreateItem = useEventCallback(() => cancelCreateItem());
    const stableSwipeDelete = useEventCallback((file: Inode) => requestDelete([file]));
    const stableSwipeClose = useEventCallback(() => rowSwipe.close());

    const navigatorProps = {
        files: sortedFiles,
        selectedFiles,
        focusedFileId: selection.cursorId,
        optionIdPrefix: fileOptionPrefix,
        loading,
        sizesPending: listing.sizesPending,
        onFileClick: selection.handleFileClick,
        onFileDoubleClick: openFile,
        onFileContextMenu: handleFileContextMenu,
        onFileFocus: selection.focusFile,
        onDropToFolder: stableDropToFolder,
        onDropToCurrent: stableDropToCurrent,
        onUploadToFolder: uploads.uploadToFolder,
        onUploadTargetChange: uploads.setUploadTarget,
        isCreatingFolder,
        createItemKind,
        newFolderName,
        setNewFolderName,
        newFolderInputRef,
        onConfirmCreateFolder: stableConfirmCreateItem,
        onCancelCreateFolder: stableCancelCreateItem,
        isMobile,
        selectionActive: selection.touchSelectionActive,
        touchDropTargetIno: touchDrag.dropTargetIno,
    };

    const dialog = dialogs.dialog;
    const singleSelected = selectedFiles.length === 1 ? selectedFiles[0] : null;

    return (
        // Fills the shell's <main>, gutter and all, so files dropped anywhere
        // in it reach the drop zone (index.css `[data-fills-main]`).
        <div
            className={`animate-fade flex flex-col h-full ${styles.explorer}`}
            data-fills-main=""
            {...uploads.dropHandlers}
        >
            <UploadDropOverlay visible={uploads.isDragging} folderName={(uploads.uploadTarget ?? pathStack[pathStack.length - 1]).name} />

            <ExplorerToolbar
                onMenuClick={onMenuClick}
                onBack={goBack}
                canBack={pathStack.length > 1}
                pathStack={pathStack}
                onNavigate={goToFolder}
                onDropToFolder={(inos, targetIno) => handleBatchMove(inos, targetIno)}
                touchDropTargetIno={touchDrag.dropTargetIno}
                onUploadToFolder={uploads.uploadToFolder}
                onUploadTargetChange={uploads.setUploadTarget}
                onCreateFile={handleCreateFile}
                onCreateFolder={handleCreateFolder}
                search={search}
                onSearchChange={setSearch}
                searchInputRef={searchInputRef}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                fileInputRef={uploads.fileInputRef}
                folderInputRef={uploads.folderInputRef}
                onUploadFolder={uploads.uploadFolder}
                onUpload={uploads.uploadFromInput}
                isMobile={isMobile}
            />

            <div className={`main-content-area flex-1 flex overflow-hidden ${styles.contentArea}`}>
                <div
                    ref={scrollContainerRef}
                    className={`flex-1 overflow-auto flex flex-col ${styles.scrollContainer}`}
                >
                    {restoreFailure !== null && (
                        <div role="alert" className={styles.restoreNotice}>
                            <span className={styles.restoreNoticeText}>{t(restoreFailure === 'dir' ? 'explorer.folderNotFound' : 'explorer.fileNotFound')}</span>
                            <button
                                type="button"
                                className={`ui-icon-button ${styles.restoreNoticeClose}`}
                                onClick={() => setRestoreFailure(null)}
                                aria-label={t('common.close')}
                                title={t('common.close')}
                            >
                                <X size={14} aria-hidden="true" />
                            </button>
                        </div>
                    )}
                    {isMobile && (
                        <ExplorerSearchRow
                            search={search}
                            onSearchChange={setSearch}
                            searchInputRef={searchInputRef}
                            sort={sort}
                            onSort={sortBy}
                        />
                    )}
                    <div
                        ref={fileNavigatorRef}
                        tabIndex={0}
                        role="group"
                        aria-label={t('explorer.fileList')}
                        aria-activedescendant={selection.cursorId != null ? fileOptionId(fileOptionPrefix, selection.cursorId) : undefined}
                        onMouseDownCapture={selection.handleMouseDownCapture}
                        onKeyDown={handleNavigatorKeyDown}
                        className={styles.fileNavigator}
                    >
                        {viewMode === 'list' ? (
                            <FileList
                                {...navigatorProps}
                                sortConfig={sort}
                                onSort={sortBy}
                                swipe={rowSwipe.state}
                                onSwipeClose={stableSwipeClose}
                                onSwipeDelete={stableSwipeDelete}
                            />
                        ) : (
                            <FileGrid {...navigatorProps} scrollContainerRef={scrollContainerRef} />
                        )}
                    </div>
                </div>

                {/* Keyed by the view on the desktop: switching to the grid (which has
                    no details panel) drops the panel in the same commit, with no exit
                    slide. Sliding out, it held its width while the grid was laid out
                    beside it, and the grid then measured the wider area a frame late:
                    the grid, the panel leaving, a blank, then the grid again. */}
                <AnimatePresence key={isMobile ? 'mobile' : viewMode} mode="wait">
                    {sidebarDetailsVisible && (
                        <React.Suspense fallback={null}>
                            <FileDetailsSidebar
                                selectedFiles={selectedFiles}
                                setSelectedFiles={setSelectedFiles}
                                onDelete={requestDelete}
                                onDownload={handleDownload}
                                downloadLoading={downloadLoading}
                                onOpenUtaformatix={() => dialogs.open({ kind: 'utaformatix' })}
                                onOpenConversion={() => {
                                    if (mediaConversionEnabled) dialogs.open({ kind: 'conversion' });
                                }}
                                onOpenImageUpscale={() => {
                                    if (imageUpscaleEnabled) dialogs.open({ kind: 'upscale' });
                                }}
                                onOpenSeparation={() => dialogs.open({ kind: 'separation' })}
                                onOpenEmulator={(file) => openPreview(file, 'emulator')}
                                metadataLoading={sidebarDetails.metadataLoading}
                                richMetadata={sidebarDetails.richMetadata}
                                user={user}
                                onEditAcl={() => dialogs.open({ kind: 'acl' })}
                                summaryStatus={sidebarDetails.summaryStatus}
                                aiIndexReport={sidebarDetails.aiIndexReport}
                                summaryLoading={sidebarDetails.summaryLoading}
                                showAiSummary={sidebarDetails.aiSummaryEnabled}
                                onOpenAiIndex={sidebarDetails.openAiIndexModal}
                                onStartRename={dialogs.rename}
                                onMove={openMoveDialog}
                                onShare={() => handleShare(selectedFiles[0])}
                                isMobile={isMobile}
                                mobileOpen={mobileInfoOpen}
                                onCloseMobile={() => setMobileInfoOpen(false)}
                            />
                        </React.Suspense>
                    )}
                </AnimatePresence>

                <React.Suspense fallback={null}>
                    {sidebarDetails.aiIndexModal.open && (
                        <AiIndexModal
                            isOpen={sidebarDetails.aiIndexModal.open}
                            onClose={sidebarDetails.closeAiIndexModal}
                            fileName={singleSelected?.name ?? null}
                            filePath={null}
                            report={sidebarDetails.aiIndexModal.report}
                            loading={sidebarDetails.aiIndexModal.loading}
                            error={sidebarDetails.aiIndexModal.error}
                        />
                    )}
                </React.Suspense>

                {touchDrag.ghost && <TouchDragGhost ghost={touchDrag.ghost} ghostRef={touchDrag.ghostRef} />}
                {fileContextMenu && (
                    <FileContextMenu
                        file={fileContextMenu.file}
                        x={fileContextMenu.x}
                        y={fileContextMenu.y}
                        allowSharing={allowSharing}
                        showDetails={isMobile}
                        onRename={dialogs.rename}
                        onDelete={(file) => requestDelete([file])}
                        onShare={handleShare}
                        onDetails={openMobileDetails}
                        onClose={() => setFileContextMenu(null)}
                    />
                )}
                {isMobile && selectedFiles.length >= 1 && (
                    <MobileActionToolbar
                        selectedFiles={selectedFiles}
                        onRename={dialogs.rename}
                        onDownload={(targets) => handleDownload(targets)}
                        onMove={openMoveDialog}
                        onDelete={requestDelete}
                        onShare={handleShare}
                        allowSharing={allowSharing}
                        onInfo={openMobileDetails}
                        onClose={selection.requestExitTouchMode}
                    />
                )}

                {preview.file && (
                    <LazyPreviewOverlay
                        file={preview.file}
                        onClose={preview.requestClose}
                        onSaved={previewSaved}
                        openAs={preview.openAs}
                        onNext={() => stepPreview(1)}
                        onPrev={() => stepPreview(-1)}
                        hasNext={preview.neighbour(1) !== null}
                        hasPrev={preview.neighbour(-1) !== null}
                        onOpenAsFolder={preview.file.kind === 'Directory' ? openPreviewedFolder : undefined}
                    />
                )}
                <AnimatePresence>
                    {dialog?.kind === 'acl' && singleSelected && (
                        <React.Suspense fallback={null}>
                            <AclEditor
                                fileId={singleSelected.id}
                                initialAcl={singleSelected.acl}
                                ownerUid={singleSelected.owner_uid}
                                ownerGid={singleSelected.owner_gid}
                                isDir={singleSelected.kind === 'Directory'}
                                isAdmin={!!user?.is_admin}
                                onClose={dialogs.close}
                                onSave={async () => {
                                    dialogs.close();
                                    await refreshInode(singleSelected.id);
                                    setSelectedFiles([]);
                                }}
                            />
                        </React.Suspense>
                    )}
                </AnimatePresence>

                {dialogs.utaformatixMounted && (
                    <React.Suspense fallback={null}>
                        <UtaformatixModal
                            isOpen={dialog?.kind === 'utaformatix'}
                            onClose={dialogs.close}
                            fileUuid={singleSelected ? (singleSelected.file_uuid || '') : (preview.file?.file_uuid || '')}
                            filename={singleSelected ? singleSelected.name : (preview.file?.name || '')}
                        />
                    </React.Suspense>
                )}
                <React.Suspense fallback={null}>
                    {dialog?.kind === 'conversion' && mediaConversionEnabled && (
                        <ConversionModal
                            isOpen
                            onClose={dialogs.close}
                            files={selectedFiles}
                            richMetadata={singleSelected ? sidebarDetails.richMetadata : null}
                        />
                    )}
                    {dialog?.kind === 'upscale' && imageUpscaleEnabled && (
                        <ImageUpscaleModal
                            isOpen
                            onClose={dialogs.close}
                            file={singleSelected}
                        />
                    )}
                    {dialog?.kind === 'separation' && (
                        <SeparationModal isOpen onClose={dialogs.close} file={singleSelected} />
                    )}
                </React.Suspense>
                <React.Suspense fallback={null}>
                    {dialog?.kind === 'delete' && (
                        <DeleteConfirmModal
                            isOpen
                            onClose={dialogs.close}
                            onConfirm={() => {
                                dialogs.close();
                                void deleteItems(dialog.items);
                            }}
                            items={dialog.items}
                        />
                    )}
                    {dialog?.kind === 'nameConflict' && (
                        <ConflictModal
                            isOpen
                            onClose={dialogs.close}
                            onResolve={(action) => {
                                dialogs.close();
                                if (action === 'overwrite') dialog.overwrite();
                            }}
                            itemName={dialog.name}
                        />
                    )}
                    {uploads.conflict && dialog?.kind !== 'nameConflict' && (
                        <ConflictModal
                            key={uploads.conflict.id}
                            isOpen
                            onResolve={uploads.conflict.onResolve}
                            itemName={uploads.conflict.name}
                            remaining={uploads.conflict.remaining}
                        />
                    )}
                    {dialog?.kind === 'move' && (
                        <MoveToModal
                            isOpen
                            onClose={dialogs.close}
                            onMove={async (destIno) => {
                                // What was left out is its own dialog, in this one's place.
                                const left = await handleBatchMove(dialog.items.map((item) => item.id), destIno);
                                if (left.length === 0) dialogs.close();
                            }}
                        />
                    )}
                    {dialog?.kind === 'leftOut' && <LeftOutModal left={dialog.left} onClose={dialogs.close} />}
                    {dialog?.kind === 'rename' && (
                        <RenameModal
                            isOpen
                            onClose={dialogs.close}
                            initialName={dialog.name}
                            onConfirm={async (newName: string) => {
                                await handleRename(dialog.ino, newName);
                            }}
                        />
                    )}
                    {dialog?.kind === 'share' && (
                        <ShareModal
                            isOpen
                            onClose={dialogs.close}
                            file={dialog.file}
                        />
                    )}
                </React.Suspense>
            </div>
        </div>
    );
};

export default FileExplorer;
