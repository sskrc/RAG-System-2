import FitImportWorker from './fitImport.worker?worker';
import type { FitDocumentData } from './fitParse';

/**
 * A FIT file is parsed in a worker that lives for that one file
 * (fitImport.worker.ts and fitParse.ts say why). The page gets the track and
 * the sessions back by structured clone, and ends the worker before it looks
 * at them, so nothing the parser wrote into its own realm outlives the file.
 */

export type { FitDocumentData, FitTrackPoint } from './fitParse';

export interface FitImportRequest {
    id: number;
    buffer: ArrayBuffer;
}

export type FitImportResponse = { id: number; data: FitDocumentData } | { id: number; error: string };

/** The data of a FIT file. `buffer` is handed to the worker (detached here). */
export function importFit(buffer: ArrayBuffer): Promise<FitDocumentData> {
    return new Promise((resolve, reject) => {
        const worker = new FitImportWorker();
        const done = (settle: () => void) => {
            worker.terminate();
            settle();
        };
        worker.onmessage = (event: MessageEvent<FitImportResponse>) => {
            const response = event.data;
            done(() => {
                if ('error' in response) reject(new Error(response.error));
                else resolve(response.data);
            });
        };
        // The worker itself failed (its script, or out of memory).
        worker.onerror = (event) => {
            event.preventDefault();
            done(() => reject(new Error(event.message || 'The FIT importer stopped.')));
        };
        worker.onmessageerror = () => {
            done(() => reject(new Error('The FIT importer sent back data the page could not read.')));
        };
        try {
            worker.postMessage({ id: 0, buffer } satisfies FitImportRequest, [buffer]);
        } catch (error) {
            // A buffer that is already detached (or cannot be transferred):
            // the worker exists, and nothing else would end it.
            done(() => reject(error instanceof Error ? error : new Error(String(error))));
        }
    });
}
