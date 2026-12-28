import { describe, expect, it } from 'vitest';
import {
    buildOcrRegions,
    correctableRegion,
    extractOcrText,
    extractTableText,
    firstMeaningfulValue,
    normalizePointsToBox,
    normalizeRegionBox,
    sortOcrItemEntries,
    toFiniteNumber,
} from '../ocrRegions';

describe('toFiniteNumber', () => {
    it('accepts numbers and numeric strings', () => {
        expect(toFiniteNumber(3)).toBe(3);
        expect(toFiniteNumber(' 2.5 ')).toBe(2.5);
        expect(toFiniteNumber(0)).toBe(0);
    });

    it('rejects everything else', () => {
        expect(toFiniteNumber(NaN)).toBeNull();
        expect(toFiniteNumber(Infinity)).toBeNull();
        expect(toFiniteNumber('')).toBeNull();
        expect(toFiniteNumber('abc')).toBeNull();
        expect(toFiniteNumber(null)).toBeNull();
    });
});

describe('firstMeaningfulValue', () => {
    it('skips null, blank strings and empty arrays', () => {
        expect(firstMeaningfulValue(null, '  ', [], 'hit', 'miss')).toBe('hit');
        expect(firstMeaningfulValue(0)).toBe(0);
        expect(firstMeaningfulValue(false)).toBe(false);
        expect(firstMeaningfulValue(null, undefined)).toBeUndefined();
    });
});

describe('normalizeRegionBox', () => {
    it('passes normalized coordinates through', () => {
        expect(normalizeRegionBox([0.1, 0.2, 0.3, 0.4], 'normalized'))
            .toEqual({ left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 });
    });

    it('divides absolute coordinates by the image size', () => {
        expect(normalizeRegionBox([100, 50, 300, 150], 'absolute', 1000, 500))
            .toEqual({ left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 });
    });

    it('infers absolute coordinates when the space is unset and values exceed 1.5', () => {
        expect(normalizeRegionBox([100, 50, 300, 150], undefined, 1000, 500))
            .toEqual({ left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 });
        // Small values with no declared space stay normalized.
        expect(normalizeRegionBox([0.1, 0.1, 0.3, 0.3], undefined, 1000, 500))
            .toEqual({ left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 });
    });

    it('clamps out-of-range results into the unit square', () => {
        expect(normalizeRegionBox([-0.5, -0.5, 1.4, 1.4], 'normalized'))
            .toEqual({ left: 0, top: 0, right: 1, bottom: 1 });
    });

    it('rejects malformed boxes', () => {
        expect(normalizeRegionBox([1, 2, 3], 'normalized')).toBeNull();
        expect(normalizeRegionBox(['a', 2, 3, 4], 'normalized')).toBeNull();
        expect(normalizeRegionBox(null, 'normalized')).toBeNull();
    });
});

describe('normalizePointsToBox', () => {
    it('takes the bounding box of a polygon', () => {
        expect(normalizePointsToBox(
            [[0.2, 0.3], [0.8, 0.25], [0.75, 0.6], [0.15, 0.65]],
            'normalized'
        )).toEqual({ left: 0.15, top: 0.25, right: 0.8, bottom: 0.65 });
    });

    it('ignores malformed points and returns null when nothing survives', () => {
        expect(normalizePointsToBox([[0.1, 0.1], 'x', [0.4]], 'normalized'))
            .toEqual({ left: 0.1, top: 0.1, right: 0.1, bottom: 0.1 });
        expect(normalizePointsToBox([], 'normalized')).toBeNull();
        expect(normalizePointsToBox(['x'], 'normalized')).toBeNull();
    });
});

describe('extractOcrText', () => {
    it('reads the preferred keys in order', () => {
        expect(extractOcrText({ contents: 'a', content: 'b', text: 'c' })).toBe('a');
        expect(extractOcrText({ content: 'b', text: 'c' })).toBe('b');
    });

    it('joins arrays and nested structures', () => {
        expect(extractOcrText(['a', '', 'b'])).toBe('a b');
        expect(extractOcrText({ paragraphs: [{ text: 'x' }, { text: 'y' }] })).toBe('x y');
    });

    it('handles scalars and empties', () => {
        expect(extractOcrText(42)).toBe('42');
        expect(extractOcrText(null)).toBe('');
        expect(extractOcrText('  padded  ')).toBe('padded');
    });

    it('does not mistake geometry fields for recognized text', () => {
        // The last-resort branch sweeps up remaining values; a textless cell
        // used to come back as its own row/col numbers.
        expect(extractOcrText({ row: 0, col: 0, box: [0, 0, 1, 1], text: '' })).toBe('');
        expect(extractOcrText({ row: 3, col: 2, note: 'kept' })).toBe('kept');
    });
});

describe('extractTableText', () => {
    it('lays rows out in order with pipe-separated cells', () => {
        expect(extractTableText({
            cells: [
                { row: 1, col: 1, text: 'b1' },
                { row: 0, col: 1, text: 'a2' },
                { row: 0, col: 0, text: 'a1' },
                { row: 1, col: 0, text: 'b0' },
            ],
        })).toBe('a1 | a2\nb0 | b1');
    });

    it('drops cells with no coordinates or no text', () => {
        expect(extractTableText({ cells: [{ row: 0, text: 'x' }, { row: 0, col: 0, text: '' }] })).toBe('');
        expect(extractTableText(null)).toBe('');
    });
});

describe('sortOcrItemEntries', () => {
    it('honours an explicit order first', () => {
        const items = [{ order: 2, box: [0, 0, 1, 1] }, { order: 1, box: [0, 0.9, 1, 1] }];
        expect(sortOcrItemEntries(items)).toEqual([items[1], items[0]]);
    });

    it('falls back to reading order (top, then left)', () => {
        const bottom = { box: [0.1, 0.8, 0.2, 0.9] };
        const topRight = { box: [0.8, 0.1, 0.9, 0.2] };
        const topLeft = { box: [0.1, 0.1, 0.2, 0.2] };
        expect(sortOcrItemEntries([bottom, topRight, topLeft]))
            .toEqual([topLeft, topRight, bottom]);
    });

    it('is stable for items it cannot place', () => {
        const a = { id: 'a' };
        const b = { id: 'b' };
        expect(sortOcrItemEntries([a, b])).toEqual([a, b]);
    });
});

describe('buildOcrRegions', () => {
    it('returns nothing without a layout', () => {
        expect(buildOcrRegions(null)).toEqual([]);
        expect(buildOcrRegions({})).toEqual([]);
        expect(buildOcrRegions({ layout: 'nope' })).toEqual([]);
    });

    it('flattens paragraphs, tables (with their cells), figures and words', () => {
        const regions = buildOcrRegions({
            coordinate_space: 'normalized',
            layout: {
                paragraphs: [{ box: [0.1, 0.1, 0.5, 0.2], text: 'hello' }],
                tables: [{
                    box: [0.1, 0.3, 0.9, 0.6],
                    cells: [{ row: 0, col: 0, box: [0.1, 0.3, 0.4, 0.4], text: 'c' }],
                }],
                figures: [{ box: [0.1, 0.7, 0.4, 0.8], text: 'fig' }],
                words: [{ points: [[0.6, 0.7], [0.7, 0.8]], content: 'w' }],
            },
        });

        expect(regions.map((r) => r.kind))
            .toEqual(['paragraph', 'table', 'table_cell', 'figure', 'word']);
        expect(regions[0]).toMatchObject({ id: 'paragraph-0', text: 'hello' });
        expect(regions[2].id).toBe('table-0-cell-0');
        expect(regions[4].box).toEqual({ left: 0.6, top: 0.7, right: 0.7, bottom: 0.8 });
    });

    it('drops degenerate boxes that would render as a zero-area overlay', () => {
        const regions = buildOcrRegions({
            coordinate_space: 'normalized',
            layout: { paragraphs: [{ box: [0.5, 0.5, 0.5, 0.5], text: 'nothing' }] },
        });
        expect(regions).toEqual([]);
    });

    it('scales absolute layout coordinates by image_size', () => {
        const [region] = buildOcrRegions({
            coordinate_space: 'absolute',
            image_size: { width: 1000, height: 500 },
            layout: { paragraphs: [{ box: [100, 50, 300, 150], text: 'x' }] },
        });
        expect(region.box).toEqual({ left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 });
    });
});

describe('correctableRegion', () => {
    const metadata = {
        coordinate_space: 'normalized',
        layout: {
            // Kept in another order than they are read in.
            paragraphs: [
                { box: [0, 0.5, 1, 0.6], contents: '下', order: 1 },
                { box: [0, 0, 1, 0.1], contents: '上の段', order: 0 },
            ],
            figures: [{ box: [0, 0.7, 1, 1], order: 2, paragraphs: [{ box: [0.1, 0.8, 0.5, 0.9], contents: '図の字' }] }],
            words: [
                { content: '上の', points: [[0.1, 0.02], [0.3, 0.02], [0.3, 0.08], [0.1, 0.08]] },
                { content: '図', points: [[0.12, 0.82], [0.2, 0.82], [0.2, 0.88], [0.12, 0.88]] },
                { content: '離れた字', points: [[0.1, 0.3], [0.2, 0.3], [0.2, 0.35], [0.1, 0.35]] },
            ],
        },
    };
    const regions = buildOcrRegions(metadata);
    const target = (text: string) => {
        const region = regions.find((candidate) => candidate.text === text && candidate.kind !== 'figure')!;
        return correctableRegion(region, regions);
    };

    it('names the place in the answer as it is kept, not in reading order', () => {
        expect(target('上の段')?.at).toBe('/layout/paragraphs/1');
        expect(target('下')?.at).toBe('/layout/paragraphs/0');
    });

    it('corrects the block a word is in, and a word of no block by itself', () => {
        expect(target('上の')?.at).toBe('/layout/paragraphs/1');
        expect(target('図')?.at).toBe('/layout/figures/0/paragraphs/0');
        expect(target('離れた字')?.at).toBe('/layout/words/2');
    });

    it('has none for a whole figure', () => {
        expect(correctableRegion(regions.find((region) => region.kind === 'figure')!, regions)).toBeNull();
    });
});
