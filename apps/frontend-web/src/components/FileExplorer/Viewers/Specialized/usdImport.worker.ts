/**
 * Reads a USD file with three's USD parsers, off the page (usdParse.ts says why).
 *
 * The page starts one of these per file and ends it as soon as the answer is
 * back, so whatever a file wrote into the worker's built-in prototypes dies
 * with it and never reaches the next file. The script is served from the
 * app's own origin, so the page's `script-src 'self'` and `worker-src 'self'`
 * allow it as it is.
 */
import { parseUsdData } from './usdParse';
import type { UsdImportRequest, UsdImportResponse } from './usdImport';

self.onmessage = (event: MessageEvent<UsdImportRequest>) => {
    const { id, buffer } = event.data;
    let response: UsdImportResponse;
    try {
        response = { id, data: parseUsdData(buffer) };
    } catch (error) {
        response = { id, error: error instanceof Error ? error.message : String(error) };
    }
    self.postMessage(response);
};
