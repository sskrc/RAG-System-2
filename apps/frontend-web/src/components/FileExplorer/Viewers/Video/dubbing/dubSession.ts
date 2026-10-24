import { mergeCues, planRequest, type TranslatedCue, type TranslationRequest } from '../../Common/subtitleTranslation/translationCues';
import type { UserJob } from '../../../../../services/UserJobService';
import { SpeechError } from '../../../../../lib/speech/speechApi';
import { DubError, type DubFailure } from './dubClient';
import { DubPlayback, type FilmClock } from './dubPlayback';
import { fitLine, lagBefore, placeLines, segmentOf } from './dubPlan';

/**
 * One dub of one video, from the choice of a language to its end
 * (chat-features-2026-10-22.md I4). It starts the film's instrumental (a job
 * the server makes a minute at a time), has the lines translated to the
 * room each cue has, has each read in the voice and fitted to its room,
 * and plays them over the instrumental in step with the video, whose own
 * sound it keeps muted. Nothing is stored: not the translation, not the
 * voices; the instrumentals are the server's for a day and the page's until
 * it closes.
 *
 * It is a plain class, so what it does is tried without a page: what it
 * needs of the world (the server, the audio, the film) comes in as `deps`.
 */

/** The instrumental is made this many seconds at a time (the server's `SEGMENT_SECONDS`). */
export const SEGMENT_SECONDS = 60;
/** The lines are kept this many cues ahead of the one on screen. */
const LINES_AHEAD = 12;
/** What must be voiced before the dub begins: the cues in this many seconds ahead of the playhead. */
const FIRST_LINES_SECONDS = 8;
/** A reading the server refused because another of the user's was going is asked again, this often. */
const BUSY_RETRIES = 6;
const BUSY_WAIT_MS = 1500;
/** How often the dub looks at the film. */
const TICK_MS = 500;

export interface DubDeps {
    start(): Promise<UserJob>;
    cancelJob(id: string): void;
    fetchInstrumental(jobId: string, index: number, signal: AbortSignal): Promise<ArrayBuffer>;
    /** One request to the translation; `false` when the server said it failed. */
    translate(request: TranslationRequest, signal: AbortSignal, onCues: (cues: TranslatedCue[], total: number) => void): Promise<boolean>;
    synthesize(text: string, asked: number, signal: AbortSignal): Promise<Blob>;
    createContext(): AudioContext;
    wait(milliseconds: number): Promise<void>;
}

/** The video as the dub needs it: its clock, and its sound to keep muted. */
export interface FilmElement extends EventTarget {
    currentTime: number;
    playbackRate: number;
    paused: boolean;
    ended: boolean;
    volume: number;
    muted: boolean;
    play(): Promise<void>;
    pause(): void;
}

export type DubPhase = 'idle' | 'preparing' | 'on' | 'waiting' | 'failed';

export interface DubState {
    phase: DubPhase;
    failure: DubFailure | null;
    /** The minutes of the instrumental the server makes, and how many it has made. */
    segments: number;
    ready: number;
    /** The cues translated, and the lines voiced. */
    cues: number;
    lines: number;
    /** The translated lines themselves (what is spoken), for the player's caption to show. */
    spoken: readonly TranslatedCue[];
}

const IDLE: DubState = { phase: 'idle', failure: null, segments: 0, ready: 0, cues: 0, lines: 0, spoken: [] };

/** What the film's events mean for the sound. */
const FILM_EVENTS = ['play', 'pause', 'seeked', 'seeking', 'ratechange', 'waiting', 'playing', 'volumechange', 'ended'] as const;

interface Voiced {
    buffer: AudioBuffer;
    length: number;
    asked: number;
}

export class DubSession {
    private state: DubState = IDLE;
    private readonly listeners = new Set<(state: DubState) => void>();
    private controller = new AbortController();
    private playback: DubPlayback | null = null;
    private context: AudioContext | null = null;
    private film: FilmElement | null = null;
    private jobId: string | null = null;
    private job: UserJob | null = null;
    private cues: TranslatedCue[] = [];
    private total: number | null = null;
    private readonly voiced = new Map<number, Voiced>();
    private readonly placed = new Map<number, number>();
    private readonly fetching = new Set<number>();
    private translating = false;
    private lastAsked = '';
    private voicing = false;
    private stalled = false;
    private resumeWhenReady = false;
    private timer: ReturnType<typeof setInterval> | null = null;
    private active = false;

    constructor(
        private readonly deps: DubDeps,
        private readonly getFilm: () => FilmElement | null,
    ) {}

    getState = (): DubState => this.state;

    /** The job making the instrumental, once begun. */
    getJobId = (): string | null => this.jobId;

    subscribe = (listener: (state: DubState) => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    private set(change: Partial<DubState>) {
        this.state = { ...this.state, ...change };
        for (const listener of this.listeners) listener(this.state);
    }

    private clock = (): FilmClock => {
        const film = this.getFilm();
        return {
            time: film?.currentTime ?? 0,
            rate: film && film.playbackRate > 0 ? film.playbackRate : 1,
            playing: Boolean(film) && !film!.paused && !film!.ended && !this.stalled,
        };
    };

    /** Begins a dub: the film goes silent and waits until the instrumental and the first lines are there. */
    async start() {
        if (this.active) return;
        this.active = true;
        this.controller = new AbortController();
        const film = this.getFilm();
        if (!film) return this.fail('failed');
        this.bind(film);
        this.set({ ...IDLE, phase: 'preparing' });
        this.resumeWhenReady = !film.paused;
        if (this.resumeWhenReady) film.pause();
        film.muted = true;
        try {
            this.context = this.deps.createContext();
            this.playback = new DubPlayback(this.context, this.clock, film.volume);
            const job = await this.deps.start();
            if (!this.active) return this.deps.cancelJob(job.id);
            this.jobId = job.id;
            this.updateJob(job);
        } catch (error) {
            if (!this.active || this.controller.signal.aborted) return;
            this.fail(error instanceof DubError ? error.failure : 'failed');
            return;
        }
        this.timer = setInterval(() => this.tick(), TICK_MS);
        this.pump();
    }

    /** The server's word on the job: the minutes that are done are fetched. */
    updateJob(job: UserJob) {
        if (!this.active || job.id !== this.jobId) return;
        this.job = job;
        const ready = job.outputs.filter((output) => output.ready).length;
        this.set({ segments: job.outputs.length, ready });
        if (job.state === 'failed') return this.fail('separation');
        if (job.state === 'cancelled') return this.fail('failed');
        this.fetchInstrumentals();
    }

    private bind(film: FilmElement) {
        this.film = film;
        for (const name of FILM_EVENTS) film.addEventListener(name, this.onFilm);
    }

    private unbind() {
        for (const name of FILM_EVENTS) this.film?.removeEventListener(name, this.onFilm);
        this.film = null;
    }

    private onFilm = (event: Event) => {
        const film = this.getFilm();
        if (!film || !this.active) return;
        if (event.type === 'waiting') this.stalled = true;
        if (event.type === 'playing' || event.type === 'seeked' || event.type === 'play') this.stalled = false;
        // The film's own sound stays off: the dub is the sound.
        if (!film.muted) film.muted = true;
        if (event.type === 'volumechange') this.playback?.setVolume(film.volume);
        if (event.type === 'play' && this.state.phase === 'preparing') {
            // Asked to play while it is made ready: it plays when ready.
            this.resumeWhenReady = true;
            film.pause();
            return;
        }
        this.playback?.sync();
        this.pump();
    };

    /** Looks at the film: the clocks together, the next things asked for, the film held where the instrumental is not there. */
    private tick() {
        if (!this.active) return;
        const film = this.getFilm();
        if (!film) return;
        if (film !== this.film) {
            // The player switched to another element (the original loaded).
            this.unbind();
            this.bind(film);
            film.muted = true;
            this.playback?.sync();
        }
        this.playback?.correctDrift();
        this.playback?.topUp();
        this.holdOrRelease(film);
        this.pump();
    }

    /** Whether the dub has what the playhead needs: the minute of the instrumental and the lines just ahead. */
    private hasWhatIsNeeded(film: FilmElement): boolean {
        if (!this.playback) return false;
        const done = this.job?.state === 'completed';
        const minute = segmentOf(film.currentTime, SEGMENT_SECONDS);
        const total = this.state.segments;
        if (!this.playback.hasInstrumental(minute) && !(done && minute >= total)) return false;
        return this.cues.every((cue) => cue.fallback || this.voiced.has(cue.index) || cue.start < film.currentTime || cue.start > film.currentTime + FIRST_LINES_SECONDS) && this.cues.length > 0;
    }

    private holdOrRelease(film: FilmElement) {
        const ready = this.hasWhatIsNeeded(film);
        if (ready && (this.state.phase === 'preparing' || this.state.phase === 'waiting')) {
            this.set({ phase: 'on' });
            if (this.resumeWhenReady) {
                this.resumeWhenReady = false;
                void film.play().catch(() => {});
            }
        } else if (!ready && this.state.phase === 'on' && !film.paused) {
            // The playhead reached a minute that is not made yet: the film waits for it.
            this.resumeWhenReady = true;
            this.set({ phase: 'waiting' });
            film.pause();
        }
    }

    /** Asks for what is next: translation, then voices; each one at a time. */
    private pump() {
        if (!this.active || this.state.phase === 'failed') return;
        void this.translateAhead();
        void this.voiceAhead();
    }

    private async translateAhead() {
        if (this.translating) return;
        const film = this.getFilm();
        if (!film) return;
        const request = planRequest(this.cues, this.total, film.currentTime);
        if (!request) return;
        // The same request twice (one that brought nothing new, past the end
        // of the cues) is not asked again.
        const key = JSON.stringify(request);
        if (key === this.lastAsked) return;
        this.lastAsked = key;
        this.translating = true;
        const signal = this.controller.signal;
        try {
            const ok = await this.deps.translate(request, signal, (more, total) => {
                this.total = total;
                this.cues = mergeCues(this.cues, more);
                this.set({ cues: this.cues.length, spoken: this.cues });
            });
            if (!ok && this.active) this.fail('translation');
        } catch (error) {
            if (this.active && !signal.aborted) {
                console.error('Failed to translate the dub:', error);
                this.fail('translation');
            }
        } finally {
            this.translating = false;
        }
        if (this.active) this.pump();
    }

    /** How late the lines voiced before `cue` leave it (seconds): the dub is behind by that much when it comes, and reads it faster to catch up. */
    private lagBefore(cue: TranslatedCue): number {
        const starts = new Map(this.cues.map((item) => [item.index, item.start]));
        const before = [...this.voiced.keys()]
            .filter((index) => index < cue.index)
            .sort((a, b) => a - b)
            .map((index) => ({ start: starts.get(index) ?? 0, length: this.voiced.get(index)!.length }));
        return lagBefore(before, cue.start);
    }

    /** The next cue from the playhead that has a translation and no voice: within a few cues, and not a failed batch's source text. */
    private nextToVoice(time: number): TranslatedCue | null {
        const upcoming = this.cues.filter((cue) => cue.end >= time && !cue.fallback);
        for (const cue of upcoming.slice(0, LINES_AHEAD)) {
            if (!this.voiced.has(cue.index)) return cue;
        }
        return null;
    }

    private async voiceAhead() {
        if (this.voicing) return;
        const film = this.getFilm();
        const playback = this.playback;
        if (!film || !playback) return;
        const cue = this.nextToVoice(film.currentTime);
        if (!cue) return;
        this.voicing = true;
        const signal = this.controller.signal;
        try {
            const room = cue.room ?? Math.max(0.5, cue.end - cue.start);
            const { sound, asked } = await fitLine<{ length: number; buffer: AudioBuffer }>(
                room,
                async (speed) => {
                    const buffer = await this.readLine(cue.text, speed, signal);
                    return { length: buffer.duration, buffer };
                },
                this.lagBefore(cue),
            );
            if (!this.active) return;
            this.voiced.set(cue.index, { buffer: sound.buffer, length: sound.length, asked });
            this.place(playback);
            this.set({ lines: this.voiced.size });
        } catch (error) {
            if (this.active && !signal.aborted) {
                this.fail(error instanceof SpeechError && error.failure === 'unavailable' ? 'unavailable' : 'speech');
            }
        } finally {
            this.voicing = false;
        }
        if (this.active) this.pump();
    }

    private decode(data: ArrayBuffer): Promise<AudioBuffer> {
        if (!this.context) return Promise.reject(new Error('the dub ended'));
        return this.context.decodeAudioData(data);
    }

    /** One reading of a line, decoded; a refusal for another reading of the user's is waited out. */
    private async readLine(text: string, speed: number, signal: AbortSignal): Promise<AudioBuffer> {
        for (let attempt = 0; ; attempt += 1) {
            try {
                const blob = await this.deps.synthesize(text, speed, signal);
                return await this.decode(await blob.arrayBuffer());
            } catch (error) {
                const busy = error instanceof SpeechError && error.failure === 'busy';
                if (!busy || attempt >= BUSY_RETRIES || signal.aborted) throw error;
                await this.deps.wait(BUSY_WAIT_MS);
            }
        }
    }

    /** Puts every voiced line where `placeLines` says, moving the ones that shifted. */
    private place(playback: DubPlayback) {
        const order = [...this.voiced.keys()].sort((a, b) => a - b);
        const byIndex = new Map(this.cues.map((cue) => [cue.index, cue]));
        const lines = order.map((index) => ({ start: byIndex.get(index)?.start ?? 0, length: this.voiced.get(index)!.length }));
        const placed = placeLines(lines);
        order.forEach((index, at) => {
            const begin = placed[at].begin;
            const voiced = this.voiced.get(index)!;
            if (!this.placed.has(index)) playback.addLine(index, begin, voiced.buffer);
            else if (this.placed.get(index) !== begin) playback.moveLine(index, begin);
            this.placed.set(index, begin);
        });
    }

    /** The minutes of the instrumental that are done and not fetched, the playhead's first. */
    private fetchInstrumentals() {
        const job = this.job;
        const playback = this.playback;
        const film = this.getFilm();
        if (!job || !playback || !film) return;
        const here = segmentOf(film.currentTime, SEGMENT_SECONDS);
        const wanted = job.outputs
            .map((output, index) => ({ output, index }))
            .filter(({ output, index }) => output.ready && !this.fetching.has(index) && !playback.hasInstrumental(index))
            .sort((a, b) => ((a.index < here ? 1e6 : 0) + a.index) - ((b.index < here ? 1e6 : 0) + b.index));
        const next = wanted[0];
        // One at a time: the minutes come in the order the playhead needs them.
        if (!next || this.fetching.size > 0) return;
        this.fetching.add(next.index);
        void (async () => {
            const signal = this.controller.signal;
            try {
                const data = await this.deps.fetchInstrumental(job.id, next.index, signal);
                const buffer = await this.decode(data);
                if (this.active) playback.addInstrumental(next.index, next.index * SEGMENT_SECONDS, buffer);
            } catch (error) {
                if (this.active && !signal.aborted) {
                    console.error('Failed to fetch the instrumental:', error);
                    this.fail('separation');
                }
            } finally {
                this.fetching.delete(next.index);
            }
            if (this.active) this.fetchInstrumentals();
        })();
    }

    private fail(failure: DubFailure) {
        if (!this.active || this.state.phase === 'failed') return;
        this.set({ phase: 'failed', failure });
        this.teardown(true);
    }

    /** Ends the dub: the sound is let go of, the film's own sound comes back, a job still making the instrumental is stopped. */
    stop() {
        if (!this.active && this.state.phase === 'idle') return;
        this.teardown(false);
        this.set({ ...IDLE });
    }

    private teardown(keepState: boolean) {
        const film = this.getFilm() ?? this.film;
        this.active = false;
        this.controller.abort();
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this.unbind();
        void this.playback?.close();
        this.playback = null;
        this.context = null;
        if (film) film.muted = film.volume === 0;
        if (this.jobId && (!this.job || this.job.state === 'pending' || this.job.state === 'running')) this.deps.cancelJob(this.jobId);
        this.jobId = null;
        this.job = null;
        this.cues = [];
        this.total = null;
        this.voiced.clear();
        this.placed.clear();
        this.fetching.clear();
        this.translating = false;
        this.lastAsked = '';
        this.voicing = false;
        this.stalled = false;
        this.resumeWhenReady = false;
        if (!keepState) this.state = IDLE;
    }
}
