import { describe, expect, it } from 'vitest';
import { planPreviewBody, type PreviewBodyInput } from '../planPreviewBody';

const input = (filename: string, over: Partial<PreviewBodyInput<string>> = {}): PreviewBodyInput<string> => ({
    filename,
    loading: false,
    inlineMedia: false,
    viewer: null,
    archiveListed: true,
    richMetadataKnown: true,
    canRead: true,
    gerberArchive: false,
    emulator: false,
    headIsBinary: false,
    contentIsBinary: false,
    ...over,
});
const kind = (filename: string, over?: Partial<PreviewBodyInput<string>>) => planPreviewBody(input(filename, over)).kind;

describe('planPreviewBody', () => {
    it('waits while loading, whatever the file', () => {
        expect(kind('a.txt', { loading: true, viewer: 'v' })).toBe('loading');
    });

    it('puts the photo page before any viewer', () => {
        expect(kind('a.jpg', { inlineMedia: true, viewer: 'v' })).toBe('inline-media');
    });

    it('lets a dedicated viewer take the file', () => {
        expect(planPreviewBody(input('a.pdf', { viewer: 'pdf' }))).toEqual({ kind: 'viewer', viewer: 'pdf' });
    });

    it('waits for an archive until its listing or its metadata is in', () => {
        expect(kind('a.zip', { archiveListed: false, richMetadataKnown: false })).toBe('archive-loading');
        expect(kind('a.zip', { archiveListed: true, richMetadataKnown: false })).toBe('archive');
        expect(kind('a.zip', { archiveListed: false, richMetadataKnown: false, canRead: false })).toBe('archive');
    });

    it('shows a Gerber set rendered, and a ROM set in the emulator', () => {
        expect(kind('board.zip', { gerberArchive: true, emulator: true })).toBe('gerber-archive');
        expect(kind('game.zip', { emulator: true })).toBe('emulator');
        expect(kind('game.nes', { emulator: true })).toBe('emulator');
    });

    it('edits text, but not text whose head is binary', () => {
        expect(kind('a.txt')).toBe('text');
        expect(kind('a.txt', { headIsBinary: true, contentIsBinary: true })).toBe('binary');
    });

    it('shows a .dat as text or as hex by what it holds', () => {
        expect(kind('a.dat')).toBe('text');
        expect(kind('a.dat', { contentIsBinary: true })).toBe('binary');
    });

    it('describes audio no viewer plays', () => {
        expect(kind('a.ape')).toBe('audio-unplayable');
    });

    it('falls back to hex or text by the content', () => {
        expect(kind('a.unknownext')).toBe('text');
        expect(kind('a.unknownext', { contentIsBinary: true })).toBe('binary');
    });
});
