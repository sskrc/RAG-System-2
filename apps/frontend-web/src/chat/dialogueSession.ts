/**
 * What a dialogue call is doing, as a state machine (voice-call-dialogue-2026-11-21.md): the page's
 * call to the full-duplex model (AI-Router's `dialogue`, haru-server's Haru-4B). Pure: a step takes
 * the state and what happened (a message of the server, the microphone, the user) and returns the
 * next state; the hook that owns the socket and the devices (`useDialogueCall`) carries out the rest.
 *
 * Phases:
 *  - `connecting`: the socket is being opened, nothing is heard yet.
 *  - `waiting`: AI-Router puts the call in line (`stage` `slot` or `queue`, `ahead` before it).
 *  - `loading`: the engine loads its model.
 *  - `live`: the model's voice is flowing and the microphone is sent.
 *
 * A call that is `off` has no socket and no microphone.
 */

/** The `row_id` the server gives the assistant message a call leaves in the conversation (`ai_chat::DIALOGUE_ROW`). */
export const DIALOGUE_ROW = 'dialogue';

export type DialoguePhase = 'off' | 'connecting' | 'waiting' | 'loading' | 'live';

/** Why a call did not open or broke off: the server's codes, and what the page itself found. */
export type DialogueFailure =
    | 'busy'
    | 'model_down'
    | 'no_voice'
    | 'not_allowed'
    | 'engine_failed'
    | 'timeout'
    | 'invalid'
    | 'unauthorized'
    /** The microphone could not be used. */
    | 'microphone'
    /** The browser cannot capture or play at the model's rate. */
    | 'unsupported'
    /** The socket closed before the call was over. */
    | 'unreachable'
    /** The server does not offer the call (its status said so, or it refused the socket). */
    | 'unavailable';

export type DialogueEndReason = 'client' | 'time_limit' | 'idle' | 'done';

export interface DialogueState {
    phase: DialoguePhase;
    /** While `waiting`: what the call waits for and how many are before it. */
    stage: 'slot' | 'queue' | null;
    ahead: number;
    /** The model's last words, as they are said (the screen's lines). */
    words: string;
    /** The longest the call may be, from `ready`. */
    maxSeconds: number | null;
    /** Why the last call broke off (kept until the next opens). */
    failure: DialogueFailure | null;
    /** How the last call ended when it ended by itself (`time_limit`, `idle`) or by the model (`done`). */
    ended: DialogueEndReason | null;
}

export const DIALOGUE_OFF: DialogueState = { phase: 'off', stage: null, ahead: 0, words: '', maxSeconds: null, failure: null, ended: null };

export type DialogueEvent =
    /** The user started the call. */
    | { type: 'open' }
    /** The user ended it, or the page is leaving. */
    | { type: 'close' }
    | { type: 'wait'; stage: string; ahead: number }
    | { type: 'ready'; maxSeconds: number }
    /** The model's words (a piece of them). */
    | { type: 'text'; text: string }
    | { type: 'error'; code: string }
    | { type: 'end'; reason: string }
    /** The socket closed with no `end` or `error` before it. */
    | { type: 'closed' }
    | { type: 'microphoneFailed' }
    | { type: 'unsupported' };

/** How much of the model's words the screen keeps. */
export const WORDS_CHARS = 240;

const FAILURES: readonly DialogueFailure[] = ['busy', 'model_down', 'no_voice', 'not_allowed', 'engine_failed', 'timeout', 'invalid', 'unauthorized', 'unavailable'];

/** A code of the server as a failure the page has words for (any other is a failed engine). */
const failureOf = (code: string): DialogueFailure => (FAILURES as readonly string[]).includes(code) ? code as DialogueFailure : 'engine_failed';

const ENDS: readonly DialogueEndReason[] = ['client', 'time_limit', 'idle', 'done'];

const broke = (failure: DialogueFailure): DialogueState => ({ ...DIALOGUE_OFF, failure });

export const stepDialogue = (state: DialogueState, event: DialogueEvent): DialogueState => {
    if (event.type === 'open') return state.phase === 'off' ? { ...DIALOGUE_OFF, phase: 'connecting' } : state;
    // Nothing that is said to a call that is not on is heard.
    if (state.phase === 'off') return state;
    switch (event.type) {
        case 'close':
            return { ...DIALOGUE_OFF };
        case 'wait':
            return event.stage === 'loading'
                ? { ...state, phase: 'loading', stage: null, ahead: 0 }
                : { ...state, phase: 'waiting', stage: event.stage === 'queue' ? 'queue' : 'slot', ahead: Math.max(0, Math.trunc(event.ahead) || 0) };
        case 'ready':
            return { ...state, phase: 'live', stage: null, ahead: 0, maxSeconds: event.maxSeconds };
        case 'text':
            return { ...state, words: (state.words + event.text).slice(-WORDS_CHARS) };
        case 'error':
            return broke(failureOf(event.code));
        case 'end': {
            const reason = (ENDS as readonly string[]).includes(event.reason) ? event.reason as DialogueEndReason : 'done';
            return { ...DIALOGUE_OFF, ended: reason };
        }
        case 'closed':
            return broke('unreachable');
        case 'microphoneFailed':
            return broke('microphone');
        case 'unsupported':
            return broke('unsupported');
    }
};
