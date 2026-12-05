// Colours the 3D-model readers draw with. They are the model's own content (a
// stand-in material for formats that carry none, the scalar ramp, the tags of
// a mesh), so they do not follow the theme.

/** The material for a format that carries no colour of its own (the same as ThreeDPreview's STL). */
export const MODEL_COLOR = 0x8888cc;

/** Low to high, for a scalar array coloured over its range (viridis, five stops). */
export const SCALAR_RAMP: readonly number[] = [0x440154, 0x3b528b, 0x21918c, 0x5ec962, 0xfde725];

/** One colour per group tag (Gmsh physical groups, mesh material groups). */
export const TAG_COLORS: readonly number[] = [
    0x6c8ebf, 0xd79b00, 0x82b366, 0xb85450, 0x9673a6, 0x4fa3a5, 0xc7a53a, 0x8a8a8a,
];
