import React, { Suspense, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageBoundary } from './MessageBoundary';
import { useIsCompact } from './ui/viewport';
import useTimedNotice from './useTimedNotice';
import useEventCallback from './ui/useEventCallback';
import { copyTextToClipboard } from './ui/clipboard';
import type { ChatAttachment, Message } from './chatTypes';
import { canRestoreForEditing, restoreAttachmentsForEditing } from './chatAttachments';
import { fetchAttachmentDataUrl, fetchAttachmentText } from './chatSessionsApi';
import { ChatSessionIdContext } from './attachmentUrls';
import { useChatTransport } from './chatTransport';
import ChatSessionList from './ChatSessionList';
import ChatHeader from './ChatHeader';
import ChatMessage from './ChatMessage';
import ChatThreadView from './ChatThreadView';
import ChatComposer from './ChatComposer';
import VoiceCallView from './VoiceCallView';
import { useDialogueCall } from './useDialogueCall';
import { DIALOGUE_ROW } from './dialogueSession';
import ChatScoreDialog from './ChatScoreDialog';
import ChatPlacesDialog from './ChatPlacesDialog';
import { useChatSessions } from './useChatSessions';
import { JobRowContext, useJobRows } from './useJobRows';
import { useChatJobs } from './useChatJobs';
import { useChatFilePreview } from './useChatFilePreview';
import { useChatAgentSettings } from './useChatAgentSettings';
import { useChatComposer } from './useChatComposer';
import { useChatThread, type SendRefusal } from './useChatThread';
import { usePromptSuggestion } from './usePromptSuggestion';
import { useLiveShare } from './useLiveShare';
import { useVoiceConversation } from './useVoiceConversation';
import { useOperationApprovals } from './useOperationApprovals';
import { presentedThumbnailIds } from './presentedThumbnails';
import { collectBrowserScreens, pendingHandoff } from './browserScreens';
import BrowserPanel from './BrowserPanel';
import { answeringRowLabel } from './chatModels';
import { useChatHost, type ChatBackLayerProps } from './chatHost';
import { ChatLayerContext, InsideChatContext, useChatLayer } from './chatLayer';
import { HostPart } from './partScope';
import { ChatThemeContext, DEFAULT_CHAT_THEME, type ChatTheme } from './ui/chatTheme';
import { controls } from './chatControls';
import styles from './AIChatCore.module.css';
import { scope } from './chatScope';
import { ImportDesignContext, OpenOnCanvasContext, type ChatWorkspace } from './chatWorkspace';
import { chatErrorMessage } from './chatTransport';
import { OpenBrowserContext } from './browserOpen';
import type { BrowserScreenRef } from './chatTypes';
import { simulationPagesOf } from './simulationPages';

export interface AIChatProps {
    onMenuClick?: () => void;
    selectedFileId?: string;
    autoFocus?: boolean;
    /** The editor's Ctrl+L panel: the conversation list is a closed drawer at every width. */
    embedded?: boolean;
    /**
     * The theme the chat is in: `'dark'` (the default) or `'light'`. It is what the chat's own
     * colours are chosen by (`data-chat-theme` on its box and on its layer, chatScope.module.css),
     * and what a diagram is drawn in. The chat does not read the page's `<html data-theme>`
     * and does not keep a theme of its own: the app says which one it is in, each time.
     */
    theme?: ChatTheme;
    /**
     * The conversation the app's address names (`/chat/<id>`,
     * chat-share-link-2026-11-22.md): opened when the chat mounts and each
     * time it changes. One that is not the user's, or not there, is said, and
     * the chat stays where it was (opens as it would without, at mount).
     */
    openSessionId?: string | null;
    /**
     * The conversation on show changed: the user chose it (`chosen`: from the
     * list, or a new one), or the chat did (`automatic`: the one it opens on,
     * the next after a delete). For an app that keeps it in its address.
     */
    onActiveSessionChange?: (id: string, how: 'chosen' | 'automatic') => void;
    /**
     * A work area the app puts beside the conversation (the app's design area,
     * chat-design-memory-schedule-2026-11-23.md I3), which comes as the browser's
     * panel does: when the conversation has a page (a design the model made, or
     * one it is making) it opens on the right by itself, the header has a button
     * for it, and a line of the thread opens it; closed, it stays closed until a
     * new page comes. Open, it takes the wide side, the conversation becomes a
     * narrow column and its list a drawer. On a narrow screen it waits for the
     * button and sits above the conversation. With one, the thread's pages are
     * lines that open it, not cards.
     */
    workspace?: ChatWorkspace;
}

/**
 * What `<ai-chat>` gives the chat besides what an app does: it writes the app's `colors` on the element, which no render of the
 * chat sees, and changes this to say the colours the layer carries are to be read again. Not part of `AIChat`'s props
 * (AIChat.tsx), which is all an app has.
 */
export interface AIChatCoreProps extends AIChatProps {
    repaintKey?: number;
}

/** What is laid over the chat when the app gives no layer of its own: it closes by its own button, and Back is the page's. */
const NoBackLayer = ({ onBack, children }: ChatBackLayerProps) => <>{children(onBack)}</>;

/**
 * The AI chat: the conversation list, the thread and the composer (what an app
 * places is AIChat.tsx, which is this with one prop less, the one only `<ai-chat>`
 * gives). An app may mount it more than once (a page of its own, a side panel), and
 * each mount reads its own turns. What it needs of the app around it (who is
 * signed in, and the pieces the app has: a viewer of its files, a picker of
 * a place, the jobs it follows) comes from the `ChatHost` it is mounted in
 * (chatHost.ts).
 */
const ChatInterface: React.FC<AIChatCoreProps> = ({ onMenuClick, selectedFileId, autoFocus, embedded, theme = DEFAULT_CHAT_THEME, repaintKey, openSessionId, onActiveSessionChange, workspace: Workspace }) => {
    const { t } = useTranslation();
    // The chat's box, and the layer on `<body>` its dialogs are drawn on (chatLayer.ts).
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme, box, repaintKey });
    const host = useChatHost();
    const transport = useChatTransport();
    // Icon sizes and the labels that drop off the session buttons. Same
    // condition the stylesheet uses, so a short screen gets the compact
    // answer too.
    const isMobile = useIsCompact();
    // The side panel is always narrow: it takes the compact header at any window width.
    const compactHeader = isMobile || Boolean(embedded);
    // The conversation list. Both mounts of the chat share the *last opened*
    // conversation rather than one hidden global one
    // (ai-chat-session-storage-2026-09-23.md).
    const composerNotice = useTimedNotice(7000);
    const sessions = useChatSessions(true, {
        wanted: openSessionId,
        onNotFound: () => composerNotice.show(t('chat.sessions.notFound')),
    });
    const [sessionsDrawerOpen, setSessionsDrawerOpen] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    const [placesOpen, setPlacesOpen] = useState(false);
    // Whether the next change of the conversation on show is the user's choice (the app's address takes a new entry).
    const chosenRef = useRef(false);
    const jobs = useChatJobs();
    // Job rows keep their last state after the app lets a job go (PA-287).
    const jobRows = useJobRows();
    const filePreview = useChatFilePreview();
    const agent = useChatAgentSettings(sessions.activeId, sessions.setModel);
    const composer = useChatComposer();
    /** Why a message came back to the box (or may not have arrived). */
    const sayRefused = (reason: SendRefusal) => composerNotice.show(t({
        inProgress: 'chat.errors.turnInProgress',
        busy: 'chat.errors.chatBusy',
        notSent: 'chat.errors.notSent',
        maybeSent: 'chat.errors.maybeSent',
    }[reason]));
    /** A message without files that was not taken: its words above whatever was typed since, and why. */
    const takeBackWords = (text: string) => (reason: SendRefusal) => {
        composer.giveBack(text, []);
        sayRefused(reason);
    };
    const thread = useChatThread({
        sessions,
        agent,
        jobs,
        jobRows,
        selectedFileId,
        notify: composerNotice.show,
        giveBackText: (text, reason) => {
            if (reason) takeBackWords(text)(reason);
            else composer.giveBack(text, []);
        },
    });
    const approvals = useOperationApprovals(thread, jobs);
    const thumbnailIds = useMemo(() => presentedThumbnailIds(thread.messages), [thread.messages]);
    const browserScreens = useMemo(() => collectBrowserScreens(thread.messages), [thread.messages]);
    const [browserPanelOpen, setBrowserPanelOpen] = useState(false);
    // The page of the thread the user asked to see on the work area.
    const [canvasFocus, setCanvasFocus] = useState<{ id: string; at: number } | null>(null);
    // The work area (the design area): it opens when the conversation has a page, as the browser's panel does.
    const [workspaceOpen, setWorkspaceOpen] = useState(false);
    const [workspaceDismissed, setWorkspaceDismissed] = useState(false);
    // The conversation list's column beside an open work area: out by default, as without one (the user's ask of
    // 2026-12-15, design-script-errors-in-toolbar-2026-12-15.md); the header's toggle puts it away for the room,
    // and that is kept for the next time the area opens (chat-sidebar-with-workspace-2026-12-11.md).
    const [listBesideWorkspace, setListBesideWorkspace] = useState(true);
    const pageCount = useMemo(() => (Workspace ? simulationPagesOf(thread.messages).length : 0), [Workspace, thread.messages]);
    // Adjusted while rendering: more pages open it (a conversation read with some, a page the turn makes);
    // one the user closed stays closed for what was there, and opens for a page a turn makes.
    // On a phone and in the side chat it waits for its card in the conversation.
    const [prevPageCount, setPrevPageCount] = useState(0);
    if (pageCount !== prevPageCount) {
        setPrevPageCount(pageCount);
        if (pageCount > prevPageCount && !compactHeader && (thread.loading || !workspaceDismissed)) setWorkspaceOpen(true);
        if (pageCount === 0) setWorkspaceOpen(false);
    }
    const [browserPanelDismissed, setBrowserPanelDismissed] = useState(false);
    // A hand-off the model asked of the user waits on its card: the page live, whatever was closed or how wide.
    const handoff = useMemo(() => pendingHandoff(thread.messages), [thread.messages]);
    const [prevHandoffId, setPrevHandoffId] = useState<string | null>(null);
    const [browserLive, setBrowserLive] = useState(false);
    // What the live page opens when it is empty: the address of the screen it was opened from.
    const [browserStartUrl, setBrowserStartUrl] = useState<string | null>(null);
    const [selectedBrowserStep, setSelectedBrowserStep] = useState<number | null>(null);
    const handoffId = handoff ? String(handoff.operation.operation_id ?? '') : null;
    if (handoffId !== prevHandoffId) {
        setPrevHandoffId(handoffId);
        if (handoffId) {
            setBrowserPanelOpen(true);
            setBrowserPanelDismissed(false);
            setBrowserLive(true);
            setSelectedBrowserStep(null);
        }
    }
    // Adjusted while rendering (not in an effect): the panel opens when a screen arrives, closes when none is left.
    // On a phone and in the side chat it waits for a screen's card: there it would sit above the
    // thread, over the same screen the call's card already shows (browser-mobile-ui-2026-11-21.md).
    const [prevBrowserCount, setPrevBrowserCount] = useState(0);
    if (browserScreens.length !== prevBrowserCount) {
        setPrevBrowserCount(browserScreens.length);
        if (browserScreens.length > prevBrowserCount) {
            if (!browserPanelDismissed && !compactHeader) {
                setBrowserPanelOpen(true);
                // While a turn uses the browser, its page live (the user watches it and may take it over);
                // a conversation opened later shows the screens it left, and the live page from a screen's card.
                if (thread.loading) setBrowserLive(true);
            }
            setSelectedBrowserStep(null);
        } else if (browserScreens.length === 0) {
            setBrowserPanelOpen(false);
        }
    }
    // The live view of the conversation's page in the user's browser on the server
    // (browser-server-chromium-2026-11-29.md): where the server has the browser and the conversation is saved.
    const browserLiveUrl = browserLive && agent.browserOffered && sessions.activeId && transport.browserLiveUrl
        ? transport.browserLiveUrl(sessions.activeId)
        : null;
    // Where the live page opens when it is empty: the last screen that names its address.
    const lastBrowserUrl = [...browserScreens].reverse().find((screen) => screen.url)?.url;
    const closeBrowserPanel = () => {
        setBrowserPanelOpen(false);
        setBrowserLive(false);
        setBrowserPanelDismissed(true);
    };
    const goLive = agent.browserOffered && sessions.activeId && transport.browserLiveUrl
        ? (startUrl?: string) => {
            setBrowserLive(true);
            setSelectedBrowserStep(null);
            setBrowserStartUrl(startUrl ?? lastBrowserUrl ?? null);
        }
        : undefined;
    // A screen's card in the trace: the panel, on the page live where the server has the browser, else on that screen.
    const openBrowserOn = (screen: BrowserScreenRef) => {
        setBrowserPanelOpen(true);
        setBrowserPanelDismissed(false);
        if (goLive) {
            goLive(screen.url);
            return;
        }
        const at = browserScreens.findIndex((entry) => entry.screenshot_id === screen.screenshot_id);
        setSelectedBrowserStep(at >= 0 && at < browserScreens.length - 1 ? at : null);
    };
    const handoffShown = handoff
        ? { ...handoff, onDone: () => void approvals.execute(handoff.operation), onCancel: () => approvals.reject(handoff.operation) }
        : null;
    // A step chosen in the panel's record: its screen, out of the live page.
    const showBrowserStep = (index: number) => {
        setBrowserLive(false);
        setSelectedBrowserStep(index >= browserScreens.length - 1 ? null : index);
    };
    // A spot marked on the live page: the picture in the tray, and a line that says what it is (L10).
    const markInComposer = (picture: File, url: string) => {
        void composer.attachFiles([picture]);
        composer.addLine(t('chat.browserLive.markAbout', { url: url || t('chat.browserPanel.title') }));
    };
    const { FilePreview, AttachmentPreview, ThumbnailSync, ShareDialog } = host;
    const Layer = host.BackLayer ?? NoBackLayer;
    // The camera or the screen shown during the spoken conversation: its
    // latest frame rides with the next spoken message, and nowhere else.
    const liveShare = useLiveShare((source, reason) => composerNotice.show(
        source === 'screen' ? t('chat.liveShare.screenFailed') : t(`chat.camera.failures.${reason}`),
    ));
    const voiceConversation = useVoiceConversation({
        messages: thread.messages,
        loading: thread.loading,
        sendText: (text) => {
            const frame = liveShare.takeFrame();
            void thread.send({ text, attachments: frame ? [frame] : [], onRefused: takeBackWords(text) });
        },
        stopTurn: thread.stop,
        onFailure: (reason) => composerNotice.show(t(`chat.voice.failures.${reason}`)),
    });
    // The call as a dialogue with the model itself, when the server offers it: the call button then opens
    // this, and the pipeline above stays off (voice-call-dialogue-2026-11-21.md). What the model said is
    // in the conversation once the call has closed.
    const dialogue = useDialogueCall({
        sessionId: sessions.activeId,
        offered: agent.dialogueOffered,
        onNotice: (notice) => composerNotice.show(t(`chat.voiceChat.dialogue.failures.${notice}`)),
        onEnded: () => void thread.reloadConversation(),
    });
    const inVoiceCall = voiceConversation.phase !== 'off';
    const inDialogue = dialogue.phase !== 'off';
    const inCall = inVoiceCall || inDialogue;
    // The next message the box offers after an answer (chat-input-suggestion-2026-11-28.md); not for
    // the turns of a call, whose box is hidden.
    const promptSuggestion = usePromptSuggestion(sessions.activeId, thread.loading, inCall ? null : thread.answered);
    const takeSuggestion = () => {
        if (!promptSuggestion.suggestion) return;
        composer.editText(promptSuggestion.suggestion);
        promptSuggestion.clear();
    };
    // What the call button opens: the dialogue where it is offered, the pipeline otherwise.
    const callConversation = dialogue.offered
        ? { ...voiceConversation, toggle: dialogue.toggle, speechReady: true }
        : voiceConversation;
    // Not during a call: the page goes on in the server's browser meanwhile, and the view opens again on it.
    const showBrowserPanel = !inCall && (Boolean(browserLiveUrl) || (browserPanelOpen && browserScreens.length > 0));
    // The camera and the screen are shown only during the conversation.
    if (!inCall && liveShare.source) liveShare.share(null);
    // The conversation thinks as it was told to during it ("off" when it opens).
    if (inVoiceCall !== agent.spokenConversation) agent.setSpokenConversation(inVoiceCall);

    const togglePermissionMode = () => {
        if (agent.togglePermissionMode()) composerNotice.clear();
        else composerNotice.show(t('chat.permission.disabled'));
    };

    /** Everything this mount holds about the conversation it is leaving. */
    const leaveConversation = () => {
        thread.leave();
        composer.reset();
        filePreview.reset();
        setBrowserPanelOpen(false);
        setBrowserPanelDismissed(false);
        setSelectedBrowserStep(null);
        setPrevBrowserCount(0);
        setBrowserLive(false);
        setBrowserStartUrl(null);
        setCanvasFocus(null);
        setWorkspaceOpen(false);
        setWorkspaceDismissed(false);
        setPrevPageCount(0);
    };

    /**
     * Open a new conversation. This used to be "clear the chat", which was
     * the only way to start a second topic and threw the first one away.
     */
    const handleNewConversation = () => {
        leaveConversation();
        setSessionsDrawerOpen(false);
        chosenRef.current = true;
        void sessions.startNew(agent.current().modelId);
    };

    /** Throw away a conversation; the list has already asked the user. */
    const handleDeleteConversation = (target: string) => {
        if (target === sessions.activeId) leaveConversation();
        void sessions.remove(target);
    };

    const handleSelectConversation = (id: string) => {
        setSessionsDrawerOpen(false);
        if (id === sessions.activeId) return;
        leaveConversation();
        chosenRef.current = true;
        sessions.select(id);
    };

    // The app is told which conversation is on show, for its address.
    const reportActive = useEffectEvent((id: string) => {
        const how = chosenRef.current ? 'chosen' : 'automatic';
        chosenRef.current = false;
        onActiveSessionChange?.(id, how);
    });
    useEffect(() => {
        if (sessions.activeId) reportActive(sessions.activeId);
    }, [sessions.activeId]);

    // The app's address named another conversation (Back, Forward, a link):
    // it is opened when the user may, and the address is put back otherwise.
    const followAddress = useEffectEvent((id: string) => {
        if (!sessions.ready || id === sessions.activeId) return;
        void sessions.lookUp(id).then((found) => {
            if (!found) {
                composerNotice.show(t('chat.sessions.notFound'));
                if (sessions.activeId) onActiveSessionChange?.(sessions.activeId, 'automatic');
                return;
            }
            leaveConversation();
            sessions.select(id);
        });
    });
    useEffect(() => {
        if (openSessionId) followAddress(openSessionId);
    }, [openSessionId]);

    // Stable for the rows: a row is drawn again only when its own message changes.
    const copyMessage = useEventCallback((message: Message) => {
        void copyTextToClipboard(message.content || '').then((copied) => {
            if (!copied) console.warn('Failed to copy chat message content');
        });
    });

    /**
     * Cut the thread at a message of the user's, here and on the server, and
     * bring its attachments back to the box: in place of what is there, or,
     * `keepStaged`, before it.
     */
    const takeBackMessage = (messageIndex: number, message: Message, keepStaged: boolean) => {
        const view = thread.view();
        if (!keepStaged) composer.clearAttachments();
        // An attachment that came back with the conversation has a URL but no
        // bytes; the composer needs the bytes, so they are fetched back —
        // before the truncate, which deletes them on the server.
        const left = (message.attachments || []).filter((attachment) => !canRestoreForEditing(attachment));
        if (left.length > 0) {
            composer.showAttachmentNotice(t('chat.attachments.notRestored', { name: left.map((item) => item.name).join(', ') }));
        }
        const restoring = restoreAttachmentsForEditing(message.attachments || [], {
            text: (id) => fetchAttachmentText(transport, view.sessionId, id),
            dataUrl: (id, mime) => fetchAttachmentDataUrl(transport, view.sessionId, id, mime),
        }).then((usable) => {
            if (usable.length > 0 && thread.isShowing(view)) composer.setAttachments((staged) => (keepStaged ? [...usable, ...staged] : usable));
        });
        thread.truncateFrom(messageIndex, message, restoring);
    };

    /**
     * A message of the user's, edited in its bubble, sent again with `text` as a new version
     * of it (chat-message-edit-branch-2026-11-30.md): nothing is deleted, the old version and
     * what followed it can be picked again, and its files go with the new version.
     */
    const editMessage = useEventCallback((messageIndex: number, message: Message, text: string) => {
        void thread.sendVersion(messageIndex, message, text, takeBackWords(text));
    });

    /**
     * The stop button: the answer stops, and what it answered comes back to
     * the box with what was sent meanwhile and not read, above what is typed
     * (chat-steer-and-stop-restore-2026-11-23.md). A turn that showed nothing
     * yet is taken back as an edit is (the thread is cut at its message, and
     * its attachments come back too), so the message is not in the
     * conversation twice once it is sent again. Not the spoken conversation's
     * stop, which calls `thread.stop` itself.
     */
    const stopFromComposer = () => {
        const stopped = thread.stoppedMessage();
        const typed = composer.input;
        if (stopped?.nothingShown) {
            const unread = thread.takeSteers();
            // What is in the tray stays: the stopped message's attachments come before it.
            takeBackMessage(stopped.index, stopped.message, true);
            const back = [stopped.message.content || '', ...unread].filter((text) => text.trim()).join('\n\n');
            composer.editText(typed.trim() ? `${back}\n${typed}` : back);
            return;
        }
        const unread = thread.stop();
        const back = [stopped?.message.content || '', ...unread].filter((text) => text.trim()).join('\n\n');
        if (back) composer.giveBack(back, []);
    };

    /**
     * The send button and Enter: send what is in the box. While an answer is
     * coming it goes to that answer, which reads it before it next asks the
     * model; a message with attachments waits for the answer to end.
     */
    const sendFromComposer = () => {
        const text = composer.input;
        const attachments = composer.attachments;
        if (thread.isAnswering()) {
            if (!text.trim() && attachments.length === 0) {
                stopFromComposer();
                return;
            }
            if (attachments.length > 0) {
                composerNotice.show(t('chat.steer.noAttachments'));
                return;
            }
            if (thread.steer(text)) composer.clearText();
            return;
        }
        if (attachments.some((attachment) => attachment.uploadState === 'uploading')) {
            composerNotice.show(t('chat.attachments.uploadPending'));
            return;
        }
        void thread.send({
            text,
            attachments,
            onStart: () => {
                composer.clearText();
                composer.clearAttachments();
            },
            onRefused: (reason) => {
                composer.giveBack(text, attachments);
                sayRefused(reason);
            },
        });
    };

    // The header shows this instead of the page name below COMPACT. Same
    // fallback the session list uses for a conversation with no title yet.
    const activeSession = sessions.sessions.find((session) => session.id === sessions.activeId) ?? null;
    const activeSessionTitle = activeSession?.title?.trim() || t('chat.sessions.untitled');
    const openOnCanvas = useEventCallback((id: string) => {
        setCanvasFocus({ id, at: Date.now() });
        setWorkspaceOpen(true);
    });
    // A deck of this conversation made a design by the app, opened on the area when it is made
    // (pptx-into-design-2026-12-11.md). Not while an answer is written: the line would land in it.
    const importDesign = useEventCallback(async (attachment: ChatAttachment) => {
        const sessionId = sessions.activeId;
        if (!host.importDesign || !sessionId) return;
        if (thread.loading) {
            composerNotice.show(t('chat.errors.turnInProgress'));
            return;
        }
        try {
            const { id } = await host.importDesign(sessionId, attachment.id);
            await thread.reloadConversation();
            openOnCanvas(id);
        } catch (error) {
            composerNotice.show(t('chat.attachments.importDesignFailed', { name: attachment.name, error: chatErrorMessage(error, t('chat.attachments.saveFailedUnknown')) }));
        }
    });
    const importsDesigns = Boolean(Workspace && host.importDesign && sessions.activeId);
    const workspaceShown = Boolean(Workspace) && workspaceOpen && !inCall;
    const listCollapsed = workspaceShown && !listBesideWorkspace;
    /** What the page's work area says as the user (a comment on the canvas). */
    const sendFromWorkspace = useEventCallback((text: string) => {
        void thread.send({ text, attachments: [], onRefused: takeBackWords(text) });
    });
    const workspace = Workspace && workspaceShown ? (
        <div className={styles.workspace}>
            <Suspense fallback={null}>
            <Workspace
                sessionId={sessions.activeId}
                messages={thread.messages}
                loading={thread.loading}
                send={sendFromWorkspace}
                notify={composerNotice.show}
                compact={isMobile}
                focus={canvasFocus}
                reload={thread.reloadConversation}
                onClose={() => {
                    setWorkspaceOpen(false);
                    setWorkspaceDismissed(true);
                }}
            />
            </Suspense>
        </div>
    ) : null;

    return (
        <ChatThemeContext.Provider value={theme}>
            <ChatLayerContext.Provider value={layer}>
                <InsideChatContext.Provider value>
                    <ChatSessionIdContext.Provider value={sessions.activeId}>
                    <OpenBrowserContext.Provider value={openBrowserOn}>
                    <div
                        ref={box}
                        data-chat-ui=""
                        data-chat-theme={theme}
                        className={`${scope.scope} ${controls.fadeIn} ${styles.chatPage}`}
                        {...composer.dropHandlers}
                    >
                        <ChatHeader
                            onMenuClick={onMenuClick}
                            sessionTitle={activeSessionTitle}
                            onOpenSessions={() => setSessionsDrawerOpen(true)}
                            onNewConversation={handleNewConversation}
                            compact={compactHeader}
                            embedded={embedded}
                            onShare={ShareDialog && sessions.activeId ? () => setShareOpen(true) : undefined}
                            listShown={workspaceShown ? !listCollapsed : undefined}
                            onToggleList={() => setListBesideWorkspace((beside) => !beside)}
                        />

                        <div className={`${styles.withSessions}${workspaceShown ? ` ${styles.withWorkspace}` : ''}`}>
                        <ChatSessionList
                            sessions={sessions.sessions}
                            activeId={sessions.activeId}
                            open={sessionsDrawerOpen}
                            alwaysDrawer={embedded}
                            collapsed={listCollapsed}
                            onClose={() => setSessionsDrawerOpen(false)}
                            onSelect={handleSelectConversation}
                            onNew={handleNewConversation}
                            onRename={(id, title) => void sessions.rename(id, title)}
                            onTogglePin={(id, pinned) => void sessions.setPinned(id, pinned)}
                            onDelete={handleDeleteConversation}
                        />
                        {isMobile && workspace}
                        <div className={`${controls.glass} ${styles.conversationPanel}${workspaceShown ? ` ${styles.conversationBeside}` : ''}`}>
                            {composer.dragActive && (
                                <div
                                    className={styles.dropOverlay}
                                >
                                    {t('chat.attachments.dropHint')}
                                </div>
                            )}
                            {showBrowserPanel && (isMobile || embedded) && (
                                <BrowserPanel
                                    screens={browserScreens}
                                    selectedIndex={selectedBrowserStep}
                                    onSelectIndex={setSelectedBrowserStep}
                                    onClose={closeBrowserPanel}
                                    loading={thread.loading}
                                    liveSocketUrl={browserLiveUrl}
                                    onGoLive={goLive ? () => goLive() : undefined}
                                    liveStartUrl={browserStartUrl}
                                    handoff={handoffShown}
                                    onMark={markInComposer}
                                    onShowStep={showBrowserStep}
                                    compact
                                />
                            )}
                            {inCall ? (
                                <VoiceCallView
                                    conversation={voiceConversation}
                                    liveShare={liveShare}
                                    loading={thread.loading}
                                    models={agent.models}
                                    activeModel={agent.activeModel}
                                    onSelectModel={agent.selectModel}
                                    thinking={agent.thinking}
                                    messages={thread.messages}
                                    notice={composerNotice.notice}
                                    dialogue={inDialogue ? dialogue : undefined}
                                />
                            ) : (
                                <>
                                    <OpenOnCanvasContext.Provider value={Workspace ? openOnCanvas : null}>
                                    <ImportDesignContext.Provider value={importsDesigns ? importDesign : null}>
                                    <JobRowContext.Provider value={jobRows.rowFor}>
                                    <ChatThreadView messages={thread.messages} older={{ has: thread.hasOlder, load: thread.loadOlder }}>
                                        {thread.messages.map((msg, i) => (
                                            <MessageBoundary key={msg.rowKey ?? i}>
                                            <ChatMessage
                                                message={msg}
                                                index={i}
                                                isMobile={isMobile}
                                                answeredBy={msg.rowId === DIALOGUE_ROW ? t('chat.voiceChat.dialogue.rowLabel') : answeringRowLabel(agent.models, agent.activeModel, msg.rowId)}
                                                onExecuteOperation={approvals.execute}
                                                onRejectOperation={approvals.reject}
                                                onAnswerQuestion={approvals.answer}
                                                onAllowKindAlways={agent.allowKindAlways}
                                                onOpenPreview={filePreview.open}
                                                onOpenAttachment={filePreview.openAttachment}
                                                onCopy={copyMessage}
                                                onEdit={editMessage}
                                                onSwitchVersion={thread.switchVersion}
                                                answering={thread.loading}
                                                onLoadDetails={thread.loadMessageDetails}
                                                onDeleteCameraWords={thread.loading ? undefined : thread.deleteCameraWords}
                                            />
                                            </MessageBoundary>
                                        ))}
                                    </ChatThreadView>
                                    </JobRowContext.Provider>
                                    </ImportDesignContext.Provider>
                                    </OpenOnCanvasContext.Provider>

                                    <ChatComposer
                                        composer={composer}
                                        loading={thread.loading}
                                        onSend={sendFromComposer}
                                        onStop={stopFromComposer}
                                        steers={thread.steers}
                                        permissionMode={agent.permissionMode}
                                        fullAccessAllowed={agent.fullAccessAllowed}
                                        onTogglePermission={togglePermissionMode}
                                        places={activeSession?.writable_places}
                                        onEditPlaces={agent.fullAccessAllowed && sessions.activeId ? () => setPlacesOpen(true) : undefined}
                                        thinking={agent.thinking}
                                        contextUsage={thread.contextUsage}
                                        models={agent.models}
                                        activeModel={agent.activeModel}
                                        onSelectModel={agent.selectModel}
                                        notice={composerNotice.notice}
                                        voiceInput={agent.voiceInput}
                                        speechOutput={agent.speechOutput}
                                        cameraOffered={agent.cameraOffered}
                                        onNotice={composerNotice.show}
                                        voiceConversation={callConversation}
                                        dialogueOffered={dialogue.offered}
                                        suggestion={promptSuggestion.suggestion}
                                        onTakeSuggestion={takeSuggestion}
                                        autoFocus={autoFocus}
                                    />
                                </>
                            )}
                        </div>
                        {!isMobile && workspace}
                        {showBrowserPanel && !isMobile && !embedded && (
                            <BrowserPanel
                                screens={browserScreens}
                                selectedIndex={selectedBrowserStep}
                                onSelectIndex={setSelectedBrowserStep}
                                onClose={closeBrowserPanel}
                                loading={thread.loading}
                                liveSocketUrl={browserLiveUrl}
                                onGoLive={goLive ? () => goLive() : undefined}
                                liveStartUrl={browserStartUrl}
                                handoff={handoffShown}
                                onMark={markInComposer}
                                onShowStep={showBrowserStep}
                            />
                        )}
                        </div>
                        {ThumbnailSync && thumbnailIds.size > 0 && <HostPart><ThumbnailSync ids={thumbnailIds} /></HostPart>}
                        {placesOpen && sessions.activeId && (
                            <ChatPlacesDialog
                                places={activeSession?.writable_places ?? []}
                                onSave={(places) => sessions.setPlaces(sessions.activeId as string, places)}
                                onClose={() => setPlacesOpen(false)}
                            />
                        )}
                        {shareOpen && ShareDialog && sessions.activeId && (
                            <HostPart>
                                <ShareDialog sessionId={sessions.activeId} title={activeSessionTitle} onClose={() => setShareOpen(false)} />
                            </HostPart>
                        )}
                        {filePreview.isOpen && (
                            <HostPart>
                                <Layer onBack={filePreview.reset}>
                                    {(close) => (
                                        <>
                                            {filePreview.target && FilePreview && (
                                                <FilePreview
                                                    file={filePreview.target.file}
                                                    onClose={close}
                                                    onPrev={filePreview.hasPrev ? () => filePreview.move(-1) : undefined}
                                                    onNext={filePreview.hasNext ? () => filePreview.move(1) : undefined}
                                                    hasPrev={filePreview.hasPrev}
                                                    hasNext={filePreview.hasNext}
                                                />
                                            )}
                                            {filePreview.attachment && AttachmentPreview && (
                                                <AttachmentPreview
                                                    attachment={filePreview.attachment.attachment}
                                                    url={filePreview.attachment.url}
                                                    onClose={close}
                                                    onPrev={filePreview.hasPrev ? () => filePreview.move(-1) : undefined}
                                                    onNext={filePreview.hasNext ? () => filePreview.move(1) : undefined}
                                                    hasPrev={filePreview.hasPrev}
                                                    hasNext={filePreview.hasNext}
                                                    playback={filePreview.attachment.playback}
                                                />
                                            )}
                                            {filePreview.score && <ChatScoreDialog attachment={filePreview.score} onClose={close} />}
                                        </>
                                    )}
                                </Layer>
                            </HostPart>
                        )}
                    </div>
                    </OpenBrowserContext.Provider>
                    </ChatSessionIdContext.Provider>
                </InsideChatContext.Provider>
            </ChatLayerContext.Provider>
        </ChatThemeContext.Provider>
    );
};

export default ChatInterface;
