/**
 * The conversation list and which one is open.
 *
 * Split out of `AIChat.tsx` (3,365 lines) rather than added to it: the
 * component already owns the turn, the composer and the trace rendering, and
 * the list is a self-contained piece of state with its own requests.
 *
 * The chat has two mount points — the tab and the preview's Ctrl+L side
 * panel. Each opens on a new conversation (an empty one is reused) and can
 * switch to any other from the list. The tab can be asked for one by its
 * address (`/chat/<id>`, chat-share-link-2026-11-22.md): `wanted` opens it,
 * and one that is not the caller's, or not there, is said (`onNotFound`)
 * and the chat opens as it would without.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import useEventCallback from './ui/useEventCallback';
import type { ChatSessionPatch, ChatSessionSummary } from './chatSessionsApi';
import { useChatTransport } from './chatTransport';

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
    /** The places the conversation writes under without a click (Issue #28). */
    setPlaces: (id: string, places: string[]) => Promise<void>;
    remove: (id: string) => Promise<void>;
    /**
     * Whether the caller may open the conversation `id` the app asks for (its
     * address changed): one not in the list is asked of the server, and put
     * in the list when it gives it. Opening it is `select`'s.
     */
    lookUp: (id: string) => Promise<boolean>;
    /** Pull the list again — after a turn renames or reorders it. */
    refresh: () => Promise<void>;
    /** Apply a title the running turn just assigned, without a round trip. */
    noteTitle: (id: string, title: string) => void;
}

export interface ChatSessionsOptions {
    /** The conversation to open first, when the app names one (its address). */
    wanted?: string | null;
    /** The conversation asked for is not the caller's, or not there. */
    onNotFound?: () => void;
}

/** How long the list waits after a change heard from elsewhere before it is read again: a turn tells several at once. */
const LIST_SETTLE_MS = 300;

export const useChatSessions = (enabled: boolean, { wanted = null, onNotFound }: ChatSessionsOptions = {}): UseChatSessions => {
    const transport = useChatTransport();
    // What the first load opens: the conversation asked for when the chat was mounted.
    const [firstWanted] = useState(wanted);
    const notFound = useEventCallback(() => onNotFound?.());
    const sessionsRef = useRef<ChatSessionSummary[]>([]);
    const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
    const [activeId, setActiveId] = useState<string | null>(null);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Two mounts of the chat can run this effect at once; only the newest
    // request is allowed to set state.
    const loadSeqRef = useRef(0);
    // The conversation being made, while it is: a second ask shares it.
    const creatingRef = useRef<Promise<string | null> | null>(null);
    // The user's choices of a conversation (one picked from the list, a new
    // one, a message sent before one was open), counted: a conversation made
    // earlier opens only if no choice came while it was made.
    const choiceRef = useRef(0);
    // The open conversation, for what is read outside a render (the changes heard from elsewhere).
    const activeRef = useRef<string | null>(null);
    // Conversations said to be gone elsewhere (chat-live-sync-2026-12-15.md): one open here moves to another.
    const goneRef = useRef(new Set<string>());
    // Every conversation went elsewhere: this screen does not make a new one of its own (each open screen would
    // leave one); the one made there comes in the list, and a message sent here makes one.
    const emptiedElsewhereRef = useRef(false);
    // Conversations this screen is deleting: the news of it coming back is not news from elsewhere.
    const removingRef = useRef(new Set<string>());

    const refresh = useCallback(async () => {
        const seq = ++loadSeqRef.current;
        try {
            const listed = await transport.listSessions();
            if (loadSeqRef.current !== seq) return;
            // The open conversation stays in the list when it is older than the list's page (`find` put it there).
            setSessions((previous) => {
                const open = previous.find((session) => session.id === activeRef.current);
                const kept = open && !goneRef.current.has(open.id) && !listed.some((session) => session.id === open.id);
                return kept ? [...listed, open] : listed;
            });
            // The open one gone elsewhere: the newest takes its place (none: a new one is made, below).
            if (activeRef.current && goneRef.current.has(activeRef.current)) {
                emptiedElsewhereRef.current = listed.length === 0;
                setActiveId(listed[0]?.id ?? null);
            }
            setError(null);
        } catch (cause) {
            if (loadSeqRef.current !== seq) return;
            setError(cause instanceof Error ? cause.message : String(cause));
        }
    }, [transport]);

    /**
     * Ask the server for a new conversation, one at a time: a double click on
     * "new chat", or a message sent while the chat opens on one, gets the one
     * being made rather than leaving another empty one behind (the server
     * sweeps them, but not right away).
     */
    const create = useCallback((modelId?: string | null): Promise<string | null> => {
        creatingRef.current ??= (async () => {
            try {
                const created = await transport.createSession(modelId ?? null);
                setSessions((previous) => [created, ...previous]);
                return created.id;
            } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause));
                return null;
            } finally {
                creatingRef.current = null;
            }
        })();
        return creatingRef.current;
    }, [transport]);

    const startNew = useCallback(async (modelId?: string | null) => {
        const choice = ++choiceRef.current;
        emptiedElsewhereRef.current = false;
        const id = await create(modelId);
        // Opened unless the user chose another meanwhile.
        if (id && choiceRef.current === choice) setActiveId(id);
        return id;
    }, [create]);

    useEffect(() => {
        sessionsRef.current = sessions;
    }, [sessions]);

    useEffect(() => {
        activeRef.current = activeId;
    }, [activeId]);

    // What changes elsewhere (another tab, another device, a schedule's run) comes into the list
    // (chat-live-sync-2026-12-15.md): the list is read again, a moment after the last change heard, and a
    // conversation gone elsewhere leaves it at once. Which one is open here stays this screen's choice, unless it is
    // the one that went.
    useEffect(() => {
        if (!enabled || !transport.watchChanges) return undefined;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const readSoon = () => {
            if (timer !== null) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                void refresh();
            }, LIST_SETTLE_MS);
        };
        const stop = transport.watchChanges({
            onChange: ({ sessionId, change }) => {
                if (change === 'deleted' && !removingRef.current.has(sessionId)) {
                    goneRef.current.add(sessionId);
                    const remaining = sessionsRef.current.filter((session) => session.id !== sessionId);
                    setSessions(remaining);
                    // Another one to show now; with none left, the list read again says (one made elsewhere since, or a new one here).
                    if (activeRef.current === sessionId && remaining.length > 0) setActiveId(remaining[0].id);
                }
                readSoon();
            },
            onResync: readSoon,
        });
        return () => {
            stop();
            if (timer !== null) clearTimeout(timer);
        };
    }, [enabled, refresh, transport]);

    /**
     * The conversation `id` as the server gives it to the caller, put in the
     * list when it is not there (one older than the list's page); null for
     * one it does not give.
     */
    const find = useCallback(async (id: string, listed: ChatSessionSummary[]): Promise<string | null> => {
        if (listed.some((session) => session.id === id)) return id;
        try {
            const detail = await transport.fetchSession(id);
            const summary: ChatSessionSummary = {
                id: detail.id,
                title: detail.title,
                title_overridden: detail.title_overridden,
                model_id: detail.model_id,
                pinned: detail.pinned,
                last_prompt_tokens: detail.last_prompt_tokens,
                last_context_length: detail.last_context_length,
                created_at: detail.created_at,
                updated_at: detail.updated_at,
                message_count: detail.message_count,
                preview: detail.preview,
                // Opening it is reading it (the server cleared the mark).
                unread: false,
                writable_places: detail.writable_places,
            };
            setSessions((previous) => (previous.some((session) => session.id === id) ? previous : [...previous, summary]));
            return id;
        } catch {
            return null;
        }
    }, [transport]);

    const lookUp = useCallback(async (id: string) => (await find(id, sessionsRef.current)) !== null, [find]);

    // First load: a new conversation. An empty one left by an earlier open is
    // reused, so opening the chat again does not pile up blank conversations.
    // What the user chose while the list or the new one came stays theirs: the
    // list is drawn before the new conversation is made, and a pick from it, or
    // a message sent, is not taken back when the new one arrives.
    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        const open = async () => {
            const choice = choiceRef.current;
            let listed: ChatSessionSummary[] = [];
            try {
                listed = await transport.listSessions();
            } catch (cause) {
                if (cancelled) return;
                setError(cause instanceof Error ? cause.message : String(cause));
                setReady(true);
                return;
            }
            if (cancelled) return;
            setSessions(listed);
            // The conversation the app asked for, when it is the caller's.
            if (firstWanted) {
                const found = await find(firstWanted, listed);
                if (cancelled) return;
                if (found && choiceRef.current === choice) {
                    setActiveId(found);
                    setReady(true);
                    return;
                }
                if (!found) notFound();
            }
            const wanted = listed.find((session) => session.message_count === 0);
            if (choiceRef.current === choice && wanted) setActiveId(wanted.id);
            if (choiceRef.current !== choice || wanted) {
                setReady(true);
                return;
            }
            const id = await create();
            if (cancelled) return;
            if (id && choiceRef.current === choice) setActiveId(id);
            setReady(true);
        };
        void open();
        return () => {
            cancelled = true;
        };
    }, [enabled, create, transport, firstWanted, find, notFound]);

    const select = useCallback((id: string) => {
        choiceRef.current += 1;
        emptiedElsewhereRef.current = false;
        setActiveId(id);
        // Opening it reads what a schedule's run left (the server clears its mark as it answers).
        setSessions((previous) => previous.map((session) => (session.id === id && session.unread ? { ...session, unread: false } : session)));
    }, []);

    const patch = useCallback(async (id: string, body: ChatSessionPatch) => {
        // Optimistic: the list is the navigation, and a rename that waits for
        // the server reads as a stutter.
        setSessions((previous) =>
            previous.map((session) => (session.id === id ? { ...session, ...body } as ChatSessionSummary : session)),
        );
        try {
            const updated = await transport.patchSession(id, body);
            setSessions((previous) =>
                previous.map((session) => (session.id === id ? updated : session)),
            );
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
            await refresh();
        }
    }, [refresh, transport]);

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

    /** The places the conversation writes under without a click (Issue #28). */
    const setPlaces = useCallback(
        async (id: string, places: string[]) => {
            await patch(id, { writable_places: places });
        },
        [patch],
    );

    const remove = useCallback(async (id: string) => {
        removingRef.current.add(id);
        let nextId: string | null = null;
        setSessions((previous) => {
            const remaining = previous.filter((session) => session.id !== id);
            nextId = remaining[0]?.id ?? null;
            return remaining;
        });
        try {
            await transport.deleteSession(id);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
            await refresh();
            return;
        } finally {
            removingRef.current.delete(id);
        }
        setActiveId((current) => {
            if (current !== id) return current;
            return nextId;
        });
    }, [refresh, transport]);

    const noteTitle = useCallback((id: string, title: string) => {
        setSessions((previous) =>
            previous.map((session) =>
                session.id === id && !session.title_overridden ? { ...session, title } : session,
            ),
        );
    }, []);

    // Deleting the last conversation leaves nothing to type into (here: deleted elsewhere, see emptiedElsewhereRef).
    useEffect(() => {
        if (!enabled || !ready || activeId || sessions.length > 0 || emptiedElsewhereRef.current) return;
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
        setPlaces,
        remove,
        lookUp,
        refresh,
        noteTitle,
    };
};
