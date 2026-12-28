// OCR layout normalization for the image preview overlay.
//
// The OCR service emits several shapes (box vs points, normalized vs absolute
// coordinates, paragraphs/tables/figures/words), and flattening them into one
// list of comparable regions is pure data work. Extracted from
// FullPreviewOverlay so it can be tested without a DOM.

import { clamp } from '../../../utils/previewZoomMath';

export type OcrCoordinateSpace = 'normalized' | 'absolute' | string;

export type OcrNormalizedBox = {
    left: number;
    top: number;
    right: number;
    bottom: number;
};

export type OcrRegionKind = 'paragraph' | 'table' | 'table_cell' | 'figure' | 'word' | 'unknown';

export type OcrRegion = {
    id: string;
    kind: OcrRegionKind;
    text: string;
    box: OcrNormalizedBox;
    raw?: Record<string, unknown>;
    /** Where the text is in the OCR's answer, for the ones whose text can be corrected. */
    at?: string;
};

export interface PreviewOcrMetadata {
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

export const OCR_LONG_PRESS_DELAY_MS = 560;
export const OCR_LONG_PRESS_MOVE_TOLERANCE = 20;

export const regionPriority: Record<OcrRegionKind, number> = {
    word: 0,
    table_cell: 1,
    paragraph: 2,
    table: 3,
    figure: 4,
    unknown: 5,
};

/**
 * Categorical palette for the OCR region overlay. Deliberately NOT themed: these
 * boxes are drawn on top of the scanned page inside the dark-pinned viewer, and
 * a category has to keep the same color whatever the app chrome is doing.
 */
export const regionStyleByKind: Record<OcrRegionKind, { border: string; background: string; text: string }> = {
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
        background: 'rgba(96, 165, 250, 0.12)',
        text: '#dbeafe',
    },
    table: {
        border: 'rgba(52, 211, 153, 0.85)',
        background: 'rgba(52, 211, 153, 0.12)',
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

export const toFiniteNumber = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
};

export const firstMeaningfulValue = (...values: unknown[]) => {
    for (const value of values) {
        if (value == null) continue;
        if (typeof value === 'string' && !value.trim()) continue;
        if (Array.isArray(value) && value.length === 0) continue;
        return value;
    }
    return undefined;
};

export const normalizeRegionBox = (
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

export const normalizePointsToBox = (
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

/**
 * Geometry and bookkeeping fields. The last-resort branch of `extractOcrText`
 * sweeps up every remaining value in a record, so these have to be excluded:
 * otherwise a cell or paragraph the OCR engine found no text in renders its own
 * row/col/box numbers as if they were the recognized text.
 */
const OCR_NON_TEXT_KEYS = new Set([
    'box', 'points', 'bbox', 'polygon', 'quad',
    'row', 'col', 'row_span', 'col_span', 'rowspan', 'colspan',
    'order', 'index', 'id', 'kind', 'type', 'label', 'direction',
    'confidence', 'score', 'angle', 'rotation', 'page', 'width', 'height',
]);

export const extractOcrText = (value: unknown): string => {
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
        return Object.entries(record)
            .filter(([key]) => !OCR_NON_TEXT_KEYS.has(key))
            .map(([, item]) => extractOcrText(item))
            .filter((text) => text.length > 0)
            .join(' ')
            .trim();
    }
    return String(value).trim();
};

export const extractTableText = (table: unknown) => {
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

export const sortOcrItemEntries = (items: unknown[]) => items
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

export const buildOcrRegions = (ocrMetadata: PreviewOcrMetadata | null | undefined): OcrRegion[] => {
    if (!ocrMetadata || !ocrMetadata.layout || typeof ocrMetadata.layout !== 'object') return [];

    const layout = ocrMetadata.layout as Record<string, unknown>;
    const coordinateSpace = ocrMetadata.coordinate_space;
    const imageWidth = toFiniteNumber(ocrMetadata.image_size?.width);
    const imageHeight = toFiniteNumber(ocrMetadata.image_size?.height);
    const regions: OcrRegion[] = [];

    const pushRegion = (kind: OcrRegionKind, id: string, raw: unknown, text: string, box: OcrNormalizedBox | null, at?: string) => {
        if (!box) return;
        regions.push({ kind, id, raw: raw as Record<string, unknown>, text: text.trim(), box, at });
    };
    // The regions are in reading order; a correction names the item by its
    // place in the answer as it is kept.
    const placeIn = (list: string, items: unknown, item: unknown) => `/layout/${list}/${(items as unknown[]).indexOf(item)}`;

    const paragraphs = Array.isArray(layout.paragraphs) ? sortOcrItemEntries(layout.paragraphs) : [];
    paragraphs.forEach((paragraph, index) => {
        if (!paragraph || typeof paragraph !== 'object') return;
        const record = paragraph as Record<string, unknown>;
        const text = extractOcrText(firstMeaningfulValue(record.contents, record.content, record.text, record));
        const box = normalizeRegionBox(record.box, coordinateSpace, imageWidth, imageHeight)
            ?? normalizePointsToBox(record.points, coordinateSpace, imageWidth, imageHeight);
        pushRegion('paragraph', `paragraph-${index}`, record, text, box, placeIn('paragraphs', layout.paragraphs, paragraph));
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
            pushRegion('table_cell', `table-${index}-cell-${cellIndex}`, cellRecord, cellText, cellBox, placeIn(`tables/${(layout.tables as unknown[]).indexOf(table)}/cells`, record.cells, cell));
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

        // The text inside a figure, by its own blocks: most of what is read
        // in a photo is there.
        const inside = Array.isArray(record.paragraphs) ? sortOcrItemEntries(record.paragraphs) : [];
        inside.forEach((paragraph, paragraphIndex) => {
            if (!paragraph || typeof paragraph !== 'object') return;
            const own = paragraph as Record<string, unknown>;
            const ownBox = normalizeRegionBox(own.box, coordinateSpace, imageWidth, imageHeight)
                ?? normalizePointsToBox(own.points, coordinateSpace, imageWidth, imageHeight);
            pushRegion('paragraph', `figure-${index}-paragraph-${paragraphIndex}`, own, extractOcrText(own), ownBox,
                placeIn(`figures/${(layout.figures as unknown[]).indexOf(figure)}/paragraphs`, record.paragraphs, paragraph));
        });
    });

    const words = Array.isArray(layout.words) ? sortOcrItemEntries(layout.words) : [];
    words.forEach((word, index) => {
        if (!word || typeof word !== 'object') return;
        const record = word as Record<string, unknown>;
        const text = extractOcrText(firstMeaningfulValue(record.content, record.text, record.contents, record));
        const box = normalizePointsToBox(record.points, coordinateSpace, imageWidth, imageHeight)
            ?? normalizeRegionBox(record.box, coordinateSpace, imageWidth, imageHeight);
        pushRegion('word', `word-${index}`, record, text, box, placeIn('words', layout.words, word));
    });

    return regions.filter((region) => region.box.right > region.box.left && region.box.bottom > region.box.top);
};

/**
 * The region whose text is corrected when `region` is picked: the block it is
 * a word of, since the picture's text is its blocks; a word no block has is
 * corrected by itself.
 */
export const correctableRegion = (region: OcrRegion, regions: readonly OcrRegion[]): OcrRegion | null => {
    if (region.kind !== 'word') return region.at ? region : null;
    const x = (region.box.left + region.box.right) / 2;
    const y = (region.box.top + region.box.bottom) / 2;
    const area = (box: OcrNormalizedBox) => (box.right - box.left) * (box.bottom - box.top);
    const blocks = regions.filter((block) => block.at && block.kind !== 'word'
        && x >= block.box.left && x <= block.box.right && y >= block.box.top && y <= block.box.bottom);
    return blocks.reduce<OcrRegion>((smallest, block) => (smallest === region || area(block.box) < area(smallest.box) ? block : smallest), region);
};
