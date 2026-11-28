import { useEffect, useState } from 'react';
import { useChatTransport } from './chatTransport';
import type { AnsweredTurn } from './useChatThread';

type Found = { sessionId: string; text: string };

/**
 * The message the box offers to type after an answer, as Claude Code does
 * (chat-input-suggestion-2026-11-28.md). It is asked once for each turn this
 * mount read to its end (`answered`, from the thread), not when a
 * conversation is opened, nor after a stop, an edit or a card: those call no
 * model. The server decides whether there is one (only after an answer that
 * ended well).
 *
 * It goes when a turn starts (`loading`), when the conversation changes, and
 * when it is taken (`clear`). One that comes back for a conversation no
 * longer shown, or after a turn began, is dropped.
 */
export const usePromptSuggestion = (
    sessionId: string | null,
    loading: boolean,
    answered: AnsweredTurn | null,
): { suggestion: string | null; clear: () => void } => {
    const transport = useChatTransport();
    const [ask, setAsk] = useState<AnsweredTurn | null>(null);
    const [found, setFound] = useState<Found | null>(null);
    const [prevLoading, setPrevLoading] = useState(loading);
    const [prevSession, setPrevSession] = useState(sessionId);
    const [prevAnswered, setPrevAnswered] = useState(answered);
    // Adjusted while rendering: a turn's start or another conversation drops, a turn read to its end asks.
    if (sessionId !== prevSession) {
        setPrevSession(sessionId);
        setAsk(null);
        setFound(null);
    }
    if (loading !== prevLoading) {
        setPrevLoading(loading);
        if (loading) {
            setAsk(null);
            setFound(null);
        }
    }
    if (answered !== prevAnswered) {
        setPrevAnswered(answered);
        if (answered && answered.sessionId === sessionId) setAsk(answered);
    }

    useEffect(() => {
        if (!ask || !transport.suggestNext) return undefined;
        const controller = new AbortController();
        transport.suggestNext(ask.sessionId, controller.signal)
            .then((text) => {
                if (!controller.signal.aborted && text) setFound({ sessionId: ask.sessionId, text });
            })
            // No suggestion is the usual placeholder: nothing to say.
            .catch(() => undefined);
        return () => controller.abort();
    }, [ask, transport]);

    const clear = () => {
        setAsk(null);
        setFound(null);
    };
    return { suggestion: found && found.sessionId === sessionId && !loading ? found.text : null, clear };
};
