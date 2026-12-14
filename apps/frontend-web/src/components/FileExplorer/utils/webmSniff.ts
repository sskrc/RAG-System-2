/*
 * A `.webm` is a video by its name, but a song downloaded as WebM or a
 * recording a browser made (`audio/webm`) has sound and no picture, and plays
 * as audio (webm-audio-only-2026-12-15.md). The head tells them apart: the
 * EBML header, the segment, the elements before its first cluster, the
 * `Tracks` among them and each entry's `TrackType` (1 a video, 2 a sound).
 * The server reads the same bytes the same way (`is_audio_only_webm_head` in
 * `media_types.rs`); both are tried on the same files
 * (`core/tests/fixtures/webm`).
 */

/** As much of a WebM as its tracks are found in (the preview's head, `PREVIEW_SNIFF_BYTES`, is as long). */
export const WEBM_SNIFF_BYTES = 64 * 1024;

const EBML_HEADER = 0x1a45dfa3;
const EBML_SEGMENT = 0x18538067;
const EBML_TRACKS = 0x1654ae6b;
const EBML_CLUSTER = 0x1f43b675;
const EBML_TRACK_ENTRY = 0xae;
const EBML_TRACK_TYPE = 0x83;

type Element = { id: number; body: number; size: number | null };

/** How many bytes the variable-length integer whose first byte is `first` takes (0: not one). */
const vintLength = (first: number): number => {
    for (let length = 1; length <= 8; length += 1) {
        if (first & (0x80 >> (length - 1))) return length;
    }
    return 0;
};

/**
 * An element at `at` of `bytes` (no further than `end`): its id (the length
 * marker kept), where its body starts and its size (null: "unknown", all
 * ones). Null when the bytes end inside it.
 */
const ebmlElement = (bytes: Uint8Array, at: number, end: number): Element | null => {
    if (at >= end) return null;
    const idLength = vintLength(bytes[at]);
    if (idLength === 0 || at + idLength > end) return null;
    let id = 0;
    for (let i = 0; i < idLength; i += 1) id = id * 256 + bytes[at + i];
    const sizeAt = at + idLength;
    if (sizeAt >= end) return null;
    const sizeLength = vintLength(bytes[sizeAt]);
    if (sizeLength === 0 || sizeAt + sizeLength > end) return null;
    const marker = 0x80 >> (sizeLength - 1);
    const valueMask = marker - 1;
    let size = bytes[sizeAt] & valueMask;
    let allOnes = size === valueMask;
    for (let i = 1; i < sizeLength; i += 1) {
        const byte = bytes[sizeAt + i];
        allOnes = allOnes && byte === 0xff;
        size = size * 256 + byte;
    }
    return { id, body: sizeAt + sizeLength, size: allOnes ? null : size };
};

/** Within `Tracks` (`start`..`end`): some track a sound, none a video. */
const tracksAreSoundOnly = (bytes: Uint8Array, start: number, end: number): boolean => {
    let sound = false;
    let picture = false;
    let at = start;
    while (at < end) {
        const element = ebmlElement(bytes, at, end);
        if (!element || element.size === null) return false;
        const elementEnd = element.body + element.size;
        if (elementEnd > end) return false;
        if (element.id === EBML_TRACK_ENTRY) {
            let inner = element.body;
            while (inner < elementEnd) {
                const value = ebmlElement(bytes, inner, elementEnd);
                if (!value || value.size === null) return false;
                const valueEnd = value.body + value.size;
                if (valueEnd > elementEnd) return false;
                if (value.id === EBML_TRACK_TYPE) {
                    let kind = 0;
                    for (let i = value.body; i < valueEnd; i += 1) kind = kind * 256 + bytes[i];
                    sound ||= kind === 2;
                    picture ||= kind === 1;
                }
                inner = valueEnd;
            }
        }
        at = elementEnd;
    }
    return sound && !picture;
};

/**
 * Whether the head of a WebM (its first `WEBM_SNIFF_BYTES`) says sound and
 * no picture. Only when the whole of `Tracks` is in the head: one cut may
 * have a video track further on, and the file stays the video its name says.
 */
export function isAudioOnlyWebmHead(head: Uint8Array): boolean {
    const length = head.length;
    const header = ebmlElement(head, 0, length);
    if (!header || header.id !== EBML_HEADER || header.size === null) return false;
    const segment = ebmlElement(head, header.body + header.size, length);
    if (!segment || segment.id !== EBML_SEGMENT) return false;
    const segmentEnd = segment.size === null ? length : Math.min(segment.body + segment.size, length);
    let at = segment.body;
    while (at < segmentEnd) {
        const element = ebmlElement(head, at, length);
        if (!element || element.size === null) return false;
        const end = element.body + element.size;
        if (element.id === EBML_CLUSTER) return false;
        if (element.id === EBML_TRACKS) return end <= length && tracksAreSoundOnly(head, element.body, end);
        at = end;
    }
    return false;
}
