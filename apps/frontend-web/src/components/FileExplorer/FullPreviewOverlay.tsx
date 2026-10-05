import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Save, Clock, Globe, Download, ChevronLeft, ChevronRight, Layers, Play, Info, Image as ImageIcon, RotateCcw, RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FileIcon } from './Components/FileIcon';
import { Thumbnail } from './Components/Thumbnail';
import PreviewSourceMenu from './Viewers/Common/PreviewSourceMenu';
import MediaInfoSheet, {
    type PreviewPhotoDetail,
    type PreviewPhotoFace,
    type PreviewPhotoPerson,
} from './MediaInfoSheet';
import CloseConfirmModal from './Modals/CloseConfirmModal';
import type { ArchiveEntry } from './Viewers/ArchiveViewer';
import { findViewer, resolveViewerProps, type MidiHandoff } from './Viewers/Registry';
import { EmulatorFrame } from './Viewers/Common/EmulatorFrame';
import {
    toFiniteNumber,
    type PreviewOcrMetadata,
} from './utils/ocrRegions';
import ErrorBoundary from '../common/ErrorBoundary';
import ZoomablePreviewImage, { type OcrMetadataStatus } from './ZoomablePreviewImage';
import { ShareProvider } from './Viewers/Common/ShareProvider';
import { loadPreviewText, needsPreviewText, type PreviewText } from './utils/previewText';
import { MPEG_TS_SNIFF_BYTES, isMpegTsHead } from './utils/mpegTsSniff';
import { fetchHead } from '../../lib/rangeBuffer';
import ViewModeTabs from './Viewers/Common/ViewModeTabs';
import { useShortcutScope, useShortcuts } from '../../shortcuts';
import { useOptionalConfig } from '../../contexts/ConfigContext';
const GerberViewer = React.lazy(() => import('./Viewers/Specialized/GerberViewer'));
const VideoPlayer = React.lazy(() => import('./Viewers/Video/VideoPlayer'));
const ArchiveViewer = React.lazy(() => import('./Viewers/ArchiveViewer').then((module) => ({ default: module.ArchiveViewer })));
const MediaInfoPanel = React.lazy(() => import('./Viewers/Common/MediaInfoPanel'));

import {
    formatSize, isTextFile, isImageFile, isBrowserViewableImage, isAudioFile,
    isRomFile, isPotentiallyRom,
    isVideoFile, isArchiveFile, is3DFile, isBinaryFile, isSpecializedImageFile,
    getRomSystem, isLikelyBinary, isEpsFile,
    isBrowserPlayableVideo, isExifRotatableImage
} from '../../utils/fileUtils';
import type { Inode } from '../../types';
import { api, apiFetch } from '../../lib/api';
import { below } from '../../theme/breakpoints';

interface PreviewRichStream {
    codec_type?: string;
    width?: unknown;
    height?: unknown;
    avg_frame_rate?: unknown;
    r_frame_rate?: unknown;
    codec_long_name?: unknown;
    codec_name?: unknown;
    pix_fmt?: unknown;
    tags?: Record<string, unknown>;
    [key: string]: unknown;
}

interface PreviewRichMetadata {
    archive_type?: string | null;
    mime?: string | null;
    mime_type?: string | null;
    size?: number | null;
    format?: {
        tags?: Record<string, unknown>;
        duration?: unknown;
        size?: unknown;
        format_name?: unknown;
        [key: string]: unknown;
    };
    tags?: Record<string, unknown>;
    streams?: PreviewRichStream[];
    [key: string]: unknown;
}

type PhotoDetailLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

const EMPTY_ARCHIVE_ENTRIES: ArchiveEntry[] = [];

const SWIPE_NAV_MEDIA_QUERY = below('COMPACT');
const SWIPE_IGNORED_SELECTOR = [
    'input',
    'textarea',
    'select',
    'button',
    'a',
    'iframe',
    'canvas',
    'audio',
    '[contenteditable="true"]',
    '[role="button"]',
    '.monaco-editor',
    '.no-preview-swipe',
].join(',');


// Same grouping as the People chips in MediaInfoSheet: videos carry one face
// record per sampled frame, so face actions must target every record that
// resolves to the same person/cluster, not just the representative one.
const faceIdentityKey = (face: PreviewPhotoFace): string => (
    face.person_id != null
        ? `person:${face.person_id}`
        : face.effective_cluster_id != null
            ? `cluster:${face.effective_cluster_id}`
            : `face:${face.id}`
);

// Core Fallback Components
const TextEditor = React.lazy(() => import('./Viewers/Code/TextEditor'));
const BinaryPreview = React.lazy(() => import('./Viewers/Code/BinaryPreview'));
const AIChat = React.lazy(() => import('../AIChat/AIChat'));

interface FullPreviewOverlayProps {
    file?: Inode;
    fileUuid?: string;
    filename?: string;
    onClose: () => void;
    onSave?: () => boolean | void | Promise<boolean | void>;
    saveLoading?: boolean;
    previewLoading?: boolean;
    editContent?: string;
    setEditContent?: (content: string) => void;
    archiveEntries?: ArchiveEntry[];
    sidebarMediaPlaying?: boolean;
    setSidebarMediaPlaying?: (playing: boolean) => void;
    sidebarAudioRef?: React.RefObject<HTMLAudioElement>;
    sidebarVideoRef?: React.RefObject<HTMLVideoElement>;
    photoDetail?: PreviewPhotoDetail | null;
    onPhotoFaceSelect?: (personId: number | null, clusterId: number | null) => void;
    photoApiBase?: string;
    onPhotoFacesChanged?: () => void | Promise<void>;
    forceEmulatorActive?: boolean;
    setForceEmulatorActive?: (active: boolean) => void;
    midiHandoff?: MidiHandoff;
    setMidiHandoff?: (state: MidiHandoff) => void;
    richMetadata?: PreviewRichMetadata | null;
    shareToken?: string;
    shareSubPath?: string;
    shareParentUuid?: string;
    onNext?: () => void;
    onPrev?: () => void;
    hasNext?: boolean;
    hasPrev?: boolean;
    isPersistent?: boolean;
    hideCloseButton?: boolean;
    /** 写真検索から「当たった時刻」で開いたときの再生開始位置 (ミリ秒)。
     *  動画プレイヤーにだけ届き、資産を送ったら呼び出し側が null に戻す。 */
    videoStartMs?: number | null;
}

type TextEditorChangeMeta = {
    source?: 'local' | 'remote' | 'initial' | 'reset';
    isDirty?: boolean;
    savedContent?: string;
};

const FullPreviewOverlay: React.FC<FullPreviewOverlayProps> = (props) => {
    const { t } = useTranslation();
    const configContext = useOptionalConfig();
    const {
        file, fileUuid, filename, onClose, onSave, saveLoading, previewLoading,
        editContent, setEditContent, archiveEntries = EMPTY_ARCHIVE_ENTRIES,
        sidebarMediaPlaying, setSidebarMediaPlaying,
        sidebarAudioRef, sidebarVideoRef,
        photoDetail, onPhotoFaceSelect, photoApiBase = api.fs('photos'), onPhotoFacesChanged,
        forceEmulatorActive = false,
        midiHandoff, setMidiHandoff,
        richMetadata,
        shareToken, shareSubPath, shareParentUuid,
        onNext, onPrev, hasNext, hasPrev,
        isPersistent = false,
        hideCloseButton = false,
        videoStartMs = null,
    } = props;

    const actualFileUuid = file?.file_uuid || fileUuid || 'root';
    const actualFilename = file?.name || filename || 'File';
    const photoApiBasePath = photoApiBase.replace(/\/$/, '');
    const lookupPhotoFileUuid = file?.file_uuid || fileUuid || null;
    const photoDerivativeGenerationEnabled = configContext?.config?.photo_derivative_generation_enabled ?? true;
    const photoHeicHighQualityEnabled = configContext?.config?.photo_heic_high_quality_enabled ?? true;

    const fullscreenMediaContainerRef = useRef<HTMLDivElement>(null);
    const legacyMediaContainerRef = useRef<HTMLDivElement>(null);
    const sidebarMediaPlayingRef = useRef(sidebarMediaPlaying);
    const [localEditContent, setLocalEditContent] = useState<string | undefined>(undefined);
    // What the head read found for one file. It only counts while its key
    // matches, so switching files reads as "not loaded yet" without a reset.
    const [rawText, setRawText] = useState<{ key: string; result: PreviewText | { kind: 'error' } } | null>(null);
    const [localRichMetadata, setLocalRichMetadata] = useState<PreviewRichMetadata | null>(null);
    const finalRichMetadata = richMetadata || localRichMetadata;
    // findViewer indexes by extension, but the memo still matters: it also
    // keeps the returned object identity stable across renders.
    const matchedViewer = React.useMemo(
        () => findViewer(actualFilename, finalRichMetadata),
        [actualFilename, finalRichMetadata]
    );
    // `.ts` is TypeScript and MPEG-TS at once: the first packets decide
    // (mpegTsSniff.ts). Until they are in, it is neither.
    const contentKey = `${actualFileUuid}\u0000${shareToken ?? ''}\u0000${shareSubPath ?? ''}`;
    const sniffsVideo = isVideoFile(actualFilename) && isTextFile(actualFilename);
    const [videoSniff, setVideoSniff] = useState<{ key: string; video: boolean } | null>(null);
    const sniffedVideo = sniffsVideo ? (videoSniff?.key === contentKey ? videoSniff.video : null) : null;
    const showsAsVideo = isVideoFile(actualFilename) && (!sniffsVideo || sniffedVideo === true);
    // The video page is for what the generic player plays. A video extension
    // that has a viewer of its own (swf, .dv, flv / m2ts / mts, an audio-only
    // webm) goes to that viewer: the page used to take every video extension
    // before the registry was asked (PA-319).
    const hasDedicatedViewer = Boolean(matchedViewer && matchedViewer.id !== 'video-native');
    const hasInlineMediaPage = (isImageFile(actualFilename) && !isSpecializedImageFile(actualFilename))
        || (showsAsVideo && !hasDedicatedViewer);
    const [localOcrMetadata, setLocalOcrMetadata] = useState<PreviewOcrMetadata | null>(null);
    const [localOcrMetadataStatus, setLocalOcrMetadataStatus] = useState<OcrMetadataStatus>('idle');
    const [localPhotoDetail, setLocalPhotoDetail] = useState<PreviewPhotoDetail | null>(null);
    const [actionPhotoDetail, setActionPhotoDetail] = useState<{
        fileUuid: string;
        detail: PreviewPhotoDetail;
    } | null>(null);
    const [localPhotoDetailStatus, setLocalPhotoDetailStatus] = useState<PhotoDetailLoadStatus>('idle');
    const [localArchiveEntries, setLocalArchiveEntries] = useState<ArchiveEntry[]>(EMPTY_ARCHIVE_ENTRIES);
    const [isDirty, setIsDirty] = useState(false);
    // Viewers that persist their own (non-text) document register a save
    // callback here so the unsaved-changes close dialog can save through them.
    const customSaveRef = useRef<(() => Promise<boolean>) | null>(null);
    const registerSaveHandler = useCallback((handler: (() => Promise<boolean>) | null) => {
        customSaveRef.current = handler;
    }, []);
    const [collabPeerCount, setCollabPeerCount] = useState(1);
    const [isAiChatOpen, setIsAiChatOpen] = useState(false);
    const [isCloseModalOpen, setIsCloseModalOpen] = useState(false);
    // "Save and close" (PA-40): closes only once the save went through. A
    // failed save used to close the preview anyway and throw the edit away.
    const [closeSave, setCloseSave] = useState<'idle' | 'saving' | 'failed'>('idle');
    const [zipRomSystem, setZipRomSystem] = useState<string | null>(null);
    const [direction, setDirection] = useState(0);
    const [previewSection, setPreviewSection] = useState<'media' | 'info'>('media');
    const [isRotating, setIsRotating] = useState(false);
    const [rotationDegrees, setRotationDegrees] = useState(0);
    // The photo's orientation when this session's first rotation was made.
    // The info sheet adds the session's turns to this, not to the orientation
    // it is showing now: once the server has rotated the photo, a refreshed
    // detail already includes them, and adding them again doubled the turn
    // (PA-148).
    const [rotationBaseOrientation, setRotationBaseOrientation] = useState<string | null>(null);
    const neutralPreviewUrlRef = useRef<string | null>(null);
    const sessionRotatedRef = useRef(false);
    const photoDetailLoadKeyRef = useRef<string | null>(null);
    const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
    const previewSectionRef = useRef<'media' | 'info'>('media');
    const previewSectionSyncTimerRef = useRef<number | null>(null);
    const previewScrollContainerRef = useRef<HTMLDivElement>(null);
    const previewMediaSectionRef = useRef<HTMLElement | null>(null);
    const previewInfoSectionRef = useRef<HTMLDivElement>(null);
    const previewPageDragRef = useRef<{ pointerId: number; startY: number; startScrollTop: number } | null>(null);
    const savedEditContentRef = useRef<string | null>(null);
    const latestEditContentRef = useRef<string | undefined>(undefined);
    
    // Use a state that can be initialized from props but also updated by effects
    const [previewMode, setPreviewMode] = useState<'default' | 'gerber'>(() => {
        if (richMetadata?.archive_type === 'gerber') return 'gerber';
        return 'default';
    });
    const [showOriginalPreview, setShowOriginalPreview] = useState(false);
    const ocrMetadataCacheRef = useRef(new Map<string, PreviewOcrMetadata | null>());
    const ocrMetadataRequestIdRef = useRef(0);
    const activeOcrMetadataUuidRef = useRef<string | null>(null);
    
    const isShareMode = !!shareToken;
    const aiChatFileUuid = actualFileUuid && actualFileUuid !== 'root' ? actualFileUuid : undefined;
    const canOpenAiChat = !isShareMode && Boolean(aiChatFileUuid);


    const isPhysicalStorage = file?.storage_mode === 'FileSystem' || (!file && actualFileUuid && /^\d+$/.test(actualFileUuid));
    const canDownloadContent = actualFileUuid !== 'root';

    const resolveUrl = useCallback((type: 'content' | 'thumbnail' | 'metadata' | 'ocr' | 'archive' | 'rom-detect' = 'content') => {
        if (type === 'thumbnail' && isPhysicalStorage) {
            return ''; // Do not request thumbnails for physical storage
        }
        if (shareToken) {
            const sub = type === 'rom-detect'
                ? 'rom/detect'
                : (type === 'archive'
                    ? 'archive/contents'
                    : (type === 'metadata'
                        ? 'metadata/rich'
                        : (type === 'ocr'
                            ? 'metadata/ocr'
                            : type)));
            let url = api.public(`shares/${shareToken}/${sub}`);
            const uuid = actualFileUuid?.trim();
            if (uuid) {
                url += `?uuid=${encodeURIComponent(uuid)}`;
            }
            return url;
        }
        const sub = type === 'rom-detect'
            ? 'rom/detect'
            : (type === 'archive'
                ? 'archive/contents'
                : (type === 'metadata'
                    ? 'metadata/rich'
                    : (type === 'ocr'
                        ? 'metadata/ocr'
                        : (type === 'content' ? '' : type))));
        return api.fs(`files/${actualFileUuid}${sub ? '/' + sub : ''}`);
    }, [actualFileUuid, isPhysicalStorage, shareToken]);

    // A `.ts`: read its first packets once per file (PA-319).
    useEffect(() => {
        if (!sniffsVideo || (!actualFileUuid && !shareToken)) return;
        if (videoSniff?.key === contentKey) return;
        const controller = new AbortController();
        void fetchHead(resolveUrl('content'), MPEG_TS_SNIFF_BYTES, { signal: controller.signal })
            .then(head => setVideoSniff({ key: contentKey, video: isMpegTsHead(head.bytes) }))
            .catch(() => {
                // Unreadable: the text path reports the error properly.
                if (!controller.signal.aborted) setVideoSniff({ key: contentKey, video: false });
            });
        return () => controller.abort();
    }, [actualFileUuid, contentKey, resolveUrl, shareToken, sniffsVideo, videoSniff?.key]);

    const getCurrentMediaEl = useCallback(() =>
        sidebarAudioRef?.current || sidebarVideoRef?.current, [sidebarAudioRef, sidebarVideoRef]);

    const handleLoadOriginalPreview = useCallback(() => {
        setShowOriginalPreview(true);
    }, []);

    const rotationEnabled = !isShareMode && isExifRotatableImage(actualFilename);

    // Rotation is applied client-side only (a CSS transform on the already-loaded
    // bytes) and the delta is sent to the server in the background, which rewrites
    // the original's EXIF tag and regenerates derivatives. Nothing is refetched in
    // this session — the next natural load simply shows the server-side data.
    //
    // One rotation at a time, whichever control asks: the buttons, r / Shift+R
    // and the pinch gesture all come through here. The guard used to sit in
    // front of the buttons and keys only, so a pinch could send a second
    // request while the first was in flight (PA-149). Returns whether the
    // rotation was taken, so the gesture can settle back when it was not.
    const rotationInFlightRef = useRef<string | null>(null);
    // The detail as of the last render, for rotateBy (defined before it).
    const finalPhotoDetailRef = useRef<PreviewPhotoDetail | null | undefined>(null);
    const rotateBy = useCallback((deltaDegrees: number): boolean => {
        const uuid = actualFileUuid?.trim();
        if (!uuid || uuid === 'root' || isShareMode) return false;
        if (rotationInFlightRef.current === uuid) return false;
        rotationInFlightRef.current = uuid;
        if (!sessionRotatedRef.current) {
            // The info sheet counts this session's turns from the orientation
            // the photo had before them (PA-148).
            setRotationBaseOrientation(finalPhotoDetailRef.current?.asset?.orientation ?? null);
        }
        sessionRotatedRef.current = true;
        setRotationDegrees((prev) => (((prev + deltaDegrees) % 360) + 360) % 360);
        setIsRotating(true);
        void (async () => {
            try {
                await apiFetch(api.fs(`files/${encodeURIComponent(uuid)}/rotate`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ delta_degrees: deltaDegrees }),
                    credentials: 'include',
                });
            } catch (e) {
                console.error('Failed to rotate image:', e);
                // Only while the same file is open: the reset on a file change
                // clears the ref.
                if (rotationInFlightRef.current === uuid) {
                    setRotationDegrees((prev) => (((prev - deltaDegrees) % 360) + 360) % 360);
                }
            } finally {
                if (rotationInFlightRef.current === uuid) {
                    rotationInFlightRef.current = null;
                    setIsRotating(false);
                }
            }
        })();
        return true;
    }, [actualFileUuid, isShareMode]);

    const requestOcrMetadata = useCallback(() => {
        const uuid = actualFileUuid?.trim();
        if (!uuid || uuid === 'root') return;

        const cached = ocrMetadataCacheRef.current.get(uuid);
        if (cached !== undefined) {
            activeOcrMetadataUuidRef.current = uuid;
            setLocalOcrMetadata(cached);
            setLocalOcrMetadataStatus(cached ? 'ready' : 'empty');
            return;
        }

        if (localOcrMetadataStatus === 'loading' && activeOcrMetadataUuidRef.current === uuid) {
            return;
        }

        const requestId = ++ocrMetadataRequestIdRef.current;
        activeOcrMetadataUuidRef.current = uuid;
        setLocalOcrMetadataStatus('loading');

        void (async () => {
            try {
                const response = await apiFetch(resolveUrl('ocr'));
                if (ocrMetadataRequestIdRef.current !== requestId || activeOcrMetadataUuidRef.current !== uuid) {
                    return;
                }

                if (response.status === 204) {
                    ocrMetadataCacheRef.current.set(uuid, null);
                    setLocalOcrMetadata(null);
                    setLocalOcrMetadataStatus('empty');
                    return;
                }

                const text = await response.text();
                if (!text.trim()) {
                    ocrMetadataCacheRef.current.set(uuid, null);
                    setLocalOcrMetadata(null);
                    setLocalOcrMetadataStatus('empty');
                    return;
                }

                const data = JSON.parse(text) as PreviewOcrMetadata;
                ocrMetadataCacheRef.current.set(uuid, data);
                setLocalOcrMetadata(data);
                setLocalOcrMetadataStatus('ready');
            } catch (error) {
                if (ocrMetadataRequestIdRef.current === requestId && activeOcrMetadataUuidRef.current === uuid) {
                    setLocalOcrMetadataStatus('error');
                }
                console.error('Failed to fetch OCR metadata:', error);
            }
        })();
    }, [actualFileUuid, localOcrMetadataStatus, resolveUrl]);

    const handlePreviewVideoPlayStateChange = useCallback((playing: boolean) => {
        setSidebarMediaPlaying?.(playing);
    }, [setSidebarMediaPlaying]);

    useEffect(() => {
        let cancelled = false;
        if (archiveEntries.length > 0) {
            setLocalArchiveEntries(archiveEntries);
            return;
        }

        if (isArchiveFile(actualFilename) && (actualFileUuid || isShareMode)) {
            (async () => {
                try {
                    const res = await apiFetch(resolveUrl('archive'));
                    if (res.ok) {
                        const data = await res.json();
                        if (!cancelled) setLocalArchiveEntries(data);
                    }
                } catch (e) {
                    console.error('Failed to fetch archive contents:', e);
                }
            })();
        }

        return () => { cancelled = true; };
    }, [actualFileUuid, actualFilename, archiveEntries, isShareMode, resolveUrl, shareToken, shareSubPath]);

    useEffect(() => {
        setShowOriginalPreview(false);
        setRotationDegrees(0);
        setIsRotating(false);
        setRotationBaseOrientation(null);
        rotationInFlightRef.current = null;
        sessionRotatedRef.current = false;
        neutralPreviewUrlRef.current = null;
    }, [actualFileUuid]);

    useEffect(() => {
        let cancelled = false;
        if (richMetadata) return;

        if (actualFileUuid || isShareMode) {
            (async () => {
                try {
                    const res = await apiFetch(resolveUrl('metadata'));
                    if (res.ok) {
                        const text = await res.text();
                        if (text && !cancelled) {
                            try {
                                const data = JSON.parse(text);
                                setLocalRichMetadata(data);
                            } catch (e) {
                                console.warn('Invalid rich metadata JSON:', e);
                            }
                        }
                    }
                } catch (e) {
                    console.error('Failed to fetch rich metadata:', e);
                }
            })();
        }

        return () => { cancelled = true; };
    }, [actualFileUuid, isShareMode, resolveUrl, richMetadata, shareToken, shareSubPath]);

    useEffect(() => {
        sidebarMediaPlayingRef.current = sidebarMediaPlaying;
    }, [sidebarMediaPlaying]);

    useEffect(() => {
        const mediaEl = sidebarAudioRef?.current || sidebarVideoRef?.current;
        const timeoutId = window.setTimeout(() => {
            const wasPlaying = sidebarMediaPlayingRef.current;
            const container = hasInlineMediaPage ? fullscreenMediaContainerRef.current : legacyMediaContainerRef.current;
            if (!container) return;
            const el = mediaEl;
            if (el) {
                container.appendChild(el);
                if (el instanceof HTMLVideoElement) {
                    el.style.width = '100%';
                    el.style.height = '100%';
                    el.style.objectFit = 'contain';
                    el.style.display = 'block';
                    el.style.borderRadius = '0';
                } else {
                    el.style.width = '100%';
                    el.style.maxWidth = '600px';
                    el.style.display = 'block';
                }
                if (wasPlaying) {
                    el.play().then(() => {
                        if (!sidebarMediaPlayingRef.current) {
                            setSidebarMediaPlaying?.(true);
                        }
                    }).catch(() => {
                        if (sidebarMediaPlayingRef.current) {
                            setSidebarMediaPlaying?.(false);
                        }
                    });
                } else {
                    const nextPlaying = !el.paused;
                    if (nextPlaying !== sidebarMediaPlayingRef.current) {
                        setSidebarMediaPlaying?.(nextPlaying);
                    }
                }
            }
        }, 50);

        return () => {
            window.clearTimeout(timeoutId);
            const el = mediaEl;
            if (el) {
                el.style.width = '100%';
                el.style.height = '';
                el.style.maxWidth = '';
                el.style.maxHeight = '';
                el.style.borderRadius = '8px';
                el.style.display = (el instanceof HTMLVideoElement) ? 'block' : 'none';
            }
        };
    }, [hasInlineMediaPage, sidebarAudioRef, sidebarVideoRef, setSidebarMediaPlaying]);

    const shouldWarnOnUnsaved = isDirty && collabPeerCount <= 1;

    const markContentSaved = useCallback((savedContent?: string) => {
        if (savedContent !== undefined) {
            savedEditContentRef.current = savedContent;
        }
        const latestContent = latestEditContentRef.current;
        setIsDirty(savedContent !== undefined && latestContent !== undefined ? latestContent !== savedContent : false);
    }, []);

    const saveCurrentContent = useCallback(async () => {
        if (customSaveRef.current) {
            const ok = await customSaveRef.current();
            if (ok) setIsDirty(false);
            return ok;
        }
        if (!onSave) return false;
        const contentBeingSaved = latestEditContentRef.current;
        const result = await onSave();
        if (result === false) return false;
        markContentSaved(contentBeingSaved);
        return true;
    }, [markContentSaved, onSave]);


    const handlePrev = React.useCallback(() => {
        if (shouldWarnOnUnsaved) {
            if (!window.confirm(t('preview.discardChangesConfirm', "未保存の変更があります。破棄して移動しますか？"))) return;
        }
        setDirection(-1);
        onPrev?.();
    }, [onPrev, shouldWarnOnUnsaved, t]);

    const handleNext = React.useCallback(() => {
        if (shouldWarnOnUnsaved) {
            if (!window.confirm(t('preview.discardChangesConfirm', "未保存の変更があります。破棄して移動しますか？"))) return;
        }
        setDirection(1);
        onNext?.();
    }, [onNext, shouldWarnOnUnsaved, t]);

    const handleClose = useCallback(() => {
        if (hideCloseButton) return;
        if (shouldWarnOnUnsaved) {
            setCloseSave('idle');
            setIsCloseModalOpen(true);
            return;
        }
        setIsDirty(false);
        onClose();
    }, [hideCloseButton, onClose, shouldWarnOnUnsaved]);

    const variants = {
        enter: (direction: number) => ({
            x: direction > 0 ? "100%" : (direction < 0 ? "-100%" : 0)
        }),
        center: {
            zIndex: 1,
            x: 0
        },
        exit: (direction: number) => ({
            zIndex: 0,
            x: direction < 0 ? "100%" : (direction > 0 ? "-100%" : 0)
        })
    };

    // The preview owns the keyboard while it is open: the `preview` scope is
    // exclusive, so the explorer underneath is never consulted and no longer
    // needs a `if (fullPreviewFile) return;` guard of its own. Modals opened
    // from inside the preview (the editor's shortcut sheet, the face-action
    // menus) register their own `modal` scope and take it from here.
    const previewScope = useShortcutScope('preview', { exclusive: true });

    // File navigation is `whenFocused: 'controls'`, so it survives a focused
    // player or toolbar button and only steps aside for actual typing. The
    // players give the left / right arrows up entirely for this.
    //
    // The one exception the registry cannot express: a focused slider (seek
    // bar, volume) moves by arrow key and must keep them.
    const focusedSliderOwnsArrows = () => document.activeElement instanceof HTMLInputElement
        && document.activeElement.type === 'range';

    const stepFile = (forward: boolean) => {
        if (forward ? !hasNext : !hasPrev) return false;
        if (forward) handleNext();
        else handlePrev();
        return true;
    };

    useShortcuts(previewScope, {
        'preview.close': () => {
            if (isCloseModalOpen) {
                // Not while a save is running: its result decides whether to close.
                if (closeSave !== 'saving') setIsCloseModalOpen(false);
                return;
            }
            // Leaving a fullscreen player shouldn't also close the preview.
            if (document.fullscreenElement) {
                void document.exitFullscreen?.();
                return;
            }
            handleClose();
        },
        'preview.prevFile': () => stepFile(false),
        'preview.nextFile': () => stepFile(true),
        'preview.prev': () => !focusedSliderOwnsArrows() && stepFile(false),
        'preview.next': () => !focusedSliderOwnsArrows() && stepFile(true),
        // The toolbar buttons are disabled mid-flight; the keys decline to match,
        // so holding `r` cannot stack rotate requests on the server.
        'preview.rotateRight': () => {
            if (!rotationEnabled || !rotateBy(90)) return false;
        },
        'preview.rotateLeft': () => {
            if (!rotationEnabled || !rotateBy(-90)) return false;
        },
        'preview.toggleInfo': () => handleToggleInlineInfo(),
        'preview.download': () => triggerDownload(),
        'preview.togglePlay': () => {
            if (actualFilename.toLowerCase().endsWith('.mid')) return false;
            if (isTextFile(actualFilename)) return false;

            const el = getCurrentMediaEl();
            // Still swallow the key with no media element: the page behind the
            // preview must not scroll.
            if (!el) return;

            if (el.paused) {
                el.play().catch(() => { });
                setSidebarMediaPlaying?.(true);
            } else {
                el.pause();
                setSidebarMediaPlaying?.(false);
            }
        },
        'preview.save': () => {
            if (!onSave || isShareMode) return false;
            if (!isTextFile(actualFilename) && !actualFilename.toLowerCase().endsWith('.drawio')) return false;
            if (isDirty) void saveCurrentContent();
        },
        'preview.toggleAiChat': () => {
            if (!canOpenAiChat) return false;
            setIsAiChatOpen((current) => !current);
        },
    });

    useEffect(() => {
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            if (shouldWarnOnUnsaved) {
                e.preventDefault();
                e.returnValue = '';
            }
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [shouldWarnOnUnsaved]);

    useEffect(() => {
        setIsDirty(false);
        setCollabPeerCount(1);
        setLocalEditContent(undefined);
        setLocalRichMetadata(null);
        setLocalOcrMetadata(null);
        setLocalOcrMetadataStatus('idle');
        ocrMetadataRequestIdRef.current += 1;
        activeOcrMetadataUuidRef.current = null;
        setLocalPhotoDetail(null);
        setLocalPhotoDetailStatus('idle');
        photoDetailLoadKeyRef.current = null;
        setLocalArchiveEntries(archiveEntries.length > 0 ? archiveEntries : []);
        setZipRomSystem(null);
        savedEditContentRef.current = null;
        latestEditContentRef.current = undefined;
    }, [actualFileUuid, archiveEntries, shareSubPath]);

    useEffect(() => {
        let cancelled = false;
        const lower = actualFilename.toLowerCase();
        if (!actualFileUuid || !lower.endsWith('.zip')) {
            setZipRomSystem(null);
            return;
        }

        (async () => {
            try {
                const res = await apiFetch(resolveUrl('rom-detect'));
                const data = await res.json();
                if (!cancelled) {
                    const detectedSystem = typeof data?.system === 'string' && data.system.trim()
                        ? data.system.trim()
                        : null;
                    setZipRomSystem(!data?.is_mame_rom && detectedSystem ? detectedSystem : null);
                }
            } catch {
                if (!cancelled) setZipRomSystem(null);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [actualFileUuid, actualFilename, resolveUrl]);

    const handleDiscardAndClose = () => {
        setIsDirty(false);
        setIsCloseModalOpen(false);
        onClose();
    };

    const handleSaveAndClose = async () => {
        if (closeSave === 'saving') return;
        if (onSave || customSaveRef.current) {
            setCloseSave('saving');
            const saved = await saveCurrentContent().catch(() => false);
            if (!saved) {
                setCloseSave('failed');
                return;
            }
        }
        setCloseSave('idle');
        setIsCloseModalOpen(false);
        onClose();
    };

    const handleTextEditorChange = useCallback((val: string, meta?: TextEditorChangeMeta) => {
        latestEditContentRef.current = val;
        if (setEditContent) setEditContent(val);
        else setLocalEditContent(val);

        if (typeof meta?.savedContent === 'string') {
            savedEditContentRef.current = meta.savedContent;
        }

        if (typeof meta?.isDirty === 'boolean') {
            setIsDirty(meta.isDirty);
            return;
        }

        if (meta?.source === 'initial' || meta?.source === 'reset') {
            savedEditContentRef.current = val;
            setIsDirty(false);
            return;
        }

        if (meta?.source === 'local' || meta?.source === 'remote') {
            const savedContent = savedEditContentRef.current;
            setIsDirty(savedContent === null ? true : val !== savedContent);
        }
    }, [setEditContent]);

    // The body is read here and nowhere else: the explorer used to read it
    // too, in full, for every disk image and model it opened
    // (virtual-disk-preview-oom-2026-09-29.md). Only the head is read to tell
    // text from binary, and text only up to a cap (previewText.ts). A parent
    // that owns the content (the explorer, for saving) gets it through
    // `setEditContent` exactly as the editor's edits reach it.
    const wantsRawText = React.useMemo(
        () => {
            // A `.ts` that is not a transport stream is source text.
            if (sniffsVideo) return sniffedVideo === false;
            const viewer = findViewer(actualFilename, richMetadata);
            return needsPreviewText(actualFilename, Boolean(viewer), Boolean(viewer?.acceptsText));
        },
        [actualFilename, richMetadata, sniffsVideo, sniffedVideo]
    );
    const rawTextKey = contentKey;
    const rawTextLoadedKey = rawText?.key;
    useEffect(() => {
        if (!wantsRawText) return;
        if (!actualFileUuid && !shareToken) return;
        if (rawTextLoadedKey === rawTextKey) return;

        const controller = new AbortController();
        void (async () => {
            let result: PreviewText | { kind: 'error' };
            try {
                result = await loadPreviewText(resolveUrl('content'), { signal: controller.signal });
            } catch (e) {
                if (controller.signal.aborted) return;
                console.error('Failed to self-fetch content:', e);
                result = { kind: 'error' };
            }
            if (controller.signal.aborted) return;
            const text = result.kind === 'text'
                ? result.text
                : (result.kind === 'error' ? 'Failed to load content.' : '');
            if (setEditContent) setEditContent(text);
            else setLocalEditContent(text);
            setRawText({ key: rawTextKey, result });
        })();

        return () => controller.abort();
    }, [actualFileUuid, rawTextKey, rawTextLoadedKey, resolveUrl, setEditContent, shareToken, wantsRawText]);

    const handleSaveWrapper = () => {
        void saveCurrentContent();
    };

    const finalOcrMetadata = localOcrMetadata;
    const finalPhotoDetail = actionPhotoDetail?.fileUuid === lookupPhotoFileUuid
        ? actionPhotoDetail.detail
        : (photoDetail ?? localPhotoDetail);
    useEffect(() => {
        finalPhotoDetailRef.current = finalPhotoDetail;
    }, [finalPhotoDetail]);
    const filePreviewUrls = file as (Inode & { preview_url?: string | null; thumbnail_url?: string | null }) | undefined;
    const photoPreviewUrl = finalPhotoDetail?.asset?.preview_url || filePreviewUrls?.preview_url || null;
    const photoPreviewPosterUrl = finalPhotoDetail?.asset?.thumbnail_url || filePreviewUrls?.thumbnail_url || null;
    const photoHighQualityUrl = finalPhotoDetail?.asset?.high_quality_url || null;
    const photoPreviewDerivativeStatus = (finalPhotoDetail?.asset?.derivative_status || '').toLowerCase();
    const hasPreviewSource = photoDerivativeGenerationEnabled
        && photoPreviewDerivativeStatus === 'ready'
        && Boolean(photoPreviewUrl);
    const shouldDeferOriginalImageLoad = photoDetail === undefined
        && Boolean(lookupPhotoFileUuid && hasInlineMediaPage)
        && (photoDetailLoadKeyRef.current !== lookupPhotoFileUuid || localPhotoDetailStatus === 'loading');
    const isHeicImage = /\.(heic|heif)$/i.test(actualFilename);
    const canLoadHeicHighQuality = isHeicImage
        && photoHeicHighQualityEnabled
        && Boolean(photoHighQualityUrl);
    const canLoadOriginalPreview = showsAsVideo
        || isBrowserViewableImage(actualFilename)
        || canLoadHeicHighQuality;
    const previewSourceVisible = hasPreviewSource && !showOriginalPreview;
    const showPreviewSourceMenu = previewSourceVisible && canLoadOriginalPreview;
    // Only ever point at a derivative the pipeline has finished. Requesting one
    // early used to be what generated it, so every stalled retry started
    // another full transcode of the same file
    // (media-job-queue-2026-09-16.md); the server now answers 404
    // until it is ready and the photo event tells us when that is.
    const readyPreviewUrl = hasPreviewSource ? photoPreviewUrl : null;
    const previewSourceUrl = readyPreviewUrl || undefined;
    const imageFallbackUrl = (((!isBrowserViewableImage(actualFilename) && !isEpsFile(actualFilename)) || isEpsFile(actualFilename))
        ? resolveUrl('thumbnail')
        : resolveUrl('content'));
    const imageHighResolutionUrl = canLoadHeicHighQuality
        ? photoHighQualityUrl
        : imageFallbackUrl;
    // Once the user rotates, freeze the preview URL the viewer is showing for the
    // rest of this file's session. Rotation regenerates the server derivative, and
    // SSE/asset updates deliver a new versioned preview_url; loading those
    // rotation-baked bytes underneath the still-applied CSS rotation would
    // double-rotate the image (and flash a reload). The frozen bytes plus the CSS
    // delta always show the correct orientation; fresh derivatives are picked up
    // the next time the file is opened.
    if (!sessionRotatedRef.current) {
        neutralPreviewUrlRef.current = readyPreviewUrl;
    }
    const imagePreviewUrl = (sessionRotatedRef.current ? neutralPreviewUrlRef.current : readyPreviewUrl) || undefined;
    const richMetadataSize = toFiniteNumber(finalRichMetadata?.size) ?? toFiniteNumber(finalRichMetadata?.format?.size);
    useEffect(() => {
        if (finalRichMetadata?.archive_type === 'gerber') {
            setPreviewMode('gerber');
        }
    }, [finalRichMetadata?.archive_type]);
    const fileMetadata = file as (Inode & { mime?: string | null; mime_type?: string | null }) | undefined;
    const metadata = {
        name: actualFilename,
        size: finalPhotoDetail?.asset?.size ?? richMetadataSize ?? file?.size ?? 0,
        mime: finalPhotoDetail?.asset?.mime || finalRichMetadata?.mime || finalRichMetadata?.mime_type || fileMetadata?.mime || fileMetadata?.mime_type || '',
        width: finalPhotoDetail?.asset?.width ?? null,
        height: finalPhotoDetail?.asset?.height ?? null,
        durationMs: finalPhotoDetail?.asset?.duration_ms ?? null,
        mediaType: finalPhotoDetail?.asset?.media_type || (showsAsVideo ? 'video' : (isImageFile(actualFilename) ? 'image' : null)),
    };
    const previewStorageMode = file?.storage_mode;
    const mediaInfoFaceThumbnailUrl = shareToken
        ? (faceId: number) => api.public(`shares/${shareToken}/photos/faces/${faceId}/thumbnail`)
        : undefined;
    // VideoPlayer の seekRequest は**オブジェクトの同一性**で発火するので、
    // 毎レンダーで作り直すと再生中に頭へ巻き戻る。ミリ秒が変わったときだけ
    // 新しい要求にする (requestId も同じ値でよい — 識別子として十分に一意)。
    const videoSeekRequest = React.useMemo(() => (
        typeof videoStartMs === 'number' && Number.isFinite(videoStartMs) && videoStartMs > 0
            ? { requestId: videoStartMs, seconds: videoStartMs / 1000 }
            : null
    ), [videoStartMs]);
    const previewVideoProps = {
        shareToken,
        shareSubPath,
        storageMode: file?.storage_mode,
        sourceUrl: previewSourceUrl,
        originalSourceUrl: resolveUrl('content'),
        posterUrl: photoPreviewPosterUrl || undefined,
        isPreview: showPreviewSourceMenu,
        onLoadOriginal: handleLoadOriginalPreview,
        onOriginalLoadError: () => setShowOriginalPreview(false),
        loadOriginalRequested: showOriginalPreview,
        deferOriginalLoad: false,
        onPlayStateChange: handlePreviewVideoPlayStateChange,
        seekRequest: videoSeekRequest,
    };
    const previewFile: Inode = file ?? {
        id: 0,
        parent_id: 0,
        name: actualFilename,
        kind: 'File',
        size: metadata.size,
        mtime: '',
        file_uuid: actualFileUuid,
        acl: {
            entries: {},
            inherit: false,
            inherit_owner: false,
        },
        owner_uid: 0,
        owner_gid: 0,
        mode: 0,
        storage_mode: previewStorageMode,
    };
    const canShowMediaInfo = hasInlineMediaPage;

    useEffect(() => {
        let cancelled = false;
        const shouldFetchLocalPhotoDetail = photoDetail === undefined && Boolean(lookupPhotoFileUuid && hasInlineMediaPage);

        if (!shouldFetchLocalPhotoDetail) {
            photoDetailLoadKeyRef.current = lookupPhotoFileUuid;
            setLocalPhotoDetailStatus(photoDetail ? 'ready' : 'idle');
            return () => { cancelled = true; };
        }

        setLocalPhotoDetail(null);
        setLocalPhotoDetailStatus('loading');
        photoDetailLoadKeyRef.current = lookupPhotoFileUuid;

        (async () => {
            try {
                const detailFileUuid = lookupPhotoFileUuid;
                if (!detailFileUuid) {
                    if (!cancelled) {
                        setLocalPhotoDetailStatus('error');
                    }
                    return;
                }

                const detailUrl = shareToken
                    ? api.public(`shares/${shareToken}/photos/assets/by-file/${encodeURIComponent(detailFileUuid)}`)
                    : api.fs(`photos/assets/by-file/${encodeURIComponent(detailFileUuid)}`);
                const res = await apiFetch(detailUrl, { credentials: 'include' });
                if (!res.ok) {
                    if (!cancelled) {
                        setLocalPhotoDetailStatus('error');
                    }
                    return;
                }
                const data = await res.json();
                if (!cancelled) {
                    setLocalPhotoDetail(data);
                    setLocalPhotoDetailStatus('ready');
                }
            } catch {
                // Photo library details are optional for regular file preview.
                if (!cancelled) {
                    setLocalPhotoDetailStatus('error');
                }
            }
        })();

        return () => { cancelled = true; };
    }, [actualFilename, hasInlineMediaPage, lookupPhotoFileUuid, photoDetail, shareToken]);

    useEffect(() => {
        previewSectionRef.current = 'media';
        previewScrollContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
        setPreviewSection('media');
        if (previewSectionSyncTimerRef.current !== null) {
            window.clearTimeout(previewSectionSyncTimerRef.current);
            previewSectionSyncTimerRef.current = null;
        }
    }, [actualFileUuid]);

    useEffect(() => {
        return () => {
            if (previewSectionSyncTimerRef.current !== null) {
                window.clearTimeout(previewSectionSyncTimerRef.current);
                previewSectionSyncTimerRef.current = null;
            }
        };
    }, []);

    const currentEditContent = editContent !== undefined ? editContent : localEditContent;
    const rawTextResult = rawText?.key === rawTextKey ? rawText.result : null;
    const rawTextPending = wantsRawText && Boolean(actualFileUuid || shareToken) && !rawTextResult;
    const videoSniffPending = sniffsVideo && sniffedVideo === null && Boolean(actualFileUuid || shareToken);
    const currentPreviewLoading = Boolean(previewLoading) || rawTextPending || videoSniffPending;
    // The head decided binary: there is no text, and BinaryPreview reads its
    // own head. It is decided once per file, so an edit can never flip an
    // open editor into the hex view; the live-content test stays where it
    // was (`.dat` and the final fallback).
    const headIsBinary = rawTextResult?.kind === 'binary';
    const contentIsBinary = headIsBinary || isLikelyBinary(currentEditContent || '');
    // Past PREVIEW_TEXT_MAX_BYTES only the head is loaded. It is shown
    // read-only: saving it would cut the file there, and a read-only editor
    // opens no collaborative session (which would read the whole file on the
    // server and send it back).
    const textCut = rawTextResult?.kind === 'text' && rawTextResult.truncated ? rawTextResult : null;
    // A viewer that also has to see the text (`acceptsText`, PA-190): a `.xml`
    // that is not a score goes to the text editor instead of the MusicXML
    // viewer. Until the text is in, the overlay shows its loading state anyway.
    const registryViewer = matchedViewer?.acceptsText
        && rawTextResult?.kind === 'text'
        && !matchedViewer.acceptsText(rawTextResult.text, actualFilename)
        ? null
        : matchedViewer;
    // Not UTF-8 (PA-34): shown decoded for the screen and read-only. Saving
    // would write that decoding back as UTF-8 and lose the original bytes, and
    // the collaborative session refuses the file for the same reason.
    const textNotUtf8 = rawTextResult?.kind === 'text' ? rawTextResult.notUtf8 ?? null : null;
    const renderTextEditor = () => {
        const editor = (
            <TextEditor
                value={currentEditContent || ''}
                onChange={handleTextEditorChange}
                filename={actualFilename}
                fileUuid={actualFileUuid}
                fileSizeBytes={metadata.size}
                readOnly={isShareMode || !onSave || Boolean(textCut) || Boolean(textNotUtf8)}
                shareToken={shareToken}
                shareSubPath={shareSubPath}
                onPeerCountChange={setCollabPeerCount}
            />
        );
        if (!textCut && !textNotUtf8) return editor;
        return (
            <div className="vw-shell">
                {textNotUtf8 && (
                    <div className="vw-note vw-note--ruled" role="status">
                        {t(textNotUtf8.shownAs === 'utf-8' ? 'preview.textNotUtf8Unknown' : 'preview.textNotUtf8', {
                            encoding: textNotUtf8.shownAs === 'shift_jis' ? 'Shift_JIS' : 'EUC-JP',
                        })}
                    </div>
                )}
                {textCut && (
                    <div className="vw-note vw-note--ruled" role="status">
                        {t('preview.textTruncated', {
                            loaded: formatSize(textCut.loadedBytes),
                            total: formatSize(textCut.totalBytes ?? metadata.size),
                        })}
                    </div>
                )}
                {editor}
            </div>
        );
    };

    useEffect(() => {
        latestEditContentRef.current = currentEditContent;
        if (currentEditContent === undefined || currentPreviewLoading || isDirty) return;
        savedEditContentRef.current = currentEditContent;
    }, [currentEditContent, currentPreviewLoading, isDirty]);

    const isStandardRom = isRomFile(actualFilename);
    const isZipFile = actualFilename.toLowerCase().endsWith('.zip');
    const isGerberArchive = isArchiveFile(actualFilename) && finalRichMetadata?.archive_type === 'gerber';
    const forcedZipRomSystem = isZipFile && forceEmulatorActive ? 'mame2003_plus' : null;
    const shouldOpenAsZipRom = isZipFile && Boolean(zipRomSystem || forcedZipRomSystem);
    const shouldUseEmulator = !isGerberArchive && (isStandardRom || shouldOpenAsZipRom || (isPotentiallyRom(actualFilename) && forceEmulatorActive)) && actualFileUuid;
    const emulatorSystem = isStandardRom
        ? getRomSystem(actualFilename)
        : (shouldOpenAsZipRom ? (zipRomSystem || forcedZipRomSystem) : getRomSystem(actualFilename));
    const romUrlPath = actualFileUuid
        ? (isShareMode
            ? resolveUrl('content')
            : api.fs(`files/${actualFileUuid}/${encodeURIComponent(actualFilename)}`))
        : '';

    const shouldUseSwipeNavigation = () =>
        typeof window !== 'undefined' && window.matchMedia(SWIPE_NAV_MEDIA_QUERY).matches;

    const isSwipeIgnoredTarget = (target: EventTarget | null) => {
        const element = target instanceof Element ? target : null;
        return Boolean(element?.closest(SWIPE_IGNORED_SELECTOR));
    };

    const handlePreviewTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
        if (!shouldUseSwipeNavigation() || e.touches.length !== 1 || isSwipeIgnoredTarget(e.target)) {
            swipeStartRef.current = null;
            return;
        }

        const touch = e.touches[0];
        swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
    };

    const handlePreviewTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
        const start = swipeStartRef.current;
        swipeStartRef.current = null;
        if (!start || !shouldUseSwipeNavigation() || e.changedTouches.length !== 1) return;

        const touch = e.changedTouches[0];
        const deltaX = touch.clientX - start.x;
        const deltaY = touch.clientY - start.y;
        const absX = Math.abs(deltaX);
        const absY = Math.abs(deltaY);
        const threshold = Math.min(96, Math.max(48, window.innerWidth * 0.14));

        if (absX < threshold || absX < absY * 1.35) return;

        if (deltaX < 0 && hasNext) {
            handleNext();
        } else if (deltaX > 0 && hasPrev) {
            handlePrev();
        }
    };

    const scrollToSection = useCallback((section: 'media' | 'info', behavior: ScrollBehavior = 'smooth') => {
        const container = previewScrollContainerRef.current;
        if (!container) return;
        const target = section === 'info' ? previewInfoSectionRef.current : previewMediaSectionRef.current;
        if (!target) return;
        container.scrollTo({
            top: target.offsetTop,
            behavior,
        });
    }, []);

    const handleFaceSelect = useCallback((face: PreviewPhotoFace) => {
        if (isShareMode) return;

        const rawPersonId = toFiniteNumber(face.person_id);
        const rawClusterId = toFiniteNumber(face.effective_cluster_id);
        const personId = rawPersonId != null && Number.isSafeInteger(rawPersonId) && rawPersonId > 0
            ? rawPersonId
            : null;
        const clusterId = rawClusterId != null && Number.isSafeInteger(rawClusterId) && rawClusterId > 0
            ? rawClusterId
            : null;
        if (personId == null && clusterId == null) return;
        if (onPhotoFaceSelect) {
            onPhotoFaceSelect(personId, personId == null ? clusterId : null);
            return;
        }

        const url = new URL(window.location.href);
        url.pathname = '/photos';
        url.search = '';
        url.hash = '';
        if (personId != null) {
            url.searchParams.set('person', String(personId));
        } else if (clusterId != null) {
            url.searchParams.set('cluster', String(clusterId));
        }

        const next = `${url.pathname}${url.search}`;
        const current = `${window.location.pathname}${window.location.search}`;
        if (next !== current) {
            window.history.pushState(window.history.state, '', next);
        }
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, [isShareMode, onPhotoFaceSelect]);

    const requestPhotoApi = useCallback(async (
        path: string,
        init?: RequestInit,
    ): Promise<unknown> => {
        const headers = new Headers(init?.headers);
        if (init?.body && !headers.has('Content-Type')) {
            headers.set('Content-Type', 'application/json');
        }
        const response = await apiFetch(`${photoApiBasePath}${path}`, {
            ...init,
            credentials: 'include',
            headers,
        });
        if (!response.ok) {
            const message = (await response.text()).trim();
            throw new Error(message || t(
                'preview.mediaInfo.faceActions.actionFailed',
                'The operation failed',
            ));
        }
        if (response.status === 204) return null;
        return response.json();
    }, [photoApiBasePath, t]);

    const refreshAfterFaceAction = useCallback(async () => {
        const detailFileUuid = lookupPhotoFileUuid;
        if (detailFileUuid) {
            const detail = await requestPhotoApi(
                `/assets/by-file/${encodeURIComponent(detailFileUuid)}`,
            ) as PreviewPhotoDetail;
            setActionPhotoDetail({ fileUuid: detailFileUuid, detail });
        }
        if (onPhotoFacesChanged) {
            try {
                await onPhotoFacesChanged();
            } catch {
                // The preview detail is already refreshed; background consumers may catch up via SSE.
            }
        }
    }, [lookupPhotoFileUuid, onPhotoFacesChanged, requestPhotoApi]);

    const loadFacePeople = useCallback(async (): Promise<PreviewPhotoPerson[]> => {
        const data = await requestPhotoApi('/people');
        return Array.isArray(data) ? data as PreviewPhotoPerson[] : [];
    }, [requestPhotoApi]);

    const handleFaceSetName = useCallback(async (
        face: PreviewPhotoFace,
        name: string,
    ) => {
        if (face.person_id != null) {
            await requestPhotoApi(`/people/${face.person_id}`, {
                method: 'PATCH',
                body: JSON.stringify({ display_name: name }),
            });
        } else {
            if (face.effective_cluster_id == null) {
                throw new Error(t(
                    'preview.mediaInfo.faceActions.noCluster',
                    'This face has no assignable face group',
                ));
            }
            await requestPhotoApi('/people', {
                method: 'POST',
                body: JSON.stringify({
                    display_name: name,
                    aliases: [],
                    cluster_ids: [face.effective_cluster_id],
                }),
            });
        }
        await refreshAfterFaceAction();
    }, [refreshAfterFaceAction, requestPhotoApi, t]);

    const listIdentitySiblingFaces = useCallback((face: PreviewPhotoFace): PreviewPhotoFace[] => {
        const targetKey = faceIdentityKey(face);
        const siblings = (finalPhotoDetail?.faces ?? []).filter((candidate) => (
            candidate.manual_status !== 'not_a_face'
            && candidate.manual_status !== 'ignored'
            && faceIdentityKey(candidate) === targetKey
        ));
        return siblings.some((candidate) => candidate.id === face.id)
            ? siblings
            : [face, ...siblings];
    }, [finalPhotoDetail?.faces]);

    const handleFaceMarkNotFace = useCallback(async (face: PreviewPhotoFace) => {
        for (const target of listIdentitySiblingFaces(face)) {
            await requestPhotoApi(`/faces/${target.id}/not-a-face`, {
                method: 'POST',
                body: JSON.stringify({ note: 'full_preview_not_a_face' }),
            });
        }
        await refreshAfterFaceAction();
    }, [listIdentitySiblingFaces, refreshAfterFaceAction, requestPhotoApi]);

    const handleFaceMoveToPerson = useCallback(async (
        face: PreviewPhotoFace,
        person: PreviewPhotoPerson,
    ) => {
        const [firstFace, ...restFaces] = listIdentitySiblingFaces(face);
        let targetClusterId: number | null = (
            person.primary_cluster_id ?? person.cluster_ids[0] ?? null
        );
        if (targetClusterId == null) {
            const moved = await requestPhotoApi(`/faces/${firstFace.id}/move`, {
                method: 'POST',
                body: JSON.stringify({
                    target_cluster_id: null,
                    note: 'full_preview_reassigned',
                }),
            }) as PreviewPhotoFace;
            targetClusterId = moved.effective_cluster_id ?? null;
            if (targetClusterId == null) {
                throw new Error(t(
                    'preview.mediaInfo.faceActions.noCluster',
                    'This face has no assignable face group',
                ));
            }
            await requestPhotoApi(`/face-clusters/${targetClusterId}/person`, {
                method: 'POST',
                body: JSON.stringify({ person_id: person.id, relation: 'confirmed' }),
            });
        } else {
            await requestPhotoApi(`/faces/${firstFace.id}/move`, {
                method: 'POST',
                body: JSON.stringify({
                    target_cluster_id: targetClusterId,
                    note: 'full_preview_reassigned',
                }),
            });
        }
        for (const target of restFaces) {
            await requestPhotoApi(`/faces/${target.id}/move`, {
                method: 'POST',
                body: JSON.stringify({
                    target_cluster_id: targetClusterId,
                    note: 'full_preview_reassigned',
                }),
            });
        }
        await refreshAfterFaceAction();
    }, [listIdentitySiblingFaces, refreshAfterFaceAction, requestPhotoApi, t]);

    const handleFaceUnassign = useCallback(async (face: PreviewPhotoFace) => {
        const [firstFace, ...restFaces] = listIdentitySiblingFaces(face);
        const moved = await requestPhotoApi(`/faces/${firstFace.id}/move`, {
            method: 'POST',
            body: JSON.stringify({
                target_cluster_id: null,
                note: 'full_preview_unassigned',
            }),
        }) as PreviewPhotoFace;
        // Keep the sibling frame records together in the newly created cluster
        // instead of scattering them into one singleton cluster each.
        const newClusterId = moved.effective_cluster_id ?? null;
        for (const target of restFaces) {
            await requestPhotoApi(`/faces/${target.id}/move`, {
                method: 'POST',
                body: JSON.stringify({
                    target_cluster_id: newClusterId,
                    note: 'full_preview_unassigned',
                }),
            });
        }
        await refreshAfterFaceAction();
    }, [listIdentitySiblingFaces, refreshAfterFaceAction, requestPhotoApi]);

    const getInlinePreviewSection = useCallback((container: HTMLDivElement) => (
        container.scrollTop >= container.clientHeight * 0.5 ? 'info' : 'media'
    ), []);

    const handleInlineScroll = useCallback(() => {
        if (!canShowMediaInfo) return;
        const container = previewScrollContainerRef.current;
        if (!container) return;
        const nextSection = getInlinePreviewSection(container);
        previewSectionRef.current = nextSection;
        if (previewSectionSyncTimerRef.current !== null) {
            window.clearTimeout(previewSectionSyncTimerRef.current);
        }
        previewSectionSyncTimerRef.current = window.setTimeout(() => {
            const currentContainer = previewScrollContainerRef.current;
            if (!currentContainer) return;
            const settledSection = getInlinePreviewSection(currentContainer);
            previewSectionRef.current = settledSection;
            setPreviewSection((current) => (current === settledSection ? current : settledSection));
            previewSectionSyncTimerRef.current = null;
        }, 90);
    }, [canShowMediaInfo, getInlinePreviewSection]);

    const handlePagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType !== 'mouse' || e.button !== 0 || isSwipeIgnoredTarget(e.target)) return;
        const container = previewScrollContainerRef.current;
        if (!container) return;
        previewPageDragRef.current = {
            pointerId: e.pointerId,
            startY: e.clientY,
            startScrollTop: container.scrollTop,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
    };

    const handlePagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = previewPageDragRef.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        const container = previewScrollContainerRef.current;
        if (!container) return;
        container.scrollTop = drag.startScrollTop - (e.clientY - drag.startY);
    };

    const handlePagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        if (previewPageDragRef.current?.pointerId === e.pointerId) {
            previewPageDragRef.current = null;
        }
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
    };

    // Returns whether it acted, so the `i` shortcut can decline for files that
    // have no inline info page rather than swallowing the key.
    const handleToggleInlineInfo = () => {
        if (!hasInlineMediaPage || !canShowMediaInfo) return false;
        const nextSection = previewSectionRef.current === 'info' ? 'media' : 'info';
        previewSectionRef.current = nextSection;
        setPreviewSection(nextSection);
        scrollToSection(nextSection);
        return true;
    };

    const downloadLabel = t('common.download') || 'Download';

    // The toolbar offers this as a plain `<a download>`; the `d` shortcut needs
    // the same navigation without a link to click.
    const triggerDownload = () => {
        if (!canDownloadContent) return false;
        const link = document.createElement('a');
        link.href = resolveUrl('content');
        link.download = actualFilename;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        return true;
    };

    return createPortal(
        // Share credentials are provided once here so viewers can build URLs
        // via useFileUrls() instead of every propsMapper remembering to thread
        // the token through (13 of them did not, and 401'd on share links).
        <ShareProvider shareToken={shareToken} shareSubPath={shareSubPath} shareParentUuid={shareParentUuid}>
        <div className="full-preview-overlay"
            onClick={isPersistent ? undefined : () => {
                handleClose();
            }}>
            <CloseConfirmModal
                isOpen={isCloseModalOpen}
                onClose={() => { setCloseSave('idle'); setIsCloseModalOpen(false); }}
                onDiscard={handleDiscardAndClose}
                onSaveAndClose={handleSaveAndClose}
                saving={closeSave === 'saving'}
                saveFailed={closeSave === 'failed'}
            />
            {hasPrev ? (
                <button
                    className="full-preview-nav"
                    onClick={(e) => { e.stopPropagation(); handlePrev(); }}
                >
                    <ChevronLeft size={32} />
                </button>
            ) : <div className="full-preview-nav-placeholder" style={{ width: '56px', flexShrink: 0 }} />}
            <div
                className="full-preview-shell"
                onTouchStart={hasInlineMediaPage ? undefined : handlePreviewTouchStart}
                onTouchEnd={hasInlineMediaPage ? undefined : handlePreviewTouchEnd}
                onTouchCancel={hasInlineMediaPage ? undefined : () => { swipeStartRef.current = null; }}
            >
                <AnimatePresence initial={false} custom={direction}>
                    <motion.div
                        key={actualFileUuid}
                        custom={direction}
                        variants={variants}
                        initial="enter"
                        animate="center"
                        exit="exit"
                        transition={{
                            x: { type: "spring", stiffness: 300, damping: 30 }
                        }}
                        className={`glass full-preview-card ${hasInlineMediaPage ? 'full-preview-card--inline-media' : ''}`}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            position: 'absolute', inset: 0,
                            width: '100%', height: '100%',
                            display: 'flex', flexDirection: 'column',
                            overflow: 'hidden', userSelect: 'none'
                        }}
                    >
                        <div className="full-preview-header">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)', minWidth: 0, flex: '1 1 auto', overflow: 'hidden' }}>
                                <div style={{ color: 'var(--accent-primary)' }}>
                                    <FileIcon file={previewFile} size={24} />
                                </div>
                                <div className="full-preview-file-info" style={{ flex: '1 1 auto', overflow: 'hidden' }}>
                                    <h3 className="full-preview-title ui-text-ellipsis" title={actualFilename}>{actualFilename}</h3>
                                    <p className="full-preview-meta ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{formatSize(metadata.size)} • {metadata.mime}</p>
                                </div>
                            </div>
                            <div style={{ display: 'flex', gap: 'var(--space-5)', flexShrink: 0, alignItems: 'center', marginLeft: 'auto' }}>
                                {(isTextFile(actualFilename) || actualFilename.toLowerCase().endsWith('.drawio')) && !isShareMode && onSave && (
                                    <button
                                        onClick={handleSaveWrapper}
                                        disabled={saveLoading || !isDirty}
                                        className="ui-secondary-action ui-brighten-hover"
                                        style={{
                                            '--action-bg': saveLoading ? 'var(--surface-color)' : (isDirty ? 'var(--accent-primary)' : 'var(--surface-active)'),
                                            color: saveLoading ? 'var(--text-muted)' : 'var(--on-solid)',
                                            padding: 'var(--space-4) var(--space-6)',
                                            cursor: saveLoading ? 'not-allowed' : (isDirty ? 'pointer' : 'default'),
                                            boxShadow: isDirty ? '0 0 15px var(--accent-border)' : 'none',
                                            opacity: saveLoading || isDirty ? 1 : 0.78,
                                            flexShrink: 0,
                                        }}
                                    >
                                        {saveLoading ? <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}><Clock size={16} /></motion.div> : <Save size={16} />}
                                        {saveLoading ? t('preview.saving') : (isDirty ? t('preview.saveChanges') : t('preview.saved', t('conversion.widget.saved')))}
                                        {isDirty && <div style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--danger)', marginLeft: 'var(--space-2)' }} />}
                                    </button>
                                )}
                                {hasInlineMediaPage && canShowMediaInfo && (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            handleToggleInlineInfo();
                                        }}
                                        title={previewSection === 'info'
                                            ? t('preview.mediaInfo.backToImage', 'Back to image')
                                            : t('preview.mediaInfo.title', 'Info')}
                                        aria-label={previewSection === 'info'
                                            ? t('preview.mediaInfo.backToImage', 'Back to image')
                                            : t('preview.mediaInfo.title', 'Info')}
                                        className="ui-secondary-action"
                                        style={{ padding: 'var(--space-4)', flexShrink: 0 }}
                                    >
                                        {previewSection === 'info' ? <ImageIcon size={18} /> : <Info size={18} />}
                                    </button>
                                )}
                                {canDownloadContent && (
                                    isShareMode ? (
                                        <a href={resolveUrl('content')} download={actualFilename} className="ui-primary-action" style={{ padding: 'var(--space-4) var(--space-7)', display: 'flex', textDecoration: 'none', flexShrink: 0 }}>
                                            <Download size={18} />
                                            {downloadLabel}
                                        </a>
                                    ) : (
                                        <a
                                            href={resolveUrl('content')}
                                            download={actualFilename}
                                            className="ui-secondary-action"
                                            title={downloadLabel}
                                            aria-label={downloadLabel}
                                            style={{
                                                width: '36px',
                                                height: '36px',
                                                padding: '0',
                                                textDecoration: 'none',
                                                boxShadow: 'none',
                                                flexShrink: 0,
                                            }}
                                        >
                                            <Download size={18} />
                                        </a>
                                    )
                                )}
                                {!hideCloseButton && (
                                    <button type="button" onClick={handleClose} aria-label={t('common.close') || 'Close'} title={t('common.close') || 'Close'} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', flexShrink: 0 }}>
                                        <X size={24} />
                                    </button>
                                )}
                            </div>
                        </div>
                        <div style={{ flex: 1, overflow: 'hidden', padding: '0', position: 'relative' }}>
                            {currentPreviewLoading ? (
                                <div className="status-pane status-pane--filled">{t('preview.loadingPreview')}</div>
                            ) : hasInlineMediaPage ? (
                                <div
                                    ref={previewScrollContainerRef}
                                    className="full-preview-scroll-page scrollbar-hidden"
                                    onScroll={handleInlineScroll}
                                    onTouchStart={handlePreviewTouchStart}
                                    onTouchEnd={handlePreviewTouchEnd}
                                        onTouchCancel={() => { swipeStartRef.current = null; previewPageDragRef.current = null; }}
                                    onPointerDown={handlePagePointerDown}
                                    onPointerMove={handlePagePointerMove}
                                    onPointerUp={handlePagePointerUp}
                                    onPointerCancel={handlePagePointerUp}
                                    style={{
                                        height: '100%',
                                        width: '100%',
                                        overflowY: 'auto',
                                        overflowX: 'hidden',
                                        scrollSnapType: 'y mandatory',
                                        scrollBehavior: 'smooth',
                                        overscrollBehaviorY: 'contain',
                                        WebkitOverflowScrolling: 'touch',
                                        touchAction: 'pan-y',
                                    }}
                                >
                                    {/* The photo/video stage. It still keeps a fixed neutral
                                        ground in both themes - an image is judged against a
                                        constant, the way a light box is - but that is now the
                                        section's own `--media-ground`, not a `data-theme="dark"`
                                        island re-pointing every token inside it. The controls
                                        that float here take the `--on-media-*` family, which is
                                        fixed for the same reason. */}
                                    <section
                                        ref={previewMediaSectionRef}
                                        className="full-preview-scroll-section full-preview-scroll-section--media"
                                        style={{
                                            height: '100%',
                                            minHeight: '100%',
                                            scrollSnapAlign: 'start',
                                            scrollSnapStop: 'always',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: 'var(--space-5)',
                                            boxSizing: 'border-box',
                                        }}
                                    >
                                        <div
                                            ref={fullscreenMediaContainerRef}
                                            style={{
                                                flex: '1 1 auto',
                                                minHeight: 0,
                                                width: '100%',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                position: 'relative',
                                                overflow: 'hidden',
                                                borderRadius: 0,
                                                background: 'transparent',
                                                border: 'none',
                                            }}
                                        >
                                            {isVideoFile(actualFilename) ? (
                                                sidebarVideoRef?.current ? null : (
                                                    <React.Suspense fallback={
                                                        <div className="status-pane status-pane--filled">
                                                            <Clock size={28} className="animate-spin" />
                                                        </div>
                                                    }>
                                                        <VideoPlayer
                                                            fileUuid={actualFileUuid}
                                                            filename={actualFilename}
                                                            {...previewVideoProps}
                                                        />
                                                    </React.Suspense>
                                                )
                                            ) : (
                                                <ZoomablePreviewImage
                                                    key={actualFileUuid}
                                                    sourceKey={actualFileUuid}
                                                    previewSrc={imagePreviewUrl}
                                                    originalSrc={imageHighResolutionUrl}
                                                    deferOriginalLoad={shouldDeferOriginalImageLoad}
                                                    loadOriginalRequested={showOriginalPreview}
                                                    alt={actualFilename}
                                                    onLoadOriginal={handleLoadOriginalPreview}
                                                    onOriginalLoadError={() => setShowOriginalPreview(false)}
                                                    ocrMetadata={finalOcrMetadata}
                                                    ocrMetadataStatus={localOcrMetadataStatus}
                                                    onRequestOcrMetadata={requestOcrMetadata}
                                                    rotationEnabled={rotationEnabled}
                                                    onRotateCommit={rotateBy}
                                                    rotationDegrees={rotationDegrees}
                                                />
                                            )}
                                            {!isVideoFile(actualFilename) && showPreviewSourceMenu && (
                                                <PreviewSourceMenu
                                                    visible={showPreviewSourceMenu}
                                                    onLoadOriginal={handleLoadOriginalPreview}
                                                    loadHighQuality={canLoadHeicHighQuality}
                                                />
                                            )}
                                        </div>
                                    </section>
                                    {canShowMediaInfo && (
                                        <section
                                            ref={previewInfoSectionRef}
                                            className="full-preview-scroll-section full-preview-scroll-section--info"
                                            style={{
                                                position: 'relative',
                                                height: '100%',
                                                minHeight: '100%',
                                                scrollSnapAlign: 'start',
                                                scrollSnapStop: 'always',
                                                boxSizing: 'border-box',
                                            }}
                                        >
                                            {rotationEnabled && (
                                                <div style={{
                                                    position: 'absolute',
                                                    top: '16px',
                                                    right: '16px',
                                                    zIndex: 5,
                                                    display: 'flex',
                                                    gap: 'var(--space-4)',
                                                }}>
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            rotateBy(-90);
                                                        }}
                                                        disabled={isRotating}
                                                        title={t('preview.rotate.left', 'Rotate left 90°')}
                                                        aria-label={t('preview.rotate.left', 'Rotate left 90°')}
                                                        className="ui-secondary-action"
                                                        style={{
                                                            width: '36px',
                                                            height: '36px',
                                                            padding: '0',
                                                            flexShrink: 0,
                                                            opacity: isRotating ? 0.6 : 1,
                                                            cursor: isRotating ? 'not-allowed' : 'pointer',
                                                        }}
                                                    >
                                                        {isRotating ? (
                                                            <motion.div animate={{ rotate: -360 }} transition={{ repeat: Infinity, duration: 0.9, ease: 'linear' }}>
                                                                <RotateCcw size={18} />
                                                            </motion.div>
                                                        ) : (
                                                            <RotateCcw size={18} />
                                                        )}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            rotateBy(90);
                                                        }}
                                                        disabled={isRotating}
                                                        title={t('preview.rotate.right', 'Rotate right 90°')}
                                                        aria-label={t('preview.rotate.right', 'Rotate right 90°')}
                                                        className="ui-secondary-action"
                                                        style={{
                                                            width: '36px',
                                                            height: '36px',
                                                            padding: '0',
                                                            flexShrink: 0,
                                                            opacity: isRotating ? 0.6 : 1,
                                                            cursor: isRotating ? 'not-allowed' : 'pointer',
                                                        }}
                                                    >
                                                        {isRotating ? (
                                                            <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 0.9, ease: 'linear' }}>
                                                                <RotateCw size={18} />
                                                            </motion.div>
                                                        ) : (
                                                            <RotateCw size={18} />
                                                        )}
                                                    </button>
                                                </div>
                                            )}
                                            <MediaInfoSheet
                                                layout="inline"
                                                open
                                                onClose={() => {}}
                                                metadata={metadata}
                                                richMetadata={finalRichMetadata || undefined}
                                                photoDetail={finalPhotoDetail}
                                                faceThumbnailUrl={mediaInfoFaceThumbnailUrl}
                                                onFaceSelect={isShareMode ? undefined : handleFaceSelect}
                                                onFaceSetName={isShareMode ? undefined : handleFaceSetName}
                                                onFaceMarkNotFace={isShareMode ? undefined : handleFaceMarkNotFace}
                                                onFaceMoveToPerson={isShareMode ? undefined : handleFaceMoveToPerson}
                                                onFaceUnassign={isShareMode ? undefined : handleFaceUnassign}
                                                loadFacePeople={isShareMode ? undefined : loadFacePeople}
                                                sessionRotationDegrees={rotationDegrees}
                                                sessionRotationBaseOrientation={rotationBaseOrientation}
                                            />
                                        </section>
                                    )}
                                </div>
                            ) : (
                                <React.Suspense fallback={
                                    <div className="status-pane status-pane--filled status-pane--stacked">
                                        <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}><Globe size={48} /></motion.div>
                                        <p>{t('preview.loadingPreview')}</p>
                                    </div>
                                }>
                                    {/* This container carried `data-theme="dark"` for the whole
                                        of the token migration, because all 89 viewers below
                                        painted their own hardcoded dark palettes and there was
                                        nothing to re-point. They are on the shared vocabulary
                                        now, so the attribute is gone and the preview follows the
                                        user's theme.

                                        What stays fixed does so locally and for a stated reason:
                                        a viewer whose root is `.vw-stage` keeps `--media-ground`
                                        under its pixels, anything floating on that stage takes
                                        `--on-media-*`, and a viewer that renders somebody else's
                                        document puts `data-theme="light"` on the page itself.
                                        The container has no opinion about any of it. */}
                                    {/* The built-in viewers rendered below the registry branch
                                        (TextEditor, VideoPlayer, ArchiveViewer, GerberViewer,
                                        MediaInfoPanel) parse user files too. Without this the
                                        nearest boundary was the app root, so one throw replaced
                                        the entire app instead of just the preview pane. */}
                                    <ErrorBoundary
                                        label={`preview:${actualFilename}`}
                                        resetKey={actualFileUuid || actualFilename}
                                        title={t('errors.boundary.viewerTitle')}
                                    >
                                    <div ref={legacyMediaContainerRef} style={{ height: '100%', width: '100%', display: 'flex', background: 'var(--bg-color)', color: 'var(--text-primary)' }}>
                                        {(() => {
                                            // 1. Registry (Dedicated Viewers) - Priority #1
                                            const viewer = registryViewer;
                                            if (viewer) {
                                                const ViewerComp = viewer.component;
                                                const vProps = resolveViewerProps(viewer, {
                                                    actualFileUuid, actualFilename, file, shareToken, shareSubPath, shareParentUuid,
                                                    midiHandoff, setMidiHandoff, metadata, isShareMode, setIsDirty, registerSaveHandler,
                                                    richMetadata: finalRichMetadata,
                                                    photoPreviewUrl,
                                                    photoPreviewPosterUrl,
                                                    isPreview: previewSourceVisible,
                                                    onLoadOriginalPreview: handleLoadOriginalPreview,
                                                    loadOriginalRequested: showOriginalPreview,
                                                    originalSourceUrl: resolveUrl('content'),
                                                    onOriginalLoadError: () => setShowOriginalPreview(false),
                                                    deferOriginalLoad: false,
                                                });
                                                return (
                                                    <div style={{ width: '100%', height: '100%' }}>
                                                        {/* Viewers parse arbitrary binaries; a throw here must not
                                                            take down the overlay or the explorer behind it. */}
                                                        <ErrorBoundary
                                                            label={`viewer:${viewer.id}`}
                                                            resetKey={`${viewer.id}:${actualFileUuid || actualFilename}`}
                                                            title={t('errors.boundary.viewerTitle')}
                                                        >
                                                            <ViewerComp {...vProps} />
                                                        </ErrorBoundary>
                                                    </div>
                                                );
                                            }

                                            // 2. Specific complex built-in viewers
                                            if (isArchiveFile(actualFilename)) {
                                                // Wait for either metadata (to check if it's a Gerber archive) or archive contents.
                                                // If we have archive contents, we can at least show the basic list while waiting for metadata.
                                                if (localArchiveEntries.length === 0 && !finalRichMetadata && (actualFileUuid || isShareMode)) {
                                                    return (
                                                        <div className="status-pane status-pane--filled status-pane--stacked">
                                                            <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}><Clock size={48} /></motion.div>
                                                            <p>{t('preview.loadingPreview')}</p>
                                                        </div>
                                                    );
                                                }

                                                if (isGerberArchive) {

                                                    return (
                                                        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--viewer-canvas)' }}>
                                                            <div style={{
                                                                height: '40px',
                                                                borderBottom: '1px solid var(--border-color)',
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                padding: '0 var(--space-6)',
                                                                gap: 'var(--space-4)',
                                                                background: 'var(--viewer-bar)'
                                                            }}>
                                                                <ViewModeTabs
                                                                    active={previewMode}
                                                                    onChange={(key) => setPreviewMode(key)}
                                                                    items={[
                                                                        { key: 'default', label: <><Layers size={14} />{t('preview.archiveList')}</> },
                                                                        { key: 'gerber', label: <><Play size={14} />{t('preview.preview')}</> },
                                                                    ]}
                                                                />
                                                            </div>
                                                            <div style={{ flex: 1, overflow: 'hidden' }}>
                                                                {previewMode === 'gerber' ? (
                                                                    <GerberViewer
                                                                        fileUuid={actualFileUuid}
                                                                        filename={actualFilename}
                                                                        richMetadata={finalRichMetadata}
                                                                        shareToken={shareToken}
                                                                        shareSubPath={shareSubPath}
                                                                    />
                                                                ) : (
                                                                    <React.Suspense fallback={<div className="status-pane status-pane--filled">
                                                                        <Clock size={28} className="animate-spin" />
                                                                    </div>}>
                                                                        <ArchiveViewer entries={localArchiveEntries} />
                                                                    </React.Suspense>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                }

                                                if (shouldUseEmulator) {
                                                    return <EmulatorFrame romUrl={romUrlPath} system={emulatorSystem} />;
                                                }

                                                return (
                                                    <React.Suspense fallback={<div className="status-pane status-pane--filled">
                                                        <Clock size={28} className="animate-spin" />
                                                    </div>}>
                                                        <ArchiveViewer entries={localArchiveEntries} />
                                                    </React.Suspense>
                                                );
                                            }

                                            if (shouldUseEmulator) {
                                                return <EmulatorFrame romUrl={romUrlPath} system={emulatorSystem} />;
                                            }

                                            // 3. Fallbacks
                                            // A text extension whose head is binary (a UTF-16 or
                                            // corrupt `.txt`) has no text to edit: the final
                                            // fallback below shows it as binary.
                                            if (isTextFile(actualFilename) && !headIsBinary && !(actualFilename.toLowerCase().endsWith('.dat') && contentIsBinary)) {
                                                return renderTextEditor();
                                            }

                                            if ((actualFilename.toLowerCase().endsWith('.dat') && contentIsBinary) || (isBinaryFile(actualFilename) && !is3DFile(actualFilename))) {
                                                return <BinaryPreview fileUuid={actualFileUuid} filename={actualFilename} shareToken={shareToken} shareSubPath={shareSubPath} />;
                                            }

                                            if (isImageFile(actualFilename) || isEpsFile(actualFilename)) {
                                                return (
                                                    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', position: 'relative' }}>
                                                        <ZoomablePreviewImage
                                                            key={actualFileUuid}
                                                            sourceKey={actualFileUuid}
                                                            previewSrc={imagePreviewUrl}
                                                            originalSrc={imageHighResolutionUrl}
                                                            deferOriginalLoad={shouldDeferOriginalImageLoad}
                                                            loadOriginalRequested={showOriginalPreview}
                                                            alt={actualFilename}
                                                            onLoadOriginal={handleLoadOriginalPreview}
                                                            onOriginalLoadError={() => setShowOriginalPreview(false)}
                                                            ocrMetadata={finalOcrMetadata}
                                                            ocrMetadataStatus={localOcrMetadataStatus}
                                                            onRequestOcrMetadata={requestOcrMetadata}
                                                            rotationEnabled={rotationEnabled}
                                                            onRotateCommit={rotateBy}
                                                            rotationDegrees={rotationDegrees}
                                                        />
                                                        {showPreviewSourceMenu && (
                                                            <PreviewSourceMenu
                                                                visible={showPreviewSourceMenu}
                                                                onLoadOriginal={handleLoadOriginalPreview}
                                                                loadHighQuality={canLoadHeicHighQuality}
                                                            />
                                                        )}
                                                    </div>
                                                );
                                            }

                                            if (showsAsVideo) {
                                                if (sidebarVideoRef?.current) {
                                                    return null;
                                                }

                                                if (!isBrowserPlayableVideo(actualFilename)) {
                                                    // Browser cannot decode this container/codec —
                                                    // show codec details (MediaInfo) instead of a black player.
                                                    return (
                                                        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', alignItems: 'flex-start', justifyContent: 'center' }}>
                                                            <div style={{ width: '100%', maxWidth: '560px', display: 'flex', flexDirection: 'column', gap: 'var(--space-8)', alignItems: 'center', padding: 'var(--space-9) var(--space-6)' }}>
                                                                <div style={{ width: '100%', aspectRatio: '16/9', borderRadius: 'var(--radius-4)', overflow: 'hidden', boxShadow: 'var(--shadow-lg)', border: '1px solid var(--border-color)', background: 'var(--media-ground)' }}>
                                                                    <Thumbnail file={previewFile} size="100%" />
                                                                </div>
                                                                <div style={{ textAlign: 'center', background: 'var(--surface-color)', padding: 'var(--space-8)', borderRadius: 'var(--radius-4)', width: '100%', border: '1px solid var(--border-color)', boxSizing: 'border-box' }}>
                                                                    <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', marginBottom: 'var(--space-4)', wordBreak: 'break-all' }}>{actualFilename}</h3>
                                                                    <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('sidebar.previewNotAvailable')} ({t('sidebar.convertMedia')})</p>
                                                                    <a href={resolveUrl('content')} download={actualFilename} style={{ color: 'var(--accent-primary)', marginTop: 'var(--space-5)', display: 'inline-block', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)' }}>{t('preview.downloadFile')}</a>
                                                                    <div style={{ marginTop: 'var(--space-7)' }}>
                                                                        <React.Suspense fallback={null}>
                                                                            <MediaInfoPanel
                                                                                fileUuid={actualFileUuid}
                                                                                filename={actualFilename}
                                                                                shareToken={shareToken}
                                                                                fileSizeBytes={metadata.size}
                                                                            />
                                                                        </React.Suspense>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    );
                                                }

                                                return (
                                                    <React.Suspense fallback={
                                                        <div className="status-pane status-pane--filled">
                                                            <Clock size={28} className="animate-spin" />
                                                        </div>
                                                    }>
                                                        <VideoPlayer
                                                            fileUuid={actualFileUuid}
                                                            filename={actualFilename}
                                                            {...previewVideoProps}
                                                        />
                                                    </React.Suspense>
                                                );
                                            }

                                            if (isAudioFile(actualFilename)) {
                                                return (
                                                    <div style={{ flex: 1, overflowY: 'auto', display: 'flex', alignItems: 'flex-start', justifyContent: 'center' }}>
                                                        <div style={{ width: '100%', maxWidth: '500px', display: 'flex', flexDirection: 'column', gap: 'var(--space-9)', alignItems: 'center', padding: 'var(--space-9) var(--space-6)' }}>
                                                            <div style={{ width: '100%', aspectRatio: '1/1', borderRadius: 'var(--radius-4)', overflow: 'hidden', boxShadow: 'var(--shadow-lg)', border: '1px solid var(--border-color)' }}>
                                                                <Thumbnail file={previewFile} size="100%" />
                                                            </div>
                                                            <div style={{ textAlign: 'center', background: 'var(--surface-color)', padding: 'var(--space-8)', borderRadius: 'var(--radius-4)', width: '100%', border: '1px solid var(--border-color)', boxSizing: 'border-box' }}>
                                                                <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', marginBottom: 'var(--space-4)', wordBreak: 'break-all' }}>{actualFilename}</h3>
                                                                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('sidebar.previewNotAvailable')} ({t('sidebar.convertMedia')})</p>
                                                                <a href={resolveUrl('content')} download={actualFilename} style={{ color: 'var(--accent-primary)', marginTop: 'var(--space-7)', display: 'inline-block', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)' }}>{t('preview.downloadFile')}</a>
                                                                <div style={{ marginTop: 'var(--space-7)' }}>
                                                                    <React.Suspense fallback={null}>
                                                                        <MediaInfoPanel
                                                                            fileUuid={actualFileUuid}
                                                                            filename={actualFilename}
                                                                            shareToken={shareToken}
                                                                            fileSizeBytes={metadata.size}
                                                                        />
                                                                    </React.Suspense>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    </div>
                                                );
                                            }

                                            // Final Text/Binary (double safety)
                                            return contentIsBinary ? (
                                                <BinaryPreview fileUuid={actualFileUuid} filename={actualFilename} shareToken={shareToken} shareSubPath={shareSubPath} />
                                            ) : renderTextEditor();
                                        })()}
                                    </div>
                                    </ErrorBoundary>
                                </React.Suspense>
                            )}
                        </div>
                    </motion.div>
                </AnimatePresence>
            </div>
            <AnimatePresence>
                {isAiChatOpen && (
                    <motion.aside
                        initial={{ opacity: 0, x: 28, scale: 0.985 }}
                        animate={{ opacity: 1, x: 0, scale: 1 }}
                        exit={{ opacity: 0, x: 28, scale: 0.985 }}
                        transition={{ type: 'spring', stiffness: 280, damping: 28 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            position: 'absolute',
                            top: '24px',
                            right: '24px',
                            bottom: '24px',
                            width: 'min(460px, calc(100vw - 64px))',
                            borderRadius: 'var(--radius-4)',
                            border: '1px solid var(--border-color)',
                            background: 'var(--panel-strong)',
                            boxShadow: 'var(--shadow-lg)',
                            overflow: 'hidden',
                            zIndex: 20,
                            display: 'flex',
                            flexDirection: 'column',
                            minWidth: 0,
                        }}
                    >
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                setIsAiChatOpen(false);
                            }}
                            aria-label={t('common.close') || 'Close'}
                            className="ui-icon-button ui-icon-button--round"
                            style={{ position: 'absolute', top: '12px', right: '12px', zIndex: 2 }}
                        >
                            <X size={16} />
                        </button>
                        <div style={{ flex: 1, minHeight: 0, padding: 'var(--space-5)' }}>
                            <React.Suspense fallback={<div className="status-pane status-pane--filled">{t('preview.loadingPreview')}</div>}>
                                <AIChat selectedFileUuid={aiChatFileUuid} autoFocus />
                            </React.Suspense>
                        </div>
                    </motion.aside>
                )}
            </AnimatePresence>
            {hasNext ? (
                <button
                    className="full-preview-nav"
                    onClick={(e) => { e.stopPropagation(); handleNext(); }}
                >
                    <ChevronRight size={32} />
                </button>
            ) : <div className="full-preview-nav-placeholder" style={{ width: '56px', flexShrink: 0 }} />}
        </div>
        </ShareProvider>,
        document.body
    );
};

export default FullPreviewOverlay;
