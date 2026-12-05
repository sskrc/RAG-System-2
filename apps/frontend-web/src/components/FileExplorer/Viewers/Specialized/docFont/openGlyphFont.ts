import { openBdf, openPcf, openWinFnt } from './bitmapFonts';
import { GlyphFontError, type GlyphFont } from './glyphFont';
import { openGlyphsApp } from './glyphsApp';
import { openAfm, openSfd } from './sfdAfm';
import { openType1 } from './type1';

/** The most the viewer reads of a font. */
export const MAX_FONT_BYTES = 64 * 1024 * 1024;

export function openGlyphFont(bytes: Uint8Array, filename: string): GlyphFont {
    switch (filename.toLowerCase().split('.').pop()) {
        case 'pfa':
        case 'pfb':
            return openType1(bytes);
        case 'bdf':
            return openBdf(bytes);
        case 'pcf':
            return openPcf(bytes);
        case 'fnt':
            return openWinFnt(bytes);
        case 'glyphs':
            return openGlyphsApp(bytes);
        case 'sfd':
            return openSfd(bytes);
        case 'afm':
            return openAfm(bytes);
        default:
            throw new GlyphFontError('Unknown font format');
    }
}
