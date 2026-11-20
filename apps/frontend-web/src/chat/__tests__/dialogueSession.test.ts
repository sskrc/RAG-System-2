import { describe, expect, it } from 'vitest';
import { WORDS_CHARS, DIALOGUE_OFF, stepDialogue, type DialogueEvent, type DialogueState } from '../dialogueSession';

const run = (events: DialogueEvent[], from: DialogueState = DIALOGUE_OFF) => events.reduce(stepDialogue, from);

describe('the dialogue call', () => {
    it('waits in line, loads, then is live with the words as a words', () => {
        const waiting = run([{ type: 'open' }, { type: 'wait', stage: 'queue', ahead: 2 }]);
        expect(waiting).toMatchObject({ phase: 'waiting', stage: 'queue', ahead: 2 });
        const loading = stepDialogue(waiting, { type: 'wait', stage: 'loading', ahead: 0 });
        expect(loading).toMatchObject({ phase: 'loading', stage: null, ahead: 0 });
        const live = run([{ type: 'ready', maxSeconds: 1800 }, { type: 'text', text: 'こんにちは' }, { type: 'text', text: '。' }], loading);
        expect(live).toMatchObject({ phase: 'live', maxSeconds: 1800, words: 'こんにちは。' });
    });

    it('keeps the last of the words only', () => {
        const long = run([{ type: 'open' }, { type: 'ready', maxSeconds: 1 }, { type: 'text', text: 'あ'.repeat(WORDS_CHARS) }, { type: 'text', text: 'い' }]);
        expect(long.words).toHaveLength(WORDS_CHARS);
        expect(long.words.endsWith('い')).toBe(true);
    });

    it('breaks off with the server\'s code, or one the page does not know as a failed engine', () => {
        expect(run([{ type: 'open' }, { type: 'error', code: 'busy' }])).toMatchObject({ phase: 'off', failure: 'busy' });
        expect(run([{ type: 'open' }, { type: 'error', code: 'something_new' }])).toMatchObject({ phase: 'off', failure: 'engine_failed' });
        expect(run([{ type: 'open' }, { type: 'microphoneFailed' }])).toMatchObject({ failure: 'microphone' });
        expect(run([{ type: 'open' }, { type: 'ready', maxSeconds: 5 }, { type: 'closed' }])).toMatchObject({ phase: 'off', failure: 'unreachable' });
    });

    it('ends by the server\'s end, and hears nothing once it is off', () => {
        expect(run([{ type: 'open' }, { type: 'ready', maxSeconds: 5 }, { type: 'end', reason: 'idle' }])).toMatchObject({ phase: 'off', ended: 'idle', failure: null });
        expect(run([{ type: 'open' }, { type: 'close' }])).toEqual(DIALOGUE_OFF);
        expect(stepDialogue(DIALOGUE_OFF, { type: 'text', text: 'x' })).toBe(DIALOGUE_OFF);
        expect(stepDialogue(DIALOGUE_OFF, { type: 'error', code: 'busy' })).toBe(DIALOGUE_OFF);
        // A second open while one is on changes nothing.
        const on = run([{ type: 'open' }, { type: 'ready', maxSeconds: 5 }]);
        expect(stepDialogue(on, { type: 'open' })).toBe(on);
    });
});
