import { createContext, useContext } from 'react';
import type { AiStatus, ChatMemories, ChatPreferences, ChatScheduleInput, ChatSchedules, MessageDetails, ThinkingLevel, VoiceTranscript } from './types/chatApi.generated';
import type { Capabilities } from './types/capabilities.generated';
import type { SpeechSource } from './ui/speech/speechTypes';
import type {
    ChatFileUpload,
    ChatSearchHit,
    ChatSessionDetail,
    ChatSessionPatch,
    ChatSessionSummary,
    ChatUploadStatus,
} from './chatSessionsApi';
import type { ChatAttachmentPayload, PendingOperation, PermissionMode } from './chatTypes';
import type { OperationFollowUp } from './operationFollowUp';

/**
 * What the chat asks of the server behind it (ai-router-2026-11-01.md, F3).
 *
 * The chat draws a conversation and talks to whoever holds it: the
 * conversation store, the turn and its stream, the cards' operations, the
 * attachments, the recordings, the user's instructions and the status of the
 * AI. It reads none of that over a URL of its own, so another app can give
 * it a server of its own (AI-Router, an app's own back end) and the chat does
 * not change. `packageBoundary.test.ts` keeps the package from reaching the
 * app's own code.
 *
 * Methods and values only, no hooks, and no `this`: the chat takes them apart
 * (`const { attachmentUrl } = transport`). A call that fails rejects with a
 * `ChatTransportError` (what the chat reads of a failure is in it) or, for a
 * request the caller cancelled with its signal, an `AbortError`.
 */

/** Why a call failed, as far as the chat tells failures apart. */
export class ChatTransportError extends Error {
    /** The HTTP status, when the server answered. */
    readonly status?: number;
    /** The server's machine-readable code (`turn_in_progress`, `chat_busy`), when it sent one. */
    readonly code?: string;
    /** The server's own words, when it sent some (`message` falls back to the transport's). */
    readonly detail?: string;
    /** The caller cancelled it (its signal fired): nothing to report. */
    readonly canceled: boolean;

    constructor(init: { message: string; status?: number; code?: string; detail?: string; canceled?: boolean; cause?: unknown }) {
        super(init.message, { cause: init.cause });
        this.name = 'ChatTransportError';
        this.status = init.status;
        this.code = init.code;
        this.detail = init.detail;
        this.canceled = init.canceled ?? false;
    }
}

export const isChatTransportError = (error: unknown): error is ChatTransportError => error instanceof ChatTransportError;

/** The HTTP status of a failed call, whatever threw it. */
export const chatErrorStatus = (error: unknown): number | undefined => (isChatTransportError(error) ? error.status : undefined);

/** The text to show for a failure: the server's own words when it sent some, else `fallback`. */
export const chatErrorMessage = (error: unknown, fallback: string): string => {
    if (isChatTransportError(error)) return error.detail || fallback;
    if (error instanceof Error) return error.message.trim() || fallback;
    if (typeof error === 'string') return error.trim() || fallback;
    return fallback;
};

/** Whether a failure was the caller cancelling (its signal fired), not an error to report. */
export const isChatAbort = (error: unknown): boolean => (
    (isChatTransportError(error) && error.canceled)
    || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError')
);

/** The body of a turn: what `startTurn` hands the app's server. */
export interface ChatTurnRequest {
    text: string;
    attachments: ChatAttachmentPayload[];
    session_id: string;
    operation_followup: OperationFollowUp | null;
    hidden_user_message: boolean;
    /**
     * The message of the user's this one is a new version of: the line from it on is set
     * aside, not deleted, and its files go with the new version (chat-message-edit-branch-2026-11-30.md).
     */
    edit_of?: string;
    /** The app's id of the file the user has open (`selected-file-id` of `<ai-chat>`), for an app that has one. */
    selected_file_id?: string;
    language: string;
    /** The browser's time zone (IANA): the model is told when the message was sent, in it (chat-design-memory-schedule-2026-11-23.md T1). */
    time_zone?: string;
    model_id: string | null;
    permission_mode: PermissionMode;
    auto_approve_kinds: string[];
    thinking: boolean | null;
    thinking_level: ThinkingLevel | null;
}

/** A turn's stream of events (server-sent events), as the bytes the reader reads. */
export type ChatEventBody = ReadableStream<Uint8Array> | null;

export interface ChatTransport {
    // The conversation store.
    listSessions(limit?: number): Promise<ChatSessionSummary[]>;
    createSession(modelId: string | null): Promise<ChatSessionSummary>;
    /** The conversation and its newest page of messages, or the page before the message `before`. */
    fetchSession(id: string, before?: string): Promise<ChatSessionDetail>;
    /** What a stored message's folded parts hold: the kept thinking, or the trace uncut. */
    fetchMessageDetails(sessionId: string, messageId: string, part: 'thinking' | 'trace'): Promise<MessageDetails>;
    patchSession(id: string, patch: ChatSessionPatch): Promise<ChatSessionSummary>;
    deleteSession(id: string): Promise<void>;
    searchSessions(q: string, signal?: AbortSignal): Promise<ChatSearchHit[]>;
    /** Drop `fromSeq` and everything after it: a message taken back by a stop. */
    truncateSession(id: string, fromSeq: number): Promise<void>;
    /** Another version of a message the user edited, put back on the line the conversation shows (chat-message-edit-branch-2026-11-30.md). */
    switchVersion(id: string, messageId: string): Promise<void>;

    // Turns.
    /** Send a message and read the answer as it streams. */
    startTurn(request: ChatTurnRequest, signal?: AbortSignal): Promise<ChatEventBody>;
    /**
     * Read the turn a conversation is running, from where it stands;
     * `'idle'` when it has none (it ended, or never began).
     */
    followTurn(sessionId: string, signal?: AbortSignal): Promise<ChatEventBody | 'idle'>;
    /** Stop the caller's running turn in a conversation. Rejects when none was running or the request failed. */
    stopTurn(sessionId: string): Promise<void>;
    /**
     * Hear what changes in the caller's conversations elsewhere (another tab, another device, a schedule)
     * (chat-live-sync-2026-12-15.md): `onChange` with each change, `onResync` when some
     * may have been missed (the connection came back, or fell behind). The answer stops listening. An app that cannot
     * tell leaves it out: the chat then reads its list and conversation only when it opens them.
     */
    watchChanges?(listener: ChatChangeListener): () => void;
    /**
     * Hear that what the chat keeps for the caller beside their conversations changed elsewhere: another tab, the
     * model (a memory it kept), a schedule's run (code-leftovers-2026-12-20.md L11). The dialog that shows it reads
     * it again. The answer stops listening. An app that cannot tell leaves it out.
     */
    watchSettings?(listener: ChatSettingsListener): () => void;
    /**
     * A message for the caller's turn that is answering in a conversation: its loop
     * reads it before it next asks the model, and the turn's `steer` event says when
     * it has. False when the turn did not take it (it is ending, or none runs): the
     * message is then the next turn's (chat-steer-and-stop-restore-2026-11-23.md).
     */
    steerTurn(sessionId: string, id: string, text: string): Promise<boolean>;
    /**
     * The message the user is likely to type next, after the answer that ended the
     * conversation; null when the server has none (the answer did not end well, no
     * model guesses). The box shows it faintly and Tab takes it
     * (chat-input-suggestion-2026-11-28.md). An app without it leaves it out.
     */
    suggestNext?(sessionId: string, signal?: AbortSignal): Promise<string | null>;
    /** Run the operation of an approval card; the answer is the server's, as it came. */
    executeOperation(operation: PendingOperation): Promise<Record<string, unknown>>;

    // Attachments and files.
    /**
     * Where a file of the conversation `sessionId` is read from (an `<img src>`, a
     * link, `readUrl`). A file is found through its conversation: another's id
     * is not found.
     */
    attachmentUrl(attachmentId: string, sessionId: string): string;
    /** Optional lightweight preview URL (e.g. WebP/JPEG) for inline image display; falls back to `attachmentUrl`. */
    attachmentPreviewUrl?(attachmentId: string, sessionId: string): string;
    /** Where a file of the app's is read from, by the app's id of it (what a job the app follows made, `ChatHost.jobs`). */
    fileUrl(id: string): string;
    /** The bytes at a URL this transport made. */
    readUrl(url: string, signal?: AbortSignal): Promise<ArrayBuffer>;
    /**
     * A file of a conversation, copied into the app at `place` (what the
     * app's picker answered, `ChatHost.PlacePicker`); the answer is where it
     * went, in the app's words. Asked only of an app that gives a picker.
     */
    saveAttachment(attachmentId: string, place: string, sessionId: string): Promise<{ place: string }>;
    /** Delete the words a camera frame left in a message. */
    deleteCameraWords(attachmentId: string, sessionId: string): Promise<void>;
    /** Stream a file (a recording, a document, any file too large for the request) ahead of the message that sends it. */
    uploadFile(file: File, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<ChatFileUpload>;
    /** Where the transcription an upload started stands. */
    uploadStatus(uploadId: string): Promise<ChatUploadStatus>;
    /**
     * The words of a voice recording. `onWords` is told the words as they are heard (a window of a
     * long recording, or all of a short one at once); the answer is the whole.
     */
    transcribe(recording: Blob, filename: string, signal?: AbortSignal, onWords?: (words: string) => void): Promise<VoiceTranscript>;

    /**
     * Where the dialogue call's WebSocket of the conversation `sessionId` is (`ws:` or `wss:`; the app's own
     * origin). Asked only when the status says the call can be a dialogue (`AiStatus.dialogue`); an app
     * that has no such door leaves it out (voice-call-dialogue-2026-11-21.md).
     */
    dialogueSocketUrl?(sessionId: string): string;

    /**
     * Where the live view of the conversation's page in the user's browser on the server is (a WebSocket,
     * `ws:` or `wss:`; the app's own origin): its frames, and the user's own hand in it
     * (browser-server-chromium-2026-11-29.md). An app with no such browser leaves it out.
     */
    browserLiveUrl?(sessionId: string): string;

    // Settings and state.
    getPreferences(): Promise<ChatPreferences>;
    /** Save the user's instructions to the chat; the answer is what the server kept. */
    setCustomInstructions(text: string): Promise<ChatPreferences>;
    /**
     * What the chat remembers of the user across conversations (chat-design-memory-schedule-2026-11-23.md M1):
     * each call answers the whole list. An app without a memory leaves it out (and the chat shows none).
     */
    memories?: {
        list(): Promise<ChatMemories>;
        add(text: string): Promise<ChatMemories>;
        forget(id: string): Promise<ChatMemories>;
        setEnabled(enabled: boolean): Promise<ChatMemories>;
    };
    /**
     * The user's schedules: a request the server sends at set times in a conversation of its own
     * (chat-design-memory-schedule-2026-11-23.md S2). Each change answers the whole list; `run` starts one now.
     * An app without them leaves it out.
     */
    schedules?: {
        list(): Promise<ChatSchedules>;
        create(input: ChatScheduleInput): Promise<ChatSchedules>;
        update(id: string, input: ChatScheduleInput): Promise<ChatSchedules>;
        remove(id: string): Promise<ChatSchedules>;
        run(id: string): Promise<void>;
    };
    /** What the AI side can do now: the models, and whether it hears and speaks. What the chat can do is `fetchCapabilities`. */
    fetchStatus(options?: { timeoutMs?: number }): Promise<AiStatus>;
    /**
     * What the server offers the caller now: the built-in tools of a turn,
     * the models and the services and connections behind them (the chat
     * server's `GET /v1/capabilities`). "What it can do" is made of it
     * (`capabilityGuide.ts`); an app whose server cannot say gets the generic
     * sentence there.
     */
    fetchCapabilities(options?: { timeoutMs?: number }): Promise<Capabilities>;

    /** Reading aloud: the engine and the one player that plays what it makes. */
    speech: SpeechSource;
}

/** What happened to one of the caller's conversations (`watchChanges`). */
export type ChatChangeKind = 'created' | 'updated' | 'deleted' | 'messages' | 'turn_started' | 'turn_ended';

export interface ChatChange {
    sessionId: string;
    change: ChatChangeKind;
}

/** What the chat keeps for the caller beside their conversations (`watchSettings`). */
export type ChatSettingsKind = 'memory' | 'schedules' | 'instructions' | 'shares';

export interface ChatSettingsListener {
    onChange: (kind: ChatSettingsKind) => void;
    onResync: () => void;
}

export interface ChatChangeListener {
    onChange: (change: ChatChange) => void;
    onResync: () => void;
}

export const ChatTransportContext = createContext<ChatTransport | undefined>(undefined);

export const useChatTransport = (): ChatTransport => {
    const transport = useContext(ChatTransportContext);
    if (transport === undefined) {
        throw new Error('useChatTransport must be used within a ChatTransportContext.Provider');
    }
    return transport;
};
