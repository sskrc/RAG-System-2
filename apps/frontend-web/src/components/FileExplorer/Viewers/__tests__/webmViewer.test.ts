import { describe, expect, it } from 'vitest';
import { chooseViewer } from '../Registry';
import type { RichMetadata } from '../../richMetadata';
import { backendBytes } from '../../../../__tests__/backendSource';
import { loadSniffTests } from '../sniffLoader';

// The sniffs are read apart from the table (sniffLoader.ts).
await loadSniffTests();

// webm-audio-only-2026-12-15.md: a `.webm` of sound alone opens in the audio player, as an mp3
// does, by its head; one with a picture stays the video (no viewer: the overlay's own player).
const fixture = (name: string) => backendBytes(`core/tests/fixtures/webm/${name}`);
const viewerFor = (name: string, head: Uint8Array | null, meta: RichMetadata | null = null) => {
    const choice = chooseViewer(name, meta, head);
    return choice.kind === 'viewer' ? choice.viewer.id : choice.kind;
};

describe('the viewer of a .webm', () => {
    it('reads the head first, then plays sound alone as audio', () => {
        expect(viewerFor('song.webm', null)).toBe('needs-head');
        expect(viewerFor('song.webm', fixture('opus-only.webm'))).toBe('audio-analysis-webm');
        expect(viewerFor('song.webm', fixture('vorbis-only.webm'))).toBe('audio-analysis-webm');
        expect(viewerFor('clip.webm', fixture('vp9-opus.webm'))).toBe('none');
        expect(viewerFor('clip.webm', fixture('video-only.webm'))).toBe('none');
    });

    it('does not read the head of one the metadata has told of', () => {
        const video = { streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] } as unknown as RichMetadata;
        expect(viewerFor('clip.webm', null, video)).toBe('none');
        // Sound alone by the metadata, though the head does not show it (its Tracks further on).
        const sound = { streams: [{ codec_type: 'audio' }] } as unknown as RichMetadata;
        expect(viewerFor('song.webm', null, sound)).toBe('audio-analysis');
        expect(viewerFor('song.webm', fixture('truncated.webm'), sound)).toBe('audio-analysis');
    });

    it('also for a file with only its bytes (a conversation\'s)', () => {
        const choice = chooseViewer('song.webm', null, fixture('opus-only.webm'), { bytesOnly: true });
        expect(choice.kind === 'viewer' && choice.viewer.id).toBe('audio-analysis-webm');
    });
});
