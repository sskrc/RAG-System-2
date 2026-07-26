export interface TempoEvent {
    tickPosition: number;
    bpm: number;
}

/**
 * Piecewise tick <-> seconds conversion that honours every tempo change,
 * not just the first one.
 */
export class TempoMap {
    private segments: { tick: number; sec: number; bpm: number }[] = [];

    constructor(tempos: TempoEvent[], private ppq: number = 480) {
        const sorted = (tempos ?? [])
            .filter(t => t && t.bpm > 0)
            .sort((a, b) => a.tickPosition - b.tickPosition);

        if (sorted.length === 0 || sorted[0].tickPosition > 0) {
            sorted.unshift({ tickPosition: 0, bpm: sorted[0]?.bpm ?? 120 });
        }

        let sec = 0;
        let prevTick = 0;
        let prevBpm = sorted[0].bpm;
        for (const t of sorted) {
            sec += ((t.tickPosition - prevTick) / this.ppq) * (60 / prevBpm);
            const last = this.segments[this.segments.length - 1];
            if (last && last.tick === t.tickPosition) {
                last.bpm = t.bpm; // later event at the same tick wins
            } else {
                this.segments.push({ tick: t.tickPosition, sec, bpm: t.bpm });
            }
            prevTick = t.tickPosition;
            prevBpm = t.bpm;
        }
    }

    tickToSec(tick: number): number {
        let seg = this.segments[0];
        for (const s of this.segments) {
            if (s.tick <= tick) seg = s;
            else break;
        }
        return seg.sec + ((tick - seg.tick) / this.ppq) * (60 / seg.bpm);
    }

    secToTick(sec: number): number {
        let seg = this.segments[0];
        for (const s of this.segments) {
            if (s.sec <= sec) seg = s;
            else break;
        }
        return seg.tick + (sec - seg.sec) * this.ppq * (seg.bpm / 60);
    }
}
