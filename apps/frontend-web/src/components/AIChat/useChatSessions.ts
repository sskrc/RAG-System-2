/**
 * The conversation list and which one is open.
 *
 * Split out of `AIChat.tsx` (3,365 lines) rather than added to it: the
 * component already owns the turn, the composer and the trace rendering, and
 * the list is a self-contained piece of state with its own requests.
 *
 * The chat has two mount points — the tab and the preview's Ctrl+L side
 * panel — which used to share one hidden conversation. They now share the
 * *last opened* one, remembered here, and either can switch away from it.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    createChatSession,
    deleteChatSession,
    listChatSessions,
    patchChatSession,
} from './chatSessionsApi';
import type { ChatSessionSummary } from './chatSessionsApi';

const LAST_SESSION_STORAGE_KEY = 'aiChat.lastSessionId';

const readLastSessionId = (): string | null => {
    try {
        return window.localStorage.getItem(LAST_SESSION_STORAGE_KEY);
    } catch {
        return null;
    }
};

const writeLastSessionId = (id: string | null) => {
    try {
        if (id) window.localStorage.setItem(LAST_SESSION_STORAGE_KEY, id);
        else window.localStorage.removeItem(LAST_SESSION_STORAGE_KEY);
    } catch {
        // Private windows and blocked storage: the chat opens on the newest
        // conversation instead, which is the same thing most of the time.
    }
}

export interface UseChatSessions {
    sessions: ChatSessionSummary[];
    activeId: string | null;
    /** False until the first listing has come back. */
    ready: boolean;
    error: string | null;
    select: (id: string) => void;
    startNew: (modelId?: string | null) => Promise<string | null>;
    rename: (id: string, title: string) => Promise<void>;
    setPinned: (id: string, pinned: boolean) => Promise<void>;
    setModel: (id: string, modelId: string | null) => Promise<void>;
    remove: (id: string) => Promise<void>;
    /** Pull the list again — after a turn renames or reorders it. */
    refresh: () => Promise<void>;
    /** Apply a title the running turn just assigned, without a round trip. */
    noteTitle: (id: string, title: string) => void;
}

export const useChatSessions = (enabled: boolean): UseChatSessions => {
    const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
    const [activeId, setActiveId] = useState<string | null>(null);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Two mounts of the chat can run this effect at once; only the newest
    // request is allowed to set state.
    const loadSeqRef = useRef(0);
    const creatingRef = useRef(false);

    const refresh = useCallback(async () => {
        const seq = ++loadSeqRef.current;
        try {
            const listed = await listChatSessions();
            if (loadSeqRef.current !== seq) return;
            setSessions(listed);
            setError(null);
        } catch (cause) {
            if (loadSeqRef.current !== seq) return;
            setError(cause instanceof Error ? cause.message : String(cause));
        }
    }, []);

    const startNew = useCallback(async (modelId?: string | null) => {
        // A double click on "new chat" would otherwise leave an empty
        // conversation behind (the server sweeps them, but not right away).
        if (creatingRef.current) return null;
        creatingRef.current = true;
        try {
            const created = await createChatSession(modelId ?? null);
            setSessions((previous) => [created, ...previous]);
            setActiveId(created.id);
            writeLastSessionId(created.id);
            return created.id;
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
            return null;
        } finally {
            creatingRef.current = false;
        }
    }, []);

    // First load: the conversation this browser was last in, or the newest
    // one, or a fresh one when the user has none.
    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        const open = async () => {
            let listed: ChatSessionSummary[] = [];
            try {
                listed = await listChatSessions();
            } catch (cause) {
                if (cancelled) return;
                setError(cause instanceof Error ? cause.message : String(cause));
                setReady(true);
                return;
            }
            if (cancelled) return;
            setSessions(listed);
            const remembered = readLastSessionId();
            const wanted = listed.find((session) => session.id === remembered) || listed[0];
            if (wanted) {
                setActiveId(wanted.id);
                writeLastSessionId(wanted.id);
                setReady(true);
                return;
            }
            await startNew();
            if (!cancelled) setReady(true);
        };
        void open();
        return () => {
            cancelled = true;
        };
    }, [enabled, startNew]);

    const select = useCallback((id: string) => {
        setActiveId(id);
        writeLastSessionId(id);
    }, []);

    const patch = useCallback(async (id: string, body: Parameters<typeof patchChatSession>[1]) => {
        // Optimistic: the list is the navigation, and a rename that waits for
        // the server reads as a stutter.
        setSessions((previous) =>
            previous.map((session) => (session.id === id ? { ...session, ...body } as ChatSessionSummary : session)),
        );
        try {
            const updated = await patchChatSession(id, body);
            setSessions((previous) =>
                previous.map((session) => (session.id === id ? updated : session)),
            );
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
            await refresh();
        }
    }, [refresh]);

    const rename = useCallback(
        async (id: string, title: string) => {
            await patch(id, { title: title.trim().slice(0, 200) });
        },
        [patch],
    );

    const setPinned = useCallback(
        async (id: string, pinned: boolean) => {
            await patch(id, { pinned });
        },
        [patch],
    );

    const setModel = useCallback(
        async (id: string, modelId: string | null) => {
            await patch(id, { model_id: modelId });
        },
        [patch],
    );

    const remove = useCallback(async (id: string) => {
        let nextId: string | null = null;
        setSessions((previous) => {
            const remaining = previous.filter((session) => session.id !== id);
            nextId = remaining[0]?.id ?? null;
            return remaining;
        });
        try {
            await deleteChatSession(id);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
            await refresh();
            return;
        }
        setActiveId((current) => {
            if (current !== id) return current;
            writeLastSessionId(nextId);
            return nextId;
        });
    }, [refresh]);

    const noteTitle = useCallback((id: string, title: string) => {
        setSessions((previous) =>
            previous.map((session) =>
                session.id === id && !session.title_overridden ? { ...session, title } : session,
            ),
        );
    }, []);

    // Deleting the last conversation leaves nothing to type into.
    useEffect(() => {
        if (!enabled || !ready || activeId || sessions.length > 0) return;
        void startNew();
    }, [enabled, ready, activeId, sessions.length, startNew]);

    return {
        sessions,
        activeId,
        ready,
        error,
        select,
        startNew,
        rename,
        setPinned,
        setModel,
        remove,
        refresh,
        noteTitle,
    };
};
