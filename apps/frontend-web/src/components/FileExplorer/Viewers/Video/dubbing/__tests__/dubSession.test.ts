import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DubSession, type DubDeps, type FilmElement } from '../dubSession';
import { DubError } from '../dubClient';
import { SpeechError } from '../../../../../../lib/speech/speechError';
import type { TranslatedCue, TranslationRequest } from '../../../Common/subtitleTranslation/translationCues';
import type { UserJob } from '../../../../../../services/UserJobService';

class FakeFilm extends EventTarget implements FilmElement {
    currentTime = 0;
    playbackRate = 1;
    paused = true;
    ended = false;
    volume = 1;
    muted = false;
    played = 0;
    play() {
        this.paused = false;
        this.played += 1;
        this.dispatchEvent(new Event('play'));
        return Promise.resolve();
    }
    pause() {
        this.paused = true;
        this.dispatchEvent(new Event('pause'));
    }
}

const cue = (index: number, start: number, room: number, extra: Partial<TranslatedCue> = {}): TranslatedCue => ({
    index,
    last: index,
    start,
    end: start + 2,
    text: `line ${index}`,
    fallback: false,
    room,
    ...extra,
});

const job = (ready: boolean[], state: UserJob['state'] = 'running'): UserJob => ({
    id: 'job1',
    kind: 'dubbing',
    state,
    error: null,
    progress: 0,
    stage: null,
    created_at: 0,
    source_name: 'film.mp4',
    outputs: ready.map((isReady, index) => ({ name: `instrumental-${index}.wav`, uuid: null, ready: isReady })),
    save_to_storage: false,
    warnings: [],
});

interface Kit {
    deps: DubDeps;
    film: FakeFilm;
    session: DubSession;
    calls: { translate: TranslationRequest[]; synthesize: { text: string; asked: number }[]; cancelled: string[]; fetched: number[]; started: number };
    context: { sources: { started: number[] }[]; closed: boolean };
}

/** A session over stand-ins: the server answers at once, a line is 4 s at speed 1 (and shortens as measured), a sound is as long as its bytes. */
const kit = (options: { cues?: TranslatedCue[]; translateOk?: boolean; synthesizeError?: Error; start?: () => Promise<UserJob> } = {}): Kit => {
    const film = new FakeFilm();
    const calls: Kit['calls'] = { translate: [], synthesize: [], cancelled: [], fetched: [], started: 0 };
    const context = { sources: [] as { started: number[] }[], closed: false };
    const audio = {
        currentTime: 5,
        destination: {},
        resume: async () => {},
        close: async () => {
            context.closed = true;
        },
        createGain: () => ({ gain: { value: 1 }, connect: () => {} }),
        createBufferSource: () => {
            const record = { started: [] as number[] };
            context.sources.push(record);
            return {
                buffer: null,
                playbackRate: { value: 1 },
                connect: () => {},
                disconnect: () => {},
                start: (when: number) => record.started.push(when),
                stop: () => {},
            };
        },
        // A sound is as long, in seconds, as its bytes are in thousands.
        decodeAudioData: async (data: ArrayBuffer) => ({ duration: data.byteLength / 1000 }),
    };
    const cues = options.cues ?? [cue(0, 0, 3.8), cue(1, 4, 3.8)];
    const deps: DubDeps = {
        start: options.start ?? (async () => {
            calls.started += 1;
            return job([false, false]);
        }),
        cancelJob: (id) => calls.cancelled.push(id),
        fetchInstrumental: async (_job, index) => {
            calls.fetched.push(index);
            return new ArrayBuffer(60_000);
        },
        translate: async (request, _signal, onCues) => {
            calls.translate.push(request);
            if (options.translateOk === false) return false;
            if (calls.translate.length === 1) onCues(cues, cues.length);
            return true;
        },
        synthesize: async (text, asked) => {
            if (options.synthesizeError) throw options.synthesizeError;
            calls.synthesize.push({ text, asked });
            const length = 4 / (asked <= 1 ? asked : 1 + (asked - 1) * 0.8);
            return new Blob([new Uint8Array(Math.round(length * 1000))]);
        },
        createContext: () => audio as unknown as AudioContext,
        wait: async () => {},
    };
    const session = new DubSession(deps, () => film);
    return { deps, film, session, calls, context };
};

const settle = async () => {
    for (let round = 0; round < 6; round += 1) await vi.advanceTimersByTimeAsync(600);
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('a dub from the choice of a language to its end', () => {
    it('keeps the film silent and waiting, then lets it play when the instrumental and the first lines are there', async () => {
        const { session, film, calls } = kit();
        film.paused = false;
        await session.start();
        expect(film.muted).toBe(true);
        expect(film.paused).toBe(true);
        expect(session.getState().phase).toBe('preparing');
        await settle();
        expect(calls.translate[0]).toEqual({ at: 0, count: 20 });
        // Each line is read at speed 1, and again faster when it ran over its room (4 s in 3.8 s).
        expect(calls.synthesize.map((call) => call.asked)).toEqual([1, expect.closeTo(1.07, 1), 1, expect.closeTo(1.07, 1)]);
        expect(session.getState().phase).toBe('preparing');
        expect(film.played).toBe(0);

        session.updateJob(job([true, false]));
        await settle();
        expect(calls.fetched).toEqual([0]);
        expect(session.getState()).toMatchObject({ phase: 'on', segments: 2, ready: 1, cues: 2, lines: 2 });
        expect(film.played).toBe(1);
        session.stop();
    });

    it('catches up: a line after one that ran on is read faster than 1.3, to end by its own cue', async () => {
        // Each line is 4 s at speed 1. The first has 2 s (asked 1.3, 3.2 s heard), so the second, due at 2.5 s, begins at 3.35 s:
        // 0.85 s late, and it is read to the 1.15 s that are left it, at more than 1.3.
        const { session, calls } = kit({ cues: [cue(0, 0, 2), cue(1, 2.5, 2)] });
        await session.start();
        await settle();
        const asked = calls.synthesize.map((call) => call.asked);
        expect(asked.slice(0, 2)).toEqual([1, 1.3]);
        expect(asked[3]).toBeGreaterThan(1.3);
        expect(asked[3]).toBeLessThanOrEqual(1.6);
        session.stop();
    });

    it('does not play a film that was not playing', async () => {
        const { session, film } = kit();
        await session.start();
        session.updateJob(job([true, false]));
        await settle();
        expect(session.getState().phase).toBe('on');
        expect(film.played).toBe(0);
        session.stop();
    });

    it('holds the film where the instrumental is not made yet, and goes on when it is', async () => {
        const { session, film } = kit({ cues: [cue(0, 0, 3.8), cue(1, 70, 3.8)] });
        await session.start();
        session.updateJob(job([true, false]));
        await settle();
        expect(session.getState().phase).toBe('on');
        await film.play();
        film.currentTime = 65; // the second minute, not made
        await settle();
        expect(session.getState().phase).toBe('waiting');
        expect(film.paused).toBe(true);
        session.updateJob(job([true, true]));
        await settle();
        expect(session.getState().phase).toBe('on');
        expect(film.paused).toBe(false);
        session.stop();
    });

    it('asks for the cues where the playhead went after a seek', async () => {
        const { session, film, calls } = kit();
        await session.start();
        await settle();
        film.currentTime = 500;
        film.dispatchEvent(new Event('seeked'));
        await settle();
        expect(calls.translate.at(-1)).toEqual({ at: 500, count: 20 });
        session.stop();
    });

    it('keeps the film muted when the player sets its volume, and follows the volume', async () => {
        const { session, film } = kit();
        await session.start();
        film.muted = false;
        film.volume = 0.3;
        film.dispatchEvent(new Event('volumechange'));
        expect(film.muted).toBe(true);
        session.stop();
        expect(film.muted).toBe(false);
    });

    it('does not read a batch the server could only give back as the source text', async () => {
        const { session, calls } = kit({ cues: [cue(0, 0, 3.8, { fallback: true }), cue(1, 4, 9)] });
        await session.start();
        await settle();
        expect(calls.synthesize.map((call) => call.text)).toEqual(['line 1']);
        session.stop();
    });
});

describe('when a dub cannot go on', () => {
    it('says why the job did not begin, and leaves the film as it was', async () => {
        for (const failure of ['busy', 'unavailable', 'too_long'] as const) {
            const { session, film } = kit({ start: async () => Promise.reject(new DubError(failure)) });
            await session.start();
            expect(session.getState()).toMatchObject({ phase: 'failed', failure });
            expect(film.muted).toBe(false);
            session.stop();
            expect(session.getState().phase).toBe('idle');
        }
    });

    it('says the translation failed, or the speech', async () => {
        const translation = kit({ translateOk: false });
        await translation.session.start();
        await settle();
        expect(translation.session.getState()).toMatchObject({ phase: 'failed', failure: 'translation' });

        const speech = kit({ synthesizeError: new SpeechError('failed') });
        await speech.session.start();
        await settle();
        expect(speech.session.getState()).toMatchObject({ phase: 'failed', failure: 'speech' });

        const gone = kit({ synthesizeError: new SpeechError('unavailable') });
        await gone.session.start();
        await settle();
        expect(gone.session.getState().failure).toBe('unavailable');
    });

    it('fails when the job does, and stops a job still making the instrumental when the dub ends', async () => {
        const failing = kit();
        await failing.session.start();
        failing.session.updateJob(job([false, false], 'failed'));
        expect(failing.session.getState()).toMatchObject({ phase: 'failed', failure: 'separation' });

        const running = kit();
        await running.session.start();
        running.session.updateJob(job([true, false]));
        running.session.stop();
        expect(running.calls.cancelled).toEqual(['job1']);
        expect(running.context.closed).toBe(true);

        const done = kit();
        await done.session.start();
        done.session.updateJob(job([true, true], 'completed'));
        done.session.stop();
        expect(done.calls.cancelled).toEqual([]);
    });

    it('does not start twice, and ignores the news of another job', async () => {
        const { session, calls } = kit();
        await session.start();
        await session.start();
        expect(calls.started).toBe(1);
        session.updateJob({ ...job([true, true]), id: 'other' });
        expect(session.getState().ready).toBe(0);
        session.stop();
    });
});
