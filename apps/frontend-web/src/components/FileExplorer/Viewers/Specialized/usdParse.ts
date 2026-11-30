import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { USDAParser } from 'three/examples/jsm/loaders/usd/USDAParser.js';
import { USDCParser } from 'three/examples/jsm/loaders/usd/USDCParser.js';

/**
 * The reading half of three's USDLoader.parse, which only the worker runs
 * (usdImport.worker.ts). The USDA parser keys its tree by whole lines of the
 * file (`target[string] || {}`), so a line that is `__proto__` makes the group
 * that follows it write into Object.prototype of whatever realm parses it. In
 * the worker that is the worker's own realm, which is thrown away after the
 * file (usdImport.ts). Nothing the parsers built crosses back as an object of
 * theirs: the page receives the layers by structured clone, which creates own
 * properties and never reads a prototype, and composes the scene itself (SE-46).
 *
 * USDLoader.parse does this reading and the composing in one call, so the
 * reading is repeated here: the same four inputs (crate, zip, text) and the
 * same choice of the root layer. usdParse.test.ts compares the two.
 */

/** A parsed layer, the shape USDComposer.compose takes. */
export interface UsdLayer {
    specsByPath: Record<string, unknown>;
}

export interface UsdDocumentData {
    /** The root layer. */
    data: UsdLayer;
    /** Every layer and image of a .usdz by its name in the archive; empty for a single file. */
    assets: Record<string, UsdLayer | Uint8Array>;
    /** The folder of the root layer inside the archive. */
    basePath: string;
}

const CRATE_HEADER = [0x50, 0x58, 0x52, 0x2d, 0x55, 0x53, 0x44, 0x43]; // PXR-USDC

const isCrateFile = (bytes: Uint8Array): boolean => {
    if (bytes.byteLength < CRATE_HEADER.length) return false;
    return CRATE_HEADER.every((byte, index) => bytes[index] === byte);
};

const extensionOf = (filename: string): string => {
    const lastDot = filename.lastIndexOf('.');
    if (lastDot < 0) return '';
    if (filename.lastIndexOf('/') > lastDot) return '';
    return filename.slice(lastDot + 1).toLowerCase();
};

/** A view of the bytes that is the whole of its ArrayBuffer (the crate parser reads `.buffer`). */
const wholeBuffer = (data: Uint8Array): ArrayBuffer => {
    if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) return data.buffer as ArrayBuffer;
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
};

export function parseUsdData(buffer: ArrayBuffer): UsdDocumentData {
    const usda = new USDAParser();
    const usdc = new USDCParser();
    const textDecoder = new TextDecoder();
    const bytes = new Uint8Array(buffer);

    // USDC (standalone)
    if (isCrateFile(bytes)) {
        return { data: usdc.parseData(wholeBuffer(bytes)), assets: {}, basePath: '' };
    }

    // USDZ
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
        const zip = unzipSync(bytes);
        const assets: UsdDocumentData['assets'] = {};
        for (const filename in zip) {
            const fileBytes = zip[filename];
            const ext = extensionOf(filename);
            if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'jpe' || ext === 'avif') {
                assets[filename] = fileBytes;
            } else if (ext === 'usd' || ext === 'usda' || ext === 'usdc') {
                assets[filename] = isCrateFile(fileBytes)
                    ? usdc.parseData(wholeBuffer(fileBytes))
                    : usda.parseData(textDecoder.decode(fileBytes));
            }
        }

        // The first entry is the root layer (AOUSD core spec 1.0.1, 16.4.1.2).
        const rootName = Object.keys(zip)[0] ?? '';
        const rootExt = extensionOf(rootName);
        const rootIsLayer = rootExt === 'usda' || rootExt === 'usdc' || rootExt === 'usd';
        if (!rootIsLayer) {
            throw new Error('USDLoader: Invalid USDZ package. The first ZIP entry must be a USD layer (.usd/.usda/.usdc).');
        }
        const data = assets[rootName] as UsdLayer | undefined;
        if (!data) throw new Error(`USDLoader: Failed to parse root layer "${rootName}".`);
        const slash = rootName.lastIndexOf('/');
        return { data, assets, basePath: slash >= 0 ? rootName.slice(0, slash) : '' };
    }

    // USDA (standalone)
    return { data: usda.parseData(textDecoder.decode(bytes)), assets: {}, basePath: '' };
}
