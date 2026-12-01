/**
 * Which way a 3D viewer looks at its subject when it is asked one
 * (`PreviewOpenAt.view`: the chat's `view_file`, chat-view-file-as-image-2026-12-01.md):
 * the direction from what it looks at to the camera, y up. `null` for no
 * view, or one it does not know (the viewer keeps its own).
 */
const VIEW_DIRECTIONS: Readonly<Record<string, readonly [number, number, number]>> = {
    front: [0, 0, 1],
    back: [0, 0, -1],
    left: [-1, 0, 0],
    right: [1, 0, 0],
    // A hair off the axis: a camera straight above has no "up" to turn by.
    top: [0, 1, 0.0001],
    bottom: [0, -1, 0.0001],
    iso: [1, 0.8, 1],
};

export const viewDirection = (view: string | undefined): [number, number, number] | null => {
    const direction = view ? VIEW_DIRECTIONS[view.trim().toLowerCase()] : undefined;
    if (!direction) return null;
    const length = Math.hypot(...direction);
    return [direction[0] / length, direction[1] / length, direction[2] / length];
};

/**
 * Where the camera goes to look at `target` from `view`, as far from it as
 * `from` is: the viewer's own framing, turned. `null` when there is no such view.
 */
export const cameraFor = (
    view: string | undefined,
    target: readonly [number, number, number],
    from: readonly [number, number, number],
): [number, number, number] | null => {
    const direction = viewDirection(view);
    if (!direction) return null;
    const distance = Math.hypot(from[0] - target[0], from[1] - target[1], from[2] - target[2]);
    return [target[0] + direction[0] * distance, target[1] + direction[1] * distance, target[2] + direction[2] * distance];
};
