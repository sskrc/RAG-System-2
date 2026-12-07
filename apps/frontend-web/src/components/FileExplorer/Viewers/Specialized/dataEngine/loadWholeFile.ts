import { fetchHead } from '../../../../../lib/rangeBuffer';

/** The file is longer than the reader's ceiling. */
export class FileTooLargeError extends Error {
    constructor(readonly maxBytes: number) {
        super('file too large');
        this.name = 'FileTooLargeError';
    }
}

/**
 * The whole file in memory, or `FileTooLargeError` when it is longer than `maxBytes`. The bytes belong to the
 * caller (DuckDB takes them over; a transferred buffer cannot be read again), so a caller that needs them twice
 * fetches twice.
 */
export async function loadWholeFile(url: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
    const head = await fetchHead(url, maxBytes, { signal });
    if (head.truncated) throw new FileTooLargeError(maxBytes);
    return head.bytes;
}
