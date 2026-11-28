import { useEffect, useState } from 'react';
import { useChatTransport } from './chatTransport';

type Ask = { sessionId: string; n: number };
type Found = { sessionId: string; text: string };

/**
 * The message the box offers to type after an answer, as Claude Code does
 * (chat-input-suggestion-2026-11-28.md). It is asked once when a turn this
 * mount read ends (`loading` goes from true to false), not when a
 * conversation is opened: opening one calls no model. The server decides
 * whether there is one (only after an answer that ended well).
 *
 * It goes when a turn starts, when the conversation changes, and when it is
 * taken or the message is sent (`clear`). One that comes back for a
 * conversation no longer shown, or after a turn began, is dropped.
 */
export const usePromptSuggestion = (sessionId: string | null, loading: boolean): { suggestion: string | null; clear: () => void } => {
    const transport = useChatTransport();
    const [ask, setAsk] = useState<Ask | null>(null);
    const [found, setFound] = useState<Found | null>(null);
    const [prevLoading, setPrevLoading] = useState(loading);
    const [prevSession, setPrevSession] = useState(sessionId);
    // Adjusted while rendering: a turn's end asks, a turn's start or another conversation drops.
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
        } else if (sessionId && sessionId === prevSession) {
            setAsk({ sessionId, n: (ask?.n ?? 0) + 1 });
        }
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
