import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Clock, Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import PreviewSourceMenu from './Viewers/Common/PreviewSourceMenu';
import MediaInfoSheet from './MediaInfoSheet';
import type { PhotoAssetDetail, PhotoFace } from '../Photos/photoTypes';
import CloseConfirmModal from './Modals/CloseConfirmModal';
import type { ArchiveContents, ArchiveEntry } from '../../types/api.generated';
import { chooseViewer, type ViewerDefinition } from './Viewers/Registry';
import { useSniffTests } from './Viewers/sniffLoader';
import { EmulatorFrame } from './Viewers/Common/EmulatorFrame';
import { toFiniteNumber } from './utils/ocrRegions';
import ErrorBoundary from '../common/ErrorBoundary';
import StatusPane from '../common/StatusPane';
import ZoomablePreviewImage from './ZoomablePreviewImage';
import { ShareProvider } from './Viewers/Common/ShareProvider';
import { useShortcutScope, useShortcuts } from '../../shortcuts';
import { useOptionalConfig } from '../../contexts/ConfigContext';
import {
    formatSize, isTextFile, isImageFile,
    isVideoFile, isArchiveFile,
    isExifRotatableImage,
} from '../../utils/fileUtils';
import type { Inode } from '../../types';
import { apiUrl, routes } from '../../lib/api';
import { useModalLayer } from '../../hooks/useModalLayer';
import { useApiResource } from '../../hooks/useApiResource';
import { usePreviewFaceActions } from './Preview/usePreviewFaceActions';
import { previewEndpoint, type PreviewEndpointKind } from './Preview/previewEndpoint';
import { previewMediaSources } from './Preview/previewMediaSources';
import { usePhotoRotation } from './Preview/usePhotoRotation';
import { usePreviewOcr } from './Preview/usePreviewOcr';
import { useWordCorrections } from './Viewers/Common/wordCorrections/useWordCorrections';
import { usePreviewHead } from './Preview/usePreviewHead';
import { usePreviewText } from './Preview/usePreviewText';
import { useUnsavedCloseGuard } from './Preview/useUnsavedCloseGuard';
import { useInlineMediaPage } from './Preview/useInlineMediaPage';
import { useSwipeNavigation } from './Preview/useSwipeNavigation';
import { planPreviewBody, type PreviewBodyPlan } from './Preview/planPreviewBody';
import PreviewHeader from './Preview/PreviewHeader';
import PreviewNavButton from './Preview/PreviewNavButton';
import PreviewRotateControls from './Preview/PreviewRotateControls';
import PreviewAiChatPanel from './Preview/PreviewAiChatPanel';
import { usePreviewTextWrite } from './Preview/usePreviewTextWrite';
import { mayHoldRomSet, routeArchive, type OpenAs } from './Preview/archiveRoute';
import PreviewTextEditor from './Preview/PreviewTextEditor';
import { preloadTextEditor } from './Preview/textEditorModule';
import InlineMediaPage from './Preview/InlineMediaPage';
import RegistryViewerHost from './Preview/RegistryViewerHost';
import GerberArchiveView from './Preview/GerberArchiveView';
import UnplayableAudioFallback from './Preview/UnplayableAudioFallback';
import type { DetachedFile, PreviewOpenAt, PreviewViewerContext } from './Preview/previewTypes';
import { useRichMetadata } from './richMetadata';
import { isChatKey } from '../RagSystemChat/chatKeys';
import styles from './FullPreviewOverlay.module.css';

const VideoPlayer = React.lazy(() => import('./Viewers/Video/VideoPlayer'));
const ArchiveViewer = React.lazy(() => import('./Viewers/ArchiveViewer').then((module) => ({ default: module.ArchiveViewer })));
const BinaryPreview = React.lazy(() => import('./Viewers/Code/BinaryPreview'));

const EMPTY_ARCHIVE_ENTRIES: ArchiveEntry[] = [];
const EMPTY_FACES: PhotoFace[] = [];

interface FullPreviewOverlayProps {
    file?: Inode;
    fileUuid?: string;
    filename?: string;
    onClose: () => void;
    /** The file was written from the text editor (the explorer reads its row again). */
    onSaved?: () => void;
    photoDetail?: PhotoAssetDetail | null;
    onPhotoFaceSelect?: (personId: number | null, clusterId: number | null) => void;
    onPhotoFacesChanged?: () => void | Promise<void>;
    /** How the user chose to open the file when it is not how it opens by itself ("play in the emulator"). */
    openAs?: OpenAs;
    shareToken?: string;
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
    /** Where in the file to open it: a line, a page, a second (`PreviewOpenAt`; an answer's source). */
    openAt?: PreviewOpenAt;
    /** A file outside the explorer (a conversation's), in place of `file`/`fileUuid`: only its bytes (`DetachedFile`). */
    detachedFile?: DetachedFile;
    /** A still picture is taken of it (`PreviewViewerContext.still`): the chat's `view_file` page. */
    still?: boolean;
    /** Said beside the file's size and type (a shared file's: until when its link opens). */
    note?: string;
    /** The file is a folder shown as a file (`folderFormats.ts`): how to go into it as a folder. */
    onOpenAsFolder?: () => void;
}

const FullPreviewOverlay: React.FC<FullPreviewOverlayProps> = (props) => {
    const { t } = useTranslation();
    // The keyboard is the exclusive `preview` scope's below, not the layer's.
    const modalLayerRef = useModalLayer<HTMLDivElement>('all', { keyboard: false });
    const configContext = useOptionalConfig();
    const {
        file, fileUuid, filename, onClose, onSaved,
        photoDetail, onPhotoFaceSelect, onPhotoFacesChanged,
        openAs,
        shareToken, shareParentUuid,
        onNext, onPrev, hasNext, hasPrev,
        isPersistent = false,
        hideCloseButton = false,
        videoStartMs = null,
        openAt,
        detachedFile,
        still = false,
        onOpenAsFolder,
        note,
    } = props;

    // A file outside the explorer is named by a key no file of the explorer's
    // has, so a route that needs one (the photo record, OCR) finds nothing;
    // those are not asked for it in the first place.
    const detachedKey = detachedFile ? `detached:${detachedFile.id}` : null;
    const actualFileUuid = detachedKey ?? (file?.file_uuid || fileUuid || 'root');
    const actualFilename = file?.name || filename || 'File';
    const lookupPhotoFileUuid = detachedKey ? null : (file?.file_uuid || fileUuid || null);
    const detachedUrl = detachedFile?.url;
    const detachedSource = detachedKey && detachedUrl !== undefined ? { key: detachedKey, url: detachedUrl } : undefined;
    const photoDerivativeGenerationEnabled = configContext?.config?.photo_derivative_generation_enabled ?? true;
    const photoHeicHighQualityEnabled = configContext?.config?.photo_heic_high_quality_enabled ?? true;

    const isShareMode = !!shareToken;
    const bytesOnly = Boolean(detachedFile);
    // A file outside the explorer that its owner serves to Collabora (`DetachedFile.office`).
    const detachedOffice = detachedFile?.office;
    const served = React.useMemo(() => (detachedOffice ? ['office'] : []), [detachedOffice]);
    // A file outside the explorer has its bytes and nothing else to read.
    const resolveUrl = useCallback((kind: PreviewEndpointKind = 'content') => {
        if (detachedUrl !== undefined) return kind === 'content' ? detachedUrl : '';
        return previewEndpoint(kind, { fileUuid: actualFileUuid, shareToken });
    }, [actualFileUuid, shareToken, detachedUrl]);
    // What the server's pipeline extracted from the file (the media streams,
    // the archive type), for the file shown here: the caller's selection may
    // be another (the preview steps on its own).
    // The bytes the preview shows, as the explorer last heard of them: overwritten on another screen, the
    // file's row comes back with a new version (`useLiveInodeSync` → `follow`), and what draws the old bytes
    // starts again (live-sync B2, code-leftovers-2026-12-20.md L9). `contentKey` stays: it also holds what the
    // user chose for the file (open as text, the Gerber tab), and the text editor follows its own saves.
    const bytesVersion = file?.content_version;
    const richMetadataState = useRichMetadata(actualFileUuid, { filename: actualFilename, shareToken, enabled: !bytesOnly, version: bytesVersion });
    const richMetadata = richMetadataState.metadata;
    const contentKey = `${actualFileUuid}\u0000${shareToken ?? ''}`;
    const versioned = (url: string) => (bytesVersion === undefined || !url ? url : `${url}${url.includes('?') ? '&' : '?'}v=${bytesVersion}`);
    const canRead = Boolean(actualFileUuid || shareToken);
    // A folder shown as a file (`folderFormats.ts`) has no bytes to read, as text or otherwise.
    const isFolder = file?.kind === 'Directory';
    // The listing of an archive; the preview shows its loading state until it is in.
    const archiveResource = useApiResource<ArchiveContents>(isArchiveFile(actualFilename) && !bytesOnly ? resolveUrl('archive') : null);
    const localArchiveEntries = archiveResource.data?.entries ?? EMPTY_ARCHIVE_ENTRIES;
    const archivePending = archiveResource.loading;
    // A `.zip` may be a ROM set: the server looks inside and names the system.
    const romDetect = useApiResource<{ system?: unknown; is_mame_rom?: unknown }>(
        mayHoldRomSet(actualFilename) && !bytesOnly ? resolveUrl('rom-detect') : null,
    );
    const detectedRomSystem = typeof romDetect.data?.system === 'string' ? romDetect.data.system.trim() : '';
    const zipRomSystem = !romDetect.data?.is_mame_rom && detectedRomSystem ? detectedRomSystem : null;
    const archiveRouting = routeArchive({ filename: actualFilename, archiveType: richMetadata?.archive_type, detectedZipSystem: zipRomSystem, openAs });

    // The body, first as far as it can be told without reading the file: the
    // head is read when it decides (a viewer's sniff, the `.ts` check, a body
    // that goes by it), and the body is planned again with it.
    const bodyInput = {
        filename: actualFilename,
        loading: archivePending,
        archiveListed: localArchiveEntries.length > 0,
        richMetadataKnown: richMetadataState.known,
        canRead,
        archiveRoute: archiveRouting.route,
        bytesOnly,
    };
    const unreadChoice = chooseViewer(actualFilename, richMetadata, null, { bytesOnly, served, isFolder });
    const unreadPlan = planPreviewBody({ ...bodyInput, viewer: unreadChoice, head: 'unread' });
    // The sniffs' code comes beside the head, for a file that a viewer has to look at.
    const sniffsReady = useSniffTests(unreadChoice.kind === 'needs-head');
    // How the file opened before it had a viewer of its own: the text editor is this body.
    const legacyUnreadPlan = planPreviewBody({ ...bodyInput, viewer: { kind: 'none' }, head: 'unread' });
    const headRead = usePreviewHead({
        contentKey,
        contentUrl: resolveUrl('content'),
        // A viewer's file is also asked whether it is text, for "open as text".
        wanted: canRead && !isFolder && (unreadPlan.kind === 'needs-head' || (unreadPlan.kind === 'viewer' && legacyUnreadPlan.kind === 'needs-head')),
    });
    const headBytes = headRead.head?.bytes ?? null;
    // useMemo keeps the viewer's identity across renders.
    const viewerChoice = React.useMemo(
        () => chooseViewer(actualFilename, richMetadata, sniffsReady ? headBytes : null, { bytesOnly, served, isFolder }),
        [actualFilename, richMetadata, headBytes, sniffsReady, bytesOnly, served, isFolder]
    );
    const headState = headRead.failed ? 'failed' : (headBytes ?? 'unread');
    const viewerPlan = planPreviewBody({ ...bodyInput, viewer: viewerChoice, head: headState });
    // "Open as text" is offered on a file with a viewer of its own that the
    // text editor used to open (`planPreviewBody` without the viewer says
    // `text`: not an archive, a ROM, a picture or video, a binary or audio
    // format, nor a head that looks binary). It is not remembered.
    const canOpenAsText = viewerPlan.kind === 'viewer' && !isFolder
        && planPreviewBody({ ...bodyInput, viewer: { kind: 'none' }, head: headState }).kind === 'text';
    const [asTextFor, setAsTextFor] = useState<string | null>(null);
    const openedAsText = canOpenAsText && asTextFor === contentKey;
    const plan: PreviewBodyPlan<ViewerDefinition> = openedAsText ? { kind: 'text' } : viewerPlan;
    // The text editor's code is read beside the head, not after it (editor-open-speed-2026-12-15.md S2).
    const mayShowText = plan.kind === 'needs-head' || plan.kind === 'text';
    useEffect(() => {
        if (mayShowText) preloadTextEditor();
    }, [mayShowText]);
    const hasInlineMediaPage = plan.kind === 'inline-media';
    const showsAsVideo = hasInlineMediaPage && isVideoFile(actualFilename);
    const [actionPhotoDetail, setActionPhotoDetail] = useState<{
        fileUuid: string;
        detail: PhotoAssetDetail;
    } | null>(null);
    // The photo library's record of an image or video opened from the file
    // list (the photos view passes its own). Optional: a file outside the
    // library has none.
    const fetchesPhotoDetail = photoDetail === undefined && Boolean(lookupPhotoFileUuid && hasInlineMediaPage);
    const photoDetailResource = useApiResource<PhotoAssetDetail>(fetchesPhotoDetail && lookupPhotoFileUuid
        ? apiUrl(routes.photoAssetByFile, { uuid: lookupPhotoFileUuid }, { share: shareToken })
        : null);
    const localPhotoDetail = photoDetailResource.data ?? null;
    const [isAiChatOpen, setIsAiChatOpen] = useState(false);
    const [direction, setDirection] = useState(0);
    // The Gerber archive's tab, as picked on this file; until then a Gerber
    // archive opens on its rendering.
    const [gerberTabChoice, setGerberTabChoice] = useState<{ contentKey: string; mode: 'default' | 'gerber' } | null>(null);
    const previewMode = gerberTabChoice?.contentKey === contentKey
        ? gerberTabChoice.mode
        : (archiveRouting.route === 'gerber' ? 'gerber' : 'default');
    // "Load the original" was asked for this file (another file starts on its preview).
    const [originalRequestedFor, setOriginalRequestedFor] = useState<string | null>(null);
    const showOriginalPreview = originalRequestedFor === contentKey;
    
    const aiChatFileUuid = actualFileUuid && actualFileUuid !== 'root' && !bytesOnly ? actualFileUuid : undefined;
    const canOpenAiChat = !isShareMode && Boolean(aiChatFileUuid);


    const canDownloadContent = actualFileUuid !== 'root' && !isFolder;
    // Nothing is written back through a share link, or to a file outside the explorer.
    const readOnly = isShareMode || bytesOnly;

    const handleLoadOriginalPreview = () => setOriginalRequestedFor(contentKey);

    const textWrite = usePreviewTextWrite(bytesOnly ? undefined : (file?.file_uuid || fileUuid), onSaved);
    const text = usePreviewText({
        contentKey,
        contentUrl: resolveUrl('content'),
        head: headRead.head,
        headFailed: headRead.failed,
        wantsText: plan.kind === 'text',
        writeText: textWrite.write,
        otherLoading: archivePending || headRead.pending,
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
    const handleToggleAsText = () => {
        if (!guard.confirmLeave()) return;
        text.setIsDirty(false);
        setAsTextFor(openedAsText ? null : contentKey);
    };
    const mediaPage = useInlineMediaPage(hasInlineMediaPage, contentKey);
    const { scrollPageRef, mediaSectionRef, infoSectionRef } = mediaPage;

    const rotationEnabled = !readOnly && isExifRotatableImage(actualFilename);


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
        // The unsaved-changes question is a layer of its own and takes its
        // Escape before this scope sees it.
        'preview.close': ({ event }) => {
            // Escape inside the chat's own dialog is the chat's (chatKeys.ts).
            if (isChatKey(event)) return false;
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
            if (isTextFile(actualFilename)) return false;

            // The players (video, audio, MIDI) answer the key in their own
            // `player` scope, above this one; here it is only swallowed, so the
            // page behind the preview does not scroll.
        },
        'preview.save': () => {
            if (!text.canSave) return false;
            if (isDirty) void text.save();
        },
        'preview.toggleAiChat': ({ event }) => {
            // Ctrl+L inside the chat's dialog or menu is the chat's (chatKeys.ts).
            if (isChatKey(event) || !canOpenAiChat) return false;
            setIsAiChatOpen((current) => !current);
        },
    });

    const handleSaveWrapper = () => {
        void text.save();
    };

    const finalPhotoDetail = actionPhotoDetail?.fileUuid === lookupPhotoFileUuid
        ? actionPhotoDetail.detail
        : (photoDetail ?? localPhotoDetail);
    const {
        posterUrl: photoPreviewPosterUrl,
        canLoadHighQuality,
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
        contentUrl: versioned(resolveUrl('content')),
        thumbnailUrl: versioned(resolveUrl('thumbnail')),
    });
    const previewSourceUrl = readyPreviewUrl || undefined;
    // Wait for the library's record before loading the full-size original:
    // it may carry a lighter preview.
    const shouldDeferOriginalImageLoad = fetchesPhotoDetail && photoDetailResource.loading;
    const rotation = usePhotoRotation({
        fileUuid: actualFileUuid,
        allowed: !readOnly,
        getBaseOrientation: () => finalPhotoDetail?.asset?.orientation ?? null,
        readyPreviewUrl,
    });
    const { rotateBy, degrees: rotationDegrees, isRotating } = rotation;
    const imagePreviewUrl = rotation.previewUrl || undefined;
    // OCR is the server's reading of an explorer's file: a file outside it has none to ask for.
    const ocr = usePreviewOcr(bytesOnly ? '' : actualFileUuid, resolveUrl('ocr'));
    const ocrCorrections = useWordCorrections(actualFileUuid, !readOnly && ocr.status === 'ready');
    const richMetadataSize = toFiniteNumber(richMetadata?.size) ?? toFiniteNumber(richMetadata?.format?.size);
    const fileMetadata = file as (Inode & { mime?: string | null; mime_type?: string | null }) | undefined;
    const metadata = {
        name: actualFilename,
        size: finalPhotoDetail?.asset?.size ?? richMetadataSize ?? file?.size ?? detachedFile?.size ?? 0,
        mime: detachedFile?.mime || finalPhotoDetail?.asset?.mime || richMetadata?.mime || richMetadata?.mime_type || fileMetadata?.mime || fileMetadata?.mime_type || '',
        width: finalPhotoDetail?.asset?.width ?? null,
        height: finalPhotoDetail?.asset?.height ?? null,
        durationMs: finalPhotoDetail?.asset?.duration_ms ?? null,
        mediaType: finalPhotoDetail?.asset?.media_type || (showsAsVideo ? 'video' : (isImageFile(actualFilename) ? 'image' : null)),
    };
    const mediaInfoFaceThumbnailUrl = (faceId: number) => apiUrl(routes.photoFaceThumbnail, { id: faceId }, { share: shareToken });
    // VideoPlayer の seekRequest は**オブジェクトの同一性**で発火するので、
    // 毎レンダーで作り直すと再生中に頭へ巻き戻る。ミリ秒が変わったときだけ
    // 新しい要求にする (requestId も同じ値でよい — 識別子として十分に一意)。
    const startMs = videoStartMs ?? (openAt?.seconds !== undefined ? openAt.seconds * 1000 : null);
    const videoSeekRequest = React.useMemo(() => (
        typeof startMs === 'number' && Number.isFinite(startMs) && startMs > 0
            ? { requestId: startMs, seconds: startMs / 1000 }
            : null
    ), [startMs]);
    const previewVideoProps = {
        shareToken,
        sourceUrl: previewSourceUrl,
        originalSourceUrl: resolveUrl('content'),
        posterUrl: photoPreviewPosterUrl || undefined,
        isPreview: showPreviewSourceMenu,
        onLoadOriginal: handleLoadOriginalPreview,
        onOriginalLoadError: () => setOriginalRequestedFor(null),
        loadOriginalRequested: showOriginalPreview,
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
    };

    const currentEditContent = text.content;
    const rawTextResult = text.result;
    // The body to draw: the plan, with the text editor's wait for the rest of
    // the text and a read that failed.
    const body = plan.kind === 'text' && rawTextResult?.kind === 'error'
        ? { kind: 'read-failed' as const }
        : plan;
    const bodyLoading = body.kind === 'loading' || body.kind === 'needs-head' || (body.kind === 'text' && text.pending);
    const emulatorSystem = archiveRouting.emulatorSystem;
    const romUrlPath = actualFileUuid
        ? (isShareMode || bytesOnly
            ? resolveUrl('content')
            : apiUrl(routes.fileNamed, { uuid: actualFileUuid, filename: actualFilename }))
        : '';

    const faceActions = usePreviewFaceActions({
        fileUuid: lookupPhotoFileUuid,
        faces: finalPhotoDetail?.faces ?? EMPTY_FACES,
        enabled: !readOnly,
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
        actualFileUuid, actualFilename, file, shareToken, shareParentUuid,
        fileSizeBytes: metadata.size,
        isShareMode,
        readOnly,
        setIsDirty: text.setIsDirty,
        registerSaveHandler: text.registerSaveHandler,
        openAt,
        detachedOffice,
        still,
        onOpenAsFolder,
    };
    // The text editor writes the file itself, whoever opened the preview (the
    // server refuses a user who may not write it); another body has no text
    // of the file to save. A shared file is read-only here.
    const textEditable = !readOnly && Boolean(file?.file_uuid || fileUuid);
    // The text editor registers its save like any viewer that saves; nothing
    // else falls back to it.
    const textSaves = body.kind === 'text' && textEditable;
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
    const binaryPreview = <BinaryPreview fileUuid={actualFileUuid} filename={actualFilename} shareToken={shareToken} />;
    // Not read is not "empty": a listing that failed says so (feature-gaps-2026-12-28.md 69).
    const archiveList = archiveResource.error ? (
        <StatusPane tone="error">{t('preview.archive.listFailed')}</StatusPane>
    ) : (
        <React.Suspense fallback={<div className="status-pane status-pane--filled"><Clock size={28} className="animate-spin" /></div>}>
            <ArchiveViewer entries={localArchiveEntries} truncated={archiveResource.data?.truncated} source={{ filename: actualFilename, fileUuid: actualFileUuid, shareToken }} />
        </React.Suspense>
    );
    const renderBody = (): React.ReactNode => {
        switch (body.kind) {
            case 'loading':
            case 'needs-head':
            case 'inline-media':
                return null;
            case 'read-failed':
                return <StatusPane tone="error">{t('preview.contentLoadFailed')}</StatusPane>;
            case 'viewer':
                return <RegistryViewerHost viewer={body.viewer} context={viewerContext} fileKey={actualFileUuid || actualFilename} bytesVersion={bytesVersion} loading={spinner(<Globe size={48} />)} />;
            case 'archive-loading':
                return spinner(<Clock size={48} />);
            case 'gerber-archive':
                return (
                    <GerberArchiveView
                        mode={previewMode}
                        onModeChange={(mode) => setGerberTabChoice({ contentKey, mode })}
                        listing={archiveList}
                        fileUuid={actualFileUuid}
                        filename={actualFilename}
                        richMetadata={richMetadata}
                        shareToken={shareToken}
                        side={openAt?.view === 'bottom' ? 'bottom' : openAt?.view === 'top' ? 'top' : undefined}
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
                        onPeerCountChange={text.setPeerCount}
                        revealLine={openAt?.line}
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
            <VideoPlayer key={`${actualFileUuid}:${bytesVersion ?? ''}`} fileUuid={actualFileUuid} filename={actualFilename} {...previewVideoProps} />
        </React.Suspense>
    ) : (
        <>
            <ZoomablePreviewImage
                key={`${actualFileUuid}:${bytesVersion ?? ''}`}
                sourceKey={`${actualFileUuid}:${bytesVersion ?? ''}`}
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
                ocrCorrections={ocrCorrections}
                onOcrCorrected={ocr.reload}
                rotationEnabled={rotationEnabled}
                onRotateCommit={rotateBy}
                rotationDegrees={rotationDegrees}
            />
            {showPreviewSourceMenu && (
                <PreviewSourceMenu
                    visible={showPreviewSourceMenu}
                    onLoadOriginal={handleLoadOriginalPreview}
                    loadHighQuality={canLoadHighQuality}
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
                richMetadata={richMetadata || undefined}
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
        // via useFileUrls() instead of every registry row remembering to thread
        // the token through (13 of them did not, and 401'd on share links).
        <ShareProvider shareToken={shareToken} shareParentUuid={shareParentUuid}>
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
                        {/* A file outside the explorer is given to its own card: the
                            card that slides out keeps its source while the next one
                            comes in, so its viewer never reads the next file's (a PDF
                            frame sent to another URL is a new history entry, which
                            Back then spends) (chat-attachment-viewer-2026-11-24.md). */}
                        <ShareProvider shareToken={shareToken} shareParentUuid={shareParentUuid} detached={detachedSource}>
                        <PreviewHeader
                            file={previewFile}
                            filename={actualFilename}
                            sizeLabel={formatSize(metadata.size)}
                            mime={metadata.mime}
                            note={note}
                            save={text.canSave
                                ? { loading: textWrite.saving, dirty: isDirty, onSave: handleSaveWrapper }
                                : null}
                            asText={canOpenAsText ? { active: openedAsText, onToggle: handleToggleAsText } : null}
                            info={hasInlineMediaPage ? { showing: mediaPage.section, onToggle: mediaPage.toggle } : null}
                            download={canDownloadContent ? { url: resolveUrl('content'), prominent: isShareMode } : null}
                            onClose={hideCloseButton ? null : handleClose}
                        />
                        {/* What the body is, for the page the chat draws a file in
                            (`pages/FileView.tsx`): the server waits for it to be drawn. */}
                        <div
                            className={styles.previewBody}
                            data-preview-body={bodyLoading ? 'loading' : body.kind}
                            data-preview-viewer={!bodyLoading && body.kind === 'viewer' ? body.viewer.id : undefined}
                            data-preview-takes={bodyLoading ? undefined : body.kind === 'viewer' ? (body.viewer.takes ?? []).join(',') : body.kind === 'gerber-archive' ? 'view' : ''}
                        >
                            {bodyLoading ? (
                                <div className="status-pane status-pane--filled">{t('preview.loadingPreview')}</div>
                            ) : body.kind === 'inline-media' ? (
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
                        </ShareProvider>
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
