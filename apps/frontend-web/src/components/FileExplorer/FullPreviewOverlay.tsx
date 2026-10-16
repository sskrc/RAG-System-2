import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Clock, Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import PreviewSourceMenu from './Viewers/Common/PreviewSourceMenu';
import MediaInfoSheet, {
    type PreviewPhotoDetail,
    type PreviewPhotoFace,
} from './MediaInfoSheet';
import CloseConfirmModal from './Modals/CloseConfirmModal';
import type { ArchiveEntry } from './Viewers/ArchiveViewer';
import { findViewer, type MidiHandoff } from './Viewers/Registry';
import { EmulatorFrame } from './Viewers/Common/EmulatorFrame';
import { toFiniteNumber } from './utils/ocrRegions';
import ErrorBoundary from '../common/ErrorBoundary';
import ZoomablePreviewImage from './ZoomablePreviewImage';
import { ShareProvider } from './Viewers/Common/ShareProvider';
import { needsPreviewText } from './utils/previewText';
import { MPEG_TS_SNIFF_BYTES, isMpegTsHead } from './utils/mpegTsSniff';
import { fetchHead } from '../../lib/rangeBuffer';
import { useShortcutScope, useShortcuts } from '../../shortcuts';
import { useOptionalConfig } from '../../contexts/ConfigContext';
import {
    formatSize, isTextFile, isImageFile,
    isRomFile, isPotentiallyRom,
    isVideoFile, isArchiveFile, isSpecializedImageFile,
    getRomSystem, isLikelyBinary, isExifRotatableImage,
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
import { planPreviewBody } from './Preview/planPreviewBody';
import PreviewHeader from './Preview/PreviewHeader';
import PreviewNavButton from './Preview/PreviewNavButton';
import PreviewRotateControls from './Preview/PreviewRotateControls';
import PreviewAiChatPanel from './Preview/PreviewAiChatPanel';
import PreviewTextEditor from './Preview/PreviewTextEditor';
import InlineMediaPage from './Preview/InlineMediaPage';
import RegistryViewerHost from './Preview/RegistryViewerHost';
import GerberArchiveView from './Preview/GerberArchiveView';
import UnplayableAudioFallback from './Preview/UnplayableAudioFallback';
import type { PreviewRichMetadata, PreviewViewerContext } from './Preview/previewTypes';
import styles from './FullPreviewOverlay.module.css';

const VideoPlayer = React.lazy(() => import('./Viewers/Video/VideoPlayer'));
const ArchiveViewer = React.lazy(() => import('./Viewers/ArchiveViewer').then((module) => ({ default: module.ArchiveViewer })));
const BinaryPreview = React.lazy(() => import('./Viewers/Code/BinaryPreview'));

const EMPTY_ARCHIVE_ENTRIES: ArchiveEntry[] = [];
const EMPTY_FACES: PreviewPhotoFace[] = [];

const isRecord = (value: unknown): value is Record<string, unknown> => (
    typeof value === 'object' && value !== null && !Array.isArray(value)
);

interface FullPreviewOverlayProps {
    file?: Inode;
    fileUuid?: string;
    filename?: string;
    onClose: () => void;
    onSave?: () => boolean | void | Promise<boolean | void>;
    saveLoading?: boolean;
    editContent?: string;
    setEditContent?: (content: string) => void;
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
        file, fileUuid, filename, onClose, onSave, saveLoading,
        editContent, setEditContent,
        photoDetail, onPhotoFaceSelect, photoApiBase = api.fsBase('photos'), onPhotoFacesChanged,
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
    const isPhysicalStorage = file?.storage_mode === 'FileSystem';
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
    // The listing of an archive; the preview shows its loading state until it is in.
    const archiveResource = useApiResource<ArchiveEntry[]>(isArchiveFile(actualFilename) ? resolveUrl('archive') : null);
    const localArchiveEntries = Array.isArray(archiveResource.data) ? archiveResource.data : EMPTY_ARCHIVE_ENTRIES;
    const archivePending = archiveResource.loading;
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
        otherLoading: archivePending || videoSniffPending,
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
            if (!text.canSave) return false;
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

    const currentEditContent = text.content;
    const rawTextResult = text.result;
    const rawTextPending = text.pending;
    const currentPreviewLoading = archivePending || rawTextPending || videoSniffPending;
    // The head decided binary: there is no text, and BinaryPreview reads its
    // own head. It is decided once per file, so an edit can never flip an
    // open editor into the hex view; the live-content test stays where it
    // was (`.dat` and the final fallback).
    const headIsBinary = rawTextResult?.kind === 'binary';
    const contentIsBinary = headIsBinary || isLikelyBinary(currentEditContent || '');
    // A viewer that also has to see the text (`acceptsText`, PA-190): a `.xml`
    // that is not a score goes to the text editor instead of the MusicXML
    // viewer. Until the text is in, the overlay shows its loading state anyway.
    const registryViewer = matchedViewer?.acceptsText
        && rawTextResult?.kind === 'text'
        && !matchedViewer.acceptsText(rawTextResult.text, actualFilename)
        ? null
        : matchedViewer;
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

    const viewerContext: PreviewViewerContext = {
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
    };
    // The text editor saves through the caller (the explorer), and only it:
    // another body has no text of the file to save.
    const textEditable = !isShareMode && Boolean(onSave);
    const plan = planPreviewBody({
        filename: actualFilename,
        loading: currentPreviewLoading,
        inlineMedia: hasInlineMediaPage,
        viewer: registryViewer,
        archiveListed: localArchiveEntries.length > 0,
        richMetadataKnown: Boolean(finalRichMetadata),
        canRead: Boolean(actualFileUuid || isShareMode),
        gerberArchive: isGerberArchive,
        emulator: Boolean(shouldUseEmulator),
        headIsBinary,
        contentIsBinary,
    });
    // The text editor registers its save like any viewer that saves; nothing
    // else falls back to it.
    const textSaves = plan.kind === 'text' && textEditable;
    const { registerSaveHandler, saveText } = text;
    useEffect(
        () => (textSaves ? registerSaveHandler(saveText) : undefined),
        [contentKey, registerSaveHandler, saveText, textSaves],
    );
    const spinner = (icon: React.ReactNode) => (
        <div className="status-pane status-pane--filled status-pane--stacked">
            <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: 'linear' }}>{icon}</motion.div>
            <p>{t('preview.loadingPreview')}</p>
        </div>
    );
    const binaryPreview = <BinaryPreview fileUuid={actualFileUuid} filename={actualFilename} shareToken={shareToken} shareSubPath={shareSubPath} />;
    const archiveList = (
        <React.Suspense fallback={<div className="status-pane status-pane--filled"><Clock size={28} className="animate-spin" /></div>}>
            <ArchiveViewer entries={localArchiveEntries} />
        </React.Suspense>
    );
    const renderBody = (): React.ReactNode => {
        switch (plan.kind) {
            case 'loading':
            case 'inline-media':
                return null;
            case 'viewer':
                return <RegistryViewerHost viewer={plan.viewer} context={viewerContext} fileKey={actualFileUuid || actualFilename} />;
            case 'archive-loading':
                return spinner(<Clock size={48} />);
            case 'gerber-archive':
                return (
                    <GerberArchiveView
                        mode={previewMode}
                        onModeChange={(mode) => setGerberTabChoice({ contentKey, mode })}
                        entries={localArchiveEntries}
                        fileUuid={actualFileUuid}
                        filename={actualFilename}
                        richMetadata={finalRichMetadata}
                        shareToken={shareToken}
                        shareSubPath={shareSubPath}
                    />
                );
            case 'emulator':
                return <EmulatorFrame romUrl={romUrlPath} system={emulatorSystem} />;
            case 'archive':
                return archiveList;
            case 'text':
                return (
                    <PreviewTextEditor
                        value={currentEditContent || ''}
                        onChange={text.onEditorChange}
                        filename={actualFilename}
                        fileUuid={actualFileUuid}
                        sizeBytes={metadata.size}
                        editable={textEditable}
                        loaded={rawTextResult?.kind === 'text' ? rawTextResult : null}
                        shareToken={shareToken}
                        shareSubPath={shareSubPath}
                        onPeerCountChange={text.setPeerCount}
                    />
                );
            case 'binary':
                return binaryPreview;
            case 'audio-unplayable':
                return (
                    <UnplayableAudioFallback
                        file={previewFile}
                        filename={actualFilename}
                        fileUuid={actualFileUuid}
                        contentUrl={resolveUrl('content')}
                        shareToken={shareToken}
                        sizeBytes={metadata.size}
                    />
                );
        }
    };
    const inlineStage = isVideoFile(actualFilename) ? (
        <React.Suspense fallback={<div className="status-pane status-pane--filled"><Clock size={28} className="animate-spin" /></div>}>
            <VideoPlayer fileUuid={actualFileUuid} filename={actualFilename} {...previewVideoProps} />
        </React.Suspense>
    ) : (
        <>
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
        </>
    );
    const inlineInfo = (
        <>
            {rotationEnabled && <PreviewRotateControls isRotating={isRotating} onRotate={rotateBy} />}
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
        </>
    );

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
            <PreviewNavButton direction="prev" onClick={hasPrev ? handlePrev : null} />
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
                        <PreviewHeader
                            file={previewFile}
                            filename={actualFilename}
                            sizeLabel={formatSize(metadata.size)}
                            mime={metadata.mime}
                            save={text.canSave
                                ? { loading: Boolean(saveLoading), dirty: isDirty, onSave: handleSaveWrapper }
                                : null}
                            info={hasInlineMediaPage ? { showing: mediaPage.section, onToggle: mediaPage.toggle } : null}
                            download={canDownloadContent ? { url: resolveUrl('content'), prominent: isShareMode } : null}
                            onClose={hideCloseButton ? null : handleClose}
                        />
                        <div className={styles.previewBody}>
                            {plan.kind === 'loading' ? (
                                <div className="status-pane status-pane--filled">{t('preview.loadingPreview')}</div>
                            ) : plan.kind === 'inline-media' ? (
                                <InlineMediaPage
                                    scrollPageRef={scrollPageRef}
                                    mediaSectionRef={mediaSectionRef}
                                    infoSectionRef={infoSectionRef}
                                    pageHandlers={mediaPage.pageHandlers}
                                    touchHandlers={{
                                        onTouchStart: swipe.onTouchStart,
                                        onTouchEnd: swipe.onTouchEnd,
                                        onTouchCancel: () => { swipe.onTouchCancel(); mediaPage.cancelDrag(); },
                                    }}
                                    stage={inlineStage}
                                    info={inlineInfo}
                                />
                            ) : (
                                <React.Suspense fallback={spinner(<Globe size={48} />)}>
                                    {/* What stays fixed in the preview does so locally and for
                                        a stated reason: a viewer whose root is `.vw-stage` keeps
                                        `--media-ground` under its pixels, anything floating on
                                        that stage takes `--on-media-*`, and a viewer that renders
                                        somebody else's document puts `data-theme="light"` on the
                                        page itself. The container has no opinion about any of it.
                                        The built-in viewers below the registry parse user files
                                        too; without this boundary one throw replaced the entire
                                        app instead of just the preview pane. */}
                                    <ErrorBoundary
                                        label={`preview:${actualFilename}`}
                                        resetKey={actualFileUuid || actualFilename}
                                        title={t('errors.boundary.viewerTitle')}
                                    >
                                        <div className={styles.viewerPane}>
                                            {renderBody()}
                                        </div>
                                    </ErrorBoundary>
                                </React.Suspense>
                            )}
                        </div>
                    </motion.div>
                </AnimatePresence>
            </div>
            <PreviewAiChatPanel open={isAiChatOpen} fileUuid={aiChatFileUuid} onClose={() => setIsAiChatOpen(false)} />
            <PreviewNavButton direction="next" onClick={hasNext ? handleNext : null} />
        </div>
        </ShareProvider>,
        document.body
    );
};

export default FullPreviewOverlay;
