import { Gunzip } from 'fflate';
import { apiFetch } from '../../../../../lib/api';
import { AbortedError, InflateTooLargeError, MAX_INFLATED_BYTES, gunzipCapped, isGzip } from './gzip';
import { niftiByteLength } from './niftiParser';

// Reading a .nii / .nii.gz for the viewer, as a stream (PA-211).
//
// The preview used to `res.arrayBuffer()` the whole file and then inflate it,
// so a multi-GB series sat in the tab twice (compressed and inflated) before
// the voxel limit said no. Here the body is read chunk by chunk (and inflated
// on the way for .gz); once the header is in, it says how many bytes the
// volume needs, so an oversized volume is refused after its first chunk and
// reading stops at the end of the voxel data. The inflated size is capped too.

class ByteSink {
    private buf = new Uint8Array(1 << 16);
    length = 0;

    reserve(size: number) {
        if (size <= this.buf.length) return;
        const next = new Uint8Array(size);
        next.set(this.buf.subarray(0, this.length));
        this.buf = next;
    }

    push(data: Uint8Array) {
        if (this.length + data.length > this.buf.length) this.reserve(Math.max(this.buf.length * 2, this.length + data.length));
        this.buf.set(data, this.length);
        this.length += data.length;
    }

    view(): Uint8Array {
        return this.buf.subarray(0, this.length);
    }
}

export interface FetchNiftiOptions {
    signal?: AbortSignal;
    isCancelled?: () => boolean;
    /** Bytes inflated so far, for a .nii.gz. */
    onInflate?: (bytes: number) => void;
    /** Ceiling on the (inflated) bytes held. */
    limit?: number;
}

export async function fetchNiftiBytes(url: string, opts: FetchNiftiOptions = {}): Promise<Uint8Array> {
    const limit = opts.limit ?? MAX_INFLATED_BYTES;
    const res = await apiFetch(url, { signal: opts.signal });
    if (!res.body) {
        const all = new Uint8Array(await res.arrayBuffer());
        return isGzip(all) ? gunzipCapped(all, { limit, isCancelled: opts.isCancelled, onProgress: opts.onInflate }) : all;
    }

    const reader = res.body.getReader();
    const out = new ByteSink();
    let tooLarge = false;
    const accept = (data: Uint8Array) => {
        if (tooLarge) return;
        if (out.length + data.length > limit) { tooLarge = true; return; }
        out.push(data);
    };
    let gunzip: Gunzip | null = null;
    let lead: Uint8Array | null = new Uint8Array(0);
    let needed: number | null = null;
    let finished = false;

    try {
        while (needed === null || out.length < needed) {
            const { done, value } = await reader.read();
            if (opts.isCancelled?.()) throw new AbortedError();
            if (done) {
                finished = true;
                if (lead) accept(lead); // shorter than a gzip magic: raw
                gunzip?.push(new Uint8Array(0), true);
                break;
            }
            let chunk: Uint8Array = value;
            if (lead) {
                // Two bytes tell gzip from a raw .nii.
                const joined: Uint8Array = new Uint8Array(lead.length + chunk.length);
                joined.set(lead);
                joined.set(chunk, lead.length);
                if (joined.length < 2) { lead = joined; continue; }
                lead = null;
                chunk = joined;
                if (isGzip(chunk)) gunzip = new Gunzip(accept);
            }
            if (gunzip) gunzip.push(chunk, false);
            else accept(chunk);
            if (tooLarge) throw new InflateTooLargeError(limit);
            if (gunzip) opts.onInflate?.(out.length);
            if (needed === null) {
                needed = niftiByteLength(out.view());
                if (needed !== null) {
                    if (needed > limit) throw new InflateTooLargeError(limit);
                    out.reserve(needed);
                }
            }
        }
    } finally {
        if (!finished) void reader.cancel().catch(() => {});
    }
    if (tooLarge) throw new InflateTooLargeError(limit);
    const bytes = out.view();
    return needed !== null && bytes.length > needed ? bytes.subarray(0, needed) : bytes;
}
