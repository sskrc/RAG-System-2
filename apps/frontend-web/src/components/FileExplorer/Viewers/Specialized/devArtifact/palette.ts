/**
 * The colours the flame graph paints with.
 *
 * Drawing data, not chrome: a box's hue only tells functions apart (the same
 * name always gets the same one, so a function is recognisable across zoom
 * levels), in the warm range flame graphs use. They sit on the fixed
 * `STAGE.ground`, so they do not follow the theme.
 */
import { STAGE } from '../../Common/viewerPalette';

export const FLAME_GROUND = STAGE.ground;
export const FLAME_INK = '#1b1b1b';
export const FLAME_DIM_INK = '#8a8a96';
export const FLAME_SELECT = '#8ab4ff';

const cache = new Map<string, string>();

function hash(name: string): number {
    let h = 2166136261;
    for (let i = 0; i < name.length; i++) {
        h ^= name.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

/** A warm fill for `name`; a muted one when a search is active and the box does not match. */
export function flameFill(name: string, dim: boolean): string {
    const key = dim ? `d${name}` : name;
    let c = cache.get(key);
    if (!c) {
        const h = hash(name);
        const hue = 8 + (h % 48);
        const light = 58 + ((h >>> 8) % 14);
        c = dim ? `hsl(${hue} 12% 26%)` : `hsl(${hue} 78% ${light}%)`;
        if (cache.size > 20000) cache.clear();
        cache.set(key, c);
    }
    return c;
}
