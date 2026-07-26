import type { UfData, UfNote, UfTempo } from './UfData';
import type { NoteRequest } from './TrackPlayer';

export class UfDataParser {
    static parseToNotes(data: UfData, trackIndex: number = 0): (NoteRequest & { startMs: number })[] {
        const project = data.project;
        const track = project.tracks[trackIndex];
        if (!track) return [];

        const tempos = [...project.tempos].sort((a, b) => a.tickPosition - b.tickPosition);
        if (tempos.length === 0) {
            tempos.push({ tickPosition: 0, bpm: 120 });
        }

        return track.notes.map((ufNote: UfNote) => {
            const startMs = this.tickToMs(ufNote.tickOn, tempos);
            const endMs = this.tickToMs(ufNote.tickOff, tempos);
            return {
                lyric: ufNote.lyric,
                note: ufNote.key,
                lengthMs: endMs - startMs,
                startMs
            };
        });
    }

    private static tickToMs(tick: number, tempos: UfTempo[]): number {
        let currentMs = 0;
        let currentTick = 0;
        const ticksPerBeat = 480;

        for (let i = 0; i < tempos.length; i++) {
            const tempo = tempos[i];
            const nextTempo = tempos[i + 1];
            const nextTick = nextTempo ? nextTempo.tickPosition : Infinity;

            if (tick <= nextTick) {
                const elapsedTicks = tick - currentTick;
                currentMs += (elapsedTicks / ticksPerBeat) * (60000 / tempo.bpm);
                return currentMs;
            } else {
                const elapsedTicks = nextTick - currentTick;
                currentMs += (elapsedTicks / ticksPerBeat) * (60000 / tempo.bpm);
                currentTick = nextTick;
            }
        }

        return currentMs;
    }
}
