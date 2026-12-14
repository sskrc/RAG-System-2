// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { canRestoreForEditing, isMidiAttachment, mediaKindForFile, mediaKindOfAttachment, readAttachmentFiles } from '../chatAttachments';
import type { ChatAttachment } from '../chatTypes';

// chat-midi-not-a-recording-2026-12-14.md: MIDI is audio/* by its type but no recording.
describe('a MIDI file in the chat', () => {
    const back = (name: string, mime: string): ChatAttachment => ({ id: name, kind: 'document', name, mime, size: 292, previewUrl: `/f/${name}` });

    it('is MIDI by its type or its name', () => {
        expect(isMidiAttachment('audio/midi', 'x')).toBe(true);
        expect(isMidiAttachment('audio/x-midi; charset=binary', 'x')).toBe(true);
        expect(isMidiAttachment('application/octet-stream', 'Song.MIDI')).toBe(true);
        expect(isMidiAttachment('audio/wav', 'music-1.wav')).toBe(false);
    });

    it('comes back from the server as a file, not a recording, while a sound stays one', () => {
        expect(mediaKindOfAttachment(back('score-1.mid', 'audio/midi'))).toBeNull();
        expect(mediaKindOfAttachment(back('music-1.wav', 'audio/wav'))).toBe('audio');
        expect(mediaKindOfAttachment(back('clip.mp4', 'video/mp4'))).toBe('video');
        expect(canRestoreForEditing(back('score-1.mid', 'audio/midi'))).toBe(true);
    });

    it('is attached as a document sent ahead, not as a recording', async () => {
        expect(mediaKindForFile('audio/midi', 'mid')).toBeNull();
        expect(mediaKindForFile('', 'mid')).toBeNull();
        expect(mediaKindForFile('audio/mpeg', 'mp3')).toBe('audio');
        const bytes = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, 1, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 0]);
        const { attachments, uploads } = await readAttachmentFiles([new File([bytes], 'song.mid', { type: 'audio/midi' })], []);
        expect(attachments.map((attachment) => [attachment.kind, attachment.uploadState])).toEqual([['document', 'uploading']]);
        expect(uploads).toHaveLength(1);
    });
});
