/*
 * Flattening an XCF with the layer visibility the UI chose.
 *
 * xcfreader's `createImage(image, indices)` keeps only the layers at
 * `indices`, but each layer's `makeImage` then checks the file's own VISIBLE
 * flag again and draws nothing when it is off. A layer saved hidden and
 * switched on with the eye in the layer panel stayed blank (PA-267). For the
 * duration of the call, the flag of every requested layer reads as visible;
 * the parser's layers are left as they were afterwards.
 */
import { XCFDataImage, type XCFParser } from '@theprogrammingiantpanda/xcfreader/browser';

type Layer = XCFParser['layers'][number];

/** RGBA pixels (width x height x 4) of the layers at `indices` composited. */
export const renderXcfLayers = (parser: XCFParser, indices: number[]): Uint8ClampedArray<ArrayBuffer> => {
    const forced: Layer[] = [];
    for (const index of indices) {
        const layer = parser.layers[index];
        if (layer && !layer.isVisible) {
            // An own property shadows the prototype getter; deleting it
            // brings the file's value back.
            Object.defineProperty(layer, 'isVisible', { value: true, configurable: true });
            forced.push(layer);
        }
    }
    try {
        const image = new XCFDataImage(parser.width, parser.height);
        parser.createImage(image, indices);
        return new Uint8ClampedArray(image.getPixelData());
    } finally {
        for (const layer of forced) delete (layer as { isVisible?: boolean }).isVisible;
    }
};
