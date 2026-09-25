import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { looksLikeGameBoyRom } from '../gbSniff';

const fixture = (name: string) =>
    new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/** A 32 KiB cartridge image with the Nintendo logo where the boot ROM checks it. */
const cartridge = (withLogo: boolean) => {
    const rom = new Uint8Array(0x8000).fill(0xff);
    if (withLogo) rom.set([0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b, 0x03, 0x73], 0x104);
    return rom;
};

describe('telling a Game Boy ROM from a GenBank file', () => {
    it('recognises the cartridge header', () => {
        expect(looksLikeGameBoyRom(cartridge(true))).toBe(true);
    });

    it('treats any binary as a ROM even when the header is damaged', () => {
        const rom = cartridge(false);
        rom[0x200] = 0x00;
        expect(looksLikeGameBoyRom(rom)).toBe(true);
    });

    it('leaves GenBank text to the sequence viewer', () => {
        expect(looksLikeGameBoyRom(fixture('complex.gb'))).toBe(false);
    });

    it('leaves an empty file to the sequence viewer, which explains it', () => {
        expect(looksLikeGameBoyRom(new Uint8Array(0))).toBe(false);
    });
});
