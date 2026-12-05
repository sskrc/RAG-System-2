import { gunzipSync, inflateSync, unzlibSync } from 'fflate';

// What the three capture formats (Fiddler .saz, Charles .chls/.chlsj, WARC)
// are turned into: a list of exchanges, each with its headers and, on demand,
// its bodies. Nothing here renders or runs a body.

export type Header = [string, string];

export interface CaptureEntry {
    /** WARC record type, or 'exchange' for the HTTP captures. */
    kind: string;
    method: string;
    url: string;
    status: number;
    mime: string;
    /** Epoch ms, when the file says. */
    started: number | null;
    durationMs: number | null;
    size: number;
    reqHeaders: Header[];
    resHeaders: Header[];
    /** WARC record header fields (empty for the HTTP captures). */
    meta: Header[];
    reqLine: string;
    resLine: string;
    /** Decoded on demand; null when there is none. */
    reqBody: () => Body | null;
    resBody: () => Body | null;
}

export interface Body {
    bytes: Uint8Array;
    /** The body was compressed in a way that could not be undone (br, zstd). */
    undecoded?: string;
}

export interface Capture {
    format: string;
    entries: CaptureEntry[];
    /** Phrases under preview.secureData.v.*. */
    notes: string[];
}

const MAX_BODY = 64 * 1024 * 1024;

export const headerValue = (headers: Header[], name: string): string =>
    headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? '';

const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

/** Split a raw HTTP message into its start line, headers and body bytes. */
export const splitHttp = (b: Uint8Array): { line: string; headers: Header[]; body: Uint8Array } => {
    let end = -1;
    let skip = 4;
    for (let i = 0; i + 3 < b.length && i < 65536; i++) {
        if (b[i] === 13 && b[i + 1] === 10 && b[i + 2] === 13 && b[i + 3] === 10) { end = i; break; }
        if (b[i] === 10 && b[i + 1] === 10) { end = i; skip = 2; break; }
    }
    const headEnd = end < 0 ? Math.min(b.length, 65536) : end;
    const lines = latin1(b.subarray(0, headEnd)).split(/\r?\n/);
    const headers: Header[] = [];
    for (const l of lines.slice(1)) {
        const c = l.indexOf(':');
        if (c > 0) headers.push([l.slice(0, c).trim(), l.slice(c + 1).trim()]);
    }
    return { line: lines[0] ?? '', headers, body: end < 0 ? new Uint8Array(0) : b.subarray(end + skip) };
};

const dechunk = (b: Uint8Array): Uint8Array | null => {
    const parts: Uint8Array[] = [];
    let p = 0;
    let total = 0;
    while (p < b.length) {
        let q = p;
        while (q < b.length && b[q] !== 10) q++;
        const size = parseInt(latin1(b.subarray(p, q)).split(';')[0].trim(), 16);
        if (!Number.isFinite(size)) return null;
        if (size === 0) break;
        p = q + 1;
        if (p + size > b.length) return null;
        parts.push(b.subarray(p, p + size));
        total += size;
        if (total > MAX_BODY) return null;
        p += size;
        if (b[p] === 13) p++;
        if (b[p] === 10) p++;
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const x of parts) { out.set(x, o); o += x.length; }
    return out;
};

/** The body with its transfer and content encodings undone as far as the browser-free tools allow. */
export const decodeBody = (headers: Header[], raw: Uint8Array): Body => {
    let bytes = raw;
    if (/chunked/i.test(headerValue(headers, 'transfer-encoding'))) bytes = dechunk(bytes) ?? bytes;
    const enc = headerValue(headers, 'content-encoding').toLowerCase().trim();
    try {
        if (enc === 'gzip' || enc === 'x-gzip') bytes = gunzipSync(bytes);
        else if (enc === 'deflate') {
            try { bytes = unzlibSync(bytes); } catch { bytes = inflateSync(bytes); }
        } else if (enc && enc !== 'identity') return { bytes, undecoded: enc };
    } catch {
        return { bytes, undecoded: enc };
    }
    return { bytes };
};

export const mimeOf = (headers: Header[]): string => headerValue(headers, 'content-type').split(';')[0].trim().toLowerCase();
