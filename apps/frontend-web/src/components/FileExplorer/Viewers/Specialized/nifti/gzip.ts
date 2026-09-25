import { Gunzip } from 'fflate';

// `.nii.gz` inflation: streamed in slices with a yield between them so a large
// volume does not freeze the tab, and capped so a gzip bomb (or a 4D series
// far bigger than a browser tab can hold) stops early instead of eating memory.

export const isGzip = (bytes: Uint8Array): boolean =>
    bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

/** Default ceiling for the inflated size. */
export const MAX_INFLATED_BYTES = 1024 * 1024 * 1024;

export class InflateTooLargeError extends Error {
    constructor(readonly limit: number) {
        super('TOO_LARGE');
    }
}

export class AbortedError extends Error {
    constructor() { super('ABORTED'); }
}

interface InflateOptions {
    limit?: number;
    /** Input slice fed per step. */
    chunk?: number;
    isCancelled?: () => boolean;
    onProgress?: (inflated: number) => void;
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export async function gunzipCapped(input: Uint8Array, opts: InflateOptions = {}): Promise<Uint8Array> {
    const limit = opts.limit ?? MAX_INFLATED_BYTES;
    const step = opts.chunk ?? 1 << 18;
    // ISIZE (last 4 bytes) is the size mod 2^32 of the LAST member: a good
    // first guess for the allocation, never trusted as a bound.
    const n = input.byteLength;
    const isize = n >= 18 ? (input[n - 4] | (input[n - 3] << 8) | (input[n - 2] << 16) | (input[n - 1] << 24)) >>> 0 : 0;
    let cap = Math.min(limit, Math.max(isize, n * 2, 1 << 16));
    let out = new Uint8Array(cap);
    let len = 0;
    let tooLarge = false;

    const g = new Gunzip((data) => {
        if (tooLarge) return;
        if (len + data.length > limit) { tooLarge = true; return; }
        if (len + data.length > cap) {
            cap = Math.min(limit, Math.max(cap * 2, len + data.length));
            const next = new Uint8Array(cap);
            next.set(out.subarray(0, len));
            out = next;
        }
        out.set(data, len);
        len += data.length;
    });

    for (let off = 0; off < n; off += step) {
        const end = Math.min(n, off + step);
        g.push(input.subarray(off, end), end >= n);
        if (tooLarge) throw new InflateTooLargeError(limit);
        opts.onProgress?.(len);
        if (end < n) {
            await tick();
            if (opts.isCancelled?.()) throw new AbortedError();
        }
    }
    return len === out.byteLength ? out : out.subarray(0, len);
}
