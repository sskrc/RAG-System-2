import { describe, expect, it } from 'vitest';
import { backendBytes, backendSource } from '../../../../__tests__/backendSource';
import { WEBM_SNIFF_BYTES, isAudioOnlyWebmHead } from '../webmSniff';

// The same files the server's sniff is tried on (`is_audio_only_webm_head`), so the page and the
// server call the same WebM a sound (webm-audio-only-2026-12-15.md).
const fixture = (name: string) => backendBytes(`core/tests/fixtures/webm/${name}`);

/** Where the `Tracks` element starts: the last of its id (the seek head names it first). */
const tracksAt = (bytes: Uint8Array) => {
    for (let at = bytes.length - 4; at >= 0; at -= 1) {
        if (bytes[at] === 0x16 && bytes[at + 1] === 0x54 && bytes[at + 2] === 0xae && bytes[at + 3] === 0x6b) return at;
    }
    throw new Error('no Tracks');
};

describe('isAudioOnlyWebmHead', () => {
    it('calls a WebM of sound alone audio, and one with a picture a video', () => {
        expect(isAudioOnlyWebmHead(fixture('opus-only.webm'))).toBe(true);
        expect(isAudioOnlyWebmHead(fixture('vorbis-only.webm'))).toBe(true);
        expect(isAudioOnlyWebmHead(fixture('vp9-opus.webm'))).toBe(false);
        expect(isAudioOnlyWebmHead(fixture('video-only.webm'))).toBe(false);
    });

    it('says no when the head ends before the tracks do', () => {
        expect(isAudioOnlyWebmHead(fixture('truncated.webm'))).toBe(false);
        const opus = fixture('opus-only.webm');
        // Cut inside Tracks, the file stays the video its name says.
        expect(isAudioOnlyWebmHead(opus.subarray(0, tracksAt(opus) + 10))).toBe(false);
        expect(isAudioOnlyWebmHead(new Uint8Array())).toBe(false);
        expect(isAudioOnlyWebmHead(new TextEncoder().encode('not a webm at all'))).toBe(false);
    });

    it('says no to sizes that run past the bytes', () => {
        const opus = fixture('opus-only.webm').slice();
        // The first TrackEntry (0xAE, after Tracks' id and one byte of size): make it claim more than Tracks holds.
        const entry = tracksAt(opus) + 5;
        expect(opus[entry]).toBe(0xae);
        opus[entry + 1] = 0x7e;
        expect(isAudioOnlyWebmHead(opus)).toBe(false);
    });

    it('reads as much of the head as the server does', () => {
        expect(backendSource('core/src/media_types.rs')).toContain(`pub const WEBM_SNIFF_BYTES: usize = 64 * 1024;`);
        expect(WEBM_SNIFF_BYTES).toBe(64 * 1024);
    });
});
