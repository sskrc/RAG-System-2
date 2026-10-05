/**
 * The Orientation the media info sheet shows for a photo, with the turns made
 * in the open preview (a CSS rotation; the server rewrites the EXIF tag in the
 * background).
 */

const ORIENTATION_DEGREES_BY_LABEL: Record<string, number> = {
    'Horizontal (normal)': 0,
    'Mirror horizontal': 0,
    'Rotate 180': 180,
    'Mirror vertical': 0,
    'Mirror horizontal and rotate 270 CW': 270,
    'Rotate 90 CW': 90,
    'Mirror horizontal and rotate 90 CW': 90,
    'Rotate 270 CW': 270,
};

const ORIENTATION_NUMERIC_DEGREES: Record<string, number> = {
    '1': 0, '2': 0, '3': 180, '4': 0, '5': 270, '6': 90, '7': 90, '8': 270,
};

const ORIENTATION_LABEL_BY_DEGREES = ['Horizontal (normal)', 'Rotate 90 CW', 'Rotate 180', 'Rotate 270 CW'];

export const applySessionRotationToOrientation = (
    base: string | null | undefined,
    deltaDegrees: number,
): string | null | undefined => {
    if (!deltaDegrees) return base;
    const trimmed = base?.trim() ?? '';
    const baseDegrees = ORIENTATION_DEGREES_BY_LABEL[trimmed]
        ?? ORIENTATION_NUMERIC_DEGREES[trimmed]
        ?? 0;
    const total = (((baseDegrees + deltaDegrees) % 360) + 360) % 360;
    return ORIENTATION_LABEL_BY_DEGREES[Math.round(total / 90) % 4];
};

/**
 * `current` is the orientation the sheet has now; `sessionBase` the one the
 * photo had before this session's first turn. With turns in the session they
 * are added to the base, never to `current`: once the server has rotated the
 * photo and the detail is fetched again, `current` already includes them, and
 * adding them a second time doubled the turn (PA-148).
 */
export const displayedOrientation = (
    current: string | null | undefined,
    sessionBase: string | null | undefined,
    sessionDegrees: number,
): string | null | undefined =>
    sessionDegrees ? applySessionRotationToOrientation(sessionBase, sessionDegrees) : current;
