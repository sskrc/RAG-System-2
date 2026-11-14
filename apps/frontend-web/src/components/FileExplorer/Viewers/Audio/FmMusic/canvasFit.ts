/* A canvas with one pixel per device pixel, kept so at every frame.

   The backing store was set when the canvas's CSS size changed, but the device pixel ratio can change with the size
   staying the same (the window moves to another monitor, a zoom that leaves the layout width alone), while the drawing
   uses the ratio of the moment. The two then disagree: a 2x transform on a 1x store cuts the rows off and draws the dots
   twice as big. So the store is checked against the ratio at each frame, and set again when either differs. Setting the size
   clears the canvas, so the caller draws again when this says it did. */

/** The most pixels per CSS pixel that are made (a 3x phone does not need a store nine times as big). */
const MAX_DPR = 2;

export interface FittedCanvas {
    dpr: number;
    /** The backing store was set again: it is blank. */
    resized: boolean;
}

export interface SizableCanvas {
    width: number;
    height: number;
}

export function fitCanvas(canvas: SizableCanvas, cssWidth: number, cssHeight: number, deviceRatio: number): FittedCanvas {
    const dpr = Math.min(deviceRatio || 1, MAX_DPR);
    const width = Math.round(cssWidth * dpr);
    const height = Math.round(cssHeight * dpr);
    if (canvas.width === width && canvas.height === height) return { dpr, resized: false };
    canvas.width = width;
    canvas.height = height;
    return { dpr, resized: true };
}
