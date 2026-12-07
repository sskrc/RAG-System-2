import { fetchHead } from '../../../../../lib/rangeBuffer';

/** The file is longer than the reader's ceiling. */
export class TooLargeError extends Error {
    constructor(readonly maxBytes: number) {
        super('file too large');
        this.name = 'TooLargeError';
    }
}

/** The whole file, or `TooLargeError` when it is longer than `maxBytes` (nothing past the ceiling is kept). */
export async function loadBytes(url: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
    const head = await fetchHead(url, maxBytes, { signal });
    if (head.truncated) throw new TooLargeError(maxBytes);
    return head.bytes;
}
