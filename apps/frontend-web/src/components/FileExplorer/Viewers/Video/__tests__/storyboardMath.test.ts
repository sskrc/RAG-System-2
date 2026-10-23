import { describe, expect, it } from 'vitest';
import type { StoryboardLayout } from '../../../../../types/api.generated';
import { parseStoryboardLayout, previewLeft, seekFraction, storyboardCell } from '../storyboardMath';

const layout: StoryboardLayout = {
    content_version: 1,
    interval_ms: 10_000,
    count: 60,
    columns: 10,
    frame_width: 160,
    frame_height: 90,
};

describe('parseStoryboardLayout', () => {
    it('takes a layout with frames and nothing else', () => {
        expect(parseStoryboardLayout({ ...layout, extra: 'x' })).toEqual(layout);
        expect(parseStoryboardLayout({ ...layout, count: 0 })).toBeNull();
        expect(parseStoryboardLayout({ ...layout, columns: '10' })).toBeNull();
        expect(parseStoryboardLayout({ ...layout, interval_ms: -1 })).toBeNull();
        expect(parseStoryboardLayout(null)).toBeNull();
        expect(parseStoryboardLayout('layout')).toBeNull();
    });
});

describe('seekFraction', () => {
    it('reads the pointer along the bar, held to its ends', () => {
        expect(seekFraction(150, { left: 100, width: 200 })).toBe(0.25);
        expect(seekFraction(50, { left: 100, width: 200 })).toBe(0);
        expect(seekFraction(400, { left: 100, width: 200 })).toBe(1);
        expect(seekFraction(150, { left: 100, width: 0 })).toBe(0);
    });
});

describe('storyboardCell', () => {
    it('takes the last grid moment at or before the time', () => {
        expect(storyboardCell(layout, 0)).toEqual({ index: 0, x: 0, y: 0, width: 160, height: 90 });
        expect(storyboardCell(layout, 9.99)?.index).toBe(0);
        expect(storyboardCell(layout, 10)?.index).toBe(1);
        expect(storyboardCell(layout, 125)).toEqual({ index: 12, x: 320, y: 90, width: 160, height: 90 });
    });

    it('stays within the frames at the end and before the start', () => {
        expect(storyboardCell(layout, 10_000)?.index).toBe(59);
        expect(storyboardCell({ ...layout, count: 24 }, 599)?.index).toBe(23);
        expect(storyboardCell(layout, -3)?.index).toBe(0);
    });

    it('has nothing for an unknown time or an empty storyboard', () => {
        expect(storyboardCell(layout, Number.NaN)).toBeNull();
        expect(storyboardCell({ ...layout, count: 0 }, 5)).toBeNull();
    });
});

describe('previewLeft', () => {
    it('centres on the pointer and stays inside the bar', () => {
        expect(previewLeft(0.5, 1000, 160)).toBe(420);
        expect(previewLeft(0, 1000, 160)).toBe(0);
        expect(previewLeft(1, 1000, 160)).toBe(840);
        expect(previewLeft(0.5, 100, 160), 'a bar narrower than the popover').toBe(0);
    });
});
