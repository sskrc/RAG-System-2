import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, animate as animateMotionValue, useMotionValue } from 'framer-motion';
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
import { VIEWER_REGISTRY } from './Viewers/Registry';
import ViewModeTabs from './Viewers/Common/ViewModeTabs';
import { useShortcutScope, useShortcuts } from '../../shortcuts';
import { copyBlobToClipboard, copyTextToClipboard } from '../../utils/clipboard';
import { useOptionalConfig } from '../../contexts/ConfigContext';
const GerberViewer = React.lazy(() => import('./Viewers/Specialized/GerberViewer'));
const VideoPlayer = React.lazy(() => import('./Viewers/Video/VideoPlayer'));
const ArchiveViewer = React.lazy(() => import('./Viewers/ArchiveViewer').then((module) => ({ default: module.ArchiveViewer })));
const MediaInfoPanel = React.lazy(() => import('./Viewers/Common/MediaInfoPanel'));

import {
    formatSize, isTextFile, isImageFile, isBrowserViewableImage, isAudioFile,
    isRomFile, isPotentiallyRom,
    isVideoFile, isArchiveFile, is3DFile, isBinaryFile, isSpecializedImageFile,
    getRomSystem, formatMediaTime, isLikelyBinary, isEpsFile, isModelFile,
    isBrowserPlayableVideo, isExifRotatableImage
} from '../../utils/fileUtils';
import type { Inode } from '../../types';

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

type OcrMetadataStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';
type PhotoDetailLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

const EMPTY_ARCHIVE_ENTRIES: ArchiveEntry[] = [];

const SWIPE_NAV_MEDIA_QUERY = '(max-width: 768px)';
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

const asFiniteNumber = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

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

type ZoomPoint = {
    x: number;
    y: number;
};

type ZoomSize = {
    width: number;
    height: number;
};

type ZoomAnchor = {
    clientX: number;
    clientY: number;
};

type ZoomTouchPoint = {
    clientX: number;
    clientY: number;
    identifier: number;
};

type TouchGestureState =
    | {
        kind: 'pinch';
        startDistance: number;
        startZoom: number;
        startAngle: number;
        startRotation: number;
    }
    | {
        kind: 'pan';
        touchId: number;
        startPoint: ZoomPoint;
        startOffset: ZoomPoint;
    }
    | null;

const ROTATION_SNAP_DURATION_MS = 280;

const IMAGE_ZOOM_MAX = 16;
/** One press of `+` / `-`. Roughly a comfortable notch, not a wheel tick. */
const IMAGE_KEY_ZOOM_STEP = 1.25;
const IMAGE_WHEEL_ZOOM_SENSITIVITY = 0.0012;
const IMAGE_TRACKPAD_ZOOM_SENSITIVITY = 0.004;
const IMAGE_ZOOM_EPSILON = 0.0001;

const calculateFitZoom = (container: ZoomSize, natural: ZoomSize) => {
    if (container.width <= 0 || container.height <= 0 || natural.width <= 0 || natural.height <= 0) {
        return 1;
    }
    const fit = Math.min(container.width / natural.width, container.height / natural.height);
    return Number.isFinite(fit) && fit > 0 ? fit : 1;
};

const centerOffsetForZoom = (container: ZoomSize, natural: ZoomSize, zoom: number): ZoomPoint => ({
    x: (container.width - (natural.width * zoom)) / 2,
    y: (container.height - (natural.height * zoom)) / 2,
});

const clampImageOffset = (offset: ZoomPoint, zoom: number, container: ZoomSize, natural: ZoomSize): ZoomPoint => {
    const renderedWidth = natural.width * zoom;
    const renderedHeight = natural.height * zoom;
    const x = renderedWidth <= container.width
        ? (container.width - renderedWidth) / 2
        : clamp(offset.x, container.width - renderedWidth, 0);
    const y = renderedHeight <= container.height
        ? (container.height - renderedHeight) / 2
        : clamp(offset.y, container.height - renderedHeight, 0);
    return { x, y };
};

// The image element keeps the pixel data it originally loaded; a session rotation of
// 90/270 degrees swaps the width/height that all layout math (fit zoom, offset
// clamping, transforms) must use.
const applyRotationToSize = (size: ZoomSize, rotationDegrees: number): ZoomSize => (
    rotationDegrees % 180 === 0 ? size : { width: size.height, height: size.width }
);

const sourceSwapScale = (from: ZoomSize | null, to: ZoomSize | null) => {
    if (!from || !to || from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) {
        return 1;
    }

    const widthScale = from.width / to.width;
    const heightScale = from.height / to.height;
    if (!Number.isFinite(widthScale) || !Number.isFinite(heightScale)) {
        return 1;
    }

    return Math.abs(widthScale - heightScale) < 0.05
        ? widthScale
        : (widthScale + heightScale) / 2;
};

const arePointsClose = (left: ZoomPoint, right: ZoomPoint) => (
    Math.abs(left.x - right.x) < 0.5 && Math.abs(left.y - right.y) < 0.5
);

const dataUrlToBlob = (dataUrl: string) => {
    const [header, base64Data] = dataUrl.split(',');
    if (!header || !base64Data) return null;

    const mimeTypeMatch = /^data:([^;]+)(;base64)?$/i.exec(header.trim());
    const mimeType = mimeTypeMatch?.[1] || 'image/png';

    try {
        const binary = atob(base64Data);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return new Blob([bytes], { type: mimeType });
    } catch {
        return null;
    }
};

const normalizeWheelAxisDelta = (deltaMode: number, delta: number) => {
    if (deltaMode === WheelEvent.DOM_DELTA_LINE) return delta * 24;
    if (deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        const pageHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
        return delta * pageHeight;
    }
    return delta;
};

const normalizeWheelDelta = (event: { deltaMode: number; deltaY: number }) => {
    return normalizeWheelAxisDelta(event.deltaMode, event.deltaY);
};

const touchDistance = (first: ZoomTouchPoint, second: ZoomTouchPoint) => Math.hypot(
    second.clientX - first.clientX,
    second.clientY - first.clientY,
);

const touchCenter = (first: ZoomTouchPoint, second: ZoomTouchPoint): ZoomAnchor => ({
    clientX: (first.clientX + second.clientX) / 2,
    clientY: (first.clientY + second.clientY) / 2,
});

const touchAngleDeg = (first: ZoomTouchPoint, second: ZoomTouchPoint) => (
    Math.atan2(second.clientY - first.clientY, second.clientX - first.clientX) * (180 / Math.PI)
);

const normalizeAngleDelta = (deg: number) => {
    let normalized = deg % 360;
    if (normalized > 180) normalized -= 360;
    if (normalized < -180) normalized += 360;
    return normalized;
};

const getTouchById = (touches: React.TouchList, touchId: number) => (
    Array.from(touches as unknown as ArrayLike<ZoomTouchPoint>).find((touch) => touch.identifier === touchId) ?? null
);

const ZOOM_IGNORED_SELECTOR = [
    'input',
    'textarea',
    'select',
    'a',
    'iframe',
    '[contenteditable="true"]',
    '.no-preview-zoom',
].join(',');

const isZoomIgnoredTarget = (target: EventTarget | null) => {
    const element = target instanceof Element ? target : null;
    return Boolean(element?.closest(ZOOM_IGNORED_SELECTOR));
};

type OcrCoordinateSpace = 'normalized' | 'absolute' | string;

type OcrNormalizedBox = {
    left: number;
    top: number;
    right: number;
    bottom: number;
};

type OcrRegionKind = 'paragraph' | 'table' | 'table_cell' | 'figure' | 'word' | 'unknown';

type OcrRegion = {
    id: string;
    kind: OcrRegionKind;
    text: string;
    box: OcrNormalizedBox;
    raw?: Record<string, unknown>;
};

interface PreviewOcrMetadata {
    coordinate_space?: OcrCoordinateSpace;
    image_size?: {
        width?: unknown;
        height?: unknown;
        [key: string]: unknown;
    };
    layout?: unknown;
    text?: string;
    warnings?: unknown;
    [key: string]: unknown;
}

const OCR_LONG_PRESS_DELAY_MS = 560;
const OCR_LONG_PRESS_MOVE_TOLERANCE = 20;

const regionPriority: Record<OcrRegionKind, number> = {
    word: 0,
    table_cell: 1,
    paragraph: 2,
    table: 3,
    figure: 4,
    unknown: 5,
};

const regionStyleByKind: Record<OcrRegionKind, { border: string; background: string; text: string }> = {
    word: {
        border: 'rgba(250, 204, 21, 0.85)',
        background: 'rgba(250, 204, 21, 0.12)',
        text: '#fef3c7',
    },
    table_cell: {
        border: 'rgba(244, 114, 182, 0.85)',
        background: 'rgba(244, 114, 182, 0.12)',
        text: '#fbcfe8',
    },
    paragraph: {
        border: 'rgba(96, 165, 250, 0.85)',
        background: 'rgba(96, 165, 250, 0.11)',
        text: '#dbeafe',
    },
    table: {
        border: 'rgba(52, 211, 153, 0.85)',
        background: 'rgba(52, 211, 153, 0.11)',
        text: '#d1fae5',
    },
    figure: {
        border: 'rgba(251, 146, 60, 0.9)',
        background: 'rgba(251, 146, 60, 0.12)',
        text: '#ffedd5',
    },
    unknown: {
        border: 'rgba(148, 163, 184, 0.85)',
        background: 'rgba(148, 163, 184, 0.12)',
        text: '#e2e8f0',
    },
};

const toFiniteNumber = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
};

const firstMeaningfulValue = (...values: unknown[]) => {
    for (const value of values) {
        if (value == null) continue;
        if (typeof value === 'string' && !value.trim()) continue;
        if (Array.isArray(value) && value.length === 0) continue;
        return value;
    }
    return undefined;
};

const normalizeRegionBox = (
    box: unknown,
    coordinateSpace: OcrCoordinateSpace | undefined,
    imageWidth?: number | null,
    imageHeight?: number | null,
) => {
    if (!Array.isArray(box) || box.length < 4) return null;
    const values = box.slice(0, 4).map((value) => toFiniteNumber(value));
    if (values.some((value) => value == null)) return null;
    const [x1, y1, x2, y2] = values as number[];
    const width = imageWidth && imageWidth > 0 ? imageWidth : null;
    const height = imageHeight && imageHeight > 0 ? imageHeight : null;
    const isAbsolute = coordinateSpace === 'absolute'
        || ((coordinateSpace == null || coordinateSpace === '') && (
            x1 > 1.5 || y1 > 1.5 || x2 > 1.5 || y2 > 1.5
        ));

    const normalizedLeft = isAbsolute && width ? x1 / width : x1;
    const normalizedTop = isAbsolute && height ? y1 / height : y1;
    const normalizedRight = isAbsolute && width ? x2 / width : x2;
    const normalizedBottom = isAbsolute && height ? y2 / height : y2;

    return {
        left: clamp(normalizedLeft, 0, 1),
        top: clamp(normalizedTop, 0, 1),
        right: clamp(normalizedRight, 0, 1),
        bottom: clamp(normalizedBottom, 0, 1),
    };
};

const normalizePointsToBox = (
    points: unknown,
    coordinateSpace: OcrCoordinateSpace | undefined,
    imageWidth?: number | null,
    imageHeight?: number | null,
) => {
    if (!Array.isArray(points) || points.length === 0) return null;
    const normalized = points
        .map((point) => {
            if (!Array.isArray(point) || point.length < 2) return null;
            const x = toFiniteNumber(point[0]);
            const y = toFiniteNumber(point[1]);
            if (x == null || y == null) return null;
            return normalizeRegionBox([x, y, x, y], coordinateSpace, imageWidth, imageHeight);
        })
        .filter((point): point is OcrNormalizedBox => Boolean(point));
    if (normalized.length === 0) return null;
    return normalized.slice(1).reduce<OcrNormalizedBox>((acc, point) => ({
        left: Math.min(acc.left, point.left),
        top: Math.min(acc.top, point.top),
        right: Math.max(acc.right, point.right),
        bottom: Math.max(acc.bottom, point.bottom),
    }), normalized[0]);
};

const extractOcrText = (value: unknown): string => {
    if (value == null) return '';
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (Array.isArray(value)) {
        return value
            .map((item) => extractOcrText(item))
            .filter((text) => text.length > 0)
            .join(' ')
            .trim();
    }
    if (typeof value === 'object') {
        const record = value as Record<string, unknown>;
        for (const key of ['contents', 'content', 'text']) {
            const text = extractOcrText(record[key]);
            if (text) return text;
        }
        const nested = [
            extractOcrText(record.paragraphs),
            extractOcrText(record.cells),
            extractOcrText(record.words),
        ].filter((text) => text.length > 0);
        if (nested.length > 0) {
            return nested.join(' ').trim();
        }
        return Object.values(record)
            .map((item) => extractOcrText(item))
            .filter((text) => text.length > 0)
            .join(' ')
            .trim();
    }
    return String(value).trim();
};

const extractTableText = (table: unknown) => {
    if (!table || typeof table !== 'object') return '';
    const record = table as Record<string, unknown>;
    const cells = Array.isArray(record.cells) ? record.cells : [];
    const rows = new Map<number, Array<{ col: number; text: string }>>();

    cells.forEach((cell) => {
        if (!cell || typeof cell !== 'object') return;
        const cellRecord = cell as Record<string, unknown>;
        const row = toFiniteNumber(cellRecord.row);
        const col = toFiniteNumber(cellRecord.col);
        if (row == null || col == null) return;
        const text = extractOcrText(firstMeaningfulValue(cellRecord.contents, cellRecord.content, cellRecord.text, cellRecord));
        if (!text) return;
        const rowIndex = Math.max(0, Math.floor(row));
        const colIndex = Math.max(0, Math.floor(col));
        const entries = rows.get(rowIndex) || [];
        entries.push({ col: colIndex, text });
        rows.set(rowIndex, entries);
    });

    return Array.from(rows.entries())
        .sort(([left], [right]) => left - right)
        .map(([, entries]) => entries
            .sort((left, right) => left.col - right.col)
            .map((entry) => entry.text)
            .join(' | '))
        .filter((text) => text.length > 0)
        .join('\n')
        .trim();
};

const sortOcrItemEntries = (items: unknown[]) => items
    .map((item, index) => {
        const record = item && typeof item === 'object' ? item as Record<string, unknown> : null;
        const order = record ? toFiniteNumber(record.order) : null;
        const box = record?.box;
        const points = record?.points;
        const top = Array.isArray(box) && box.length >= 2
            ? (toFiniteNumber(box[1]) ?? Number.POSITIVE_INFINITY)
            : (normalizePointsToBox(points, 'normalized')?.top ?? Number.POSITIVE_INFINITY);
        const left = Array.isArray(box) && box.length >= 1
            ? (toFiniteNumber(box[0]) ?? Number.POSITIVE_INFINITY)
            : (normalizePointsToBox(points, 'normalized')?.left ?? Number.POSITIVE_INFINITY);
        return { item, index, order, top, left };
    })
    .sort((left, right) => {
        if (left.order != null && right.order != null && left.order !== right.order) return left.order - right.order;
        if (left.order != null) return -1;
        if (right.order != null) return 1;
        if (left.top !== right.top) return left.top - right.top;
        if (left.left !== right.left) return left.left - right.left;
        return left.index - right.index;
    })
    .map((entry) => entry.item);

const buildOcrRegions = (ocrMetadata: PreviewOcrMetadata | null | undefined): OcrRegion[] => {
    if (!ocrMetadata || !ocrMetadata.layout || typeof ocrMetadata.layout !== 'object') return [];

    const layout = ocrMetadata.layout as Record<string, unknown>;
    const coordinateSpace = ocrMetadata.coordinate_space;
    const imageWidth = toFiniteNumber(ocrMetadata.image_size?.width);
    const imageHeight = toFiniteNumber(ocrMetadata.image_size?.height);
    const regions: OcrRegion[] = [];

    const pushRegion = (kind: OcrRegionKind, id: string, raw: unknown, text: string, box: OcrNormalizedBox | null) => {
        if (!box) return;
        regions.push({ kind, id, raw: raw as Record<string, unknown>, text: text.trim(), box });
    };

    const paragraphs = Array.isArray(layout.paragraphs) ? sortOcrItemEntries(layout.paragraphs) : [];
    paragraphs.forEach((paragraph, index) => {
        if (!paragraph || typeof paragraph !== 'object') return;
        const record = paragraph as Record<string, unknown>;
        const text = extractOcrText(firstMeaningfulValue(record.contents, record.content, record.text, record));
        const box = normalizeRegionBox(record.box, coordinateSpace, imageWidth, imageHeight)
            ?? normalizePointsToBox(record.points, coordinateSpace, imageWidth, imageHeight);
        pushRegion('paragraph', `paragraph-${index}`, record, text, box);
    });

    const tables = Array.isArray(layout.tables) ? sortOcrItemEntries(layout.tables) : [];
    tables.forEach((table, index) => {
        if (!table || typeof table !== 'object') return;
        const record = table as Record<string, unknown>;
        const text = extractTableText(record);
        const box = normalizeRegionBox(record.box, coordinateSpace, imageWidth, imageHeight)
            ?? normalizePointsToBox(record.points, coordinateSpace, imageWidth, imageHeight);
        pushRegion('table', `table-${index}`, record, text, box);

        const cells = Array.isArray(record.cells) ? sortOcrItemEntries(record.cells) : [];
        cells.forEach((cell, cellIndex) => {
            if (!cell || typeof cell !== 'object') return;
            const cellRecord = cell as Record<string, unknown>;
            const cellText = extractOcrText(firstMeaningfulValue(cellRecord.contents, cellRecord.content, cellRecord.text, cellRecord));
            const cellBox = normalizeRegionBox(cellRecord.box, coordinateSpace, imageWidth, imageHeight)
                ?? normalizePointsToBox(cellRecord.points, coordinateSpace, imageWidth, imageHeight);
            pushRegion('table_cell', `table-${index}-cell-${cellIndex}`, cellRecord, cellText, cellBox);
        });
    });

    const figures = Array.isArray(layout.figures) ? sortOcrItemEntries(layout.figures) : [];
    figures.forEach((figure, index) => {
        if (!figure || typeof figure !== 'object') return;
        const record = figure as Record<string, unknown>;
        const text = extractOcrText(firstMeaningfulValue(record.paragraphs, record.contents, record.content, record.text, record));
        const box = normalizeRegionBox(record.box, coordinateSpace, imageWidth, imageHeight)
            ?? normalizePointsToBox(record.points, coordinateSpace, imageWidth, imageHeight);
        pushRegion('figure', `figure-${index}`, record, text, box);
    });

    const words = Array.isArray(layout.words) ? sortOcrItemEntries(layout.words) : [];
    words.forEach((word, index) => {
        if (!word || typeof word !== 'object') return;
        const record = word as Record<string, unknown>;
        const text = extractOcrText(firstMeaningfulValue(record.content, record.text, record.contents, record));
        const box = normalizePointsToBox(record.points, coordinateSpace, imageWidth, imageHeight)
            ?? normalizeRegionBox(record.box, coordinateSpace, imageWidth, imageHeight);
        pushRegion('word', `word-${index}`, record, text, box);
    });

    return regions.filter((region) => region.box.right > region.box.left && region.box.bottom > region.box.top);
};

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
    rotationEnabled?: boolean;
    onRotateCommit?: (deltaDegrees: number) => void;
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
    rotationEnabled = false,
    onRotateCommit,
    rotationDegrees = 0,
}) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const imageRef = useRef<HTMLImageElement>(null);
    const zoomRef = useRef(1);
    const offsetRef = useRef<ZoomPoint>({ x: 0, y: 0 });
    const naturalSizeRef = useRef<ZoomSize | null>(null);
    const containerSizeRef = useRef<ZoomSize | null>(null);
    const touchGestureRef = useRef<TouchGestureState>(null);
    const mouseDragCleanupRef = useRef<(() => void) | null>(null);
    const longPressTimerRef = useRef<number | null>(null);
    const longPressStartRef = useRef<{ clientX: number; clientY: number } | null>(null);
    const pendingOcrSelectionPointRef = useRef<{ clientX: number; clientY: number } | null>(null);
    const hasUserInteractedRef = useRef(false);
    const prevRotationDegreesRef = useRef(rotationDegrees);
    const rotationDegreesRef = useRef(rotationDegrees);
    const rotationAnimsRef = useRef<Array<{ stop: () => void }>>([]);
    const originalPreloadRef = useRef<{ src: string; image: HTMLImageElement } | null>(null);

    const [naturalSize, setNaturalSize] = useState<ZoomSize | null>(null);
    const [containerSize, setContainerSize] = useState<ZoomSize | null>(null);
    const [displaySrc, setDisplaySrc] = useState<string | null>(previewSrc ?? (deferOriginalLoad ? null : originalSrc ?? null));
    const [zoom, setZoom] = useState(1);
    const [offset, setOffset] = useState<ZoomPoint>({ x: 0, y: 0 });
    const [imageLoaded, setImageLoaded] = useState(false);
    const [isOriginalLoading, setIsOriginalLoading] = useState(false);
    const [isSourceSwapping, setIsSourceSwapping] = useState(false);
    const [isMouseDragging, setIsMouseDragging] = useState(false);
    const [ocrSelectionActive, setOcrSelectionActive] = useState(false);
    const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
    const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
    // Transient rotation visuals live in motion values so per-frame gesture updates
    // and the snap animation bypass React re-renders entirely; `rotationTransient`
    // is a coarse flag used only to hide coordinate-based overlays meanwhile.
    const rotationMv = useMotionValue(0);
    const rotationScaleMv = useMotionValue(1);
    const [rotationTransient, setRotationTransient] = useState(false);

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
    const ocrStatusMessage = ocrMetadataStatus === 'loading'
        ? t('preview.ocrSelection.loading', 'Loading OCR...')
        : (ocrMetadataStatus === 'error'
            ? t('preview.ocrSelection.loadFailed', 'Failed to load OCR')
            : (ocrMetadataStatus === 'empty'
                ? t('preview.ocrSelection.noData', 'No OCR data available')
                : null));
    const supportsPointerEvents = typeof window !== 'undefined' && 'PointerEvent' in window;

    useEffect(() => {
        zoomRef.current = zoom;
    }, [zoom]);

    useEffect(() => {
        offsetRef.current = offset;
    }, [offset]);

    useEffect(() => {
        naturalSizeRef.current = effectiveNaturalSize;
    }, [effectiveNaturalSize]);

    useEffect(() => {
        rotationDegreesRef.current = rotationDegrees;
    }, [rotationDegrees]);

    useEffect(() => {
        containerSizeRef.current = containerSize;
    }, [containerSize]);

    const clearLongPressTimer = useCallback(() => {
        if (longPressTimerRef.current != null) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
        longPressStartRef.current = null;
    }, []);

    useEffect(() => {
        zoomRef.current = 1;
        offsetRef.current = { x: 0, y: 0 };
        naturalSizeRef.current = null;
        hasUserInteractedRef.current = false;
        setNaturalSize(null);
        setZoom(1);
        setOffset({ x: 0, y: 0 });
        setImageLoaded(false);
        setIsOriginalLoading(false);
        setIsSourceSwapping(false);
        setOcrSelectionActive(false);
        setSelectedRegionId(null);
        setCopyState('idle');
        setDisplaySrc(previewSrc ?? (deferOriginalLoad ? null : originalSrc ?? null));
        pendingOcrSelectionPointRef.current = null;
        originalPreloadRef.current = null;
        rotationAnimsRef.current.forEach((anim) => anim.stop());
        rotationAnimsRef.current = [];
        rotationMv.jump(0);
        rotationScaleMv.jump(1);
        setRotationTransient(false);
    }, [deferOriginalLoad, originalSrc, previewSrc, rotationMv, rotationScaleMv, sourceKey]);

    useEffect(() => {
        clearLongPressTimer();
    }, [clearLongPressTimer, sourceKey]);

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
        if (snapped !== 0 && onRotateCommit) {
            // The rotationDegrees prop change re-bases the transient angle and
            // animates the remainder, so keep the current live angle until then.
            onRotateCommit(snapped);
            return;
        }
        settleRotationTo(0, 1);
    }, [onRotateCommit, rotationMv, settleRotationTo]);

    // When the committed rotation changes (gesture snap or the rotate buttons), the
    // layout instantly re-renders at the new 90-degree step. Zoom is intentionally
    // discarded: the image always re-fits and re-centers in its new orientation.
    // The motion values are re-based so the visible image is continuous, then
    // animated to identity.
    useEffect(() => {
        const prev = prevRotationDegreesRef.current;
        if (prev === rotationDegrees) return;
        prevRotationDegreesRef.current = rotationDegrees;

        stopRotationAnimations();

        const deltaApplied = normalizeAngleDelta(rotationDegrees - prev);
        const startAngle = normalizeAngleDelta(rotationMv.get() - deltaApplied);

        const zoomBefore = zoomRef.current;
        let startScale = 1;
        const container = containerSizeRef.current;
        if (container && naturalSize) {
            const nextEffective = applyRotationToSize(naturalSize, rotationDegrees);
            const nextFitZoom = calculateFitZoom(container, nextEffective);
            const nextOffset = centerOffsetForZoom(container, nextEffective, nextFitZoom);
            startScale = nextFitZoom > 0 ? zoomBefore / nextFitZoom : 1;
            hasUserInteractedRef.current = false;
            zoomRef.current = nextFitZoom;
            offsetRef.current = nextOffset;
            setZoom(nextFitZoom);
            setOffset(nextOffset);
        }

        rotationMv.jump(startAngle);
        rotationScaleMv.jump(startScale);
        settleRotationTo(0, 1);
    }, [naturalSize, rotationDegrees, rotationMv, rotationScaleMv, settleRotationTo, stopRotationAnimations]);

    const getClientPointInImage = useCallback((clientX: number, clientY: number) => {
        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return null;

        const rect = container.getBoundingClientRect();
        const imageX = (clientX - rect.left - offsetRef.current.x) / zoomRef.current;
        const imageY = (clientY - rect.top - offsetRef.current.y) / zoomRef.current;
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
        if (zoomRef.current > fitZoom + IMAGE_ZOOM_EPSILON) return;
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

    useEffect(() => {
        if (!selectedRegionId) return;
        if (ocrRegions.some((region) => region.id === selectedRegionId)) return;
        setSelectedRegionId(null);
    }, [ocrRegions, selectedRegionId]);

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

        const nextNaturalSize = { width: img.naturalWidth, height: img.naturalHeight };
        naturalSizeRef.current = applyRotationToSize(nextNaturalSize, rotationDegrees);
        setNaturalSize(nextNaturalSize);
        setImageLoaded(true);
    }, [displaySrc, imageLoaded, rotationDegrees]);

    useEffect(() => {
        if (loadOriginalRequested) {
            if (!originalSrc || displaySrc === originalSrc) {
                originalPreloadRef.current = null;
                return;
            }

            // The in-flight preload is tracked in a ref (not state) so that state
            // updates made below do not re-run this effect and cancel the load.
            if (originalPreloadRef.current?.src === originalSrc) {
                return;
            }

            const preloadImage = new Image();
            originalPreloadRef.current = { src: originalSrc, image: preloadImage };
            setIsOriginalLoading(true);

            preloadImage.onload = () => {
                if (originalPreloadRef.current?.image !== preloadImage) return;
                originalPreloadRef.current = null;

                const nextNaturalSize = {
                    width: preloadImage.naturalWidth,
                    height: preloadImage.naturalHeight,
                };
                const nextEffectiveSize = applyRotationToSize(nextNaturalSize, rotationDegreesRef.current);
                const previousNaturalSize = naturalSizeRef.current;
                const nextZoom = previousNaturalSize && previewSrc
                    ? zoomRef.current * sourceSwapScale(previousNaturalSize, nextEffectiveSize)
                    : zoomRef.current;
                const nextOffset = containerSizeRef.current
                    ? clampImageOffset(offsetRef.current, nextZoom, containerSizeRef.current, nextEffectiveSize)
                    : offsetRef.current;

                zoomRef.current = nextZoom;
                offsetRef.current = nextOffset;
                naturalSizeRef.current = nextEffectiveSize;
                setZoom(nextZoom);
                setOffset(nextOffset);
                setNaturalSize(nextNaturalSize);
                setDisplaySrc(originalSrc);
                setIsOriginalLoading(false);
                setIsSourceSwapping(false);
                setImageLoaded(true);
            };

            preloadImage.onerror = () => {
                if (originalPreloadRef.current?.image !== preloadImage) return;
                originalPreloadRef.current = null;
                setIsOriginalLoading(false);
                setIsSourceSwapping(false);
                setImageLoaded(true);
                onOriginalLoadError?.();
            };

            preloadImage.src = originalSrc;
            return;
        }

        originalPreloadRef.current = null;

        if (previewSrc) {
            if (displaySrc === previewSrc) {
                return;
            }
            setDisplaySrc(previewSrc);
            setImageLoaded(false);
            setIsOriginalLoading(false);
            setIsSourceSwapping(false);
            return;
        }

        if (deferOriginalLoad) {
            if (displaySrc !== null) {
                setDisplaySrc(null);
                setImageLoaded(false);
            }
            setIsOriginalLoading(false);
            setIsSourceSwapping(false);
            return;
        }

        if (!originalSrc) {
            return;
        }

        if (displaySrc === originalSrc) {
            return;
        }

        setDisplaySrc(originalSrc);
        setImageLoaded(false);
        setIsOriginalLoading(false);
        setIsSourceSwapping(false);
    }, [
        deferOriginalLoad,
        displaySrc,
        loadOriginalRequested,
        onOriginalLoadError,
        originalSrc,
        previewSrc,
    ]);

    useLayoutEffect(() => {
        if (!containerSize || !effectiveNaturalSize) return;

        if (!hasUserInteractedRef.current || zoomRef.current <= fitZoom + IMAGE_ZOOM_EPSILON) {
            const centeredOffset = centerOffsetForZoom(containerSize, effectiveNaturalSize, fitZoom);
            if (Math.abs(zoomRef.current - fitZoom) > IMAGE_ZOOM_EPSILON) {
                zoomRef.current = fitZoom;
                // Keep the image snapped to the fit zoom when the container changes.
                // eslint-disable-next-line react-hooks/set-state-in-effect
                setZoom(fitZoom);
            }
            if (!arePointsClose(offsetRef.current, centeredOffset)) {
                offsetRef.current = centeredOffset;
                setOffset(centeredOffset);
            }
            return;
        }

        const clampedOffset = clampImageOffset(offsetRef.current, zoomRef.current, containerSize, effectiveNaturalSize);
        if (!arePointsClose(offsetRef.current, clampedOffset)) {
            offsetRef.current = clampedOffset;
            setOffset(clampedOffset);
        }
    }, [containerSize, effectiveNaturalSize, fitZoom]);

    const commitOffset = useCallback((nextOffset: ZoomPoint) => {
        const container = containerRef.current;
        const natural = naturalSizeRef.current;
        if (!container || !natural) return false;

        const currentContainerSize = containerSizeRef.current ?? {
            width: container.clientWidth,
            height: container.clientHeight,
        };
        if (currentContainerSize.width <= 0 || currentContainerSize.height <= 0) return false;

        const clampedOffset = clampImageOffset(nextOffset, zoomRef.current, currentContainerSize, natural);
        if (!arePointsClose(offsetRef.current, clampedOffset)) {
            offsetRef.current = clampedOffset;
            setOffset(clampedOffset);
        }
        return true;
    }, []);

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
        const currentZoom = zoomRef.current;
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
                x: (localX - offsetRef.current.x) / currentZoom,
                y: (localY - offsetRef.current.y) / currentZoom,
            } : {
                x: natural.width / 2,
                y: natural.height / 2,
            };
            nextOffset = clampImageOffset({
                x: localX - (imagePoint.x * nextZoom),
                y: localY - (imagePoint.y * nextZoom),
            }, nextZoom, currentContainerSize, natural);
        }

        if (Math.abs(nextZoom - currentZoom) >= IMAGE_ZOOM_EPSILON) {
            zoomRef.current = nextZoom;
            setZoom(nextZoom);
        }
        if (nextZoom > fitZoom + IMAGE_ZOOM_EPSILON) {
            hasUserInteractedRef.current = true;
        }
        if (!arePointsClose(offsetRef.current, nextOffset)) {
            offsetRef.current = nextOffset;
            setOffset(nextOffset);
        }
        return true;
    }, [fitZoom]);

    // The zoom keys live here rather than in the overlay because the zoom state
    // does too. Registering a second `preview` scope is enough: it is consulted
    // just before the overlay's (same priority, mounted later) and is not
    // exclusive, so everything the overlay owns still falls through to it.
    const zoomScope = useShortcutScope('preview');

    const zoomByStep = (direction: 1 | -1) => {
        if (!naturalSizeRef.current) return false;
        hasUserInteractedRef.current = true;
        return updateZoom(zoomRef.current * (direction === 1 ? IMAGE_KEY_ZOOM_STEP : 1 / IMAGE_KEY_ZOOM_STEP), null);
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

    const handleWheelCapture = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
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
            void updateZoom(zoomRef.current * factor, {
                clientX: event.clientX,
                clientY: event.clientY,
            });
            return;
        }

        if (zoomRef.current <= fitZoom + IMAGE_ZOOM_EPSILON) return;

        const panDeltaX = normalizeWheelAxisDelta(event.deltaMode, event.deltaX);
        const panDeltaY = normalizeWheelAxisDelta(event.deltaMode, event.deltaY);
        if (panDeltaX === 0 && panDeltaY === 0) return;

        event.preventDefault();
        event.stopPropagation();

        hasUserInteractedRef.current = true;
        void commitOffset({
            x: offsetRef.current.x - panDeltaX,
            y: offsetRef.current.y - panDeltaY,
        });
    }, [commitOffset, fitZoom, updateZoom]);

    const handleTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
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
                startZoom: zoomRef.current,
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
        if (event.touches.length === 1 && zoomRef.current > currentFitZoom + IMAGE_ZOOM_EPSILON) {
            const touch = event.touches[0];
            if (!touch) return;
            clearLongPressTimer();
            hasUserInteractedRef.current = true;
            touchGestureRef.current = {
                kind: 'pan',
                touchId: touch.identifier,
                startPoint: { x: touch.clientX, y: touch.clientY },
                startOffset: offsetRef.current,
            };
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        if (event.touches.length === 1 && !ocrSelectionActive && rotationDegrees === 0 && (ocrRegions.length > 0 || Boolean(onRequestOcrMetadata))) {
            const touch = event.touches[0];
            if (touch) {
                event.preventDefault();
                // Let the outer preview still observe the gesture so horizontal swipe nav keeps working.
                startLongPress(touch.clientX, touch.clientY);
            }
        } else {
            clearLongPressTimer();
        }

        touchGestureRef.current = null;
    }, [clearLongPressTimer, onRequestOcrMetadata, ocrRegions.length, ocrSelectionActive, rotationDegrees, rotationEnabled, rotationMv, startLongPress, stopRotationAnimations]);

    const handleTouchMove = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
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
        if (zoomRef.current <= currentFitZoom + IMAGE_ZOOM_EPSILON) {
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
            startOffset: offsetRef.current,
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
        if (zoomRef.current <= currentFitZoom + IMAGE_ZOOM_EPSILON) {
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
            startOffset: offsetRef.current,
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

        let gestureZoom = zoomRef.current;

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
            gestureZoom = zoomRef.current;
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
            : (isMouseDragging ? 'grabbing' : (zoom > fitZoom + IMAGE_ZOOM_EPSILON ? 'grab' : 'default')))
        : 'default';

    const imageLayerStyle: React.CSSProperties = {
        position: 'absolute',
        left: 0,
        top: 0,
        width: `${effectiveNaturalSize?.width ?? 0}px`,
        height: `${effectiveNaturalSize?.height ?? 0}px`,
        transformOrigin: 'top left',
        transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${zoom})`,
        willChange: 'transform',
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
        ? t('preview.ocrSelection.image', 'Image')
        : (selectedRegionText.length > 0
            ? selectedRegionText
            : (ocrStatusMessage ?? (ocrFallbackText || t('preview.ocrSelection.tapToCopy', 'Tap a region to copy'))));
    const selectedRegionActionLabel = selectedRegion?.kind === 'figure'
        ? t('preview.copyImage', 'Copy Image')
        : t('preview.copyText', 'Copy Text');
    const canCopySelectedRegion = selectedRegion
        ? (selectedRegion.kind === 'figure' || selectedRegion.text.trim().length > 0)
        : false;

    return (
        <div
            ref={containerRef}
            className="full-preview-zoom-surface"
            onWheelCapture={handleWheelCapture}
            onPointerDown={handlePointerDown}
            onPointerMoveCapture={handlePointerMoveCapture}
            onPointerUpCapture={handlePointerUpCapture}
            onPointerCancel={handlePointerUpCapture}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
            onMouseDown={handleMouseDown}
            onMouseMoveCapture={handleMouseMoveCapture}
            onMouseUpCapture={handleMouseUpCapture}
            onContextMenu={handleContextMenu}
            style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                minWidth: 0,
                minHeight: 0,
                overflow: 'hidden',
                touchAction: 'pan-y',
                userSelect: 'none',
                WebkitUserSelect: 'none',
                WebkitTapHighlightColor: 'transparent',
                cursor,
            }}
        >
            {(!imageLoaded || isOriginalLoading || isSourceSwapping) && (
                <div
                    style={{
                        position: 'absolute',
                        inset: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-muted)',
                        background: 'rgba(0, 0, 0, 0.34)',
                        backdropFilter: 'blur(2px)',
                        zIndex: 3,
                        pointerEvents: 'none',
                    }}
                >
                    <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: 'linear' }}>
                        <Clock size={28} />
                    </motion.div>
                </div>
            )}
            <motion.div
                style={{
                    position: 'absolute',
                    inset: 0,
                    rotate: rotationMv,
                    scale: rotationScaleMv,
                    transformOrigin: 'center center',
                    pointerEvents: 'none',
                }}
            >
                <div style={imageLayerStyle}>
                    <img
                        ref={imageRef}
                        src={displaySrc ?? undefined}
                        alt={alt}
                        draggable={false}
                        onLoad={(event) => {
                            const img = event.currentTarget;
                            if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
                            const nextNaturalSize = { width: img.naturalWidth, height: img.naturalHeight };
                            naturalSizeRef.current = applyRotationToSize(nextNaturalSize, rotationDegrees);
                            setNaturalSize(nextNaturalSize);
                            setImageLoaded(true);
                            if (displaySrc === originalSrc) {
                                setIsOriginalLoading(false);
                                setIsSourceSwapping(false);
                            }
                        }}
                        onError={() => {
                            if (displaySrc === previewSrc && onLoadOriginal) {
                                onLoadOriginal();
                                return;
                            }
                            if (displaySrc === originalSrc) {
                                setIsOriginalLoading(false);
                                setIsSourceSwapping(false);
                                onOriginalLoadError?.();
                                return;
                            }
                            setImageLoaded(true);
                        }}
                        style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            width: `${naturalSize?.width ?? 0}px`,
                            height: `${naturalSize?.height ?? 0}px`,
                            transformOrigin: 'top left',
                            transform: rotationAdjustTransform,
                            opacity: imageLoaded ? 1 : 0,
                            pointerEvents: 'none',
                            userSelect: 'none',
                            WebkitUserSelect: 'none',
                        }}
                    />
                </div>
            </motion.div>
            {showOcrOverlay && (
                <div
                    style={{
                        ...imageLayerStyle,
                        pointerEvents: 'none',
                    }}
                >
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
                                style={{
                                    position: 'absolute',
                                    left: `${region.box.left * 100}%`,
                                    top: `${region.box.top * 100}%`,
                                    width: `${Math.max(0, (region.box.right - region.box.left) * 100)}%`,
                                    height: `${Math.max(0, (region.box.bottom - region.box.top) * 100)}%`,
                                    border: `1.5px solid ${isSelected ? '#fff' : kindStyle.border}`,
                                    background: isSelected ? 'rgba(255,255,255,0.08)' : 'transparent',
                                    boxShadow: isSelected ? `0 0 0 1px ${kindStyle.border}, 0 0 0 3px rgba(0,0,0,0.15)` : 'none',
                                    borderRadius: '8px',
                                    padding: 0,
                                    margin: 0,
                                    cursor: 'pointer',
                                    pointerEvents: 'auto',
                                    appearance: 'none',
                                    outline: 'none',
                                    transition: 'transform 120ms ease, background 120ms ease, border-color 120ms ease, box-shadow 120ms ease',
                                    transform: isSelected ? 'scale(1.01)' : 'scale(1)',
                                }}
                                aria-label={`${region.kind}: ${region.text || 'region'}`}
                            />
                        );
                    })}
                </div>
            )}
            {ocrSelectionActive && (
                <div
                    style={{
                        position: 'absolute',
                        left: '50%',
                        bottom: '16px',
                        transform: 'translateX(-50%)',
                        zIndex: 4,
                        minWidth: 'min(560px, calc(100% - 24px))',
                        maxWidth: 'calc(100% - 24px)',
                        borderRadius: '18px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(7, 12, 24, 0.94)',
                        boxShadow: '0 18px 44px rgba(0,0,0,0.42)',
                        color: '#fff',
                        padding: '12px 14px',
                        backdropFilter: 'blur(14px)',
                        pointerEvents: 'auto',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', justifyContent: 'space-between', marginBottom: '8px' }}>
                        <div style={{
                            minWidth: 0,
                            flex: 1,
                            fontSize: '14px',
                            lineHeight: 1.45,
                            fontWeight: 600,
                            color: selectedRegion?.kind === 'figure' || selectedRegionText ? '#fff' : 'rgba(255,255,255,0.72)',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                            maxHeight: '4.35em',
                            overflow: 'hidden',
                        }}>
                            {selectedRegionDisplayText}
                        </div>
                        <button
                            type="button"
                            onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                exitOcrSelection();
                            }}
                            className="no-preview-zoom"
                            style={{
                                width: '32px',
                                height: '32px',
                                borderRadius: '999px',
                                border: '1px solid rgba(255,255,255,0.12)',
                                background: 'rgba(255,255,255,0.06)',
                                color: 'white',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}
                            aria-label={t('common.close') || 'Close'}
                        >
                            <X size={16} />
                        </button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                        {selectedRegion && (
                            <button
                                type="button"
                                disabled={!canCopySelectedRegion}
                                onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    void copySelectedRegion();
                                }}
                                className="no-preview-zoom"
                                style={{
                                    padding: '10px 14px',
                                    borderRadius: '999px',
                                    border: '1px solid rgba(255,255,255,0.12)',
                                    background: canCopySelectedRegion ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.03)',
                                    color: canCopySelectedRegion ? 'white' : 'rgba(255,255,255,0.38)',
                                    cursor: canCopySelectedRegion ? 'pointer' : 'not-allowed',
                                    fontSize: '13px',
                                    fontWeight: 600,
                                }}
                            >
                                {selectedRegionActionLabel}
                            </button>
                        )}
                        <div style={{
                            marginLeft: 'auto',
                            fontSize: '12px',
                            color: copyState === 'failed' ? '#fca5a5' : 'rgba(255,255,255,0.72)',
                            minHeight: '18px',
                        }}>
                            {copyState === 'copied' ? t('common.copied') : (copyState === 'failed' ? t('preview.ocrSelection.copyFailed', 'Copy failed') : '')}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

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
    midiHandoff?: { tick: number, isPlaying: boolean };
    setMidiHandoff?: (state: { tick: number, isPlaying: boolean }) => void;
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
        photoDetail, onPhotoFaceSelect, photoApiBase = '/api/fs/photos', onPhotoFacesChanged,
        forceEmulatorActive = false,
        midiHandoff, setMidiHandoff,
        richMetadata,
        shareToken, shareSubPath, shareParentUuid,
        onNext, onPrev, hasNext, hasPrev,
        isPersistent = false,
        hideCloseButton = false
    } = props;

    const actualFileUuid = file?.file_uuid || fileUuid || 'root';
    const actualFilename = file?.name || filename || 'File';
    const photoApiBasePath = photoApiBase.replace(/\/$/, '');
    const hasInlineMediaPage = (isImageFile(actualFilename) && !isSpecializedImageFile(actualFilename)) || isVideoFile(actualFilename);
    const lookupPhotoFileUuid = file?.file_uuid || fileUuid || null;
    const photoDerivativeGenerationEnabled = configContext?.config?.photo_derivative_generation_enabled ?? true;
    const photoHeicHighQualityEnabled = configContext?.config?.photo_heic_high_quality_enabled ?? true;

    const fullscreenMediaContainerRef = useRef<HTMLDivElement>(null);
    const legacyMediaContainerRef = useRef<HTMLDivElement>(null);
    const fullscreenTimerRef = useRef<HTMLSpanElement>(null);
    const fullscreenProgressBarRef = useRef<HTMLDivElement>(null);
    const fullscreenThumbRef = useRef<HTMLDivElement>(null);
    const fullscreenTimeRAF = useRef<number>(0);
    const seekDragging = useRef(false);
    const sidebarMediaPlayingRef = useRef(sidebarMediaPlaying);
    const [localEditContent, setLocalEditContent] = useState<string | undefined>(undefined);
    const [localPreviewLoading, setLocalPreviewLoading] = useState(false);
    const [localRichMetadata, setLocalRichMetadata] = useState<PreviewRichMetadata | null>(null);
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
    const [zipRomSystem, setZipRomSystem] = useState<string | null>(null);
    const [direction, setDirection] = useState(0);
    const [previewSection, setPreviewSection] = useState<'media' | 'info'>('media');
    const [isRotating, setIsRotating] = useState(false);
    const [rotationDegrees, setRotationDegrees] = useState(0);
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
            let url = `/api/v1/public/shares/${shareToken}/${sub}`;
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
        return `/api/fs/files/${actualFileUuid}${sub ? '/' + sub : ''}`;
    }, [actualFileUuid, isPhysicalStorage, shareToken]);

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
    const rotateBy = useCallback(async (deltaDegrees: number) => {
        const uuid = actualFileUuid?.trim();
        if (!uuid || uuid === 'root' || isShareMode) return;
        sessionRotatedRef.current = true;
        setRotationDegrees((prev) => (((prev + deltaDegrees) % 360) + 360) % 360);
        setIsRotating(true);
        try {
            const res = await fetch(`/api/fs/files/${encodeURIComponent(uuid)}/rotate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ delta_degrees: deltaDegrees }),
                credentials: 'include',
            });
            if (!res.ok) {
                throw new Error(`Rotate failed with status ${res.status}`);
            }
        } catch (e) {
            console.error('Failed to rotate image:', e);
            setRotationDegrees((prev) => (((prev - deltaDegrees) % 360) + 360) % 360);
        } finally {
            setIsRotating(false);
        }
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
                const response = await fetch(resolveUrl('ocr'));
                if (ocrMetadataRequestIdRef.current !== requestId || activeOcrMetadataUuidRef.current !== uuid) {
                    return;
                }

                if (response.status === 204) {
                    ocrMetadataCacheRef.current.set(uuid, null);
                    setLocalOcrMetadata(null);
                    setLocalOcrMetadataStatus('empty');
                    return;
                }

                if (!response.ok) {
                    throw new Error(`OCR fetch failed with status ${response.status}`);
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
                    const res = await fetch(resolveUrl('archive'));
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
        sessionRotatedRef.current = false;
        neutralPreviewUrlRef.current = null;
    }, [actualFileUuid]);

    useEffect(() => {
        let cancelled = false;
        if (richMetadata) return;

        if (actualFileUuid || isShareMode) {
            (async () => {
                try {
                    const res = await fetch(resolveUrl('metadata'));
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
            cancelAnimationFrame(fullscreenTimeRAF.current);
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

    useEffect(() => {
        const tick = () => {
            const el = getCurrentMediaEl();
            if (el && !seekDragging.current) {
                if (fullscreenTimerRef.current) fullscreenTimerRef.current.innerText = formatMediaTime(el.currentTime);
                if (fullscreenProgressBarRef.current) {
                    const percentage = (el.currentTime / el.duration) * 100;
                    fullscreenProgressBarRef.current.style.width = `${percentage}%`;
                }
                if (fullscreenThumbRef.current) {
                    const percentage = (el.currentTime / el.duration) * 100;
                    fullscreenThumbRef.current.style.left = `${percentage}%`;
                }
            }
            fullscreenTimeRAF.current = requestAnimationFrame(tick);
        };
        fullscreenTimeRAF.current = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(fullscreenTimeRAF.current);
    }, [getCurrentMediaEl]);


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
                setIsCloseModalOpen(false);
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
            if (!rotationEnabled || isRotating) return false;
            void rotateBy(90);
        },
        'preview.rotateLeft': () => {
            if (!rotationEnabled || isRotating) return false;
            void rotateBy(-90);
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
        setLocalPreviewLoading(false);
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
                const res = await fetch(resolveUrl('rom-detect'));
                if (!res.ok) return;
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
        if (onSave || customSaveRef.current) await saveCurrentContent();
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

    useEffect(() => {
        let cancelled = false;
        if (editContent !== undefined || localEditContent !== undefined) return;
        if (!actualFileUuid && !shareToken) return;

        // Determine if we need to fetch raw content for this file
        const isText = isTextFile(actualFilename);
        const isModel = isModelFile(actualFilename);
        const viewer = VIEWER_REGISTRY.find(v => v.test(actualFilename, richMetadata));
        const isArchive = isArchiveFile(actualFilename);
        // Images/videos render via the media viewers (preview derivative or the
        // <img>/<video> element) and never consume text content. Plain jpg/png are
        // not in VIEWER_REGISTRY, so without this guard the `!viewer` fallback
        // downloads the full-size original as text on every photo open, defeating
        // the lightweight preview.
        const isMediaPreview = isImageFile(actualFilename)
            || isVideoFile(actualFilename)
            || isEpsFile(actualFilename);

        // Dedicated model viewers load the file stream themselves; avoid fetching large model bytes as text.
        const shouldFetchRawContent = !isArchive && !isMediaPreview && ((isText && !isModel) || !viewer);

        if (shouldFetchRawContent) {
            (async () => {
                setLocalPreviewLoading(true);
                try {
                    const res = await fetch(resolveUrl('content'));
                    if (!res.ok) throw new Error('Fetch failed');
                    const text = await res.text();
                    if (!cancelled) setLocalEditContent(text);
                } catch (e) {
                    console.error('Failed to self-fetch content:', e);
                    if (!cancelled) setLocalEditContent('Failed to load content.');
                } finally {
                    if (!cancelled) setLocalPreviewLoading(false);
                }
            })();
        }

        return () => { cancelled = true; };
    }, [actualFilename, actualFileUuid, editContent, localEditContent, previewLoading, resolveUrl, richMetadata, shareToken, shareSubPath]);

    useEffect(() => {
        let cancelled = false;
        if (richMetadata) return;

        (async () => {
            try {
                const res = await fetch(resolveUrl('metadata'));
                if (!res.ok) return;
                const data = await res.json();
                if (!cancelled) setLocalRichMetadata(data);
            } catch {
                // Secondary metadata is optional
            }
        })();

        return () => { cancelled = true; };
    }, [actualFileUuid, resolveUrl, richMetadata, shareToken, shareSubPath]);

    const handleSaveWrapper = () => {
        void saveCurrentContent();
    };

    const finalRichMetadata = richMetadata || localRichMetadata;
    const finalOcrMetadata = localOcrMetadata;
    const finalPhotoDetail = actionPhotoDetail?.fileUuid === lookupPhotoFileUuid
        ? actionPhotoDetail.detail
        : (photoDetail ?? localPhotoDetail);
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
    const canLoadOriginalPreview = isVideoFile(actualFilename)
        || isBrowserViewableImage(actualFilename)
        || canLoadHeicHighQuality;
    const previewSourceVisible = hasPreviewSource && !showOriginalPreview;
    const showPreviewSourceMenu = previewSourceVisible && canLoadOriginalPreview;
    const previewSourceUrl = photoPreviewUrl || undefined;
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
        neutralPreviewUrlRef.current = photoPreviewUrl;
    }
    const imagePreviewUrl = (sessionRotatedRef.current ? neutralPreviewUrlRef.current : photoPreviewUrl) || undefined;
    const richMetadataSize = asFiniteNumber(finalRichMetadata?.size) ?? asFiniteNumber(finalRichMetadata?.format?.size);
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
        mediaType: finalPhotoDetail?.asset?.media_type || (isVideoFile(actualFilename) ? 'video' : (isImageFile(actualFilename) ? 'image' : null)),
    };
    const previewStorageMode = file?.storage_mode;
    const mediaInfoFaceThumbnailUrl = shareToken
        ? (faceId: number) => `/api/v1/public/shares/${shareToken}/photos/faces/${faceId}/thumbnail`
        : undefined;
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
    };
    const previewFile: Inode = file ?? {
        id: 0,
        parent_id: 0,
        name: actualFilename,
        kind: 'File',
        size: metadata.size,
        mtime: '',
        file_uuid: actualFileUuid,
        content_hash: null,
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
                    ? `/api/v1/public/shares/${shareToken}/photos/assets/by-file/${encodeURIComponent(detailFileUuid)}`
                    : `/api/fs/photos/assets/by-file/${encodeURIComponent(detailFileUuid)}`;
                const res = await fetch(detailUrl, { credentials: 'include' });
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
    const currentPreviewLoading = previewLoading !== undefined ? previewLoading : localPreviewLoading;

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
            : `/api/fs/files/${actualFileUuid}/${encodeURIComponent(actualFilename)}`)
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

        const rawPersonId = asFiniteNumber(face.person_id);
        const rawClusterId = asFiniteNumber(face.effective_cluster_id);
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
        const response = await fetch(`${photoApiBasePath}${path}`, {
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
        <div className="full-preview-overlay"
            onClick={isPersistent ? undefined : () => {
                handleClose();
            }}
            style={{
                position: 'fixed', top: 0, left: 0, right: 0,
                height: 'var(--app-viewport-height)', maxHeight: 'var(--app-viewport-height)',
                background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)',
                zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 24px',
                gap: '24px'
            }}>
            <CloseConfirmModal
                isOpen={isCloseModalOpen}
                onClose={() => setIsCloseModalOpen(false)}
                onDiscard={handleDiscardAndClose}
                onSaveAndClose={handleSaveAndClose}
            />
            {hasPrev ? (
                <button
                    className="full-preview-nav full-preview-nav-prev"
                    onClick={(e) => { e.stopPropagation(); handlePrev(); }}
                    style={{
                        background: 'rgba(0,0,0,0.5)', border: '1px solid rgba(255,255,255,0.1)', color: 'white',
                        borderRadius: '50%', width: '56px', height: '56px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', transition: 'background 0.2s',
                        backdropFilter: 'blur(4px)', flexShrink: 0
                    }}
                    onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.1)'}
                    onMouseLeave={e => e.currentTarget.style.background = 'rgba(0,0,0,0.5)'}
                >
                    <ChevronLeft size={32} />
                </button>
            ) : <div className="full-preview-nav-placeholder" style={{ width: '56px', flexShrink: 0 }} />}
            <div
                className="full-preview-shell"
                onTouchStart={hasInlineMediaPage ? undefined : handlePreviewTouchStart}
                onTouchEnd={hasInlineMediaPage ? undefined : handlePreviewTouchEnd}
                onTouchCancel={hasInlineMediaPage ? undefined : () => { swipeStartRef.current = null; }}
                style={{ flex: 1, height: '100%', position: 'relative', overflow: 'hidden', borderRadius: '12px' }}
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
                        <div className="full-preview-header" style={{ padding: '24px 32px', borderBottom: '1px solid rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', gap: '16px', background: 'rgba(0,0,0,0.2)' }}>
                            <div className="full-preview-header-main" style={{ display: 'flex', alignItems: 'center', gap: '16px', minWidth: 0, flex: '1 1 auto', overflow: 'hidden' }}>
                                <div style={{ color: 'var(--accent-primary)' }}>
                                    <FileIcon file={previewFile} size={24} />
                                </div>
                                <div className="full-preview-file-info" style={{ minWidth: 0, flex: '1 1 auto', overflow: 'hidden' }}>
                                    <h3 className="full-preview-title ui-text-ellipsis" title={actualFilename} style={{ fontSize: '18px', fontWeight: 600 }}>{actualFilename}</h3>
                                    <p className="full-preview-meta ui-text-ellipsis" style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{formatSize(metadata.size)} • {metadata.mime}</p>
                                </div>
                            </div>
                            <div className="full-preview-actions" style={{ display: 'flex', gap: '12px', flexShrink: 0, alignItems: 'center', marginLeft: 'auto' }}>
                                {(isTextFile(actualFilename) || actualFilename.toLowerCase().endsWith('.drawio')) && !isShareMode && onSave && (
                                    <button
                                        onClick={handleSaveWrapper}
                                        disabled={saveLoading || !isDirty}
                                        className="ui-secondary-action"
                                        style={{
                                            background: saveLoading ? 'var(--surface-color)' : (isDirty ? 'var(--accent-primary)' : 'rgba(255,255,255,0.1)'),
                                            color: saveLoading ? 'var(--text-muted)' : 'white',
                                            padding: '8px 16px', fontSize: '13px', fontWeight: 500,
                                            cursor: saveLoading ? 'not-allowed' : (isDirty ? 'pointer' : 'default'),
                                            boxShadow: isDirty ? '0 0 15px rgba(99, 102, 241, 0.4)' : 'none',
                                            opacity: saveLoading || isDirty ? 1 : 0.78,
                                            transition: 'all 0.2s ease',
                                            flexShrink: 0,
                                        }}
                                    >
                                        {saveLoading ? <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}><Clock size={16} /></motion.div> : <Save size={16} />}
                                        {saveLoading ? t('preview.saving') : (isDirty ? t('preview.saveChanges') : t('preview.saved', t('conversion.widget.saved')))}
                                        {isDirty && <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#ff4b2b', marginLeft: 4 }} />}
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
                                        style={{ padding: '8px 10px', flexShrink: 0 }}
                                    >
                                        {previewSection === 'info' ? <ImageIcon size={18} /> : <Info size={18} />}
                                    </button>
                                )}
                                {canDownloadContent && (
                                    isShareMode ? (
                                        <a href={resolveUrl('content')} download={actualFilename} className="ui-primary-action full-preview-download-link" style={{ padding: '8px 20px', fontSize: '13px', fontWeight: 600, borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '8px', textDecoration: 'none', boxShadow: '0 4px 12px rgba(99, 102, 241, 0.3)', flexShrink: 0 }}>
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
                                                borderRadius: '10px',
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
                                <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>{t('preview.loadingPreview')}</div>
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
                                            gap: '12px',
                                            padding: '0',
                                            boxSizing: 'border-box',
                                        }}
                                    >
                                        <div
                                            ref={fullscreenMediaContainerRef}
                                            className="full-preview-media-visual"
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
                                                        <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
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
                                                padding: '0',
                                                boxSizing: 'border-box',
                                                display: 'flex',
                                                alignItems: 'stretch',
                                            }}
                                        >
                                            {rotationEnabled && (
                                                <div style={{
                                                    position: 'absolute',
                                                    top: '16px',
                                                    right: '16px',
                                                    zIndex: 5,
                                                    display: 'flex',
                                                    gap: '8px',
                                                }}>
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            void rotateBy(-90);
                                                        }}
                                                        disabled={isRotating}
                                                        title={t('preview.rotate.left', 'Rotate left 90°')}
                                                        aria-label={t('preview.rotate.left', 'Rotate left 90°')}
                                                        className="ui-secondary-action"
                                                        style={{
                                                            width: '36px',
                                                            height: '36px',
                                                            padding: '0',
                                                            borderRadius: '10px',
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
                                                            void rotateBy(90);
                                                        }}
                                                        disabled={isRotating}
                                                        title={t('preview.rotate.right', 'Rotate right 90°')}
                                                        aria-label={t('preview.rotate.right', 'Rotate right 90°')}
                                                        className="ui-secondary-action"
                                                        style={{
                                                            width: '36px',
                                                            height: '36px',
                                                            padding: '0',
                                                            borderRadius: '10px',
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
                                            />
                                        </section>
                                    )}
                                </div>
                            ) : (
                                <React.Suspense fallback={
                                    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', gap: '16px' }}>
                                        <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}><Globe size={48} /></motion.div>
                                        <p>{t('preview.loadingPreview')}</p>
                                    </div>
                                }>
                                    <div ref={legacyMediaContainerRef} style={{ height: '100%', width: '100%', display: 'flex' }}>
                                        {(() => {
                                            // 1. Registry (Dedicated Viewers) - Priority #1
                                            const viewer = VIEWER_REGISTRY.find(v => v.test(actualFilename, finalRichMetadata));
                                            if (viewer) {
                                                const ViewerComp = viewer.component;
                                                const vProps = viewer.propsMapper({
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
                                                        <ViewerComp {...vProps} />
                                                    </div>
                                                );
                                            }

                                            // 2. Specific complex built-in viewers
                                            if (isArchiveFile(actualFilename)) {
                                                // Wait for either metadata (to check if it's a Gerber archive) or archive contents.
                                                // If we have archive contents, we can at least show the basic list while waiting for metadata.
                                                if (localArchiveEntries.length === 0 && !finalRichMetadata && (actualFileUuid || isShareMode)) {
                                                    return (
                                                        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', gap: '16px', background: '#1e1e1e' }}>
                                                            <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}><Clock size={48} /></motion.div>
                                                            <p>{t('preview.loadingPreview')}</p>
                                                        </div>
                                                    );
                                                }

                                                if (isGerberArchive) {

                                                    return (
                                                        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e1e' }}>
                                                            <div style={{
                                                                height: '40px',
                                                                borderBottom: '1px solid #333',
                                                                display: 'flex',
                                                                alignItems: 'center',
                                                                padding: '0 16px',
                                                                gap: '8px',
                                                                background: '#252526'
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
                                                                    <React.Suspense fallback={<div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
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
                                                    return (
                                                        <div style={{ width: '100%', height: '100%', background: '#000' }}>
                                                            <iframe src={`/emulator.html?rom=${encodeURIComponent(romUrlPath)}&system=${encodeURIComponent(emulatorSystem || '')}`} style={{ width: '100%', height: '100%', border: 'none' }} allow="autoplay; gamepad" />
                                                        </div>
                                                    );
                                                }

                                                return (
                                                    <React.Suspense fallback={<div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                                                        <Clock size={28} className="animate-spin" />
                                                    </div>}>
                                                        <ArchiveViewer entries={localArchiveEntries} />
                                                    </React.Suspense>
                                                );
                                            }

                                            if (shouldUseEmulator) {
                                                return (
                                                    <div style={{ width: '100%', height: '100%', background: '#000' }}>
                                                        <iframe src={`/emulator.html?rom=${encodeURIComponent(romUrlPath)}&system=${encodeURIComponent(emulatorSystem || '')}`} style={{ width: '100%', height: '100%', border: 'none' }} allow="autoplay; gamepad" />
                                                    </div>
                                                );
                                            }

                                            // 3. Fallbacks
                                            if (isTextFile(actualFilename) && !(actualFilename.toLowerCase().endsWith('.dat') && isLikelyBinary(currentEditContent || ''))) {
                                                return (
                                                    <TextEditor
                                                        value={currentEditContent || ''}
                                                        onChange={handleTextEditorChange}
                                                        filename={actualFilename}
                                                        fileUuid={actualFileUuid}
                                                        fileSizeBytes={metadata.size}
                                                        readOnly={isShareMode || !onSave}
                                                        shareToken={shareToken}
                                                        shareSubPath={shareSubPath}
                                                        onPeerCountChange={setCollabPeerCount}
                                                    />
                                                );
                                            }

                                            if ((actualFilename.toLowerCase().endsWith('.dat') && isLikelyBinary(currentEditContent || '')) || (isBinaryFile(actualFilename) && !is3DFile(actualFilename))) {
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

                                            if (isVideoFile(actualFilename)) {
                                                if (sidebarVideoRef?.current) {
                                                    return null;
                                                }

                                                if (!isBrowserPlayableVideo(actualFilename)) {
                                                    // Browser cannot decode this container/codec —
                                                    // show codec details (MediaInfo) instead of a black player.
                                                    return (
                                                        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', alignItems: 'flex-start', justifyContent: 'center' }}>
                                                            <div style={{ width: '100%', maxWidth: '560px', display: 'flex', flexDirection: 'column', gap: '24px', alignItems: 'center', padding: '32px 16px' }}>
                                                                <div style={{ width: '100%', aspectRatio: '16/9', borderRadius: '16px', overflow: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.5)', border: '1px solid rgba(255,255,255,0.1)', background: '#000' }}>
                                                                    <Thumbnail file={previewFile} size="100%" />
                                                                </div>
                                                                <div style={{ textAlign: 'center', background: 'rgba(255,255,255,0.03)', padding: '24px', borderRadius: '16px', width: '100%', border: '1px solid rgba(255,255,255,0.05)', boxSizing: 'border-box' }}>
                                                                    <h3 style={{ fontSize: '20px', fontWeight: 600, color: '#fff', marginBottom: '8px', wordBreak: 'break-all' }}>{actualFilename}</h3>
                                                                    <p style={{ color: 'var(--text-muted)', fontSize: '14px' }}>{t('sidebar.previewNotAvailable')} ({t('sidebar.convertMedia')})</p>
                                                                    <a href={resolveUrl('content')} download={actualFilename} style={{ color: 'var(--accent-primary)', marginTop: '12px', display: 'inline-block', fontSize: '14px', fontWeight: 500 }}>{t('preview.downloadFile')}</a>
                                                                    <div style={{ marginTop: '20px' }}>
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
                                                        <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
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
                                                        <div style={{ width: '100%', maxWidth: '500px', display: 'flex', flexDirection: 'column', gap: '32px', alignItems: 'center', padding: '32px 16px' }}>
                                                            <div style={{ width: '100%', aspectRatio: '1/1', borderRadius: '16px', overflow: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.5)', border: '1px solid rgba(255,255,255,0.1)' }}>
                                                                <Thumbnail file={previewFile} size="100%" />
                                                            </div>
                                                            <div style={{ textAlign: 'center', background: 'rgba(255,255,255,0.03)', padding: '24px', borderRadius: '16px', width: '100%', border: '1px solid rgba(255,255,255,0.05)', boxSizing: 'border-box' }}>
                                                                <h3 style={{ fontSize: '20px', fontWeight: 600, color: '#fff', marginBottom: '8px', wordBreak: 'break-all' }}>{actualFilename}</h3>
                                                                <p style={{ color: 'var(--text-muted)', fontSize: '14px' }}>{t('sidebar.previewNotAvailable')} ({t('sidebar.convertMedia')})</p>
                                                                <a href={resolveUrl('content')} download={actualFilename} style={{ color: 'var(--accent-primary)', marginTop: '20px', display: 'inline-block', fontSize: '14px', fontWeight: 500 }}>{t('preview.downloadFile')}</a>
                                                                <div style={{ marginTop: '20px' }}>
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
                                            const isBinary = isLikelyBinary(currentEditContent || "");
                                            return isBinary ? (
                                                <BinaryPreview fileUuid={actualFileUuid} filename={actualFilename} shareToken={shareToken} shareSubPath={shareSubPath} />
                                            ) : (
                                                <TextEditor
                                                    value={currentEditContent || ""}
                                                    onChange={handleTextEditorChange}
                                                    filename={actualFilename}
                                                    fileUuid={actualFileUuid}
                                                    fileSizeBytes={metadata.size}
                                                    readOnly={isShareMode || !onSave} shareToken={shareToken} shareSubPath={shareSubPath}
                                                    onPeerCountChange={setCollabPeerCount}
                                                />
                                            );
                                        })()}
                                    </div>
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
                            borderRadius: '16px',
                            border: '1px solid rgba(255,255,255,0.12)',
                            background: 'rgba(6, 10, 18, 0.96)',
                            boxShadow: '0 24px 70px rgba(0,0,0,0.45)',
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
                            style={{
                                position: 'absolute',
                                top: '12px',
                                right: '12px',
                                zIndex: 2,
                                width: '32px',
                                height: '32px',
                                borderRadius: '999px',
                                border: '1px solid rgba(255,255,255,0.12)',
                                background: 'rgba(255,255,255,0.06)',
                                color: 'white',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                            }}
                        >
                            <X size={16} />
                        </button>
                        <div style={{ flex: 1, minHeight: 0, padding: '12px' }}>
                            <React.Suspense fallback={<div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>{t('preview.loadingPreview')}</div>}>
                                <AIChat selectedFileUuid={aiChatFileUuid} autoFocus />
                            </React.Suspense>
                        </div>
                    </motion.aside>
                )}
            </AnimatePresence>
            {hasNext ? (
                <button
                    className="full-preview-nav full-preview-nav-next"
                    onClick={(e) => { e.stopPropagation(); handleNext(); }}
                    style={{
                        background: 'rgba(0,0,0,0.5)', border: '1px solid rgba(255,255,255,0.1)', color: 'white',
                        borderRadius: '50%', width: '56px', height: '56px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', transition: 'background 0.2s',
                        backdropFilter: 'blur(4px)', flexShrink: 0
                    }}
                    onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.1)'}
                    onMouseLeave={e => e.currentTarget.style.background = 'rgba(0,0,0,0.5)'}
                >
                    <ChevronRight size={32} />
                </button>
            ) : <div className="full-preview-nav-placeholder" style={{ width: '56px', flexShrink: 0 }} />}
        </div>,
        document.body
    );
};

export default FullPreviewOverlay;
