// Time arithmetic shared by the project parsers.

/** `1001/30000s`, `10s`, `3.5s`, `600` -> seconds. */
export function parseRationalSeconds(value: string | undefined): number {
    if (!value) return 0;
    const m = /^\s*(-?[0-9.]+)(?:\/([0-9.]+))?s?\s*$/.exec(value);
    if (!m) return 0;
    const a = Number.parseFloat(m[1]);
    const b = m[2] ? Number.parseFloat(m[2]) : 1;
    return b !== 0 && Number.isFinite(a) && Number.isFinite(b) ? a / b : 0;
}

/** `HH:MM:SS:FF` (or `;` before the frames for drop frame) -> seconds at `fps`. */
export function timecodeToSeconds(tc: string, fps: number): number {
    const m = /^(\d+):(\d+):(\d+)([:;.])(\d+)$/.exec(tc.trim());
    if (!m) return 0;
    const [h, mi, s, , f] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4], Number(m[5])];
    const nominal = Math.round(fps);
    if (m[4] === ';' && nominal === 30) {
        // Drop frame: frames 0 and 1 are skipped at each minute except every tenth.
        const totalMinutes = h * 60 + mi;
        const frames = (h * 3600 + mi * 60 + s) * 30 + f - 2 * (totalMinutes - Math.floor(totalMinutes / 10));
        return (frames * 1001) / 30000;
    }
    return h * 3600 + mi * 60 + s + f / (fps > 0 ? fps : nominal || 1);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Ruler / detail label: `m:ss`, `h:mm:ss`, with tenths when `fine`. */
export function formatTime(seconds: number, fine = false): string {
    const neg = seconds < 0;
    const t = Math.abs(seconds);
    const total = Math.floor(t);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const frac = fine ? `.${Math.floor((t - total) * 10)}` : '';
    const body = h > 0 ? `${h}:${pad(m)}:${pad(s)}${frac}` : `${m}:${pad(s)}${frac}`;
    return neg ? `-${body}` : body;
}
