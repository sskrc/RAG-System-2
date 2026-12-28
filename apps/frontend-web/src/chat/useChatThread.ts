import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ScreenEvent } from './types/turn.generated';
import useEventCallback from './ui/useEventCallback';
import useFrameBatchedState from './useFrameBatchedState';
import { randomUUID } from './ui/randomId';
import type { ChatAttachment, ChatAttachmentPayload, ContextUsage, Message, ToolTraceItem } from './chatTypes';
import { attachmentUrlsOf } from './attachmentUrls';
import { attachmentPayloads, sentAttachments } from './chatAttachments';
import {
    appendDraftToken,
    contextUsageFromPayload,
    mergeAppFiles,
    takeBackDraft,
    todoItemsFromPayload,
    updateOperationCard,
} from './chatMessages';
import type { StreamedAnswer } from './chatMessages';
import {
    appendChildTrace,
    appendThinkingChunk,
    applyMetadata,
    markStopped,
    numberTurnRows,
    cameraWordsFromEvent,
    traceItemFromResult,
    traceItemFromStart,
    upsertSubagent,
    withEventFilesAndSources,
    withoutDraftOf,
    withoutDrafts,
    withToolDraft,
    withStatus,
    withoutStepStream,
    withToolProgress,
    withoutWait,
} from './chatStreamEvents';
import { readChatEvents } from './chatStream';
import { chatErrorMessage, isChatAbort, useChatTransport } from './chatTransport';
import type { ChatChangeKind, ChatEventBody, ChatTurnRequest } from './chatTransport';
import { isLostOnTheWay, isStartSentAgain, RECONNECTS, reconnectWaitMs, waitUnlessAborted } from './turnReconnect';
import {
    fetchUserMessageSeq,
    hasRunningTurn,
    holdsSentMessage,
    hydrateStoredMessages,
    isChatBusy,
    isTurnInProgress,
    restoreAbridgedTrace,
    stopChatTurn,
    waitForTurnToEnd,
} from './chatSessionsApi';
import type { ChatSessionDetail } from './chatSessionsApi';
import { createTurnController } from './turnController';
import type { ChatTurn, ViewStamp } from './turnController';
import type { OperationFollowUp } from './operationFollowUp';
import { openQuestionId } from './askUser';
import { jobIdsIn } from './useJobRows';
import type { useChatJobs } from './useChatJobs';
import type { useChatSessions } from './useChatSessions';
import type { useChatAgentSettings } from './useChatAgentSettings';

/** The browser's time zone by its IANA name, if it says one. */
const browserTimeZone = (): string | undefined => {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
    } catch {
        return undefined;
    }
};

/**
 * How long a message waits for the server to finish with a turn this screen
 * stopped (or an edit's truncate) before it is handed back as "still
 * answering" (PA-194). A stopped turn usually ends within a second; one
 * still waiting for the GPU does not stop until it has it.
 */
const SEND_SETTLE_WAIT_MS = 15_000;
/** How long the screen follows a stopped turn to see it end. */
const STOPPED_TURN_WAIT_MS = 120_000;
/** How long the thread waits after a change heard from elsewhere before it reads the conversation again. */
const THREAD_SETTLE_MS = 150;
/** After this screen read a turn, the changes heard are that turn's own: its stream drew them. */
const OWN_TURN_QUIET_MS = 1_500;
/** The changes that alter what is in a conversation (chat-live-sync-2026-12-15.md). */
const THREAD_CHANGES: ReadonlySet<ChatChangeKind> = new Set<ChatChangeKind>(['messages', 'turn_started', 'turn_ended']);

/** Where an approval was clicked: the view, and the model that conversation answers with. */
export type OperationOrigin = ViewStamp & { modelId: string | null };

/**
 * Why a message goes back to whoever sent it: the conversation was still
 * answering (`inProgress`), the chat had no room for one more answer
 * (`busy`), it never reached the server (`notSent`), or nobody can say
 * whether it did (`maybeSent`: its bubble stays too)
 * (feature-gaps-2026-12-28.md).
 */
export type SendRefusal = 'inProgress' | 'busy' | 'notSent' | 'maybeSent';

export interface ChatSendRequest {
    text?: string;
    attachments?: ChatAttachment[];
    requestText?: string;
    suppressUserBubble?: boolean;
    /**
     * The approval card this turn answers, and how it went. The server
     * tells the model from what it ran (security-review-fixes-2026-10-07.md SC-56).
     */
    operationFollowUp?: OperationFollowUp;
    /**
     * The view a follow-up belongs to. It is sent only while that view is
     * still on screen; the conversation is never taken from a closure (PA-195).
     */
    origin?: ViewStamp;
    /** The bubbles are up: the composer lets go of what it sent. */
    onStart?: () => void;
    /** The message was not taken, or may not have been: the caller takes it back, and says why. */
    onRefused?: (reason: SendRefusal) => void;
    /**
     * The message is a new version of the user's message `of` (its server id): the server sets
     * the line from it on aside and sends its files again; the bubble shows `attachments`, the
     * files it had (chat-message-edit-branch-2026-11-30.md).
     */
    edit?: { of: string; attachments?: ChatAttachment[] };
}

/**
 * A message sent while the turn answered that the model has not read yet
 * (chat-steer-and-stop-restore-2026-11-23.md). It leaves the list when the
 * turn's `steer` event says it went in; one still here when the turn ends is
 * sent as the next message (or, on a stop, given back to the box).
 */
export interface PendingSteer {
    id: string;
    text: string;
    /** Its request is still going out. */
    sending: boolean;
}

/** What a stop gives back to the box: the message the turn answered, and whether the turn showed anything of its own. */
export interface StoppedMessage {
    index: number;
    message: Message;
    nothingShown: boolean;
}

interface ChatThreadDeps {
    sessions: ReturnType<typeof useChatSessions>;
    agent: ReturnType<typeof useChatAgentSettings>;
    jobs: ReturnType<typeof useChatJobs>;
    jobRows: { lookUp: (jobIds: string[]) => void };
    /** The file the chat is about (the preview's Ctrl+L panel). */
    selectedFileId?: string;
    /** A line under the composer: why something did not happen. */
    notify: (text: string) => void;
    /** Words that could not be sent, back in the box above what is typed; `reason` when the server did not take them. */
    giveBackText: (text: string, reason?: SendRefusal) => void;
}

const records = (value: unknown): Record<string, unknown>[] => (
    Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : []
);

/**
 * The conversation on screen and the turns this mount reads: loading a
 * conversation (and joining a turn still running in it), drawing each stream
 * event, sending, stopping, cutting the thread for an edit, and the hidden
 * turn that tells the model how an approval went.
 *
 * Each mount (the tab and the preview panel) has its own turn controller;
 * anything that awaits checks its stamp before it draws (PA-195).
 */
/** A turn read to its end, and how many were before it in this mount: a new one is a new object. */
export type AnsweredTurn = { sessionId: string; n: number };

export const useChatThread = ({ sessions, agent, jobs, jobRows, selectedFileId, notify, giveBackText }: ChatThreadDeps) => {
    const { t, i18n } = useTranslation();
    const transport = useChatTransport();
    const [messages, setMessages] = useFrameBatchedState<Message[]>([]);
    // Older messages the server still has above the first one shown (pages of 50).
    const [hasOlder, setHasOlder] = useState(false);
    const loadingOlderRef = useRef(false);
    const [loading, setLoading] = useState(false);
    // How full the model's window was on the latest agent step, for the
    // composer's gauge (chat-context-gauge-2026-09-22.md). It outlives the
    // turn on purpose: the last reading is what the next turn starts from.
    const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
    const messagesRef = useRef<Message[]>([]);
    const [turns] = useState(createTurnController);
    // The messages sent while the turn answers that the model has not read
    // yet: the state draws them, the ref is read in the same tick.
    const [steers, setSteers] = useState<PendingSteer[]>([]);
    const steersRef = useRef<PendingSteer[]>([]);
    // The turn read last stopped for a card (a question, an approval): told by
    // its events as they come, which the thread draws a frame later.
    const cardWaitsRef = useRef(false);
    // The last turn this mount read to its end: what the box's suggestion of the next message is asked
    // after (chat-input-suggestion-2026-11-28.md). Not a turn stopped, edited away or left, nor one that
    // stopped for a card (the card is the next step).
    const [answered, setAnswered] = useState<AnsweredTurn | null>(null);
    const markAnswered = (sessionId: string) => {
        if (!cardWaitsRef.current) setAnswered((prev) => ({ sessionId, n: (prev?.n ?? 0) + 1 }));
    };
    const updateSteers = (update: (prev: PendingSteer[]) => PendingSteer[]) => {
        steersRef.current = update(steersRef.current);
        setSteers(steersRef.current);
    };

    useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    // Only the reading stops: the turn answers on the server, and opening
    // the chat again joins it (chat-turn-stop-2026-09-30.md).
    useEffect(() => () => { turns.leave(); }, [turns]);

    const updateLastAssistantMessage = (updater: (message: Message) => Message) => {
        setMessages((prev) => {
            if (prev.length === 0) return prev;
            const lastIndex = prev.length - 1;
            if (prev[lastIndex].role !== 'assistant') return prev;
            const updated = [...prev];
            updated[lastIndex] = updater(updated[lastIndex]);
            return updated;
        });
    };

    /** Draw a conversation from the server's rows. */
    const restoreConversation = (detail: ChatSessionDetail) => {
        const restored = hydrateStoredMessages(detail.messages, t('chat.stopped'), attachmentUrlsOf(transport, detail.id).attachmentUrl)
            .map((message) => ({
                ...message,
                presentedFiles: message.presentedFiles ? mergeAppFiles([], message.presentedFiles) : undefined,
            }));
        jobRows.lookUp(jobIdsIn(restored));
        setMessages(restored);
        setHasOlder(detail.has_more);
        // The gauge starts from where this conversation left off rather than
        // from nothing (chat-context-gauge-2026-09-22.md).
        setContextUsage(
            detail.last_prompt_tokens === null
                ? null
                : { promptTokens: detail.last_prompt_tokens, completionTokens: 0, contextLength: detail.last_context_length },
        );
        // The conversation carries its own model; the browser's last choice
        // only seeds a new one.
        agent.adoptConversationModel(detail.model_id);
    };

    const applyStreamPayload = (event: ScreenEvent, answerRef: { current: StreamedAnswer }) => {
        switch (event.type) {
            case 'todo': {
                const items = todoItemsFromPayload(event.items);
                updateLastAssistantMessage((message) => ({ ...message, todos: items }));
                return;
            }
            case 'subagent_start':
            case 'subagent_done':
                updateLastAssistantMessage((message) => upsertSubagent(message, event));
                return;
            case 'session': {
                // The server has written this turn's rows. The numbers are
                // what editing a message needs, and the title is what it just
                // named the conversation (ai-chat-session-storage-2026-09-23.md).
                setMessages((prev) => numberTurnRows(prev, event.user_seq, event.assistant_seq, cameraWordsFromEvent(event.camera), event.row_id, { user: event.user_message_id, assistant: event.assistant_message_id }));
                if (event.title !== undefined) sessions.noteTitle(event.session_id, event.title);
                return;
            }
            case 'context': {
                // Each step reports the whole prompt it read, so this
                // replaces the reading instead of adding to it.
                const usage = contextUsageFromPayload(event);
                if (usage) setContextUsage(usage);
                return;
            }
            case 'status': {
                const { stage, step } = event;
                updateLastAssistantMessage((message) => withStatus(stage === 'step_retry' && step !== undefined ? withoutStepStream(message, step) : message, event));
                return;
            }
            case 'tool_draft':
                updateLastAssistantMessage((message) => withToolDraft(message, event));
                return;
            case 'tool_progress': {
                // A long tool (a transcription) saying what it is waiting on;
                // the running card shows the latest line.
                const { call_id: callId, message: line, state, ahead } = event;
                if (callId) updateLastAssistantMessage((message) => withToolProgress(message, callId, line, state, ahead));
                return;
            }
            case 'metadata': {
                const finalUsage = contextUsageFromPayload(event.context_usage);
                if (finalUsage) setContextUsage(finalUsage);
                updateLastAssistantMessage((message) => applyMetadata(withoutDrafts(message), event));
                return;
            }
            case 'steer': {
                // A message sent while the turn answered went in: it leaves
                // the list over the box, and the trace shows it where it did.
                const { id, content, step } = event;
                if (steersRef.current.some((steer) => steer.id === id)) updateSteers((prev) => prev.filter((steer) => steer.id !== id));
                const trace: ToolTraceItem = { type: 'steer', tool: 'user', step, content };
                updateLastAssistantMessage((message) => ({ ...withoutWait(message), toolTrace: [...(message.toolTrace || []), trace] }));
                return;
            }
            case 'assistant_text': {
                // The step's streamed text was not the answer: it leaves the
                // answer and, unless blank, joins the trace.
                const { step, content } = event;
                const before = answerRef.current;
                answerRef.current = takeBackDraft(before, step);
                const answer = answerRef.current.content;
                const tookBack = answerRef.current !== before;
                if (!content.trim()) {
                    if (tookBack) updateLastAssistantMessage((message) => ({ ...message, content: answer }));
                    return;
                }
                const trace: ToolTraceItem = {
                    type: 'assistant_text',
                    tool: 'assistant',
                    step,
                    label: t('chat.assistantLabel'),
                    content,
                    discarded: event.discarded || undefined,
                };
                updateLastAssistantMessage((message) => ({
                    ...message,
                    content: tookBack ? answer : message.content,
                    toolTrace: [...(message.toolTrace || []), trace],
                }));
                return;
            }
            case 'tool_start': {
                const trace = traceItemFromStart(event);
                const agentId = trace.agent_id;
                updateLastAssistantMessage((message) => (agentId
                    ? appendChildTrace(message, agentId, event.agent_label || '', trace)
                    : { ...message, toolTrace: [...(withoutDraftOf(message, trace.tool, trace.step).toolTrace || []), trace] }));
                return;
            }
            case 'tool_result':
            case 'tool_error': {
                const trace = traceItemFromResult(event);
                const agentId = trace.agent_id;
                updateLastAssistantMessage((message) => (agentId
                    ? appendChildTrace(message, agentId, event.agent_label || '', trace)
                    : { ...message, toolTrace: [...(message.toolTrace || []), trace] }));
                if (event.type === 'tool_result') jobs.registerJobs(records(event.jobs));
                if (event.pending_operation) cardWaitsRef.current = true;
                updateLastAssistantMessage((message) => withEventFilesAndSources(message, event));
                return;
            }
            case 'thinking': {
                const chunk = event.content;
                if (!chunk) return;
                const label = t('chat.thinking.label');
                updateLastAssistantMessage((message) => appendThinkingChunk(withoutWait(message), chunk, event.step, label));
                return;
            }
            case 'draft_token':
            case 'token': {
                const chunk = event.content;
                answerRef.current = event.type === 'draft_token'
                    ? appendDraftToken(answerRef.current, chunk, event.step)
                    : { ...answerRef.current, content: `${answerRef.current.content}${chunk}` };
                const answer = answerRef.current.content;
                updateLastAssistantMessage((message) => ({ ...withoutWait(message), content: answer }));
                return;
            }
            default:
        }
    };

    /** The bubble says the screen tries again: the `attempt`-th of `RECONNECTS`. */
    const showReconnecting = (attempt: number) => updateLastAssistantMessage((message) => ({
        ...message,
        statusStage: 'reconnecting',
        statusAhead: undefined,
        statusDetail: undefined,
        statusProgress: { completed: attempt, total: RECONNECTS },
    }));

    /**
     * Start `turn` with `request`; sent again while it fails with an answer
     * (`isStartSentAgain`), up to `RECONNECTS` times
     * (chat-upstream-errors-2026-12-09.md, chat-retry-not-triggered-2026-12-09.md).
     * A 502 or 504 can also come after the server got the message, so before
     * each sending the screen asks whether the conversation runs a turn, and
     * joins it if so: the message is not sent twice.
     */
    const startTurnReaching = async (request: ChatTurnRequest, turn: ChatTurn): Promise<ChatEventBody> => {
        const { signal } = turn.controller;
        for (let attempt = 1; ; attempt += 1) {
            try {
                return await transport.startTurn(request, signal);
            } catch (err) {
                if (!isStartSentAgain(err) || attempt > RECONNECTS || !turns.isLive(turn)) throw err;
                showReconnecting(attempt);
                if (!(await waitUnlessAborted(reconnectWaitMs(attempt), signal))) throw err;
                try {
                    const running = await transport.followTurn(turn.sessionId, signal);
                    if (running !== 'idle') return running;
                } catch (probe) {
                    // Still not reached: sent again below. Stopped: as the failure.
                    if (isChatAbort(probe)) throw err;
                }
            }
        }
    };

    /**
     * The reading of `turn` broke before its end: join it again in the server
     * (`followTurn` replays its events from the start, so the bubble is drawn
     * again from `startContent`), up to `RECONNECTS` times. A turn that ended
     * meanwhile is read from the stored rows. `'ended'` once its end is drawn;
     * `'lost'` when every try failed or the turn was left. `startUnsure`: the
     * start itself got no answer, so a server with no running turn may never
     * have got the message, and that is not an end to draw: `'unsure'`, unless
     * the turn was joined once, which says the message arrived.
     */
    const rejoinTurn = async (turn: ChatTurn, startContent: string, startUnsure: boolean): Promise<'ended' | 'lost' | 'unsure'> => {
        const { sessionId } = turn;
        let unsure = startUnsure;
        for (let attempt = 1; attempt <= RECONNECTS; attempt += 1) {
            if (!turns.isLive(turn)) return 'lost';
            showReconnecting(attempt);
            if (!(await waitUnlessAborted(reconnectWaitMs(attempt), turn.controller.signal))) return 'lost';
            try {
                const body = await transport.followTurn(sessionId, turn.controller.signal);
                if (!turns.isLive(turn)) return 'lost';
                if (body === 'idle') {
                    if (unsure) return 'unsure';
                    // It ended while the screen was away: the stored rows are the answer.
                    restoreConversation(await transport.fetchSession(sessionId));
                    return 'ended';
                }
                unsure = false;
                turn.answer.current = { content: startContent, draft: null };
                updateLastAssistantMessage((message) => ({
                    ...withoutWait(message),
                    content: startContent,
                    thinking: undefined,
                    toolTrace: [],
                    sources: [],
                    presentedFiles: [],
                    isStreaming: true,
                }));
                const finished = await readChatEvents(body, (event) => {
                    if (turns.isLive(turn)) applyStreamPayload(event, turn.answer);
                });
                if (finished) return 'ended';
            } catch (err) {
                if (isChatAbort(err) || !turns.isLive(turn)) return 'lost';
                console.warn(`Joining the turn again failed (${attempt}/${RECONNECTS}):`, err);
            }
        }
        return unsure ? 'unsure' : 'lost';
    };

    /**
     * Join a turn that is still running in this conversation — sent from
     * another tab, or from this one before it switched away — instead of
     * showing an empty bubble until a reload finds the answer. The server
     * replays the turn's events from the start and follows the rest, so the
     * bubble is drawn by the same code the sending tab uses
     * (ai-chat-multi-session-remaining-2026-09-28.md).
     */
    const followRunningTurn = async (stamp: ViewStamp) => {
        const sessionId = stamp.sessionId;
        if (!sessionId || !turns.isShowing(stamp) || turns.current()) return;
        const turn = turns.begin(sessionId, { joined: true });
        cardWaitsRef.current = false;
        const reload = async () => {
            try {
                const detail = await transport.fetchSession(sessionId);
                if (turns.isShowing(stamp)) restoreConversation(detail);
            } catch {
                // The next open of the conversation reads it again.
            }
        };
        let body: Awaited<ReturnType<typeof transport.followTurn>>;
        try {
            body = await transport.followTurn(sessionId, turn.controller.signal);
        } catch {
            turns.finish(turn);
            return;
        }
        if (!turns.isLive(turn)) return;
        if (body === 'idle') {
            // It ended between the two requests: the stored rows are the answer.
            turns.finish(turn);
            await reload();
            return;
        }
        setLoading(true);
        updateLastAssistantMessage((message) => ({
            ...message,
            content: '',
            thinking: undefined,
            toolTrace: [],
            sources: [],
            presentedFiles: [],
            isStreaming: true,
        }));
        let finished = false;
        try {
            finished = await readChatEvents(body, (event) => {
                if (turns.isLive(turn)) applyStreamPayload(event, turn.answer);
            });
        } catch {
            // Left: the reader switched away, pressed stop or closed the chat.
        }
        if (turns.finish(turn)) {
            setLoading(false);
            updateLastAssistantMessage((message) => ({ ...message, isStreaming: false }));
            if (finished) markAnswered(sessionId);
        }
        // Cut off before the end (too far behind, or the connection dropped):
        // what is stored is more complete than what was drawn.
        if (!finished && !turn.controller.signal.aborted && turns.isShowing(stamp)) await reload();
    };

    // Load whichever conversation is open. The thread is a view of the
    // server's rows now, so switching sessions is a fetch, not a merge
    // (ai-chat-session-storage-2026-09-23.md).
    const showConversation = useEventCallback((sessionId: string | null) => {
        // Already on screen: the conversation `send` created for the message
        // it is sending.
        if (turns.view().sessionId === sessionId) return;
        // Leaving a conversation stops reading the turn in it; the turn
        // itself runs on, and coming back joins it again.
        const stamp = turns.show(sessionId);
        // What was sent to the turn of the conversation left is not sent into the next one.
        if (steersRef.current.length > 0) updateSteers(() => []);
        if (!sessionId) {
            setMessages([]);
            setHasOlder(false);
            setContextUsage(null);
            return;
        }
        void (async () => {
            try {
                const detail = await transport.fetchSession(sessionId);
                if (!turns.isShowing(stamp)) return;
                restoreConversation(detail);
                if (hasRunningTurn(detail)) void followRunningTurn(stamp);
            } catch (error) {
                if (!turns.isShowing(stamp)) return;
                console.warn('Failed to load the conversation:', error);
                setMessages([]);
                notify(t('chat.sessions.loadFailed'));
            }
        })();
    });
    const activeSessionId = sessions.activeId;
    useEffect(() => {
        showConversation(activeSessionId);
    }, [activeSessionId, showConversation]);

    /**
     * The conversation on screen read again: what another tab or device wrote into it (a message, an edit, a turn
     * that began or ended there) shows here too
     * (chat-live-sync-2026-12-15.md). A turn begun elsewhere is joined as on opening the conversation. Not while this
     * screen reads a turn: its own stream draws it.
     */
    const syncFromServer = useEventCallback(async () => {
        const stamp = turns.view();
        const sessionId = stamp.sessionId;
        if (!sessionId || turns.current() || turns.isSettling(sessionId)) return;
        try {
            const detail = await transport.fetchSession(sessionId);
            // A turn begun meanwhile draws itself; one stopped here is winding down, and is not joined again.
            if (!turns.isShowing(stamp) || turns.current() || turns.isSettling(sessionId)) return;
            restoreConversation(detail);
            if (hasRunningTurn(detail)) void followRunningTurn(stamp);
        } catch {
            // The next change, or the next open of the conversation, reads it again.
        }
    });
    // Only while a conversation is open: a chat that is not shown holds no stream.
    const watching = activeSessionId !== null;
    useEffect(() => {
        if (!watching || !transport.watchChanges) return undefined;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const syncSoon = () => {
            if (timer !== null) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                // A turn this screen reads, or read a moment ago: what it changed arrives around its end, and its
                // stream drew it.
                if (turns.current() || Date.now() - turns.lastEndedAt() < OWN_TURN_QUIET_MS) return;
                void syncFromServer();
            }, THREAD_SETTLE_MS);
        };
        const stop = transport.watchChanges({
            onChange: ({ sessionId, change }) => {
                // The list's changes (made, renamed, gone) are the list's; the thread follows what is in it.
                if (sessionId !== turns.view().sessionId || !THREAD_CHANGES.has(change)) return;
                syncSoon();
            },
            onResync: syncSoon,
        });
        return () => {
            stop();
            if (timer !== null) clearTimeout(timer);
        };
    }, [watching, transport, turns, syncFromServer]);

    /** What a turn is asked with. */
    const turnRequest = (fields: {
        text: string;
        attachments: ChatAttachmentPayload[];
        sessionId: string;
        operationFollowUp?: OperationFollowUp;
        hidden: boolean;
        selectedFileId?: string;
        modelId?: string | null;
        editOf?: string;
    }): ChatTurnRequest => {
        const settings = agent.current();
        return {
            text: fields.text,
            attachments: fields.attachments,
            session_id: fields.sessionId,
            operation_followup: fields.operationFollowUp ?? null,
            hidden_user_message: fields.hidden,
            edit_of: fields.editOf,
            selected_file_id: fields.selectedFileId,
            language: i18n.language,
            time_zone: browserTimeZone(),
            model_id: fields.modelId !== undefined ? fields.modelId : settings.modelId,
            permission_mode: settings.permissionMode,
            auto_approve_kinds: settings.autoApproveKinds,
            // The approval's follow-up goes through here too, so it carries the same value.
            thinking: settings.thinking,
            thinking_level: settings.thinkingLevel,
        };
    };

    /**
     * Stop the turn on the server. Aborting only the reading left it running
     * there, holding the conversation (the next message got 409) and writing
     * the rest of the answer (PA-194). The request goes out before the
     * caller lets go of the reading. The next message waits for the turn to
     * wind down; the returned promise says when it has.
     */
    const stopServerTurn = (sessionId: string): Promise<void> => {
        const ended = stopChatTurn(transport, sessionId).then((stopped) => (
            stopped ? waitForTurnToEnd(transport, sessionId, AbortSignal.timeout(STOPPED_TURN_WAIT_MS)) : undefined
        ));
        turns.settle(sessionId, ended);
        return ended;
    };

    /** The messages sent while the turn answered that the model has not read, taken out of the list. */
    const takeSteers = (): string[] => {
        const taken = steersRef.current.map((steer) => steer.text);
        if (taken.length > 0) updateSteers(() => []);
        return taken;
    };

    /**
     * Stop the answer. A joined turn too: stop means the answer stops, whichever tab asked. The server keeps what streamed, marked stopped.
     * Returns the messages sent meanwhile that the model had not read: the caller gives them back to the box, or lets them go.
     */
    const stop = useEventCallback((): string[] => {
        const unread = takeSteers();
        const running = turns.current();
        if (!running) return unread;
        void stopServerTurn(running.sessionId);
        turns.leave();
        setLoading(false);
        const stoppedText = t('chat.stopped');
        updateLastAssistantMessage((message) => markStopped(message, stoppedText));
        return unread;
    });

    /**
     * Before a stop: the message the turn this screen sent was answering, and
     * whether the turn has shown anything (its words, its thinking, its
     * trace, its checklist). None for a hidden follow-up or a joined turn,
     * whose message is not known here to be the last one.
     */
    const stoppedMessage = useEventCallback((): StoppedMessage | null => {
        const running = turns.current();
        if (!running || running.hidden || running.joined) return null;
        const list = messagesRef.current;
        const last = list.length - 1;
        if (last < 1 || list[last].role !== 'assistant' || list[last - 1].role !== 'user') return null;
        const answer = list[last];
        const nothingShown = !answer.content?.trim() && !answer.thinking?.trim() && !answer.toolTrace?.length && !answer.todos?.length;
        return { index: last - 1, message: list[last - 1], nothingShown };
    });

    /**
     * Send a message (or an approval's hidden follow-up). Returns 'refused'
     * when the conversation was still answering an earlier message and wrote
     * nothing of this one.
     */
    const send = useEventCallback(async (request: ChatSendRequest): Promise<'refused' | undefined> => {
        // The controller, not `loading`: a follow-up runs after waiting.
        if (turns.current()) return undefined;
        const text = request.text ?? '';
        const attachments = request.attachments ?? [];
        const { operationFollowUp, onRefused, edit } = request;
        if (!text.trim() && attachments.length === 0 && !operationFollowUp) return undefined;
        // Every turn belongs to a conversation; without one the server would
        // answer with no memory of the last message.
        let view = request.origin ?? turns.view();
        if (!turns.isShowing(view)) return undefined;
        if (!view.sessionId) {
            const created = await sessions.startNew(agent.current().modelId);
            if (!created || !turns.isShowing(view)) {
                if (!created) notify(t('chat.sessions.loadFailed'));
                return undefined;
            }
            // The screen moves to the conversation just made, said out loud
            // here: the load then finds it shown and keeps the bubbles.
            view = turns.show(created);
        }
        const sessionId = view.sessionId as string;

        // The user's words alone: the server tells the model of the files
        // (chat-media-output-and-noise-2026-10-28.md), and records the words.
        const requestText = request.requestText ?? text;
        const suppressUserBubble = request.suppressUserBubble ?? false;
        // A message sent while the model's question waits goes past it: the
        // card settles as answered from the composer, and the server tells
        // the model to read the message (chat-ask-user-2026-10-29.md).
        const passedQuestion = suppressUserBubble || operationFollowUp ? null : openQuestionId(messagesRef.current);
        const followUp: OperationFollowUp | undefined = passedQuestion
            ? { operation_id: passedQuestion, outcome: 'skipped' }
            : operationFollowUp;
        const settleQuestion = (status: 'pending' | 'skipped') => {
            if (passedQuestion) setMessages((prev) => updateOperationCard(prev, passedQuestion, (trace) => ({ ...trace, operation_status: status })));
        };
        const userMsg: Message = {
            role: 'user',
            rowKey: randomUUID(),
            content: text,
            attachments: edit?.attachments ?? sentAttachments(attachments, attachmentUrlsOf(transport, sessionId).attachmentUrl),
        };
        // The stored messages on screen before this one: what the server holds after them is new.
        const known = new Set(messagesRef.current.flatMap((message) => (message.storedId ? [message.storedId] : [])));
        const initialAssistantMsg: Message = { role: 'assistant', rowKey: randomUUID(), content: '', sources: [], presentedFiles: [], toolTrace: [], isStreaming: true };
        // A hidden follow-up continues the last answer's bubble.
        const lastAnswer = suppressUserBubble
            ? [...messagesRef.current].reverse().find((message) => message.role === 'assistant')?.content || ''
            : '';
        const streamingContent = lastAnswer ? `${lastAnswer}${lastAnswer.endsWith('\n') ? '' : '\n'}` : '';

        request.onStart?.();
        settleQuestion('skipped');
        if (suppressUserBubble) updateLastAssistantMessage((message) => ({ ...message, isStreaming: true }));
        else setMessages((prev) => [...prev, userMsg, initialAssistantMsg]);
        const turn: ChatTurn = turns.begin(sessionId, { content: streamingContent, hidden: suppressUserBubble });
        cardWaitsRef.current = false;
        setLoading(true);

        // The server wrote nothing of this message (the conversation is still
        // answering an earlier one, or the message never arrived): the bubbles
        // go, and the message goes back to whoever sent it with the reason. It
        // used to read "failed to connect" and the message was gone (PA-194).
        const giveBack = (reason: SendRefusal): 'refused' => {
            if (suppressUserBubble) updateLastAssistantMessage((message) => ({ ...message, isStreaming: false }));
            // By key: a bubble that said it was reconnecting is another object by now.
            else setMessages((prev) => prev.filter((message) => message.rowKey !== userMsg.rowKey && message.rowKey !== initialAssistantMsg.rowKey));
            settleQuestion('pending');
            onRefused?.(reason);
            return 'refused';
        };

        // The start was never answered, or every try of it failed: whether the
        // message arrived is read from the stored conversation. Saying only
        // that the answer may go on left a message sent offline nowhere: gone
        // from the box, and from the conversation once it was opened again
        // (feature-gaps-2026-12-28.md). Not for a hidden follow-up, whose
        // row the server does not send.
        const settleUnsure = async (reason: SendRefusal): Promise<'refused' | undefined> => {
            let detail: ChatSessionDetail;
            try {
                detail = await transport.fetchSession(sessionId);
            } catch (err) {
                if (!turns.isLive(turn)) return undefined;
                console.warn('Whether the message arrived could not be read:', err);
                updateLastAssistantMessage((message) => ({ ...message, content: t('chat.errors.failedToConnect'), isStreaming: false }));
                onRefused?.('maybeSent');
                return undefined;
            }
            if (!turns.isLive(turn)) return undefined;
            if (!holdsSentMessage(detail, { text: requestText, known, editOf: edit?.of })) return giveBack(reason);
            // It arrived: the stored rows are what became of it, and a turn still running is joined.
            turns.finish(turn);
            setLoading(false);
            restoreConversation(detail);
            if (hasRunningTurn(detail)) void followRunningTurn(turn);
            return undefined;
        };
        // Every try to start the turn was answered with a failure.
        let startFailed = false;

        try {
            // A turn this screen stopped, or an edit's truncate, may still be
            // settling on the server; this message goes after it.
            if (!(await turns.settled(sessionId, SEND_SETTLE_WAIT_MS))) {
                return turns.isLive(turn) ? giveBack('inProgress') : undefined;
            }
            if (!turns.isLive(turn)) return undefined;
            const request = turnRequest({
                text: requestText,
                attachments: attachmentPayloads(attachments),
                sessionId,
                operationFollowUp: followUp,
                hidden: suppressUserBubble,
                selectedFileId: selectedFileId?.trim() || undefined,
                editOf: edit?.of,
            });
            let body: ChatEventBody | undefined;
            try {
                body = await startTurnReaching(request, turn);
            } catch (err) {
                // No answer at all: the server may have got it. Not sent twice;
                // joined below if the server runs it.
                if (!isLostOnTheWay(err) || !turns.isLive(turn)) {
                    startFailed = true;
                    throw err;
                }
                console.warn('The start of the turn got no answer; looking for the turn in the server:', err);
            }
            let finished = false;
            if (body) {
                try {
                    finished = await readChatEvents(body, (event) => {
                        if (turns.isLive(turn)) applyStreamPayload(event, turn.answer);
                    });
                } catch (err) {
                    // A stop or a switch: the catch below. A broken connection: joined again.
                    if (isChatAbort(err) || !turns.isLive(turn)) throw err;
                    console.warn('The answer stream broke off; joining the turn again:', err);
                }
            }
            // The turn runs on in the server: the screen joins it again before it
            // says the connection failed (chat-upstream-errors-2026-12-09.md).
            if (!finished && turns.isLive(turn)) {
                const joined = await rejoinTurn(turn, streamingContent, body === undefined);
                if (!turns.isLive(turn)) return undefined;
                if (joined === 'unsure' && !suppressUserBubble) return await settleUnsure('notSent');
                if (joined !== 'ended') throw new Error('the turn could not be joined again');
            }
            if (turns.isLive(turn)) {
                updateLastAssistantMessage((message) => ({ ...message, isStreaming: false }));
                markAnswered(sessionId);
            }
        } catch (err) {
            // Stopped, edited away or left for another conversation: whoever
            // ended the turn has drawn the bubble already.
            if (!turns.isLive(turn)) return undefined;
            if (isTurnInProgress(err)) return giveBack('inProgress');
            if (startFailed && !suppressUserBubble && !isChatAbort(err)) return await settleUnsure(isChatBusy(err) ? 'busy' : 'notSent');
            // A hidden follow-up the busy chat could not take: the bubble says so, in
            // words, where the answer would be.
            if (isChatBusy(err)) {
                const busyText = t('chat.errors.chatBusy');
                updateLastAssistantMessage((message) => ({ ...message, content: busyText, isStreaming: false }));
                return undefined;
            }
            // The transport reports an abort as a canceled ChatTransportError, not as
            // an AbortError: a stop or an edit while the request was still
            // going out read as a failed connection, and the edit wrote that
            // over the previous answer (PA-284).
            if (isChatAbort(err)) {
                const stoppedText = t('chat.stopped');
                updateLastAssistantMessage((message) => markStopped(message, stoppedText));
                return undefined;
            }
            console.error('Chat error:', err);
            updateLastAssistantMessage((message) => ({ ...message, content: t('chat.errors.failedToConnect'), isStreaming: false }));
        } finally {
            // Only the turn still being read lets go of the composer: a turn
            // started since (here or after a switch) keeps it.
            if (turns.finish(turn)) setLoading(false);
        }
        return undefined;
    });

    /**
     * The turn is over and these were not read: they go as the next message,
     * in the order they were typed (Claude Code's queue does the same). Not
     * while one of them is still going out: its answer calls this again.
     */
    const flushSteers = useEventCallback(() => {
        if (turns.current() || steersRef.current.length === 0 || steersRef.current.some((steer) => steer.sending)) return;
        const text = takeSteers().join('\n\n');
        // A turn that stopped for a card (a question, an approval) waits for
        // the user: a message sent now would go past it unanswered. The words
        // go back to the box instead, for the user to send once they have.
        if (cardWaitsRef.current) {
            giveBackText(text);
            return;
        }
        void send({ text, onRefused: (reason) => giveBackText(text, reason) });
    });
    // The turn ending, and a message's request coming back, are what let them go.
    useEffect(() => {
        flushSteers();
    }, [loading, steers, flushSteers]);



    /**
     * A message for the turn that is answering: its loop reads it before it
     * next asks the model (chat-steer-and-stop-restore-2026-11-23.md). False
     * when no turn is being read here: the caller sends it as a message.
     */
    const steer = useEventCallback((text: string): boolean => {
        const running = turns.current();
        const words = text.trim();
        if (!running || !words) return false;
        const id = randomUUID();
        updateSteers((prev) => [...prev, { id, text: words, sending: true }]);
        void transport.steerTurn(running.sessionId, id, words).catch(() => false).then(() => {
            // Taken or not, it waits for the turn's `steer` event; one the
            // turn did not take goes when the turn is over.
            if (!steersRef.current.some((steer) => steer.id === id)) return;
            updateSteers((prev) => prev.map((steer) => (steer.id === id ? { ...steer, sending: false } : steer)));
        });
        return true;
    });

    /**
     * Cut the thread at the message being edited, here and on the server, or
     * the next turn would be answered against a history the user has already
     * walked back. A turn still running is stopped first: it would refuse
     * the edited message (409) and write its rows after the truncate
     * (PA-194). `restoring` is the composer reading back the message's
     * attachments, which the truncate deletes on the server (PA-246).
     */
    const truncateFrom = useEventCallback((messageIndex: number, message: Message, restoring: Promise<unknown>) => {
        const view = turns.view();
        const running = turns.current();
        // What was sent to the answer being walked back goes with it: it
        // would otherwise go as the next message once the turn has let go.
        takeSteers();
        const runningEnded = running ? stopServerTurn(running.sessionId) : null;
        if (running) {
            turns.leave();
            setLoading(false);
        }
        setMessages((prev) => prev.slice(0, messageIndex));
        const sessionId = view.sessionId;
        if (!sessionId) return;
        // Counted from the end: the newest page has it, older pages may be above.
        const fromEnd = messagesRef.current.length - messageIndex;
        turns.settle(sessionId, (async () => {
            await restoring;
            let seq = message.seq;
            if (seq === undefined) {
                // Edited before the turn's `session` event numbered the rows:
                // the stopped turn still writes them as it winds down, so wait
                // for that and find the message there.
                if (runningEnded) await runningEnded;
                seq = await fetchUserMessageSeq(transport, sessionId, fromEnd).catch(() => undefined);
            }
            if (seq === undefined) return;
            const cut = await transport.truncateSession(sessionId, seq).then(() => true, (error) => {
                console.warn('Failed to truncate the conversation:', error);
                return false;
            });
            // A version taken back gives the line back to the version sent before it, with
            // what followed it (chat-message-edit-branch-2026-11-30.md): read it again to show it.
            // (Read whatever the message: one just sent does not know its versions yet.)
            if (cut && turns.isShowing(view) && !turns.current()) {
                const detail = await transport.fetchSession(sessionId).catch(() => null);
                if (detail && turns.isShowing(view) && !turns.current()) restoreConversation(detail);
            }
        })());
    });

    /**
     * Send `text` as a new version of the user's message at `messageIndex`, edited in its
     * bubble (chat-message-edit-branch-2026-11-30.md). Nothing is deleted: the server sets
     * the line from the message on aside, to be picked again, and the new version's files
     * are the message's own. A turn still running is stopped first (what it writes as it
     * winds down goes to the line set aside). Once answered, the conversation is read again
     * for the versions the bubble pages through.
     */
    const sendVersion = useEventCallback(async (messageIndex: number, message: Message, text: string, onRefused?: ChatSendRequest['onRefused']) => {
        const editOf = message.storedId;
        if (message.role !== 'user' || !editOf) return;
        const view = turns.view();
        const running = turns.current();
        takeSteers();
        const runningEnded = running ? stopServerTurn(running.sessionId) : null;
        if (running) {
            turns.leave();
            setLoading(false);
        }
        if (view.sessionId && runningEnded) turns.settle(view.sessionId, runningEnded);
        setMessages((prev) => prev.slice(0, messageIndex));
        await send({ text, attachments: [], origin: view, onRefused, edit: { of: editOf, attachments: message.attachments } });
        if (turns.isShowing(view)) await reloadConversation();
    });

    /**
     * Put another version of a message the user edited back on the line, and read the
     * conversation again (chat-message-edit-branch-2026-11-30.md). Not while a turn is read.
     */
    const switchVersion = useEventCallback(async (messageId: string) => {
        const view = turns.view();
        if (!view.sessionId || turns.current()) return;
        try {
            await transport.switchVersion(view.sessionId, messageId);
        } catch (error) {
            notify(t('chat.versions.failed', { error: chatErrorMessage(error, '') }));
            return;
        }
        if (turns.isShowing(view)) await reloadConversation();
        // The list's line under the conversation is the version shown now.
        void sessions.refresh();
    });

    /** Where an approval is clicked now. */
    const operationOrigin = useEventCallback((): OperationOrigin => ({ ...turns.view(), modelId: agent.current().modelId }));

    /**
     * Settle the approval card of `operationId` (and the message holding it),
     * but only while the screen still shows the conversation it was clicked
     * in (PA-195).
     */
    const updateOperationCardIn = useEventCallback((
        origin: ViewStamp,
        operationId: string,
        updateTrace: (trace: ToolTraceItem) => ToolTraceItem,
        updateMessage?: (message: Message) => Message,
    ) => {
        if (!turns.isShowing(origin)) return;
        setMessages((prev) => updateOperationCard(prev, operationId, updateTrace, updateMessage));
    });

    /**
     * Tell the model how an approval went, in the conversation the card was
     * in. A turn of this mount still answering there holds the
     * conversation, so the follow-up waits for it instead of colliding with
     * it (409). When the screen has moved on by then, the follow-up is sent
     * without being drawn: the server keeps it, and the conversation shows
     * it when opened again (PA-195).
     */
    const sendFollowUp = useEventCallback(async (origin: OperationOrigin, operationFollowUp: OperationFollowUp) => {
        const sessionId = origin.sessionId;
        if (!sessionId) return;
        const resumeText = t('chat.prompts.resumeRequest');
        for (let attempt = 0; attempt < 2; attempt += 1) {
            // Another tab's turn held the conversation (409): wait for it
            // once, then try again (PA-194).
            if (attempt > 0) await waitForTurnToEnd(transport, sessionId, AbortSignal.timeout(STOPPED_TURN_WAIT_MS));
            for (let running = turns.current(); running?.sessionId === sessionId; running = turns.current()) {
                await running.ended;
            }
            if (turns.isShowing(origin)) {
                const outcome = await send({ requestText: resumeText, suppressUserBubble: true, operationFollowUp, origin });
                if (outcome !== 'refused') return;
                continue;
            }
            try {
                const body = await transport.startTurn(turnRequest({
                    text: resumeText,
                    attachments: [],
                    sessionId,
                    operationFollowUp,
                    hidden: true,
                    modelId: origin.modelId,
                }));
                // Read to the end: a turn whose reader leaves is stored as stopped.
                await readChatEvents(body, () => undefined);
                return;
            } catch (error) {
                if (isTurnInProgress(error)) continue;
                console.warn('Failed to send the outcome of an operation:', error);
                return;
            }
        }
    });

    /** Leaving the conversation: nothing still in flight for it may draw into the next one (PA-195). */
    const leave = useEventCallback(() => {
        turns.show(null);
        takeSteers();
        jobs.reset();
        setMessages([]);
        setHasOlder(false);
        setLoading(false);
        setContextUsage(null);
    });

    /**
     * The page of messages above the first one shown, put in front of it
     * (the reader scrolled up to it). Only while the same conversation is on
     * screen; one page at a time.
     */
    const loadOlder = useEventCallback(async () => {
        const stamp = turns.view();
        const first = messagesRef.current[0]?.storedId;
        if (!hasOlder || !stamp.sessionId || !first || loadingOlderRef.current) return;
        loadingOlderRef.current = true;
        try {
            const detail = await transport.fetchSession(stamp.sessionId, first);
            if (!turns.isShowing(stamp)) return;
            const older = hydrateStoredMessages(detail.messages, t('chat.stopped'), attachmentUrlsOf(transport, stamp.sessionId).attachmentUrl)
                .map((message) => ({
                    ...message,
                    presentedFiles: message.presentedFiles ? mergeAppFiles([], message.presentedFiles) : undefined,
                }));
            jobRows.lookUp(jobIdsIn(older));
            setMessages((prev) => (prev[0]?.storedId === first ? [...older, ...prev] : prev));
            setHasOlder(detail.has_more);
        } catch (error) {
            console.warn('Failed to load older messages:', error);
        } finally {
            loadingOlderRef.current = false;
        }
    });

    /**
     * What a stored message's folded part holds, fetched when it is opened:
     * the thinking the server kept, or the trace items it cut
     * (chat-history-light-2026-10-23.md).
     */
    const loadMessageDetails = useEventCallback(async (rowKey: string, part: 'thinking' | 'trace') => {
        const stamp = turns.view();
        const message = messagesRef.current.find((candidate) => candidate.rowKey === rowKey);
        if (!stamp.sessionId || !message?.storedId) return;
        const details = await transport.fetchMessageDetails(stamp.sessionId, message.storedId, part);
        if (!turns.isShowing(stamp)) return;
        setMessages((prev) => prev.map((candidate) => {
            if (candidate.rowKey !== rowKey) return candidate;
            if (part === 'thinking') return { ...candidate, thinking: details.thinking ?? '' };
            const whole = (details.tool_trace ?? []) as unknown as ToolTraceItem[];
            return { ...candidate, toolTrace: restoreAbridgedTrace(candidate.toolTrace ?? [], whole) };
        }));
    });

    /**
     * Delete the words a camera frame left in a message: the server drops
     * them from the stored conversation and from what later turns send.
     * Only between turns (the server answers 409 otherwise, and the words
     * stay), so the screen does not offer it while one is being read.
     */
    const deleteCameraWords = useEventCallback(async (rowKey: string, attachmentId: string) => {
        const { sessionId } = turns.view();
        if (!sessionId) return;
        await transport.deleteCameraWords(attachmentId, sessionId);
        setMessages((prev) => prev.map((candidate) => (candidate.rowKey !== rowKey ? candidate : {
            ...candidate,
            attachments: candidate.attachments?.map((attachment) =>
                attachment.id === attachmentId ? { ...attachment, content: undefined } : attachment),
        })));
    });

    /**
     * Read the conversation on screen again from the server: what a call of the dialogue wrote into it
     * (`useDialogueCall`). Nothing is done while a turn is read here, whose own rows are the thread's.
     */
    const reloadConversation = useEventCallback(async () => {
        const stamp = turns.view();
        if (!stamp.sessionId || turns.current()) return;
        try {
            const detail = await transport.fetchSession(stamp.sessionId);
            if (turns.isShowing(stamp) && !turns.current()) restoreConversation(detail);
        } catch {
            // The next open of the conversation reads it again.
        }
    });

    return {
        messages,
        reloadConversation,
        hasOlder,
        loadOlder,
        loadMessageDetails,
        deleteCameraWords,
        loading,
        /** The last turn this mount read to its end (a new object each time). */
        answered,
        contextUsage,
        /** A turn of this mount is being read (sent here, or joined). */
        isAnswering: () => turns.current() !== null,
        /** Sent while the turn answers, not read by the model yet. */
        steers,
        steer,
        takeSteers: useEventCallback(takeSteers),
        stoppedMessage,
        view: () => turns.view(),
        isShowing: (stamp: ViewStamp) => turns.isShowing(stamp),
        send,
        sendVersion,
        switchVersion,
        stop,
        truncateFrom,
        leave,
        operationOrigin,
        updateOperationCardIn,
        sendFollowUp,
    };
};
