import { apiFetch, isApiError } from '../../../lib/api';
import {
    isArchiveFile,
    isBinaryFile,
    isEpsFile,
    isImageFile,
    isLikelyBinary,
    isTextFile,
    isVideoFile,
} from '../../../utils/fileUtils';

// The body a preview shows as text, read without reading the whole file.
//
// Deciding text vs binary used to be `res.text()` on the whole file: a
// multi-GB disk image was downloaded and turned into a string only for
// `isLikelyBinary` to look at its first 1024 characters and hand over to
// BinaryPreview, which then reads its own head with a Range request anyway
// (virtual-disk-preview-oom-2026-09-24.md). The head decides the same thing,
// and a text file is read only up to a cap.

/**
 * The first read. The same size as BinaryPreview's first Range, and far more
 * than the 1024 characters `isLikelyBinary` looks at.
 */
export const PREVIEW_SNIFF_BYTES = 64 * 1024;

/**
 * The most a preview reads as text. Past it the head is shown read-only:
 * saving a cut file would drop everything after the cut.
 */
export const PREVIEW_TEXT_MAX_BYTES = 8 * 1024 * 1024;

/** `isLikelyBinary` reads 1024 characters; 4 bytes each is the most UTF-8 needs. */
const BINARY_TEST_BYTES = 4096;

export type PreviewText =
    | { kind: 'binary' }
    | {
        kind: 'text';
        text: string;
        /** The file goes on past `loadedBytes`. */
        truncated: boolean;
        loadedBytes: number;
        /** null when the server did not say (it ignored the Range header). */
        totalBytes: number | null;
        /**
         * Set when the bytes are not UTF-8 (PA-34): `text` is then only the
         * best reading of them for the screen, in `shownAs`. Nothing may be
         * saved from it - writing `text` back as UTF-8 replaces every
         * character the decoding could not keep, for good.
         */
        notUtf8?: { shownAs: PreviewEncoding };
    };

/** How a non-UTF-8 file was decoded for display. */
export type PreviewEncoding = 'shift_jis' | 'euc-jp' | 'utf-8';

/**
 * Tried in order when a file is not UTF-8. Shift_JIS first: it is what old
 * Windows tools here write (CSV exports, source comments). EUC-JP often also
 * decodes as Shift_JIS, so a file in it can come out garbled - it is shown
 * read-only either way.
 */
const LEGACY_ENCODINGS = ['shift_jis', 'euc-jp'] as const;

/**
 * Whether the overlay shows this file through its body: the TextEditor, or
 * the binary fallback when no viewer claims the extension.
 */
export const needsPreviewText = (filename: string, hasViewer: boolean, viewerChecksText = false): boolean => {
    if (isArchiveFile(filename)) return false;
    // Images/videos render via the media viewers (preview derivative or the
    // <img>/<video> element) and never consume text content. Plain jpg/png are
    // not in VIEWER_REGISTRY, so without this the no-viewer rule below would
    // read every photo.
    if (isImageFile(filename) || isVideoFile(filename) || isEpsFile(filename)) return false;
    // `.bin` `.exe` and the rest go to BinaryPreview by extension, and it reads
    // its own head. `.dat` is also a text extension and still needs the look.
    if (isBinaryFile(filename) && !isTextFile(filename)) return false;
    // A viewer reads the file itself; the text is read for it only when it
    // has to see it to know the file is its format, which only a text
    // extension leaves open (`acceptsText`: a Unity `.meta` is YAML, a
    // TensorFlow one binary, PA-270; an `.xml` may be a score, a `.musicxml`
    // is one). A `.csv` (Collabora) or an `.mhtml` used to be read in full
    // first, up to the cap, because the extension is also a text one, and
    // then read again by its viewer.
    if (hasViewer) return viewerChecksText && isTextFile(filename);
    return true;
};

// The total in `Content-Range: bytes 0-65535/2147483648`, or in the
// `bytes */0` a 416 carries.
export const parseContentRangeTotal = (value: string | null | undefined): number | null => {
    const match = value?.match(/^\s*bytes\s+(?:\d+-\d+|\*)\/(\d+)\s*$/i);
    if (!match) return null;
    const total = Number(match[1]);
    return Number.isSafeInteger(total) ? total : null;
};

/** `isLikelyBinary`, over the head's bytes instead of the whole file's text. */
export const headLooksBinary = (head: Uint8Array): boolean =>
    isLikelyBinary(new TextDecoder().decode(head.subarray(0, BINARY_TEST_BYTES)));

export type PreviewTextPlan =
    | { kind: 'binary' }
    /** The head already holds everything that will be shown. */
    | { kind: 'done' }
    /** Read on from the end of the head up to byte `end` (exclusive). */
    | { kind: 'more'; end: number };

/** What to do after the head. `totalBytes` null: the size is not known. */
export const planPreviewText = (
    head: Uint8Array,
    totalBytes: number | null,
    maxBytes: number = PREVIEW_TEXT_MAX_BYTES,
): PreviewTextPlan => {
    if (headLooksBinary(head)) return { kind: 'binary' };
    const end = totalBytes === null ? maxBytes : Math.min(totalBytes, maxBytes);
    return head.length >= end ? { kind: 'done' } : { kind: 'more', end };
};

/**
 * UTF-8, as `Response.text()` decoded it. A cut can land inside a character;
 * `stream: true` holds those trailing bytes back instead of writing U+FFFD.
 */
export const decodePreviewText = (bytes: Uint8Array, truncated: boolean): string =>
    new TextDecoder().decode(bytes, { stream: truncated });

/**
 * The text for the screen, and whether it came from UTF-8. A fatal decoder
 * tells invalid UTF-8 from a character the cut went through: `stream` holds
 * the tail back instead of failing on it.
 */
export const decodePreviewBytes = (
    bytes: Uint8Array,
    truncated: boolean,
): { text: string; notUtf8?: { shownAs: PreviewEncoding } } => {
    try {
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated }) };
    } catch {
        // Not UTF-8: find a reading for the screen.
    }
    for (const encoding of LEGACY_ENCODINGS) {
        try {
            const text = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: truncated });
            return { text, notUtf8: { shownAs: encoding } };
        } catch {
            // Try the next one.
        }
    }
    return { text: decodePreviewText(bytes, truncated), notUtf8: { shownAs: 'utf-8' } };
};

const concatBytes = (chunks: Uint8Array[], limit: number): Uint8Array => {
    const size = Math.min(limit, chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    const out = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        if (offset >= size) break;
        const take = Math.min(chunk.length, size - offset);
        out.set(chunk.subarray(0, take), offset);
        offset += take;
    }
    return out;
};

/**
 * At most `limit` bytes of the body. The rest is cancelled, so a server that
 * ignores Range and streams the whole file costs a few chunks, not the file.
 * `ended`: the body finished before the limit.
 */
const readBoundedBody = async (res: Response, limit: number): Promise<{ bytes: Uint8Array; ended: boolean }> => {
    if (!res.body) {
        const all = new Uint8Array(await res.arrayBuffer());
        return { bytes: all.subarray(0, limit), ended: all.length <= limit };
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let ended = false;
    try {
        while (size < limit) {
            const { done, value } = await reader.read();
            if (done) {
                ended = true;
                break;
            }
            chunks.push(value);
            size += value.length;
        }
    } finally {
        if (!ended) void reader.cancel().catch(() => {});
    }
    return { bytes: concatBytes(chunks, limit), ended };
};

interface RangeRead {
    bytes: Uint8Array;
    /** Where `bytes` starts in the file: 0 when the server ignored Range. */
    offset: number;
    totalBytes: number | null;
    ended: boolean;
}

const readRange = async (url: string, start: number, end: number, signal?: AbortSignal): Promise<RangeRead> => {
    let res: Response;
    try {
        res = await apiFetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal });
    } catch (error) {
        // Nothing at or after `start`: an empty file, or one that shrank
        // between the head and this read.
        if (isApiError(error) && error.status === 416) {
            return { bytes: new Uint8Array(0), offset: start, totalBytes: start, ended: true };
        }
        throw error;
    }
    if (res.status === 206) {
        const { bytes, ended } = await readBoundedBody(res, end - start);
        return { bytes, offset: start, totalBytes: parseContentRangeTotal(res.headers.get('content-range')), ended };
    }
    // A 200 is the whole file from byte 0, whatever was asked for.
    const { bytes, ended } = await readBoundedBody(res, end);
    return { bytes, offset: 0, totalBytes: ended ? bytes.length : null, ended };
};

/** The first `length` bytes of the file (fewer if it is shorter), by Range. */
export const fetchHeadBytes = async (url: string, length: number, signal?: AbortSignal): Promise<Uint8Array> =>
    (await readRange(url, 0, length, signal)).bytes;

export const loadPreviewText = async (
    url: string,
    options: { signal?: AbortSignal; maxBytes?: number; sniffBytes?: number } = {},
): Promise<PreviewText> => {
    const {
        signal,
        maxBytes = PREVIEW_TEXT_MAX_BYTES,
        sniffBytes = PREVIEW_SNIFF_BYTES,
    } = options;

    const head = await readRange(url, 0, Math.min(sniffBytes, maxBytes), signal);
    const plan = planPreviewText(head.bytes, head.totalBytes, maxBytes);
    if (plan.kind === 'binary') return { kind: 'binary' };

    let { bytes, totalBytes, ended } = head;
    if (plan.kind === 'more') {
        const rest = await readRange(url, bytes.length, plan.end, signal);
        bytes = rest.offset === 0 ? rest.bytes : concatBytes([bytes, rest.bytes], plan.end);
        totalBytes = rest.totalBytes ?? totalBytes;
        ended = rest.ended;
    }

    const truncated = totalBytes !== null ? totalBytes > bytes.length : !ended;
    const { text, notUtf8 } = decodePreviewBytes(bytes, truncated);
    return {
        kind: 'text',
        text,
        truncated,
        loadedBytes: bytes.length,
        totalBytes,
        ...(notUtf8 ? { notUtf8 } : {}),
    };
};
