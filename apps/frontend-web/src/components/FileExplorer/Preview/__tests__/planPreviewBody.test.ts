import { describe, expect, it } from 'vitest';
import { planPreviewBody, type PreviewBodyInput } from '../planPreviewBody';

const TEXT = new TextEncoder().encode('hello\n');
const BINARY = new Uint8Array(64);
/** Three 188-byte transport-stream packets. */
const TRANSPORT_STREAM = (() => {
    const bytes = new Uint8Array(188 * 3);
    for (let packet = 0; packet < 3; packet++) bytes[packet * 188] = 0x47;
    return bytes;
})();

const input = (filename: string, over: Partial<PreviewBodyInput<string>> = {}): PreviewBodyInput<string> => ({
    filename,
    loading: false,
    viewer: { kind: 'none' },
    archiveListed: true,
    richMetadataKnown: true,
    canRead: true,
    archiveRoute: 'none',
    head: TEXT,
    ...over,
});
const kind = (filename: string, over?: Partial<PreviewBodyInput<string>>) => planPreviewBody(input(filename, over)).kind;
const viewer = (id: string) => ({ kind: 'viewer' as const, viewer: id });

describe('planPreviewBody', () => {
    it('waits while loading, whatever the file', () => {
        expect(kind('a.txt', { loading: true, viewer: viewer('v') })).toBe('loading');
    });

    it('gives a photo or a video without a viewer of its own the media page', () => {
        expect(kind('a.jpg', { head: 'unread' })).toBe('inline-media');
        expect(kind('clip.mp4', { head: 'unread' })).toBe('inline-media');
        expect(kind('layers.psd', { viewer: viewer('psd'), head: 'unread' })).toBe('viewer');
        expect(kind('movie.swf', { viewer: viewer('swf'), head: 'unread' })).toBe('viewer');
    });

    it('tells a .ts transport stream from TypeScript by its first packets', () => {
        expect(kind('clip.ts', { head: 'unread' })).toBe('needs-head');
        expect(kind('clip.ts', { head: TRANSPORT_STREAM })).toBe('inline-media');
        expect(kind('main.ts', { head: TEXT })).toBe('text');
    });

    it('lets a dedicated viewer take the file', () => {
        expect(planPreviewBody(input('a.pdf', { viewer: viewer('pdf') }))).toEqual({ kind: 'viewer', viewer: 'pdf' });
    });

    // architecture-review-viewer-sniff-2026-10-18.md
    it('asks for the head when a viewer has to look at it', () => {
        expect(kind('design.sch', { viewer: { kind: 'needs-head' }, head: 'unread' })).toBe('needs-head');
        expect(kind('design.sch', { viewer: { kind: 'needs-head' }, head: 'failed' })).toBe('read-failed');
    });

    it('waits for an archive until its listing or its metadata is in', () => {
        expect(kind('a.zip', { archiveListed: false, richMetadataKnown: false })).toBe('archive-loading');
        expect(kind('a.zip', { archiveListed: true, richMetadataKnown: false })).toBe('archive');
        expect(kind('a.zip', { archiveListed: false, richMetadataKnown: false, canRead: false })).toBe('archive');
    });

    it('shows a Gerber set rendered, and a ROM set in the emulator', () => {
        expect(kind('board.zip', { archiveRoute: 'gerber' })).toBe('gerber-archive');
        expect(kind('game.zip', { archiveRoute: 'emulator' })).toBe('emulator');
        expect(kind('game.nes', { archiveRoute: 'emulator' })).toBe('emulator');
    });

    it('does not read the head of what it never shows as text', () => {
        expect(kind('a.zip', { head: 'unread' })).toBe('archive');
        expect(kind('game.nes', { archiveRoute: 'emulator', head: 'unread' })).toBe('emulator');
        expect(kind('setup.exe', { head: 'unread' })).toBe('binary');
        expect(kind('a.ape', { head: 'unread' })).toBe('audio-unplayable');
    });

    it('edits text, but not text whose head is binary', () => {
        expect(kind('a.txt')).toBe('text');
        expect(kind('a.txt', { head: BINARY })).toBe('binary');
        expect(kind('a.txt', { head: 'unread' })).toBe('needs-head');
        expect(kind('a.txt', { head: 'failed' })).toBe('read-failed');
    });

    it('shows a .dat as text or as hex by its head', () => {
        expect(kind('a.dat')).toBe('text');
        expect(kind('a.dat', { head: BINARY })).toBe('binary');
    });

    it('describes audio no viewer plays', () => {
        expect(kind('a.ape')).toBe('audio-unplayable');
    });

    it('falls back to hex or text by the head', () => {
        expect(kind('a.unknownext')).toBe('text');
        expect(kind('a.unknownext', { head: BINARY })).toBe('binary');
    });

    // chat-attachment-viewer-2026-11-24.md: a file outside the explorer has no listing to wait for.
    it('shows an archive with only its bytes as hex', () => {
        expect(kind('bundle.zip', { archiveListed: false, richMetadataKnown: false, head: BINARY, bytesOnly: true })).toBe('binary');
        expect(kind('bundle.zip', { archiveListed: false, richMetadataKnown: false, head: BINARY })).toBe('archive-loading');
    });
});
