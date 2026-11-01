import { joinRange, readRange } from '../../../lib/rangeBuffer';
import { isLikelyBinary } from '@rag-system/ui-kit/utils/fileUtils';

// The body a preview shows as text, read without reading the whole file.
//
// Deciding text vs binary used to be `res.text()` on the whole file: a
// multi-GB disk image was downloaded and turned into a string only for
// `isLikelyBinary` to look at its first 1024 characters and hand over to
// BinaryPreview, which then reads its own head with a Range request anyway
// (virtual-disk-preview-oom-2026-09-24.md). The head decides the same thing,
// and a text file is read only up to a cap.

/**
 * The first read: the head the viewer registry's sniffs look at, the `.ts`
 * check and the text start from. The same size as BinaryPreview's first
 * Range, and far more than the 1024 characters `isLikelyBinary` looks at.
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

/** The file's first bytes, read once per file in the preview. */
export interface PreviewHead {
    bytes: Uint8Array;
    /** null when the server did not say (it ignored the Range header). */
    totalBytes: number | null;
    /** The file ends within these bytes. */
    ended: boolean;
}

export const loadPreviewHead = async (
    url: string,
    options: { signal?: AbortSignal; bytes?: number } = {},
): Promise<PreviewHead> => {
    const { signal, bytes = PREVIEW_SNIFF_BYTES } = options;
    const head = await readRange(url, 0, bytes, { signal });
    return { bytes: head.bytes, totalBytes: head.totalBytes, ended: head.ended };
};

/** The text, from a head already read: binary, or the head and the rest up to the cap. */
export const continuePreviewText = async (
    url: string,
    head: PreviewHead,
    options: { signal?: AbortSignal; maxBytes?: number } = {},
): Promise<PreviewText> => {
    const { signal, maxBytes = PREVIEW_TEXT_MAX_BYTES } = options;
    const plan = planPreviewText(head.bytes, head.totalBytes, maxBytes);
    if (plan.kind === 'binary') return { kind: 'binary' };

    let { bytes, totalBytes, ended } = head;
    if (bytes.length > maxBytes) bytes = bytes.subarray(0, maxBytes);
    if (plan.kind === 'more') {
        const rest = await readRange(url, bytes.length, plan.end, { signal });
        bytes = joinRange(bytes, rest, plan.end);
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

/** The head, then the text from it. */
export const loadPreviewText = async (
    url: string,
    options: { signal?: AbortSignal; maxBytes?: number; sniffBytes?: number } = {},
): Promise<PreviewText> => {
    const {
        signal,
        maxBytes = PREVIEW_TEXT_MAX_BYTES,
        sniffBytes = PREVIEW_SNIFF_BYTES,
    } = options;
    const head = await loadPreviewHead(url, { signal, bytes: Math.min(sniffBytes, maxBytes) });
    return continuePreviewText(url, head, { signal, maxBytes });
};
