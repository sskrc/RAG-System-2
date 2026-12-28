/**
 * The conversation list beside the chat.
 *
 * A column on the desktop, a drawer below the compact breakpoint. Which of
 * the two is a question about width, so it is answered by `.sessions` and
 * one `@media` block in the module — never by a ternary on `isMobile`
 * (responsive-css-single-mechanism).
 */

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Brain, CalendarClock, Check, Files, MessageSquare, Pencil, Pin, PinOff, Plus, Search, Settings, Trash2, X } from 'lucide-react';
import ConfirmDialog from './ui/ConfirmDialog';
import { isImeComposing } from './ui/ime';
import { useIsMobile } from './ui/viewport';
import { useChatModalLayer } from './ui/modalLayer';
import ChatInstructionsDialog from './ChatInstructionsDialog';
import ChatMemoryDialog from './ChatMemoryDialog';
import ChatScheduleDialog from './ChatScheduleDialog';
import { useChatTransport } from './chatTransport';
import { useChatHost } from './chatHost';
import { useHostWords } from './hostWords';
import type { ChatSearchHit, ChatSessionSummary } from './chatSessionsApi';
import { controls } from './chatControls';
import styles from './ChatSessionList.module.css';
import { chatHover } from './chatHover';

/** How long typing has to pause before the search asks the server. */
const SEARCH_DEBOUNCE_MS = 250;

interface ChatSessionListProps {
    sessions: ChatSessionSummary[];
    activeId: string | null;
    /** Drawer state; ignored by the desktop column, which is shown unless `collapsed`. */
    open: boolean;
    /** A drawer at every width (the editor's chat panel), not only below the compact breakpoint. */
    alwaysDrawer?: boolean;
    /**
     * The desktop column is put away (a work area beside the conversation wants the room, until the header's toggle asks
     * it back: chat-sidebar-with-workspace-2026-12-11.md). Nothing below the compact breakpoint, where the list is a drawer.
     */
    collapsed?: boolean;
    onClose: () => void;
    onSelect: (id: string) => void;
    onNew: () => void;
    onRename: (id: string, title: string) => void;
    onTogglePin: (id: string, pinned: boolean) => void;
    /** Called once the user has confirmed in the dialog this list owns, or
        straight away on Shift+click. */
    onDelete: (id: string) => void;
}

const ChatSessionList: React.FC<ChatSessionListProps> = ({
    sessions,
    activeId,
    open,
    alwaysDrawer,
    collapsed = false,
    onClose,
    onSelect,
    onNew,
    onRename,
    onTogglePin,
    onDelete,
}) => {
    const { t } = useTranslation();
    const transport = useChatTransport();
    // Below COMPACT the list is a drawer over the thread (the module's
    // `.sessions`): a modal dialog while open, inert while closed, since
    // closed it is only moved off the screen. Above it, a column of the page.
    const isDrawerWidth = useIsMobile() || Boolean(alwaysDrawer);
    const drawerOpen = isDrawerWidth && open;
    const drawer = useChatModalLayer<HTMLElement>(onClose);
    useEffect(() => {
        if (open && !isDrawerWidth) onClose();
    }, [isDrawerWidth, open, onClose]);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [draftTitle, setDraftTitle] = useState('');
    const renameInputRef = useRef<HTMLInputElement | null>(null);
    const [pendingDelete, setPendingDelete] = useState<ChatSessionSummary | null>(null);
    const [instructionsOpen, setInstructionsOpen] = useState(false);
    const [memoryOpen, setMemoryOpen] = useState(false);
    const hasMemory = Boolean(transport.memories);
    const [schedulesOpen, setSchedulesOpen] = useState(false);
    const hasSchedules = Boolean(transport.schedules);
    const { showFiles } = useChatHost();
    const say = useHostWords();
    // What is in the box, and what was last settled on: a Japanese word is
    // still being composed while the box already holds its kana, and asking
    // the server about half a word is noise.
    const [searchText, setSearchText] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const composingRef = useRef(false);
    const [searchResult, setSearchResult] = useState<{ query: string; hits: ChatSearchHit[]; failed?: boolean } | null>(null);
    const [searchTry, setSearchTry] = useState(0);

    useEffect(() => {
        const query = searchQuery.trim();
        if (!query) return undefined;
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            transport.searchSessions(query, controller.signal)
                .then((hits) => setSearchResult({ query, hits }))
                .catch(() => {
                    if (!controller.signal.aborted) setSearchResult({ query, hits: [], failed: true });
                });
        }, SEARCH_DEBOUNCE_MS);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [searchQuery, searchTry, transport]);

    const searching = searchQuery.trim().length > 0;
    // Only the answer to what is in the box now; an older one is not shown.
    const answer = searching && searchResult?.query === searchQuery.trim() ? searchResult : null;
    const hits = answer?.hits ?? null;

    useEffect(() => {
        if (renamingId) renameInputRef.current?.focus();
    }, [renamingId]);

    const beginRename = (session: ChatSessionSummary) => {
        setRenamingId(session.id);
        setDraftTitle(session.title);
    };

    const commitRename = () => {
        if (!renamingId) return;
        const title = draftTitle.trim();
        if (title) onRename(renamingId, title);
        setRenamingId(null);
    };

    return (
        <>
            {/* Only ever visible under the drawer; the desktop column has no
                scrim because it takes no space from the thread. */}
            <div
                className={`${styles.scrim}${open ? ` ${styles.scrimOpen}` : ''}${alwaysDrawer ? ` ${styles.scrimEmbedded}` : ''}`}
                onClick={onClose}
                aria-hidden="true"
                data-chat-backdrop=""
            />
            <aside
                ref={drawerOpen ? drawer.layerRef : undefined}
                onKeyDown={drawerOpen ? drawer.onKeyDown : undefined}
                role={drawerOpen ? 'dialog' : undefined}
                aria-modal={drawerOpen ? true : undefined}
                className={`${styles.sessions} ${controls.glass}${open ? ` ${styles.sessionsOpen}` : ''}${alwaysDrawer ? ` ${styles.sessionsEmbedded}` : ''}${collapsed ? ` ${styles.sessionsCollapsed}` : ''}`}
                aria-label={t('chat.sessions.title')}
                inert={isDrawerWidth && !open}
            >
                <div className={styles.sessionsHeader}>
                    <button type="button" className={`${styles.newButton} ${chatHover.newSession}`} onClick={onNew}>
                        <Plus size={16} />
                        <span>{t('chat.sessions.new')}</span>
                    </button>
                    <button
                        type="button"
                        className={`${controls.iconButton} ${styles.close}${alwaysDrawer ? ` ${styles.closeEmbedded}` : ''}`}
                        onClick={onClose}
                        aria-label={t('chat.ui.common.close')}
                    >
                        <X size={18} />
                    </button>
                </div>

                <label className={styles.sessionsSearch}>
                    <Search size={14} aria-hidden="true" className={styles.searchIcon} />
                    <input
                        type="search"
                        className={`${controls.glassInput} ${styles.searchInput}`}
                        value={searchText}
                        placeholder={t('chat.sessions.searchPlaceholder')}
                        aria-label={t('chat.sessions.search')}
                        onChange={(event) => {
                            setSearchText(event.target.value);
                            if (!composingRef.current) setSearchQuery(event.target.value);
                        }}
                        onCompositionStart={() => {
                            composingRef.current = true;
                        }}
                        onCompositionEnd={(event) => {
                            composingRef.current = false;
                            setSearchQuery(event.currentTarget.value);
                        }}
                        onKeyDown={(event) => {
                            // The Escape that ends an input method's composition is the composition's, not the search's.
                            if (event.key === 'Escape' && searchText && !isImeComposing(event)) {
                                event.stopPropagation();
                                setSearchText('');
                                setSearchQuery('');
                            }
                        }}
                    />
                </label>

                {searching ? (
                    <ul className={styles.list} aria-busy={hits === null}>
                        {answer?.failed && (
                            <li className={styles.empty} role="alert">
                                {t('chat.sessions.searchFailed')}
                                <button
                                    type="button"
                                    className={`${controls.plainButton} ${styles.searchRetry}`}
                                    onClick={() => {
                                        setSearchResult(null);
                                        setSearchTry((count) => count + 1);
                                    }}
                                >
                                    {t('chat.sessions.searchRetry')}
                                </button>
                            </li>
                        )}
                        {hits !== null && hits.length === 0 && !answer?.failed && (
                            <li className={styles.empty}>{t('chat.sessions.noMatches')}</li>
                        )}
                        {(hits ?? []).map((hit) => (
                            <li
                                key={hit.session_id}
                                className={hit.session_id === activeId ? `${styles.row} ${styles.rowActive} ${chatHover.sessionRow}` : `${styles.row} ${chatHover.sessionRow}`}
                            >
                                <button
                                    type="button"
                                    className={styles.rowOpen}
                                    onClick={() => onSelect(hit.session_id)}
                                    title={hit.title.trim() || t('chat.sessions.untitled')}
                                >
                                    <Search size={14} className={styles.rowIcon} />
                                    <span className={styles.rowText}>
                                        <span className={`${styles.rowTitle} ${controls.ellipsis}`}>
                                            {hit.title.trim() || t('chat.sessions.untitled')}
                                        </span>
                                        <span className={styles.sessionSnippet}>{hit.snippet}</span>
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : (
                <ul className={styles.list}>
                    {sessions.length === 0 && (
                        <li className={styles.empty}>{t('chat.sessions.empty')}</li>
                    )}
                    {sessions.map((session) => {
                        const isActive = session.id === activeId;
                        const title = session.title.trim() || t('chat.sessions.untitled');
                        return (
                            <li
                                key={session.id}
                                className={isActive ? `${styles.row} ${styles.rowActive} ${chatHover.sessionRow}` : `${styles.row} ${chatHover.sessionRow}`}
                            >
                                {renamingId === session.id ? (
                                    <form
                                        className={styles.sessionRename}
                                        onSubmit={(event) => {
                                            event.preventDefault();
                                            commitRename();
                                        }}
                                    >
                                        <input
                                            ref={renameInputRef}
                                            className={controls.glassInput}
                                            value={draftTitle}
                                            maxLength={200}
                                            onChange={(event) => setDraftTitle(event.target.value)}
                                            onBlur={commitRename}
                                            onKeyDown={(event) => {
                                                // Taken back here, as the search's is: the drawer is closed by the Escape after it.
                                                if (event.key === 'Escape' && !isImeComposing(event)) {
                                                    event.stopPropagation();
                                                    setRenamingId(null);
                                                }
                                            }}
                                        />
                                        <button
                                            type="submit"
                                            className={controls.iconButton}
                                            aria-label={t('chat.ui.common.save')}
                                        >
                                            <Check size={16} />
                                        </button>
                                    </form>
                                ) : (
                                    <>
                                        <button
                                            type="button"
                                            className={styles.rowOpen}
                                            onClick={() => onSelect(session.id)}
                                            title={title}
                                        >
                                            <MessageSquare size={14} className={styles.rowIcon} />
                                            <span className={styles.rowText}>
                                                <span className={`${styles.rowTitle} ${controls.ellipsis}`}>
                                                    {title}
                                                    {session.unread && !isActive && <span className={styles.unreadDot} role="img" aria-label={t('chat.sessions.unread')} />}
                                                </span>
                                                {session.preview && (
                                                    <span className={`${styles.rowPreview} ${controls.ellipsis}`}>
                                                        {session.preview}
                                                    </span>
                                                )}
                                            </span>
                                        </button>
                                        <span className={styles.rowActions}>
                                            <button
                                                type="button"
                                                className={session.pinned ? `${controls.iconButton} ${controls.iconButtonOn}` : controls.iconButton}
                                                onClick={() => onTogglePin(session.id, !session.pinned)}
                                                aria-label={session.pinned
                                                    ? t('chat.sessions.unpin')
                                                    : t('chat.sessions.pin')}
                                                title={session.pinned
                                                    ? t('chat.sessions.unpin')
                                                    : t('chat.sessions.pin')}
                                            >
                                                {session.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                                            </button>
                                            <button
                                                type="button"
                                                className={controls.iconButton}
                                                onClick={() => beginRename(session)}
                                                aria-label={t('chat.sessions.rename')}
                                                title={t('chat.sessions.rename')}
                                            >
                                                <Pencil size={14} />
                                            </button>
                                            <button
                                                type="button"
                                                className={`${controls.iconButton} ${controls.iconButtonDanger}`}
                                                // Shift skips the dialog, as Shift+Delete does in a file manager.
                                                onClick={(event) => {
                                                    if (event.shiftKey) onDelete(session.id);
                                                    else setPendingDelete(session);
                                                }}
                                                aria-label={t('chat.sessions.delete')}
                                                title={t('chat.sessions.deleteHint')}
                                            >
                                                <Trash2 size={14} />
                                            </button>
                                        </span>
                                    </>
                                )}
                            </li>
                        );
                    })}
                </ul>
                )}

                {/* The user's own settings for every conversation, at the foot of the list. */}
                <div className={styles.footer}>
                    {showFiles && (
                        <button type="button" className={`${controls.plainButton} ${styles.settingsButton}`} onClick={showFiles}>
                            <Files size={16} aria-hidden="true" />
                            <span>{t('chat.files.open')}</span>
                        </button>
                    )}
                    <button type="button" className={`${controls.plainButton} ${styles.settingsButton}`} onClick={() => setInstructionsOpen(true)}>
                        <Settings size={16} aria-hidden="true" />
                        <span>{t('chat.instructions.open')}</span>
                    </button>
                    {hasSchedules && (
                        <button type="button" className={`${controls.plainButton} ${styles.settingsButton}`} onClick={() => setSchedulesOpen(true)}>
                            <CalendarClock size={16} aria-hidden="true" />
                            <span>{t('chat.schedules.open')}</span>
                        </button>
                    )}
                    {hasMemory && (
                        <button type="button" className={`${controls.plainButton} ${styles.settingsButton}`} onClick={() => setMemoryOpen(true)}>
                            <Brain size={16} aria-hidden="true" />
                            <span>{t('chat.memory.open')}</span>
                        </button>
                    )}
                </div>
            </aside>
            {instructionsOpen && <ChatInstructionsDialog onClose={() => setInstructionsOpen(false)} />}
            {memoryOpen && <ChatMemoryDialog onClose={() => setMemoryOpen(false)} />}
            {schedulesOpen && (
                <ChatScheduleDialog
                    onClose={() => setSchedulesOpen(false)}
                    onOpenConversation={(id) => {
                        setSchedulesOpen(false);
                        onSelect(id);
                    }}
                />
            )}
            <ConfirmDialog
                isOpen={pendingDelete !== null}
                onClose={() => setPendingDelete(null)}
                onConfirm={() => {
                    if (pendingDelete) onDelete(pendingDelete.id);
                    setPendingDelete(null);
                }}
                icon={<Trash2 size={24} />}
                title={t('chat.sessions.delete')}
                confirmLabel={t('chat.ui.common.delete')}
                cancelLabel={t('chat.ui.common.cancel')}
                message={
                    <>
                        <strong>
                            {pendingDelete?.title.trim() || t('chat.sessions.untitled')}
                        </strong>
                        <br />
                        {t('chat.sessions.deleteConfirm')}
                        <br />
                        {/* The files are nowhere else: said before they go (feature-gaps-2026-12-28.md). */}
                        {say('sessionDeleteFiles', 'chat.sessions.deleteFiles')}
                    </>
                }
            />
        </>
    );
};

export default ChatSessionList;
