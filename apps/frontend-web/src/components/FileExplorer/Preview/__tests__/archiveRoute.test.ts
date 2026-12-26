import { describe, expect, it } from 'vitest';
import { FILE_KIND_EXTENSIONS } from '../../../../utils/fileExtensions';
import { chooseViewer } from '../../Viewers/Registry';
import { canOpenAsEmulator, routeArchive, type ArchiveRouteInput } from '../archiveRoute';
import { loadSniffTests } from '../../Viewers/sniffLoader';

// The sniffs are read apart from the table (sniffLoader.ts).
await loadSniffTests();

const route = (filename: string, extra: Partial<ArchiveRouteInput> = {}) =>
  routeArchive({ filename, archiveType: null, detectedZipSystem: null, ...extra });

describe('routeArchive: one decision for what a container opens as (AR-86)', () => {
  it('names the comic and embedded-preview formats, and the registry has a viewer for each', () => {
    for (const extension of FILE_KIND_EXTENSIONS.comicArchive) {
      expect(route(`book.${extension}`).route).toBe('comic');
      expect(chooseViewer(`book.${extension}`, null, null)).toMatchObject({ kind: 'viewer', viewer: { id: 'comic' } });
    }
    for (const extension of FILE_KIND_EXTENSIONS.embeddedPreview) {
      expect(route(`art.${extension}`).route).toBe('embedded-preview');
      // `.key` is also a PEM private key: Keynote's zip is told by its head.
      const head = extension === 'key' ? new TextEncoder().encode('PK\x03\x04') : null;
      expect(chooseViewer(`art.${extension}`, null, head)).toMatchObject({ kind: 'viewer', viewer: { id: 'embedded-image' } });
    }
    expect(chooseViewer('art.key', null, new TextEncoder().encode('-----BEGIN PRIVATE KEY-----\nAAAA\n'))).toMatchObject({ kind: 'viewer', viewer: { id: 'certificate' } });
    expect(chooseViewer('art.key', null, new TextEncoder().encode('plain text'))).toEqual({ kind: 'none' });
  });

  it('takes a Gerber set by what the server found, and never runs it as a ROM', () => {
    expect(route('board.zip', { archiveType: 'gerber' }).route).toBe('gerber');
    expect(route('board.zip', { archiveType: 'gerber', openAs: 'emulator', detectedZipSystem: 'fbneo' }).route).toBe('gerber');
  });

  it('runs a ROM by its extension and a zip when the server found ROMs or the user asked', () => {
    expect(route('game.nes').route).toBe('emulator');
    expect(route('game.nes').emulatorSystem).toBeTruthy();
    expect(route('set.zip')).toEqual({ route: 'listing', emulatorSystem: null });
    expect(route('set.zip', { detectedZipSystem: 'fbneo' })).toEqual({ route: 'emulator', emulatorSystem: 'fbneo' });
    expect(route('set.zip', { openAs: 'emulator' }).route).toBe('emulator');
    expect(route('set.zip', { openAs: 'emulator', detectedZipSystem: 'fbneo' }).emulatorSystem).toBe('fbneo');
  });

  it('lists any other archive and leaves the rest alone', () => {
    expect(route('a.tar.gz').route).toBe('listing');
    expect(route('notes.txt').route).toBe('none');
  });

  it('offers the emulator for what may be a ROM and for zips, and for nothing else', () => {
    expect(canOpenAsEmulator('a.zip')).toBe(true);
    expect(canOpenAsEmulator('notes.txt')).toBe(false);
  });
});
