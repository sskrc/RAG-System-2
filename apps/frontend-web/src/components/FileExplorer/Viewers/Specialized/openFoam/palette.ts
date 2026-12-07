// The ink of the boundary patches of an OpenFOAM mesh, drawn as lines on the dark 3D stage. It is the drawing's
// own content (fixed in every theme): one colour per patch, cycled.

export const PATCH_COLORS: readonly number[] = [
    0x60a5fa, 0xf472b6, 0x34d399, 0xfbbf24, 0xa78bfa, 0xf87171, 0x22d3ee, 0xa3e635, 0xfb923c, 0x94a3b8,
];

/** A patch's colour as CSS, for its swatch in the list. */
export const patchCss = (index: number): string => `#${PATCH_COLORS[index % PATCH_COLORS.length].toString(16).padStart(6, '0')}`;
