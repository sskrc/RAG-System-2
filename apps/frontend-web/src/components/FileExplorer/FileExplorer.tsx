import React, { useState, useEffect, useRef } from 'react';
import { api, apiClient, isApiError } from '../../lib/api';
import { motion, AnimatePresence } from 'framer-motion';
import {
    UploadCloud, Search, Move
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFileOperations } from '../../hooks/useFileOperations';
import { useFileUploadGlobal, type FileWithOrWithoutPath } from '../../contexts/FileUploadContext';
import { useImageUpscale } from '../../contexts/ImageUpscaleContext';
import { useFsWatcher, type FsEvent } from '../../hooks/useFsWatcher';
import { useConversion } from '../../contexts/ConversionContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useUser } from '../UserContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { saveCollabDocument } from './Viewers/Code/collabSession';
import { copyTextToClipboard } from '../../utils/clipboard';

import FileList from './Components/FileList';
import FileGrid from './Components/FileGrid';
import FileContextMenu from './Components/FileContextMenu';

import ExplorerToolbar from './Components/ExplorerToolbar';
import MobileActionToolbar from './Components/MobileActionToolbar';
import type { AiIndexReport } from './Sidebar/aiIndexTypes';
import {
    findFileElement,
    getGridNavigationTarget as getSharedGridNavigationTarget,
    getSequentialNavigationTarget as getSharedSequentialNavigationTarget,
    isFileNavigatorEmptyTarget,
    isKeyboardEditableTarget,
} from './utils/fileNavigator';
import { useShortcutScope, useShortcuts } from '../../shortcuts';
import { useTouchMultiSelect, type TouchSweepAction, type TouchDragTarget } from './utils/useTouchMultiSelect';
import { useRowSwipeActions } from './utils/useRowSwipeActions';
import { useFileDragAutoScroll } from './utils/useFileDragAutoScroll';

import {
    isTextFile,
    isArchiveFile,
    isBinaryFile,
    isWasmFile,
    isVideoFile,
    isAudioFile,
    isImageFile,
    is3DFile,
    isGCodeFile,
    isMidiFile,
    isDicomFile,
    isOfficeFile,
    isPdfFile,
    isDrawioFile,
    isPmxFile,
    isScratchFile,
    isFontFile,
    isIpynbFile,
    isUrlFile,
    isX3dFile,
    isModelFile,
    isNetpbmFile,
    isXbmFile,
    isXpmFile,
    isPsdFile,
    isXcfFile,
    isDdsFile,
    isTgaFile,
    isEpsFile,
    isTorrentFile,
    isCadFile,
    isEpubFile,
    isGeoMapFile
} from '../../utils/fileUtils';
import type { Inode } from '../../types';
import { useEventCallback } from '../../hooks/useEventCallback';

const UtaformatixModal = React.lazy(() => import('./Modals/UtaformatixModal'));
const AclEditor = React.lazy(() => import('./Modals/AclEditor'));
const AiIndexModal = React.lazy(() => import('./Modals/AiIndexModal'));
const DeleteConfirmModal = React.lazy(() => import('./Modals/DeleteConfirmModal'));
const ConflictModal = React.lazy(() => import('./Modals/ConflictModal'));
const MoveToModal = React.lazy(() => import('./Modals/MoveToModal').then((module) => ({ default: module.MoveToModal })));
const RenameModal = React.lazy(() => import('./Modals/RenameModal'));
const ShareModal = React.lazy(() => import('./Modals/ShareModal'));
const FileDetailsSidebar = React.lazy(() => import('./FileDetailsSidebar'));
const FullPreviewOverlay = React.lazy(() => import('./FullPreviewOverlay'));
const ConversionModal = React.lazy(() => import('./Modals/ConversionModal'));
const ImageUpscaleModal = React.lazy(() => import('./Modals/ImageUpscaleModal'));

interface FileExplorerProps {
    onMenuClick?: () => void;
}

const FILE_QUERY_PARAM = 'file';
const DIR_QUERY_PARAM = 'dir';
const PREVIEW_QUERY_PARAM = 'preview';
const SINGLE_CLICK_ACTIVATION_DELAY_MS = 300;
const EXPLORER_UI_HISTORY_KEY = '__ragExplorerUi';
const EXPLORER_FOLDER_HISTORY_KEY = '__ragExplorerFolder';

type ExplorerUiHistoryKind = 'preview' | 'selection';

interface ExplorerUiHistoryEntry {
    kind: ExplorerUiHistoryKind;
    id: string;
    routeKey: string;
}

interface ExplorerFolderHistoryEntry {
    ino: number;
}

interface FolderNavigateOptions {
    dirToken?: string | null;
    history?: 'push' | 'none';
}

let explorerUiHistorySequence = 0;

const getExplorerRouteKey = (url = new URL(window.location.href)) => (
    `${url.pathname}|${url.searchParams.get(DIR_QUERY_PARAM) ?? ''}`
);

const getExplorerUiHistoryEntry = (): ExplorerUiHistoryEntry | null => {
    const state = window.history.state;
    if (!state || typeof state !== 'object') return null;
    const candidate = (state as Record<string, unknown>)[EXPLORER_UI_HISTORY_KEY];
    if (!candidate || typeof candidate !== 'object') return null;

    const entry = candidate as Partial<ExplorerUiHistoryEntry>;
    if (
        (entry.kind !== 'preview' && entry.kind !== 'selection')
        || typeof entry.id !== 'string'
        || typeof entry.routeKey !== 'string'
    ) {
        return null;
    }
    return entry as ExplorerUiHistoryEntry;
};

const pushExplorerUiHistoryEntry = (
    kind: ExplorerUiHistoryKind,
    url = new URL(window.location.href),
): ExplorerUiHistoryEntry => {
    const entry = {
        kind,
        id: `${kind}-${Date.now()}-${++explorerUiHistorySequence}`,
        routeKey: getExplorerRouteKey(url),
    };
    const currentState = window.history.state;
    const nextState = currentState && typeof currentState === 'object'
        ? { ...currentState, [EXPLORER_UI_HISTORY_KEY]: entry }
        : { [EXPLORER_UI_HISTORY_KEY]: entry };
    window.history.pushState(nextState, '', `${url.pathname}${url.search}${url.hash}`);
    return entry;
};

const removeExplorerUiHistoryMarker = () => {
    const currentState = window.history.state;
    if (!currentState || typeof currentState !== 'object') return;
    const nextState = { ...currentState } as Record<string, unknown>;
    delete nextState[EXPLORER_UI_HISTORY_KEY];
    window.history.replaceState(
        nextState,
        '',
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
};

const getExplorerFolderHistoryEntry = (): ExplorerFolderHistoryEntry | null => {
    const state = window.history.state;
    if (!state || typeof state !== 'object') return null;
    const candidate = (state as Record<string, unknown>)[EXPLORER_FOLDER_HISTORY_KEY];
    if (!candidate || typeof candidate !== 'object') return null;

    const ino = (candidate as Partial<ExplorerFolderHistoryEntry>).ino;
    return typeof ino === 'number' && Number.isFinite(ino) ? { ino } : null;
};

const getFolderHistoryState = (ino: number) => {
    const currentState = window.history.state;
    const nextState = currentState && typeof currentState === 'object'
        ? { ...currentState }
        : {};
    delete (nextState as Record<string, unknown>)[EXPLORER_UI_HISTORY_KEY];
    return {
        ...nextState,
        [EXPLORER_FOLDER_HISTORY_KEY]: { ino },
    };
};

const getDirectoryUrl = (
    dirToken: string | null,
    source = new URL(window.location.href),
) => {
    const url = new URL(source);
    url.searchParams.delete(FILE_QUERY_PARAM);
    url.searchParams.delete(PREVIEW_QUERY_PARAM);
    if (dirToken) {
        url.searchParams.set(DIR_QUERY_PARAM, dirToken);
    } else {
        url.searchParams.delete(DIR_QUERY_PARAM);
    }
    return url;
};

const setHistoryUrl = (
    method: 'pushState' | 'replaceState',
    state: unknown,
    url: URL,
) => {
    window.history[method](state, '', `${url.pathname}${url.search}${url.hash}`);
};

const seedInitialFolderHistory = (
    path: { id: number; name: string }[],
    finalUrl: URL,
) => {
    const finalFolder = path[path.length - 1];
    if (!finalFolder || finalFolder.id <= 1 || getExplorerFolderHistoryEntry()?.ino === finalFolder.id) {
        return;
    }

    path.forEach((folder, index) => {
        const isFinal = index === path.length - 1;
        const url = isFinal
            ? new URL(finalUrl)
            : getDirectoryUrl(folder.id <= 1 ? null : String(folder.id), finalUrl);
        setHistoryUrl(
            index === 0 ? 'replaceState' : 'pushState',
            getFolderHistoryState(folder.id),
            url,
        );
    });
};

const getQueryParamFromUrl = (param: string) => new URLSearchParams(window.location.search).get(param);

const setQueryParamInUrl = (param: string, value: string | null) => {
    const url = new URL(window.location.href);
    if (value) {
        url.searchParams.set(param, value);
    } else {
        url.searchParams.delete(param);
    }

    const next = `${url.pathname}${url.search}${url.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) {
        window.history.replaceState(window.history.state, '', next);
    }
};

const getFileUuidFromUrl = () => getQueryParamFromUrl(FILE_QUERY_PARAM);
const getDirTokenFromUrl = () => getQueryParamFromUrl(DIR_QUERY_PARAM);
const getPreviewOpenFromUrl = () => {
    const value = getQueryParamFromUrl(PREVIEW_QUERY_PARAM)?.toLowerCase();
    return value === '1' || value === 'true' || value === 'full';
};

const setFileUuidInUrl = (fileUuid: string | null) => {
    setQueryParamInUrl(FILE_QUERY_PARAM, fileUuid);
};

const setDirTokenInUrl = (dirToken: string | null) => {
    setQueryParamInUrl(DIR_QUERY_PARAM, dirToken);
};

const setPreviewOpenInUrl = (isOpen: boolean) => {
    setQueryParamInUrl(PREVIEW_QUERY_PARAM, isOpen ? '1' : null);
};

const isNumericToken = (value: string) => /^\d+$/.test(value);

const resolveInodeFromToken = async (token: string): Promise<Inode> => {
    try {
        const resp = await apiClient.get(api.fs(`metadata/uuid/${encodeURIComponent(token)}`));
        return resp.data as Inode;
    } catch (uuidErr) {
        if (!isNumericToken(token)) {
            throw uuidErr;
        }

        const resp = await apiClient.get(api.fs(`metadata/${token}`));
        return resp.data as Inode;
    }
};

const getDirectoryTokenForUrl = (inode: Pick<Inode, 'file_uuid'>) => inode.file_uuid?.trim() || null;

const AI_INDEX_PLACEHOLDER_SUMMARIES = new Set([
    'No summary available for this file.',
    'このファイルの要約はまだありません。',
    'No index data available yet.',
]);

const normalizeAiIndexReport = (rawData: unknown): AiIndexReport => {
    const data = (typeof rawData === 'string'
        ? { summary: rawData, units: [] }
        : (rawData || {})) as Partial<AiIndexReport> & Record<string, unknown>;

    return {
        ...data,
        summary: typeof data.summary === 'string' ? data.summary : '',
        units: Array.isArray(data.units) ? data.units : [],
    } as AiIndexReport;
};

type FileClipboardMode = 'copy' | 'cut';

interface FileClipboardState {
    mode: FileClipboardMode;
    items: Inode[];
}

interface FileSystemHandleLike {
    kind: 'file' | 'directory';
    name: string;
    getFile: () => Promise<File>;
    values: () => AsyncIterable<FileSystemHandleLike>;
}

const scanDirectoryHandle = async (
    dir: FileSystemHandleLike,
    path: string,
    out: { file: File; path?: string }[]
) => {
    for await (const child of dir.values()) {
        if (child.kind === 'file') {
            const file = await child.getFile().catch(() => null);
            if (file) out.push({ file, path: path + file.name });
        } else {
            await scanDirectoryHandle(child, `${path}${child.name}/`, out);
        }
    }
};

// Collects uploadable entries from a paste. Directories only come through
// getAsFileSystemHandle() (Chromium, secure context) — getAsFile() yields null
// for them. Handles/files must be grabbed synchronously inside the paste event,
// before any await, because the DataTransferItems are neutered afterwards.
const collectClipboardUploads = (clipboardData: DataTransfer | null) => {
    if (!clipboardData) return null;

    const fileItems = Array.from(clipboardData.items || []).filter(item => item.kind === 'file');
    if (fileItems.length === 0) return null;

    const captured = fileItems.map(item => ({
        file: item.getAsFile(),
        handlePromise: 'getAsFileSystemHandle' in item
            ? (item as DataTransferItem & { getAsFileSystemHandle: () => Promise<FileSystemHandleLike | null> })
                .getAsFileSystemHandle().catch(() => null)
            : null,
    }));

    return (async () => {
        const uploads: { file: File; path?: string }[] = [];
        for (const { file, handlePromise } of captured) {
            const handle = handlePromise ? await handlePromise : null;
            if (handle?.kind === 'directory') {
                await scanDirectoryHandle(handle, `${handle.name}/`, uploads);
            } else if (file) {
                uploads.push({ file });
            } else if (handle?.kind === 'file') {
                const handleFile = await handle.getFile().catch(() => null);
                if (handleFile) uploads.push({ file: handleFile });
            }
        }
        return uploads;
    })();
};

// FileExplorer component
const FileExplorer: React.FC<FileExplorerProps> = ({ onMenuClick }) => {
    const { t } = useTranslation();
    const [currentIno, setCurrentIno] = useState<number>(1);
    const [pathStack, setPathStack] = useState<{ id: number, name: string }[]>([{ id: 1, name: t('explorer.root') }]);
    const [files, setFiles] = useState<Inode[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [selectedFiles, setSelectedFiles] = useState<Inode[]>([]);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [fileClipboard, setFileClipboard] = useState<FileClipboardState | null>(null);
    const [sidebarMediaPlaying, setSidebarMediaPlaying] = useState(false);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [fullPreviewFile, setFullPreviewFile] = useState<Inode | null>(null);
    const [editContent, setEditContent] = useState("");
    const [saveLoading, setSaveLoading] = useState(false);
    const [sortConfig, setSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' }>({ key: 'name', direction: 'asc' });
    const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
    const isMobile = useIsMobile(1024);
    const [aiIndexReport, setAiIndexReport] = useState<AiIndexReport | null>(null);
    const [summaryLoading, setSummaryLoading] = useState(false);
    const [summaryStatus, setSummaryStatus] = useState<'none' | 'queued' | 'indexing' | 'completed' | 'error'>('none');
    const [aiServiceAvailable, setAiServiceAvailable] = useState(true);
    const [aiSummaryFetchStopped, setAiSummaryFetchStopped] = useState(false);
    const [aiIndexModalOpen, setAiIndexModalOpen] = useState(false);
    const [aiIndexModalReport, setAiIndexModalReport] = useState<AiIndexReport | null>(null);
    const [aiIndexModalLoading, setAiIndexModalLoading] = useState(false);
    const [aiIndexModalError, setAiIndexModalError] = useState<string | null>(null);
    const [aiIndexModalFileUuid, setAiIndexModalFileUuid] = useState<string | null>(null);
    // downloadLoading managed by useFileOperations
    const [midiOptionsOpen, setMidiOptionsOpen] = useState(false);
    const [splitLoading, setSplitLoading] = useState(false);
    const [isPageVisible, setIsPageVisible] = useState(() => (
        typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
    ));
    const midiMenuRef = useRef<HTMLDivElement>(null);
    const mediaHandoffTimeRef = useRef(0);
    const sidebarAudioRef = useRef<HTMLAudioElement>(null);
    const sidebarVideoRef = useRef<HTMLVideoElement>(null);
    const scrollContainerRef = React.useRef<HTMLDivElement>(null);
    const fileNavigatorRef = React.useRef<HTMLDivElement>(null);
    // Only one search box is mounted at a time (toolbar on desktop, inline on
    // mobile), so a single ref is enough for Ctrl+F.
    const searchInputRef = React.useRef<HTMLInputElement>(null);
    const selectionAnchorIdRef = React.useRef<number | null>(null);
    // Touch (long-press) selection mode: while active, plain taps toggle
    // membership like ctrl-click does on desktop. Ref-only — every consumer
    // reads it inside event handlers, and visible feedback already comes from
    // tile highlights plus the mobile action toolbar.
    const touchSelectionModeRef = React.useRef(false);
    const selectionHistoryEntryRef = React.useRef<ExplorerUiHistoryEntry | null>(null);
    const previewHistoryEntryRef = React.useRef<ExplorerUiHistoryEntry | null>(null);
    const skipNextExplorerUrlRestoreRef = React.useRef(false);
    const selectedFilesRef = React.useRef<Inode[]>([]);
    const sortedFilesRef = React.useRef<Inode[]>([]);
    // A sweep is an anchor-based range: the selection is recomputed from the
    // pre-sweep selection plus/minus the span between the long-pressed tile
    // and the finger, so backtracking un-applies tiles the finger left.
    const touchSweepBaseRef = React.useRef<Inode[]>([]);
    const touchSweepAnchorIdRef = React.useRef<number | null>(null);
    // touchSelectionActive mirrors touchSelectionModeRef for rendering: it
    // shows the per-tile checkboxes that selection gestures are scoped to.
    const [touchSelectionActive, setTouchSelectionActive] = useState(false);
    const [touchDragGhost, setTouchDragGhost] = useState<{ count: number; label: string; x: number; y: number } | null>(null);
    const [touchDropTargetIno, setTouchDropTargetIno] = useState<number | null>(null);
    const touchDragPayloadRef = React.useRef<Inode[]>([]);
    const touchDragGhostRef = React.useRef<HTMLDivElement>(null);
    const touchDropTargetRef = React.useRef<{ ino: number; kind: 'tile' | 'crumb'; name: string } | null>(null);
    const touchSpringTimerRef = React.useRef<number | null>(null);
    const touchDragPosRef = React.useRef({ x: 0, y: 0 });
    // Set when spring-loading navigates mid-drag: the drag stays dormant (no
    // tile targets) until the finger moves away from where it was holding, so
    // releasing right after entering a folder drops into that folder instead
    // of whatever tile happens to sit under the finger in the new listing.
    const touchDragHoldRef = React.useRef<{ x: number; y: number } | null>(null);
    const pathStackRef = React.useRef<{ id: number, name: string }[]>([]);
    const touchDragNavigateRef = React.useRef<(target: { ino: number; kind: 'tile' | 'crumb'; name: string }) => void>(() => {});
    const pendingRevealSelectionIdRef = React.useRef<number | null>(null);
    const pendingUploadRevealIdsRef = React.useRef<number[] | null>(null);
    const [keyboardFocusFileId, setKeyboardFocusFileId] = useState<number | null>(null);
    const [midiHandoff, setMidiHandoff] = useState<{ tick: number, isPlaying: boolean }>({ tick: 0, isPlaying: false });
    const [forceEmulatorActive, setForceEmulatorActive] = useState(false);
    const [mobileInfoOpen, setMobileInfoOpen] = useState(false);
    const [archiveEntries, setArchiveEntries] = useState<any[]>([]);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const folderInputRef = useRef<HTMLInputElement>(null);
    const sidebarSelectedFile = selectedFiles.length === 1 ? selectedFiles[0] : null;
    const selectedPreviewableFile = selectedFiles.length === 1 && selectedFiles[0].kind !== 'Directory'
        ? selectedFiles[0]
        : null;
    const sidebarHasSelection = selectedFiles.length > 0;
    const sidebarDetailsVisible = Boolean(sidebarHasSelection && (!isMobile ? sidebarOpen : mobileInfoOpen));
    const sidebarDetailsKey = sidebarSelectedFile
        ? `${sidebarSelectedFile.id}:${sidebarSelectedFile.file_uuid ?? ''}:${sidebarSelectedFile.kind}:${sidebarSelectedFile.name}`
        : null;
    const { user, showHidden } = useUser();
    const { config } = useConfig();
    const allowSharing = config?.allow_sharing !== false;
    const mediaConversionEnabled = config?.media_conversion_enabled !== false;
    const imageUpscaleEnabled = config?.image_upscale_enabled !== false;
    const aiSummaryEnabled = config?.ai_processing_enabled !== false && aiServiceAvailable && !aiSummaryFetchStopped;
    const [aclDialogOpen, setAclDialogOpen] = useState(false);
    const [utaformatixModalOpen, setUtaformatixModalOpen] = useState(false);
    const [utaformatixModalMounted, setUtaformatixModalMounted] = useState(false);
    const [conversionModalOpen, setConversionModalOpen] = useState(false);
    const [imageUpscaleModalOpen, setImageUpscaleModalOpen] = useState(false);
    const [richMetadata, setRichMetadata] = useState<any>(null);
    const [metadataLoading, setMetadataLoading] = useState(false);
    const [isDragging, setIsDragging] = useState(false);
    const [shareModalOpen, setShareModalOpen] = useState(false);
    const [shareTarget, setShareTarget] = useState<Inode | null>(null);
    const [fileContextMenu, setFileContextMenu] = useState<{ file: Inode; x: number; y: number } | null>(null);
    const aiIndexCacheRef = useRef<Map<string, AiIndexReport>>(new Map());
    const richMetadataCacheRef = useRef<Map<string, any>>(new Map());
    const isUrlRestoreInProgressRef = useRef(false);
    const hasUrlStateHydratedRef = useRef(false);
    const preserveSelectionForInoRef = useRef<number | null>(null);
    const currentInoRef = useRef(1);
    const recentlyUploadedInosRef = useRef<Set<number>>(new Set());
    const pendingSingleClickTimerRef = useRef<number | null>(null);
    const pendingSingleClickFileIdRef = useRef<number | null>(null);
    const activateSingleFileSidebarRef = useRef<(file: Inode) => void>(() => {});
    // Only the sidebar activation that survived the double-click window may
    // publish API results; quick selection changes can leave older requests alive.
    const activeSidebarDetailsUuidRef = useRef<string | null>(null);
    const sidebarDetailsLoadedKeyRef = useRef<string | null>(null);
    const handleDoubleClickRef = useRef<(file: Inode) => void>(() => {});
    const resumeRefreshFrameRef = useRef<number | null>(null);

    // Rename/Move states
    const [renamingIno, setRenamingIno] = useState<number | null>(null);
    const [editName, setEditName] = useState("");

    useEffect(() => {
        if (!mediaConversionEnabled) {
            setConversionModalOpen(false);
        }
        if (!imageUpscaleEnabled) {
            setImageUpscaleModalOpen(false);
        }
    }, [mediaConversionEnabled, imageUpscaleEnabled]);

    const cancelPendingSingleClick = React.useCallback(() => {
        if (pendingSingleClickTimerRef.current !== null) {
            window.clearTimeout(pendingSingleClickTimerRef.current);
            pendingSingleClickTimerRef.current = null;
        }
        pendingSingleClickFileIdRef.current = null;
    }, []);

    const clearSelection = React.useCallback(() => {
        cancelPendingSingleClick();
        pendingRevealSelectionIdRef.current = null;
        pendingUploadRevealIdsRef.current = null;
        setSelectedFiles([]);
        activeSidebarDetailsUuidRef.current = null;
        selectionAnchorIdRef.current = null;
        setKeyboardFocusFileId(null);
        setMobileInfoOpen(false);
        setSidebarOpen(false);
        setFileContextMenu(null);
    }, [cancelPendingSingleClick]);

    const exitTouchSelectionState = React.useCallback(() => {
        touchSelectionModeRef.current = false;
        setTouchSelectionActive(false);
        clearSelection();
    }, [clearSelection]);

    const requestExitTouchSelection = React.useCallback(() => {
        const historyEntry = selectionHistoryEntryRef.current;
        const currentEntry = getExplorerUiHistoryEntry();
        if (historyEntry && currentEntry?.id === historyEntry.id) {
            window.history.back();
            return;
        }

        selectionHistoryEntryRef.current = null;
        exitTouchSelectionState();
    }, [exitTouchSelectionState]);

    const resetFullPreviewState = React.useCallback(() => {
        setSidebarMediaPlaying(false);
        setMidiHandoff({ tick: 0, isPlaying: false });
        setFullPreviewFile(null);
        setForceEmulatorActive(false);
        mediaHandoffTimeRef.current = 0;
    }, []);

    const requestCloseFullPreview = React.useCallback(() => {
        const historyEntry = previewHistoryEntryRef.current;
        const currentEntry = getExplorerUiHistoryEntry();
        if (historyEntry && currentEntry?.id === historyEntry.id) {
            window.history.back();
            return;
        }

        previewHistoryEntryRef.current = null;
        resetFullPreviewState();
    }, [resetFullPreviewState]);

    useEffect(() => {
        const initialEntry = getExplorerUiHistoryEntry();
        if (initialEntry?.kind === 'preview' && getPreviewOpenFromUrl()) {
            previewHistoryEntryRef.current = initialEntry;
        }

        const handleUiHistoryPop = () => {
            const currentEntry = getExplorerUiHistoryEntry();
            const previewEntry = previewHistoryEntryRef.current;
            const previewEntryIsCurrent = currentEntry?.id === previewEntry?.id && getPreviewOpenFromUrl();
            if (previewEntry && !previewEntryIsCurrent) {
                previewHistoryEntryRef.current = null;
                if (getExplorerRouteKey() === previewEntry.routeKey) {
                    skipNextExplorerUrlRestoreRef.current = true;
                }
                resetFullPreviewState();
                return;
            }

            if (currentEntry?.kind === 'preview' && getPreviewOpenFromUrl()) {
                previewHistoryEntryRef.current = currentEntry;
                return;
            }

            const selectionEntry = selectionHistoryEntryRef.current;
            const selectionEntryIsCurrent = currentEntry?.id === selectionEntry?.id
                && getExplorerRouteKey() === selectionEntry?.routeKey;
            if (selectionEntry && !selectionEntryIsCurrent) {
                selectionHistoryEntryRef.current = null;
                if (getExplorerRouteKey() === selectionEntry.routeKey) {
                    skipNextExplorerUrlRestoreRef.current = true;
                }
                exitTouchSelectionState();
            }
        };

        window.addEventListener('popstate', handleUiHistoryPop);
        return () => window.removeEventListener('popstate', handleUiHistoryPop);
    }, [exitTouchSelectionState, resetFullPreviewState]);

    useEffect(() => {
        selectedFilesRef.current = selectedFiles;
        if (selectedFiles.length === 0) {
            const wasInSelectionMode = touchSelectionModeRef.current;
            touchSelectionModeRef.current = false;
            setTouchSelectionActive(false);

            const historyEntry = selectionHistoryEntryRef.current;
            const currentEntry = getExplorerUiHistoryEntry();
            if (wasInSelectionMode && historyEntry && currentEntry?.id === historyEntry.id) {
                if (getExplorerRouteKey() === historyEntry.routeKey) {
                    window.history.back();
                } else {
                    selectionHistoryEntryRef.current = null;
                    removeExplorerUiHistoryMarker();
                }
            } else if (historyEntry && currentEntry?.id !== historyEntry.id) {
                selectionHistoryEntryRef.current = null;
            }
        }
    }, [selectedFiles]);

    const beginTouchSelection = React.useCallback((fileId: number): TouchSweepAction | null => {
        const file = sortedFilesRef.current.find(f => f.id === fileId);
        if (!file) return null;

        cancelPendingSingleClick();
        const wasSelected = selectedFilesRef.current.some(f => f.id === fileId);
        const wasInMode = touchSelectionModeRef.current;
        if (!wasInMode) {
            selectionHistoryEntryRef.current = pushExplorerUiHistoryEntry('selection');
        }
        touchSelectionModeRef.current = true;
        setTouchSelectionActive(true);
        touchSweepBaseRef.current = selectedFilesRef.current;
        touchSweepAnchorIdRef.current = fileId;

        if (wasSelected && wasInMode) {
            // Long-press on an already-selected tile while selecting: the
            // follow-up sweep removes items instead of adding them.
            setSelectedFiles(prev => prev.filter(f => f.id !== fileId));
            return 'remove';
        }
        if (!wasSelected) {
            activeSidebarDetailsUuidRef.current = null;
            setKeyboardFocusFileId(file.id);
            if (selectionAnchorIdRef.current == null) {
                selectionAnchorIdRef.current = file.id;
            }
            setSelectedFiles(prev => (prev.some(f => f.id === fileId) ? prev : [...prev, file]));
        }
        // Entering selection mode on an already-selected tile keeps it selected.
        return 'add';
    }, [cancelPendingSingleClick]);

    const applyTouchSweep = React.useCallback((fileId: number, action: TouchSweepAction) => {
        const list = sortedFilesRef.current;
        const toIndex = list.findIndex(f => f.id === fileId);
        if (toIndex === -1) return;

        // The affected span is always anchor..finger, recomputed against the
        // pre-sweep selection: sweeping 5→9 then back to 3 reverts 6–9 to
        // their previous state and applies the action to 3–5 instead.
        const anchorIndex = (() => {
            const anchorId = touchSweepAnchorIdRef.current;
            if (anchorId == null) return toIndex;
            const index = list.findIndex(f => f.id === anchorId);
            return index === -1 ? toIndex : index;
        })();

        const [lo, hi] = anchorIndex <= toIndex ? [anchorIndex, toIndex] : [toIndex, anchorIndex];
        const range = list.slice(lo, hi + 1);
        const base = touchSweepBaseRef.current;
        let next: Inode[];
        if (action === 'add') {
            const have = new Set(base.map(f => f.id));
            next = [...base, ...range.filter(f => !have.has(f.id))];
        } else {
            const rangeIds = new Set(range.map(f => f.id));
            next = base.filter(f => !rangeIds.has(f.id));
        }
        setSelectedFiles(prev => {
            if (prev.length === next.length && prev.every((f, i) => f.id === next[i].id)) {
                return prev;
            }
            return next;
        });
    }, []);

    const scrollFileIntoView = React.useCallback((file: Inode) => {
        window.requestAnimationFrame(() => {
            findFileElement(fileNavigatorRef.current, file)?.scrollIntoView({
                block: 'center',
                inline: 'nearest',
                behavior: 'smooth',
            });
        });
    }, [fileNavigatorRef]);

    const selectFileOnly = React.useCallback((file: Inode) => {
        activeSidebarDetailsUuidRef.current = null;
        pendingRevealSelectionIdRef.current = null;
        selectionAnchorIdRef.current = file.id;
        setKeyboardFocusFileId(file.id);
        setSelectedFiles([file]);
    }, [setKeyboardFocusFileId, setSelectedFiles]);

    const selectUploadedFiles = React.useCallback((uploadedFiles: Inode[]) => {
        const uniqueUploadedFiles = uploadedFiles.filter((file, index, array) => (
            array.findIndex(candidate => candidate.id === file.id) === index
        ));

        if (uniqueUploadedFiles.length === 0) return;

        pendingRevealSelectionIdRef.current = null;
        pendingUploadRevealIdsRef.current = uniqueUploadedFiles.map(file => file.id);

        if (uniqueUploadedFiles.length === 1) {
            selectFileOnly(uniqueUploadedFiles[0]);
            return;
        }

        activeSidebarDetailsUuidRef.current = null;
        setSelectedFiles(uniqueUploadedFiles);
    }, [selectFileOnly, setSelectedFiles]);

    const revealCreatedFile = React.useCallback((file: Inode) => {
        selectFileOnly(file);

        if (files.some((currentFile) => currentFile.id === file.id)) {
            pendingRevealSelectionIdRef.current = null;
            scrollFileIntoView(file);
            return;
        }

        pendingRevealSelectionIdRef.current = file.id;
    }, [files, scrollFileIntoView, selectFileOnly]);

    // Hooks
    const {
        fetchFiles,
        handleCreateFile,
        handleCreateFolder,
        confirmCreateItem,
        handleDelete,
        confirmDelete,
        deleteImmediately,
        handleDownload,
        isCreatingFolder,
        setIsCreatingFolder,
        createItemKind,
        newFolderName,
        setNewFolderName,
        newFolderInputRef,
        itemsToDelete,
        deleteConfirmOpen,
        setDeleteConfirmOpen,
        downloadLoading,
        conflictInfo: opsConflict,
        setConflictInfo: setOpsConflict,
        moveToModalOpen,
        setMoveToModalOpen,
        itemsToMove,
        setItemsToMove,
        handleBatchMove,
        handleBatchCopy,
        handleRename
    } = useFileOperations({
        currentIno,
        setFiles,
        setLoading,
        setSelectedFiles,
        onCreateSuccess: revealCreatedFile
    });

    // Explorer-wide keys. The dispatcher skips this scope whenever something
    // above it -- an open preview, one of the modals below -- claims the
    // keyboard, which is what the hand-written `if (fullPreviewFile) return;`
    // guards used to do in every listener.
    const explorerScope = useShortcutScope('explorer');
    // An open modal owns the keyboard. It handles Escape itself, so this scope
    // registers no bindings -- being exclusive is the whole point.
    useShortcutScope('modal', {
        enabled: renamingIno !== null || deleteConfirmOpen || moveToModalOpen,
        exclusive: true,
    });

    const {
        handleUpload,
        conflictInfo: uploadConflict,
        setConflictInfo: setUploadConflict
    } = useFileUploadGlobal();

    useEffect(() => {
        pathStackRef.current = pathStack;
    }, [pathStack]);

    const clearTouchSpringTimer = React.useCallback(() => {
        if (touchSpringTimerRef.current !== null) {
            window.clearTimeout(touchSpringTimerRef.current);
            touchSpringTimerRef.current = null;
        }
    }, []);

    const resolveTouchDropTarget = React.useCallback((target: TouchDragTarget) => {
        const payloadIds = new Set(touchDragPayloadRef.current.map(f => f.id));
        if (target.fileId != null && !payloadIds.has(target.fileId)) {
            const file = sortedFilesRef.current.find(f => f.id === target.fileId);
            if (file && file.kind === 'Directory') {
                return { ino: file.id, kind: 'tile' as const, name: file.name };
            }
        }
        if (target.dropIno != null
            && !payloadIds.has(target.dropIno)
            && target.dropIno !== currentInoRef.current) {
            const crumb = pathStackRef.current.find(p => p.id === target.dropIno);
            if (crumb) return { ino: crumb.id, kind: 'crumb' as const, name: crumb.name };
        }
        return null;
    }, []);

    const beginTouchDrag = React.useCallback((fileId: number, x: number, y: number): boolean => {
        const file = sortedFilesRef.current.find(f => f.id === fileId);
        if (!file) return false;
        cancelPendingSingleClick();
        const selected = selectedFilesRef.current;
        const payload = touchSelectionModeRef.current && selected.length > 0
            ? (selected.some(f => f.id === fileId) ? selected : [...selected, file])
            : [file];
        touchDragPayloadRef.current = payload;
        touchDropTargetRef.current = null;
        setTouchDropTargetIno(null);
        setTouchDragGhost({ count: payload.length, label: payload[0]?.name ?? '', x, y });
        return true;
    }, [cancelPendingSingleClick]);

    const moveTouchDrag = React.useCallback((x: number, y: number, target: TouchDragTarget) => {
        touchDragPosRef.current = { x, y };
        const ghost = touchDragGhostRef.current;
        if (ghost) ghost.style.transform = `translate(${x}px, ${y}px)`;

        const hold = touchDragHoldRef.current;
        if (hold) {
            if (Math.hypot(x - hold.x, y - hold.y) < 16) return;
            touchDragHoldRef.current = null;
        }

        const next = resolveTouchDropTarget(target);
        const prev = touchDropTargetRef.current;
        if ((prev?.ino ?? null) === (next?.ino ?? null)) return;
        touchDropTargetRef.current = next;
        setTouchDropTargetIno(next?.ino ?? null);
        clearTouchSpringTimer();
        if (next) {
            // Spring-loading: keep hovering a folder (or breadcrumb) to open
            // it, so the drag can continue into other directories.
            touchSpringTimerRef.current = window.setTimeout(() => {
                touchSpringTimerRef.current = null;
                touchDropTargetRef.current = null;
                setTouchDropTargetIno(null);
                touchDragHoldRef.current = { ...touchDragPosRef.current };
                touchDragNavigateRef.current(next);
            }, 600);
        }
    }, [clearTouchSpringTimer, resolveTouchDropTarget]);

    const endTouchDrag = React.useCallback((target: TouchDragTarget, cancelled: boolean) => {
        clearTouchSpringTimer();
        const payload = touchDragPayloadRef.current;
        const dormant = touchDragHoldRef.current !== null;
        touchDragHoldRef.current = null;
        touchDragPayloadRef.current = [];
        touchDropTargetRef.current = null;
        setTouchDragGhost(null);
        setTouchDropTargetIno(null);
        if (cancelled || payload.length === 0) return;

        // Explicit target under the finger, or fall back to the directory
        // currently shown — releasing after spring-loading into a folder
        // drops the items there. Same-parent drops are a no-op (cancel).
        let dropIno: number | null = null;
        const explicit = dormant ? null : resolveTouchDropTarget(target);
        if (explicit) {
            dropIno = explicit.ino;
        } else {
            const current = currentInoRef.current;
            const movable = payload.some(f => f.parent_id !== current) && !payload.some(f => f.id === current);
            if (movable) dropIno = current;
        }
        if (dropIno == null) return;
        navigator.vibrate?.(30);
        void handleBatchMove(
            payload.map(f => f.id).filter(id => id !== dropIno),
            dropIno,
        );
    }, [clearTouchSpringTimer, handleBatchMove, resolveTouchDropTarget]);

    // Desktop DnD counterpart of the touch fallback: a drop on empty space or
    // a non-folder tile moves the items into the directory being viewed.
    // Items already in this directory (or the directory itself) are a no-op.
    const handleDropToCurrent = (inos: number[]) => {
        const pending = inos.filter(ino => ino !== currentIno && !files.some(f => f.id === ino));
        if (pending.length > 0) void handleBatchMove(pending, currentIno);
    };

    useEffect(() => clearTouchSpringTimer, [clearTouchSpringTimer]);

    // iOS-style swipe-to-delete on list rows. Selection mode owns the row
    // instead (checkbox taps and drag-moves), so the two never overlap.
    const rowSwipe = useRowSwipeActions(viewMode === 'list' && !touchSelectionActive);

    useTouchMultiSelect(fileNavigatorRef, scrollContainerRef, {
        isSelectionMode: () => touchSelectionModeRef.current,
        onSweepBegin: beginTouchSelection,
        onSweepOver: applyTouchSweep,
        onDragStart: beginTouchDrag,
        onDragMove: moveTouchDrag,
        onDragEnd: endTouchDrag,
        swipe: rowSwipe.callbacks,
    });

    // The swiped row can vanish under the panel: navigation, a refresh, or the
    // delete it just started.
    const swipedFileId = rowSwipe.state.fileId;
    const closeRowSwipe = rowSwipe.close;
    useEffect(() => {
        if (swipedFileId !== null && !files.some(file => file.id === swipedFileId)) {
            closeRowSwipe();
        }
    }, [closeRowSwipe, files, swipedFileId]);
    useFileDragAutoScroll(fileNavigatorRef, scrollContainerRef);

    const markRecentlyUploadedIno = React.useCallback((ino: number) => {
        recentlyUploadedInosRef.current.add(ino);
        window.setTimeout(() => {
            recentlyUploadedInosRef.current.delete(ino);
        }, 5000);
    }, []);

    const removeVisibleInode = React.useCallback((ino: number) => {
        if (pendingSingleClickFileIdRef.current === ino) {
            cancelPendingSingleClick();
        }
        setFiles(prev => prev.filter(file => file.id !== ino));
        setSelectedFiles(prev => prev.filter(file => file.id !== ino));
        setFullPreviewFile(prev => (prev?.id === ino ? null : prev));
        setKeyboardFocusFileId(prev => (prev === ino ? null : prev));
        if (selectionAnchorIdRef.current === ino) {
            selectionAnchorIdRef.current = null;
        }
    }, [cancelPendingSingleClick]);

    useEffect(() => {
        return () => {
            cancelPendingSingleClick();
        };
    }, [cancelPendingSingleClick]);

    const upsertVisibleInode = React.useCallback((inode: Inode) => {
        const isCurrentDirectory = inode.parent_id === currentInoRef.current;

        setFiles(prev => {
            if (!isCurrentDirectory) {
                return prev.filter(file => file.id !== inode.id);
            }
            const next = prev.filter(file => file.id !== inode.id && file.name !== inode.name);
            return [...next, inode];
        });

        setSelectedFiles(prev => {
            if (!isCurrentDirectory) {
                return prev.filter(file => file.id !== inode.id);
            }
            return prev.map(file => (file.id === inode.id ? inode : file));
        });

        setFullPreviewFile(prev => {
            if (!prev) return prev;
            const matches = prev.id === inode.id || (isCurrentDirectory && prev.name === inode.name && prev.parent_id === inode.parent_id);
            if (!matches) return prev;
            return isCurrentDirectory ? inode : null;
        });

        setKeyboardFocusFileId(prev => {
            if (prev === inode.id && !isCurrentDirectory) {
                return null;
            }
            return prev;
        });

        if (selectionAnchorIdRef.current === inode.id && !isCurrentDirectory) {
            selectionAnchorIdRef.current = null;
        }
    }, []);

    const refreshVisibleInode = React.useCallback(async (ino: number) => {
        try {
            const resp = await apiClient.get(api.fs(`metadata/${ino}`));
            upsertVisibleInode(resp.data as Inode);
        } catch (err) {
            if (isApiError(err) && err.status === 404) {
                removeVisibleInode(ino);
                return;
            }
            console.warn('Failed to refresh inode metadata:', err);
        }
    }, [removeVisibleInode, upsertVisibleInode]);

    const handleFsEvents = React.useCallback((events: FsEvent[]) => {
        const refreshTargets = new Set<number>();
        const removeTargets = new Set<number>();

        for (const event of events) {
            switch (event.type) {
                case 'file_deleted':
                case 'directory_deleted':
                    if (typeof event.ino === 'number') {
                        removeTargets.add(event.ino);
                    }
                    break;
                case 'renamed':
                    if (typeof event.ino === 'number') {
                        refreshTargets.add(event.ino);
                    }
                    break;
                case 'file_created':
                case 'directory_created':
                case 'file_modified':
                case 'acl_updated':
                case 'attributes_changed':
                    if (typeof event.ino !== 'number') break;
                    if (recentlyUploadedInosRef.current.has(event.ino)) {
                        break;
                    }
                    refreshTargets.add(event.ino);
                    break;
                default:
                    break;
            }
        }

        removeTargets.forEach(ino => {
            removeVisibleInode(ino);
        });

        refreshTargets.forEach(ino => {
            void refreshVisibleInode(ino);
        });
    }, [refreshVisibleInode, removeVisibleInode]);

    const handleUploadedFileComplete = React.useCallback((_: string, uploadedFile?: Inode) => {
        if (!uploadedFile) return;
        markRecentlyUploadedIno(uploadedFile.id);
        upsertVisibleInode(uploadedFile);
    }, [markRecentlyUploadedIno, upsertVisibleInode]);

    const uploadFilesAndReveal = React.useCallback(async (
        filesToUpload: FileList | File[] | FileWithOrWithoutPath[]
    ) => {
        if (filesToUpload.length === 0) return;

        const targetIno = currentIno;
        const uploadedFiles: Inode[] = [];

        await handleUpload(filesToUpload, targetIno, undefined, (_jobId, uploadedFile) => {
            if (!uploadedFile) return;
            uploadedFiles.push(uploadedFile);
            handleUploadedFileComplete(_jobId, uploadedFile);
        });

        if (currentInoRef.current !== targetIno) {
            return;
        }

        selectUploadedFiles(uploadedFiles);
    }, [currentIno, handleUpload, handleUploadedFileComplete, selectUploadedFiles]);

    // Real-time updates watcher
    useFsWatcher(currentIno, handleFsEvents, isPageVisible);

    // Refresh file list when conversion job saves to storage
    const { onJobSaved: onConversionJobSaved } = useConversion();
    const { onJobSaved: onImageUpscaleJobSaved } = useImageUpscale();
    useEffect(() => {
        const unsubscribeConversion = onConversionJobSaved(() => fetchFiles(currentIno));
        const unsubscribeImageUpscale = onImageUpscaleJobSaved(() => fetchFiles(currentIno));
        return () => {
            unsubscribeConversion();
            unsubscribeImageUpscale();
        };
    }, [currentIno, fetchFiles, onConversionJobSaved, onImageUpscaleJobSaved]);




    React.useEffect(() => {
        if (isMobile && scrollContainerRef.current) {
            // Initially scroll down to hide search bar (search bar height is approx 54px)
            scrollContainerRef.current.scrollTop = 54;
        }
    }, [currentIno, isMobile, viewMode]);

    useEffect(() => {
        currentInoRef.current = currentIno;
        fetchFiles(currentIno);
        if (preserveSelectionForInoRef.current === currentIno) {
            preserveSelectionForInoRef.current = null;
        } else {
            setSelectedFiles([]);
            selectionAnchorIdRef.current = null;
            setKeyboardFocusFileId(null);
            setSidebarOpen(false);
        }

        if (!hasUrlStateHydratedRef.current) return;

        let cancelled = false;
        const syncDirectoryUrl = async () => {
            if (currentIno <= 1) {
                setDirTokenInUrl(null);
                return;
            }

            try {
                const resp = await apiClient.get(api.fs(`metadata/${currentIno}`));
                if (cancelled) return;

                const inode = resp.data as Inode;
                if (inode.kind !== 'Directory') {
                    setDirTokenInUrl(null);
                    return;
                }

                setDirTokenInUrl(getDirectoryTokenForUrl(inode));
            } catch (err) {
                if (!cancelled) {
                    console.warn('Failed to sync directory URL token:', err);
                    setDirTokenInUrl(null);
                }
            }
        };

        syncDirectoryUrl();

        return () => {
            cancelled = true;
        };
    }, [currentIno, fetchFiles]);

    useEffect(() => {
        if (selectedFiles.length === 0) {
            selectionAnchorIdRef.current = null;
            setSidebarOpen(false);
        }
    }, [selectedFiles.length]);

    useEffect(() => {
        if (typeof document === 'undefined') return;

        const scheduleResumeRefresh = () => {
            if (resumeRefreshFrameRef.current !== null) return;
            resumeRefreshFrameRef.current = window.requestAnimationFrame(() => {
                resumeRefreshFrameRef.current = null;
                fetchFiles(currentIno, true);
            });
        };

        const handleVisibilityChange = () => {
            const visible = document.visibilityState !== 'hidden';
            setIsPageVisible(visible);
            if (visible) {
                scheduleResumeRefresh();
            } else if (resumeRefreshFrameRef.current !== null) {
                window.cancelAnimationFrame(resumeRefreshFrameRef.current);
                resumeRefreshFrameRef.current = null;
            }
        };

        const handlePageShow = () => {
            setIsPageVisible(true);
            scheduleResumeRefresh();
        };

        const handlePageHide = () => {
            setIsPageVisible(false);
            if (resumeRefreshFrameRef.current !== null) {
                window.cancelAnimationFrame(resumeRefreshFrameRef.current);
                resumeRefreshFrameRef.current = null;
            }
        };

        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('pageshow', handlePageShow);
        window.addEventListener('pagehide', handlePageHide);

        return () => {
            if (resumeRefreshFrameRef.current !== null) {
                window.cancelAnimationFrame(resumeRefreshFrameRef.current);
                resumeRefreshFrameRef.current = null;
            }
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('pageshow', handlePageShow);
            window.removeEventListener('pagehide', handlePageHide);
        };
    }, [currentIno, fetchFiles]);

    const supportsRichMediaMetadata = React.useCallback((filename: string) => {
        const ext = filename.split('.').pop()?.toLowerCase() || '';
        // Restrict to common ffprobe/exiftool-friendly media formats.
        return [
            'aa', 'aac', 'aax', 'ac3', 'aif', 'aifc', 'aiff', 'alac', 'amr', 'ape', 'au', 'caf',
            'dff', 'dsd', 'dsf', 'dts', 'dtshd', 'eac3', 'flac', 'gsm', 'm4a', 'm4b', 'm4p',
            'mka', 'mp1', 'mp2', 'mp3', 'mpa', 'oga', 'ogg', 'oma', 'opus', 'ra', 'ram', 'rmi',
            'snd', 'spx', 'tak', 'tta', 'voc', 'w64', 'wav', 'weba', 'wma', 'wv',
            '264', '265', '3g2', '3gp', '3gpp', 'amv', 'asf', 'av1', 'avchd', 'avi', 'bik',
            'divx', 'dv', 'dvr-ms', 'evo', 'f4v', 'flc', 'fli', 'flv', 'gifv', 'h264', 'h265',
            'hevc', 'm1v', 'm2t', 'm2ts', 'm2v', 'm4v', 'mkv', 'mk3d', 'mov', 'mp4', 'mpe',
            'mpeg', 'mpg', 'mpv', 'mts', 'mxf', 'ogm', 'ogv', 'qt', 'rm', 'rmvb', 'swf', 'tod',
            'trp', 'ts', 'vob', 'vro', 'webm', 'wm', 'wmv', 'wtv', 'y4m',
            'apng', 'arw', 'avif', 'bmp', 'cin', 'cr2', 'cr3', 'cur', 'dds', 'dib', 'dng', 'dpx',
            'exr', 'gif', 'hdr', 'heic', 'heif', 'icns', 'ico', 'j2c', 'j2k', 'jfif', 'jp2',
            'jpc', 'jpeg', 'jpg', 'jxr', 'jxl', 'mng', 'nef', 'pam', 'pbm', 'pcx', 'pfm', 'pgm',
            'png', 'pnm', 'ppm', 'psd', 'qoi', 'ras', 'rgb', 'sgi', 'svg', 'tga', 'tif', 'tiff',
            'webp', 'xbm', 'xpm',
            'zip'
        ].includes(ext);
    }, []);

    const handleNavigate = (ino: number, name: string, options: FolderNavigateOptions = {}) => {
        if (ino === currentInoRef.current) return;

        cancelPendingSingleClick();
        pendingRevealSelectionIdRef.current = null;
        pendingUploadRevealIdsRef.current = null;
        if (options.history !== 'none') {
            // Keep the entry we are leaving as the plain current directory,
            // then add the destination as a new browser-history entry.
            const currentDirToken = getDirTokenFromUrl()
                ?? (currentInoRef.current > 1 ? String(currentInoRef.current) : null);
            const currentUrl = getDirectoryUrl(currentDirToken);
            setHistoryUrl('replaceState', window.history.state, currentUrl);

            const dirToken = options.dirToken !== undefined
                ? options.dirToken
                : ino <= 1
                    ? null
                    : String(ino);
            const targetUrl = getDirectoryUrl(dirToken, currentUrl);
            setHistoryUrl('pushState', getFolderHistoryState(ino), targetUrl);
        }
        setSidebarOpen(false);
        setCurrentIno(ino);
        setPathStack(prev => {
            const idx = prev.findIndex(p => p.id === ino);
            if (idx !== -1) return prev.slice(0, idx + 1);
            return [...prev, { id: ino, name }];
        });
    };

    const handleBack = () => {
        if (pathStack.length > 1) {
            const currentHistoryFolder = getExplorerFolderHistoryEntry();
            if (currentHistoryFolder?.ino === currentInoRef.current) {
                window.history.back();
                return;
            }

            const prev = pathStack[pathStack.length - 2];
            handleNavigate(prev.id, prev.name, {
                dirToken: prev.id <= 1 ? null : String(prev.id),
            });
        }
    };





    const handleShare = (file: Inode) => {
        if (!allowSharing) return;
        setShareTarget(file);
        setShareModalOpen(true);
    };

    const openUtaformatixModal = () => {
        setUtaformatixModalMounted(true);
        setUtaformatixModalOpen(true);
    };

    const activateSingleFileSidebar = (file: Inode) => {
        setSidebarOpen(true);

        const nextUuid = file.file_uuid?.trim() || null;
        const nextDetailsKey = nextUuid ? `${file.id}:${nextUuid}:${file.kind}:${file.name}` : null;

        setSidebarMediaPlaying(false);

        if (file.kind === 'Directory' || !nextUuid) {
            activeSidebarDetailsUuidRef.current = null;
            sidebarDetailsLoadedKeyRef.current = null;
            setAiIndexReport(null);
            setAiIndexModalOpen(false);
            setAiIndexModalReport(null);
            setAiIndexModalError(null);
            setAiIndexModalLoading(false);
            setAiIndexModalFileUuid(null);
            setSummaryStatus('none');
            setSummaryLoading(false);
            setRichMetadata(null);
            setMetadataLoading(false);
            return;
        }

        if (sidebarDetailsLoadedKeyRef.current !== nextDetailsKey) {
            setMidiHandoff({ tick: 0, isPlaying: false });
            activeSidebarDetailsUuidRef.current = null;
            setAiIndexReport(null);
            setAiIndexModalOpen(false);
            setAiIndexModalReport(null);
            setAiIndexModalError(null);
            setAiIndexModalLoading(false);
            setAiIndexModalFileUuid(null);
            setSummaryStatus('none');
            setSummaryLoading(false);
            setRichMetadata(null);
            setMetadataLoading(false);
        }

        activeSidebarDetailsUuidRef.current = nextUuid;
    };

    activateSingleFileSidebarRef.current = activateSingleFileSidebar;

    const selectSingleFile = (file: Inode) => {
        cancelPendingSingleClick();
        selectFileOnly(file);
        activateSingleFileSidebar(file);
    };

    const openMobileDetails = (file: Inode) => {
        selectSingleFile(file);
        setMobileInfoOpen(true);
    };

    const handleFileContextMenu = (e: React.MouseEvent, file: Inode) => {
        // Android can synthesize contextmenu during the touch-selection gesture.
        // The touch handler marks that event as prevented, so do not turn it into
        // a mouse-style action menu.
        if (e.defaultPrevented || e.nativeEvent.defaultPrevented) return;

        e.preventDefault();
        e.stopPropagation();
        selectSingleFile(file);
        setFileContextMenu({ file, x: e.clientX, y: e.clientY });
    };

    const scheduleSingleClickActivation = React.useCallback((file: Inode) => {
        cancelPendingSingleClick();
        pendingSingleClickFileIdRef.current = file.id;
        pendingSingleClickTimerRef.current = window.setTimeout(() => {
            if (pendingSingleClickFileIdRef.current !== file.id) return;
            pendingSingleClickTimerRef.current = null;
            pendingSingleClickFileIdRef.current = null;
            activateSingleFileSidebarRef.current(file);
        }, SINGLE_CLICK_ACTIVATION_DELAY_MS);
    }, [cancelPendingSingleClick]);

    const handleFileClick = (e: React.MouseEvent, file: Inode) => {
        const isSelected = selectedFiles.some(f => f.id === file.id);

        if (e.shiftKey) {
            cancelPendingSingleClick();
            const anchorFile =
                sortedFiles.find(f => f.id === selectionAnchorIdRef.current) ||
                sortedFiles.find(f => f.id === keyboardFocusFileId) ||
                (selectedFiles.length > 0 ? selectedFiles[0] : null) ||
                file;

            selectRangeToFile(file, anchorFile);
        } else if (e.ctrlKey || e.metaKey || touchSelectionModeRef.current) {
            cancelPendingSingleClick();
            // Toggle selection
            let nextSelection: Inode[];
            if (isSelected) {
                nextSelection = selectedFiles.filter(f => f.id !== file.id);
                if (selectedFiles.length === 1) {
                    selectionAnchorIdRef.current = null;
                }
            } else {
                nextSelection = [...selectedFiles, file];
                if (selectedFiles.length === 0) {
                    selectionAnchorIdRef.current = file.id;
                }
                if (selectionAnchorIdRef.current == null) {
                    selectionAnchorIdRef.current = selectedFiles[0]?.id ?? file.id;
                }
            }
            setKeyboardFocusFileId(file.id);
            if (nextSelection.length === 0) {
                clearSelection();
                return;
            }
            if (nextSelection.length === 1) {
                selectSingleFile(nextSelection[0]);
                return;
            }
            activeSidebarDetailsUuidRef.current = null;
            setSelectedFiles(nextSelection);
            setSidebarOpen(true);
        } else {
            // Selection is visual feedback and must happen immediately; API-backed
            // sidebar work waits briefly so a double-click can become full preview
            // without first flashing or fetching the sidebar for the same item.
            selectFileOnly(file);
            setSidebarOpen(false);
            scheduleSingleClickActivation(file);
        }
    };

    const fetchAiSummary = React.useCallback(async (uuid: string, background = false, bypassCache = false) => {
        if (!aiSummaryEnabled) {
            if (activeSidebarDetailsUuidRef.current === uuid) {
                setAiIndexReport(null);
                setSummaryStatus('none');
                setSummaryLoading(false);
            }
            return;
        }

        if (!bypassCache) {
            const cached = aiIndexCacheRef.current.get(uuid);
            if (cached) {
                if (activeSidebarDetailsUuidRef.current === uuid) {
                    setAiIndexReport(cached);
                    setSummaryStatus('completed');
                    if (!background) {
                        setSummaryLoading(false);
                    }
                }
                return;
            }
        }

        if (!background && activeSidebarDetailsUuidRef.current === uuid) {
            setSummaryLoading(true);
            setAiIndexReport(null);
            setSummaryStatus('none');
        }

        try {
            const resp = await apiClient.get(api.fs(`ai/summary/${uuid}`), { params: { mode: 'preview' } });
            const data = normalizeAiIndexReport(resp.data);
            const summaryText = typeof data.summary === 'string' ? data.summary : '';
            const units = Array.isArray(data.units) ? data.units : [];
            const hasIndexData = units.length > 0 || (typeof data.point_count === 'number' && data.point_count > 0);
            const hasSummary = Boolean(summaryText) && !AI_INDEX_PLACEHOLDER_SUMMARIES.has(summaryText.trim());

            if (hasSummary || hasIndexData) {
                const report: AiIndexReport = {
                    ...data,
                    summary: summaryText,
                    units,
                };
                aiIndexCacheRef.current.set(uuid, report);
                if (activeSidebarDetailsUuidRef.current !== uuid) return;
                setAiIndexReport(report);
                setSummaryStatus('completed');
            } else {
                if (activeSidebarDetailsUuidRef.current !== uuid) return;
                if (!background) {
                    // Check if it's in queue
                    const tasksResp = await apiClient.get(api.fs('tasks/pending'));
                    if (activeSidebarDetailsUuidRef.current !== uuid) return;
                    const isQueued = (tasksResp.data || []).some((t: any) =>
                        t.task_type === 'rag_index' && t.payload?.uuid === uuid
                    );
                    if (isQueued) {
                        setSummaryStatus('queued');
                    } else {
                        // Optimized: even if not in pending list, it might be currently processing (claimed from the task queue)
                        // So we still set to 'queued' to allow SSE to pick up 'generating' or 'token' events.
                        setSummaryStatus('queued');
                    }
                }
                if (!background) {
                    setAiIndexReport(null);
                }
            }
        } catch (err) {
            console.error('Failed to fetch AI summary:', err);
            if (!background && activeSidebarDetailsUuidRef.current === uuid) {
                setAiIndexReport(null);
                setSummaryStatus('none');
                setSummaryLoading(false);
                setAiServiceAvailable(false);
                setAiSummaryFetchStopped(true);
            }
            return;
        }

        if (!background && activeSidebarDetailsUuidRef.current === uuid) {
            setSummaryLoading(false);
        }
    }, [aiSummaryEnabled]);

    const fetchRichMetadata = React.useCallback(async (uuid: string) => {
        const cached = richMetadataCacheRef.current.get(uuid);
        if (cached) {
            if (activeSidebarDetailsUuidRef.current === uuid) {
                setRichMetadata(cached);
                setMetadataLoading(false);
            }
            return;
        }

        if (activeSidebarDetailsUuidRef.current === uuid) {
            setMetadataLoading(true);
            setRichMetadata(null);
        }
        try {
            const resp = await apiClient.get(api.fs(`files/${uuid}/metadata/rich`));
            richMetadataCacheRef.current.set(uuid, resp.data);
            if (activeSidebarDetailsUuidRef.current === uuid) {
                setRichMetadata(resp.data);
            }
        } catch (err) {
            console.error('Failed to fetch rich metadata:', err);
        }
        if (activeSidebarDetailsUuidRef.current === uuid) {
            setMetadataLoading(false);
        }
    }, []);

    const clearSidebarDetails = React.useCallback(() => {
        sidebarDetailsLoadedKeyRef.current = null;
        activeSidebarDetailsUuidRef.current = null;
        setAiIndexReport(null);
        setAiIndexModalOpen(false);
        setAiIndexModalReport(null);
        setAiIndexModalError(null);
        setAiIndexModalLoading(false);
        setAiIndexModalFileUuid(null);
        setSummaryStatus('none');
        setSummaryLoading(false);
        setRichMetadata(null);
        setMetadataLoading(false);
    }, []);

    useEffect(() => {
        const nextUuid = sidebarSelectedFile?.file_uuid?.trim() || null;

        if (!sidebarSelectedFile || sidebarSelectedFile.kind === 'Directory' || !nextUuid) {
            clearSidebarDetails();
            return;
        }

        if (!sidebarDetailsVisible) {
            if (sidebarDetailsLoadedKeyRef.current !== sidebarDetailsKey) {
                clearSidebarDetails();
            }
            return;
        }

        if (sidebarDetailsLoadedKeyRef.current === sidebarDetailsKey) {
            return;
        }

        sidebarDetailsLoadedKeyRef.current = sidebarDetailsKey;
        activeSidebarDetailsUuidRef.current = nextUuid;

        if (aiSummaryEnabled) {
            void fetchAiSummary(nextUuid);
        } else {
            setAiIndexReport(null);
            setAiIndexModalOpen(false);
            setAiIndexModalReport(null);
            setAiIndexModalError(null);
            setAiIndexModalLoading(false);
            setAiIndexModalFileUuid(null);
            setSummaryStatus('none');
            setSummaryLoading(false);
        }

        if (supportsRichMediaMetadata(sidebarSelectedFile.name)) {
            void fetchRichMetadata(nextUuid);
        } else {
            setRichMetadata(null);
            setMetadataLoading(false);
        }
    }, [aiSummaryEnabled, clearSidebarDetails, fetchAiSummary, fetchRichMetadata, sidebarDetailsKey, sidebarDetailsVisible, sidebarSelectedFile, supportsRichMediaMetadata]);

    const openAiIndexModal = React.useCallback(async () => {
        if (!aiSummaryEnabled) return;
        const selectedFile = selectedFiles.length === 1 ? selectedFiles[0] : null;
        const uuid = selectedFile?.file_uuid;
        if (!uuid) return;

        setAiIndexModalOpen(true);
        setAiIndexModalError(null);
        setAiIndexModalFileUuid(uuid);

        setAiIndexModalReport(null);
        setAiIndexModalLoading(true);

        try {
            const resp = await apiClient.get(api.fs(`ai/summary/${uuid}`), { params: { mode: 'full' } });
            const report = normalizeAiIndexReport(resp.data);
            setAiIndexModalReport(report);
        } catch (err) {
            console.error('Failed to load full AI index report:', err);
            const fallback = aiIndexCacheRef.current.get(uuid) || null;
            if (fallback) {
                setAiIndexModalReport(fallback);
            }
            setAiIndexModalError(t('sidebar.aiIndexModalLoadFailed') || 'Failed to load the full index details.');
        } finally {
            setAiIndexModalLoading(false);
        }
    }, [aiSummaryEnabled, selectedFiles, t]);

    const buildPathStackForIno = async (targetIno: number) => {
        if (targetIno <= 1) return [{ id: 1, name: t('explorer.root') }];

        const chain: { id: number, name: string }[] = [];
        const seen = new Set<number>();
        let cursor = targetIno;

        while (cursor > 1 && !seen.has(cursor)) {
            seen.add(cursor);
            const resp = await apiClient.get(api.fs(`metadata/${cursor}`));
            const inode = resp.data as Inode;
            chain.push({ id: inode.id, name: inode.name || `#${inode.id}` });
            cursor = inode.parent_id;
        }

        return [{ id: 1, name: t('explorer.root') }, ...chain.reverse()];
    };

    const openFullPreview = (file: Inode, forceEmulator: boolean = false) => {
        cancelPendingSingleClick();
        const currentHistoryEntry = getExplorerUiHistoryEntry();
        if (currentHistoryEntry?.kind === 'preview' && getPreviewOpenFromUrl()) {
            previewHistoryEntryRef.current = currentHistoryEntry;
        }
        const activeHistoryEntry = previewHistoryEntryRef.current;
        const alreadyHasPreviewHistory = activeHistoryEntry
            && currentHistoryEntry?.id === activeHistoryEntry.id;
        if (!alreadyHasPreviewHistory) {
            const baseUrl = new URL(window.location.href);
            if (file.file_uuid) {
                baseUrl.searchParams.set(FILE_QUERY_PARAM, file.file_uuid);
            }
            baseUrl.searchParams.delete(PREVIEW_QUERY_PARAM);
            window.history.replaceState(
                window.history.state,
                '',
                `${baseUrl.pathname}${baseUrl.search}${baseUrl.hash}`,
            );

            const previewUrl = new URL(baseUrl);
            if (file.file_uuid) {
                previewUrl.searchParams.set(PREVIEW_QUERY_PARAM, '1');
            }
            previewHistoryEntryRef.current = pushExplorerUiHistoryEntry('preview', previewUrl);
        }
        setSidebarOpen(false);
        setForceEmulatorActive(forceEmulator);
        setFullPreviewFile(file);
    };

    const openFullPreviewWithContent = async (file: Inode, forceEmulator: boolean = false) => {
        openFullPreview(file, forceEmulator);
        setEditContent("");

        if (!file.file_uuid) return;

        const isText = isTextFile(file.name);
        const hasDedicatedPreviewWithoutRawFetch =
            isBinaryFile(file.name) ||
            isWasmFile(file.name) ||
            isVideoFile(file.name) ||
            isAudioFile(file.name) ||
            isImageFile(file.name) ||
            is3DFile(file.name) ||
            isGCodeFile(file.name) ||
            isMidiFile(file.name) ||
            isDicomFile(file.name) ||
            isOfficeFile(file.name) ||
            isPdfFile(file.name) ||
            isDrawioFile(file.name) ||
            isPmxFile(file.name) ||
            isScratchFile(file.name) ||
            isFontFile(file.name) ||
            isIpynbFile(file.name) ||
            isUrlFile(file.name) ||
            isX3dFile(file.name) ||
            isNetpbmFile(file.name) ||
            isXbmFile(file.name) ||
            isXpmFile(file.name) ||
            isPsdFile(file.name) ||
            isXcfFile(file.name) ||
            isDdsFile(file.name) ||
            isTgaFile(file.name) ||
            isEpsFile(file.name) ||
            isTorrentFile(file.name) ||
            isCadFile(file.name) ||
            isEpubFile(file.name) ||
            isGeoMapFile(file.name);

        const shouldFetchRawContent = isText || isModelFile(file.name) || !hasDedicatedPreviewWithoutRawFetch;
        if (isText || isArchiveFile(file.name)) {
            setPreviewLoading(true);
            try {
                if (isArchiveFile(file.name)) {
                    await fetchArchiveContents(file.file_uuid);
                } else {
                    const resp = await apiClient.get(api.fs(`files/${file.file_uuid}`));
                    const content = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data, null, 2);
                    setEditContent(content);
                }
            } catch {
                setEditContent('Failed to load content for editing.');
            }
            setPreviewLoading(false);
        } else if (shouldFetchRawContent) {
            setPreviewLoading(true);
            try {
                const resp = await apiClient.get(api.fs(`files/${file.file_uuid}`));
                const content = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data, null, 2);
                setEditContent(content);
            } catch {
                setEditContent('Failed to load content.');
            }
            setPreviewLoading(false);
        }
    };

    useEffect(() => {
        let cancelled = false;
        hasUrlStateHydratedRef.current = true;

        const restoreDirectoryFromInode = async (directory: Inode, seedHistory = false) => {
            if (directory.kind !== 'Directory') {
                return false;
            }

            const parentIno = directory.parent_id || 1;
            preserveSelectionForInoRef.current = null;
            setFileUuidInUrl(null);
            setDirTokenInUrl(getDirectoryTokenForUrl(directory));
            setPreviewOpenInUrl(false);

            try {
                const nextPathStack = await buildPathStackForIno(directory.id);
                if (seedHistory) {
                    seedInitialFolderHistory(
                        nextPathStack,
                        getDirectoryUrl(getDirectoryTokenForUrl(directory)),
                    );
                }
                if (!cancelled) setPathStack(nextPathStack);
            } catch (pathError) {
                console.warn('Failed to restore directory path from URL:', pathError);
                if (!cancelled) {
                    setPathStack([{ id: 1, name: t('explorer.root') }, { id: parentIno, name: `#${parentIno}` }]);
                }
            }

            if (cancelled) return true;
            setCurrentIno(directory.id);
            setFullPreviewFile(null);
            setForceEmulatorActive(false);
            setEditContent("");
            clearSelection();
            return true;
        };

        const restoreFileFromInode = async (file: Inode, openPreview: boolean, seedHistory = false) => {
            if (file.kind === 'Directory') {
                return restoreDirectoryFromInode(file, seedHistory);
            }

            const parentIno = file.parent_id || 1;
            preserveSelectionForInoRef.current = currentInoRef.current === parentIno ? null : parentIno;
            setFileUuidInUrl(file.file_uuid || null);

            try {
                const nextPathStack = await buildPathStackForIno(parentIno);
                if (seedHistory) {
                    const fileUrl = new URL(window.location.href);
                    fileUrl.searchParams.delete(PREVIEW_QUERY_PARAM);
                    if (file.file_uuid) {
                        fileUrl.searchParams.set(FILE_QUERY_PARAM, file.file_uuid);
                    }
                    if (parentIno > 1) {
                        fileUrl.searchParams.set(DIR_QUERY_PARAM, String(parentIno));
                    } else {
                        fileUrl.searchParams.delete(DIR_QUERY_PARAM);
                    }
                    seedInitialFolderHistory(nextPathStack, fileUrl);
                }
                if (!cancelled) setPathStack(nextPathStack);
            } catch (pathError) {
                console.warn('Failed to restore file path from URL:', pathError);
                if (!cancelled) setPathStack([{ id: 1, name: t('explorer.root') }, { id: parentIno, name: `#${parentIno}` }]);
            }

            if (cancelled) return true;
            setCurrentIno(parentIno);
            setFullPreviewFile(null);
            setForceEmulatorActive(false);
            setEditContent("");
            if (openPreview && file.file_uuid) {
                selectFileOnly(file);
                setSidebarOpen(false);
                await openFullPreviewWithContent(file);
            } else {
                selectSingleFile(file);
                setPreviewOpenInUrl(false);
            }
            return true;
        };

        const restoreExplorerStateFromUrl = async (source: 'initial' | 'popstate') => {
            if (skipNextExplorerUrlRestoreRef.current) {
                skipNextExplorerUrlRestoreRef.current = false;
                return;
            }

            const fileToken = getFileUuidFromUrl();
            const dirToken = getDirTokenFromUrl();
            const previewRequested = getPreviewOpenFromUrl();
            if (!fileToken && !dirToken) {
                if (previewRequested) setPreviewOpenInUrl(false);
                if (source === 'popstate') {
                    preserveSelectionForInoRef.current = null;
                    setCurrentIno(1);
                    setPathStack([{ id: 1, name: t('explorer.root') }]);
                    resetFullPreviewState();
                    clearSelection();
                }
                return;
            }

            isUrlRestoreInProgressRef.current = true;
            try {
                if (fileToken) {
                    const file = await resolveInodeFromToken(fileToken);
                    if (cancelled) return;

                    const restored = await restoreFileFromInode(file, previewRequested, source === 'initial');
                    if (restored) return;
                }

                if (dirToken) {
                    const directory = await resolveInodeFromToken(dirToken);
                    if (cancelled) return;

                    const restored = await restoreDirectoryFromInode(directory, source === 'initial');
                    if (restored) return;
                    if (!cancelled) setDirTokenInUrl(null);
                }
            } catch (err) {
                console.warn('Failed to restore explorer state from URL:', err);
                if (fileToken) {
                    if (!cancelled) setFileUuidInUrl(null);
                    if (dirToken) {
                        try {
                            const directory = await resolveInodeFromToken(dirToken);
                            if (!cancelled) {
                                const restored = await restoreDirectoryFromInode(directory, source === 'initial');
                                if (!restored) {
                                    setDirTokenInUrl(null);
                                }
                            }
                        } catch (dirErr) {
                            console.warn('Failed to restore directory from URL:', dirErr);
                            if (!cancelled) setDirTokenInUrl(null);
                        }
                    }
                } else if (dirToken) {
                    if (!cancelled) setDirTokenInUrl(null);
                }
            } finally {
                isUrlRestoreInProgressRef.current = false;
            }
        };

        void restoreExplorerStateFromUrl('initial');
        const handleExplorerPopState = () => {
            void restoreExplorerStateFromUrl('popstate');
        };
        window.addEventListener('popstate', handleExplorerPopState);

        return () => {
            cancelled = true;
            window.removeEventListener('popstate', handleExplorerPopState);
        };
        // Restore should run from the URL on mount/popstate, not on every file list refresh.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (isUrlRestoreInProgressRef.current) return;
        if (fullPreviewFile) return;

        const selectedFileUuid = selectedFiles.length === 1 && selectedFiles[0].kind !== 'Directory'
            ? selectedFiles[0].file_uuid
            : null;
        setFileUuidInUrl(selectedFileUuid || null);
    }, [fullPreviewFile, selectedFiles]);

    useEffect(() => {
        if (isUrlRestoreInProgressRef.current) return;

        if (fullPreviewFile?.kind !== 'Directory' && fullPreviewFile?.file_uuid) {
            setFileUuidInUrl(fullPreviewFile.file_uuid);
            setPreviewOpenInUrl(true);
            return;
        }

        setPreviewOpenInUrl(false);
        const selectedFileUuid = selectedFiles.length === 1 && selectedFiles[0].kind !== 'Directory'
            ? selectedFiles[0].file_uuid
            : null;
        setFileUuidInUrl(selectedFileUuid || null);
    }, [fullPreviewFile, selectedFiles]);

    useEffect(() => {
        if (!aiIndexModalOpen) return;

        const selectedFileUuid = selectedFiles.length === 1 ? selectedFiles[0].file_uuid || null : null;
        if (selectedFileUuid === aiIndexModalFileUuid) return;

        setAiIndexModalOpen(false);
        setAiIndexModalReport(null);
        setAiIndexModalError(null);
        setAiIndexModalLoading(false);
        setAiIndexModalFileUuid(null);
    }, [aiIndexModalFileUuid, aiIndexModalOpen, selectedFiles]);

    // AI Summary SSE
    const primaryFileUuid = selectedFiles.length === 1 ? selectedFiles[0].file_uuid : null;
    const isAiIndexingSession = summaryStatus === 'queued' || summaryStatus === 'indexing';

    useEffect(() => {
        if (!primaryFileUuid || !isAiIndexingSession || !aiSummaryEnabled || !isPageVisible) return;

        console.log(`Subscribing to summary events for ${primaryFileUuid}...`);
        const eventSource = new EventSource(api.fs(`files/${primaryFileUuid}/summary/events`), { withCredentials: true });

        eventSource.onmessage = (e) => {
            try {
                const data = JSON.parse(e.data);
                if (data.status === 'generating') {
                    setSummaryStatus('indexing');
                    setAiIndexReport(null);
                } else if (data.status === 'token') {
                    setSummaryStatus('indexing');
                } else if (data.status === 'completed') {
                    setSummaryStatus('completed');
                    if (primaryFileUuid) {
                        void fetchAiSummary(primaryFileUuid, true, true);
                    }
                } else if (data.status === 'error') {
                    setSummaryStatus('error');
                    setAiIndexReport(null);
                }
            } catch (err) {
                console.error('Failed to parse summary SSE:', err);
            }
        };

        return () => {
            console.log(`Unsubscribing from summary events for ${primaryFileUuid}`);
            eventSource.close();
        };
    }, [primaryFileUuid, isAiIndexingSession, aiSummaryEnabled, fetchAiSummary, isPageVisible]); // Only reconnect if file changes or we enter/exit indexing mode

    const handleDoubleClick = async (file: Inode) => {
        // While touch-selecting, a quick double tap is two toggles, not "open".
        if (touchSelectionModeRef.current) return;
        cancelPendingSingleClick();
        selectFileOnly(file);
        if (file.kind === 'Directory') {
            handleNavigate(file.id, file.name, {
                dirToken: getDirectoryTokenForUrl(file),
            });
            return;
        }

        await openFullPreviewWithContent(file);
    };

    handleDoubleClickRef.current = handleDoubleClick;

    useEffect(() => {
        touchDragNavigateRef.current = (target) => {
            if (target.kind === 'tile') {
                const file = sortedFilesRef.current.find(f => f.id === target.ino);
                if (!file || file.kind !== 'Directory') return;
                handleNavigate(file.id, file.name, {
                    dirToken: getDirectoryTokenForUrl(file),
                });
            } else {
                // Breadcrumb targets navigate the same way a crumb click does.
                handleNavigate(target.ino, target.name);
            }
        };
    });

    const fetchArchiveContents = async (uuid: string) => {
        setPreviewLoading(true);
        try {
            const resp = await apiClient.get(api.fs(`files/${uuid}/archive/list`));
            setArchiveEntries(resp.data);
        } catch {
            setArchiveEntries([]);
        }
        setPreviewLoading(false);
    };

    const handleSave = async () => {
        if (!fullPreviewFile || !fullPreviewFile.file_uuid) return false;
        setSaveLoading(true);
        try {
            // Prefer the collaborative session: the server persists the merged
            // document (all participants' edits), not just this client's view.
            const savedViaCollab = await saveCollabDocument(fullPreviewFile.file_uuid).catch(() => false);
            if (!savedViaCollab) {
                await apiClient.put(api.fs(`files/${fullPreviewFile.file_uuid}`), {
                    content: editContent
                });
            }
            void refreshVisibleInode(fullPreviewFile.id);
            return true;
        } catch (err) {
            console.error('Save failed:', err);
            alert(t('explorer.saveFailed'));
            return false;
        } finally {
            setSaveLoading(false);
        }
    };



    const handleSort = (key: string) => {
        let direction: 'asc' | 'desc' = 'asc';
        if (sortConfig.key === key && sortConfig.direction === 'asc') {
            direction = 'desc';
        }
        setSortConfig({ key, direction });
    };

    const handleSplitPolyphony = async (file: Inode) => {
        if (!file.file_uuid) return;
        setSplitLoading(true);
        try {
            const { splitAndDownload } = await import('../../utils/midiPolyphonySplitter');
            await splitAndDownload(file.file_uuid, file.name);
        } catch (err) {
            console.error('Split failed:', err);
        }
        setSplitLoading(false);
    };

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();

        // Only trigger upload overlay if dragging external files
        const isFileDrag = e.dataTransfer.types.includes('Files');
        if (isFileDrag) {
            setIsDragging(true);
        }
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(false);
    };

    const handleDrop = async (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragging(false);

        // Only handle external file uploads
        if (!e.dataTransfer.types.includes('Files')) return;

        const items = e.dataTransfer.items;
        if (!items) return;

        const filesToUpload: { file: File, path?: string }[] = [];

        const scanEntries = async (entry: any, path = "") => {
            if (entry.isFile) {
                const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
                filesToUpload.push({ file, path: path + file.name });
            } else if (entry.isDirectory) {
                const reader = entry.createReader();
                const entries = await new Promise<any[]>((resolve, reject) => {
                    const allEntries: any[] = [];
                    const read = () => {
                        reader.readEntries((results: any[]) => {
                            if (results.length) {
                                allEntries.push(...results);
                                read();
                            } else {
                                resolve(allEntries);
                            }
                        }, reject);
                    };
                    read();
                });
                for (const childEntry of entries) {
                    await scanEntries(childEntry, path + entry.name + "/");
                }
            }
        };

        const entries: any[] = [];
        for (let i = 0; i < items.length; i++) {
            const entry = items[i].webkitGetAsEntry();
            if (entry) {
                entries.push(entry);
            }
        }

        for (const entry of entries) {
            await scanEntries(entry);
        }

        if (filesToUpload.length > 0) {
            void uploadFilesAndReveal(filesToUpload);
        }
    };

    const sortedFiles = React.useMemo(() => {
        let filtered = files.filter(f => f.name.toLowerCase().includes(search.toLowerCase()));

        if (!showHidden) {
            filtered = filtered.filter(f => !f.name.startsWith('.'));
        }

        const items = [...filtered].sort((a, b) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let aVal: any = a[sortConfig.key as keyof Inode];
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let bVal: any = b[sortConfig.key as keyof Inode];

            // Special cases
            if (sortConfig.key === 'name') {
                aVal = (aVal || '').toLowerCase();
                bVal = (bVal || '').toLowerCase();
            } else if (sortConfig.key === 'mtime') {
                aVal = new Date(aVal).getTime();
                bVal = new Date(bVal).getTime();
            }

            if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
            if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
            return 0;
        });

        // Always put directories first
        return items.sort((a, b) => {
            if (a.kind === 'Directory' && b.kind !== 'Directory') return -1;
            if (a.kind !== 'Directory' && b.kind === 'Directory') return 1;
            return 0;
        });
    }, [files, search, sortConfig, showHidden]);

    useEffect(() => {
        sortedFilesRef.current = sortedFiles;
    }, [sortedFiles]);

    React.useEffect(() => {
        const targetId = pendingRevealSelectionIdRef.current;
        if (targetId == null) return;

        const targetFile = sortedFiles.find(file => file.id === targetId);
        if (!targetFile) return;

        pendingRevealSelectionIdRef.current = null;
        scrollFileIntoView(targetFile);
    }, [scrollFileIntoView, sortedFiles]);

    React.useEffect(() => {
        const targetIds = pendingUploadRevealIdsRef.current;
        if (targetIds == null || targetIds.length === 0) return;

        const targetIdSet = new Set(targetIds);
        const visibleTargets = sortedFiles.filter(file => targetIdSet.has(file.id));

        if (visibleTargets.length === 0) {
            if (files.some(file => targetIdSet.has(file.id))) {
                pendingUploadRevealIdsRef.current = null;
            }
            return;
        }

        pendingUploadRevealIdsRef.current = null;

        if (visibleTargets.length > 1) {
            activeSidebarDetailsUuidRef.current = null;
            selectionAnchorIdRef.current = visibleTargets[0]?.id ?? null;
            setKeyboardFocusFileId(visibleTargets[0]?.id ?? null);
            setSelectedFiles(visibleTargets);
        }

        scrollFileIntoView(visibleTargets[0]);
    }, [files, scrollFileIntoView, sortedFiles]);

    React.useEffect(() => {
        if (!isCreatingFolder) return;

        const frame = window.requestAnimationFrame(() => {
            const createRow = fileNavigatorRef.current?.querySelector<HTMLElement>('[data-file-create-row="true"]');
            createRow?.scrollIntoView({
                block: 'nearest',
                inline: 'nearest',
                behavior: 'smooth',
            });
        });

        return () => window.cancelAnimationFrame(frame);
    }, [isCreatingFolder, viewMode]);

    const setClipboardFromSelection = React.useCallback((mode: FileClipboardMode) => {
        if (selectedFiles.length === 0) return;
        setFileClipboard({
            mode,
            items: [...selectedFiles],
        });
        // Claim the OS clipboard too: paste gives OS files priority, so files
        // copied earlier in the OS explorer would otherwise shadow this in-app
        // cut/copy and turn Ctrl+X into a re-upload of stale files.
        void copyTextToClipboard(selectedFiles.map(file => file.name).join('\n')).finally(() => {
            fileNavigatorRef.current?.focus({ preventScroll: true });
        });
    }, [selectedFiles]);

    const pasteWebClipboard = React.useCallback(async () => {
        if (!fileClipboard || fileClipboard.items.length === 0) return false;

        const inos = fileClipboard.items.map(item => item.id);
        if (fileClipboard.mode === 'cut') {
            await handleBatchMove(inos, currentIno);
            setFileClipboard(null);
        } else {
            await handleBatchCopy(inos, currentIno);
        }

        await fetchFiles(currentIno, true);
        return true;
    }, [currentIno, fetchFiles, fileClipboard, handleBatchCopy, handleBatchMove]);

    const handleClipboardPaste = React.useCallback((clipboardData: DataTransfer | null) => {
        const uploadsPromise = collectClipboardUploads(clipboardData);
        if (uploadsPromise) {
            void uploadsPromise.then(async (uploads) => {
                if (uploads.length > 0) {
                    await uploadFilesAndReveal(uploads);
                } else {
                    // Nothing extractable (e.g. a folder pasted in a browser
                    // without getAsFileSystemHandle) — fall back to the in-app
                    // clipboard instead of swallowing the paste.
                    await pasteWebClipboard();
                }
            });
            return true;
        }

        if (fileClipboard && fileClipboard.items.length > 0) {
            void pasteWebClipboard();
            return true;
        }

        return false;
    }, [fileClipboard, uploadFilesAndReveal, pasteWebClipboard]);

    React.useEffect(() => {
        const onPaste = (e: ClipboardEvent) => {
            // `paste` is not a key event, so it stays on window -- but it asks
            // the same ownership question the dispatcher answers.
            if (e.defaultPrevented || explorerScope.isBlocked()) return;
            if (isKeyboardEditableTarget(e.target)) return;

            if (handleClipboardPaste(e.clipboardData)) {
                e.preventDefault();
            }
        };

        window.addEventListener('paste', onPaste);
        return () => window.removeEventListener('paste', onPaste);
    }, [explorerScope, handleClipboardPaste]);

    const focusFileNavigator = (target: EventTarget | null) => {
        if (isKeyboardEditableTarget(target)) return;
        fileNavigatorRef.current?.focus({ preventScroll: true });
    };

    const isExplorerEmptyClickTarget = (target: EventTarget | null) => {
        return isFileNavigatorEmptyTarget(fileNavigatorRef.current, target);
    };

    const handleFileNavigatorMouseDownCapture = (e: React.MouseEvent<HTMLDivElement>) => {
        focusFileNavigator(e.target);

        if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return;
        if (!isExplorerEmptyClickTarget(e.target)) return;

        clearSelection();
    };

    const getFileById = (fileId: number | null | undefined) => {
        if (fileId == null) return null;
        return sortedFiles.find(file => file.id === fileId) ?? null;
    };

    const getKeyboardCursorFile = () => {
        return getFileById(keyboardFocusFileId) ?? (selectedFiles.length > 0 ? selectedFiles[selectedFiles.length - 1] : null);
    };

    const getSelectionAnchorFile = () => {
        return getFileById(selectionAnchorIdRef.current) ?? getKeyboardCursorFile() ?? (selectedFiles.length > 0 ? selectedFiles[0] : null);
    };

    const revealFileSelection = (file: Inode) => {
        selectSingleFile(file);
    };

    const focusFileWithoutSelection = (file: Inode) => {
        setKeyboardFocusFileId(file.id);
    };

    // FileGrid/FileList and their rows are memoized: they only skip re-rendering
    // while every callback prop keeps a stable identity. The handlers above are
    // recreated on each render of this (50-useState) component, so hand the
    // lists these stable wrappers instead of the raw functions or inline arrows.
    const stableFileClick = useEventCallback(handleFileClick);
    const stableFileDoubleClick = useEventCallback(handleDoubleClick);
    const stableFileContextMenu = useEventCallback(handleFileContextMenu);
    const stableFileFocus = useEventCallback(focusFileWithoutSelection);
    const stableSort = useEventCallback(handleSort);
    const stableDropToFolder = useEventCallback((inos: any[], target: Inode) => handleBatchMove(inos, target.id));
    const stableDropToCurrent = useEventCallback(handleDropToCurrent);
    const stableConfirmCreateItem = useEventCallback(() => { void confirmCreateItem(); });
    const stableCancelCreateItem = useEventCallback(() => setIsCreatingFolder(false));
    const stableSwipeDelete = useEventCallback((file: Inode) => handleDelete([file]));
    const stableSwipeClose = useEventCallback(() => rowSwipe.close());

    const selectRangeToFile = (targetFile: Inode, anchorFile = getSelectionAnchorFile()) => {
        cancelPendingSingleClick();
        if (!anchorFile) {
            revealFileSelection(targetFile);
            return;
        }

        selectionAnchorIdRef.current = anchorFile.id;

        const startIndex = sortedFiles.findIndex(file => file.id === anchorFile.id);
        const endIndex = sortedFiles.findIndex(file => file.id === targetFile.id);

        if (startIndex === -1 || endIndex === -1) {
            revealFileSelection(targetFile);
            return;
        }

        const start = Math.min(startIndex, endIndex);
        const end = Math.max(startIndex, endIndex);
        const range = sortedFiles.slice(start, end + 1);

        if (range.length <= 1) {
            revealFileSelection(targetFile);
            return;
        }

        setKeyboardFocusFileId(targetFile.id);
        activeSidebarDetailsUuidRef.current = null;
        setSelectedFiles(range);
        setSidebarOpen(true);
    };

    const getSequentialNavigationTarget = (
        direction: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
        currentFile: Inode | null
    ) => getSharedSequentialNavigationTarget(sortedFiles, direction, currentFile);

    const getGridNavigationTarget = (
        direction: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight',
        currentFile: Inode | null
    ) => getSharedGridNavigationTarget(sortedFiles, fileNavigatorRef.current, direction, currentFile);

    // Selection keys stay on the navigator: they only apply while the grid has
    // focus, and they need the selection state that surrounds this handler.
    // Running in the bubble phase, ahead of the dispatcher, means a
    // `preventDefault` here is enough to keep a key to ourselves.
    const handleFileNavigatorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.defaultPrevented || explorerScope.isBlocked()) return;
        if (isKeyboardEditableTarget(e.target)) return;
        cancelPendingSingleClick();

        const isModifierShortcut = (e.ctrlKey || e.metaKey) && !e.altKey;
        if (isModifierShortcut && !e.shiftKey) {
            const key = e.key.toLowerCase();
            if (key === 'a') {
                e.preventDefault();
                cancelPendingSingleClick();
                activeSidebarDetailsUuidRef.current = null;
                setSelectedFiles(sortedFiles);
                const anchorFile = sortedFiles[0] ?? null;
                const focusFile = sortedFiles[sortedFiles.length - 1] ?? null;
                selectionAnchorIdRef.current = anchorFile?.id ?? null;
                setKeyboardFocusFileId(focusFile?.id ?? null);
                setSidebarOpen(sortedFiles.length > 0);
                return;
            }

            if (key === 'c') {
                e.preventDefault();
                setClipboardFromSelection('copy');
                return;
            }

            if (key === 'x') {
                e.preventDefault();
                setClipboardFromSelection('cut');
                return;
            }
        }

        if (e.key === 'Delete' && selectedFiles.length > 0) {
            e.preventDefault();
            if (e.shiftKey) {
                void deleteImmediately(selectedFiles);
            } else {
                handleDelete(selectedFiles);
            }
            return;
        }

        // Plain Enter opens; Alt+Enter is the properties shortcut and belongs to
        // the explorer-wide listener.
        if (e.key === 'Enter' && !e.altKey) {
            const currentFile = getKeyboardCursorFile();
            if (!currentFile) return;

            e.preventDefault();
            handleDoubleClick(currentFile);
            return;
        }

        if (e.code === 'Space') {
            if (selectedPreviewableFile) {
                e.preventDefault();
                cancelPendingSingleClick();
                void handleDoubleClickRef.current(selectedPreviewableFile);
                return;
            }

            const currentFile = getKeyboardCursorFile();
            if (!currentFile) return;

            e.preventDefault();
            cancelPendingSingleClick();

            if (selectedFiles.some(file => file.id === currentFile.id)) {
                return;
            }

            if (selectedFiles.length === 0) {
                revealFileSelection(currentFile);
                return;
            }

            setKeyboardFocusFileId(currentFile.id);
            activeSidebarDetailsUuidRef.current = null;
            setSelectedFiles(prev => (prev.some(file => file.id === currentFile.id) ? prev : [...prev, currentFile]));
            if (selectionAnchorIdRef.current == null) {
                selectionAnchorIdRef.current = selectedFiles[0]?.id ?? currentFile.id;
            }
            setSidebarOpen(true);
            return;
        }

        if (e.key === 'Home' || e.key === 'End') {
            if (sortedFiles.length === 0) return;

            e.preventDefault();
            const target = e.key === 'Home' ? sortedFiles[0] : sortedFiles[sortedFiles.length - 1];

            if (e.shiftKey) {
                selectRangeToFile(target, getSelectionAnchorFile() ?? getKeyboardCursorFile() ?? target);
            } else if (e.ctrlKey || e.metaKey) {
                focusFileWithoutSelection(target);
            } else {
                revealFileSelection(target);
            }

            // Jumping to either end of a long listing is useless unless the
            // scroll position follows.
            scrollFileIntoView(target);
            return;
        }

        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        // Alt+arrow is history/parent navigation, owned by the explorer-wide
        // listener below - do not swallow it as a selection move.
        if (e.altKey) return;

        e.preventDefault();

        const currentFile = getKeyboardCursorFile();
        const nextFile = viewMode === 'list'
            ? getSequentialNavigationTarget(e.key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', currentFile)
            : getGridNavigationTarget(e.key as 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', currentFile);

        if (!nextFile) return;

        if (e.shiftKey) {
            selectRangeToFile(nextFile, getSelectionAnchorFile() ?? currentFile ?? nextFile);
            return;
        }

        if (e.ctrlKey || e.metaKey) {
            cancelPendingSingleClick();
            focusFileWithoutSelection(nextFile);
            return;
        }

        revealFileSelection(nextFile);
    };

    const handleGoUp = () => {
        if (pathStack.length <= 1) return;
        const parent = pathStack[pathStack.length - 2];
        handleNavigate(parent.id, parent.name, {
            dirToken: parent.id <= 1 ? null : String(parent.id),
        });
    };

    const focusSearchInput = () => {
        const input = searchInputRef.current;
        if (!input) return;
        input.focus({ preventScroll: true });
        input.select();
    };

    const startRenameFromKeyboard = () => {
        const target = getKeyboardCursorFile();
        if (!target) return false;
        setRenamingIno(target.id);
        setEditName(target.name);
        return true;
    };

    const openDetailsFromKeyboard = () => {
        const target = getKeyboardCursorFile();
        if (!target) return false;

        if (isMobile) {
            openMobileDetails(target);
            return true;
        }

        // Alt+Enter on a multi-selection shows the whole selection, matching the
        // way the sidebar already summarises several files at once.
        if (!selectedFiles.some(file => file.id === target.id)) {
            selectSingleFile(target);
        }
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
        'explorer.goUp': () => handleGoUp(),
        'explorer.historyBack': () => window.history.back(),
        'explorer.historyForward': () => window.history.forward(),
        'explorer.details': () => openDetailsFromKeyboard(),
        'explorer.rename': () => startRenameFromKeyboard(),
        'explorer.quickPreview': () => {
            if (!selectedPreviewableFile) return false;
            void handleDoubleClickRef.current(selectedPreviewableFile);
        },
    });

    return (
        <div
            className="animate-fade flex flex-col h-full gap-4"
            style={{ position: 'relative', height: '100%', minHeight: 0, overflow: 'hidden' }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            <AnimatePresence>
                {isDragging && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        style={{
                            position: 'absolute',
                            inset: 0,
                            background: 'var(--info-soft)',
                            border: '2px dashed var(--accent-primary)',
                            borderRadius: '16px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            zIndex: 100,
                            pointerEvents: 'none',
                            backdropFilter: 'blur(4px)'
                        }}
                    >
                        <div style={{
                            background: 'var(--surface-color)',
                            padding: '24px 40px',
                            borderRadius: '20px',
                            boxShadow: '0 20px 50px rgba(0,0,0,0.5)',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: '16px',
                            border: '1px solid var(--border-color)'
                        }}>
                            <div style={{
                                width: '64px',
                                height: '64px',
                                borderRadius: '32px',
                                background: 'var(--info-soft)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--accent-primary)'
                            }}>
                                <UploadCloud size={32} />
                            </div>
                            <span style={{ fontSize: '18px', fontWeight: 600 }}>{t('explorer.dropToUploadTo', { name: pathStack[pathStack.length - 1].name })}</span>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
            {/* Header Content Area */}
            <ExplorerToolbar
                onMenuClick={onMenuClick}
                onBack={handleBack}
                canBack={pathStack.length > 1}
                pathStack={pathStack}
                onNavigate={handleNavigate}
                onDropToFolder={(inos, targetIno) => handleBatchMove(inos, targetIno)}
                touchDropTargetIno={touchDropTargetIno}
                onCreateFile={handleCreateFile}
                onCreateFolder={handleCreateFolder}
                search={search}
                onSearchChange={setSearch}
                searchInputRef={searchInputRef}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                fileInputRef={fileInputRef}
                folderInputRef={folderInputRef}
                onUpload={(e) => {
                const files = e.currentTarget.files ? Array.from(e.currentTarget.files) : [];
                if (files.length > 0) {
                    void uploadFilesAndReveal(files);
                }
                e.currentTarget.value = '';
            }}
                isMobile={isMobile}
            />

            <div className="main-content-area flex-1 flex gap-6 overflow-hidden" style={{ minHeight: 0 }}>
                <div
                    ref={scrollContainerRef}
                    className="flex-1 overflow-auto flex flex-col"
                    style={{ minHeight: 0 }}
                >
                    {isMobile && (
                        <div className="flex items-center" style={{ padding: '12px 0', borderBottom: '1px solid var(--border-color)', flexShrink: 0, background: 'var(--bar-sunken)' }}>
                            <div className="flex-1" style={{ position: 'relative' }}>
                                <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                                <input
                                    ref={searchInputRef}
                                    type="text"
                                    placeholder={t('explorer.searchPlaceholder')}
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    className="w-full bg-surface"
                                    style={{
                                        border: '1px solid var(--border-color)',
                                        borderRadius: '10px',
                                        padding: '10px 12px 10px 38px',
                                        color: 'var(--text-primary)',
                                        fontSize: '14px',
                                        outline: 'none'
                                    }}
                                />
                            </div>
                        </div>
                    )}
                    <div
                        ref={fileNavigatorRef}
                        tabIndex={0}
                        onMouseDownCapture={handleFileNavigatorMouseDownCapture}
                        onKeyDown={handleFileNavigatorKeyDown}
                        style={{
                            flex: 1,
                            minHeight: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            outline: 'none'
                        }}
                    >
                        {viewMode === 'list' ? (
                            <FileList
                                files={sortedFiles}
                                selectedFiles={selectedFiles}
                                focusedFileId={keyboardFocusFileId}
                                sortConfig={sortConfig}
                                onSort={stableSort}
                                onFileClick={stableFileClick}
                                onFileDoubleClick={stableFileDoubleClick}
                                onFileContextMenu={stableFileContextMenu}
                                onFileFocus={stableFileFocus}
                                isCreatingFolder={isCreatingFolder}
                                createItemKind={createItemKind}
                                newFolderName={newFolderName}
                                setNewFolderName={setNewFolderName}
                                newFolderInputRef={newFolderInputRef}
                                onConfirmCreateFolder={stableConfirmCreateItem}
                                onCancelCreateFolder={stableCancelCreateItem}
                                onDropToFolder={stableDropToFolder}
                                onDropToCurrent={stableDropToCurrent}
                                loading={loading}
                                isMobile={isMobile}
                                selectionActive={touchSelectionActive}
                                touchDropTargetIno={touchDropTargetIno}
                                swipe={rowSwipe.state}
                                onSwipeClose={stableSwipeClose}
                                onSwipeDelete={stableSwipeDelete}
                            />
                        ) : (
                            <FileGrid
                                scrollContainerRef={scrollContainerRef}
                                files={sortedFiles}
                                selectedFiles={selectedFiles}
                                focusedFileId={keyboardFocusFileId}
                                loading={loading}
                                onFileClick={stableFileClick}
                                onFileDoubleClick={stableFileDoubleClick}
                                onFileContextMenu={stableFileContextMenu}
                                onFileFocus={stableFileFocus}
                                onDropToFolder={stableDropToFolder}
                                isCreatingFolder={isCreatingFolder}
                                createItemKind={createItemKind}
                                newFolderName={newFolderName}
                                setNewFolderName={setNewFolderName}
                                newFolderInputRef={newFolderInputRef}
                                onConfirmCreateFolder={stableConfirmCreateItem}
                                onCancelCreateFolder={stableCancelCreateItem}
                                isMobile={isMobile}
                                selectionActive={touchSelectionActive}
                                touchDropTargetIno={touchDropTargetIno}
                                onDropToCurrent={stableDropToCurrent}
                            />
                        )}
                    </div>
                </div>

                <AnimatePresence mode="wait">
                    {sidebarDetailsVisible && (
                        <React.Suspense fallback={null}>
                            <FileDetailsSidebar
                                selectedFiles={selectedFiles}
                                setSelectedFiles={setSelectedFiles}
                                onDelete={handleDelete}
                                onDownload={handleDownload}
                                downloadLoading={downloadLoading}
                                midiOptionsOpen={midiOptionsOpen}
                                setMidiOptionsOpen={setMidiOptionsOpen}
                                splitLoading={splitLoading}
                                onSplitPolyphony={handleSplitPolyphony}
                                onOpenUtaformatix={openUtaformatixModal}
                                onOpenConversion={() => {
                                    if (mediaConversionEnabled) {
                                        setConversionModalOpen(true);
                                    }
                                }}
                                onOpenImageUpscale={() => {
                                    if (imageUpscaleEnabled) {
                                        setImageUpscaleModalOpen(true);
                                    }
                                }}
                                onOpenEmulator={(file) => {
                                    openFullPreview(file, true);
                                }}
                                metadataLoading={metadataLoading}
                                richMetadata={richMetadata}
                                user={user}
                                onEditAcl={() => setAclDialogOpen(true)}
                                summaryStatus={summaryStatus}
                                aiIndexReport={aiIndexReport}
                                summaryLoading={summaryLoading}
                                showAiSummary={aiSummaryEnabled}
                                onOpenAiIndex={openAiIndexModal}
                                midiMenuRef={midiMenuRef as React.RefObject<HTMLDivElement>}
                                onStartRename={(file) => {
                                    setRenamingIno(file.id);
                                    setEditName(file.name);
                                }}
                                onMove={(files) => {
                                    setItemsToMove(files);
                                    setMoveToModalOpen(true);
                                }}
                                onShare={() => handleShare(selectedFiles[0])}
                                isMobile={isMobile}
                                mobileOpen={mobileInfoOpen}
                                onCloseMobile={() => setMobileInfoOpen(false)}
                            />
                        </React.Suspense>
                    )}
                </AnimatePresence >

                <React.Suspense fallback={null}>
                    {aiIndexModalOpen && (
                        <AiIndexModal
                            isOpen={aiIndexModalOpen}
                            onClose={() => {
                                setAiIndexModalOpen(false);
                                setAiIndexModalReport(null);
                                setAiIndexModalError(null);
                                setAiIndexModalLoading(false);
                                setAiIndexModalFileUuid(null);
                            }}
                            fileName={selectedFiles.length === 1 ? selectedFiles[0].name : null}
                            filePath={null}
                            report={aiIndexModalReport}
                            loading={aiIndexModalLoading}
                            error={aiIndexModalError}
                        />
                    )}
                </React.Suspense>

                {touchDragGhost && (
                    <div
                        ref={touchDragGhostRef}
                        style={{
                            position: 'fixed',
                            left: 0,
                            top: 0,
                            zIndex: 1200,
                            pointerEvents: 'none',
                            transform: `translate(${touchDragGhost.x}px, ${touchDragGhost.y}px)`
                        }}
                    >
                        <div
                            className="glass"
                            style={{
                                transform: 'translate(-50%, -130%)',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '8px 12px',
                                borderRadius: '10px',
                                background: 'rgba(30, 30, 46, 0.92)',
                                border: '1px solid var(--accent-primary)',
                                color: 'var(--on-solid)',
                                fontSize: '13px',
                                fontWeight: 600,
                                maxWidth: '200px',
                                whiteSpace: 'nowrap'
                            }}
                        >
                            <Move size={14} style={{ flexShrink: 0, color: 'var(--accent-primary)' }} />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {touchDragGhost.count === 1 ? touchDragGhost.label : touchDragGhost.count}
                            </span>
                        </div>
                    </div>
                )}
                {fileContextMenu && (
                    <FileContextMenu
                        file={fileContextMenu.file}
                        x={fileContextMenu.x}
                        y={fileContextMenu.y}
                        allowSharing={allowSharing}
                        showDetails={isMobile}
                        onRename={(file) => {
                            setRenamingIno(file.id);
                            setEditName(file.name);
                        }}
                        onDelete={(file) => handleDelete([file])}
                        onShare={handleShare}
                        onDetails={openMobileDetails}
                        onClose={() => setFileContextMenu(null)}
                    />
                )}
                {isMobile && selectedFiles.length >= 1 && (
                    <MobileActionToolbar
                        selectedFiles={selectedFiles}
                        onRename={(file) => {
                            setRenamingIno(file.id);
                            setEditName(file.name);
                        }}
                        onDownload={(files) => handleDownload(files)}
                        onMove={(files) => {
                            setItemsToMove(files);
                            setMoveToModalOpen(true);
                        }}
                        onDelete={(files) => handleDelete(files)}
                        onShare={handleShare}
                        allowSharing={allowSharing}
                        onInfo={openMobileDetails}
                        onClose={requestExitTouchSelection}
                    />
                )}


                {fullPreviewFile && (() => {
                    const previewableFiles = sortedFiles.filter(f => f.kind !== 'Directory');
                    const currentIndex = previewableFiles.findIndex(f => f.id === fullPreviewFile.id);
                    const hasPrev = currentIndex > 0;
                    const hasNext = currentIndex !== -1 && currentIndex < previewableFiles.length - 1;

                    const handlePrev = () => {
                        if (hasPrev) handleDoubleClick(previewableFiles[currentIndex - 1]);
                    };
                    const handleNext = () => {
                        if (hasNext) handleDoubleClick(previewableFiles[currentIndex + 1]);
                    };

                    return (
                        <React.Suspense fallback={null}>
                            <FullPreviewOverlay
                                file={fullPreviewFile}
                                onClose={requestCloseFullPreview}
                                onSave={handleSave}
                                saveLoading={saveLoading}
                                previewLoading={previewLoading}
                                editContent={editContent}
                                setEditContent={setEditContent}
                                archiveEntries={archiveEntries}
                                sidebarMediaPlaying={sidebarMediaPlaying}
                                setSidebarMediaPlaying={setSidebarMediaPlaying}
                                sidebarAudioRef={sidebarAudioRef as React.RefObject<HTMLAudioElement>}
                                sidebarVideoRef={sidebarVideoRef as React.RefObject<HTMLVideoElement>}
                                forceEmulatorActive={forceEmulatorActive}
                                setForceEmulatorActive={setForceEmulatorActive}
                                midiHandoff={midiHandoff}
                                setMidiHandoff={setMidiHandoff}
                                richMetadata={richMetadata}
                                onNext={handleNext}
                                onPrev={handlePrev}
                                hasNext={hasNext}
                                hasPrev={hasPrev}
                            />
                        </React.Suspense>
                    );
                })()}
                <AnimatePresence>
                    {aclDialogOpen && selectedFiles.length === 1 && (
                        <React.Suspense fallback={null}>
                            <AclEditor
                                fileId={selectedFiles[0].id}
                                initialAcl={selectedFiles[0].acl}
                                ownerUid={selectedFiles[0].owner_uid}
                                ownerGid={selectedFiles[0].owner_gid}
                                isDir={selectedFiles[0].kind === 'Directory'}
                                isAdmin={user?.uid === 0}
                                onClose={() => setAclDialogOpen(false)}
                                onSave={async () => {
                                    setAclDialogOpen(false);
                                    await refreshVisibleInode(selectedFiles[0].id);
                                    setSelectedFiles([]);
                                }}
                            />
                        </React.Suspense>
                    )}
                </AnimatePresence>

                {utaformatixModalMounted && (
                    <React.Suspense fallback={null}>
                        <UtaformatixModal
                            isOpen={utaformatixModalOpen}
                            onClose={() => setUtaformatixModalOpen(false)}
                            fileUuid={selectedFiles.length === 1 ? (selectedFiles[0].file_uuid || '') : (fullPreviewFile?.file_uuid || '')}
                            filename={selectedFiles.length === 1 ? selectedFiles[0].name : (fullPreviewFile?.name || '')}
                        />
                    </React.Suspense>
                )}
                <React.Suspense fallback={null}>
                    {conversionModalOpen && (
                        <ConversionModal
                            isOpen={conversionModalOpen}
                            onClose={() => setConversionModalOpen(false)}
                            files={selectedFiles}
                            richMetadata={selectedFiles.length === 1 ? richMetadata : null}
                        />
                    )}
                    {imageUpscaleModalOpen && (
                        <ImageUpscaleModal
                            isOpen={imageUpscaleModalOpen}
                            onClose={() => setImageUpscaleModalOpen(false)}
                            file={selectedFiles.length === 1 ? selectedFiles[0] : null}
                        />
                    )}
                </React.Suspense>
                <React.Suspense fallback={null}>
                    {deleteConfirmOpen && (
                        <DeleteConfirmModal
                            isOpen={deleteConfirmOpen}
                            onClose={() => setDeleteConfirmOpen(false)}
                            onConfirm={confirmDelete}
                            items={itemsToDelete}
                        />
                    )}
                    {!!(opsConflict || uploadConflict) && (
                        <ConflictModal
                            isOpen={!!(opsConflict || uploadConflict)}
                            onClose={() => {
                                setOpsConflict(null);
                                setUploadConflict(null);
                            }}
                            onResolve={(action) => {
                                if (opsConflict) opsConflict.onResolve(action === 'overwrite' ? 'overwrite' : 'cancel');
                                if (uploadConflict) uploadConflict.onResolve(action);
                            }}
                            itemName={opsConflict?.name || uploadConflict?.name || ''}
                        />
                    )}
                    {moveToModalOpen && (
                        <MoveToModal
                            isOpen={moveToModalOpen}
                            onClose={() => setMoveToModalOpen(false)}
                            onMove={(destIno) => handleBatchMove(itemsToMove.map(i => i.id), destIno)}
                        />
                    )}
                    {renamingIno !== null && (
                        <RenameModal
                            isOpen={renamingIno !== null}
                            onClose={() => setRenamingIno(null)}
                            initialName={editName}
                            onConfirm={async (newName: string) => {
                                if (renamingIno !== null) {
                                    await handleRename(renamingIno, newName);
                                }
                            }}
                        />
                    )}
                    {shareModalOpen && (
                        <ShareModal
                            isOpen={shareModalOpen}
                            onClose={() => setShareModalOpen(false)}
                            file={shareTarget}
                        />
                    )}
                </React.Suspense>
            </div >
        </div >
    );
};

export default FileExplorer;
