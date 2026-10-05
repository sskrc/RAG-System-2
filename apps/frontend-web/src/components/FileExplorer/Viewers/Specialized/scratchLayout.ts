// How big the Scratch editor has to be, and how far to shrink it into a box
// smaller than that (ScratchPreview, editor.html).

/** The editor's minimum width with the large stage, until editor.html reports the stage it has. */
export const EDITOR_LAYOUT_WIDTH = 1024;
/** The height scratch-gui still lays out without clipping (editor.html's min-height). */
export const EDITOR_LAYOUT_HEIGHT = 480;

/** The scale that fits an editor needing `minWidth` x EDITOR_LAYOUT_HEIGHT into `box`; never enlarges. */
export function editorScale(box: { width: number; height: number }, minWidth: number): number {
    if (box.width <= 0 || box.height <= 0) return 1;
    return Math.min(1, box.width / minWidth, box.height / EDITOR_LAYOUT_HEIGHT);
}
