import { describe, expect, it } from 'vitest';
import { canOpenAsEmulator, chooseEmulator } from '../emulatorChoice';

const choose = (filename: string, extra: Partial<Parameters<typeof chooseEmulator>[0]> = {}) =>
  chooseEmulator({ filename, gerberArchive: false, detectedZipSystem: null, ...extra });

describe('chooseEmulator: the file and the way it was asked to open decide (AR-80)', () => {
  it('runs a ROM by its extension, with no ask', () => {
    expect(choose('game.nes').use).toBe(true);
    expect(choose('game.nes').system).toBeTruthy();
  });

  it('runs a zip only when the server found a ROM set in it, or the user asked', () => {
    expect(choose('set.zip')).toEqual({ use: false, system: null });
    expect(choose('set.zip', { detectedZipSystem: 'fbneo' })).toEqual({ use: true, system: 'fbneo' });
    expect(choose('set.zip', { openAs: 'emulator' }).use).toBe(true);
    // What the server found wins over the default for a forced open.
    expect(choose('set.zip', { openAs: 'emulator', detectedZipSystem: 'fbneo' }).system).toBe('fbneo');
  });

  it('never runs a Gerber archive', () => {
    expect(choose('board.zip', { gerberArchive: true, openAs: 'emulator', detectedZipSystem: 'x' }).use).toBe(false);
  });

  it('is offered for what may be a ROM and for zips, and for nothing else', () => {
    expect(canOpenAsEmulator('a.zip')).toBe(true);
    expect(canOpenAsEmulator('notes.txt')).toBe(false);
  });
});
