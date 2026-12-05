// Outlines of the pad shapes the board formats share.

/** A stadium (an oval pad) of width `w` and height `h` centred on the origin, as a polygon. */
export function pillOutline(w: number, h: number): number[] {
    const hw = w / 2;
    const hh = h / 2;
    const r = Math.min(hw, hh);
    const steps = 10;
    const out: number[] = [];
    const horizontal = hw >= hh;
    const cx = horizontal ? hw - r : 0;
    const cy = horizontal ? 0 : hh - r;
    for (let i = 0; i <= steps; i++) {
        const a = -Math.PI / 2 + (Math.PI * i) / steps;
        const dx = r * Math.cos(a);
        const dy = r * Math.sin(a);
        out.push(horizontal ? cx + dx : dy, horizontal ? dy : cy + dx);
    }
    for (let i = 0; i <= steps; i++) {
        const a = Math.PI / 2 + (Math.PI * i) / steps;
        const dx = r * Math.cos(a);
        const dy = r * Math.sin(a);
        out.push(horizontal ? -cx + dx : dy, horizontal ? dy : -cy + dx);
    }
    return out;
}
