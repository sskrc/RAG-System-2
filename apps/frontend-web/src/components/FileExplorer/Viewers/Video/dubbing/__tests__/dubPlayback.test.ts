import { describe, expect, it } from 'vitest';
import { DRIFT_LIMIT, DubPlayback, INSTRUMENTAL_LEVEL, type FilmClock } from '../dubPlayback';

interface Started {
    when: number;
    offset: number;
    rate: number;
    bus: unknown;
    stopped: boolean;
}

/** A stand-in for the browser's audio: it keeps what was started, and when. */
const fakeContext = () => {
    const started: Started[] = [];
    const gains: { gain: { value: number } }[] = [];
    const context = {
        currentTime: 10,
        state: 'running',
        destination: {},
        resume: async () => {},
        close: async () => {},
        createGain: () => {
            const gain = { gain: { value: 1 }, connect: () => {} };
            gains.push(gain);
            return gain;
        },
        createBufferSource: () => {
            const record: Started = { when: -1, offset: -1, rate: 1, bus: null, stopped: false };
            started.push(record);
            return {
                buffer: null,
                playbackRate: {
                    set value(rate: number) {
                        record.rate = rate;
                    },
                },
                connect: (bus: unknown) => {
                    record.bus = bus;
                },
                disconnect: () => {},
                start: (when: number, offset: number) => {
                    record.when = when;
                    record.offset = offset;
                },
                stop: () => {
                    record.stopped = true;
                },
            };
        },
    };
    return { context: context as unknown as AudioContext, started, gains, raw: context };
};

const buffer = (duration: number) => ({ duration }) as AudioBuffer;

const setup = (film: FilmClock) => {
    const fake = fakeContext();
    const clock = { ...film };
    const player = new DubPlayback(fake.context, () => clock, 1);
    return { ...fake, clock, player };
};

describe('a dub on the audio clock', () => {
    it('puts the minutes of the instrumental end to end on one anchor', () => {
        const { player, started, clock } = setup({ time: 0, rate: 1, playing: true });
        player.addInstrumental(0, 0, buffer(60));
        player.addInstrumental(1, 60, buffer(60));
        player.sync();
        clock.time = 45; // the playhead nears the next minute: it is put on the clock on the same anchor
        player.topUp();
        // Playing from 0 on a clock at 10: the first at 10.06, the next exactly 60 s after (not "when it was added").
        const whens = started.map((record) => record.when);
        expect(whens[0]).toBeCloseTo(10.06, 6);
        expect(whens[1] - whens[0]).toBeCloseTo(60, 6);
        expect(started.map((record) => record.offset)).toEqual([0, 0]);
    });

    it('does nothing while the video is paused, and begins where the playhead is when it plays', () => {
        const { player, started, clock } = setup({ time: 75, rate: 1, playing: false });
        player.addInstrumental(1, 60, buffer(60));
        player.sync();
        expect(started).toEqual([]);
        clock.playing = true;
        player.sync();
        expect(started).toHaveLength(1);
        expect(started[0].offset).toBeCloseTo(15, 6);
        expect(started[0].when).toBeCloseTo(10.06, 6);
    });

    it('scales the clock by the playback rate, and the sounds play at that rate', () => {
        const { player, started } = setup({ time: 0, rate: 2, playing: true });
        player.addLine(0, 4, buffer(2));
        player.sync();
        expect(started[0].rate).toBe(2);
        expect(started[0].when).toBeCloseTo(10.06 + 4 / 2, 6);
    });

    it('puts a line that arrives later where it belongs, and one already going from inside it', () => {
        const { player, started, clock } = setup({ time: 0, rate: 1, playing: true });
        player.sync();
        player.addLine(3, 5, buffer(3));
        expect(started[0].when).toBeCloseTo(15.06, 6);
        clock.time = 6;
        player.sync();
        expect(started[1].offset).toBeCloseTo(1, 6);
        expect(started[0].stopped).toBe(true);
    });

    it('moves a line that has not begun when the one before it ran on', () => {
        const { player, started } = setup({ time: 0, rate: 1, playing: true });
        player.sync();
        player.addLine(1, 5, buffer(2));
        player.moveLine(1, 8);
        expect(started).toHaveLength(2);
        expect(started[0].stopped).toBe(true);
        expect(started[1].when).toBeCloseTo(18.06, 6);
        player.moveLine(1, 8);
        expect(started).toHaveLength(2);
    });

    it('does not start what is a long way ahead until the playhead is near', () => {
        const { player, started, clock } = setup({ time: 0, rate: 1, playing: true });
        player.sync();
        player.addLine(0, 300, buffer(2));
        expect(started).toEqual([]);
        clock.time = 290;
        player.topUp();
        expect(started).toHaveLength(1);
    });

    it('sets the instrumental under the voice and both by the player volume', () => {
        const { player, gains } = setup({ time: 0, rate: 1, playing: false });
        expect(gains[0].gain.value).toBeCloseTo(INSTRUMENTAL_LEVEL);
        expect(gains[1].gain.value).toBe(1);
        player.setVolume(0.4);
        expect(gains[0].gain.value).toBeCloseTo(0.4 * INSTRUMENTAL_LEVEL);
        expect(gains[1].gain.value).toBeCloseTo(0.4);
        player.setVolume(7);
        expect(gains[1].gain.value).toBe(1);
    });

    it('notices drifted clocks and puts them together again', () => {
        const { player, raw, clock, started } = setup({ time: 0, rate: 1, playing: true });
        player.addInstrumental(0, 0, buffer(60));
        player.sync();
        raw.currentTime = 20.06; // ten seconds on the audio clock
        clock.time = 10;
        expect(player.correctDrift()).toBe(false);
        clock.time = 10 + DRIFT_LIMIT * 2;
        expect(Math.abs(player.drift())).toBeGreaterThan(DRIFT_LIMIT);
        expect(player.correctDrift()).toBe(true);
        expect(started.at(-1)?.offset).toBeCloseTo(10 + DRIFT_LIMIT * 2, 6);
    });

    it('lets go of everything when closed', async () => {
        const { player, started } = setup({ time: 0, rate: 1, playing: true });
        player.addInstrumental(0, 0, buffer(60));
        player.sync();
        await player.close();
        expect(started.every((record) => record.stopped)).toBe(true);
        expect(player.hasInstrumental(0)).toBe(false);
        expect(player.drift()).toBe(0);
    });
});
