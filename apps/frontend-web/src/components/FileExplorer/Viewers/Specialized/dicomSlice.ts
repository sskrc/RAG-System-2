import { Index } from 'dwv';
import type { App } from 'dwv';

/**
 * Which dimension of a DICOM's image its slices are along, given the one DWV scrolls through
 * (`scrolled`) and the size of each: the first past the plane (2 and up) that has more than one,
 * the scrolled one first. A file is one image, or the frames of a multi-frame one, which DWV puts
 * in the fourth dimension (`[x, y, 1, frames]`), not the third it scrolls through; its own scroll
 * tool moves through them along that one too (chat-view-file-as-image-remaining-2026-12-01.md R1).
 */
export const sliceDimension = (scrolled: number, sizes: readonly number[]): number | undefined =>
    [scrolled, ...sizes.keys()].find((dimension) => dimension >= 2 && (sizes[dimension] ?? 1) > 1);

/** Shows slice `slice` (from 1; past the last, the last) of what `app` loaded. */
export const showSlice = (app: App, slice: number) => {
    const controller = app.getActiveLayerGroup()?.getActiveViewLayer()?.getViewController();
    if (!controller?.canScroll()) return;
    const size = controller.getImageSize();
    const values = controller.getCurrentIndex().getValues();
    const sizes = values.map((_, dimension) => size.get(dimension) ?? 1);
    const dimension = sliceDimension(controller.getScrollDimIndex(), sizes);
    if (dimension === undefined) return;
    values[dimension] = Math.min(Math.max(Math.round(slice), 1), sizes[dimension]) - 1;
    controller.setCurrentIndex(new Index(values));
};
