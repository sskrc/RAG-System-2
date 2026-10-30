import type { Group } from 'three';
import UsdImportWorker from './usdImport.worker?worker';
import type { UsdDocumentData } from './usdParse';

/**
 * A USD, USDA, USDC or USDZ file is read in a worker that lives for that one
 * file (usdParse.ts says why). The page gets the parsed layers back by
 * structured clone, ends the worker before it looks at them, and composes the
 * scene itself, so nothing the parsers wrote into their own realm outlives the
 * file (SE-46).
 */

export type { UsdDocumentData } from './usdParse';

export interface UsdImportRequest {
    id: number;
    buffer: ArrayBuffer;
}

export type UsdImportResponse = { id: number; data: UsdDocumentData } | { id: number; error: string };

/** The layers of a USD file. `buffer` is handed to the worker (detached here). */
export function readUsd(buffer: ArrayBuffer): Promise<UsdDocumentData> {
    return new Promise((resolve, reject) => {
        const worker = new UsdImportWorker();
        const done = (settle: () => void) => {
            worker.terminate();
            settle();
        };
        worker.onmessage = (event: MessageEvent<UsdImportResponse>) => {
            const response = event.data;
            done(() => {
                if ('error' in response) reject(new Error(response.error));
                else resolve(response.data);
            });
        };
        // The worker itself failed (its script, or out of memory).
        worker.onerror = (event) => {
            event.preventDefault();
            done(() => reject(new Error(event.message || 'The USD importer stopped.')));
        };
        worker.onmessageerror = () => {
            done(() => reject(new Error('The USD importer sent back data the page could not read.')));
        };
        worker.postMessage({ id: 0, buffer } satisfies UsdImportRequest, [buffer]);
    });
}

/**
 * The scene of a parsed USD file. The composer gets no LoadingManager: for a
 * texture that is not inside the package it asks the manager to resolve the
 * bare file name and fetches whatever URL comes back, and the manager USDLoader
 * hands it is the global DefaultLoadingManager, whose URL modifier any other
 * viewer or library may have set. A texture the package does not hold is left
 * out, the same as a name nothing resolves (usdComposeExternal.test.ts, SE-46).
 *
 * When three is upgraded, read USDComposer again (this is one of three places
 * that follow its internals, with usdParse.ts and the FBX name check in
 * fbxReservedNames.ts): a new way for the composer to reach a URL has to be
 * closed here, and a changed layer shape has to be followed in usdParse.ts.
 */
export async function composeUsd(document: UsdDocumentData): Promise<Group> {
    const { USDComposer } = await import('three/examples/jsm/loaders/usd/USDComposer.js');
    // The composer looks an image up by the name the file gives it: a table
    // with no prototype answers only for the archive's own entries.
    const assets = Object.assign(Object.create(null) as UsdDocumentData['assets'], document.assets);
    return new USDComposer(null).compose(document.data, assets, {}, document.basePath);
}

/** The scene of a USD file. `buffer` is handed to the worker (detached here). */
export async function importUsd(buffer: ArrayBuffer): Promise<Group> {
    return composeUsd(await readUsd(buffer));
}
