import React, { useCallback, useEffect, useState } from 'react';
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
} from './MediaInfoSheet';
import CloseConfirmModal from './Modals/CloseConfirmModal';
import type { ArchiveEntry } from './Viewers/ArchiveViewer';
import { findViewer, resolveViewerProps, type MidiHandoff } from './Viewers/Registry';
import { EmulatorFrame } from './Viewers/Common/EmulatorFrame';
import { toFiniteNumber } from './utils/ocrRegions';
import ErrorBoundary from '../common/ErrorBoundary';
import ZoomablePreviewImage from './ZoomablePreviewImage';
import { ShareProvider } from './Viewers/Common/ShareProvider';
import { needsPreviewText } from './utils/previewText';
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
    formatSize, isTextFile, isImageFile, isAudioFile,
    isRomFile, isPotentiallyRom,
    isVideoFile, isArchiveFile, is3DFile, isBinaryFile, isSpecializedImageFile,
    getRomSystem, isLikelyBinary, isEpsFile,
    isBrowserPlayableVideo, isExifRotatableImage
} from '../../utils/fileUtils';
import type { Inode } from '../../types';
import { api } from '../../lib/api';
import { useModalLayer } from '../../hooks/useModalLayer';
import { useApiResource } from '../../hooks/useApiResource';
import { usePreviewFaceActions } from './Preview/usePreviewFaceActions';
import { previewEndpoint, type PreviewEndpointKind } from './Preview/previewEndpoint';
import { previewMediaSources } from './Preview/previewMediaSources';
import { usePhotoRotation } from './Preview/usePhotoRotation';
import { usePreviewOcr } from './Preview/usePreviewOcr';
import { usePreviewText } from './Preview/usePreviewText';
import { useUnsavedCloseGuard } from './Preview/useUnsavedCloseGuard';
import { useInlineMediaPage } from './Preview/useInlineMediaPage';
import { useSwipeNavigation } from './Preview/useSwipeNavigation';
import type { PreviewRichMetadata } from './Preview/previewTypes';
import styles from './FullPreviewOverlay.module.css';

const EMPTY_ARCHIVE_ENTRIES: ArchiveEntry[] = [];
const EMPTY_FACES: PreviewPhotoFace[] = [];

const isRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null && !Array.isArray(value)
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

const FullPreviewOverlay: React.FC<FullPreviewOverlayProps> = (props) => {
    const { t } = useTranslation();
    const modalLayerRef = useModalLayer<HTMLDivElement>();
    const configContext = useOptionalConfig();
    const {
        file, fileUuid, filename, onClose, onSave, saveLoading, previewLoading,
        editContent, setEditContent, archiveEntries = EMPTY_ARCHIVE_ENTRIES,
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

    const isShareMode = !!shareToken;
    const isPhysicalStorage = file?.storage_mode === 'FileSystem' || (!file && actualFileUuid && /^\d+$/.test(actualFileUuid));
    const resolveUrl = useCallback((kind: PreviewEndpointKind = 'content') => previewEndpoint(kind, {
        fileUuid: actualFileUuid,
        shareToken,
        physicalStorage: Boolean(isPhysicalStorage),
    }), [actualFileUuid, isPhysicalStorage, shareToken]);
    // What the server probed about the file (the media streams, the archive
    // type), when the caller did not pass it. Keyed by its URL: another file's
    // answer is never shown for this one.
    const richMetadataResource = useApiResource<PreviewRichMetadata>(richMetadata ? null : resolveUrl('metadata'));
    const localRichMetadata = isRecord(richMetadataResource.data) ? richMetadataResource.data : null;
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
    const [actionPhotoDetail, setActionPhotoDetail] = useState<{
        fileUuid: string;
        detail: PreviewPhotoDetail;
    } | null>(null);
    // The photo library's record of an image or video opened from the file
    // list (the photos view passes its own). Optional: a file outside the
    // library has none.
    const fetchesPhotoDetail = photoDetail === undefined && Boolean(lookupPhotoFileUuid && hasInlineMediaPage);
    const photoDetailResource = useApiResource<PreviewPhotoDetail>(fetchesPhotoDetail && lookupPhotoFileUuid
        ? (shareToken
            ? api.public(`shares/${shareToken}/photos/assets/by-file/${encodeURIComponent(lookupPhotoFileUuid)}`)
            : api.fs(`photos/assets/by-file/${encodeURIComponent(lookupPhotoFileUuid)}`))
        : null);
    const localPhotoDetail = photoDetailResource.data ?? null;
    // The listing of an archive, when the caller did not pass one.
    const archiveResource = useApiResource<ArchiveEntry[]>(
        archiveEntries.length === 0 && isArchiveFile(actualFilename) ? resolveUrl('archive') : null,
    );
    const localArchiveEntries = archiveEntries.length > 0
        ? archiveEntries
        : (Array.isArray(archiveResource.data) ? archiveResource.data : EMPTY_ARCHIVE_ENTRIES);
    const [isAiChatOpen, setIsAiChatOpen] = useState(false);
    const [direction, setDirection] = useState(0);
    // The Gerber archive's tab, as picked on this file; until then a Gerber
    // archive opens on its rendering.
    const [gerberTabChoice, setGerberTabChoice] = useState<{ contentKey: string; mode: 'default' | 'gerber' } | null>(null);
    const previewMode = gerberTabChoice?.contentKey === contentKey
        ? gerberTabChoice.mode
        : (finalRichMetadata?.archive_type === 'gerber' ? 'gerber' : 'default');
    // "Load the original" was asked for this file (another file starts on its preview).
    const [originalRequestedFor, setOriginalRequestedFor] = useState<string | null>(null);
    const showOriginalPreview = originalRequestedFor === contentKey;
    
    const aiChatFileUuid = actualFileUuid && actualFileUuid !== 'root' ? actualFileUuid : undefined;
    const canOpenAiChat = !isShareMode && Boolean(aiChatFileUuid);


    const canDownloadContent = actualFileUuid !== 'root';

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

    const handleLoadOriginalPreview = useCallback(() => {
        setOriginalRequestedFor(contentKey);
    }, [contentKey]);

    // A `.ts` that is not a transport stream is source text; otherwise the
    // registry and the extension decide whether the preview reads the text.
    const wantsRawText = React.useMemo(
        () => {
            if (sniffsVideo) return sniffedVideo === false;
            const viewer = findViewer(actualFilename, richMetadata);
            return needsPreviewText(actualFilename, Boolean(viewer), Boolean(viewer?.acceptsText));
        },
        [actualFilename, richMetadata, sniffsVideo, sniffedVideo]
    );
    const videoSniffPending = sniffsVideo && sniffedVideo === null && Boolean(actualFileUuid || shareToken);
    const text = usePreviewText({
        contentKey,
        contentUrl: resolveUrl('content'),
        wantsText: wantsRawText,
        canRead: Boolean(actualFileUuid || shareToken),
        editContent,
        setEditContent,
        onSave,
        otherLoading: Boolean(previewLoading) || videoSniffPending,
    });
    const { isDirty } = text;
    const guard = useUnsavedCloseGuard({
        shouldWarn: text.shouldWarn,
        save: text.save,
        canSave: text.canSave,
        discard: () => text.setIsDirty(false),
        onClose,
        persistent: hideCloseButton,
    });
    const mediaPage = useInlineMediaPage(hasInlineMediaPage, contentKey);
    const { scrollPageRef, mediaSectionRef, infoSectionRef } = mediaPage;

    const rotationEnabled = !isShareMode && isExifRotatableImage(actualFilename);


    const handlePrev = () => {
        if (!guard.confirmLeave()) return;
        setDirection(-1);
        onPrev?.();
    };

    const handleNext = () => {
        if (!guard.confirmLeave()) return;
        setDirection(1);
        onNext?.();
    };
    const handleClose = guard.requestClose;
    const swipe = useSwipeNavigation({ onPrev: hasPrev ? handlePrev : null, onNext: hasNext ? handleNext : null });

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
            if (guard.modalOpen) {
                guard.escapeModal();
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
        'preview.toggleInfo': () => mediaPage.toggle(),
        'preview.download': () => triggerDownload(),
        'preview.togglePlay': () => {
            if (actualFilename.toLowerCase().endsWith('.mid')) return false;
            if (isTextFile(actualFilename)) return false;

            // The players answer the key in their own scopes; here it is only
            // swallowed, so the page behind the preview does not scroll.
        },
        'preview.save': () => {
            if (!onSave || isShareMode) return false;
            if (!isTextFile(actualFilename) && !actualFilename.toLowerCase().endsWith('.drawio')) return false;
            if (isDirty) void text.save();
        },
        'preview.toggleAiChat': () => {
            if (!canOpenAiChat) return false;
            setIsAiChatOpen((current) => !current);
        },
    });

    // A `.zip` may be a ROM set: the server looks inside and names the system.
    const romDetect = useApiResource<{ system?: unknown; is_mame_rom?: unknown }>(
        actualFilename.toLowerCase().endsWith('.zip') ? resolveUrl('rom-detect') : null,
    );
    const detectedRomSystem = typeof romDetect.data?.system === 'string' ? romDetect.data.system.trim() : '';
    const zipRomSystem = !romDetect.data?.is_mame_rom && detectedRomSystem ? detectedRomSystem : null;

    const handleSaveWrapper = () => {
        void text.save();
    };

    const finalPhotoDetail = actionPhotoDetail?.fileUuid === lookupPhotoFileUuid
        ? actionPhotoDetail.detail
        : (photoDetail ?? localPhotoDetail);
    const {
        previewUrl: photoPreviewUrl,
        posterUrl: photoPreviewPosterUrl,
        canLoadHeicHighQuality,
        previewSourceVisible,
        showPreviewSourceMenu,
        readyPreviewUrl,
        imageHighResolutionUrl,
    } = previewMediaSources({
        filename: actualFilename,
        photoAsset: finalPhotoDetail?.asset,
        fileUrls: file as (Inode & { preview_url?: string | null; thumbnail_url?: string | null }) | undefined,
        derivativeGenerationEnabled: photoDerivativeGenerationEnabled,
        heicHighQualityEnabled: photoHeicHighQualityEnabled,
        showsAsVideo,
        originalRequested: showOriginalPreview,
        contentUrl: resolveUrl('content'),
        thumbnailUrl: resolveUrl('thumbnail'),
    });
    const previewSourceUrl = readyPreviewUrl || undefined;
    // Wait for the library's record before loading the full-size original:
    // it may carry a lighter preview.
    const shouldDeferOriginalImageLoad = fetchesPhotoDetail && photoDetailResource.loading;
    const rotation = usePhotoRotation({
        fileUuid: actualFileUuid,
        allowed: !isShareMode,
        getBaseOrientation: () => finalPhotoDetail?.asset?.orientation ?? null,
        readyPreviewUrl,
    });
    const { rotateBy, degrees: rotationDegrees, isRotating } = rotation;
    const imagePreviewUrl = rotation.previewUrl || undefined;
    const ocr = usePreviewOcr(actualFileUuid, resolveUrl('ocr'));
    const richMetadataSize = toFiniteNumber(finalRichMetadata?.size) ?? toFiniteNumber(finalRichMetadata?.format?.size);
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
        onOriginalLoadError: () => setOriginalRequestedFor(null),
        loadOriginalRequested: showOriginalPreview,
        deferOriginalLoad: false,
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

    const currentEditContent = text.content;
    const rawTextResult = text.result;
    const rawTextPending = text.pending;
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
                onChange={text.onEditorChange}
                filename={actualFilename}
                fileUuid={actualFileUuid}
                fileSizeBytes={metadata.size}
                readOnly={isShareMode || !onSave || Boolean(textCut) || Boolean(textNotUtf8)}
                shareToken={shareToken}
                shareSubPath={shareSubPath}
                onPeerCountChange={text.setPeerCount}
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

    const faceActions = usePreviewFaceActions({
        photoApiBase: photoApiBasePath,
        fileUuid: lookupPhotoFileUuid,
        faces: finalPhotoDetail?.faces ?? EMPTY_FACES,
        enabled: !isShareMode,
        onSelectSubject: onPhotoFaceSelect,
        onFacesChanged: onPhotoFacesChanged,
        onDetailRefreshed: (detailFileUuid, detail) => setActionPhotoDetail({ fileUuid: detailFileUuid, detail }),
    });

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
        {/* A dialog over the app, except on a shared file's page, where the
            preview is the page itself and cannot be closed. Named by the file
            directly: while one file slides out and the next slides in, two
            cards (and two titles) are on screen.
            pointer-only: a click outside the card closes it, as Escape and the
            close button do. */}
        <div className="full-preview-overlay"
            ref={isPersistent ? undefined : modalLayerRef}
            role={isPersistent ? undefined : 'dialog'}
            aria-modal={isPersistent ? undefined : true}
            aria-label={isPersistent ? undefined : actualFilename}
            onClick={isPersistent ? undefined : () => {
                handleClose();
            }}>
            <CloseConfirmModal {...guard.modalProps} />
            {hasPrev ? (
                <button
                    type="button"
                    className="full-preview-nav"
                    onClick={(e) => { e.stopPropagation(); handlePrev(); }}
                    aria-label={t('preview.previousFile')}
                    title={t('preview.previousFile')}
                >
                    <ChevronLeft size={32} />
                </button>
            ) : <div className={`full-preview-nav-placeholder ${styles.navPlaceholder}`} />}
            <div
                className="full-preview-shell"
                onTouchStart={hasInlineMediaPage ? undefined : swipe.onTouchStart}
                onTouchEnd={hasInlineMediaPage ? undefined : swipe.onTouchEnd}
                onTouchCancel={hasInlineMediaPage ? undefined : swipe.onTouchCancel}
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
                        className={`glass full-preview-card ${hasInlineMediaPage ? 'full-preview-card--inline-media' : ''} ${styles.previewCard}`}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="full-preview-header">
                            <div className={styles.fileHeading}>
                                <div className={styles.fileIcon}>
                                    <FileIcon file={previewFile} size={24} />
                                </div>
                                <div className={`full-preview-file-info ${styles.fileInfo}`}>
                                    <h3 className="full-preview-title ui-text-ellipsis" title={actualFilename}>{actualFilename}</h3>
                                    <p className={`full-preview-meta ui-text-ellipsis ${styles.fileMeta}`}>{formatSize(metadata.size)} • {metadata.mime}</p>
                                </div>
                            </div>
                            <div className={styles.headerActions}>
                                {(isTextFile(actualFilename) || actualFilename.toLowerCase().endsWith('.drawio')) && !isShareMode && onSave && (
                                    <button
                                        onClick={handleSaveWrapper}
                                        disabled={saveLoading || !isDirty}
                                        className={`ui-secondary-action ui-brighten-hover ${styles.saveButton} ${saveLoading ? styles.saveButtonBusy : isDirty ? styles.saveButtonReady : styles.saveButtonDone} ${isDirty ? styles.saveButtonDirty : styles.saveButtonClean}`}
                                    >
                                        {saveLoading ? <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}><Clock size={16} /></motion.div> : <Save size={16} />}
                                        {saveLoading ? t('preview.saving') : (isDirty ? t('preview.saveChanges') : t('preview.saved'))}
                                        {isDirty && <div className={styles.unsavedDot} />}
                                    </button>
                                )}
                                {hasInlineMediaPage && canShowMediaInfo && (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            mediaPage.toggle();
                                        }}
                                        title={mediaPage.section === 'info'
                                            ? t('preview.mediaInfo.backToImage')
                                            : t('preview.mediaInfo.title')}
                                        aria-label={mediaPage.section === 'info'
                                            ? t('preview.mediaInfo.backToImage')
                                            : t('preview.mediaInfo.title')}
                                        className={`ui-secondary-action ${styles.mediaInfoToggle}`}
                                    >
                                        {mediaPage.section === 'info' ? <ImageIcon size={18} /> : <Info size={18} />}
                                    </button>
                                )}
                                {canDownloadContent && (
                                    isShareMode ? (
                                        <a href={resolveUrl('content')} download={actualFilename} className={`ui-primary-action ${styles.shareDownloadButton}`}>
                                            <Download size={18} />
                                            {downloadLabel}
                                        </a>
                                    ) : (
                                        <a
                                            href={resolveUrl('content')}
                                            download={actualFilename}
                                            className={`ui-secondary-action ${styles.downloadButton}`}
                                            title={downloadLabel}
                                            aria-label={downloadLabel}
                                        >
                                            <Download size={18} />
                                        </a>
                                    )
                                )}
                                {!hideCloseButton && (
                                    <button type="button" onClick={handleClose} aria-label={t('common.close') || 'Close'} title={t('common.close') || 'Close'} className={styles.closeButton}>
                                        <X size={24} />
                                    </button>
                                )}
                            </div>
                        </div>
                        <div className={styles.previewBody}>
                            {currentPreviewLoading ? (
                                <div className="status-pane status-pane--filled">{t('preview.loadingPreview')}</div>
                            ) : hasInlineMediaPage ? (
                                <div
                                    ref={scrollPageRef}
                                    className={`full-preview-scroll-page scrollbar-hidden ${styles.mediaScrollPage}`}
                                    {...mediaPage.pageHandlers}
                                    onTouchStart={swipe.onTouchStart}
                                    onTouchEnd={swipe.onTouchEnd}
                                    onTouchCancel={() => { swipe.onTouchCancel(); mediaPage.cancelDrag(); }}
                                >
                                    {/* The photo/video stage. It still keeps a fixed neutral
                                        ground in both themes - an image is judged against a
                                        constant, the way a light box is - but that is now the
                                        section's own `--media-ground`, not a `data-theme="dark"`
                                        island re-pointing every token inside it. The controls
                                        that float here take the `--on-media-*` family, which is
                                        fixed for the same reason. */}
                                    <section
                                        ref={mediaSectionRef}
                                        className={`full-preview-scroll-section full-preview-scroll-section--media ${styles.mediaSection}`}
                                    >
                                        <div className={styles.mediaStage}>
                                            {isVideoFile(actualFilename) ? (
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
                                                    onOriginalLoadError={() => setOriginalRequestedFor(null)}
                                                    ocrMetadata={ocr.metadata}
                                                    ocrMetadataStatus={ocr.status}
                                                    onRequestOcrMetadata={ocr.request}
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
                                            ref={infoSectionRef}
                                            className={`full-preview-scroll-section full-preview-scroll-section--info ${styles.infoSection}`}
                                        >
                                            {rotationEnabled && (
                                                <div className={styles.rotateControls}>
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            rotateBy(-90);
                                                        }}
                                                        disabled={isRotating}
                                                        title={t('preview.rotate.left')}
                                                        aria-label={t('preview.rotate.left')}
                                                        className={`ui-secondary-action ${styles.rotateButton} ${isRotating ? styles.rotateButtonRotating : styles.rotateButtonReady}`}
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
                                                        title={t('preview.rotate.right')}
                                                        aria-label={t('preview.rotate.right')}
                                                        className={`ui-secondary-action ${styles.rotateButton} ${isRotating ? styles.rotateButtonRotating : styles.rotateButtonReady}`}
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
                                                {...faceActions}
                                                sessionRotationDegrees={rotationDegrees}
                                                sessionRotationBaseOrientation={rotation.baseOrientation}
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
                                    <div className={styles.viewerPane}>
                                        {(() => {
                                            // 1. Registry (Dedicated Viewers) - Priority #1
                                            const viewer = registryViewer;
                                            if (viewer) {
                                                const ViewerComp = viewer.component;
                                                const vProps = resolveViewerProps(viewer, {
                                                    actualFileUuid, actualFilename, file, shareToken, shareSubPath, shareParentUuid,
                                                    midiHandoff, setMidiHandoff, metadata, isShareMode,
                                                    setIsDirty: text.setIsDirty,
                                                    registerSaveHandler: text.registerSaveHandler,
                                                    richMetadata: finalRichMetadata,
                                                    photoPreviewUrl,
                                                    photoPreviewPosterUrl,
                                                    isPreview: previewSourceVisible,
                                                    onLoadOriginalPreview: handleLoadOriginalPreview,
                                                    loadOriginalRequested: showOriginalPreview,
                                                    originalSourceUrl: resolveUrl('content'),
                                                    onOriginalLoadError: () => setOriginalRequestedFor(null),
                                                    deferOriginalLoad: false,
                                                });
                                                return (
                                                    <div className={styles.registryViewer}>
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
                                                        <div className={styles.gerberArchiveView}>
                                                            <div className={styles.gerberTabBar}>
                                                                <ViewModeTabs
                                                                    active={previewMode}
                                                                    onChange={(key) => setGerberTabChoice({ contentKey, mode: key })}
                                                                    items={[
                                                                        { key: 'default', label: <><Layers size={14} />{t('preview.archiveList')}</> },
                                                                        { key: 'gerber', label: <><Play size={14} />{t('preview.preview')}</> },
                                                                    ]}
                                                                />
                                                            </div>
                                                            <div className={styles.gerberContent}>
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
                                                    <div className={styles.imageStage}>
                                                        <ZoomablePreviewImage
                                                            key={actualFileUuid}
                                                            sourceKey={actualFileUuid}
                                                            previewSrc={imagePreviewUrl}
                                                            originalSrc={imageHighResolutionUrl}
                                                            deferOriginalLoad={shouldDeferOriginalImageLoad}
                                                            loadOriginalRequested={showOriginalPreview}
                                                            alt={actualFilename}
                                                            onLoadOriginal={handleLoadOriginalPreview}
                                                            onOriginalLoadError={() => setOriginalRequestedFor(null)}
                                                            ocrMetadata={ocr.metadata}
                                                            ocrMetadataStatus={ocr.status}
                                                            onRequestOcrMetadata={ocr.request}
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
                                                if (!isBrowserPlayableVideo(actualFilename)) {
                                                    // Browser cannot decode this container/codec —
                                                    // show codec details (MediaInfo) instead of a black player.
                                                    return (
                                                        <div className={styles.fallbackScroll}>
                                                            <div className={styles.videoFallbackColumn}>
                                                                <div className={styles.videoFallbackThumbnail}>
                                                                    <Thumbnail file={previewFile} size="100%" />
                                                                </div>
                                                                <div className={styles.fallbackCard}>
                                                                    <h3 className={styles.fallbackTitle}>{actualFilename}</h3>
                                                                    <p className={styles.fallbackNote}>{t('sidebar.previewNotAvailable')} ({t('sidebar.convertMedia')})</p>
                                                                    <a href={resolveUrl('content')} download={actualFilename} className={styles.videoFallbackDownload}>{t('preview.downloadFile')}</a>
                                                                    <div className={styles.fallbackMediaInfo}>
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
                                                    <div className={styles.fallbackScroll}>
                                                        <div className={styles.audioFallbackColumn}>
                                                            <div className={styles.audioFallbackCover}>
                                                                <Thumbnail file={previewFile} size="100%" />
                                                            </div>
                                                            <div className={styles.fallbackCard}>
                                                                <h3 className={styles.fallbackTitle}>{actualFilename}</h3>
                                                                <p className={styles.fallbackNote}>{t('sidebar.previewNotAvailable')} ({t('sidebar.convertMedia')})</p>
                                                                <a href={resolveUrl('content')} download={actualFilename} className={styles.audioFallbackDownload}>{t('preview.downloadFile')}</a>
                                                                <div className={styles.fallbackMediaInfo}>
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
                        className={styles.aiChatPanel}
                    >
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                setIsAiChatOpen(false);
                            }}
                            aria-label={t('common.close') || 'Close'}
                            className={`ui-icon-button ui-icon-button--round ${styles.aiChatCloseButton}`}
                        >
                            <X size={16} />
                        </button>
                        <div className={styles.aiChatBody}>
                            <React.Suspense fallback={<div className="status-pane status-pane--filled">{t('preview.loadingPreview')}</div>}>
                                <AIChat selectedFileUuid={aiChatFileUuid} autoFocus />
                            </React.Suspense>
                        </div>
                    </motion.aside>
                )}
            </AnimatePresence>
            {hasNext ? (
                <button
                    type="button"
                    className="full-preview-nav"
                    onClick={(e) => { e.stopPropagation(); handleNext(); }}
                    aria-label={t('preview.nextFile')}
                    title={t('preview.nextFile')}
                >
                    <ChevronRight size={32} />
                </button>
            ) : <div className={`full-preview-nav-placeholder ${styles.navPlaceholder}`} />}
        </div>
        </ShareProvider>,
        document.body
    );
};

export default FullPreviewOverlay;
