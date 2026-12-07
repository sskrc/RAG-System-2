/**
 * The colours the Perfetto timeline paints with.
 *
 * Drawing data, not chrome: a slice's hue only tells names apart (the same name
 * always gets the same one), on the fixed `STAGE.ground`, so they do not follow the
 * theme.
 */
import { STAGE } from '../../Common/viewerPalette';

export const TIMELINE_GROUND = STAGE.ground;
export const TIMELINE_INK = '#10131a';
export const TIMELINE_LANE = '#14161d';
export const TIMELINE_LABEL = '#c9ceda';
export const TIMELINE_SELECT = '#ffffff';

const cache = new Map<string, string>();

function hash(name: string): number {
    let h = 2166136261;
    for (let i = 0; i < name.length; i++) {
        h ^= name.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

/** A fill for the slices named `name`. */
export function sliceFill(name: string): string {
    let c = cache.get(name);
    if (!c) {
        const h = hash(name);
        c = `hsl(${h % 360} 55% ${58 + ((h >>> 9) % 14)}%)`;
        if (cache.size > 20000) cache.clear();
        cache.set(name, c);
    }
    return c;
}
