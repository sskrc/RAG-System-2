import { Gunzip, inflateSync } from 'fflate';

// BGZF (the blocked gzip of VCF.gz / BCF) is a run of ordinary gzip members,
// each announcing its own size in a `BC` extra field. They are inflated one by
// one so a file cut off by the head limit still yields every whole block. A
// plain gzip (not blocked) goes through the streaming decoder instead.

export const isGzipBytes = (b: Uint8Array): boolean => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;

interface Inflated {
    data: Uint8Array;
    /** The output reached `limit` or the input ended inside a block. */
    truncated: boolean;
}

const concat = (parts: Uint8Array[], total: number): Uint8Array => {
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
};

/** The size of the BGZF block that starts at `pos`, or 0 when it is not one. */
const blockSize = (b: Uint8Array, pos: number): { size: number; xlen: number } | null => {
    if (pos + 18 > b.length || b[pos] !== 0x1f || b[pos + 1] !== 0x8b || b[pos + 2] !== 8 || !(b[pos + 3] & 4)) return null;
    const xlen = b[pos + 10] | (b[pos + 11] << 8);
    let p = pos + 12;
    const end = Math.min(b.length, p + xlen);
    while (p + 4 <= end) {
        const len = b[p + 2] | (b[p + 3] << 8);
        if (b[p] === 0x42 && b[p + 1] === 0x43 && len === 2) return { size: (b[p + 4] | (b[p + 5] << 8)) + 1, xlen };
        p += 4 + len;
    }
    return null;
};

/** Inflate a gzip / BGZF byte run, at most `limit` output bytes. */
export function inflateGzipLike(input: Uint8Array, limit: number): Inflated {
    const parts: Uint8Array[] = [];
    let total = 0;
    let pos = 0;
    let truncated = false;
    while (pos < input.length) {
        const blk = blockSize(input, pos);
        if (!blk) {
            // Not blocked: stream the rest.
            const g = new Gunzip((chunk) => {
                if (total >= limit) { truncated = true; return; }
                const take = chunk.length > limit - total ? chunk.subarray(0, limit - total) : chunk;
                if (take.length < chunk.length) truncated = true;
                parts.push(take.slice());
                total += take.length;
            });
            try {
                for (let off = pos; off < input.length && total < limit; off += 1 << 20) {
                    g.push(input.subarray(off, Math.min(input.length, off + (1 << 20))), false);
                }
            } catch {
                truncated = true;
            }
            if (total >= limit) truncated = true;
            break;
        }
        if (pos + blk.size > input.length) { truncated = true; break; }
        try {
            const raw = inflateSync(input.subarray(pos + 12 + blk.xlen, pos + blk.size - 8));
            parts.push(raw);
            total += raw.length;
        } catch {
            truncated = true;
            break;
        }
        pos += blk.size;
        if (total >= limit) { truncated = pos < input.length; break; }
    }
    return { data: concat(parts, total), truncated };
}
