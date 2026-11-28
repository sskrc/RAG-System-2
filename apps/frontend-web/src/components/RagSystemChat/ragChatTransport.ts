import { ApiError, apiClient, apiFetch, apiUrl, routes } from '../../lib/api';
import type { AiStatus, ChatMemories, ChatPreferences, ChatSchedules, MessageDetails, VoiceTranscript } from '../../chat/types/chatApi.generated';
import type { Capabilities } from '../../chat/types/capabilities.generated';
import { ragSpeech } from '../../lib/speech/ragSpeech';
import type {
    ChatMediaUpload,
    ChatSearchHit,
    ChatSessionDetail,
    ChatSessionPatch,
    ChatSessionSummary,
    ChatUploadStatus,
} from '../../chat/chatSessionsApi';
import { ChatTransportError, type ChatTransport } from '../../chat/chatTransport';
import { readVoiceEvents } from '../../chat/voiceStream';

/**
 * RAG-System as the chat's server: the routes of `lib/api/routes.ts`, read
 * with the app's own client, handed over as the `ChatTransport` the chat asks
 * for (chatTransport.ts, ai-router-2026-11-01.md F3).
 *
 * The chat reads a failure as a `ChatTransportError`, so this is where the
 * client's `ApiError` becomes one. Nothing here uses `this`: the chat takes
 * the methods apart (`const { attachmentUrl } = transport`).
 */

/** What the chat is told of a failure of the app's client. */
export const chatTransportError = (error: unknown): unknown => (
    error instanceof ApiError
        ? new ChatTransportError({
            message: error.message,
            status: error.status,
            code: error.code,
            detail: error.detail,
            canceled: error.kind === 'canceled',
            cause: error,
        })
        : error
);

/** `call`, with its failure told the way the chat reads it. */
const told = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
        return await call();
    } catch (error) {
        throw chatTransportError(error);
    }
};

const EVENT_STREAM = 'text/event-stream';

export const ragChatTransport: ChatTransport = {
    listSessions: (limit = 100) => told(async (): Promise<ChatSessionSummary[]> => {
        const response = await apiClient.get(apiUrl(routes.aiChatSessions, { query: { limit } }));
        const sessions = response.data?.sessions;
        return Array.isArray(sessions) ? sessions : [];
    }),

    createSession: (modelId) => told(async (): Promise<ChatSessionSummary> => {
        const response = await apiClient.post(apiUrl(routes.aiChatSessions), { model_id: modelId || null });
        return response.data;
    }),

    fetchSession: (id, before) => told(async (): Promise<ChatSessionDetail> => {
        const response = await apiClient.get(apiUrl(routes.aiChatSession, { session_id: id }, before ? { query: { before } } : undefined));
        return response.data;
    }),

    fetchMessageDetails: (sessionId, messageId, part) => told(async (): Promise<MessageDetails> => {
        const response = await apiClient.get(apiUrl(
            routes.aiChatMessageDetails,
            { session_id: sessionId, message_id: messageId },
            { query: { part } },
        ));
        return response.data;
    }),

    patchSession: (id: string, patch: ChatSessionPatch) => told(async (): Promise<ChatSessionSummary> => {
        const response = await apiClient.patch(apiUrl(routes.aiChatSession, { session_id: id }), patch);
        return response.data;
    }),

    deleteSession: (id) => told(async () => {
        await apiClient.delete(apiUrl(routes.aiChatSession, { session_id: id }));
    }),

    searchSessions: (q, signal) => told(async (): Promise<ChatSearchHit[]> => {
        const response = await apiClient.get(apiUrl(routes.aiChatSearch, { query: { q } }), { signal });
        const hits = response.data?.hits;
        return Array.isArray(hits) ? hits : [];
    }),

    truncateSession: (id, fromSeq) => told(async () => {
        await apiClient.post(apiUrl(routes.aiChatSessionTruncate, { session_id: id }), { from_seq: fromSeq });
    }),

    startTurn: (request, signal) => told(async () => {
        const response = await apiFetch(apiUrl(routes.aiChat), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: EVENT_STREAM },
            signal,
            body: JSON.stringify(request),
        });
        return response.body;
    }),

    followTurn: (sessionId, signal) => told(async () => {
        const response = await apiFetch(apiUrl(routes.aiChatSessionStream, { session_id: sessionId }), {
            headers: { Accept: EVENT_STREAM },
            signal,
        });
        // 204: the conversation has no turn running.
        return response.status === 204 ? 'idle' : response.body;
    }),

    stopTurn: (sessionId) => told(async () => {
        await apiFetch(apiUrl(routes.aiChatStop), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: sessionId }),
        });
    }),

    steerTurn: async (sessionId, id, text) => {
        try {
            await apiFetch(apiUrl(routes.aiChatSteer), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ session_id: sessionId, id, text }),
            });
            return true;
        } catch {
            return false;
        }
    },

    suggestNext: (sessionId, signal) => told(async () => {
        const response = await apiClient.post<{ suggestion: string | null }>(apiUrl(routes.aiChatSessionSuggestion, { session_id: sessionId }), undefined, { signal });
        return response.data.suggestion ?? null;
    }),

    claimBrowserCall: (sessionId, callId) => told(async () => {
        try {
            await apiFetch(apiUrl(routes.aiChatBrowserCallClaim, { session_id: sessionId, call_id: callId }), { method: 'POST' });
            return true;
        } catch (error) {
            // Taken by another tab, or over: this tab runs nothing.
            if (error instanceof ApiError && (error.status === 404 || error.status === 409)) return false;
            throw error;
        }
    }),

    answerBrowserCall: (sessionId, callId, answer) => told(async () => {
        await apiFetch(apiUrl(routes.aiChatBrowserCallResult, { session_id: sessionId, call_id: callId }), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(answer),
        });
    }),

    executeOperation: (operation) => told(async () => {
        const response = await apiClient.post<Record<string, unknown>>(apiUrl(routes.aiOperationsExecute), { operation });
        return response.data;
    }),

    attachmentUrl: (attachmentId, sessionId) => apiUrl(routes.aiChatAttachment, { session_id: sessionId, attachment_id: attachmentId }),
    attachmentPreviewUrl: (attachmentId, sessionId) => `${apiUrl(routes.aiChatAttachment, { session_id: sessionId, attachment_id: attachmentId })}?preview=1`,

    // The call's dialogue: the same origin's socket (the server refuses any other page).
    dialogueSocketUrl: (sessionId) => {
        const url = new URL(apiUrl(routes.aiChatDialogue, { session_id: sessionId }), window.location.href);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        return url.toString();
    },

    // The id of a file a job made is the file's uuid (`chatJobOf`).
    fileUrl: (id) => apiUrl(routes.file, { uuid: id }),

    readUrl: (url, signal) => told(async () => {
        const response = await apiFetch(url, { signal });
        return response.arrayBuffer();
    }),

    // The place is a folder's path (`RagPlacePicker`), and so is the answer.
    saveAttachment: (attachmentId, place, sessionId) => told(async () => {
        const response = await apiClient.post<{ path: string }>(
            apiUrl(routes.aiChatAttachmentSave, { session_id: sessionId, attachment_id: attachmentId }),
            { parent_path: place },
        );
        return { place: response.data.path };
    }),

    deleteCameraWords: (attachmentId, sessionId) => told(async () => {
        await apiClient.delete(apiUrl(routes.aiChatCameraWords, { session_id: sessionId, attachment_id: attachmentId }));
    }),

    uploadMedia: (file, onProgress, signal) => told(async () => {
        const form = new FormData();
        form.append('file', file, file.name);
        const response = await apiClient.post<ChatMediaUpload>(apiUrl(routes.aiChatUploads), form, {
            signal,
            // A multi-GB file is minutes of upload; the default timeout would
            // cut it off.
            timeout: 0,
            onUploadProgress: (event) => {
                if (event.total) onProgress(Math.min(1, event.loaded / event.total));
            },
        });
        return response.data;
    }),

    uploadStatus: (uploadId) => told(async () => {
        const response = await apiClient.get<ChatUploadStatus>(apiUrl(routes.aiChatUpload, { upload_id: uploadId }));
        return response.data;
    }),

    // The words come as server-sent events as AI-Router hears them: a refusal is a status before the first.
    transcribe: (recording, filename, signal, onWords) => told(async () => {
        const form = new FormData();
        form.append('audio', recording, filename);
        // The old call was cut at two minutes: so is this, by the caller's signal or by its own.
        const controller = new AbortController();
        const cancel = () => controller.abort();
        signal?.addEventListener('abort', cancel);
        if (signal?.aborted) cancel();
        const timer = setTimeout(cancel, 120_000);
        try {
            const response = await apiFetch(apiUrl(routes.aiChatTranscribe), { method: 'POST', headers: { Accept: EVENT_STREAM }, body: form, signal: controller.signal });
            const heard: { whole: VoiceTranscript | null } = { whole: null };
            await readVoiceEvents(response.body, (event) => {
                if (event.type === 'delta') onWords?.(event.text);
                else if (event.type === 'done') heard.whole = { text: event.text, language: event.language };
                else throw new ChatTransportError({ message: event.message || 'the transcription broke off', status: 502, detail: event.message || undefined });
            });
            if (!heard.whole) throw new ChatTransportError({ message: 'the words ended before they were whole', status: 502 });
            return heard.whole;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            // An `error` event that was thrown leaves the body open: it is let go.
            controller.abort();
        }
    }),

    getPreferences: () => told(async () => {
        const response = await apiClient.get<ChatPreferences>(apiUrl(routes.aiChatPreferences));
        return response.data;
    }),

    setCustomInstructions: (text) => told(async () => {
        const response = await apiClient.put<ChatPreferences>(apiUrl(routes.aiChatPreferences), { custom_instructions: text });
        return response.data;
    }),

    memories: {
        list: () => told(async () => (await apiClient.get<ChatMemories>(apiUrl(routes.aiChatMemories))).data),
        add: (text) => told(async () => (await apiClient.post<ChatMemories>(apiUrl(routes.aiChatMemories), { text })).data),
        forget: (id) => told(async () => (await apiClient.delete<ChatMemories>(apiUrl(routes.aiChatMemory, { id }))).data),
        setEnabled: (enabled) => told(async () => (await apiClient.put<ChatMemories>(apiUrl(routes.aiChatMemoriesEnabled), { enabled })).data),
    },

    schedules: {
        list: () => told(async () => (await apiClient.get<ChatSchedules>(apiUrl(routes.aiChatSchedules))).data),
        create: (input) => told(async () => (await apiClient.post<ChatSchedules>(apiUrl(routes.aiChatSchedules), input)).data),
        update: (id, input) => told(async () => (await apiClient.put<ChatSchedules>(apiUrl(routes.aiChatSchedule, { id }), input)).data),
        remove: (id) => told(async () => (await apiClient.delete<ChatSchedules>(apiUrl(routes.aiChatSchedule, { id }))).data),
        run: (id) => told(async () => {
            await apiClient.post(apiUrl(routes.aiChatScheduleRun, { id }));
        }),
    },

    fetchStatus: (options) => told(async () => {
        const response = await apiClient.get<AiStatus>(apiUrl(routes.aiStatus), options?.timeoutMs === undefined ? undefined : { timeout: options.timeoutMs });
        return response.data;
    }),

    // What a turn can do is the chat server's to say (`GET /v1/capabilities` there): the
    // backend passes on what it last heard. With no chat server it answers 503, and the
    // chat says the general sentence in "what it can do".
    fetchCapabilities: (options) => told(async () => {
        const response = await apiClient.get<Capabilities>(apiUrl(routes.aiChatCapabilities), options?.timeoutMs === undefined ? undefined : { timeout: options.timeoutMs });
        return response.data;
    }),

    speech: ragSpeech,
};
