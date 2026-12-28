// The zoom/pan/rotate image surface used by the preview overlay.
//
// Split out of `FullPreviewOverlay.tsx`, where it sat above the overlay as a
// second top-level component. It owns the preview -> original source swap,
// which is the part with the ref-management trap: the in-flight preload is
// tracked in a ref rather than state precisely so the state updates it makes
// do not re-run its own effect and cancel the load.

import React, { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion, animate as animateMotionValue, useMotionValue } from 'framer-motion';
import { X, Clock, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
    IMAGE_KEY_ZOOM_STEP,
    IMAGE_TRACKPAD_ZOOM_SENSITIVITY,
    IMAGE_WHEEL_ZOOM_SENSITIVITY,
    IMAGE_ZOOM_EPSILON,
    IMAGE_ZOOM_MAX,
    applyRotationToSize,
    arePointsClose,
    calculateFitZoom,
    centerOffsetForZoom,
    clamp,
    clampImageOffset,
    dataUrlToBlob,
    getTouchById,
    isZoomIgnoredTarget,
    normalizeAngleDelta,
    normalizeWheelAxisDelta,
    normalizeWheelDelta,
    sourceSwapScale,
    touchAngleDeg,
    touchCenter,
    touchDistance,
    type TouchGestureState,
    type ZoomAnchor,
    type ZoomPoint,
    type ZoomSize,
} from '../../utils/previewZoomMath';
import {
    OCR_LONG_PRESS_DELAY_MS,
    OCR_LONG_PRESS_MOVE_TOLERANCE,
    buildOcrRegions,
    correctableRegion,
    regionPriority,
    regionStyleByKind,
    type OcrRegion,
    type PreviewOcrMetadata,
} from './utils/ocrRegions';
import { useShortcutScope, useShortcuts } from '../../shortcuts';
import { copyBlobToClipboard, copyTextToClipboard } from '../../utils/clipboard';
import StatusPane from '../common/StatusPane';
import ConfirmDialog from '../common/ConfirmDialog';
import WordEditor from './Viewers/Common/wordCorrections/WordEditor';
import type { useWordCorrections } from './Viewers/Common/wordCorrections/useWordCorrections';
import styles from './ZoomablePreviewImage.module.css';

type OcrMetadataStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';


const ROTATION_SNAP_DURATION_MS = 280;

interface ImageView {
    zoom: number;
    offset: ZoomPoint;
}

const INITIAL_VIEW: ImageView = { zoom: 1, offset: { x: 0, y: 0 } };

interface ZoomablePreviewImageProps {
    sourceKey: string;
    previewSrc?: string | null;
    originalSrc?: string | null;
    deferOriginalLoad?: boolean;
    loadOriginalRequested?: boolean;
    alt: string;
    onLoadOriginal?: () => void;
    onOriginalLoadError?: () => void;
    ocrMetadata?: PreviewOcrMetadata | null;
    ocrMetadataStatus?: OcrMetadataStatus;
    onRequestOcrMetadata?: () => void;
    /** The user's corrections of the text (`useWordCorrections`), where they may make any. */
    ocrCorrections?: Pick<ReturnType<typeof useWordCorrections>, 'state' | 'editable' | 'correct' | 'drop'>;
    /** The text was corrected: it is to be read again. */
    onOcrCorrected?: () => void;
    rotationEnabled?: boolean;
    /** False when the rotation was not taken (one is still in flight): the gesture settles back. */
    onRotateCommit?: (deltaDegrees: number) => boolean | void;
    rotationDegrees?: number;
}

const ZoomablePreviewImage: React.FC<ZoomablePreviewImageProps> = ({
    sourceKey,
    previewSrc,
    originalSrc,
    deferOriginalLoad = false,
    loadOriginalRequested = false,
    alt,
    onLoadOriginal,
    onOriginalLoadError,
    ocrMetadata,
    ocrMetadataStatus = 'idle',
    onRequestOcrMetadata,
    ocrCorrections,
    onOcrCorrected,
    rotationEnabled = false,
    onRotateCommit,
    rotationDegrees = 0,
}) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const imageRef = useRef<HTMLImageElement>(null);
    // Zoom and pan have one owner: `view`. `viewRef` is its synchronous half for
    // the gesture handlers (several wheel events can arrive before a re-render),
    // and `commitView` is the only function that writes either.
    const viewRef = useRef<ImageView>(INITIAL_VIEW);
    const naturalSizeRef = useRef<ZoomSize | null>(null);
    const containerSizeRef = useRef<ZoomSize | null>(null);
    const touchGestureRef = useRef<TouchGestureState>(null);
    const mouseDragCleanupRef = useRef<(() => void) | null>(null);
    const longPressTimerRef = useRef<number | null>(null);
    const longPressStartRef = useRef<{ clientX: number; clientY: number } | null>(null);
    const pendingOcrSelectionPointRef = useRef<{ clientX: number; clientY: number } | null>(null);
    const hasUserInteractedRef = useRef(false);
    const prevRotationDegreesRef = useRef(rotationDegrees);
    const rotationAnimsRef = useRef<Array<{ stop: () => void }>>([]);

    const [naturalSize, setNaturalSize] = useState<ZoomSize | null>(null);
    const [containerSize, setContainerSize] = useState<ZoomSize | null>(null);
    const [view, setView] = useState<ImageView>(INITIAL_VIEW);
    // The src whose bytes have been decoded (`undefined`: none yet). "Loaded" is
    // derived from it, so a new `displaySrc` is unloaded without anyone resetting it.
    const [loadedSrc, setLoadedSrc] = useState<string | null | undefined>(undefined);
    // The src the <img> could not show (feature-gaps-2026-12-28.md 76).
    const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
    // The state of the preview -> original swap; `null` until the preload ends.
    const [original, setOriginal] = useState<{ src: string; status: 'ready' | 'failed' } | null>(null);
    const [isMouseDragging, setIsMouseDragging] = useState(false);
    const [ocrSelectionActive, setOcrSelectionActive] = useState(false);
    const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
    // The block whose text is being corrected, as it was when that began.
    const [correcting, setCorrecting] = useState<OcrRegion | null>(null);
    const [askingToDrop, setAskingToDrop] = useState(false);
    const [dropFailed, setDropFailed] = useState(false);
    const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
    // Transient rotation visuals live in motion values so per-frame gesture updates
    // and the snap animation bypass React re-renders entirely; `rotationTransient`
    // is a coarse flag used only to hide coordinate-based overlays meanwhile.
    const rotationMv = useMotionValue(0);
    const rotationScaleMv = useMotionValue(1);
    const [rotationTransient, setRotationTransient] = useState(false);

    // Per-source state is reset during render (React's "storing information from
    // previous renders" pattern) rather than in an effect, so the first committed
    // frame for a new source never carries the previous image's zoom, selection
    // or src. The ref / motion-value half of the reset lives in the effect below.
    const [prevSource, setPrevSource] = useState({ sourceKey, previewSrc, originalSrc, deferOriginalLoad });
    if (
        prevSource.sourceKey !== sourceKey
        || prevSource.previewSrc !== previewSrc
        || prevSource.originalSrc !== originalSrc
        || prevSource.deferOriginalLoad !== deferOriginalLoad
    ) {
        setPrevSource({ sourceKey, previewSrc, originalSrc, deferOriginalLoad });
        setNaturalSize(null);
        setView(INITIAL_VIEW);
        setLoadedSrc(undefined);
        setBrokenSrc(null);
        setOriginal(null);
        setOcrSelectionActive(false);
        setSelectedRegionId(null);
        setCopyState('idle');
        setRotationTransient(false);
    }
    // Asking for the original again after it was dropped preloads it again.
    if (!loadOriginalRequested && original) {
        setOriginal(null);
    }

    // What is shown is decided here, from the props and the swap state, and
    // nowhere else: the preview (or the original when there is no preview and it
    // is not deferred), and the original once its preload has finished.
    const baseSrc = previewSrc ?? (deferOriginalLoad ? null : originalSrc ?? null);
    const originalReady = loadOriginalRequested && original?.status === 'ready' && original.src === originalSrc;
    const displaySrc = originalReady ? (originalSrc ?? null) : baseSrc;
    const imageLoaded = loadedSrc !== undefined && loadedSrc === displaySrc;
    const needsOriginalPreload = loadOriginalRequested && Boolean(originalSrc) && baseSrc !== originalSrc && original === null;
    // Nothing is left to try: neither the preview nor the original could be shown.
    const unreadable = brokenSrc !== null && brokenSrc === displaySrc && !needsOriginalPreload;

    // `naturalSize` is the decoded pixel size of the loaded bytes; the effective size
    // reflects the client-side session rotation on top of that.
    const effectiveNaturalSize = useMemo(() => (
        naturalSize ? applyRotationToSize(naturalSize, rotationDegrees) : null
    ), [naturalSize, rotationDegrees]);

    const fitZoom = useMemo(() => {
        if (!containerSize || !effectiveNaturalSize) return 1;
        return calculateFitZoom(containerSize, effectiveNaturalSize);
    }, [containerSize, effectiveNaturalSize]);

    const ocrRegions = useMemo(() => buildOcrRegions(ocrMetadata), [ocrMetadata]);
    const ocrFallbackText = ocrMetadata?.text?.trim() ?? '';
    const selectedRegion = useMemo(
        () => ocrRegions.find((region) => region.id === selectedRegionId) ?? null,
        [ocrRegions, selectedRegionId],
    );
    // A selection whose region is no longer in the current OCR set is dropped
    // during render; the condition clears itself once the id is null.
    if (selectedRegionId && !selectedRegion) {
        setSelectedRegionId(null);
    }
    const ocrStatusMessage = ocrMetadataStatus === 'loading'
        ? t('preview.ocrSelection.loading')
        : (ocrMetadataStatus === 'error'
            ? t('preview.ocrSelection.loadFailed')
            : (ocrMetadataStatus === 'empty'
                ? t('preview.ocrSelection.noData')
                : null));
    const supportsPointerEvents = typeof window !== 'undefined' && 'PointerEvent' in window;

    // The one writer of the zoom and the pan, to the ref the handlers read and to
    // the state the render reads.
    const commitView = useCallback((next: ImageView) => {
        viewRef.current = next;
        setView(next);
    }, []);

    // `naturalSizeRef` follows the effective size and is written only here (before
    // paint, so a handler never sees the new zoom with the old size).
    useLayoutEffect(() => {
        naturalSizeRef.current = effectiveNaturalSize;
    }, [effectiveNaturalSize]);

    const clearLongPressTimer = useCallback(() => {
        if (longPressTimerRef.current != null) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
        longPressStartRef.current = null;
    }, []);

    // Imperative half of the per-source reset (the state half runs during render,
    // next to the state declarations): refs and motion values cannot be written
    // during render. It runs before the preload effect below, so a stale preload
    // (cancelled by that effect's cleanup) cannot survive the source change.
    useEffect(() => {
        viewRef.current = INITIAL_VIEW;
        hasUserInteractedRef.current = false;
        pendingOcrSelectionPointRef.current = null;
        clearLongPressTimer();
        rotationAnimsRef.current.forEach((anim) => anim.stop());
        rotationAnimsRef.current = [];
        rotationMv.jump(0);
        rotationScaleMv.jump(1);
    }, [clearLongPressTimer, deferOriginalLoad, originalSrc, previewSrc, rotationMv, rotationScaleMv, sourceKey]);

    useEffect(() => {
        if (copyState === 'idle') return undefined;
        const timeout = window.setTimeout(() => setCopyState('idle'), 1500);
        return () => window.clearTimeout(timeout);
    }, [copyState]);

    const stopMouseDrag = useCallback(() => {
        const cleanup = mouseDragCleanupRef.current;
        mouseDragCleanupRef.current = null;
        setIsMouseDragging(false);
        cleanup?.();
    }, []);

    useEffect(() => () => {
        stopMouseDrag();
        clearLongPressTimer();
    }, [clearLongPressTimer, stopMouseDrag]);

    useEffect(() => () => {
        rotationAnimsRef.current.forEach((anim) => anim.stop());
        rotationAnimsRef.current = [];
    }, []);

    const stopRotationAnimations = useCallback(() => {
        rotationAnimsRef.current.forEach((anim) => anim.stop());
        rotationAnimsRef.current = [];
    }, []);

    const settleRotationTo = useCallback((targetAngle: number, targetScale: number) => {
        stopRotationAnimations();
        setRotationTransient(true);
        const angleAnim = animateMotionValue(rotationMv, targetAngle, {
            duration: ROTATION_SNAP_DURATION_MS / 1000,
            ease: [0.22, 1, 0.36, 1],
        });
        const scaleAnim = animateMotionValue(rotationScaleMv, targetScale, {
            duration: ROTATION_SNAP_DURATION_MS / 1000,
            ease: [0.22, 1, 0.36, 1],
        });
        rotationAnimsRef.current = [angleAnim, scaleAnim];
        void Promise.allSettled([angleAnim, scaleAnim]).then(() => {
            if (rotationAnimsRef.current.includes(angleAnim)) {
                rotationAnimsRef.current = [];
                setRotationTransient(false);
            }
        });
    }, [rotationMv, rotationScaleMv, stopRotationAnimations]);

    const commitLiveRotation = useCallback(() => {
        const rawDelta = rotationMv.get();
        const snapped = Math.round(rawDelta / 90) * 90;
        // The rotationDegrees prop change re-bases the transient angle and
        // animates the remainder, so keep the current live angle until then.
        // A refused commit (PA-149) never changes the prop: settle back here.
        if (snapped !== 0 && onRotateCommit && onRotateCommit(snapped) !== false) {
            return;
        }
        settleRotationTo(0, 1);
    }, [onRotateCommit, rotationMv, settleRotationTo]);

    const getClientPointInImage = useCallback((clientX: number, clientY: number) => {
        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return null;

        const rect = container.getBoundingClientRect();
        const imageX = (clientX - rect.left - viewRef.current.offset.x) / viewRef.current.zoom;
        const imageY = (clientY - rect.top - viewRef.current.offset.y) / viewRef.current.zoom;
        if (imageX < 0 || imageY < 0 || imageX > natural.width || imageY > natural.height) return null;

        return {
            x: imageX,
            y: imageY,
            normalizedX: natural.width > 0 ? imageX / natural.width : 0,
            normalizedY: natural.height > 0 ? imageY / natural.height : 0,
        };
    }, []);

    const findRegionAtNormalizedPoint = useCallback((x: number, y: number) => {
        const matches = ocrRegions.filter((region) => (
            x >= region.box.left
            && x <= region.box.right
            && y >= region.box.top
            && y <= region.box.bottom
        ));
        if (matches.length === 0) return null;

        return matches
            .slice()
            .sort((left, right) => {
                const leftArea = (left.box.right - left.box.left) * (left.box.bottom - left.box.top);
                const rightArea = (right.box.right - right.box.left) * (right.box.bottom - right.box.top);
                if (leftArea !== rightArea) return leftArea - rightArea;
                const leftPriority = regionPriority[left.kind] ?? regionPriority.unknown;
                const rightPriority = regionPriority[right.kind] ?? regionPriority.unknown;
                if (leftPriority !== rightPriority) return leftPriority - rightPriority;
                return left.id.localeCompare(right.id);
            })[0] ?? null;
    }, [ocrRegions]);

    const selectRegionByClientPoint = useCallback((clientX: number, clientY: number) => {
        const point = getClientPointInImage(clientX, clientY);
        if (!point) {
            setSelectedRegionId(null);
            return null;
        }

        const region = findRegionAtNormalizedPoint(point.normalizedX, point.normalizedY);
        setSelectedRegionId(region?.id ?? null);
        return region;
    }, [findRegionAtNormalizedPoint, getClientPointInImage]);

    const startLongPress = useCallback((clientX: number, clientY: number) => {
        if (ocrSelectionActive) return;
        if (viewRef.current.zoom > fitZoom + IMAGE_ZOOM_EPSILON) return;
        if (!onRequestOcrMetadata && ocrRegions.length === 0) return;

        clearLongPressTimer();
        longPressStartRef.current = { clientX, clientY };
        longPressTimerRef.current = window.setTimeout(() => {
            const start = longPressStartRef.current;
            if (!start) return;
            setOcrSelectionActive(true);
            setCopyState('idle');
            pendingOcrSelectionPointRef.current = { clientX: start.clientX, clientY: start.clientY };
            if (ocrRegions.length > 0) {
                selectRegionByClientPoint(start.clientX, start.clientY);
                pendingOcrSelectionPointRef.current = null;
            } else {
                onRequestOcrMetadata?.();
            }
            longPressTimerRef.current = null;
        }, OCR_LONG_PRESS_DELAY_MS);
    }, [clearLongPressTimer, fitZoom, onRequestOcrMetadata, ocrRegions.length, ocrSelectionActive, selectRegionByClientPoint]);

    const cancelLongPressIfMoved = useCallback((clientX: number, clientY: number) => {
        const start = longPressStartRef.current;
        if (!start) return;
        const distance = Math.hypot(clientX - start.clientX, clientY - start.clientY);
        if (distance > OCR_LONG_PRESS_MOVE_TOLERANCE) {
            clearLongPressTimer();
        }
    }, [clearLongPressTimer]);

    const selectRegion = useCallback((region: OcrRegion) => {
        setOcrSelectionActive(true);
        setSelectedRegionId(region.id);
        setCorrecting(null);
        setCopyState('idle');
        pendingOcrSelectionPointRef.current = null;
    }, []);

    const copyRegionText = useCallback(async (region: OcrRegion) => {
        const text = region.text.trim();
        if (!text) return false;
        const copied = await copyTextToClipboard(text);
        setCopyState(copied ? 'copied' : 'failed');
        return copied;
    }, []);

    const copyRegionImage = useCallback(async (region: OcrRegion) => {
        const image = imageRef.current;
        const natural = naturalSizeRef.current;
        if (!image || !natural || !region.box) {
            console.error('copyRegionImage: missing image/natural size/box', { hasImage: Boolean(image), natural, box: region.box });
            setCopyState('failed');
            return false;
        }

        const canvas = document.createElement('canvas');
        const sourceX = Math.max(0, Math.floor(region.box.left * natural.width));
        const sourceY = Math.max(0, Math.floor(region.box.top * natural.height));
        const sourceWidth = Math.max(1, Math.ceil((region.box.right - region.box.left) * natural.width));
        const sourceHeight = Math.max(1, Math.ceil((region.box.bottom - region.box.top) * natural.height));
        canvas.width = sourceWidth;
        canvas.height = sourceHeight;

        const context = canvas.getContext('2d');
        if (!context) {
            console.error('copyRegionImage: failed to acquire 2d canvas context');
            setCopyState('failed');
            return false;
        }

        try {
            context.drawImage(
                image,
                sourceX,
                sourceY,
                sourceWidth,
                sourceHeight,
                0,
                0,
                sourceWidth,
                sourceHeight,
            );
            const blob = dataUrlToBlob(canvas.toDataURL('image/png'));
            if (!blob) {
                console.error('copyRegionImage: failed to convert canvas data URL to blob');
                setCopyState('failed');
                return false;
            }
            const copied = await copyBlobToClipboard(blob);
            setCopyState(copied ? 'copied' : 'failed');
            return copied;
        } catch (error) {
            console.error('copyRegionImage: failed to copy image region', error);
            setCopyState('failed');
            return false;
        }
    }, []);

    const copyRegion = useCallback(async (region: OcrRegion) => {
        if (region.kind === 'figure') {
            return copyRegionImage(region);
        }
        return copyRegionText(region);
    }, [copyRegionImage, copyRegionText]);

    const selectOrCopyRegion = useCallback(async (region: OcrRegion) => {
        setOcrSelectionActive(true);
        if (selectedRegionId === region.id) {
            return copyRegion(region);
        }
        selectRegion(region);
        return false;
    }, [copyRegion, selectedRegionId, selectRegion]);

    const exitOcrSelection = useCallback(() => {
        clearLongPressTimer();
        setOcrSelectionActive(false);
        setSelectedRegionId(null);
        setCorrecting(null);
        setCopyState('idle');
        pendingOcrSelectionPointRef.current = null;
    }, [clearLongPressTimer]);

    const copySelectedRegion = useCallback(async () => {
        if (!selectedRegion) return false;
        return copyRegion(selectedRegion);
    }, [copyRegion, selectedRegion]);

    useEffect(() => {
        if (!ocrSelectionActive) return;
        const pendingPoint = pendingOcrSelectionPointRef.current;
        if (!pendingPoint || ocrRegions.length === 0) return;
        pendingOcrSelectionPointRef.current = null;
        selectRegionByClientPoint(pendingPoint.clientX, pendingPoint.clientY);
    }, [ocrRegions, ocrSelectionActive, selectRegionByClientPoint]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container) return undefined;

        const updateContainerSize = () => {
            const nextSize = {
                width: container.clientWidth,
                height: container.clientHeight,
            };
            containerSizeRef.current = nextSize;
            setContainerSize((current) => (
                current
                && Math.abs(current.width - nextSize.width) < 0.5
                && Math.abs(current.height - nextSize.height) < 0.5
                    ? current
                    : nextSize
            ));
        };

        updateContainerSize();

        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(() => {
                updateContainerSize();
            });
            observer.observe(container);
            return () => observer.disconnect();
        }

        window.addEventListener('resize', updateContainerSize);
        return () => window.removeEventListener('resize', updateContainerSize);
    }, []);

    // `imageLoaded` is a dependency so a state reset (e.g. deferOriginalLoad
    // flipping once photo detail arrives) recovers when displaySrc stays the
    // same string: the <img> never re-fires `load`, so this re-check is the
    // only path that marks the already-complete image as loaded again.
    useEffect(() => {
        const img = imageRef.current;
        if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;

        setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
        setLoadedSrc(displaySrc);
    }, [displaySrc, imageLoaded]);

    // The swap to the original. It runs in `new Image()` and not in the <img>, so
    // the preview stays on screen until the original has decoded; the zoom is
    // rescaled so the visible image does not jump when the pixel size changes.
    // The cleanup cancels a preload whose inputs changed. Everything the
    // callbacks read comes through effect events, so the effect re-runs only
    // when a preload is needed or no longer is.
    const finishOriginalPreload = useEffectEvent((image: HTMLImageElement, src: string) => {
        const nextNaturalSize = { width: image.naturalWidth, height: image.naturalHeight };
        const nextEffectiveSize = applyRotationToSize(nextNaturalSize, rotationDegrees);
        const current = viewRef.current;
        const previousNaturalSize = naturalSizeRef.current;
        const nextZoom = previousNaturalSize && previewSrc
            ? current.zoom * sourceSwapScale(previousNaturalSize, nextEffectiveSize)
            : current.zoom;
        const nextOffset = containerSizeRef.current
            ? clampImageOffset(current.offset, nextZoom, containerSizeRef.current, nextEffectiveSize)
            : current.offset;

        commitView({ zoom: nextZoom, offset: nextOffset });
        setNaturalSize(nextNaturalSize);
        setOriginal({ src, status: 'ready' });
        setLoadedSrc(src);
    });
    const failOriginalPreload = useEffectEvent((src: string) => {
        setOriginal({ src, status: 'failed' });
        setLoadedSrc(displaySrc);
        onOriginalLoadError?.();
    });

    useEffect(() => {
        if (!needsOriginalPreload || !originalSrc) return undefined;

        let cancelled = false;
        const preloadImage = new Image();
        preloadImage.onload = () => {
            if (!cancelled) finishOriginalPreload(preloadImage, originalSrc);
        };
        preloadImage.onerror = () => {
            if (!cancelled) failOriginalPreload(originalSrc);
        };
        preloadImage.src = originalSrc;
        return () => {
            cancelled = true;
            preloadImage.onload = null;
            preloadImage.onerror = null;
        };
    }, [needsOriginalPreload, originalSrc]);

    // The fit and the rotation are one procedure. It runs before paint whenever
    // the container, the effective size or the committed rotation changes.
    // - Not zoomed in (or never touched): keep the image fit and centred.
    // - Zoomed in: only keep the pan inside the bounds.
    // - The committed rotation changed (gesture snap or the rotate buttons):
    //   the zoom is intentionally discarded and the image re-fits in its new
    //   orientation, and the motion values are re-based on the zoom it had
    //   before so the visible image is continuous, then animated to identity.
    const fitView = useEffectEvent(() => {
        const previousRotation = prevRotationDegreesRef.current;
        const rotationChanged = previousRotation !== rotationDegrees;
        const before = viewRef.current;
        let startScale = 1;

        if (containerSize && effectiveNaturalSize) {
            if (rotationChanged) {
                startScale = fitZoom > 0 ? before.zoom / fitZoom : 1;
                hasUserInteractedRef.current = false;
                commitView({ zoom: fitZoom, offset: centerOffsetForZoom(containerSize, effectiveNaturalSize, fitZoom) });
            } else if (!hasUserInteractedRef.current || before.zoom <= fitZoom + IMAGE_ZOOM_EPSILON) {
                // Keep the image snapped to the fit zoom when the container changes.
                const centeredOffset = centerOffsetForZoom(containerSize, effectiveNaturalSize, fitZoom);
                const zoomMoved = Math.abs(before.zoom - fitZoom) > IMAGE_ZOOM_EPSILON;
                const offsetMoved = !arePointsClose(before.offset, centeredOffset);
                if (zoomMoved || offsetMoved) {
                    commitView({
                        zoom: zoomMoved ? fitZoom : before.zoom,
                        offset: offsetMoved ? centeredOffset : before.offset,
                    });
                }
            } else {
                const clampedOffset = clampImageOffset(before.offset, before.zoom, containerSize, effectiveNaturalSize);
                if (!arePointsClose(before.offset, clampedOffset)) {
                    commitView({ zoom: before.zoom, offset: clampedOffset });
                }
            }
        }

        if (rotationChanged) {
            prevRotationDegreesRef.current = rotationDegrees;
            stopRotationAnimations();
            const deltaApplied = normalizeAngleDelta(rotationDegrees - previousRotation);
            rotationMv.jump(normalizeAngleDelta(rotationMv.get() - deltaApplied));
            rotationScaleMv.jump(startScale);
            settleRotationTo(0, 1);
        }
    });

    useLayoutEffect(() => {
        fitView();
    }, [containerSize, effectiveNaturalSize, fitZoom, rotationDegrees]);

    const commitOffset = useCallback((nextOffset: ZoomPoint) => {
        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return false;

        const currentContainerSize = containerSizeRef.current ?? {
            width: container.clientWidth,
            height: container.clientHeight,
        };
        if (currentContainerSize.width <= 0 || currentContainerSize.height <= 0) return false;

        const current = viewRef.current;
        const clampedOffset = clampImageOffset(nextOffset, current.zoom, currentContainerSize, natural);
        if (!arePointsClose(current.offset, clampedOffset)) {
            commitView({ zoom: current.zoom, offset: clampedOffset });
        }
        return true;
    }, [commitView]);

    const updateZoom = useCallback((targetZoom: number, anchor: ZoomAnchor | null) => {
        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return false;

        const currentContainerSize = containerSizeRef.current ?? {
            width: container.clientWidth,
            height: container.clientHeight,
        };
        if (currentContainerSize.width <= 0 || currentContainerSize.height <= 0) return false;

        const nextFitZoom = calculateFitZoom(currentContainerSize, natural);
        const nextZoom = clamp(targetZoom, nextFitZoom, IMAGE_ZOOM_MAX);
        const current = viewRef.current;
        const currentZoom = current.zoom;
        let nextOffset: ZoomPoint;

        if (nextZoom <= nextFitZoom + IMAGE_ZOOM_EPSILON) {
            nextOffset = centerOffsetForZoom(currentContainerSize, natural, nextFitZoom);
        } else {
            const rect = container.getBoundingClientRect();
            const localAnchor = anchor ?? {
                clientX: rect.left + (rect.width / 2),
                clientY: rect.top + (rect.height / 2),
            };
            const localX = localAnchor.clientX - rect.left;
            const localY = localAnchor.clientY - rect.top;
            const imagePoint = currentZoom > 0 ? {
                x: (localX - viewRef.current.offset.x) / currentZoom,
                y: (localY - viewRef.current.offset.y) / currentZoom,
            } : {
                x: natural.width / 2,
                y: natural.height / 2,
            };
            nextOffset = clampImageOffset({
                x: localX - (imagePoint.x * nextZoom),
                y: localY - (imagePoint.y * nextZoom),
            }, nextZoom, currentContainerSize, natural);
        }

        const zoomMoved = Math.abs(nextZoom - currentZoom) >= IMAGE_ZOOM_EPSILON;
        const offsetMoved = !arePointsClose(current.offset, nextOffset);
        if (nextZoom > fitZoom + IMAGE_ZOOM_EPSILON) {
            hasUserInteractedRef.current = true;
        }
        if (zoomMoved || offsetMoved) {
            commitView({
                zoom: zoomMoved ? nextZoom : currentZoom,
                offset: offsetMoved ? nextOffset : current.offset,
            });
        }
        return true;
    }, [commitView, fitZoom]);

    // The zoom keys live here rather than in the overlay because the zoom state
    // does too. Registering a second `preview` scope is enough: it is consulted
    // just before the overlay's (same priority, mounted later) and is not
    // exclusive, so everything the overlay owns still falls through to it.
    const zoomScope = useShortcutScope('preview');

    const zoomByStep = (direction: 1 | -1) => {
        if (!naturalSizeRef.current) return false;
        hasUserInteractedRef.current = true;
        return updateZoom(viewRef.current.zoom * (direction === 1 ? IMAGE_KEY_ZOOM_STEP : 1 / IMAGE_KEY_ZOOM_STEP), null);
    };

    useShortcuts(zoomScope, {
        'preview.zoomIn': () => zoomByStep(1),
        'preview.zoomOut': () => zoomByStep(-1),
        'preview.zoomFit': () => {
            if (!naturalSizeRef.current) return false;
            // Also hand the image back to the auto-fit layout effect, so a later
            // resize keeps it centred instead of preserving a stale offset.
            hasUserInteractedRef.current = false;
            return updateZoom(fitZoom, null);
        },
    });

    const handleWheelCapture = useCallback((event: WheelEvent) => {
        if (isZoomIgnoredTarget(event.target)) return;

        const isZoomGesture = event.shiftKey || event.ctrlKey;
        const isTrackpadPinch = event.ctrlKey && !event.shiftKey;

        if (isZoomGesture) {
            event.preventDefault();
            event.stopPropagation();

            const normalizedDelta = normalizeWheelDelta(event);
            if (!Number.isFinite(normalizedDelta) || normalizedDelta === 0) return;

            const sensitivity = isTrackpadPinch ? IMAGE_TRACKPAD_ZOOM_SENSITIVITY : IMAGE_WHEEL_ZOOM_SENSITIVITY;
            const factor = Math.exp(-normalizedDelta * sensitivity);
            hasUserInteractedRef.current = true;
            void updateZoom(viewRef.current.zoom * factor, {
                clientX: event.clientX,
                clientY: event.clientY,
            });
            return;
        }

        if (viewRef.current.zoom <= fitZoom + IMAGE_ZOOM_EPSILON) return;

        const panDeltaX = normalizeWheelAxisDelta(event.deltaMode, event.deltaX);
        const panDeltaY = normalizeWheelAxisDelta(event.deltaMode, event.deltaY);
        if (panDeltaX === 0 && panDeltaY === 0) return;

        event.preventDefault();
        event.stopPropagation();

        hasUserInteractedRef.current = true;
        void commitOffset({
            x: viewRef.current.offset.x - panDeltaX,
            y: viewRef.current.offset.y - panDeltaY,
        });
    }, [commitOffset, fitZoom, updateZoom]);

    const handleTouchStart = useCallback((event: TouchEvent) => {
        if (isZoomIgnoredTarget(event.target)) return;

        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return;

        if (event.touches.length >= 2) {
            clearLongPressTimer();
            event.preventDefault();
            event.stopPropagation();
            const [firstTouch, secondTouch] = Array.from(event.touches).slice(0, 2);
            if (!firstTouch || !secondTouch) return;
            const distance = touchDistance(firstTouch, secondTouch);
            if (distance <= 0) return;

            hasUserInteractedRef.current = true;
            if (rotationEnabled) {
                stopRotationAnimations();
                setRotationTransient(true);
            }
            touchGestureRef.current = {
                kind: 'pinch',
                startDistance: distance,
                startZoom: viewRef.current.zoom,
                startAngle: touchAngleDeg(firstTouch, secondTouch),
                startRotation: rotationMv.get(),
            };
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        const currentContainerSize = containerSizeRef.current ?? {
            width: container.clientWidth,
            height: container.clientHeight,
        };
        const currentFitZoom = calculateFitZoom(currentContainerSize, natural);
        if (event.touches.length === 1 && viewRef.current.zoom > currentFitZoom + IMAGE_ZOOM_EPSILON) {
            const touch = event.touches[0];
            if (!touch) return;
            clearLongPressTimer();
            hasUserInteractedRef.current = true;
            touchGestureRef.current = {
                kind: 'pan',
                touchId: touch.identifier,
                startPoint: { x: touch.clientX, y: touch.clientY },
                startOffset: viewRef.current.offset,
            };
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        if (event.touches.length === 1 && !ocrSelectionActive && rotationDegrees === 0 && (ocrRegions.length > 0 || Boolean(onRequestOcrMetadata))) {
            const touch = event.touches[0];
            if (touch) {
                // No preventDefault: it was a no-op while React's listener was
                // passive, and now that it would take effect it would also
                // cancel the tap's click. Let the outer preview still observe
                // the gesture so horizontal swipe nav keeps working.
                startLongPress(touch.clientX, touch.clientY);
            }
        } else {
            clearLongPressTimer();
        }

        touchGestureRef.current = null;
    }, [clearLongPressTimer, onRequestOcrMetadata, ocrRegions.length, ocrSelectionActive, rotationDegrees, rotationEnabled, rotationMv, startLongPress, stopRotationAnimations]);

    const handleTouchMove = useCallback((event: TouchEvent) => {
        const interaction = touchGestureRef.current;
        if (isZoomIgnoredTarget(event.target)) return;

        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return;

        const primaryTouch = event.touches[0];
        if (primaryTouch) {
            cancelLongPressIfMoved(primaryTouch.clientX, primaryTouch.clientY);
        }

        if (!interaction) return;

        if (interaction.kind === 'pinch') {
            if (event.touches.length < 2) {
                touchGestureRef.current = null;
                return;
            }

            const [firstTouch, secondTouch] = Array.from(event.touches).slice(0, 2);
            if (!firstTouch || !secondTouch) return;

            const distance = touchDistance(firstTouch, secondTouch);
            if (distance <= 0) return;

            event.preventDefault();
            event.stopPropagation();
            void updateZoom(interaction.startZoom * (distance / interaction.startDistance), touchCenter(firstTouch, secondTouch));

            if (rotationEnabled) {
                const currentAngle = touchAngleDeg(firstTouch, secondTouch);
                const rawDelta = normalizeAngleDelta(currentAngle - interaction.startAngle);
                rotationMv.set(interaction.startRotation + rawDelta);
            }
            return;
        }

        const interactionTouch = getTouchById(event.touches, interaction.touchId) ?? event.touches[0];
        if (!interactionTouch) {
            touchGestureRef.current = null;
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        void commitOffset({
            x: interaction.startOffset.x + (interactionTouch.clientX - interaction.startPoint.x),
            y: interaction.startOffset.y + (interactionTouch.clientY - interaction.startPoint.y),
        });
    }, [cancelLongPressIfMoved, commitOffset, rotationEnabled, rotationMv, updateZoom]);

    // The wheel and the first two touch events go on the element natively, with
    // passive: false. React registers wheel, touchstart and touchmove at its
    // root as passive listeners, so the preventDefault in these handlers was
    // ignored: panning a zoomed image also scrolled the page behind it (PA-109,
    // the same set-up as useGalleryZoom). Attached once; the handlers are read
    // fresh on every event.
    const onNativeWheel = useEffectEvent((event: WheelEvent) => handleWheelCapture(event));
    const onNativeTouchStart = useEffectEvent((event: TouchEvent) => handleTouchStart(event));
    const onNativeTouchMove = useEffectEvent((event: TouchEvent) => handleTouchMove(event));

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return undefined;
        const wheel = (event: WheelEvent) => onNativeWheel(event);
        const touchStart = (event: TouchEvent) => onNativeTouchStart(event);
        const touchMove = (event: TouchEvent) => onNativeTouchMove(event);
        container.addEventListener('wheel', wheel, { passive: false, capture: true });
        container.addEventListener('touchstart', touchStart, { passive: false });
        container.addEventListener('touchmove', touchMove, { passive: false });
        return () => {
            container.removeEventListener('wheel', wheel, { capture: true });
            container.removeEventListener('touchstart', touchStart);
            container.removeEventListener('touchmove', touchMove);
        };
    }, []);

    const handleTouchEnd = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
        if (event.touches.length < 2) {
            const wasPinching = touchGestureRef.current?.kind === 'pinch';
            touchGestureRef.current = null;
            if (wasPinching && rotationEnabled) {
                commitLiveRotation();
            }
        }
        if (event.touches.length === 0) {
            clearLongPressTimer();
        }
    }, [clearLongPressTimer, commitLiveRotation, rotationEnabled]);

    const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        if (!supportsPointerEvents) return;
        if (event.pointerType !== 'mouse' || event.button !== 0) return;
        if (isZoomIgnoredTarget(event.target)) return;

        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return;

        const currentContainerSize = containerSizeRef.current ?? {
            width: container.clientWidth,
            height: container.clientHeight,
        };
        const currentFitZoom = calculateFitZoom(currentContainerSize, natural);
        if (viewRef.current.zoom <= currentFitZoom + IMAGE_ZOOM_EPSILON) {
            if (!ocrSelectionActive && rotationDegrees === 0 && (ocrRegions.length > 0 || Boolean(onRequestOcrMetadata))) {
                event.preventDefault();
                event.stopPropagation();
                try {
                    event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                    // Ignore capture failures and still rely on the timeout.
                }
                startLongPress(event.clientX, event.clientY);
            } else {
                clearLongPressTimer();
            }
            return;
        }

        clearLongPressTimer();
        event.preventDefault();
        event.stopPropagation();
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // Pointer capture is best-effort.
        }
        hasUserInteractedRef.current = true;

        const dragState = {
            startX: event.clientX,
            startY: event.clientY,
            startOffset: viewRef.current.offset,
        };

        const handlePointerMove = (moveEvent: PointerEvent) => {
            if (moveEvent.pointerType !== 'mouse') return;
            moveEvent.preventDefault();
            cancelLongPressIfMoved(moveEvent.clientX, moveEvent.clientY);
            void commitOffset({
                x: dragState.startOffset.x + (moveEvent.clientX - dragState.startX),
                y: dragState.startOffset.y + (moveEvent.clientY - dragState.startY),
            });
        };

        const handlePointerUp = () => {
            clearLongPressTimer();
            stopMouseDrag();
        };

        mouseDragCleanupRef.current = () => {
            window.removeEventListener('pointermove', handlePointerMove);
            window.removeEventListener('pointerup', handlePointerUp);
            window.removeEventListener('pointercancel', handlePointerUp);
        };
        setIsMouseDragging(true);
        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', handlePointerUp, { once: true });
        window.addEventListener('pointercancel', handlePointerUp, { once: true });
    }, [cancelLongPressIfMoved, clearLongPressTimer, commitOffset, onRequestOcrMetadata, ocrRegions.length, ocrSelectionActive, rotationDegrees, startLongPress, stopMouseDrag, supportsPointerEvents]);

    const handlePointerMoveCapture = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        if (!supportsPointerEvents || event.pointerType !== 'mouse') return;
        cancelLongPressIfMoved(event.clientX, event.clientY);
    }, [cancelLongPressIfMoved, supportsPointerEvents]);

    const handlePointerUpCapture = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        if (!supportsPointerEvents || event.pointerType !== 'mouse') return;
        clearLongPressTimer();
    }, [clearLongPressTimer, supportsPointerEvents]);

    const handleMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        if (supportsPointerEvents) return;
        if (event.button !== 0) return;
        if (isZoomIgnoredTarget(event.target)) return;

        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return;

        const currentContainerSize = containerSizeRef.current ?? {
            width: container.clientWidth,
            height: container.clientHeight,
        };
        const currentFitZoom = calculateFitZoom(currentContainerSize, natural);
        if (viewRef.current.zoom <= currentFitZoom + IMAGE_ZOOM_EPSILON) {
            if (!ocrSelectionActive && rotationDegrees === 0 && (ocrRegions.length > 0 || Boolean(onRequestOcrMetadata))) {
                event.preventDefault();
                event.stopPropagation();
                startLongPress(event.clientX, event.clientY);
            } else {
                clearLongPressTimer();
            }
            return;
        }

        clearLongPressTimer();
        event.preventDefault();
        event.stopPropagation();
        hasUserInteractedRef.current = true;

        const dragState = {
            startX: event.clientX,
            startY: event.clientY,
            startOffset: viewRef.current.offset,
        };

        const handleMouseMove = (moveEvent: MouseEvent) => {
            moveEvent.preventDefault();
            cancelLongPressIfMoved(moveEvent.clientX, moveEvent.clientY);
            void commitOffset({
                x: dragState.startOffset.x + (moveEvent.clientX - dragState.startX),
                y: dragState.startOffset.y + (moveEvent.clientY - dragState.startY),
            });
        };

        const handleMouseUp = () => {
            clearLongPressTimer();
            stopMouseDrag();
        };

        mouseDragCleanupRef.current = () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
        setIsMouseDragging(true);
        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp, { once: true });
    }, [cancelLongPressIfMoved, clearLongPressTimer, commitOffset, onRequestOcrMetadata, ocrRegions.length, ocrSelectionActive, rotationDegrees, startLongPress, stopMouseDrag, supportsPointerEvents]);

    const handleMouseMoveCapture = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        if (supportsPointerEvents) return;
        cancelLongPressIfMoved(event.clientX, event.clientY);
    }, [cancelLongPressIfMoved, supportsPointerEvents]);

    const handleMouseUpCapture = useCallback(() => {
        if (supportsPointerEvents) return;
        clearLongPressTimer();
    }, [clearLongPressTimer, supportsPointerEvents]);

    const handleContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        if (ocrSelectionActive || ocrRegions.length > 0) {
            event.preventDefault();
        }
    }, [ocrRegions.length, ocrSelectionActive]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return undefined;

        if (typeof navigator === 'undefined' || navigator.maxTouchPoints > 0) return undefined;

        let gestureZoom = viewRef.current.zoom;

        const buildAnchor = (event: Event) => {
            const rect = container.getBoundingClientRect();
            const gestureEvent = event as Event & {
                clientX?: number;
                clientY?: number;
                pageX?: number;
                pageY?: number;
            };
            const clientX = gestureEvent.clientX ?? gestureEvent.pageX ?? (rect.left + (rect.width / 2));
            const clientY = gestureEvent.clientY ?? gestureEvent.pageY ?? (rect.top + (rect.height / 2));
            return { clientX, clientY };
        };

        let gestureRotationBase = 0;

        const handleGestureStart = (event: Event) => {
            event.preventDefault();
            gestureZoom = viewRef.current.zoom;
            if (rotationEnabled) {
                stopRotationAnimations();
                setRotationTransient(true);
                gestureRotationBase = rotationMv.get();
            }
        };

        const handleGestureChange = (event: Event) => {
            event.preventDefault();
            const gestureEvent = event as Event & { scale?: number; rotation?: number };
            void updateZoom(gestureZoom * (gestureEvent.scale ?? 1), buildAnchor(event));
            if (rotationEnabled) {
                // Safari's non-standard GestureEvent.rotation is already the cumulative
                // clockwise degrees since gesturestart, so it can be used directly.
                rotationMv.set(gestureRotationBase + (gestureEvent.rotation ?? 0));
            }
        };

        const handleGestureEnd = (event: Event) => {
            event.preventDefault();
            const gestureEvent = event as Event & { scale?: number };
            void updateZoom(gestureZoom * (gestureEvent.scale ?? 1), buildAnchor(event));
            if (rotationEnabled) {
                commitLiveRotation();
            }
        };

        container.addEventListener('gesturestart', handleGestureStart, false);
        container.addEventListener('gesturechange', handleGestureChange, false);
        container.addEventListener('gestureend', handleGestureEnd, false);

        return () => {
            container.removeEventListener('gesturestart', handleGestureStart, false);
            container.removeEventListener('gesturechange', handleGestureChange, false);
            container.removeEventListener('gestureend', handleGestureEnd, false);
        };
    }, [commitLiveRotation, rotationEnabled, rotationMv, stopRotationAnimations, updateZoom]);

    const cursor = imageLoaded
        ? (ocrSelectionActive
            ? 'crosshair'
            : (isMouseDragging ? 'grabbing' : (view.zoom > fitZoom + IMAGE_ZOOM_EPSILON ? 'grab' : 'default')))
        : 'default';

    // The pan and zoom of the image and of the OCR boxes over it (`.imageLayer`).
    const imageLayerStyle: React.CSSProperties = {
        width: `${effectiveNaturalSize?.width ?? 0}px`,
        height: `${effectiveNaturalSize?.height ?? 0}px`,
        transform: `translate3d(${view.offset.x}px, ${view.offset.y}px, 0) scale(${view.zoom})`,
    };

    // Maps the unrotated decoded bitmap into the effective (rotated) layout box:
    // rotate around the top-left origin, then translate the result back into
    // the positive quadrant.
    const rotationAdjustTransform = (() => {
        if (!naturalSize) return undefined;
        switch (((rotationDegrees % 360) + 360) % 360) {
            case 90: return `translate(${naturalSize.height}px, 0) rotate(90deg)`;
            case 180: return `translate(${naturalSize.width}px, ${naturalSize.height}px) rotate(180deg)`;
            case 270: return `translate(0, ${naturalSize.width}px) rotate(270deg)`;
            default: return undefined;
        }
    })();

    const showOcrOverlay = ocrSelectionActive && Boolean(naturalSize) && !rotationTransient && rotationDegrees === 0;
    const selectedRegionText = selectedRegion?.kind === 'figure' ? '' : (selectedRegion?.text.trim() ?? '');
    const selectedRegionDisplayText = selectedRegion?.kind === 'figure'
        ? t('preview.ocrSelection.image')
        : (selectedRegionText.length > 0
            ? selectedRegionText
            : (ocrStatusMessage ?? (ocrFallbackText || t('preview.ocrSelection.tapToCopy'))));
    const selectedRegionActionLabel = selectedRegion?.kind === 'figure'
        ? t('preview.copyImage')
        : t('preview.copyText');
    const regionToCorrect = selectedRegion && ocrCorrections?.editable ? correctableRegion(selectedRegion, ocrRegions) : null;

    const saveCorrection = async (region: OcrRegion, text: string) => {
        await ocrCorrections?.correct({ at: region.at ?? '', was: region.text, text });
        // The words under the block went with the old text: the block is what is picked now.
        setSelectedRegionId(text.trim() ? region.id : null);
        setCorrecting(null);
        onOcrCorrected?.();
    };

    const dropCorrections = async () => {
        setDropFailed(false);
        try {
            await ocrCorrections?.drop();
            setSelectedRegionId(null);
            onOcrCorrected?.();
        } catch (error) {
            console.error('Failed to drop the corrections of a picture:', error);
            setDropFailed(true);
        }
        setAskingToDrop(false);
    };

    const canCopySelectedRegion = selectedRegion
        ? (selectedRegion.kind === 'figure' || selectedRegion.text.trim().length > 0)
        : false;

    return (
        <>
        <div
            ref={containerRef}
            onPointerDown={handlePointerDown}
            onPointerMoveCapture={handlePointerMoveCapture}
            onPointerUpCapture={handlePointerUpCapture}
            onPointerCancel={handlePointerUpCapture}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
            onMouseDown={handleMouseDown}
            onMouseMoveCapture={handleMouseMoveCapture}
            onMouseUpCapture={handleMouseUpCapture}
            onContextMenu={handleContextMenu}
            className={styles.zoomSurface}
            style={{
                cursor,
            }}
        >
            {unreadable && <StatusPane tone="error" onMedia overlay>{t('preview.imageLoadFailed')}</StatusPane>}
            {!unreadable && (!imageLoaded || needsOriginalPreload) && (
                <div
                    className={styles.loadingOverlay}
                >
                    <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: 'linear' }}>
                        <Clock size={28} />
                    </motion.div>
                </div>
            )}
            <motion.div
                className={styles.rotationLayer}
                style={{
                    rotate: rotationMv,
                    scale: rotationScaleMv,
                    transformOrigin: 'center center',
                }}
            >
                <div className={styles.imageLayer} style={imageLayerStyle}>
                    <img
                        ref={imageRef}
                        src={displaySrc ?? undefined}
                        alt={alt}
                        draggable={false}
                        onLoad={(event) => {
                            const img = event.currentTarget;
                            if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
                            setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
                            setLoadedSrc(displaySrc);
                        }}
                        onError={() => {
                            setBrokenSrc(displaySrc);
                            if (displaySrc === previewSrc && onLoadOriginal) {
                                onLoadOriginal();
                                return;
                            }
                            if (displaySrc === originalSrc) {
                                onOriginalLoadError?.();
                                return;
                            }
                            setLoadedSrc(displaySrc);
                        }}
                        className={`${styles.previewImage} ${imageLoaded && !unreadable ? styles.previewImageLoaded : styles.previewImageLoading}`}
                        style={{
                            width: `${naturalSize?.width ?? 0}px`,
                            height: `${naturalSize?.height ?? 0}px`,
                            transform: rotationAdjustTransform,
                        }}
                    />
                </div>
            </motion.div>
            {showOcrOverlay && (
                <div className={`${styles.imageLayer} ${styles.ocrLayer}`} style={imageLayerStyle}>
                    {ocrRegions.map((region) => {
                        const kindStyle = regionStyleByKind[region.kind] ?? regionStyleByKind.unknown;
                        const isSelected = region.id === selectedRegionId;
                        return (
                            <button
                                key={region.id}
                                type="button"
                                onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    void selectOrCopyRegion(region);
                                }}
                                className={`${styles.ocrRegion} ${isSelected ? styles.ocrRegionSelected : styles.ocrRegionUnselected}`}
                                style={{
                                    left: `${region.box.left * 100}%`,
                                    top: `${region.box.top * 100}%`,
                                    width: `${Math.max(0, (region.box.right - region.box.left) * 100)}%`,
                                    height: `${Math.max(0, (region.box.bottom - region.box.top) * 100)}%`,
                                    border: `1.5px solid ${isSelected ? 'var(--on-media-text)' : kindStyle.border}`,
                                    boxShadow: isSelected ? `0 0 0 1px ${kindStyle.border}, 0 0 0 3px color-mix(in srgb, var(--on-media-plate) 30%, transparent)` : 'none',
                                }}
                                aria-label={`${region.kind}: ${region.text || 'region'}`}
                            />
                        );
                    })}
                </div>
            )}
            {ocrSelectionActive && (
                <div
                    className={styles.ocrPanel}
                >
                    <div className={styles.ocrPanelHeader}>
                        {correcting ? (
                            <WordEditor
                                key={correcting.id}
                                text={correcting.text}
                                label={t('preview.words.blockLabel')}
                                onSave={(text) => saveCorrection(correcting, text)}
                                onCancel={() => setCorrecting(null)}
                                onMedia
                            />
                        ) : <div className={`${styles.selectedRegionText} ${(selectedRegion?.kind === 'figure' || selectedRegionText) ? styles.selectedRegionTextActive : styles.selectedRegionTextHint}`}>
                            {selectedRegionDisplayText}
                        </div>}
                        <button
                            type="button"
                            onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                exitOcrSelection();
                            }}
                            className={`no-preview-zoom vw-media-btn ${styles.ocrPanelClose}`}
                            aria-label={t('common.close') || 'Close'}
                        >
                            <X size={16} />
                        </button>
                    </div>
                    {!correcting && <div className={styles.ocrPanelActions}>
                        {selectedRegion && (
                            <button
                                type="button"
                                disabled={!canCopySelectedRegion}
                                onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    void copySelectedRegion();
                                }}
                                className={`no-preview-zoom ${styles.copyRegionButton} ${canCopySelectedRegion ? styles.copyRegionButtonEnabled : styles.copyRegionButtonDisabled}`}
                            >
                                {selectedRegionActionLabel}
                            </button>
                        )}
                        {regionToCorrect && (
                            <button
                                type="button"
                                onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setCorrecting(regionToCorrect);
                                }}
                                className={`no-preview-zoom ${styles.copyRegionButton} ${styles.copyRegionButtonEnabled}`}
                            >
                                {t('preview.words.correct')}
                            </button>
                        )}
                        {ocrCorrections?.editable && ocrCorrections.state === 'in_use' && (
                            <button
                                type="button"
                                onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setAskingToDrop(true);
                                }}
                                className={`no-preview-zoom ${styles.copyRegionButton} ${styles.copyRegionButtonPlain}`}
                            >
                                {t('preview.words.drop')}
                            </button>
                        )}
                        <div className={`${styles.copyStatus} ${(copyState === 'failed') ? styles.copyStatusFailed : styles.copyStatusNormal}`}>
                            {copyState === 'copied' ? t('common.copied') : (copyState === 'failed' ? t('preview.ocrSelection.copyFailed') : '')}
                        </div>
                    </div>}
                    {!correcting && ocrCorrections?.editable && (dropFailed || ocrCorrections.state !== 'none') && (
                        <div role="status" className={styles.correctionNote}>
                            {t(dropFailed ? 'preview.words.failed' : (ocrCorrections.state === 'in_use' ? 'preview.words.inUse' : 'preview.words.outdated'))}
                        </div>
                    )}
                </div>
            )}
        </div>
        {/* Outside the surface: its presses are not the picture's. */}
        <ConfirmDialog
            isOpen={askingToDrop}
            onClose={() => setAskingToDrop(false)}
            onConfirm={dropCorrections}
            icon={<Undo2 size={24} />}
            title={t('preview.words.dropTitle')}
            message={t('preview.words.dropText')}
        />
        </>
    );
};

export default ZoomablePreviewImage;
export type { ZoomablePreviewImageProps, OcrMetadataStatus };
