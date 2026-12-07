// Colours that are the data of the game-data drawings: the ink of a track plan on its fixed ground,
// and the colour a map tile id gets (the tile graphics are not read).

/** A layout is drawn on a fixed dark ground in both themes: straight and curved track, turnouts, the rest. */
export const LAYOUT_COLORS = { ground: '#1b2330', track: '#e6edf3', turnout: '#f2994a', other: '#6fb7ff' } as const;

/** A tile id as a colour: the hue steps by the golden angle so that neighbouring ids differ. */
export function tileColor(id: number): [number, number, number] {
    if (id === 0) return [27, 35, 48];
    const h = (id * 137.508) % 360, s = 0.55, l = 0.55;
    const a = s * Math.min(l, 1 - l);
    const f = (n: number): number => {
        const k = (n + h / 30) % 12;
        return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
}
