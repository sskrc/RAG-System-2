import { describe, expect, it } from 'vitest';
import { AudioPlayer, browserOpen } from '../audioPlayer';
import type { Reading, SpeechPlayer, SpeechSource } from '../speechTypes';

describe('a SpeechSource', () => {
    it('takes a player of the app\'s own by its shape, not by this module\'s class', async () => {
        // What an app that plays speech with a player of its own hands over. A class with private fields
        // matches only itself, so the contract is `SpeechPlayer`, an interface.
        const readings: Reading[] = [];
        const own: SpeechPlayer = {
            subscribe: () => () => undefined,
            getState: () => ({ status: 'idle', owner: null, failure: null, failedOwner: null }),
            read: async (reading) => { readings.push(reading); },
            stop: () => undefined,
        };
        const source: SpeechSource = { fetchEngine: async () => ({ available: true, about: null, voices: [] }), player: own };
        await source.player.read({ owner: 'm1', segments: ['x'], voice: 'v', speed: 1 });
        expect(readings).toHaveLength(1);
    });

    it('takes this module\'s AudioPlayer too, which is the player of a host that has none of its own', () => {
        const player: SpeechPlayer = new AudioPlayer({ synthesize: async () => new Blob(), open: browserOpen });
        const source: SpeechSource = { fetchEngine: async () => ({ available: false, about: null, voices: [] }), player };
        expect(source.player.getState().status).toBe('idle');
    });
});
