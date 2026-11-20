import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useEventCallback from './ui/useEventCallback';
import { useChatTransport } from './chatTransport';
import { DialogueCall, dialogueSupported } from './dialogueCall';
import { DIALOGUE_OFF, stepDialogue, type DialogueEvent, type DialogueFailure, type DialogueState } from './dialogueSession';

/** The languages the model speaks (the server's list); the page's own, or Japanese. */
const MODEL_LANGUAGES = ['ja', 'en', 'zh', 'ko', 'es', 'fr', 'de', 'pt', 'ru'];

const modelLanguage = (pageLanguage: string): string => {
    const base = pageLanguage.split('-')[0]?.toLowerCase() ?? '';
    return MODEL_LANGUAGES.includes(base) ? base : 'ja';
};

/** What a call that ended says to the user, besides the failures: the limits. */
export type DialogueNotice = DialogueFailure | 'time_limit' | 'idle';

interface DialogueCallArgs {
    /** The conversation the call is held in, where its words are kept (none yet: no call). */
    sessionId: string | null;
    /** The server offers the call (`AiStatus.dialogue`). */
    offered: boolean;
    /** Why the call broke off or ended by a limit, for the composer's notice. */
    onNotice: (notice: DialogueNotice) => void;
    /** The call is over and its socket closed: the words it left are in the conversation. */
    onEnded: () => void;
}

/**
 * The call as a dialogue with the model itself (voice-call-dialogue-2026-11-21.md): when the server
 * offers it (`offered`), the call button opens this and not the transcribe, chat and read-aloud call
 * (`useVoiceConversation`, which stays as it is). The devices and the socket are `DialogueCall`'s, what
 * the call is doing is `stepDialogue`'s; this carries one into the other and tells the page. Nothing
 * here runs, and nothing is opened, until the user starts a call.
 */
export const useDialogueCall = ({ sessionId, offered, onNotice, onEnded }: DialogueCallArgs) => {
    const transport = useChatTransport();
    const { i18n } = useTranslation();
    const [state, setState] = useState<DialogueState>(DIALOGUE_OFF);
    const stateRef = useRef<DialogueState>(DIALOGUE_OFF);
    const callRef = useRef<DialogueCall | null>(null);

    const dispatch = useEventCallback((event: DialogueEvent) => {
        const before = stateRef.current;
        const next = stepDialogue(before, event);
        if (next === before) return;
        stateRef.current = next;
        setState(next);
        if (before.phase === 'off' || next.phase !== 'off') return;
        // The call is over: the devices go at once; the socket is closed by the server after it has kept the words.
        callRef.current?.end();
        if (next.failure) onNotice(next.failure);
        else if (next.ended === 'time_limit' || next.ended === 'idle') onNotice(next.ended);
    });

    const toggle = useEventCallback(() => {
        if (stateRef.current.phase !== 'off') {
            dispatch({ type: 'close' });
            return;
        }
        const url = sessionId ? transport.dialogueSocketUrl?.(sessionId) : undefined;
        if (!offered || !url || !dialogueSupported()) {
            onNotice(!offered || !url ? 'unavailable' : 'unsupported');
            return;
        }
        dispatch({ type: 'open' });
        const call = new DialogueCall({
            url,
            language: modelLanguage(i18n.language),
            onEvent: (event) => {
                if (callRef.current === call) dispatch(event);
            },
            onClosed: () => {
                if (callRef.current !== call) return;
                callRef.current = null;
                onEnded();
            },
        });
        callRef.current = call;
        void call.start();
    });

    // Another conversation is opened (or none): the call was for the one it began in, and ends.
    useEffect(() => {
        if (stateRef.current.phase !== 'off') dispatch({ type: 'close' });
    }, [sessionId, dispatch]);

    // The page leaves: the microphone and the socket go with it.
    useEffect(() => () => {
        callRef.current?.dispose();
        callRef.current = null;
    }, []);

    return {
        phase: state.phase,
        stage: state.stage,
        ahead: state.ahead,
        words: state.words,
        maxSeconds: state.maxSeconds,
        offered,
        toggle,
    };
};

export type DialogueCallHandle = ReturnType<typeof useDialogueCall>;
