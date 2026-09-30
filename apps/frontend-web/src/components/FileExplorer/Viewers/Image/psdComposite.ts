/*
 * PSD layer tree and compositing for PsdPreview.
 *
 * Clipping (PA-221): a clipping layer is clipped to the nearest non-clipping
 * layer BELOW it. ag-psd lists `children` bottom to top; the tree used to be
 * built top-down with the last non-clipping layer seen as the target, which
 * is the one ABOVE - the topmost clipping layers found no target and were
 * dropped, the rest landed on the wrong layer. The clip itself was then drawn
 * `source-atop` onto the whole composite, so it painted over every opaque
 * pixel below as well, not just its base. Now the base and its clipping
 * layers are composed on a canvas of their own, and that is drawn over the
 * layers below with the base's opacity (as Photoshop applies it to the group).
 *
 * Blend modes are not applied (every layer is drawn "normal"), as before.
 */
import type { Layer } from 'ag-psd';

export interface PsdLayerNode extends Layer {
    id: number;
    children?: PsdLayerNode[];
    isForceVisible?: boolean;
    isRadio?: boolean;
    /** Clipping layers resting on this one, bottom to top. */
    clippingLayers?: PsdLayerNode[];
    parent?: PsdLayerNode;
}

/**
 * The layer tree in ag-psd's order (bottom to top), with every clipping layer
 * moved into `clippingLayers` of its base. A clipping layer with no base
 * below it in its group is shown as an ordinary layer.
 */
export const buildPsdLayerTree = (
    layers: Layer[],
    nextId: () => number,
    parent?: PsdLayerNode,
): PsdLayerNode[] => {
    const result: PsdLayerNode[] = [];
    let base: PsdLayerNode | null = null;
    for (const layer of layers) {
        const name = layer.name || '';
        const node: PsdLayerNode = {
            ...layer,
            id: nextId(),
            parent,
            children: undefined,
            isForceVisible: name.startsWith('!'),
            isRadio: name.startsWith('*'),
            clippingLayers: [],
        };
        if (layer.children) node.children = buildPsdLayerTree(layer.children, nextId, node);
        if (layer.clipping && base) {
            base.clippingLayers!.push(node);
        } else {
            base = node;
            result.push(node);
        }
    }
    return result;
};

export interface ComposeOptions {
    width: number;
    height: number;
    /**
     * A reusable document-sized canvas for a clipping group at nesting depth
     * `depth` (a base inside a group that is itself a base needs its own).
     */
    groupCanvas: (depth: number) => HTMLCanvasElement;
}

/** Draws the visible `nodes` (bottom to top) onto `ctx`. */
export const composePsd = (ctx: CanvasRenderingContext2D, nodes: PsdLayerNode[], options: ComposeOptions) => {
    const { width, height, groupCanvas } = options;

    const drawOwn = (target: CanvasRenderingContext2D, node: PsdLayerNode, alpha: number, depth: number) => {
        if (node.canvas) {
            target.save();
            target.globalAlpha = alpha;
            target.drawImage(node.canvas, node.left || 0, node.top || 0);
            target.restore();
        }
        if (node.children) drawNodes(target, node.children, depth);
    };

    const drawNode = (target: CanvasRenderingContext2D, node: PsdLayerNode, depth: number) => {
        if (node.hidden) return;
        const clips = (node.clippingLayers ?? []).filter(clip => !clip.hidden && clip.canvas);
        if (clips.length === 0) {
            drawOwn(target, node, node.opacity ?? 1, depth);
            return;
        }
        const group = groupCanvas(depth);
        const gctx = group.getContext('2d');
        if (!gctx) return;
        gctx.save();
        gctx.clearRect(0, 0, width, height);
        gctx.globalCompositeOperation = 'source-over';
        gctx.globalAlpha = 1;
        drawOwn(gctx, node, 1, depth + 1);
        // Only where the base has pixels: the clip cannot reach the layers
        // below, because they are not on this canvas.
        gctx.globalCompositeOperation = 'source-atop';
        for (const clip of clips) {
            gctx.globalAlpha = clip.opacity ?? 1;
            gctx.drawImage(clip.canvas!, clip.left || 0, clip.top || 0);
        }
        gctx.restore();

        target.save();
        target.globalAlpha = node.opacity ?? 1;
        target.drawImage(group, 0, 0);
        target.restore();
    };

    const drawNodes = (target: CanvasRenderingContext2D, list: PsdLayerNode[], depth: number) => {
        for (const node of list) drawNode(target, node, depth);
    };

    drawNodes(ctx, nodes, 0);
};
