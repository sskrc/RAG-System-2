/**
 * The colours the motion-capture viewer draws its subject with. A skeleton and
 * a cloud of markers sit on the fixed media ground, so these follow no theme.
 */
export const MOTION_COLORS = {
    /** A bone, or the line a skeleton is drawn with. */
    bone: 0x7dd3fc,
    /** A joint of a skeleton. */
    joint: 0xfde68a,
    /** A marker of a C3D file. */
    marker: 0xa7f3d0,
} as const;
