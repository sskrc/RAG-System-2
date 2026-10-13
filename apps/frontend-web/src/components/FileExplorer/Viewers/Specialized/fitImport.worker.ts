/**
 * Reads a FIT file with fit-file-parser, off the page (fitParse.ts says why).
 *
 * The page starts one of these per file and ends it as soon as the answer is
 * back, so whatever a file wrote into the worker's built-in prototypes dies
 * with it and never reaches the next file. The script is served from the
 * app's own origin, so the page's `script-src 'self'` and `worker-src 'self'`
 * allow it as it is.
 */
import { parseFitData } from './fitParse';
import type { FitImportRequest, FitImportResponse } from './fitImport';

self.onmessage = async (event: MessageEvent<FitImportRequest>) => {
    const { id, buffer } = event.data;
    let response: FitImportResponse;
    try {
        response = { id, data: await parseFitData(buffer) };
    } catch (error) {
        response = { id, error: error instanceof Error ? error.message : String(error) };
    }
    self.postMessage(response);
};
