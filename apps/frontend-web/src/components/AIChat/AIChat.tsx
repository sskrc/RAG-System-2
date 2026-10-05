import React, { useState, useRef, useEffect, useCallback } from 'react';
import { api, apiClient, apiFetch, isAbortLike, isApiError } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import { ArrowUp, Square, Bot, User, Sparkles, Loader2, FileText, X, ExternalLink, Menu, Code2, ChevronDown, ChevronUp, Info, Plus, AlertTriangle, Check, Image as ImageIcon, Copy, Pencil, ShieldCheck, ShieldAlert, ListChecks, Circle, CircleDot, CircleCheck, CircleX, MessageSquarePlus, Film, Music } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useIsCompact } from '../../hooks/useIsCompact';
import OverlayScrollbar from '../common/OverlayScrollbar';
import { useConversion } from '../../contexts/ConversionContext';
import { useImageUpscale } from '../../contexts/ImageUpscaleContext';
import { useConfig } from '../../contexts/ConfigContext';
import { getStatusString } from '../../services/ConversionService';
import { getJobStatus as getImageUpscaleJobStatus } from '../../services/ImageUpscaleService';
import GrowiMarkdownPreview from '../Markdown/GrowiMarkdownPreview';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import { Thumbnail } from '../FileExplorer/Components/Thumbnail';
import type { Inode } from '../../types';
import { copyTextToClipboard } from '../../utils/clipboard';
import { isImeComposing } from '../../utils/ime';
import { formatSize } from '../../utils/fileUtils';
import { discardLegacyChatHistory } from '../../utils/chatHistoryStorage';

import type {
    ChatAttachment,
    ChatAttachmentPayload,
    ContextUsage,
    Message,
    PermissionMode,
    PresentedFileItem,
    SearchImageItem,
    ToolTraceItem,
} from './chatTypes';
import {
    DOCUMENT_ATTACHMENT_EXTENSIONS,
    IMAGE_ATTACHMENT_EXTENSIONS,
    MAX_BINARY_ATTACHMENT_BYTES,
    MAX_IMAGE_ATTACHMENTS,
    MAX_MEDIA_ATTACHMENT_BYTES,
    MAX_TEXT_ATTACHMENT_BYTES,
    MAX_TOTAL_BINARY_ATTACHMENT_BYTES,
    MAX_TOTAL_TEXT_ATTACHMENT_BYTES,
    TEXT_ATTACHMENT_EXTENSIONS,
    attachmentIdForFile,
    attachmentsBackInComposer,
    fileExtension,
    formatBytes,
    formatDuration,
    looksLikeText,
    mediaKindForFile,
    mediaKindOfAttachment,
    mimeForFile,
    readAsDataUrl,
    restoreAttachmentsForEditing,
    revokeAttachmentPreviewUrl,
} from './chatAttachments';
import ChatSessionList from './ChatSessionList';
import { readChatEvents } from './chatStream';
import {
    fetchAttachmentDataUrl,
    fetchAttachmentText,
    fetchChatSession,
    fetchChatUploadStatus,
    fetchUserMessageSeq,
    hasRunningTurn,
    hydrateStoredMessages,
    isTurnInProgress,
    stopChatTurn,
    truncateChatSession,
    uploadChatMedia,
    waitForTurnToEnd,
} from './chatSessionsApi';
import type { ChatSessionDetail } from './chatSessionsApi';
import { useChatSessions } from './useChatSessions';
import ContextGauge from './ContextGauge';
import {
    appendDraftToken,
    attachmentsToShow,
    contextUsageFromPayload,
    mergePresentedFiles,
    mergeSources,
    messageHasTimelineActivity,
    messageHasTimelineThinking,
    presentedFileFolder,
    presentedFileLayout,
    presentedFileToInode,
    presentedFilesFromUploaded,
    previewablePresentedFiles,
    resolvePresentedFileInode,
    takeBackDraft,
    todoItemsFromPayload,
    updateOperationCard,
} from './chatMessages';
import type { StreamedAnswer } from './chatMessages';
import { createTurnController } from './turnController';
import { conversionJobIdsIn, useConversionJobRows } from './useConversionJobRows';
import type { ChatTurn, ViewStamp } from './turnController';

/**
 * How long a message waits for the server to finish with a turn this screen
 * stopped (or an edit's truncate) before it is handed back as "still
 * answering" (PA-194). A stopped turn usually ends within a second; one
 * still waiting for the GPU does not stop until it has it.
 */
const SEND_SETTLE_WAIT_MS = 15_000;
/** How long the screen follows a stopped turn to see it end. */
const STOPPED_TURN_WAIT_MS = 120_000;

/** One row of `/ai/status` `models.chat.available` (an endpoint-table LLM row). */
interface ChatModelOption {
    id: string;
    label: string;
    service: string;
    provider: string;
    model: string;
    url: string;
    group: string;
    caption: boolean;
    chat_default: boolean;
}

interface ChatInterfaceProps {
    onMenuClick?: () => void;
    onNavigate?: (tab: string) => void;
    selectedFileUuid?: string;
    autoFocus?: boolean;
}

const ChatInterface: React.FC<ChatInterfaceProps> = ({ onMenuClick, onNavigate, selectedFileUuid, autoFocus }) => {
    const { t, i18n } = useTranslation();
    const { registerJob } = useConversion();
    // Conversion job rows keep their last state after the transfer widget
    // lets a job go (PA-287).
    const conversionRows = useConversionJobRows();
    const { config: shellConfig } = useConfig();
    const { jobs: imageUpscaleJobs, registerJob: registerImageUpscaleJob } = useImageUpscale();
    const [messages, setMessages] = useState<Message[]>([]);
    // The conversation list. Both mounts of the chat (the tab and the
    // preview's Ctrl+L panel) share the *last opened* conversation rather
    // than one hidden global one (ai-chat-session-storage-2026-09-23.md).
    const sessions = useChatSessions(true);
    const [sessionsDrawerOpen, setSessionsDrawerOpen] = useState(false);
    const [input, setInput] = useState('');
    const [loading, setLoading] = useState(false);
    // `siblings` are the openable cards of the same message, so the overlay can
    // page through them with prev/next like the explorer does.
    const [previewTarget, setPreviewTarget] = useState<{
        uuid: string;
        filename: string;
        inode?: Inode;
        siblings: PresentedFileItem[];
        index: number;
        /** Open a video at this moment (a `video_frames` still was clicked). */
        videoStartMs?: number;
    } | null>(null);
    const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
    // Recordings on their way to `/ai/chat/uploads`, and the polls that watch
    // the transcription each upload started, by composer attachment id.
    const mediaUploadsRef = useRef(new Map<string, AbortController>());
    const uploadPollsRef = useRef(new Map<string, number>());
    const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
    const [dragActive, setDragActive] = useState(false);
    const [guideOpen, setGuideOpen] = useState(false);
    const [aiStatus, setAiStatus] = useState<any>(null);
    // How full the model's window was on the latest agent step, for the
    // composer's gauge (chat-context-gauge-2026-09-22.md). It outlives the
    // turn on purpose: the last reading is what the next turn starts from.
    const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
    // Which endpoint-table row answers this chat. The choice lives in the
    // browser; the backend falls back to the `chat_default` row when the id
    // is absent or no longer in the table (llm-model-rows-2026-09-20.md).
    const CHAT_MODEL_STORAGE_KEY = 'aiChat.modelId';
    const [chatModelId, setChatModelId] = useState<string>(() => {
        try {
            return window.localStorage.getItem(CHAT_MODEL_STORAGE_KEY) || '';
        } catch {
            return '';
        }
    });
    const chatModelIdRef = useRef(chatModelId);
    chatModelIdRef.current = chatModelId;
    const availableChatModels: ChatModelOption[] = Array.isArray(aiStatus?.models?.chat?.available)
        ? aiStatus.models.chat.available
        : [];
    const activeChatModel = availableChatModels.find((model) => model.id === chatModelId)
        || availableChatModels.find((model) => model.chat_default)
        || availableChatModels[0];
    const selectChatModel = (id: string) => {
        setChatModelId(id);
        try {
            if (id) window.localStorage.setItem(CHAT_MODEL_STORAGE_KEY, id);
            else window.localStorage.removeItem(CHAT_MODEL_STORAGE_KEY);
        } catch {
            // Private windows and blocked storage: the choice just does not persist.
        }
        // A conversation stays on the model it was answered with, so the
        // switch moves *this* conversation. The browser's copy is only the
        // default a new one starts from.
        if (sessions.activeId) void sessions.setModel(sessions.activeId, id || null);
    };
    // Two-step permission (chat-agent-upgrade-2026-09-20.md): `ask` stops
    // destructive tools for a click, `full` lets them run inside the turn.
    // The admin can take `full` away (`ai_chat_full_access_enabled`).
    const PERMISSION_MODE_STORAGE_KEY = 'aiChat.permissionMode';
    const [permissionMode, setPermissionMode] = useState<PermissionMode>(() => {
        try {
            return window.localStorage.getItem(PERMISSION_MODE_STORAGE_KEY) === 'full' ? 'full' : 'ask';
        } catch {
            return 'ask';
        }
    });
    const fullAccessAllowed = shellConfig?.ai_chat_full_access_enabled !== false;
    const effectivePermissionMode: PermissionMode = fullAccessAllowed ? permissionMode : 'ask';
    const permissionModeRef = useRef<PermissionMode>(effectivePermissionMode);
    permissionModeRef.current = effectivePermissionMode;
    // "Always allow" answers, per operation kind, for this page session only.
    const autoApproveKindsRef = useRef<Set<string>>(new Set());
    const [composerNotice, setComposerNotice] = useState<string | null>(null);
    const composerNoticeTimerRef = useRef<number | null>(null);
    const showComposerNotice = (text: string) => {
        setComposerNotice(text);
        if (composerNoticeTimerRef.current) window.clearTimeout(composerNoticeTimerRef.current);
        composerNoticeTimerRef.current = window.setTimeout(() => setComposerNotice(null), 7000);
    };
    const togglePermissionMode = () => {
        if (!fullAccessAllowed) {
            showComposerNotice(t('chat.permission.disabled'));
            return;
        }
        const next: PermissionMode = permissionMode === 'full' ? 'ask' : 'full';
        setPermissionMode(next);
        try {
            window.localStorage.setItem(PERMISSION_MODE_STORAGE_KEY, next);
        } catch {
            // Private windows and blocked storage: the choice just does not persist.
        }
        setComposerNotice(null);
    };
    const allowKindAlways = (kind: string) => {
        const trimmed = kind.trim();
        if (trimmed) autoApproveKindsRef.current.add(trimmed);
    };
    const [expandedDetails, setExpandedDetails] = useState<Set<number>>(new Set());
    const [expandedThinking, setExpandedThinking] = useState<Set<number>>(new Set());
    const [expandedTraceThinking, setExpandedTraceThinking] = useState<Set<string>>(new Set());
    const [expandedDiffs, setExpandedDiffs] = useState<Set<string>>(new Set());
    /** `run_code` sources, collapsed until asked for. */
    const [expandedCode, setExpandedCode] = useState<Set<string>>(new Set());
    const [expandedSubagents, setExpandedSubagents] = useState<Set<string>>(new Set());
    // The model switcher is a listbox that opens upward from the composer
    // (the composer sits at the bottom edge, so a native <select> would open
    // off-screen or over the bar). Click / tap outside closes it; keys are
    // handled on the anchor itself so the global shortcut layer is not touched.
    const [modelMenuOpen, setModelMenuOpen] = useState(false);
    const modelMenuRef = useRef<HTMLDivElement>(null);
    const modelChipRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!modelMenuOpen) return;
        const closeIfOutside = (event: MouseEvent | TouchEvent) => {
            if (modelMenuRef.current && !modelMenuRef.current.contains(event.target as Node)) {
                setModelMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', closeIfOutside);
        document.addEventListener('touchstart', closeIfOutside);
        return () => {
            document.removeEventListener('mousedown', closeIfOutside);
            document.removeEventListener('touchstart', closeIfOutside);
        };
    }, [modelMenuOpen]);
    const modelOptionElements = () => Array.from(
        modelMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [],
    );
    const openModelMenu = () => {
        setModelMenuOpen(true);
        window.requestAnimationFrame(() => {
            const options = modelOptionElements();
            (options.find((option) => option.getAttribute('aria-selected') === 'true') ?? options[0])?.focus();
        });
    };
    const handleModelMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!modelMenuOpen) {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                openModelMenu();
            }
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setModelMenuOpen(false);
            modelChipRef.current?.focus();
            return;
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') return;
        const options = modelOptionElements();
        if (options.length === 0) return;
        event.preventDefault();
        const current = options.findIndex((option) => option === document.activeElement);
        const next = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? options.length - 1
                : event.key === 'ArrowDown'
                    ? (current + 1) % options.length
                    : (current - 1 + options.length) % options.length;
        options[next].focus();
    };
    const scrollRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    // Any edit in the chat box puts the GPU queues on standby so the answer
    // starts immediately; the claim expires by itself after ~15s of silence.
    const lastTypingPingRef = useRef(0);
    const notifyChatActivity = () => {
        const now = Date.now();
        if (now - lastTypingPingRef.current < 4000) return;
        lastTypingPingRef.current = now;
        void apiFetch(api.fs('ai/chat/activity'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model_id: chatModelIdRef.current || null }),
        }).catch(() => {});
    };
    const fileInputRef = useRef<HTMLInputElement>(null);
    const noticeTimerRef = useRef<number | null>(null);
    const registeredAiJobIdsRef = useRef<Set<string>>(new Set());
    const attachmentsRef = useRef<ChatAttachment[]>([]);
    const messagesRef = useRef<Message[]>([]);
    // Which conversation this mount is showing, and the turn it reads (one
    // it sent, or one it joined). Each mount — the tab and the preview
    // panel — has its own; anything that awaits checks its stamp before it
    // draws (PA-195).
    const [turns] = useState(createTurnController);
    const previewRequestSeqRef = useRef(0);
    const previewHistoryActiveRef = useRef(false);
    const stoppedTextRef = useRef(t('chat.stopped'));
    const stickToBottomRef = useRef(true);

    const focusComposer = useCallback(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        try {
            textarea.focus({ preventScroll: true });
        } catch {
            textarea.focus();
        }
    }, []);

    // Icon sizes and the labels that drop off the session buttons. Same
    // condition the stylesheet uses, so a short screen gets the compact
    // answer too.
    const isMobile = useIsCompact();

    useEffect(() => {
        stoppedTextRef.current = t('chat.stopped');
    }, [t]);

    const isScrolledNearBottom = useCallback((element: HTMLDivElement) => {
        return element.scrollHeight - element.scrollTop - element.clientHeight < 96;
    }, []);

    const handleMessagesScroll = useCallback(() => {
        const element = scrollRef.current;
        if (!element) return;
        stickToBottomRef.current = isScrolledNearBottom(element);
    }, [isScrolledNearBottom]);

    useEffect(() => {
        if (!stickToBottomRef.current) return;
        const frame = window.requestAnimationFrame(() => {
            const element = scrollRef.current;
            if (!element) return;
            element.scrollTop = element.scrollHeight;
        });
        return () => window.cancelAnimationFrame(frame);
    }, [messages]);

    useEffect(() => {
        if (!autoFocus) return;
        const timer = window.setTimeout(() => {
            focusComposer();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [autoFocus, focusComposer]);

    useEffect(() => {
        attachmentsRef.current = attachments;
    }, [attachments]);

    useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    const registerImageUpscaleJobs = useCallback((messagesToScan: Message[]) => {
        messagesToScan.forEach((message) => {
            if (message.role !== 'assistant' || !message.toolTrace) return;
            message.toolTrace.forEach((trace) => {
                if (trace.type !== 'tool_result' || trace.tool !== 'image_upscale' || !trace.job_id) return;
                const imageUpscaleJobId = String(trace.job_id || '').trim();
                if (!imageUpscaleJobId || registeredAiJobIdsRef.current.has(imageUpscaleJobId)) return;
                registeredAiJobIdsRef.current.add(imageUpscaleJobId);
                // 復元したジョブを盲目的に Pending で登録すると、完了済みジョブの
                // 自動ダウンロードがリロードのたびに再実行されたり、サーバーから
                // 消えたジョブを永久にポーリングし続けたりするため、サーバーの
                // 現在状態を確認してから登録する。404 (期限切れ・再起動) なら追跡しない。
                void getImageUpscaleJobStatus(imageUpscaleJobId)
                    .then((current) => {
                        registerImageUpscaleJob({
                            source_uuid: trace.source_uuid,
                            source_label: trace.source_label,
                            download_url: trace.download_url,
                            status_url: trace.status_url,
                            ...current,
                            id: imageUpscaleJobId,
                            downloaded: getStatusString(current.status) === 'Completed',
                        });
                    })
                    .catch(() => {
                        // ジョブがもう存在しない — トレース側は完了表示にフォールバックする
                    });
            });
        });
    }, [registerImageUpscaleJob]);

    /** Draw a conversation from the server's rows. */
    const restoreConversation = (detail: ChatSessionDetail) => {
        const restored = hydrateStoredMessages(detail.messages, stoppedTextRef.current)
            .map((message) => ({
                ...message,
                presentedFiles: message.presentedFiles
                    ? mergePresentedFiles([], message.presentedFiles)
                    : undefined,
            }));
        registerImageUpscaleJobs(restored);
        conversionRows.lookUp(conversionJobIdsIn(restored));
        setMessages(restored);
        // The gauge starts from where this conversation left off
        // rather than from nothing (chat-context-gauge-2026-09-22.md).
        setContextUsage(
            detail.last_prompt_tokens === null
                ? null
                : {
                    promptTokens: detail.last_prompt_tokens,
                    completionTokens: 0,
                    contextLength: detail.last_context_length,
                },
        );
        // The conversation carries its own model; the browser's
        // last choice only seeds a new one.
        if (detail.model_id) setChatModelId(detail.model_id);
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
        const reload = async () => {
            try {
                const detail = await fetchChatSession(sessionId);
                if (turns.isShowing(stamp)) restoreConversation(detail);
            } catch {
                // The next open of the conversation reads it again.
            }
        };
        let response: Response;
        try {
            response = await apiFetch(api.chatSessionStream(sessionId), {
                headers: { Accept: 'text/event-stream' },
                signal: turn.controller.signal,
            });
        } catch {
            turns.finish(turn);
            return;
        }
        if (!turns.isLive(turn)) return;
        if (response.status === 204) {
            // It ended between the two requests: the stored rows are the answer.
            turns.finish(turn);
            await reload();
            return;
        }
        setLoading(true);
        stickToBottomRef.current = true;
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
            finished = await readChatEvents(response.body, (event) => {
                if (turns.isLive(turn)) applyStreamPayload(event, turn.answer);
            });
        } catch {
            // Left: the reader switched away, pressed stop or closed the chat.
        } finally {
            if (turns.finish(turn)) {
                setLoading(false);
                updateLastAssistantMessage((message) => ({ ...message, isStreaming: false }));
            }
        }
        // Cut off before the end (too far behind, or the connection dropped):
        // what is stored is more complete than what was drawn.
        if (!finished && !turn.controller.signal.aborted && turns.isShowing(stamp)) await reload();
    };

    // Load whichever conversation is open. The thread is a view of the
    // server's rows now, so switching sessions is a fetch, not a merge
    // (ai-chat-session-storage-2026-09-23.md).
    useEffect(() => {
        const sessionId = sessions.activeId;
        // Already on screen: this effect running again, or the conversation
        // handleSend created for the message it is sending.
        if (turns.view().sessionId === sessionId) return;
        // Leaving a conversation stops reading the turn in it; the turn
        // itself runs on, and coming back joins it again.
        const stamp = turns.show(sessionId);
        if (!sessionId) {
            setMessages([]);
            setContextUsage(null);
            return;
        }
        const load = async () => {
            try {
                const detail = await fetchChatSession(sessionId);
                if (!turns.isShowing(stamp)) return;
                restoreConversation(detail);
                if (hasRunningTurn(detail)) void followRunningTurn(stamp);
            } catch (error) {
                if (!turns.isShowing(stamp)) return;
                console.warn('Failed to load the conversation:', error);
                setMessages([]);
                showComposerNotice(t('chat.sessions.loadFailed'));
            }
        };
        void load();
        // `showComposerNotice` and `t` are stable enough for a load keyed on
        // the session id; re-running this on every render would refetch the
        // thread mid-turn.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessions.activeId, registerImageUpscaleJobs]);

    // The conversation this browser used to keep for itself.
    useEffect(() => {
        discardLegacyChatHistory();
    }, []);

    useEffect(() => {
        const uploads = mediaUploadsRef.current;
        const polls = uploadPollsRef.current;
        return () => {
            // Only the reading stops: the turn answers on the server, and
            // opening the chat again joins it (chat-turn-stop-2026-09-30.md).
            turns.leave();
            attachmentsRef.current.forEach((attachment) => {
                if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
            });
            if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
            uploads.forEach((controller) => controller.abort());
            polls.forEach((timer) => window.clearTimeout(timer));
        };
    }, [turns]);

    const showAttachmentNotice = useCallback((message: string) => {
        setAttachmentNotice(message);
        if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = window.setTimeout(() => setAttachmentNotice(null), 4200);
    }, []);

    const patchAttachment = useCallback((id: string, update: Partial<ChatAttachment>) => {
        setAttachments((prev) => prev.map((attachment) => (
            attachment.id === id ? { ...attachment, ...update } : attachment
        )));
    }, []);

    const stopMediaUpload = useCallback((id: string) => {
        mediaUploadsRef.current.get(id)?.abort();
        mediaUploadsRef.current.delete(id);
        const poll = uploadPollsRef.current.get(id);
        if (poll !== undefined) window.clearTimeout(poll);
        uploadPollsRef.current.delete(id);
    }, []);

    // The transcription an upload starts runs on the server while the user
    // types; the chip says when the words are ready. The poll ends when the
    // attachment leaves the composer (sent or removed): from then on the
    // turn itself reports on it (chat-media-input-2026-09-25.md 3-C).
    const pollUploadTranscript = useCallback((id: string, uploadId: string) => {
        const tick = async () => {
            uploadPollsRef.current.delete(id);
            if (!attachmentsRef.current.some((attachment) => attachment.id === id)) return;
            const status = await fetchChatUploadStatus(uploadId);
            if (!attachmentsRef.current.some((attachment) => attachment.id === id)) return;
            if (status) {
                patchAttachment(id, { transcriptState: status.transcript, transcriptDetail: status.detail });
                if (status.transcript === 'ready' || status.transcript === 'failed' || status.transcript === 'none') return;
            }
            uploadPollsRef.current.set(id, window.setTimeout(() => { void tick(); }, 3000));
        };
        uploadPollsRef.current.set(id, window.setTimeout(() => { void tick(); }, 1500));
    }, [patchAttachment]);

    // A recording is streamed ahead of the message: it is too big for the
    // chat request's base64, and the upload is what starts its transcription.
    const startMediaUpload = useCallback((id: string, file: File) => {
        const controller = new AbortController();
        mediaUploadsRef.current.set(id, controller);
        void uploadChatMedia(file, (fraction) => patchAttachment(id, { uploadProgress: fraction }), controller.signal)
            .then((uploaded) => {
                mediaUploadsRef.current.delete(id);
                patchAttachment(id, {
                    uploadId: uploaded.upload_id,
                    uploadState: 'uploaded',
                    uploadProgress: 1,
                    mime: uploaded.mime || file.type,
                    duration: typeof uploaded.duration === 'number' ? uploaded.duration : undefined,
                    transcriptState: 'running',
                });
                pollUploadTranscript(id, uploaded.upload_id);
            })
            .catch((error: unknown) => {
                mediaUploadsRef.current.delete(id);
                if (isApiError(error) && error.kind === 'canceled') return;
                setAttachments((prev) => prev.filter((attachment) => attachment.id !== id));
                showAttachmentNotice(t('chat.attachments.uploadFailed', {
                    name: file.name,
                    error: isApiError(error) ? error.message : String(error),
                }));
            });
    }, [patchAttachment, pollUploadTranscript, showAttachmentNotice, t]);

    const registerFfmpegJobs = useCallback((jobs: Array<Record<string, any>> = []) => {
        jobs.forEach((job) => {
            const jobId = String(job.job_id || job.id || '').trim();
            if (!jobId || registeredAiJobIdsRef.current.has(jobId)) return;
            registeredAiJobIdsRef.current.add(jobId);
            const sourcePath = String(job.source_path || job.source || '').trim();
            const sourceLabel = String(job.source_path || job.source_label || '').trim();
            registerJob({
                id: jobId,
                source: sourcePath,
                target: String(job.target_format || ''),
                status: 'Pending',
                progress: 0,
                output_uuid: null,
                output_filename: sourceLabel ? `${sourceLabel} -> ${String(job.target_format || '').toUpperCase()}` : null,
                parent_ino: null,
                save_to_storage: job.save_to_storage ?? true,
            });
        });
    }, [registerJob]);

    const registerAiImageUpscaleJobs = useCallback((jobs: Array<Record<string, any>> = []) => {
        jobs.forEach((job) => {
            const jobId = String(job.job_id || job.id || '').trim();
            if (!jobId || registeredAiJobIdsRef.current.has(jobId)) return;
            registeredAiJobIdsRef.current.add(jobId);
            registerImageUpscaleJob({
                id: jobId,
                source: String(job.source || job.source_uuid || job.source_label || ''),
                source_uuid: job.source_uuid || undefined,
                source_label: job.source_label || undefined,
                target: String(job.output_filename || job.source_label || ''),
                status: 'Pending',
                progress: 0,
                created_at: Date.now() / 1000,
                model_id: String(job.model_id || ''),
                scale: typeof job.scale === 'number' ? job.scale : 0,
                output_uuid: null,
                output_filename: job.output_filename || null,
                parent_ino: null,
                save_to_storage: typeof job.save_to_storage === 'boolean' ? job.save_to_storage : true,
                downloaded: false,
                download_url: job.download_url,
                status_url: job.status_url,
                events_url: job.events_url,
                stage: 'queued',
                stage_detail: 'waiting for worker',
            });
        });
    }, [registerImageUpscaleJob]);

    const updateLastAssistantMessage = (updater: (message: Message) => Message) => {
        setMessages((prev) => {
            if (prev.length === 0) return prev;
            const updated = [...prev];
            const lastIndex = updated.length - 1;
            if (updated[lastIndex].role !== 'assistant') return prev;
            updated[lastIndex] = updater(updated[lastIndex]);
            return updated;
        });
    };

    const appendToolTrace = (trace: ToolTraceItem) => {
        updateLastAssistantMessage((message) => ({
            ...message,
            toolTrace: [...(message.toolTrace || []), trace],
        }));
    };

    const appendThinkingTraceChunk = (chunk: string, step?: number) => {
        updateLastAssistantMessage((message) => {
            const toolTrace = [...(message.toolTrace || [])];
            const lastIndex = toolTrace.length - 1;
            const lastTrace = lastIndex >= 0 ? toolTrace[lastIndex] : undefined;
            if (lastTrace?.type === 'thinking' && lastTrace.step === step) {
                toolTrace[lastIndex] = {
                    ...lastTrace,
                    content: `${lastTrace.content || ''}${chunk}`,
                };
            } else {
                toolTrace.push({
                    type: 'thinking',
                    tool: 'thinking',
                    label: t('chat.thinking'),
                    step,
                    content: chunk,
                });
            }
            return {
                ...message,
                toolTrace,
                rawDetails: {
                    ...(message.rawDetails || {}),
                    thinking: `${String((message.rawDetails as Record<string, unknown> | undefined)?.thinking || '')}${chunk}`,
                },
            };
        });
    };

    // A `task` sub-agent's own card, created on `subagent_start` (or on its
    // first tool event, if that arrives first) and settled on `subagent_done`.
    const upsertSubagentTrace = (payload: Record<string, unknown>) => {
        const agentId = String(payload.agent_id || '');
        if (!agentId) return;
        updateLastAssistantMessage((message) => {
            const toolTrace = [...(message.toolTrace || [])];
            const index = toolTrace.findIndex((trace) => trace.type === 'subagent' && trace.agent_id === agentId);
            const existing = index >= 0 ? toolTrace[index] : undefined;
            const done = payload.type === 'subagent_done';
            const next: ToolTraceItem = {
                type: 'subagent',
                tool: 'task',
                agent_id: agentId,
                label: String(payload.description || existing?.label || 'task'),
                step: typeof payload.step === 'number' ? payload.step : existing?.step,
                call_id: typeof payload.call_id === 'string' ? payload.call_id : existing?.call_id,
                children: existing?.children || [],
                duration_ms: typeof payload.duration_ms === 'number' ? payload.duration_ms : existing?.duration_ms,
                subagent: {
                    description: String(payload.description || existing?.subagent?.description || ''),
                    agent: String(payload.agent || existing?.subagent?.agent || 'explore'),
                    model_id: String(payload.model_id || existing?.subagent?.model_id || ''),
                    model_label: String(payload.model_label || existing?.subagent?.model_label || ''),
                    status: done ? (payload.error ? 'error' : 'done') : 'running',
                    report: typeof payload.report === 'string' ? payload.report : existing?.subagent?.report,
                    steps: typeof payload.steps === 'number' ? payload.steps : existing?.subagent?.steps,
                    tool_calls: typeof payload.tool_calls === 'number' ? payload.tool_calls : existing?.subagent?.tool_calls,
                    error: typeof payload.error === 'string' ? payload.error : existing?.subagent?.error,
                    pending: payload.pending === true || existing?.subagent?.pending === true,
                },
            };
            if (index >= 0) {
                toolTrace[index] = next;
            } else {
                toolTrace.push(next);
            }
            return { ...message, toolTrace };
        });
    };

    const appendChildTrace = (agentId: string, agentLabel: string, child: ToolTraceItem) => {
        updateLastAssistantMessage((message) => {
            const toolTrace = [...(message.toolTrace || [])];
            let index = toolTrace.findIndex((trace) => trace.type === 'subagent' && trace.agent_id === agentId);
            if (index < 0) {
                toolTrace.push({
                    type: 'subagent',
                    tool: 'task',
                    agent_id: agentId,
                    label: agentLabel || 'task',
                    children: [],
                    subagent: { description: agentLabel, agent: 'explore', model_id: '', model_label: '', status: 'running' },
                });
                index = toolTrace.length - 1;
            }
            const parent = toolTrace[index];
            toolTrace[index] = { ...parent, children: [...(parent.children || []), child] };
            return { ...message, toolTrace };
        });
    };

    /** "Downloading the model... 42% (1.1 GB / 2.6 GB)"; bytes are per blob, as `ollama pull` shows them. */
    const formatDownloadStage = (progress: Message['statusProgress']) => {
        const label = t('chat.stageModelDownloading', 'Downloading the model...');
        if (!progress) return label;
        const percent = Math.min(100, Math.floor((progress.completed / progress.total) * 100));
        return `${label} ${percent}% (${formatSize(progress.completed)} / ${formatSize(progress.total)})`;
    };

    const applyStreamPayload = (parsed: any, answerRef: { current: StreamedAnswer }) => {
        if (!parsed || typeof parsed !== 'object') return;

        if (parsed.type === 'todo') {
            const items = todoItemsFromPayload(parsed.items);
            updateLastAssistantMessage((message) => ({ ...message, todos: items }));
            return;
        }

        if (parsed.type === 'subagent_start' || parsed.type === 'subagent_done') {
            upsertSubagentTrace(parsed);
            return;
        }

        if (parsed.type === 'session') {
            // The server has written this turn's rows. The numbers are what
            // editing a message needs, and the title is what it just named
            // the conversation (ai-chat-session-storage-2026-09-23.md).
            const userSeq = typeof parsed.user_seq === 'number' ? parsed.user_seq : undefined;
            const assistantSeq = typeof parsed.assistant_seq === 'number' ? parsed.assistant_seq : undefined;
            setMessages((prev) => {
                const next = [...prev];
                for (let index = next.length - 1; index >= 0; index -= 1) {
                    if (next[index].role === 'assistant' && next[index].seq === undefined) {
                        next[index] = { ...next[index], seq: assistantSeq };
                        continue;
                    }
                    if (next[index].role === 'user' && next[index].seq === undefined) {
                        next[index] = { ...next[index], seq: userSeq };
                        break;
                    }
                }
                return next;
            });
            if (typeof parsed.session_id === 'string' && typeof parsed.title === 'string') {
                sessions.noteTitle(parsed.session_id, parsed.title);
            }
            return;
        }

        if (parsed.type === 'context') {
            // Each step reports the whole prompt it read, so this replaces
            // the reading instead of adding to it.
            const usage = contextUsageFromPayload(parsed);
            if (usage) setContextUsage(usage);
            return;
        }

        if (parsed.type === 'status') {
            const stage = typeof parsed.stage === 'string' ? parsed.stage : '';
            const total = typeof parsed.total === 'number' && parsed.total > 0 ? parsed.total : null;
            const completed = typeof parsed.completed === 'number' ? parsed.completed : 0;
            updateLastAssistantMessage((message) => ({
                ...message,
                statusStage: stage,
                statusDetail: typeof parsed.detail === 'string' ? parsed.detail : undefined,
                statusProgress: total === null ? undefined : { completed, total },
            }));
            return;
        }

        // A long tool (a transcription) saying what it is waiting on; the
        // running card shows the latest line.
        if (parsed.type === 'tool_progress') {
            const callId = typeof parsed.call_id === 'string' ? parsed.call_id : '';
            const line = typeof parsed.message === 'string' ? parsed.message : '';
            if (!callId) return;
            updateLastAssistantMessage((message) => ({
                ...message,
                toolTrace: (message.toolTrace || []).map((trace) => (
                    trace.type === 'tool_start' && trace.call_id === callId ? { ...trace, progress: line } : trace
                )),
            }));
            return;
        }

        if (parsed.type === 'metadata') {
            const finalUsage = contextUsageFromPayload(parsed.context_usage);
            if (finalUsage) setContextUsage(finalUsage);
            const stateJobs = parsed.raw_outputs?.workflow_state?.ffmpeg_jobs;
            if (Array.isArray(stateJobs)) registerFfmpegJobs(stateJobs);
            const incomingPresentedFiles = Array.isArray(parsed.presented_files) ? parsed.presented_files : [];
            updateLastAssistantMessage((message) => ({
                ...message,
                sources: mergeSources(message.sources, parsed.sources || []),
                presentedFiles: mergePresentedFiles(message.presentedFiles, incomingPresentedFiles),
                context: typeof parsed.context === 'string' ? parsed.context : message.context,
                rawDetails: {
                    ...(message.rawDetails || {}),
                    raw_outputs: parsed.raw_outputs ?? (message.rawDetails as Record<string, unknown> | undefined)?.raw_outputs,
                    tool_plan: parsed.tool_plan ?? (message.rawDetails as Record<string, unknown> | undefined)?.tool_plan,
                    query_profile: parsed.query_profile ?? (message.rawDetails as Record<string, unknown> | undefined)?.query_profile,
                    tool_trace: parsed.tool_trace ?? (message.rawDetails as Record<string, unknown> | undefined)?.tool_trace,
                    context: typeof parsed.context === 'string' ? parsed.context : message.context,
                    sources: parsed.sources || message.sources || [],
                    presented_files: incomingPresentedFiles.length > 0 ? incomingPresentedFiles : message.presentedFiles || [],
                    mode: parsed.mode ?? (message.rawDetails as Record<string, unknown> | undefined)?.mode,
                },
            }));
            return;
        }

        // The step's streamed text was not the answer: it leaves the answer
        // and, unless blank, joins the trace.
        if (parsed.type === 'assistant_text') {
            const step = typeof parsed.step === 'number' ? parsed.step : undefined;
            const content = String(parsed.content || '');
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
                label: t('chat.assistantLabel', { defaultValue: 'Assistant' }),
                content,
                discarded: typeof parsed.discarded === 'string' && parsed.discarded ? parsed.discarded : undefined,
            };
            updateLastAssistantMessage((message) => ({
                ...message,
                content: tookBack ? answer : message.content,
                toolTrace: [...(message.toolTrace || []), trace],
            }));
            return;
        }

        if (parsed.type === 'tool_start' || parsed.type === 'tool_result' || parsed.type === 'tool_error') {
            const traceItem: ToolTraceItem = {
                type: parsed.type,
                tool: String(parsed.tool || 'tool'),
                call_id: parsed.call_id,
                step: typeof parsed.step === 'number' ? parsed.step : undefined,
                agent_id: typeof parsed.agent_id === 'string' && parsed.agent_id ? parsed.agent_id : undefined,
                auto_approved: typeof parsed.auto_approved === 'string' && parsed.auto_approved ? parsed.auto_approved : undefined,
                label: parsed.label,
                detail: parsed.detail,
                content: parsed.content,
                summary: parsed.summary,
                error: parsed.error,
                duration_ms: typeof parsed.duration_ms === 'number' ? parsed.duration_ms : undefined,
                source_count: typeof parsed.source_count === 'number' ? parsed.source_count : undefined,
                file_count: typeof parsed.file_count === 'number' ? parsed.file_count : undefined,
                unit_count: typeof parsed.unit_count === 'number' ? parsed.unit_count : undefined,
                mode: parsed.mode,
                job_id: parsed.job_id,
                source_uuid: parsed.source_uuid,
                source_path: parsed.source_path,
                source_label: parsed.source_label,
                model_id: parsed.model_id,
                scale: typeof parsed.scale === 'number' ? parsed.scale : undefined,
                output_filename: parsed.output_filename,
                target_format: parsed.target_format,
                save_to_storage: typeof parsed.save_to_storage === 'boolean' ? parsed.save_to_storage : undefined,
                status_url: parsed.status_url,
                download_url: parsed.download_url,
                download_ready: typeof parsed.download_ready === 'boolean' ? parsed.download_ready : undefined,
                jobs: Array.isArray(parsed.jobs) ? parsed.jobs : undefined,
                uploaded: Array.isArray(parsed.uploaded) ? parsed.uploaded : undefined,
                uploaded_count: typeof parsed.uploaded_count === 'number' ? parsed.uploaded_count : undefined,
                pending_operation: parsed.pending_operation && typeof parsed.pending_operation === 'object' ? parsed.pending_operation : undefined,
                operation_result: parsed.operation_result && typeof parsed.operation_result === 'object' ? parsed.operation_result : undefined,
                operation_status: parsed.pending_operation ? 'pending' : (parsed.operation_result ? 'executed' : undefined),
                code: typeof parsed.code === 'string' ? parsed.code : undefined,
                figures: Array.isArray(parsed.figures)
                    ? parsed.figures.filter(
                        (figure: any) => figure && typeof figure === 'object' && typeof figure.id === 'string',
                    )
                    : undefined,
                images: Array.isArray(parsed.images)
                    ? parsed.images
                        .map((image: any): SearchImageItem | null => {
                            if (!image || typeof image !== 'object') return null;
                            const typed = image as Record<string, any>;
                            const imageUrl = typeof typed.image_url === 'string'
                                ? typed.image_url
                                : typeof typed.img_src === 'string'
                                    ? typed.img_src
                                    : '';
                            const thumbnailUrl = typeof typed.thumbnail_url === 'string'
                                ? typed.thumbnail_url
                                : typeof typed.thumbnail === 'string'
                                    ? typed.thumbnail
                                    : imageUrl;
                            if (!imageUrl && !thumbnailUrl) return null;
                            return {
                                title: typeof typed.title === 'string'
                                    ? typed.title
                                    : typeof typed.label === 'string'
                                        ? typed.label
                                        : undefined,
                                image_url: imageUrl || thumbnailUrl,
                                thumbnail_url: thumbnailUrl || imageUrl,
                                page_url: typeof typed.page_url === 'string'
                                    ? typed.page_url
                                    : typeof typed.url === 'string'
                                        ? typed.url
                                        : undefined,
                                engine: typeof typed.engine === 'string' ? typed.engine : undefined,
                                category: typeof typed.category === 'string' ? typed.category : undefined,
                            } as SearchImageItem;
                        })
                        .filter((image: SearchImageItem | null): image is SearchImageItem => Boolean(image))
                    : undefined,
            };
            if (traceItem.agent_id) {
                appendChildTrace(traceItem.agent_id, String(parsed.agent_label || ''), traceItem);
            } else {
                appendToolTrace(traceItem);
            }
            if (parsed.type === 'tool_result' && parsed.tool === 'ffmpeg_convert' && Array.isArray(parsed.jobs)) {
                registerFfmpegJobs(parsed.jobs);
            }
            // A download that ran without a click reports its files on the
            // event; the click path builds the same cards in executePendingOperation.
            if (parsed.type === 'tool_result' && parsed.auto_approved && Array.isArray(parsed.uploaded)) {
                const uploadedFiles = presentedFilesFromUploaded(parsed.uploaded);
                if (uploadedFiles.length > 0) {
                    updateLastAssistantMessage((message) => ({
                        ...message,
                        presentedFiles: mergePresentedFiles(message.presentedFiles, uploadedFiles),
                    }));
                }
            }
            if (parsed.type === 'tool_result' && parsed.tool === 'image_upscale' && parsed.job_id) {
                const imageUpscaleJobId = String(parsed.job_id || '').trim();
                if (imageUpscaleJobId && !registeredAiJobIdsRef.current.has(imageUpscaleJobId)) {
                    registeredAiJobIdsRef.current.add(imageUpscaleJobId);
                    registerImageUpscaleJob({
                        id: imageUpscaleJobId,
                        source: String(parsed.source_path || parsed.source_uuid || parsed.source_label || ''),
                        source_uuid: parsed.source_uuid || undefined,
                        source_label: parsed.source_label || undefined,
                        target: String(parsed.output_filename || parsed.source_label || ''),
                        status: 'Pending',
                        progress: 0,
                        created_at: Date.now() / 1000,
                        model_id: String(parsed.model_id || ''),
                        scale: typeof parsed.scale === 'number' ? parsed.scale : 0,
                        output_uuid: null,
                        output_filename: parsed.output_filename || null,
                        parent_ino: null,
                        save_to_storage: typeof parsed.save_to_storage === 'boolean' ? parsed.save_to_storage : true,
                        downloaded: false,
                        download_url: parsed.download_url,
                        status_url: parsed.status_url,
                        events_url: undefined,
                        stage: 'queued',
                        stage_detail: 'waiting for worker',
                    });
                }
            }
            if (Array.isArray(parsed.presented_files) && parsed.presented_files.length > 0) {
                updateLastAssistantMessage((message) => ({
                    ...message,
                    presentedFiles: mergePresentedFiles(message.presentedFiles, parsed.presented_files),
                }));
            }
            if (Array.isArray(parsed.sources) && parsed.sources.length > 0) {
                updateLastAssistantMessage((message) => ({
                    ...message,
                    sources: mergeSources(message.sources, parsed.sources || []),
                }));
            }
            return;
        }

        if (parsed.type === 'thinking') {
            const chunk = String(parsed.content || '');
            if (!chunk) return;
            appendThinkingTraceChunk(chunk, typeof parsed.step === 'number' ? parsed.step : undefined);
            return;
        }

        if (parsed.type === 'draft_token' || parsed.type === 'token') {
            const chunk = String(parsed.content || '');
            answerRef.current = parsed.type === 'draft_token'
                ? appendDraftToken(answerRef.current, chunk, typeof parsed.step === 'number' ? parsed.step : undefined)
                : { ...answerRef.current, content: `${answerRef.current.content}${chunk}` };
            const answer = answerRef.current.content;
            updateLastAssistantMessage((message) => ({
                ...message,
                content: answer,
            }));
        }
    };

    useEffect(() => {
        let mounted = true;
        const fetchAiStatus = async () => {
            try {
                const resp = await apiClient.get(api.fs('ai/status'), { timeout: 2000 });
                if (mounted) setAiStatus(resp.data);
            } catch {
                if (mounted) setAiStatus(null);
            }
        };

        fetchAiStatus();
        const timer = window.setInterval(fetchAiStatus, 30000);
        return () => {
            mounted = false;
            window.clearInterval(timer);
        };
    }, []);

    /**
     * Settle the approval card of `operationId` (and the message holding it),
     * but only while the screen still shows the conversation it was clicked
     * in (PA-195).
     */
    const updateOperationCardIn = (
        origin: ViewStamp,
        operationId: string,
        updateTrace: (trace: ToolTraceItem) => ToolTraceItem,
        updateMessage?: (message: Message) => Message,
    ) => {
        if (!turns.isShowing(origin)) return;
        setMessages((prev) => updateOperationCard(prev, operationId, updateTrace, updateMessage));
    };

    const truncateInlineText = (value: unknown, maxLength: number) => {
        const text = typeof value === 'string' ? value.trim() : '';
        if (!text) return '';
        return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
    };

    // These strings are sent to the model, not shown in the UI, so they follow
    // the language the user has the app in — the backend's system prompt is
    // resolved from the same value (remaining.md W-8).
    const buildOperationResumeRequestText = () => t('chat.prompts.resumeRequest');

    const buildOperationFollowUpText = (
        operation: Record<string, any>,
        outcome: 'approved' | 'rejected' | 'error',
        detail = '',
    ) => {
        const preview = operation?.preview && typeof operation.preview === 'object'
            ? operation.preview as Record<string, any>
            : {};
        const target = operation?.target && typeof operation.target === 'object'
            ? operation.target as Record<string, any>
            : {};
        const lines = [
            outcome === 'approved'
                ? t('chat.prompts.outcomeApproved')
                : outcome === 'rejected'
                    ? t('chat.prompts.outcomeRejected')
                    : t('chat.prompts.outcomeError'),
            t('chat.prompts.operationKind', { kind: truncateInlineText(operation?.kind, 64) || 'operation' }),
        ];
        const summary = truncateInlineText(preview.summary, 400);
        const warning = truncateInlineText(preview.warning, 300);
        const targetPath = truncateInlineText(target.path, 256);
        if (summary) {
            lines.push(t('chat.prompts.operationSummary', { summary }));
        }
        if (targetPath) {
            lines.push(t('chat.prompts.operationTarget', { target: targetPath }));
        }
        if (warning && outcome !== 'approved') {
            lines.push(t('chat.prompts.operationWarning', { warning }));
        }
        if (detail) {
            lines.push(t('chat.prompts.operationResult', { detail: truncateInlineText(detail, 700) }));
        }
        lines.push(
            outcome === 'approved'
                ? t('chat.prompts.followUpApproved')
                : outcome === 'rejected'
                    ? t('chat.prompts.followUpRejected')
                    : t('chat.prompts.followUpError'),
        );
        return lines.join('\n');
    };

    /** Where an approval was clicked: the view, and the model that conversation answers with. */
    type OperationOrigin = ViewStamp & { modelId: string | null };
    const operationOrigin = (): OperationOrigin => ({ ...turns.view(), modelId: chatModelIdRef.current || null });

    /**
     * Tell the model how an approval went, in the conversation the card was
     * in. A turn of this mount still answering there holds the
     * conversation, so the follow-up waits for it instead of colliding with
     * it (409). When the screen has moved on by then, the follow-up is sent
     * without being drawn: the server keeps it, and the conversation shows
     * it when opened again (PA-195).
     */
    const sendOperationFollowUp = async (origin: OperationOrigin, systemFollowUp: string) => {
        const sessionId = origin.sessionId;
        if (!sessionId) return;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            // Another tab's turn held the conversation (409): wait for it
            // once, then try again (PA-194).
            if (attempt > 0) await waitForTurnToEnd(sessionId, AbortSignal.timeout(STOPPED_TURN_WAIT_MS));
            for (let running = turns.current(); running?.sessionId === sessionId; running = turns.current()) {
                await running.ended;
            }
            if (turns.isShowing(origin)) {
                const outcome = await handleSend({
                    attachments: [],
                    requestText: buildOperationResumeRequestText(),
                    clearComposer: false,
                    suppressUserBubble: true,
                    systemFollowUp,
                    origin,
                });
                if (outcome !== 'refused') return;
                continue;
            }
            try {
                const response = await apiFetch(api.fs('ai/chat'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
                    body: chatRequestBody({
                        text: buildOperationResumeRequestText(),
                        attachments: [],
                        sessionId,
                        systemFollowUp,
                        hidden: true,
                        modelId: origin.modelId,
                    }),
                });
                // Read to the end: a turn whose reader leaves is stored as stopped.
                await readChatEvents(response.body, () => undefined);
                return;
            } catch (error) {
                if (isTurnInProgress(error)) continue;
                console.warn('Failed to send the outcome of an operation:', error);
                return;
            }
        }
    };

    const rejectPendingOperation = (operation: Record<string, any>) => {
        const origin = operationOrigin();
        updateOperationCardIn(origin, String(operation.operation_id || ''), (trace) => ({
            ...trace,
            operation_status: 'rejected',
        }));
        void sendOperationFollowUp(origin, buildOperationFollowUpText(operation, 'rejected'));
    };

    const executePendingOperation = async (operation: Record<string, any>) => {
        // The click's view and card: the answer may come back minutes later,
        // with another conversation on screen (PA-195).
        const origin = operationOrigin();
        const operationId = String(operation.operation_id || '');
        updateOperationCardIn(origin, operationId, (trace) => ({
            ...trace,
            operation_status: 'executing',
            operation_error: undefined,
        }));

        try {
            const response = await apiClient.post(api.fs('ai/operations/execute'), { operation });
            const result = response.data || {};
            const meta = result.meta && typeof result.meta === 'object' ? result.meta : {};
            const operationResult = meta.operation_result || result.operation_result || result;
            const resultJobs = Array.isArray(result.jobs)
                ? result.jobs
                : Array.isArray(operationResult.jobs)
                    ? operationResult.jobs
                    : [];
            const resultUploaded = Array.isArray(result.uploaded)
                ? result.uploaded
                : Array.isArray(operationResult.uploaded)
                    ? operationResult.uploaded
                    : [];
            const uploadedCount = typeof result.uploaded_count === 'number'
                ? result.uploaded_count
                : typeof operationResult.uploaded_count === 'number'
                    ? operationResult.uploaded_count
                    : (resultUploaded.length > 0 ? resultUploaded.length : undefined);
            // The transfer widget is the whole app's, not the conversation's:
            // the jobs are tracked whichever thread is on screen.
            if (resultJobs.length > 0) {
                registerFfmpegJobs(resultJobs);
            }
            const resultImageUpscaleJobs = Array.isArray(result.image_upscale_jobs)
                ? result.image_upscale_jobs
                : Array.isArray(operationResult.image_upscale_jobs)
                    ? operationResult.image_upscale_jobs
                    : [];
            if (resultImageUpscaleJobs.length > 0) {
                registerAiImageUpscaleJobs(resultImageUpscaleJobs);
            }
            const firstImageUpscaleJob = resultImageUpscaleJobs[0] as Record<string, any> | undefined;
            const uploadedPresentedFiles = presentedFilesFromUploaded(resultUploaded);
            const resultSources = Array.isArray(result.sources) ? result.sources : [];
            updateOperationCardIn(
                origin,
                operationId,
                (trace) => ({
                    ...trace,
                    ...(firstImageUpscaleJob ? {
                        job_id: String(firstImageUpscaleJob.job_id || firstImageUpscaleJob.id || '') || trace.job_id,
                        model_id: firstImageUpscaleJob.model_id || trace.model_id,
                        scale: typeof firstImageUpscaleJob.scale === 'number' ? firstImageUpscaleJob.scale : trace.scale,
                        output_filename: firstImageUpscaleJob.output_filename || trace.output_filename,
                        save_to_storage: typeof firstImageUpscaleJob.save_to_storage === 'boolean'
                            ? firstImageUpscaleJob.save_to_storage
                            : trace.save_to_storage,
                        status_url: firstImageUpscaleJob.status_url || trace.status_url,
                        download_url: firstImageUpscaleJob.download_url || trace.download_url,
                    } : {}),
                    operation_status: 'executed',
                    operation_result: operationResult,
                    operation_summary: typeof result.context === 'string' ? result.context : undefined,
                    pending_operation: undefined,
                    jobs: resultJobs.length > 0 ? resultJobs : trace.jobs,
                    uploaded: resultUploaded.length > 0 ? resultUploaded : trace.uploaded,
                    uploaded_count: uploadedCount,
                }),
                (message) => ({
                    ...message,
                    presentedFiles: uploadedPresentedFiles.length > 0
                        ? mergePresentedFiles(message.presentedFiles, uploadedPresentedFiles)
                        : message.presentedFiles,
                    sources: resultSources.length > 0 ? mergeSources(message.sources, resultSources) : message.sources,
                }),
            );
            void sendOperationFollowUp(origin, buildOperationFollowUpText(
                operation,
                'approved',
                typeof result.context === 'string' ? result.context : '',
            ));
        } catch (err) {
            const detail = isApiError(err)
                ? err.message
                : err instanceof Error
                    ? err.message
                    : String(err);
            updateOperationCardIn(origin, operationId, (trace) => ({
                ...trace,
                operation_status: 'error',
                operation_error: typeof detail === 'string' ? detail : JSON.stringify(detail),
            }));
            void sendOperationFollowUp(origin, buildOperationFollowUpText(
                operation,
                'error',
                typeof detail === 'string' ? detail : JSON.stringify(detail),
            ));
        }
    };

    // Auto-expand textarea height
    useEffect(() => {
        const textarea = textareaRef.current;
        if (textarea) {
            textarea.style.height = 'auto';
            const maxHeight = 140; // approx 6 lines
            const newHeight = Math.min(textarea.scrollHeight, maxHeight);
            textarea.style.height = `${newHeight}px`;
            textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
        }
    }, [input]);

    const processFiles = useCallback(async (fileList: FileList | File[]) => {
        const files = Array.from(fileList);
        if (files.length === 0) return;

        const nextAttachments: ChatAttachment[] = [];
        const notices: string[] = [];
        const current = attachmentsRef.current;
        let imageCount = current.filter((attachment) => attachment.kind === 'image').length;
        let totalTextBytes = current
            .filter((attachment) => attachment.kind === 'text')
            .reduce((sum, attachment) => sum + attachment.size, 0);
        let totalBinaryBytes = current
            .filter((attachment) => attachment.kind === 'image' || attachment.kind === 'document')
            .reduce((sum, attachment) => sum + attachment.size, 0);

        const mediaFiles: Array<{ id: string; file: File }> = [];
        for (const file of files) {
            const ext = fileExtension(file.name);
            const mime = mimeForFile(file, ext);
            const mimeLower = mime.toLowerCase();
            const mediaKind = mediaKindForFile(mime, ext);
            if (mediaKind) {
                if (file.size > MAX_MEDIA_ATTACHMENT_BYTES) {
                    notices.push(t('chat.attachments.tooLarge', { name: file.name }));
                    continue;
                }
                const id = attachmentIdForFile(file);
                nextAttachments.push({
                    id,
                    kind: mediaKind,
                    name: file.name,
                    mime,
                    size: file.size,
                    uploadState: 'uploading',
                    uploadProgress: 0,
                });
                mediaFiles.push({ id, file });
                continue;
            }
            const isImage = mime.startsWith('image/') || IMAGE_ATTACHMENT_EXTENSIONS.has(ext);
            const isDocument = DOCUMENT_ATTACHMENT_EXTENSIONS.has(ext)
                || mimeLower === 'application/pdf'
                || mimeLower === 'application/msword'
                || mimeLower === 'application/rtf'
                || mimeLower === 'text/rtf'
                || mimeLower.includes('officedocument')
                || mimeLower.startsWith('application/vnd.oasis.opendocument')
                || mimeLower.startsWith('application/vnd.ms-');
            if (isImage) {
                if (imageCount >= MAX_IMAGE_ATTACHMENTS) {
                    notices.push(t('chat.attachments.extraImageIgnored', { name: file.name }));
                    continue;
                }
                if (file.size > MAX_BINARY_ATTACHMENT_BYTES || totalBinaryBytes + file.size > MAX_TOTAL_BINARY_ATTACHMENT_BYTES) {
                    notices.push(t('chat.attachments.tooLarge', { name: file.name }));
                    continue;
                }
                try {
                    const dataUrl = await readAsDataUrl(file, mime);
                    let previewUrl = dataUrl;
                    try {
                        previewUrl = URL.createObjectURL(file);
                    } catch {
                        previewUrl = dataUrl;
                    }
                    nextAttachments.push({
                        id: attachmentIdForFile(file),
                        kind: 'image',
                        name: file.name,
                        mime,
                        size: file.size,
                        dataUrl,
                        previewUrl,
                    });
                    imageCount += 1;
                    totalBinaryBytes += file.size;
                } catch {
                    notices.push(t('chat.attachments.readFailed', { name: file.name }));
                }
                continue;
            }

            if (isDocument) {
                if (file.size > MAX_BINARY_ATTACHMENT_BYTES || totalBinaryBytes + file.size > MAX_TOTAL_BINARY_ATTACHMENT_BYTES) {
                    notices.push(t('chat.attachments.tooLarge', { name: file.name }));
                    continue;
                }
                try {
                    const dataUrl = await readAsDataUrl(file, mime);
                    nextAttachments.push({
                        id: attachmentIdForFile(file),
                        kind: 'document',
                        name: file.name,
                        mime,
                        size: file.size,
                        dataUrl,
                    });
                    totalBinaryBytes += file.size;
                } catch {
                    notices.push(t('chat.attachments.readFailed', { name: file.name }));
                }
                continue;
            }

            const isKnownText = mime.startsWith('text/') || TEXT_ATTACHMENT_EXTENSIONS.has(ext);
            const remainingBytes = Math.max(0, MAX_TOTAL_TEXT_ATTACHMENT_BYTES - totalTextBytes);
            if (remainingBytes <= 0) {
                notices.push(t('chat.attachments.tooLarge', { name: file.name }));
                continue;
            }
            if (!isKnownText && file.size > MAX_TEXT_ATTACHMENT_BYTES) {
                notices.push(t('chat.attachments.unsupported', { name: file.name }));
                continue;
            }

            const readBytes = Math.min(file.size, MAX_TEXT_ATTACHMENT_BYTES, remainingBytes);
            try {
                const text = await file.slice(0, readBytes).text();
                if (!looksLikeText(text)) {
                    notices.push(t('chat.attachments.unsupported', { name: file.name }));
                    continue;
                }
                const truncated = readBytes < file.size;
                nextAttachments.push({
                    id: attachmentIdForFile(file),
                    kind: 'text',
                    name: file.name,
                    mime,
                    size: file.size,
                    content: text,
                    truncated,
                });
                totalTextBytes += readBytes;
            } catch {
                notices.push(t('chat.attachments.readFailed', { name: file.name }));
            }
        }

        if (nextAttachments.length > 0) {
            setAttachments((prev) => [...prev, ...nextAttachments]);
        }
        mediaFiles.forEach(({ id, file }) => startMediaUpload(id, file));
        if (notices.length > 0) {
            showAttachmentNotice(notices.slice(0, 2).join(' '));
        }
    }, [showAttachmentNotice, startMediaUpload, t]);

    const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files) {
            processFiles(e.target.files);
        }
        e.target.value = '';
    };

    const removeAttachment = (id: string) => {
        stopMediaUpload(id);
        setAttachments((prev) => {
            const target = prev.find((attachment) => attachment.id === id);
            revokeAttachmentPreviewUrl(target?.previewUrl);
            return prev.filter((attachment) => attachment.id !== id);
        });
    };

    const clearAttachments = () => {
        attachmentsRef.current.forEach((attachment) => {
            revokeAttachmentPreviewUrl(attachment.previewUrl);
            stopMediaUpload(attachment.id);
        });
        setAttachments([]);
        if (fileInputRef.current) fileInputRef.current.value = '';
    };

    const buildRequestText = (messageText: string, currentAttachments: ChatAttachment[]) => {
        const trimmed = messageText.trim();
        if (currentAttachments.length === 0) return messageText;
        const attachmentLines = currentAttachments.map((attachment, index) => {
            const kind = mediaKindOfAttachment(attachment) ?? (attachment.kind === 'image'
                ? 'image'
                : attachment.kind === 'document'
                    ? 'document'
                    : 'text');
            return `${index + 1}. ${attachment.name} (${kind}, ${attachment.mime || 'unknown'}, ${formatBytes(attachment.size)})`;
        });
        return [
            t('chat.prompts.attachmentsPreamble'),
            attachmentLines.join('\n'),
            "",
            t('chat.prompts.userRequest', { text: trimmed || t('chat.prompts.attachmentFallbackRequest') }),
        ].join('\n');
    };

    const buildAttachmentPayloads = (currentAttachments: ChatAttachment[]): ChatAttachmentPayload[] => {
        return currentAttachments.flatMap<ChatAttachmentPayload>((attachment) => {
            // The bytes are already on the server; the request names them.
            const mediaKind = mediaKindOfAttachment(attachment);
            if (mediaKind) {
                if (!attachment.uploadId) return [];
                return [{
                    kind: mediaKind,
                    name: attachment.name,
                    mime: attachment.mime,
                    size: attachment.size,
                    upload_id: attachment.uploadId,
                }];
            }
            if (attachment.kind === 'image' || attachment.kind === 'document') {
                if (!attachment.dataUrl) return [];
                return [{
                    kind: attachment.kind,
                    name: attachment.name,
                    mime: attachment.mime,
                    size: attachment.size,
                    data: attachment.dataUrl,
                }];
            }
            return [{
                kind: 'text',
                name: attachment.name,
                mime: attachment.mime,
                size: attachment.size,
                content: attachment.content || '',
                truncated: Boolean(attachment.truncated),
            }];
        });
    };

    const buildDisplayAttachments = (currentAttachments: ChatAttachment[]) => currentAttachments.map((attachment) => {
        // A recording is filed under its upload id once the turn starts, so
        // the bubble plays it from there.
        if (mediaKindOfAttachment(attachment) && attachment.uploadId) {
            return {
                ...attachment,
                id: attachment.uploadId,
                previewUrl: api.chatAttachment(attachment.uploadId),
            };
        }
        return {
            ...attachment,
            previewUrl: attachment.kind === 'image'
                ? attachment.dataUrl || attachment.previewUrl
                : attachment.previewUrl,
        };
    });

    const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const files = Array.from(e.clipboardData.files || []);
        if (files.length === 0) return;
        e.preventDefault();
        processFiles(files);
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length === 0) return;
        e.preventDefault();
        setDragActive(false);
        processFiles(files);
    };

    /**
     * Stop the turn on the server. Aborting only the reading left it running
     * there, holding the conversation (the next message got 409) and writing
     * the rest of the answer (PA-194). The request goes out before the
     * caller lets go of the reading. The next message waits for the turn to
     * wind down; the returned promise says when it has.
     */
    const stopServerTurn = (sessionId: string): Promise<void> => {
        const ended = stopChatTurn(sessionId).then((stopped) => (
            stopped ? waitForTurnToEnd(sessionId, AbortSignal.timeout(STOPPED_TURN_WAIT_MS)) : undefined
        ));
        turns.settle(sessionId, ended);
        return ended;
    };

    const handleStopGeneration = () => {
        // A joined turn too: stop means the answer stops, whichever tab
        // asked. The server keeps what streamed, marked stopped.
        const running = turns.current();
        if (!running) return;
        void stopServerTurn(running.sessionId);
        turns.leave();
        setLoading(false);
        updateLastAssistantMessage((message) => ({
            ...message,
            content: message.content || (messageHasTimelineActivity(message) ? '' : t('chat.stopped')),
            isStreaming: false,
            rawDetails: {
                ...(message.rawDetails || {}),
                stopped: true,
            },
        }));
    };

    /** Everything this mount holds about the conversation it is leaving. */
    const resetConversationView = () => {
        // Nothing still in flight for the conversation being left may draw
        // into the next one (PA-195).
        turns.show(null);
        registeredAiJobIdsRef.current.clear();

        if (noticeTimerRef.current) {
            window.clearTimeout(noticeTimerRef.current);
            noticeTimerRef.current = null;
        }

        clearAttachments();
        stickToBottomRef.current = true;
        setMessages([]);
        setInput('');
        setLoading(false);
        setAttachmentNotice(null);
        setPreviewTarget(null);
        setExpandedDetails(new Set());
        setExpandedThinking(new Set());
        setExpandedTraceThinking(new Set());
        setExpandedDiffs(new Set());
        setExpandedSubagents(new Set());
        setDragActive(false);
        setContextUsage(null);
    };

    /**
     * Open a new conversation. This used to be "clear the chat", which was
     * the only way to start a second topic and threw the first one away.
     */
    const handleNewConversation = () => {
        resetConversationView();
        setSessionsDrawerOpen(false);
        void sessions.startNew(chatModelIdRef.current || null);
    };

    /** Throw away a conversation; the list has already asked the user. */
    const handleDeleteConversation = (target: string) => {
        if (target === sessions.activeId) resetConversationView();
        void sessions.remove(target);
    };

    const handleSelectConversation = (id: string) => {
        if (id === sessions.activeId) {
            setSessionsDrawerOpen(false);
            return;
        }
        resetConversationView();
        setSessionsDrawerOpen(false);
        sessions.select(id);
    };

    const handleCopyMessage = async (message: Message) => {
        const copied = await copyTextToClipboard(message.content || '');
        if (!copied) {
            console.warn('Failed to copy chat message content');
        }
    };

    const handleEditMessage = (messageIndex: number, message: Message) => {
        if (message.role !== 'user') return;
        const view = turns.view();

        // Stopped on the server first: still running, the turn would refuse
        // the edited message (409) and write its rows after the truncate
        // (PA-194).
        const running = turns.current();
        const runningEnded = running ? stopServerTurn(running.sessionId) : null;
        if (running) {
            turns.leave();
            setLoading(false);
        }

        clearAttachments();
        // An attachment that came back with the conversation has a URL but no
        // bytes; the composer needs the bytes, so they are fetched back —
        // before the truncate below, which deletes them on the server.
        const media = (message.attachments || []).filter((attachment) => mediaKindOfAttachment(attachment));
        if (media.length > 0) {
            showAttachmentNotice(t('chat.attachments.mediaNotRestored', { name: media.map((item) => item.name).join(', ') }));
        }
        const restoring = restoreAttachmentsForEditing(message.attachments || [], {
            text: fetchAttachmentText,
            dataUrl: fetchAttachmentDataUrl,
        }).then((usable) => {
            if (usable.length > 0 && turns.isShowing(view)) setAttachments(usable);
        });

        setMessages((prev) => prev.slice(0, messageIndex));
        // The conversation lives on the server: editing a message drops it
        // and everything after it there as well, or the next turn would be
        // answered against a history the user has already walked back.
        const sessionId = view.sessionId;
        if (sessionId) {
            turns.settle(sessionId, (async () => {
                // The truncate deletes the message's attachments; the
                // composer's copies are read first (PA-246).
                await restoring;
                let seq = message.seq;
                if (seq === undefined) {
                    // Edited before the turn's `session` event numbered the
                    // rows: the stopped turn still writes them as it winds
                    // down, so wait for that and find the message there.
                    if (runningEnded) await runningEnded;
                    seq = await fetchUserMessageSeq(sessionId, messageIndex).catch(() => undefined);
                }
                if (seq === undefined) return;
                await truncateChatSession(sessionId, seq).catch((error) => {
                    console.warn('Failed to truncate the conversation:', error);
                });
            })());
        }
        setInput(message.content || '');
        setExpandedDetails((prev) => new Set(Array.from(prev).filter((index) => index < messageIndex)));
        setExpandedThinking((prev) => new Set(Array.from(prev).filter((index) => index < messageIndex)));
        setExpandedTraceThinking((prev) => new Set(Array.from(prev).filter((key) => {
            const [rawIndex] = key.split(':');
            return Number(rawIndex) < messageIndex;
        })));
        window.requestAnimationFrame(() => {
            const textarea = textareaRef.current;
            if (!textarea) return;
            focusComposer();
            const end = textarea.value.length;
            textarea.setSelectionRange(end, end);
        });
    };

    /** The body of `POST /ai/chat`. */
    const chatRequestBody = (fields: {
        text: string;
        image?: string | null;
        attachments: ChatAttachmentPayload[];
        sessionId: string;
        systemFollowUp?: string;
        hidden: boolean;
        selectedFileUuid?: string;
        modelId?: string | null;
    }) => JSON.stringify({
        text: fields.text,
        image: fields.image ?? null,
        attachments: fields.attachments,
        session_id: fields.sessionId,
        system_followup: fields.systemFollowUp || null,
        hidden_user_message: fields.hidden,
        selected_file_uuid: fields.selectedFileUuid,
        language: i18n.language,
        model_id: fields.modelId !== undefined ? fields.modelId : chatModelIdRef.current || null,
        permission_mode: permissionModeRef.current,
        auto_approve_kinds: Array.from(autoApproveKindsRef.current),
    });

    const handleSend = async (options?: {
        content?: string;
        attachments?: ChatAttachment[];
        requestText?: string;
        clearComposer?: boolean;
        suppressUserBubble?: boolean;
        /**
         * How an approved or rejected operation turned out. The server
         * stores it as a hidden `system` message and carries on from there.
         */
        systemFollowUp?: string;
        /**
         * The view a follow-up belongs to. It is sent only while that view
         * is still on screen; the conversation is never taken from a
         * closure (PA-195).
         */
        origin?: ViewStamp;
    }) => {
        // A ref, not `loading`: a follow-up runs from the closure of the
        // click that started it.
        if (turns.current()) {
            if (!options) handleStopGeneration();
            return;
        }

        const currentInput = options?.content ?? input;
        const currentAttachments = options?.attachments ?? attachments;
        const systemFollowUp = options?.systemFollowUp?.trim() || undefined;
        if (!currentInput.trim() && currentAttachments.length === 0 && !systemFollowUp) return;
        if (currentAttachments.some((attachment) => attachment.uploadState === 'uploading')) {
            showComposerNotice(t('chat.attachments.uploadPending'));
            return;
        }
        // Every turn belongs to a conversation; without one the server would
        // answer with no memory of the last message.
        let view = options?.origin ?? turns.view();
        if (!turns.isShowing(view)) return;
        if (!view.sessionId) {
            const created = await sessions.startNew(chatModelIdRef.current || null);
            if (!created || !turns.isShowing(view)) {
                if (!created) showComposerNotice(t('chat.sessions.loadFailed'));
                return;
            }
            // The screen moves to the conversation just made, said out loud
            // here: the load effect then finds it shown and keeps the bubbles.
            view = turns.show(created);
        }
        const sessionId = view.sessionId as string;

        const currentImage = currentAttachments.find((attachment) => attachment.kind === 'image')?.dataUrl || null;
        const attachmentPayloads = buildAttachmentPayloads(currentAttachments);
        const displayAttachments = buildDisplayAttachments(currentAttachments);
        const requestText = options?.requestText ?? buildRequestText(currentInput, currentAttachments);
        const clearComposer = options?.clearComposer ?? true;
        const suppressUserBubble = options?.suppressUserBubble ?? false;
        const baseMessages = messagesRef.current;
        const targetSelectedFileUuid = selectedFileUuid?.trim() || undefined;
        const userMsg: Message = {
            role: 'user',
            content: currentInput,
            image: currentImage || undefined,
            attachments: displayAttachments,
        };
        const existingAssistantContent = suppressUserBubble
            ? [...baseMessages].reverse().find((message) => message.role === 'assistant')?.content || ''
            : '';
        const nextStreamingContent = suppressUserBubble && existingAssistantContent
            ? `${existingAssistantContent}${existingAssistantContent.endsWith('\n') ? '' : '\n'}`
            : '';

        const initialAssistantMsg: Message = { role: 'assistant', content: '', sources: [], presentedFiles: [], toolTrace: [], isStreaming: true };

        if (clearComposer) {
            setInput('');
            clearAttachments();
        }
        stickToBottomRef.current = true;
        if (suppressUserBubble) {
            setMessages((prev) => {
                if (prev.length === 0) return prev;
                const next = [...prev];
                const lastIndex = next.length - 1;
                if (next[lastIndex].role === 'assistant') {
                    next[lastIndex] = {
                        ...next[lastIndex],
                        isStreaming: true,
                    };
                    return next;
                }
                return prev;
            });
        } else {
            setMessages(prev => [...prev, userMsg, initialAssistantMsg]);
        }
        const turn: ChatTurn = turns.begin(sessionId, { content: nextStreamingContent });
        setLoading(true);

        // The conversation is still answering an earlier message, and the
        // server wrote nothing of this one: the bubbles go, and the message
        // goes back into the composer with the reason. It used to read
        // "failed to connect" and the message was gone (PA-194).
        const giveBack = () => {
            if (suppressUserBubble) {
                updateLastAssistantMessage((message) => ({ ...message, isStreaming: false }));
            } else {
                setMessages((prev) => prev.filter((message) => message !== userMsg && message !== initialAssistantMsg));
            }
            if (clearComposer) {
                setInput((current) => (current.trim() ? `${currentInput}\n${current}` : currentInput));
                setAttachments((current) => attachmentsBackInComposer(currentAttachments, current));
                // Sending stopped the polls of transcriptions still running.
                currentAttachments.forEach((attachment) => {
                    if (attachment.uploadId && attachment.transcriptState === 'running') {
                        pollUploadTranscript(attachment.id, attachment.uploadId);
                    }
                });
                showComposerNotice(t('chat.errors.turnInProgress'));
            }
            // An operation's follow-up says nothing here: its sender waits for
            // the turn and tries again.
        };

        try {
            // A turn this screen stopped, or an edit's truncate, may still be
            // settling on the server; this message goes after it.
            if (!(await turns.settled(sessionId, SEND_SETTLE_WAIT_MS))) {
                if (!turns.isLive(turn)) return;
                giveBack();
                return 'refused';
            }
            if (!turns.isLive(turn)) return;
            const response = await apiFetch(api.fs('ai/chat'), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'text/event-stream',
                },
                signal: turn.controller.signal,
                body: chatRequestBody({
                    text: requestText,
                    image: currentImage,
                    attachments: attachmentPayloads,
                    sessionId,
                    systemFollowUp,
                    hidden: suppressUserBubble,
                    selectedFileUuid: targetSelectedFileUuid,
                }),
            });

            await readChatEvents(response.body, (parsed) => {
                if (turns.isLive(turn)) applyStreamPayload(parsed, turn.answer);
            });

            if (turns.isLive(turn)) {
                updateLastAssistantMessage((message) => ({
                    ...message,
                    isStreaming: false
                }));
            }
        } catch (err) {
            // Stopped, edited away or left for another conversation: whoever
            // ended the turn has drawn the bubble already.
            if (!turns.isLive(turn)) return;
            if (isTurnInProgress(err)) {
                giveBack();
                return 'refused';
            }
            // apiFetch reports an abort as ApiError(kind='canceled'), not as
            // an AbortError: a stop or an edit while the request was still
            // going out read as a failed connection, and the edit wrote that
            // over the previous answer (PA-284).
            if (isAbortLike(err)) {
                updateLastAssistantMessage((message) => ({
                    ...message,
                    content: message.content || (messageHasTimelineActivity(message) ? '' : t('chat.stopped')),
                    isStreaming: false,
                    rawDetails: {
                        ...(message.rawDetails || {}),
                        stopped: true,
                    },
                }));
                return;
            }
            console.error('Chat error:', err);
            updateLastAssistantMessage((message) => ({
                ...message,
                content: t('chat.errors.failedToConnect'),
                isStreaming: false
            }));
        } finally {
            // Only the turn still being read lets go of the composer: a turn
            // started since (here or after a switch) keeps it.
            if (turns.finish(turn)) setLoading(false);
        }
    };

    const subtitle = activeChatModel
        ? `${activeChatModel.provider}/${activeChatModel.model}`
        : aiStatus?.models?.chat?.model && aiStatus.models.chat.model !== 'none'
            ? `${aiStatus.models.chat.provider}/${aiStatus.models.chat.model}`
            : t('chat.subtitle');

    // The header shows this instead of the page name below COMPACT. Same
    // fallback the session list uses for a conversation with no title yet.
    const activeSessionTitle =
        sessions.sessions.find((session) => session.id === sessions.activeId)?.title?.trim()
        || t('chat.sessions.untitled');

    const openPresentedFilePreview = (file: PresentedFileItem, items: PresentedFileItem[] = [file]) => {
        const uuid = file.uuid?.trim();
        if (!uuid || file.is_dir) return;
        const filename = file.filename || file.path || 'File';
        const siblings = previewablePresentedFiles(items);
        const index = Math.max(0, siblings.indexOf(file));
        const requestSeq = ++previewRequestSeqRef.current;
        void (async () => {
            // Resolve the full inode so the overlay takes the same path as the
            // regular explorer preview (storage_mode, size, mime, preview URLs).
            const inode = await resolvePresentedFileInode(uuid);
            if (previewRequestSeqRef.current !== requestSeq) return;
            setPreviewTarget({ uuid, filename, inode, siblings, index });
        })();
    };

    // A `video_frames` still opens its video at the moment it was taken.
    const openVideoAt = (uuid: string, seconds: number) => {
        const requestSeq = ++previewRequestSeqRef.current;
        void (async () => {
            const inode = await resolvePresentedFileInode(uuid);
            if (previewRequestSeqRef.current !== requestSeq) return;
            setPreviewTarget({
                uuid,
                filename: inode?.name || 'Video',
                inode,
                siblings: [],
                index: 0,
                videoStartMs: Math.max(0, Math.round(seconds * 1000)),
            });
        })();
    };

    // Paging keeps the overlay mounted (previewOpen stays true), so the history
    // entry pushed on open is reused and Back still closes the preview.
    const movePreview = (delta: number) => {
        if (!previewTarget) return;
        const next = previewTarget.siblings[previewTarget.index + delta];
        if (next) openPresentedFilePreview(next, previewTarget.siblings);
    };
    const hasPreviewPrev = Boolean(previewTarget && previewTarget.index > 0);
    const hasPreviewNext = Boolean(previewTarget && previewTarget.index < previewTarget.siblings.length - 1);

    const closePreview = useCallback(() => {
        if (previewHistoryActiveRef.current) {
            // Consume the history entry we pushed; the popstate handler closes the preview.
            window.history.back();
        } else {
            setPreviewTarget(null);
        }
    }, []);

    const previewOpen = Boolean(previewTarget);
    useEffect(() => {
        if (!previewOpen) return;
        window.history.pushState({ ...(window.history.state ?? {}), aiChatPreview: true }, '', window.location.href);
        previewHistoryActiveRef.current = true;
        const handlePopState = () => {
            previewHistoryActiveRef.current = false;
            setPreviewTarget(null);
        };
        window.addEventListener('popstate', handlePopState);
        return () => {
            window.removeEventListener('popstate', handlePopState);
            if (previewHistoryActiveRef.current) {
                // Preview closed without a popstate (cleared programmatically or
                // component unmounted): drop the stray history entry.
                previewHistoryActiveRef.current = false;
                window.history.back();
            }
        };
    }, [previewOpen]);

    const openPresentedFileInExplorer = (file: PresentedFileItem) => {
        if (!file.uuid?.trim()) return;
        const url = new URL(window.location.href);
        url.searchParams.set(file.is_dir ? 'dir' : 'file', file.uuid);
        url.searchParams.delete(file.is_dir ? 'file' : 'dir');
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
        onNavigate?.('explorer');
    };

    const toggleDetails = (index: number) => {
        setExpandedDetails((prev) => {
            const next = new Set(prev);
            if (next.has(index)) {
                next.delete(index);
            } else {
                next.add(index);
            }
            return next;
        });
    };

    const toggleThinking = (index: number) => {
        setExpandedThinking((prev) => {
            const next = new Set(prev);
            if (next.has(index)) {
                next.delete(index);
            } else {
                next.add(index);
            }
            return next;
        });
    };

    const toggleTraceThinking = (key: string) => {
        setExpandedTraceThinking((prev) => {
            const next = new Set(prev);
            if (next.has(key)) {
                next.delete(key);
            } else {
                next.add(key);
            }
            return next;
        });
    };

    const toggleKeyIn = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) => {
        setter((prev) => {
            const next = new Set(prev);
            if (next.has(key)) {
                next.delete(key);
            } else {
                next.add(key);
            }
            return next;
        });
    };

    const latestThinkingLine = (text = '') => {
        const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const lines = normalized.split('\n');
        for (let index = lines.length - 1; index >= 0; index -= 1) {
            if (lines[index].trim()) return lines[index];
        }
        return lines[lines.length - 1] || '';
    };

    const buildMessageRawDetails = (message: Message): Record<string, unknown> => {
        const raw = message.rawDetails as Record<string, any> | undefined;
        const rawOutputs = raw?.raw_outputs && typeof raw.raw_outputs === 'object'
            ? raw.raw_outputs as Record<string, any>
            : null;
        const transcript = Array.isArray(rawOutputs?.transcript) ? rawOutputs.transcript : [];
        const transcriptToolCalls = transcript.flatMap((step: any) => step?.parsed?.tool_calls || []);
        const transcriptToolResults = transcript.flatMap((step: any) => step?.tool_results || []);
        const timelineThinking = (message.toolTrace || [])
            .filter((trace) => trace.type === 'thinking')
            .map((trace) => trace.content || '')
            .join('');
        const answer = rawOutputs?.answer && typeof rawOutputs.answer === 'object'
            ? {
                ...rawOutputs.answer,
                content: rawOutputs.answer.content ?? message.content,
            }
            : {
                mode: message.isStreaming ? 'streaming' : 'streamed_tokens',
                content: rawOutputs?.final_answer ?? message.content,
            };
        const enrichedRawOutputs = rawOutputs
            ? {
                ...rawOutputs,
                answer,
            }
            : null;
        return {
            llm_raw_outputs: {
                planner: rawOutputs?.planner?.raw_output ?? null,
                steps: transcript.map((step: any) => ({
                    step: step?.step,
                    response: step?.llm_raw_response,
                })),
                answer: answer.content,
            },
            tool_calls: rawOutputs?.tool_calls ?? transcriptToolCalls,
            tool_results: rawOutputs?.tool_results ?? transcriptToolResults,
            raw_outputs: enrichedRawOutputs,
            tool_plan: raw?.tool_plan ?? null,
            query_profile: raw?.query_profile ?? null,
            tool_trace: message.toolTrace || raw?.tool_trace || [],
            thinking: message.thinking || timelineThinking || raw?.thinking || rawOutputs?.thinking || '',
            context: message.context || raw?.context || '',
            sources: message.sources || raw?.sources || [],
            presented_files: message.presentedFiles || raw?.presented_files || [],
            final_streamed_text: message.content,
        };
    };

    const renderAttachments = (items: ChatAttachment[] = [], compact = false) => {
        if (items.length === 0) return null;
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginBottom: compact ? 0 : 'var(--space-5)' }}>
                {items.map((attachment) => {
                    const mediaKind = mediaKindOfAttachment(attachment);
                    if (mediaKind) {
                        const source = attachment.previewUrl;
                        // `preload="none"` for one just sent: the file is filed
                        // under the conversation only once the turn starts.
                        const preload = attachment.uploadId ? 'none' : 'metadata';
                        return (
                            <div key={attachment.id} className="chat-media-attachment">
                                <div className="chat-media-attachment-head">
                                    {mediaKind === 'video' ? <Film size={14} /> : <Music size={14} />}
                                    <span className="chat-media-attachment-name">{attachment.name}</span>
                                    <span className="chat-media-attachment-meta">
                                        {formatBytes(attachment.size)}
                                        {typeof attachment.duration === 'number' ? ` · ${formatDuration(attachment.duration)}` : ''}
                                    </span>
                                </div>
                                {source && !compact && (mediaKind === 'video' ? (
                                    <video className="chat-media-player" src={source} controls preload={preload} />
                                ) : (
                                    <audio className="chat-media-player chat-media-player--audio" src={source} controls preload={preload} />
                                ))}
                            </div>
                        );
                    }
                    if (attachment.kind === 'image') {
                        const previewSource = attachment.previewUrl || attachment.dataUrl;
                        return (
                            <div
                                key={attachment.id}
                                style={{
                                    borderRadius: 'var(--radius-2)',
                                    overflow: 'hidden',
                                    border: '1px solid var(--border-color)',
                                    background: 'var(--surface-color)',
                                    width: compact ? '104px' : 'min(360px, 100%)',
                                    position: 'relative',
                                }}
                            >
                                {previewSource ? (
                                    <img
                                        src={previewSource}
                                        alt={attachment.name}
                                        style={{ width: '100%', maxHeight: compact ? '104px' : '300px', objectFit: 'cover', display: 'block' }}
                                    />
                                ) : (
                                    <div
                                        style={{
                                            width: '100%',
                                            height: compact ? '104px' : '180px',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            flexDirection: 'column',
                                            gap: 'var(--space-3)',
                                            background: 'var(--surface-color)',
                                            color: 'var(--text-muted)',
                                        }}
                                    >
                                        <ImageIcon size={20} />
                                        <span style={{ fontSize: 'var(--text-2)', textAlign: 'center', padding: '0 var(--space-4)', overflowWrap: 'anywhere' }}>
                                            {attachment.name}
                                        </span>
                                    </div>
                                )}
                                {!compact && (
                                    <div style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                                        {attachment.name} · {formatBytes(attachment.size)}
                                    </div>
                                )}
                            </div>
                        );
                    }

                    const preview = attachment.kind === 'text'
                        ? (attachment.content || '').replace(/\s+/g, ' ').trim().slice(0, 180)
                        : '';
                    return (
                        <div
                            key={attachment.id}
                            style={{
                                borderRadius: 'var(--radius-2)',
                                border: '1px solid var(--border-color)',
                                background: 'var(--surface-color)',
                                padding: 'var(--space-4)',
                                display: 'flex',
                                gap: 'var(--space-4)',
                                alignItems: 'flex-start',
                                minWidth: 0,
                            }}
                        >
                            <FileText size={14} style={{ flexShrink: 0, marginTop: 'var(--space-1)', color: 'var(--text-muted)' }} />
                            <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                                <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', overflowWrap: 'anywhere' }}>
                                    {attachment.name}
                                </div>
                                <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                                    {formatBytes(attachment.size)}{attachment.truncated ? ` · ${t('chat.attachments.truncated')}` : ''}
                                    {attachment.kind === 'document' ? ` · ${t('chat.attachments.document')}` : ''}
                                </div>
                                {!compact && preview && (
                                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                                        {preview}
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        );
    };

    const renderThinkingStream = (message: Message, index: number) => {
        const text = message.thinking || '';
        if (!text.trim()) return null;
        const expanded = expandedThinking.has(index);
        const displayText = expanded ? text.trimEnd() : latestThinkingLine(text);
        return (
            <div className="chat-panel"
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                aria-label={t('chat.thinking')}
                onClick={() => toggleThinking(index)}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        toggleThinking(index);
                    }
                }}
                style={{
                    maxWidth: '100%',
                    boxSizing: 'border-box',
                    color: 'var(--text-primary)',
                    background: 'var(--surface-hover)',
                    border: '1px solid var(--border-color)',
                    borderRadius: 'var(--radius-1)',
                    padding: 'var(--space-3) var(--space-4)',
                    fontSize: 'var(--text-2)',
                    lineHeight: 'var(--leading-normal)',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                    cursor: 'pointer',
                    height: expanded ? undefined : 'calc(1.45em + 12px)',
                    minHeight: 'calc(1.45em + 12px)',
                    maxHeight: expanded ? '180px' : 'calc(1.45em + 12px)',
                    overflow: expanded ? 'auto' : 'hidden',
                    whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
                    textOverflow: expanded ? undefined : 'ellipsis',
                    wordBreak: 'break-word',
                    opacity: expanded ? 0.94 : 0.72,
                    transition: 'opacity var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard)',
                }}
            >
                {displayText}
            </div>
        );
    };

    // One line per fact: the note once per call, the folder once when shared,
    // pictures as thumbnails (ai-chat-presented-files-layout-2026-09-28.md).
    const renderPresentedFiles = (items: PresentedFileItem[] = []) => {
        if (items.length === 0) return null;
        const layout = presentedFileLayout(items);
        const oneLine: React.CSSProperties = { minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
        const renderExplorerButton = (file: PresentedFileItem) => {
            const canOpen = Boolean(file.uuid?.trim());
            return (
                <button
                    type="button"
                    onClick={() => openPresentedFileInExplorer(file)}
                    disabled={!canOpen}
                    aria-label={t('chat.presentedFiles.openInExplorer')}
                    title={t('chat.presentedFiles.openInExplorer')}
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        border: 'none',
                        background: 'transparent',
                        color: canOpen ? 'var(--accent-primary)' : 'var(--text-muted)',
                        padding: 'var(--space-1)',
                        cursor: canOpen ? 'pointer' : 'not-allowed',
                    }}
                >
                    <ExternalLink size={13} />
                </button>
            );
        };
        // The explorer button sits on the thumbnail's corner, so the name
        // under it gets the tile's whole width.
        const renderTile = (file: PresentedFileItem) => (
            <div key={file.path || file.uuid || file.filename} style={{ width: '96px', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <div style={{ position: 'relative' }}>
                    <button
                        type="button"
                        onClick={() => openPresentedFilePreview(file, layout.ordered)}
                        title={file.path}
                        aria-label={file.filename || file.path}
                        style={{
                            width: '100%',
                            aspectRatio: '1 / 1',
                            padding: 0,
                            border: '1px solid var(--border-color)',
                            borderRadius: 'var(--radius-2)',
                            overflow: 'hidden',
                            background: 'var(--surface-hover)',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                        }}
                    >
                        <Thumbnail file={presentedFileToInode(file)} size={96} />
                    </button>
                    <button
                        type="button"
                        onClick={() => openPresentedFileInExplorer(file)}
                        aria-label={t('chat.presentedFiles.openInExplorer')}
                        title={t('chat.presentedFiles.openInExplorer')}
                        style={{
                            position: 'absolute',
                            right: '4px',
                            top: '4px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            border: 'none',
                            borderRadius: 'var(--radius-pill)',
                            padding: 'var(--space-2)',
                            // On the thumbnail's own pixels, so it is pinned across
                            // themes: the picture behind it does not lighten.
                            background: 'var(--on-media-plate)',
                            color: 'var(--on-media-text)',
                            cursor: 'pointer',
                        }}
                    >
                        <ExternalLink size={11} />
                    </button>
                </div>
                <span title={file.path} style={{ ...oneLine, fontSize: 'var(--text-2)', color: 'var(--text-primary)' }}>
                    {file.filename || file.path}
                </span>
            </div>
        );
        const renderRow = (file: PresentedFileItem) => {
            const canPreview = Boolean(file.uuid?.trim()) && !file.is_dir;
            const folder = layout.folder === null ? presentedFileFolder(file.path) : '';
            return (
                <div
                    key={file.path || file.uuid || file.filename}
                    style={{
                        minWidth: 0,
                        border: '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-2)',
                        background: 'var(--surface-color)',
                        padding: 'var(--space-3) var(--space-4)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 'var(--space-3)',
                    }}
                >
                    <button
                        type="button"
                        onClick={() => openPresentedFilePreview(file, layout.ordered)}
                        disabled={!canPreview}
                        title={file.path}
                        style={{
                            minWidth: 0,
                            flex: 1,
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--text-primary)',
                            padding: 0,
                            textAlign: 'left',
                            cursor: canPreview ? 'pointer' : 'default',
                            display: 'flex',
                            gap: 'var(--space-4)',
                            alignItems: 'center',
                        }}
                    >
                        <span
                            style={{
                                width: '28px',
                                height: '28px',
                                flexShrink: 0,
                                borderRadius: 'var(--radius-1)',
                                overflow: 'hidden',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}
                        >
                            <Thumbnail file={presentedFileToInode(file)} size={28} fallbackIconSize={20} />
                        </span>
                        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                            <span style={{ ...oneLine, fontSize: 'var(--text-3)' }}>{file.filename || file.path}</span>
                            {folder && (
                                <span style={{ ...oneLine, fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{folder}</span>
                            )}
                        </span>
                    </button>
                    {renderExplorerButton(file)}
                </div>
            );
        };
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginTop: 'var(--space-4)', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--space-4)', minWidth: 0, fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                    <span style={{ fontWeight: 'var(--weight-bold)', whiteSpace: 'nowrap' }}>
                        {t('chat.presentedFiles.titleWithCount', { count: items.length })}
                    </span>
                    {layout.folder && (
                        <span title={layout.folder} style={oneLine}>{layout.folder}</span>
                    )}
                </div>
                {layout.groups.map((group, groupIndex) => (
                    <div key={groupIndex} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
                        {group.note && (
                            <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
                                {group.note}
                            </div>
                        )}
                        {/* Wrapping fixed-width tiles, not an auto-fill grid: the
                            bubble sizes to its content, and auto-fill inside a
                            content-sized box collapses to one column. */}
                        {group.tiles.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                                {group.tiles.map(renderTile)}
                            </div>
                        )}
                        {group.rows.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                                {group.rows.map(renderRow)}
                            </div>
                        )}
                    </div>
                ))}
            </div>
        );
    };

    /** The second line of a recording's chip: where its upload and transcription stand. */
    const mediaChipStatus = (attachment: ChatAttachment) => {
        const kind = attachment.kind === 'video' ? t('chat.attachments.video') : t('chat.attachments.audio');
        if (attachment.uploadState === 'uploading') {
            return t('chat.attachments.uploading', { percent: Math.round((attachment.uploadProgress ?? 0) * 100) });
        }
        const length = typeof attachment.duration === 'number' ? ` · ${formatDuration(attachment.duration)}` : '';
        const transcript = attachment.transcriptState === 'ready'
            ? t('chat.attachments.transcribed')
            : attachment.transcriptState === 'failed'
                ? t('chat.attachments.transcribeFailed')
                : attachment.transcriptState === 'running'
                    // The server's line already says what it is doing
                    // ("文字起こし中 (経過 30 秒)", "GPU を空けています").
                    ? attachment.transcriptDetail || t('chat.attachments.transcribing')
                    : '';
        return `${kind}${length}${transcript ? ` · ${transcript}` : ''}`;
    };

    const renderAttachmentComposer = () => {
        if (attachments.length === 0 && !attachmentNotice) return null;
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginBottom: 'var(--space-5)' }}>
                {attachmentNotice && (
                    <div
                        role="status"
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 'var(--space-4)',
                            border: '1px solid var(--warning-border)',
                            background: 'var(--warning-soft)',
                            color: 'var(--warning)',
                            borderRadius: 'var(--radius-2)',
                            padding: 'var(--space-4)',
                            fontSize: 'var(--text-2)',
                        }}
                    >
                        <AlertTriangle size={14} />
                        <span>{attachmentNotice}</span>
                    </div>
                )}
                {attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                        {attachments.map((attachment) => (
                            <div
                                key={attachment.id}
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 'var(--space-4)',
                                    border: '1px solid var(--border-color)',
                                    background: 'var(--surface-color)',
                                    borderRadius: 'var(--radius-2)',
                                    padding: attachment.kind === 'image' ? 'var(--space-3) var(--space-10) var(--space-3) var(--space-3)' : 'var(--space-4) var(--space-10) var(--space-4) var(--space-4)',
                                    maxWidth: '280px',
                                    position: 'relative',
                                    overflow: 'hidden',
                                }}
                            >
                                {attachment.kind === 'image' ? (
                                    <img
                                        src={attachment.previewUrl || attachment.dataUrl}
                                        alt={attachment.name}
                                        style={{ width: '44px', height: '44px', objectFit: 'cover', borderRadius: 'var(--radius-1)' }}
                                    />
                                ) : attachment.kind === 'video' ? (
                                    <Film size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                ) : attachment.kind === 'audio' ? (
                                    <Music size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                ) : (
                                    <FileText size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                )}
                                <div style={{ minWidth: 0, flex: 1 }}>
                                    <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', color: 'var(--text-primary)' }}>
                                        {attachment.name}
                                    </div>
                                    <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                                        {attachment.kind === 'audio' || attachment.kind === 'video'
                                            ? mediaChipStatus(attachment)
                                            : `${attachment.kind === 'image'
                                                ? t('chat.attachments.image')
                                                : attachment.kind === 'document'
                                                    ? t('chat.attachments.document')
                                                    : t('chat.attachments.text')} · ${formatBytes(attachment.size)}`}
                                    </div>
                                    {attachment.uploadState === 'uploading' && (
                                        <div className="ai-tool-progress-track chat-media-upload-track">
                                            <div
                                                className="chat-media-upload-bar"
                                                style={{ width: `${Math.round((attachment.uploadProgress ?? 0) * 100)}%` }}
                                            />
                                        </div>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    onPointerDown={(event) => {
                                        event.stopPropagation();
                                    }}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        removeAttachment(attachment.id);
                                    }}
                                    aria-label={t('chat.attachments.remove')}
                                    title={t('chat.attachments.remove')}
                                    style={{
                                        position: 'absolute',
                                        top: '6px',
                                        right: '6px',
                                        width: '28px',
                                        height: '28px',
                                        border: '1px solid var(--border-color)',
                                        borderRadius: 'var(--radius-pill)',
                                        // A near-opaque plate, not a surface tint: the button overlaps
                                        // the chip (and, for an image attachment, its thumbnail), so it
                                        // has to carry --text-primary on its own ground in both themes.
                                        background: 'var(--panel-strong)',
                                        color: 'var(--text-primary)',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        padding: 0,
                                        zIndex: 1,
                                        flexShrink: 0,
                                        touchAction: 'manipulation',
                                    }}
                                >
                                    <X size={14} />
                                </button>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        );
    };

    const renderCapabilityGuide = () => {
        if (!guideOpen) return null;
        const sections = t('chat.capabilities.sections', { returnObjects: true }) as Array<{ title: string; body: string }>;
        const visibility = [
            true,
            true,
            true,
            true,
            shellConfig?.media_conversion_enabled !== false,
            shellConfig?.image_upscale_enabled !== false,
            true,
            availableChatModels.length >= 2,
        ];
        const visibleSections = Array.isArray(sections)
            ? sections.filter((_, index) => visibility[index] ?? true)
            : [];
        if (visibleSections.length === 0) return null;
        return (
            <div className="chat-result-grid"
                style={{
                    border: '1px solid var(--border-color)',
                    background: 'var(--surface-color)',
                    borderRadius: 'var(--radius-2)',
                    padding: 'var(--space-5)',
                    display: 'grid',
                    gap: 'var(--space-5)',
                }}
            >
                {visibleSections.map((section) => (
                    <div key={section.title} style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'flex-start', minWidth: 0 }}>
                        <Sparkles size={14} style={{ color: 'var(--accent-primary)', flexShrink: 0, marginTop: 'var(--space-1)' }} />
                        <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', marginBottom: 'var(--space-1)' }}>
                                {section.title}
                            </div>
                            <div style={{ fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', color: 'var(--text-muted)' }}>
                                {section.body}
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        );
    };

    const renderToolTrace = (traces: ToolTraceItem[], messageIndex: number) => {
        if (!traces || traces.length === 0) return null;
        const settledCallIds = new Set(
            traces
                .filter((trace) => trace.call_id && (trace.type === 'tool_result' || trace.type === 'tool_error'))
                .map((trace) => trace.call_id as string)
        );

        const renderTraceThinking = (trace: ToolTraceItem, traceIndex: number) => {
            const text = trace.content || '';
            if (!text.trim()) return null;
            const key = `${messageIndex}:${traceIndex}`;
            const expanded = expandedTraceThinking.has(key);
            const displayText = expanded ? text.trimEnd() : latestThinkingLine(text);
            return (
                <div className="chat-panel"
                    key={`thinking-${trace.step ?? 'x'}-${traceIndex}`}
                    role="button"
                    tabIndex={0}
                    aria-expanded={expanded}
                    aria-label={t('chat.thinking')}
                    onClick={() => toggleTraceThinking(key)}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            toggleTraceThinking(key);
                        }
                    }}
                    style={{
                        maxWidth: '100%',
                        boxSizing: 'border-box',
                        color: 'var(--text-primary)',
                        background: 'var(--surface-hover)',
                        border: '1px solid var(--border-color)',
                        borderRadius: 'var(--radius-2)',
                        padding: 'var(--space-3) var(--space-4)',
                        fontSize: 'var(--text-2)',
                        lineHeight: 'var(--leading-normal)',
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                        cursor: 'pointer',
                        maxHeight: expanded ? '180px' : 'calc(1.45em + 12px)',
                        overflow: expanded ? 'auto' : 'hidden',
                        whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
                        textOverflow: expanded ? undefined : 'ellipsis',
                        wordBreak: 'break-word',
                        opacity: expanded ? 0.94 : 0.72,
                        transition: 'opacity var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard)',
                    }}
                >
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 'var(--weight-bold)', marginRight: 'var(--space-4)' }}>
                        {t('chat.thinking')}
                    </span>
                    {displayText}
                </div>
            );
        };

        const renderAssistantText = (trace: ToolTraceItem, traceIndex: number) => {
            const content = trace.content || '';
            if (!content.trim()) return null;
            return (
                <div
                    key={`assistant-text-${trace.step ?? 'x'}-${traceIndex}`}
                    style={{
                        borderRadius: 'var(--radius-3)',
                        border: `1px ${trace.discarded ? 'dashed' : 'solid'} var(--border-color)`,
                        background: 'var(--surface-color)',
                        padding: 'var(--space-4)',
                        color: 'var(--text-primary)',
                        fontSize: 'var(--text-3)',
                        lineHeight: 'var(--leading-normal)',
                    }}
                >
                    {trace.discarded && (
                        <div style={{ marginBottom: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                            {t(`chat.discardedReply.${trace.discarded}`, { defaultValue: t('chat.discardedReply.default') })}
                        </div>
                    )}
                    <GrowiMarkdownPreview content={content} normalizeMathDelimiters />
                </div>
            );
        };

        const renderInlineProgress = (trace: ToolTraceItem) => {
            const imageUpscaleTool = trace.tool === 'image_upscale';
            const mediaTool = trace.tool.startsWith('yt_dlp') || trace.tool.startsWith('ffmpeg') || imageUpscaleTool;
            if (!mediaTool) return null;
            // 未承認の pending 操作は承認カード側で状態を表すため、進捗バーは出さない
            if (trace.pending_operation) return null;
            const trackedImageUpscaleJob = imageUpscaleTool && trace.job_id
                ? imageUpscaleJobs.find((item) => item.id === trace.job_id)
                : undefined;
            const trackedImageUpscaleStatus = trackedImageUpscaleJob ? getStatusString(trackedImageUpscaleJob.status) : undefined;
            const trackedImageUpscaleDetail = trackedImageUpscaleJob?.stage_detail || trackedImageUpscaleJob?.stage || undefined;
            const isImageUpscaleRunning = imageUpscaleTool
                && (
                    trace.type === 'tool_start'
                    || trackedImageUpscaleStatus === 'Pending'
                    || trackedImageUpscaleStatus === 'Running'
                );
            const isRunning = trace.type === 'tool_start'
                || (imageUpscaleTool && isImageUpscaleRunning);
            if (trace.type === 'tool_start' && trace.call_id && settledCallIds.has(trace.call_id)) return null;
            const isError = trace.type === 'tool_error'
                || (imageUpscaleTool && trackedImageUpscaleStatus === 'Failed');
            // 追跡中のジョブが無い tool_result (パネルからクリア済み・ジョブ期限切れ)
            // は完了扱いにする。さもないと「実行中」表示に退行する。
            const isCompleted = imageUpscaleTool
                ? (trackedImageUpscaleStatus === 'Completed'
                    || (trace.type === 'tool_result' && !trackedImageUpscaleJob))
                : trace.type === 'tool_result';
            const percent = imageUpscaleTool
                ? Math.max(0, Math.min(100, trackedImageUpscaleJob?.progress ?? (isRunning ? 35 : 100)))
                : (isRunning ? 35 : 100);
            const progressLabel = imageUpscaleTool
                ? (isRunning
                    ? t('chat.progress.imageUpscaleStarting')
                    : isError
                        ? t('chat.progress.failed')
                        : isCompleted
                            ? t('chat.progress.completed')
                            : t('chat.progress.imageUpscaleRunning'))
                : (isRunning
                    ? t(trace.tool.startsWith('yt_dlp') ? 'chat.progress.ytdlpRunning' : 'chat.progress.ffmpegStarting')
                    : isError
                        ? t('chat.progress.failed')
                        : t('chat.progress.completed'));
            return (
                <div style={{ marginTop: 'var(--space-4)' }}>
                    <div className="ai-tool-progress-track">
                        <div
                            className={isRunning && trace.type === 'tool_start' && !imageUpscaleTool ? 'ai-tool-progress-bar is-indeterminate' : ''}
                            style={{
                                width: isRunning && !imageUpscaleTool ? '45%' : `${percent}%`,
                                height: '100%',
                                borderRadius: 'var(--radius-pill)',
                                background: isError ? 'var(--danger-solid)' : isCompleted ? 'var(--success-solid)' : 'var(--info-solid)',
                            }}
                        />
                    </div>
                    <div style={{ marginTop: 'var(--space-2)', color: 'var(--text-muted)' }}>
                        {imageUpscaleTool && trackedImageUpscaleDetail
                            ? trackedImageUpscaleDetail
                            : progressLabel}
                    </div>
                </div>
            );
        };

        const renderFfmpegJobs = (trace: ToolTraceItem) => {
            if (!trace.jobs || trace.jobs.length === 0) return null;
            return (
                <div style={{ marginTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', width: '100%', minWidth: 0 }}>
                    {trace.jobs.map((job) => {
                        const jobId = String(job.job_id || job.id || '');
                        const row = conversionRows.rowFor(jobId);
                        const status = row.kind === 'known' ? row.status : '';
                        const progress = row.kind === 'known' ? row.progress : 0;
                        const failed = status === 'Failed' || status === 'Cancelled';
                        const complete = status === 'Completed';
                        return (
                            <div
                                key={jobId || `${job.source_path || job.source_label}-${job.target_format}`}
                                style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}
                            >
                                <div
                                    style={{
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        gap: 'var(--space-4)',
                                        color: 'var(--text-muted)',
                                        width: '100%',
                                        minWidth: 0,
                                        alignItems: 'baseline',
                                    }}
                                >
                                    <span className="ui-text-ellipsis" style={{ flex: 1, minWidth: 0 }}>
                                        {job.source_path || job.source_label || t('chat.progress.ffmpegJob')}
                                    </span>
                                    <span style={{ whiteSpace: 'nowrap' }}>
                                        {row.kind === 'known'
                                            ? `${status} · ${Math.round(progress)}%`
                                            : row.kind === 'gone'
                                                ? t('chat.progress.jobGone')
                                                : t('chat.progress.jobChecking')}
                                    </span>
                                </div>
                                <div className="ai-tool-progress-track">
                                    <div
                                        style={{
                                            width: `${complete || row.kind === 'gone' ? 100 : progress}%`,
                                            height: '100%',
                                            borderRadius: 'var(--radius-pill)',
                                            background: failed
                                                ? 'var(--danger-solid)'
                                                : complete
                                                    ? 'var(--success-solid)'
                                                    : row.kind === 'gone'
                                                        ? 'var(--border-strong)'
                                                        : 'var(--info-solid)',
                                            transition: 'width var(--duration-base) var(--ease-standard)',
                                        }}
                                    />
                                </div>
                            </div>
                        );
                    })}
                </div>
            );
        };

        // The change a pending edit would make, as the server's unified diff
        // (chat-agent-upgrade-2026-09-20.md). Collapsed past a few lines.
        const renderDiff = (diff: string, key: string, added?: number, removed?: number) => {
            const lines = diff.split('\n');
            const expanded = expandedDiffs.has(key);
            const limit = 8;
            const shown = expanded ? lines : lines.slice(0, limit);
            const lineClass = (line: string) => (
                line.startsWith('+') ? 'chat-diff-line--add'
                    : line.startsWith('-') ? 'chat-diff-line--del'
                        : (line.startsWith('@@') || line.startsWith('...')) ? 'chat-diff-line--hunk'
                            : ''
            );
            return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                        <span>{t('chat.operations.diff')}</span>
                        {(typeof added === 'number' || typeof removed === 'number') && (
                            <span>{t('chat.operations.lineCounts', { added: added ?? 0, removed: removed ?? 0 })}</span>
                        )}
                        {lines.length > limit && (
                            <button
                                type="button"
                                className="ui-quiet-action"
                                onClick={() => toggleKeyIn(setExpandedDiffs, key)}
                                aria-expanded={expanded}
                            >
                                {expanded ? t('chat.operations.hideDiff') : t('chat.operations.showDiff', { count: lines.length })}
                            </button>
                        )}
                    </div>
                    <pre className="chat-diff">
                        {shown.map((line, index) => (
                            <span key={index} className={lineClass(line)}>{line}{'\n'}</span>
                        ))}
                        {!expanded && lines.length > limit && (
                            <span className="chat-diff-line--hunk">{`... (+${lines.length - limit})`}</span>
                        )}
                    </pre>
                </div>
            );
        };

        const renderPendingOperation = (trace: ToolTraceItem, traceIndex: number, nested = false) => {
            const operation = trace.pending_operation;
            const result = trace.operation_result;
            const status = trace.operation_status || (result ? 'executed' : operation ? 'pending' : undefined);
            if (!operation && !result && !trace.operation_error) return null;

            const preview = (operation?.preview || result?.preview || {}) as Record<string, unknown>;
            const previewSummary = typeof preview.summary === 'string' ? preview.summary : '';
            const warning = typeof preview.warning === 'string' && preview.warning
                ? preview.warning
                : (operation?.kind === 'delete_file' ? t('chat.operations.deleteWarning') : '');
            const busy = status === 'executing';
            const executed = status === 'executed';
            const rejected = status === 'rejected';
            const autoLabel = trace.auto_approved === 'full_access'
                ? t('chat.operations.autoFull')
                : trace.auto_approved === 'always'
                    ? t('chat.operations.autoAlways')
                    : '';
            const diffKey = `${messageIndex}:${traceIndex}:${trace.agent_id || 'main'}:diff`;

            return (
                <div
                    style={{
                        marginTop: 'var(--space-4)',
                        borderRadius: 'var(--radius-2)',
                        border: '1px solid var(--warning-border)',
                        background: 'var(--warning-soft)',
                        padding: 'var(--space-4)',
                        color: 'var(--text-primary)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 'var(--space-3)',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontWeight: 'var(--weight-bold)' }}>
                        {busy ? <Loader2 size={13} className="animate-spin" /> : executed ? <Check size={13} /> : <AlertTriangle size={13} />}
                        <span>
                            {executed
                                ? t('chat.operations.executed')
                                : rejected
                                    ? t('chat.operations.rejected')
                                    : busy
                                        ? t('chat.operations.executing')
                                        : t('chat.operations.pending')}
                        </span>
                        {autoLabel && (
                            <span style={{ color: 'var(--text-muted)', fontWeight: 'var(--weight-normal)' }}>· {autoLabel}</span>
                        )}
                    </div>
                    {(previewSummary || trace.operation_summary) && (
                        <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                            {previewSummary || trace.operation_summary}
                        </div>
                    )}
                    {typeof preview.diff === 'string' && preview.diff.trim() && renderDiff(
                        preview.diff,
                        diffKey,
                        typeof preview.added_lines === 'number' ? preview.added_lines : undefined,
                        typeof preview.removed_lines === 'number' ? preview.removed_lines : undefined,
                    )}
                    {warning && status !== 'executed' && (
                        <div style={{ color: 'var(--warning)' }}>{warning}</div>
                    )}
                    {operation?.target?.path && (
                        <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                            {t('chat.operations.target')}: {operation.target.path}
                        </div>
                    )}
                    {trace.operation_error && (
                        <div style={{ color: 'var(--danger)', overflowWrap: 'anywhere' }}>{trace.operation_error}</div>
                    )}
                    {result?.target?.path && (
                        <div style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                            {t('chat.operations.resultPath')}: {result.target.path}
                        </div>
                    )}
                    {operation && status === 'pending' && nested && (
                        <div style={{ color: 'var(--text-muted)' }}>{t('chat.operations.nestedPending')}</div>
                    )}
                    {operation && status === 'pending' && !nested && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                            <button
                                type="button"
                                onClick={() => void executePendingOperation(operation)}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 'var(--space-3)',
                                    border: '1px solid var(--success-border)',
                                    background: 'var(--success-soft)',
                                    color: 'var(--success)',
                                    borderRadius: 'var(--radius-2)',
                                    padding: 'var(--space-3) var(--space-4)',
                                    cursor: 'pointer',
                                    fontSize: 'var(--text-2)',
                                }}
                            >
                                <Check size={13} />
                                {t('chat.operations.execute')}
                            </button>
                            {operation.kind && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        allowKindAlways(String(operation.kind));
                                        void executePendingOperation(operation);
                                    }}
                                    title={t('chat.operations.alwaysAllowHint')}
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 'var(--space-3)',
                                        border: '1px solid var(--info-border)',
                                        background: 'var(--info-soft)',
                                        color: 'var(--info)',
                                        borderRadius: 'var(--radius-2)',
                                        padding: 'var(--space-3) var(--space-4)',
                                        cursor: 'pointer',
                                        fontSize: 'var(--text-2)',
                                    }}
                                >
                                    <ShieldCheck size={13} />
                                    {t('chat.operations.alwaysAllow')}
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => rejectPendingOperation(operation)}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 'var(--space-3)',
                                    border: '1px solid var(--border-color)',
                                    background: 'var(--surface-color)',
                                    color: 'var(--text-muted)',
                                    borderRadius: 'var(--radius-2)',
                                    padding: 'var(--space-3) var(--space-4)',
                                    cursor: 'pointer',
                                    fontSize: 'var(--text-2)',
                                }}
                            >
                                <X size={13} />
                                {t('chat.operations.reject')}
                            </button>
                        </div>
                    )}
                </div>
            );
        };

        // What `run_code` did: the Python it ran, what that printed, and the
        // pictures it left (chat-code-execution-2026-09-24.md). The source is
        // collapsed by default -- the answer is usually the chart, and the
        // code is there for whoever wants to check the arithmetic.
        const renderRunCode = (trace: ToolTraceItem, traceIndex: number) => {
            if (trace.tool !== 'run_code') return null;
            const figures = trace.figures ?? [];
            if (!trace.code && !trace.content && figures.length === 0) return null;
            const key = `${messageIndex}:${traceIndex}:${trace.agent_id || 'main'}:code`;
            const expanded = expandedCode.has(key);
            return (
                <div style={{ marginTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
                    {trace.code && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)' }}>
                                <Code2 size={13} />
                                <span>{t('chat.runCode.source')}</span>
                                <button
                                    type="button"
                                    className="ui-quiet-action"
                                    onClick={() => toggleKeyIn(setExpandedCode, key)}
                                    aria-expanded={expanded}
                                >
                                    {expanded ? t('chat.runCode.hideSource') : t('chat.runCode.showSource')}
                                </button>
                            </div>
                            {expanded && <pre className="chat-code-source">{trace.code}</pre>}
                        </div>
                    )}
                    {trace.content && trace.type !== 'tool_start' && (
                        <pre className="chat-code-output">{trace.content}</pre>
                    )}
                    {figures.length > 0 && (
                        <div className="chat-code-figures">
                            {figures.map((figure) => (
                                <a
                                    key={figure.id}
                                    className="chat-code-figure"
                                    href={api.chatAttachment(figure.id)}
                                    target="_blank"
                                    rel="noreferrer"
                                >
                                    <img src={api.chatAttachment(figure.id)} alt={figure.name} loading="lazy" />
                                    <div className="chat-code-figure-caption">{figure.name}</div>
                                </a>
                            ))}
                        </div>
                    )}
                </div>
            );
        };

        // `video_frames`: the stills the model looked at, each labelled with
        // its moment. A still from a stored video opens the video there.
        const renderVideoFrames = (trace: ToolTraceItem) => {
            if (trace.tool !== 'video_frames' || !trace.figures || trace.figures.length === 0) return null;
            return (
                <div className="chat-frame-grid">
                    {trace.figures.map((figure) => {
                        const content = (
                            <>
                                <img src={api.chatAttachment(figure.id)} alt={figure.name} loading="lazy" />
                                <span className="chat-frame-time">{figure.label || figure.name}</span>
                            </>
                        );
                        const sourceUuid = figure.source_uuid;
                        return sourceUuid ? (
                            <button
                                key={figure.id}
                                type="button"
                                className="chat-frame"
                                onClick={() => openVideoAt(sourceUuid, figure.seconds ?? 0)}
                                title={t('chat.frames.openAt', { time: figure.label || '' })}
                            >
                                {content}
                            </button>
                        ) : (
                            <a
                                key={figure.id}
                                className="chat-frame"
                                href={api.chatAttachment(figure.id)}
                                target="_blank"
                                rel="noreferrer"
                            >
                                {content}
                            </a>
                        );
                    })}
                </div>
            );
        };

        const renderSearchImages = (trace: ToolTraceItem) => {
            if (!trace.images || trace.images.length === 0) return null;
            return (
                <div className="chat-image-results" style={{ marginTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', width: '100%', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>
                        <ImageIcon size={13} />
                        <span>{t('chat.toolTrace.images')}</span>
                    </div>
                    <div className="chat-image-grid" style={{ display: 'grid', width: '100%', minWidth: 0 }}>
                        {trace.images.map((image, imageIndex) => {
                            const previewSource = image.thumbnail_url || image.image_url;
                            const targetUrl = image.page_url || image.image_url;
                            const title = image.title || image.page_url || image.image_url || t('chat.toolTrace.imageFallback');
                            return (
                                <a
                                    key={`${targetUrl || previewSource || 'image'}-${imageIndex}`}
                                    href={targetUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    aria-label={title}
                                    style={{
                                        display: 'flex',
                                        flexDirection: 'column',
                                        textDecoration: 'none',
                                        color: 'inherit',
                                        border: '1px solid var(--border-strong)',
                                        borderRadius: 'var(--radius-2)',
                                        background: 'var(--surface-hover)',
                                        overflow: 'hidden',
                                        minWidth: 0,
                                        width: '100%',
                                    }}
                                >
                                    <div className="chat-image-frame" style={{ position: 'relative', background: 'var(--surface-color)' }}>
                                        {previewSource ? (
                                            <img
                                                src={previewSource}
                                                alt={title}
                                                loading="lazy"
                                                onError={(event) => {
                                                    const imageElement = event.currentTarget;
                                                    if (imageElement.dataset.fallbackApplied === 'true') return;
                                                    if (imageElement.src !== image.image_url && image.image_url) {
                                                        imageElement.dataset.fallbackApplied = 'true';
                                                        imageElement.src = image.image_url;
                                                    }
                                                }}
                                                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                            />
                                        ) : (
                                            <div
                                                className="status-pane"
                                                >
                                                    <ImageIcon size={20} />
                                                </div>
                                            )}
                                        {image.page_url && (
                                            <div
                                                style={{
                                                    position: 'absolute',
                                                    right: '8px',
                                                    top: '8px',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    borderRadius: 'var(--radius-pill)',
                                                    padding: 'var(--space-2)',
                                                    // On the thumbnail's own pixels, so it is pinned across
                                                    // themes: the picture behind it does not lighten.
                                                    background: 'var(--on-media-plate)',
                                                    color: 'var(--on-media-text)',
                                                }}
                                                >
                                                <ExternalLink size={isMobile ? 10 : 11} />
                                            </div>
                                        )}
                                    </div>
                                    {!isMobile && (
                                        <div style={{ padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 }}>
                                            <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                                {title}
                                            </div>
                                            {(image.engine || image.category) && (
                                                <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
                                                    {[image.engine, image.category].filter(Boolean).join(' · ')}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </a>
                            );
                        })}
                    </div>
                </div>
            );
        };

        // One `task` sub-agent: header (status, model, steps), then its own
        // tool events and report folded underneath.
        const renderSubagent = (trace: ToolTraceItem, traceIndex: number) => {
            const info = trace.subagent;
            const key = `${messageIndex}:${traceIndex}:${trace.agent_id || 'agent'}`;
            const expanded = expandedSubagents.has(key);
            const status = info?.status || 'running';
            const statusLabel = status === 'running'
                ? t('chat.subagent.running')
                : status === 'error'
                    ? t('chat.subagent.failed')
                    : t('chat.subagent.done');
            const children = trace.children || [];
            return (
                <div key={`subagent-${trace.agent_id || traceIndex}`} className={`chat-subagent is-${status}`}>
                    <button
                        type="button"
                        className="chat-subagent-toggle"
                        onClick={() => toggleKeyIn(setExpandedSubagents, key)}
                        aria-expanded={expanded}
                    >
                        {status === 'running' ? <Loader2 size={13} className="animate-spin" /> : <Bot size={13} />}
                        <span className="chat-subagent-title">{trace.label || info?.description || t('chat.subagent.title')}</span>
                        <span className="chat-subagent-meta">
                            {[
                                info?.model_label,
                                info?.agent,
                                typeof info?.steps === 'number'
                                    ? t('chat.subagent.steps', { steps: info.steps, calls: info.tool_calls ?? children.length })
                                    : (children.length > 0 ? t('chat.subagent.steps', { steps: '…', calls: children.length }) : ''),
                                typeof trace.duration_ms === 'number' ? `${trace.duration_ms} ms` : '',
                            ].filter(Boolean).join(' · ')}
                        </span>
                        <span className="chat-subagent-status">{statusLabel}</span>
                        {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </button>
                    {expanded && (
                        <div className="chat-subagent-body">
                            {children.length > 0 && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 }}>
                                    {children.map((child, childIndex) => renderTraceItem(child, childIndex, true))}
                                </div>
                            )}
                            {info?.report && (
                                <div className="chat-subagent-report">
                                    <GrowiMarkdownPreview content={info.report} normalizeMathDelimiters />
                                </div>
                            )}
                            {info?.error && (
                                <div style={{ color: 'var(--danger)', overflowWrap: 'anywhere' }}>{info.error}</div>
                            )}
                        </div>
                    )}
                </div>
            );
        };

        const renderTraceItem = (trace: ToolTraceItem, traceIndex: number, nested: boolean): React.ReactNode => {
                    if (trace.type === 'thinking') {
                        return renderTraceThinking(trace, traceIndex);
                    }
                    if (trace.type === 'assistant_text') {
                        return renderAssistantText(trace, traceIndex);
                    }
                    if (trace.type === 'subagent') {
                        return renderSubagent(trace, traceIndex);
                    }
                    const tone = trace.type === 'tool_error'
                        ? {
                            border: 'var(--danger-border)',
                            background: 'var(--danger-soft)',
                            color: 'var(--danger)',
                        }
                        : trace.type === 'tool_result'
                            ? {
                                border: 'var(--success-border)',
                                background: 'var(--success-soft)',
                                color: 'var(--success)',
                            }
                            : {
                                border: 'var(--info-border)',
                                background: 'var(--info-soft)',
                                color: 'var(--info)',
                            };

                    return (
                        <div
                            key={`${trace.tool}-${trace.type}-${traceIndex}`}
                            style={{
                                width: '100%',
                                minWidth: 0,
                                borderRadius: 'var(--radius-2)',
                                border: `1px solid ${tone.border}`,
                                background: tone.background,
                                padding: 'var(--space-4)',
                                color: tone.color,
                                fontSize: 'var(--text-2)',
                                lineHeight: 'var(--leading-normal)',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-4)', alignItems: 'center', width: '100%', minWidth: 0, flexWrap: 'wrap' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0, flex: '1 1 0' }}>
                                    <span style={{ fontWeight: 'var(--weight-bold)' }}>{trace.label || trace.tool}</span>
                                    {trace.detail && (
                                        <span style={{ color: 'var(--text-muted)', overflowWrap: 'anywhere', minWidth: 0 }}>{trace.detail}</span>
                                    )}
                                </div>
                                {typeof trace.duration_ms === 'number' && (
                                    <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{trace.duration_ms} ms</span>
                                )}
                            </div>
                            {trace.summary && (
                                <div style={{ marginTop: 'var(--space-2)', color: 'var(--text-primary)' }}>{trace.summary}</div>
                            )}
                            {trace.type === 'tool_start' && trace.progress && !(trace.call_id && settledCallIds.has(trace.call_id)) && (
                                <div className="chat-tool-progress-line">
                                    <Loader2 size={12} className="animate-spin" />
                                    <span>{trace.progress}</span>
                                </div>
                            )}
                            {trace.error && (
                                <div style={{ marginTop: 'var(--space-2)', color: 'var(--danger)' }}>{trace.error}</div>
                            )}
                            {renderRunCode(trace, traceIndex)}
                            {renderVideoFrames(trace)}
                            {renderSearchImages(trace)}
                            {!nested && renderInlineProgress(trace)}
                            {renderFfmpegJobs(trace)}
                            {renderPendingOperation(trace, traceIndex, nested)}
                            {trace.tool.startsWith('yt_dlp_download') && trace.uploaded_count !== undefined && trace.type === 'tool_result' && (
                                <div style={{ marginTop: 'var(--space-3)', color: 'var(--text-muted)' }}>
                                    {t('chat.progress.savedFiles', { count: trace.uploaded_count })}
                                </div>
                            )}
                            {(trace.source_path || trace.source_label || trace.target_format || typeof trace.save_to_storage === 'boolean' || (trace.tool === 'image_upscale' && (trace.job_id || trace.model_id || trace.scale || trace.output_filename))) && (
                                <div style={{ marginTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', color: 'var(--text-muted)' }}>
                                    {trace.tool === 'image_upscale' && (trace.job_id || trace.model_id || trace.scale || trace.output_filename) && (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                                            <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
                                                {t('chat.progress.imageUpscaleJob')}
                                            </div>
                                            {trace.job_id && (
                                                <div>{t('chat.toolTrace.jobId')}: {trace.job_id}</div>
                                            )}
                                            {trace.model_id && (
                                                <div>{t('chat.toolTrace.model')}: {trace.model_id}</div>
                                            )}
                                            {typeof trace.scale === 'number' && (
                                                <div>{t('chat.toolTrace.scale')}: {trace.scale}x</div>
                                            )}
                                            {trace.output_filename && (
                                                <div>{t('chat.toolTrace.outputFilename')}: {trace.output_filename}</div>
                                            )}
                                        </div>
                                    )}
                                    {(trace.source_path || trace.source_label) && (
                                        <div>{t('chat.toolTrace.sourceFile')}: {trace.source_path || trace.source_label}</div>
                                    )}
                                    {trace.target_format && (
                                        <div>{t('chat.toolTrace.targetFormat')}: {trace.target_format.toUpperCase()}</div>
                                    )}
                                    {typeof trace.save_to_storage === 'boolean' && (
                                        <div>{t('chat.toolTrace.saveTo')}: {trace.save_to_storage ? t('chat.toolTrace.storage') : t('chat.toolTrace.temporaryDownload')}</div>
                                    )}
                                    {trace.download_ready && trace.download_url && (
                                        <a
                                            href={trace.download_url}
                                            target="_blank"
                                            rel="noreferrer"
                                            style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: 'var(--space-2)',
                                                color: 'var(--text-primary)',
                                                textDecoration: 'none',
                                                width: 'fit-content',
                                            }}
                                        >
                                            <ExternalLink size={12} />
                                            {t('chat.toolTrace.download')}
                                        </a>
                                    )}
                                </div>
                            )}
                        </div>
                    );
        };

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginBottom: 'var(--space-4)', width: '100%', minWidth: 0 }}>
                {traces.map((trace, traceIndex) => renderTraceItem(trace, traceIndex, false))}
            </div>
        );
    };

    // The model's checklist (`todo_write`), above the tool trace.
    const renderTodos = (message: Message) => {
        const todos = message.todos || [];
        if (todos.length === 0) return null;
        const completed = todos.filter((item) => item.status === 'completed').length;
        return (
            <div className="chat-todo">
                <div className="chat-todo-title">
                    <ListChecks size={13} />
                    <span>{t('chat.todo.title')}</span>
                    <span style={{ color: 'var(--text-muted)', fontWeight: 'var(--weight-normal)' }}>{completed}/{todos.length}</span>
                </div>
                <ul className="chat-todo-list">
                    {todos.map((item) => (
                        <li key={item.id} className={`chat-todo-item is-${item.status}`}>
                            {item.status === 'completed' ? <CircleCheck size={14} style={{ color: 'var(--success)' }} />
                                : item.status === 'in_progress' ? (message.isStreaming ? <Loader2 size={14} className="animate-spin" style={{ color: 'var(--info)' }} /> : <CircleDot size={14} style={{ color: 'var(--info)' }} />)
                                    : item.status === 'cancelled' ? <CircleX size={14} style={{ color: 'var(--text-muted)' }} />
                                        : <Circle size={14} style={{ color: 'var(--text-muted)' }} />}
                            <span>{item.content}</span>
                        </li>
                    ))}
                </ul>
            </div>
        );
    };

    const renderMessageDetails = (message: Message, index: number) => {
        if (message.role !== 'assistant') return null;
        const expanded = expandedDetails.has(index);
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', alignItems: 'flex-start' }}>
                <button
                    type="button"
                    onClick={() => toggleDetails(index)}
                    aria-expanded={expanded}
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-3)',
                        border: '1px solid var(--border-color)',
                        background: 'var(--surface-color)',
                        color: 'var(--text-muted)',
                        borderRadius: 'var(--radius-2)',
                        padding: 'var(--space-3) var(--space-4)',
                        fontSize: 'var(--text-2)',
                        lineHeight: 'var(--leading-none)',
                        cursor: 'pointer',
                    }}
                >
                    <Code2 size={14} />
                    <span>{expanded ? t('chat.details.hide') : t('chat.details.show')}</span>
                    {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {expanded && (
                    <pre
                        style={{
                            width: '100%',
                            maxWidth: '100%',
                            maxHeight: '360px',
                            overflow: 'auto',
                            margin: 0,
                            padding: 'var(--space-5)',
                            borderRadius: 'var(--radius-2)',
                            border: '1px solid var(--border-color)',
                            background: 'var(--code-bg)',
                            color: 'var(--text-primary)',
                            fontSize: 'var(--text-2)',
                            lineHeight: 'var(--leading-normal)',
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                        }}
                    >
                        {JSON.stringify(buildMessageRawDetails(message), null, 2)}
                    </pre>
                )}
            </div>
        );
    };

    const renderUserMessageActions = (message: Message, index: number) => {
        if (message.role !== 'user') return null;

        const actionButtonStyle: React.CSSProperties = {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0',
            border: '1px solid var(--border-color)',
            background: 'var(--surface-color)',
            color: 'var(--text-muted)',
            borderRadius: 'var(--radius-pill)',
            padding: '0',
            width: '32px',
            height: '32px',
            minWidth: '32px',
            cursor: 'pointer',
            fontSize: 'var(--text-2)',
            lineHeight: 'var(--leading-none)',
            whiteSpace: 'nowrap',
            transition: 'color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard)',
        };

        return (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-3)' }}>
                <button
                    type="button"
                    onClick={() => void handleCopyMessage(message)}
                    aria-label={t('chat.copyMessage')}
                    title={t('chat.copyMessage')}
                    style={actionButtonStyle}
                    onMouseOver={(event) => {
                        event.currentTarget.style.color = 'var(--text-primary)';
                        event.currentTarget.style.borderColor = 'var(--border-strong)';
                        event.currentTarget.style.background = 'var(--surface-hover)';
                    }}
                    onMouseOut={(event) => {
                        event.currentTarget.style.color = 'var(--text-muted)';
                        event.currentTarget.style.borderColor = 'var(--border-color)';
                        event.currentTarget.style.background = 'var(--surface-color)';
                    }}
                >
                    <Copy size={14} />
                </button>
                <button
                    type="button"
                    onClick={() => handleEditMessage(index, message)}
                    aria-label={t('chat.editMessage')}
                    title={t('chat.editMessage')}
                    style={actionButtonStyle}
                    onMouseOver={(event) => {
                        event.currentTarget.style.color = 'var(--text-primary)';
                        event.currentTarget.style.borderColor = 'var(--border-strong)';
                        event.currentTarget.style.background = 'var(--surface-hover)';
                    }}
                    onMouseOut={(event) => {
                        event.currentTarget.style.color = 'var(--text-muted)';
                        event.currentTarget.style.borderColor = 'var(--border-color)';
                        event.currentTarget.style.background = 'var(--surface-color)';
                    }}
                >
                    <Pencil size={14} />
                </button>
            </div>
        );
    };

    return (
        <div
            className="animate-fade"
            onDragOver={(e) => {
                if (Array.from(e.dataTransfer.types).includes('Files')) {
                    e.preventDefault();
                    setDragActive(true);
                }
            }}
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDragActive(false);
                }
            }}
            onDrop={handleDrop}
            style={{
                height: '100%',
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-6)',
                maxWidth: '100%',
                margin: '0',
                width: '100%',
                overflow: 'hidden',
            }}
        >
            <header className="chat-header">
                {onMenuClick && (
                    <button
                        onClick={onMenuClick}
                        className="mobile-only-flex glass ui-drawer-button"
                    >
                        <Menu size={20} />
                    </button>
                )}
                <div className="chat-header-heading">
                    {/* Below COMPACT this replaces the page name: the title of
                        the conversation you are in, and the way back to the
                        list. It replaced a second `ui-drawer-button` that sat
                        next to the nav drawer's and looked identical to it. */}
                    <button
                        type="button"
                        className="chat-header-session"
                        onClick={() => setSessionsDrawerOpen(true)}
                        aria-label={t('chat.sessions.open')}
                    >
                        <span className="ui-text-ellipsis">{activeSessionTitle}</span>
                        <ChevronDown size={14} style={{ flexShrink: 0 }} />
                    </button>
                    <h2 className="chat-header-title">
                        <Sparkles size={20} className="gradient-text chat-header-spark" style={{ fill: 'currentColor' }} />
                        <span className="chat-header-name">{t('chat.title')}</span>
                        <span
                            className="ui-text-ellipsis chat-header-model"
                            title={activeChatModel ? `${activeChatModel.provider} · ${activeChatModel.model} · ${activeChatModel.url}` : undefined}
                        >
                            {subtitle}
                        </span>
                    </h2>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}>
                    <button
                        type="button"
                        onClick={() => setGuideOpen((value) => !value)}
                        aria-expanded={guideOpen}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 'var(--space-3)',
                            border: '1px solid var(--border-color)',
                            background: guideOpen ? 'var(--accent-soft)' : 'var(--surface-color)',
                            color: 'var(--text-primary)',
                            borderRadius: 'var(--radius-2)',
                            padding: 'var(--space-4)',
                            fontSize: 'var(--text-2)',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                        }}
                        >
                        <Info size={14} />
                        {t('chat.capabilities.button')}
                    </button>
                    <button
                        type="button"
                        onClick={handleNewConversation}
                        aria-label={t('chat.sessions.new')}
                        title={t('chat.sessions.new')}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 'var(--space-3)',
                            border: '1px solid var(--border-color)',
                            background: 'var(--surface-color)',
                            color: 'var(--text-primary)',
                            borderRadius: 'var(--radius-2)',
                            padding: 'var(--space-4)',
                            fontSize: 'var(--text-2)',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        <MessageSquarePlus size={14} />
                        {!isMobile && <span>{t('chat.sessions.new')}</span>}
                    </button>
                </div>
            </header>
            {renderCapabilityGuide()}

            <div className="chat-with-sessions">
            <ChatSessionList
                sessions={sessions.sessions}
                activeId={sessions.activeId}
                open={sessionsDrawerOpen}
                onClose={() => setSessionsDrawerOpen(false)}
                onSelect={handleSelectConversation}
                onNew={handleNewConversation}
                onRename={(id, title) => void sessions.rename(id, title)}
                onTogglePin={(id, pinned) => void sessions.setPinned(id, pinned)}
                onDelete={handleDeleteConversation}
            />
            <div className="glass" style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}>
                {dragActive && (
                    <div
                        style={{
                            position: 'absolute',
                            inset: '12px',
                            border: '1px dashed var(--accent-primary)',
                            background: 'var(--accent-soft)',
                            borderRadius: 'var(--radius-3)',
                            zIndex: 5,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--text-primary)',
                            fontSize: 'var(--text-3)',
                            pointerEvents: 'none',
                        }}
                    >
                        {t('chat.attachments.dropHint')}
                    </div>
                )}
                {messages.length === 0 && (
                    // Decorative only: it spans the whole panel (composer
                    // included), so it must not take the pointer.
                    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 'var(--space-5)', opacity: 0.5, pointerEvents: 'none' }}>
                        <Bot size={48} strokeWidth={1} />
                        <p style={{ fontSize: 'var(--text-3)' }}>{t('chat.empty')}</p>
                    </div>
                )}

                <div className="chat-thread ui-oscroll"
                    ref={scrollRef}
                    onScroll={handleMessagesScroll}
                    style={{
                        flex: 1,
                        minHeight: 0,
                        overflowY: 'auto',
                        display: 'flex',
                        flexDirection: 'column',
                        overscrollBehaviorY: 'contain',
                        WebkitOverflowScrolling: 'touch',
                    }}
                >
                    {messages.map((msg, i) => (
                        <motion.div
                            key={i}
                            className="chat-message"
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            style={{
                                display: 'flex',
                                flexDirection: msg.role === 'assistant' ? 'row' : 'row-reverse',
                                alignItems: 'flex-start'
                            }}
                        >
                            <div className="chat-avatar" style={{
                                borderRadius: 'var(--radius-2)',
                                background: msg.role === 'assistant' ? 'var(--surface-color)' : 'var(--accent-primary)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                                border: '1px solid var(--border-color)'
                            }}>
                                {msg.role === 'assistant' ? (
                                    msg.isStreaming ? (
                                        <Loader2 size={16} className="animate-spin" />
                                    ) : (
                                        <Bot size={16} />
                                    )
                                ) : (
                                    <User size={isMobile ? 14 : 16} />
                                )}
                            </div>
                            <div className="chat-bubble-wrap"
                                style={{
                                    flex: '0 1 auto',
                                    minWidth: 0,
                                    width: 'fit-content',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 'var(--space-4)',
                                    alignItems: msg.role === 'user' ? 'flex-end' : 'flex-start',
                                }}
                            >
                                <div
                                    className="markdown-content chat-bubble"
                                    style={{
                                        display: 'inline-block',
                                        width: 'fit-content',
                                        maxWidth: '100%',
                                        background: msg.role === 'assistant' ? 'var(--surface-color)' : 'var(--accent-soft)',
                                        fontSize: 'var(--text-3)',
                                        lineHeight: 'var(--leading-normal)',
                                        minWidth: 0,
                                    }}
                                >
                                    {attachmentsToShow(msg) && renderAttachments(attachmentsToShow(msg)!)}
                                    {!msg.attachments && msg.image && (
                                        <div style={{ marginBottom: 'var(--space-5)', borderRadius: 'var(--radius-2)', overflow: 'hidden', border: '1px solid var(--border-color)' }}>
                                            <img src={msg.image} alt={t('chat.attachments.userUploadAlt')} style={{ maxWidth: '100%', maxHeight: '300px', display: 'block' }} />
                                        </div>
                                    )}
                                    {msg.role === 'assistant' && !messageHasTimelineThinking(msg) && renderThinkingStream(msg, i)}
                                    {msg.role === 'assistant' && renderTodos(msg)}
                                    {msg.role === 'assistant' && msg.toolTrace && msg.toolTrace.length > 0 && renderToolTrace(msg.toolTrace, i)}
                                    <GrowiMarkdownPreview content={msg.content} normalizeMathDelimiters />
                                    {msg.role === 'assistant' && renderPresentedFiles(msg.presentedFiles || [])}
                                    {msg.role === 'assistant' && msg.isStreaming && !messageHasTimelineActivity(msg) && (
                                        <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', fontStyle: 'italic' }}>
                                            {msg.statusStage === 'transcribing'
                                                ? `${t('chat.stageTranscribing')}${msg.statusDetail ? ` — ${msg.statusDetail}` : ''}`
                                                : msg.statusStage === 'queue_wait'
                                                ? t('chat.stageQueueWait', 'Waiting for the GPU queue...')
                                                : msg.statusStage === 'model_downloading'
                                                    ? formatDownloadStage(msg.statusProgress)
                                                    : msg.statusStage === 'model_loading'
                                                        ? t('chat.stageModelLoading', 'Loading the model...')
                                                        : t('chat.thinking')}
                                        </div>
                                    )}
                                </div>

                                {renderUserMessageActions(msg, i)}
                                {renderMessageDetails(msg, i)}
                            </div>
                        </motion.div>
                    ))}
                </div>
                <OverlayScrollbar targetRef={scrollRef} />

                <div className="chat-composer" style={{ borderTop: '1px solid var(--border-color)', flexShrink: 0 }}>
                    <AnimatePresence>
                        {(attachments.length > 0 || attachmentNotice) && (
                            <motion.div
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: 8 }}
                            >
                                {renderAttachmentComposer()}
                            </motion.div>
                        )}
                    </AnimatePresence>

                    <div className={`chat-composer-shell${effectivePermissionMode === 'full' ? ' is-full' : ''}`}>
                        <input
                            type="file"
                            ref={fileInputRef}
                            onChange={handleFileInput}
                            accept="image/*,text/*,audio/*,video/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.heic,.heif,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.odt,.ods,.odp,.rtf,.txt,.md,.json,.jsonl,.csv,.tsv,.yaml,.yml,.toml,.ini,.cfg,.conf,.log,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.rs,.go,.java,.c,.cpp,.h,.hpp,.cs,.rb,.php,.sh,.sql,.diff,.patch,.tex,.svg"
                            multiple
                            style={{ display: 'none' }}
                        />
                        <textarea
                            className="chat-composer-input"
                            ref={textareaRef}
                            value={input}
                            onChange={(e) => { setInput(e.target.value); notifyChatActivity(); }}
                            onKeyDown={(e) => {
                                // The Enter that confirms a conversion is not a send (PA-282).
                                if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
                                    e.preventDefault();
                                    if (!loading) handleSend();
                                }
                            }}
                            onPaste={handlePaste}
                            placeholder={attachments.some((attachment) => attachment.kind === 'image') ? t('chat.placeholderImage') : attachments.length > 0 ? t('chat.placeholderAttachment') : t('chat.placeholder')}
                            rows={1}
                        />
                        <div className="chat-composer-bar">
                            <button
                                type="button"
                                className="chat-composer-icon"
                                onClick={() => fileInputRef.current?.click()}
                                aria-label={t('chat.attach')}
                                title={t('chat.attach')}
                            >
                                <Plus size={20} />
                            </button>
                            <button
                                type="button"
                                className={`chat-mode-chip${effectivePermissionMode === 'full' ? ' is-full' : ''}`}
                                onClick={togglePermissionMode}
                                aria-pressed={effectivePermissionMode === 'full'}
                                aria-disabled={!fullAccessAllowed}
                                title={!fullAccessAllowed
                                    ? t('chat.permission.disabled')
                                    : effectivePermissionMode === 'full'
                                        ? t('chat.permission.fullHint')
                                        : t('chat.permission.askHint')}
                            >
                                {effectivePermissionMode === 'full' ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
                                <span>{effectivePermissionMode === 'full' ? t('chat.permission.full') : t('chat.permission.ask')}</span>
                            </button>
                            <div className="chat-composer-spacer" />
                            <ContextGauge usage={contextUsage} />
                            {availableChatModels.length > 0 && (
                                <div className="chat-model-menu-anchor" ref={modelMenuRef} onKeyDown={handleModelMenuKeyDown}>
                                    <button
                                        ref={modelChipRef}
                                        type="button"
                                        className={`chat-model-chip${modelMenuOpen ? ' is-open' : ''}`}
                                        onClick={() => (modelMenuOpen ? setModelMenuOpen(false) : openModelMenu())}
                                        disabled={loading}
                                        aria-haspopup="listbox"
                                        aria-expanded={modelMenuOpen}
                                        aria-label={t('chat.modelSwitcher', 'Model')}
                                        title={activeChatModel ? `${activeChatModel.provider} · ${activeChatModel.model} · ${activeChatModel.url}` : undefined}
                                    >
                                        <span className="ui-text-ellipsis">{activeChatModel?.label}</span>
                                        <ChevronDown size={14} className="chat-model-chevron" />
                                    </button>
                                    {modelMenuOpen && (
                                        <motion.div
                                            className="chat-model-menu"
                                            role="listbox"
                                            aria-label={t('chat.modelSwitcher', 'Model')}
                                            initial={{ opacity: 0, scale: 0.97, y: 6 }}
                                            animate={{ opacity: 1, scale: 1, y: 0 }}
                                            transition={{ duration: 0.12, ease: 'easeOut' }}
                                        >
                                            {availableChatModels.map((model) => {
                                                const selected = model.id === activeChatModel?.id;
                                                return (
                                                    <button
                                                        key={model.id}
                                                        type="button"
                                                        role="option"
                                                        aria-selected={selected}
                                                        className={`file-context-menu-item chat-model-option${selected ? ' is-selected' : ''}`}
                                                        onClick={() => {
                                                            selectChatModel(model.id);
                                                            setModelMenuOpen(false);
                                                            modelChipRef.current?.focus();
                                                        }}
                                                    >
                                                        <span className="chat-model-option-text">
                                                            <span className="chat-model-option-label">{model.label}</span>
                                                            <span className="chat-model-option-meta">
                                                                {[model.provider, model.model, model.group].filter(Boolean).join(' · ')}
                                                            </span>
                                                        </span>
                                                        {selected && <Check size={14} className="chat-model-option-check" />}
                                                    </button>
                                                );
                                            })}
                                        </motion.div>
                                    )}
                                </div>
                            )}
                            <button
                                type="button"
                                className={`chat-send-button${loading ? ' is-stop' : ''}`}
                                onClick={() => void handleSend()}
                                disabled={!loading && (!input.trim() && attachments.length === 0)}
                                aria-label={loading ? t('chat.stop') : t('chat.send')}
                            >
                                {loading ? <Square size={16} fill="currentColor" /> : <ArrowUp size={18} />}
                            </button>
                        </div>
                    </div>
                    {composerNotice && (
                        <div className="chat-composer-notice" role="status">{composerNotice}</div>
                    )}
                </div>
            </div>
            </div>
            {previewTarget && (
                <FullPreviewOverlay
                    file={previewTarget.inode}
                    fileUuid={previewTarget.uuid}
                    filename={previewTarget.filename}
                    videoStartMs={previewTarget.videoStartMs}
                    onClose={closePreview}
                    onPrev={hasPreviewPrev ? () => movePreview(-1) : undefined}
                    onNext={hasPreviewNext ? () => movePreview(1) : undefined}
                    hasPrev={hasPreviewPrev}
                    hasNext={hasPreviewNext}
                />
            )}
        </div>
    );
};

export default ChatInterface;
