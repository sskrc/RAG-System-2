import type { StoryboardLayout } from '../../../../types/api.generated';

const LAYOUT_FIELDS = ['content_version', 'interval_ms', 'count', 'columns', 'frame_width', 'frame_height'] as const;

/** The server's answer as a layout, or null when it is not one with frames. */
export const parseStoryboardLayout = (value: unknown): StoryboardLayout | null => {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    if (!LAYOUT_FIELDS.every((field) => Number.isFinite(record[field]) && (record[field] as number) >= 0)) return null;
    const layout = Object.fromEntries(LAYOUT_FIELDS.map((field) => [field, record[field]])) as StoryboardLayout;
    return layout.count > 0 && layout.columns > 0 && layout.interval_ms > 0 ? layout : null;
};

/**
 * Where the pointer is along the seek bar, from 0 to 1. The bar is a native
 * range input, so this reads its box: the thumb's inset at the two ends is a
 * few pixels and is not worth reading the browser's thumb size for.
 */
export const seekFraction = (clientX: number, bar: { left: number; width: number }): number => {
    if (!(bar.width > 0)) return 0;
    return Math.min(1, Math.max(0, (clientX - bar.left) / bar.width));
};

/** The frame of the storyboard shown for `seconds`, and where it is in the picture. */
export interface StoryboardCell {
    index: number;
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * The frame the storyboard has for `seconds`: the last grid moment at or
 * before it (`k × interval`), never past the frames the picture holds.
 */
export const storyboardCell = (layout: StoryboardLayout, seconds: number): StoryboardCell | null => {
    if (layout.count <= 0 || layout.columns <= 0 || layout.interval_ms <= 0 || !Number.isFinite(seconds)) return null;
    const index = Math.min(layout.count - 1, Math.max(0, Math.floor((seconds * 1000) / layout.interval_ms)));
    return {
        index,
        x: (index % layout.columns) * layout.frame_width,
        y: Math.floor(index / layout.columns) * layout.frame_height,
        width: layout.frame_width,
        height: layout.frame_height,
    };
};

/**
 * The popover's left edge over the bar: centred on the pointer, kept inside
 * the bar so it is not cut off at either end.
 */
export const previewLeft = (fraction: number, barWidth: number, popoverWidth: number): number => {
    const centred = fraction * barWidth - popoverWidth / 2;
    return Math.max(0, Math.min(Math.max(0, barWidth - popoverWidth), centred));
};
