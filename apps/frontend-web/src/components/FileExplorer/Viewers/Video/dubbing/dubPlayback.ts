import { clockAt, dueSounds, SCHEDULE_AHEAD, type Timed } from './dubPlan';

/**
 * Plays a dub with Web Audio (chat-features-2026-10-22.md I4): the film's
 * instrumental, a minute at a time, and each dubbed line at its place, all on
 * the one audio clock. A playhead (the film's second, and the clock's at that
 * moment) is the anchor every sound's start is worked from, so the minutes
 * of the instrumental join without a gap and the lines sit where `dubPlan`
 * put them; the anchor is set again when the video plays, seeks or changes
 * its rate, and when the two clocks have drifted apart.
 *
 * Nothing here is kept: the buffers are of the page and go with it.
 */

/** The film as the player says it now. */
export interface FilmClock {
    time: number;
    rate: number;
    playing: boolean;
}

/** The instrumental is a little under the voice's level, which the dub's lines have to carry over it. */
export const INSTRUMENTAL_LEVEL = 0.75;
/** A little ahead of now for the first sound after a (re)start, so none begins late. */
const START_LEAD = 0.06;
/** The clocks that differ by more than this are put together again. */
export const DRIFT_LIMIT = 0.15;

interface Sound extends Timed {
    buffer: AudioBuffer;
    bus: 'instrumental' | 'voice';
}

export class DubPlayback {
    private readonly sounds = new Map<string, Sound>();
    private readonly started = new Map<string, AudioBufferSourceNode>();
    private readonly instrumental: GainNode;
    private readonly voice: GainNode;
    private anchor: { film: number; clock: number; rate: number } | null = null;

    constructor(
        private readonly context: AudioContext,
        private readonly film: () => FilmClock,
        volume: number,
    ) {
        this.instrumental = context.createGain();
        this.voice = context.createGain();
        this.instrumental.connect(context.destination);
        this.voice.connect(context.destination);
        this.setVolume(volume);
    }

    /** The output level, the player's volume (the film's own sound is muted). */
    setVolume(volume: number) {
        const level = Math.min(1, Math.max(0, volume));
        this.instrumental.gain.value = level * INSTRUMENTAL_LEVEL;
        this.voice.gain.value = level;
    }

    /** The minute `index` of the instrumental, beginning at `begin` seconds of the film. */
    addInstrumental(index: number, begin: number, buffer: AudioBuffer) {
        this.add({ key: `i${index}`, begin, length: buffer.duration, buffer, bus: 'instrumental' });
    }

    /** A dubbed line, beginning at `begin` seconds of the film. */
    addLine(index: number, begin: number, buffer: AudioBuffer) {
        this.add({ key: `v${index}`, begin, length: buffer.duration, buffer, bus: 'voice' });
    }

    /** A line that moved (the one before it ran on): it sounds where it is now. */
    moveLine(index: number, begin: number) {
        const line = this.sounds.get(`v${index}`);
        if (!line || line.begin === begin) return;
        line.begin = begin;
        // Not begun yet: it is put on the clock again at its new place.
        this.started.get(line.key)?.stop();
        this.started.delete(line.key);
        this.topUp();
    }

    private add(sound: Sound) {
        this.sounds.set(sound.key, sound);
        this.topUp();
    }

    /** Whether the instrumental minute `index` is here. */
    hasInstrumental(index: number): boolean {
        return this.sounds.has(`i${index}`);
    }

    /** Stops every sound and, if the video is playing, puts what is due on the clock again from the playhead. */
    sync() {
        this.stopSounds();
        this.anchor = null;
        const film = this.film();
        if (!film.playing) return;
        void this.context.resume();
        this.anchor = { film: film.time, clock: this.context.currentTime + START_LEAD, rate: film.rate };
        this.topUp();
    }

    /** Puts on the clock what became due since (a sound that arrived, the window moving on). */
    topUp() {
        const anchor = this.anchor;
        if (!anchor) return;
        const film = this.film();
        const due = dueSounds([...this.sounds.values()], film.time, SCHEDULE_AHEAD * Math.max(1, film.rate));
        for (const item of due) {
            if (this.started.has(item.key)) continue;
            const sound = this.sounds.get(item.key);
            if (!sound) continue;
            const source = this.context.createBufferSource();
            source.buffer = sound.buffer;
            source.playbackRate.value = anchor.rate;
            source.connect(sound.bus === 'instrumental' ? this.instrumental : this.voice);
            const when = clockAt(item.at, anchor.film, anchor.clock, anchor.rate);
            // A sound that was due already (the clock moved on while it was made) begins from where it would be now.
            const late = Math.max(0, this.context.currentTime - when);
            source.start(Math.max(when, this.context.currentTime), item.offset + late * anchor.rate);
            this.started.set(item.key, source);
        }
    }

    /** How far the audio clock is from the film's: positive when the sound is ahead. */
    drift(): number {
        const anchor = this.anchor;
        if (!anchor) return 0;
        const heard = anchor.film + (this.context.currentTime - anchor.clock) * anchor.rate;
        return heard - this.film().time;
    }

    /** Puts the clocks together again when they have drifted apart. Returns whether it did. */
    correctDrift(): boolean {
        if (!this.anchor || Math.abs(this.drift()) <= DRIFT_LIMIT) return false;
        this.sync();
        return true;
    }

    private stopSounds() {
        for (const source of this.started.values()) {
            try {
                source.stop();
            } catch {
                // Not begun yet, or already ended: nothing sounds.
            }
            source.disconnect();
        }
        this.started.clear();
    }

    /** Stops and lets go of everything, the context too. */
    async close() {
        this.stopSounds();
        this.sounds.clear();
        this.anchor = null;
        try {
            await this.context.close();
        } catch {
            // Already closed.
        }
    }
}
