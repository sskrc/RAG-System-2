// Colours the microscopy viewer draws channels in (data colours: they stay
// the same in the light and the dark theme, as a fluorescence image does).

/** A channel's tint when the file does not give one: by channel number. */
export const CHANNEL_TINTS = [0x00ff00, 0xff00ff, 0x00ffff, 0xff0000, 0xffff00, 0x0000ff, 0xff8000, 0x80ff00];

export const GRAY_TINT = 0xffffff;
export const RED_TINT = 0xff0000;
export const GREEN_TINT = 0x00ff00;
export const BLUE_TINT = 0x0000ff;

/** The tint for a wavelength (nm) of emission, roughly the colour the eye sees. */
export function tintForWavelength(nm: number): number {
    if (!(nm > 0)) return GRAY_TINT;
    if (nm < 440) return 0x8000ff;
    if (nm < 490) return 0x0040ff;
    if (nm < 510) return 0x00ffff;
    if (nm < 580) return 0x00ff00;
    if (nm < 600) return 0xffff00;
    if (nm < 645) return 0xff8000;
    return 0xff0000;
}

/** A tint as a CSS colour, for the swatch beside a channel. */
export const tintCss = (tint: number): string => `rgb(${(tint >> 16) & 255} ${(tint >> 8) & 255} ${tint & 255})`;
