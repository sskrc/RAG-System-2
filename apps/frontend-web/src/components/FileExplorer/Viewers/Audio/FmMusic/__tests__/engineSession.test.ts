import { describe, expect, it } from 'vitest';
import { EngineSession } from '../engineSession';
import { FmEngineError } from '../engineCore';
import { BLOCK_FRAMES, DEFAULT_LOOPS, MAX_LOOPS, MAX_SEEK_SEC, MEASURE_MAX_TICKS, SKIP_STEP_SEC, type PcmMessage, type WorkerEvent } from '../engine-protocol';
import { FAKE_LOOP_FRAMES, FAKE_RATE, FakeCore } from './fakeCore';

const SONG = new Uint8Array([1, 2, 3]);

function setup(options: { silent?: boolean; core?: FakeCore } = {}) {
    const core = options.core ?? new FakeCore();
    const events: WorkerEvent[] = [];
    const pcm: PcmMessage[] = [];
    // A message that carries a transfer list is received as a copy and the sender's buffers are detached,
    // as postMessage does: a session that reads a buffer after sending it finds it empty.
    const received = <T>(message: T, transfer?: Transferable[]): T => (transfer?.length ? structuredClone(message, { transfer }) : message);
    const session = new EngineSession(core, { post: (event, transfer) => events.push(received(event, transfer)) });
    if (!options.silent) session.setPcm({ post: (message, transfer) => pcm.push(received(message, transfer)) });
    /** Runs units until the session has nothing to do; returns how many. */
    const drain = (limit = 10000): number => {
        let n = 0;
        while (session.step()) {
            if (++n > limit) throw new Error('the session never went idle');
        }
        return n;
    };
    const load = (epoch = 1, loops = 2) => {
        session.handle({ type: 'load', epoch, song: SONG, files: [], loops });
        drain();
    };
    const blocks = () => events.filter((e): e is Extract<WorkerEvent, { type: 'block' }> => e.type === 'block');
    return { core, events, pcm, session, drain, load, blocks };
}

describe('EngineSession: loading', () => {
    it('loads, measures the song and says what it found', () => {
        const { events, load } = setup();
        load(7, 2);
        const loaded = events.find((e) => e.type === 'loaded');
        expect(loaded).toMatchObject({ type: 'loaded', epoch: 7, measure: { result: 'loops', frames: 2 * FAKE_LOOP_FRAMES } });
    });

    it('answers a refused song with load-failed and then makes no blocks', () => {
        const core = new FakeCore();
        core.failLoad = new FmEngineError('format', 'not PMD');
        const { events, load, blocks } = setup({ core });
        load(1);
        expect(events.find((e) => e.type === 'load-failed')).toMatchObject({ epoch: 1, code: 'format' });
        expect(blocks()).toHaveLength(0);
    });

    it('takes the rhythm ROM the first time only (the engine keeps it for the songs after)', () => {
        const { core, session, drain } = setup();
        session.handle({ type: 'load', epoch: 1, song: SONG, files: [], rhythmRom: new Uint8Array(8192), loops: 1 });
        drain();
        // the rewind of a seek loads the song again: without the ROM, which the engine still has
        session.handle({ type: 'seek', epoch: 2, sec: 0 });
        drain();
        expect(core.calls.filter((c) => c.startsWith('load'))).toEqual(['load:rom', 'load']);
    });

    it('names the chip cores the first time only, and the song says what it plays on', () => {
        const { core, session, drain, events } = setup();
        session.handle({ type: 'load', epoch: 1, song: SONG, files: [], core: { chip: 'libopna' }, loops: 1 });
        drain();
        session.handle({ type: 'seek', epoch: 2, sec: 0 });
        drain();
        expect(core.calls.filter((c) => c.startsWith('load'))).toEqual(['load:core=libopna/', 'load']);
        expect(events.find((e) => e.type === 'loaded')).toMatchObject({ info: { core: { chip: 'libopna', ssg: 'libopna' } } });
        // a load that names a core that is refused is a refused song
        const refused = setup();
        refused.core.failLoad = new FmEngineError('arg', 'ymfm SSG on libopna');
        refused.session.handle({ type: 'load', epoch: 1, song: SONG, files: [], core: { chip: 'libopna', ssg: 'ymfm' }, loops: 1 });
        refused.drain();
        expect(refused.events.find((e) => e.type === 'load-failed')).toMatchObject({ code: 'arg' });
    });
});

describe('EngineSession: the stream', () => {
    it('gives the engine the track the person chose on the first load and on the load again that a seek back makes (the track stays with the song)', () => {
        const { core, session, drain, events } = setup();
        session.handle({ type: 'load', epoch: 1, song: SONG, files: [], loops: 2, track: 3 });
        drain();
        expect(core.calls.filter((c) => c.startsWith('load'))).toEqual(['load:track=3']);
        // far enough along that a seek back has to load the song again
        session.handleConsumed({ type: 'consumed', epoch: 1, frame: 0 });
        session.handle({ type: 'seek', epoch: 2, sec: 1 });
        drain();
        session.handle({ type: 'seek', epoch: 3, sec: 0 });
        drain();
        expect(events.some((e) => e.type === 'seeked' && e.epoch === 3)).toBe(true);
        expect(core.calls.filter((c) => c.startsWith('load'))).toEqual(['load:track=3', 'load:track=3']);
        // a load with no track is the first track, whatever the song before had
        session.handle({ type: 'load', epoch: 4, song: SONG, files: [], loops: 2 });
        drain();
        expect(core.calls.filter((c) => c.startsWith('load')).at(-1)).toBe('load');
    });

    it('makes blocks that follow each other with no gap, each carrying the epoch it was made in', () => {
        const { load, blocks, session, drain, pcm } = setup();
        load(3);
        // the sound is played as it is made: credit what each block adds
        let credited = 0;
        for (let i = 0; i < 30 && blocks().length < 12; i++) {
            drain();
            credited = blocks().length * BLOCK_FRAMES;
            session.handleConsumed({ type: 'consumed', epoch: 3, frame: credited });
        }
        const made = blocks();
        expect(made.length).toBeGreaterThanOrEqual(12);
        made.forEach((b, i) => {
            expect(b.epoch).toBe(3);
            expect(b.startFrame).toBe(i * BLOCK_FRAMES);
            expect(b.frames).toBe(BLOCK_FRAMES);
            expect(b.state[0]).toBe((i + 1) * BLOCK_FRAMES); // the state is the one at the end of the block
        });
        // the PCM and the state blocks are the same blocks, in the same order
        const pcmBlocks = pcm.filter((m): m is Extract<PcmMessage, { type: 'pcm' }> => m.type === 'pcm');
        expect(pcmBlocks.map((m) => m.startFrame)).toEqual(made.map((b) => b.startFrame).slice(0, pcmBlocks.length));
        // and the samples are the song's own, frame for frame
        const first = new Int16Array(pcmBlocks[1].pcm);
        expect(first[0]).toBe(BLOCK_FRAMES % 30000);
        expect(first[2 * (BLOCK_FRAMES - 1)]).toBe((2 * BLOCK_FRAMES - 1) % 30000);
    });

    it('stops making blocks when 0.5 s of sound is waiting, and goes on when the sound is played', () => {
        const { load, blocks, session, drain } = setup();
        load(1);
        const ahead = Math.round(0.5 * FAKE_RATE);
        const waiting = blocks().length * BLOCK_FRAMES;
        expect(waiting).toBeGreaterThanOrEqual(ahead);
        expect(waiting).toBeLessThan(ahead + BLOCK_FRAMES);
        // idle with nothing credited
        expect(session.step()).toBe(false);
        session.handleConsumed({ type: 'consumed', epoch: 1, frame: waiting });
        drain();
        expect(blocks().length * BLOCK_FRAMES).toBeGreaterThanOrEqual(waiting + ahead);
    });

    it('takes a credit from the page as it takes one from the Worklet (a silent run)', () => {
        const { load, blocks, session, drain } = setup({ silent: true });
        load(1);
        const before = blocks().length;
        session.handle({ type: 'credit', epoch: 1, frame: before * BLOCK_FRAMES });
        drain();
        expect(blocks().length).toBeGreaterThan(before);
    });

    it('sends no PCM in a silent run, but still makes the state of every block', () => {
        const { load, blocks, pcm } = setup({ silent: true });
        load(1);
        expect(blocks().length).toBeGreaterThanOrEqual(2);
        expect(pcm).toEqual([]);
    });

    it('ignores a credit of another epoch', () => {
        const { load, blocks, session, drain } = setup();
        load(5);
        const before = blocks().length;
        session.handle({ type: 'credit', epoch: 4, frame: 10 ** 9 });
        session.handleConsumed({ type: 'consumed', epoch: 6, frame: 10 ** 9 });
        drain();
        expect(blocks().length).toBe(before);
    });

    it('ends at the loop count: the last block, then end to the page and to the Worklet', () => {
        const { load, blocks, events, pcm, session, drain } = setup();
        load(1, 1);
        for (let i = 0; i < 50; i++) {
            session.handle({ type: 'credit', epoch: 1, frame: blocks().length * BLOCK_FRAMES });
            drain();
        }
        const end = events.find((e) => e.type === 'end') as Extract<WorkerEvent, { type: 'end' }>;
        const last = blocks()[blocks().length - 1];
        expect(end.frame).toBe(last.startFrame + last.frames);
        expect(last.startFrame + last.frames).toBeGreaterThanOrEqual(FAKE_LOOP_FRAMES);
        expect(last.startFrame).toBeLessThan(FAKE_LOOP_FRAMES);
        expect(pcm[pcm.length - 1]).toEqual({ type: 'end', epoch: 1, startFrame: end.frame });
        expect(events.filter((e) => e.type === 'end')).toHaveLength(1);
    });

    it('says busy when it starts working and idle when it has nothing to do, and no more often', () => {
        const { load, events } = setup();
        load(1);
        const kinds = events.filter((e) => e.type === 'busy' || e.type === 'idle').map((e) => e.type);
        expect(kinds).toEqual(['busy', 'idle']);
    });

    it('makes the PCM and the state of a block from one render call (the state is read once per block)', () => {
        const { core, load } = setup();
        load(1);
        expect(core.calls.filter((c) => c.startsWith('render'))).toHaveLength(Math.ceil((0.5 * FAKE_RATE) / BLOCK_FRAMES));
    });
});

describe('EngineSession: seeking', () => {
    it('skips forward in steps the engine takes, says how far it has got, and resumes the stream from the target', () => {
        const { core, events, load, blocks, session, drain } = setup();
        load(1, 4);
        const made = blocks().length;
        const target = 12; // seconds: 120000 frames, six steps of 2 s
        session.handle({ type: 'seek', epoch: 2, sec: target });
        drain();
        const skips = core.calls.filter((c) => c.startsWith('skip'));
        expect(core.largestSkip).toBeLessThanOrEqual(SKIP_STEP_SEC * FAKE_RATE);
        expect(core.largestSkip).toBeLessThanOrEqual(core.skipMaxFrames);
        expect(skips.length).toBeGreaterThanOrEqual(3);
        const seeked = events.find((e) => e.type === 'seeked') as Extract<WorkerEvent, { type: 'seeked' }>;
        expect(seeked).toMatchObject({ epoch: 2, frame: target * FAKE_RATE });
        expect(events.filter((e) => e.type === 'progress').length).toBe(skips.length - 1);
        const after = blocks().slice(made);
        expect(after[0]).toMatchObject({ epoch: 2, startFrame: target * FAKE_RATE });
        // the state of the first block is the engine's at the target plus that block
        expect(after[0].state[0]).toBe(target * FAKE_RATE + BLOCK_FRAMES);
    });

    it('goes back by loading the song again, then skipping', () => {
        const { core, load, session, drain } = setup();
        load(1, 4);
        session.handle({ type: 'seek', epoch: 2, sec: 6 });
        drain();
        const loads = core.loadedCount;
        session.handle({ type: 'seek', epoch: 3, sec: 1 });
        drain();
        expect(core.loadedCount).toBe(loads + 1);
        expect(core.frame).toBeGreaterThanOrEqual(1 * FAKE_RATE);
    });

    it('a seek that comes in the middle of a seek replaces it: nothing of the first one is finished', () => {
        const { events, load, session, blocks } = setup();
        load(1, 4);
        session.handle({ type: 'seek', epoch: 2, sec: 15 });
        session.step(); // one 2 s step of it
        session.handle({ type: 'seek', epoch: 3, sec: 3 });
        let guard = 0;
        while (session.step() && guard++ < 10000);
        expect(events.filter((e) => e.type === 'seeked')).toEqual([{ type: 'seeked', epoch: 3, frame: 3 * FAKE_RATE }]);
        expect(blocks().filter((b) => b.epoch === 2)).toHaveLength(0);
        expect(blocks().filter((b) => b.epoch === 3)[0].startFrame).toBe(3 * FAKE_RATE);
    });

    it('does not seek past the end of a song whose length is known', () => {
        const { events, load, session, drain } = setup();
        load(1, 2);
        session.handle({ type: 'seek', epoch: 2, sec: 1000 });
        drain();
        const seeked = events.find((e) => e.type === 'seeked') as Extract<WorkerEvent, { type: 'seeked' }>;
        expect(seeked.frame).toBe(2 * FAKE_LOOP_FRAMES - BLOCK_FRAMES);
    });

    it('seeks as asked when the length is not known (the measure gave up)', () => {
        const core = new FakeCore();
        core.measureResult = 'budget';
        const { events, load, session, drain } = setup({ core });
        load(1, 2);
        session.handle({ type: 'seek', epoch: 2, sec: 20 });
        drain();
        expect(events.find((e) => e.type === 'seeked')).toMatchObject({ frame: 20 * FAKE_RATE });
    });

    it('ignores a seek when there is no song', () => {
        const { events, session, drain } = setup();
        session.handle({ type: 'seek', epoch: 2, sec: 5 });
        expect(drain()).toBe(0);
        expect(events).toEqual([]);
    });

    it('a seek takes the stream back to an unended song', () => {
        const { events, load, blocks, session, drain } = setup();
        load(1, 1);
        for (let i = 0; i < 50; i++) {
            session.handle({ type: 'credit', epoch: 1, frame: blocks().length * BLOCK_FRAMES });
            drain();
        }
        expect(events.some((e) => e.type === 'end')).toBe(true);
        const before = blocks().length;
        session.handle({ type: 'seek', epoch: 2, sec: 0 });
        drain();
        expect(blocks().length).toBeGreaterThan(before);
        expect(blocks()[before]).toMatchObject({ epoch: 2, startFrame: 0 });
    });
});

describe('EngineSession: the engine refusing', () => {
    it('reports a stalled song once, and goes on making nothing', () => {
        const core = new FakeCore();
        core.stallAt = 3 * BLOCK_FRAMES;
        const { events, load, blocks, session, drain } = setup({ core });
        load(1);
        for (let i = 0; i < 10; i++) {
            session.handleConsumed({ type: 'consumed', epoch: 1, frame: 10 ** 9 });
            drain();
        }
        const errors = events.filter((e) => e.type === 'error');
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatchObject({ epoch: 1, code: 'stalled' });
        expect(blocks()).toHaveLength(3);
    });

    it('a stall during a seek is reported and the seek is not announced as done', () => {
        const core = new FakeCore();
        const { events, load, session, drain } = setup({ core });
        load(1, 4);
        core.skip = () => {
            throw new FmEngineError('stalled', 'cut');
        };
        session.handle({ type: 'seek', epoch: 2, sec: 5 });
        drain();
        expect(events.some((e) => e.type === 'seeked')).toBe(false);
        expect(events.find((e) => e.type === 'error')).toMatchObject({ epoch: 2, code: 'stalled' });
    });

    it('a stall after the engine said stalled is cleared only by loading again', () => {
        const core = new FakeCore();
        core.stallAt = BLOCK_FRAMES;
        const { events, load, blocks, session, drain } = setup({ core });
        load(1);
        core.stallAt = Infinity;
        session.handleConsumed({ type: 'consumed', epoch: 1, frame: 10 ** 9 });
        drain();
        expect(blocks()).toHaveLength(1);
        load(2);
        expect(blocks().filter((b) => b.epoch === 2).length).toBeGreaterThan(1);
        expect(events.filter((e) => e.type === 'error')).toHaveLength(1);
    });
});

describe('EngineSession: the limits of the engine', () => {
    it('never asks for more than a block, or more than a skip step, whatever the song and the seek', () => {
        const { core, load, session, drain } = setup();
        load(1, 100);
        for (const sec of [0, 1.5, 33, 1e6, 7.25]) {
            session.handle({ type: 'seek', epoch: Math.floor(sec) + 10, sec });
            drain();
        }
        expect(core.largestRender).toBeLessThanOrEqual(BLOCK_FRAMES);
        expect(core.largestRender).toBeLessThanOrEqual(core.renderMaxFrames);
        expect(core.largestSkip).toBeLessThanOrEqual(SKIP_STEP_SEC * FAKE_RATE);
    });

    it('measures with a small tick bound and again when the loop count changes', () => {
        const { core, events, load, session, drain } = setup();
        load(1, 1);
        session.handle({ type: 'loops', loops: 3 });
        drain();
        expect(events.filter((e) => e.type === 'measured')).toEqual([{ type: 'measured', measure: { result: 'loops', frames: 3 * FAKE_LOOP_FRAMES, loopFrame: FAKE_LOOP_FRAMES } }]);
        expect(core.calls.filter((c) => c.startsWith('measure'))).toEqual(['measure:1', 'measure:3']);
        // a bound a song cannot spend a minute in (an ordinary song is a few thousand ticks; docs/fm-audio.md)
        expect(core.measureTicks).toEqual([MEASURE_MAX_TICKS, MEASURE_MAX_TICKS]);
        expect(MEASURE_MAX_TICKS).toBeLessThanOrEqual(100000);
    });

    it('passes the mask to the engine at once', () => {
        const { core, session } = setup();
        session.handle({ type: 'mask', mask: { opna: 5, ppz8: 2 } });
        expect(core.mask).toEqual({ opna: 5, ppz8: 2 });
    });
});

describe('EngineSession: what the page says, in order and out of it', () => {
    it('a credit that is behind the one before is not taken back (the sound only plays on)', () => {
        const { load, blocks, session, drain } = setup();
        load(1, 100);
        const before = blocks().length;
        // two credits that arrive before the session gets to run: the later one is the lower
        session.handleConsumed({ type: 'consumed', epoch: 1, frame: 30000 });
        session.handleConsumed({ type: 'consumed', epoch: 1, frame: 100 });
        drain();
        expect(blocks().length * BLOCK_FRAMES).toBeGreaterThanOrEqual(30000 + Math.round(0.5 * FAKE_RATE));
        expect(blocks().length).toBeGreaterThan(before);
    });

    it('a new load starts the flow control again: the sound of the song before has nothing to do with the new one', () => {
        const { load, blocks, session, drain } = setup();
        load(1, 100);
        session.handleConsumed({ type: 'consumed', epoch: 1, frame: 10 ** 7 });
        drain();
        load(2, 100);
        const second = blocks().filter((b) => b.epoch === 2);
        // without a credit it makes the half second ahead and waits; it does not run on to the end of the song
        expect(second.length).toBeLessThanOrEqual(Math.ceil((0.5 * FAKE_RATE) / BLOCK_FRAMES));
        expect(session.step()).toBe(false);
    });

    it('does not move for a seek that is not a number, and moves to a place that is a number for one that is not finite', () => {
        const { events, load, session, drain } = setup();
        load(1, 100);
        session.handle({ type: 'seek', epoch: 2, sec: Number.NaN });
        expect(drain()).toBe(0);
        expect(events.some((e) => e.type === 'seeked')).toBe(false);
        session.handle({ type: 'seek', epoch: 3, sec: Number.POSITIVE_INFINITY });
        drain();
        const seeked = events.find((e) => e.type === 'seeked') as Extract<WorkerEvent, { type: 'seeked' }>;
        expect(Number.isFinite(seeked.frame)).toBe(true);
        session.handle({ type: 'seek', epoch: 4, sec: -5 });
        drain();
        expect(events.filter((e) => e.type === 'seeked').at(-1)).toMatchObject({ epoch: 4, frame: 0 });
    });

    it('never has the engine skip further than a bounded stretch of the song (a seek the length of which is not known)', () => {
        const core = new FakeCore();
        core.measureResult = 'budget';
        const { events, load, session, drain } = setup({ core });
        load(1, 2);
        session.handle({ type: 'seek', epoch: 2, sec: 1e12 });
        drain();
        const seeked = events.find((e) => e.type === 'seeked') as Extract<WorkerEvent, { type: 'seeked' }>;
        expect(seeked.frame).toBeLessThanOrEqual(MAX_SEEK_SEC * FAKE_RATE);
    });

    it('takes a loop count from 1 to 255 only: what is outside is brought in, and what is not a number is the default', () => {
        const { core, load, session, drain } = setup();
        load(1, 100000);
        session.handle({ type: 'loops', loops: Number.NaN });
        drain();
        session.handle({ type: 'loops', loops: 0 });
        drain();
        session.handle({ type: 'loops', loops: 256 });
        drain();
        const asked = core.calls.filter((c) => c.startsWith('measure')).map((c) => Number(c.split(':')[1]));
        expect(asked).toEqual([MAX_LOOPS, DEFAULT_LOOPS, 1, MAX_LOOPS]);
    });
});
