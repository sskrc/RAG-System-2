import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FolderInput, List, LayoutGrid, MessageSquare, X } from 'lucide-react';
import ExplorerToolbar from '../FileExplorer/Components/ExplorerToolbar';
import ExplorerSearchRow from '../FileExplorer/Components/ExplorerSearchRow';
import { FileList } from '../FileExplorer/Components/FileList';
import { FileGrid } from '../FileExplorer/Components/FileGrid';
import LazyPreviewOverlay from '../FileExplorer/LazyPreviewOverlay';
import { sortExplorerFiles, type ExplorerSort } from '../FileExplorer/utils/useExplorerView';
import { officeUrlOf } from '../RagSystemChat/attachmentOffice';
import PathPickerModal from '../common/PathPickerModal';
import { useIsMobile } from '../../hooks/useIsMobile';
import { BREAKPOINT } from '../../theme/breakpoints';
import { setQuery, useLocationValue } from '../../router';
import { watchUserNews } from '../../lib/userNews';
import { errorMessage } from '../../lib/api';
import type { Inode } from '../../types';
import { chatFileInode, chatFileUrl, fetchChatFiles, MAX_LISTED_FILES, saveChatFile, type ChatFileOrigin, type ChatFileRow } from './chatFilesApi';
import styles from './ChatFilesView.module.css';

/*
 * The files of the user's AI conversations, alone (chat-files-view-2026-12-15.md):
 * what they attached and what was made, apart or together, newest first or
 * by any column, from every conversation or one. Drawn by the explorer's
 * pieces (its toolbar, list, grid and viewer), as the share page draws its
 * items. Nothing here deletes: a file taken out of a conversation would
 * change its messages under the model.
 */

/** The conversation's changes that bring or take away files (chat-live-sync-2026-12-15.md). */
const FILE_CHANGES = new Set(['messages', 'turn_ended', 'deleted']);
/** A turn's files come with a burst of changes: read again once they stop. */
const RELOAD_SETTLE_MS = 600;

type Layout = 'list' | 'grid';

/** What the address keeps: whose files, which conversation, list or grid. */
const readAddress = (url: URL) => ({
    origin: (['uploaded', 'generated'].includes(url.searchParams.get('from') ?? '') ? url.searchParams.get('from') : null) as ChatFileOrigin | null,
    session: url.searchParams.get('chat') || null,
    layout: (url.searchParams.get('as') === 'grid' ? 'grid' : 'list') as Layout,
});

interface ChatFilesViewProps {
    onMenuClick?: () => void;
    /** Back to the conversations. */
    onClose: () => void;
    /** Open the conversation a file came from. */
    onOpenSession: (sessionId: string) => void;
}

const ChatFilesView: React.FC<ChatFilesViewProps> = ({ onMenuClick, onClose, onOpenSession }) => {
    const { t } = useTranslation();
    const isMobile = useIsMobile(BREAKPOINT.WIDE);
    const search = useLocationValue((url) => url.search);
    const address = useMemo(() => readAddress(new URL(`http://x/${search}`)), [search]);
    const [rows, setRows] = useState<ChatFileRow[] | null>(null);
    const [more, setMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [nameFilter, setNameFilter] = useState('');
    const deferredFilter = useDeferredValue(nameFilter);
    const [sort, setSort] = useState<ExplorerSort>({ key: 'mtime', direction: 'desc' });
    const [selectedId, setSelectedId] = useState<number | null>(null);
    const [openId, setOpenId] = useState<number | null>(null);
    const [savingId, setSavingId] = useState<number | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const searchInputRef = useRef<HTMLInputElement | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);

    const load = useCallback((signal?: AbortSignal) => {
        fetchChatFiles(signal).then(({ files, more: hasMore }) => {
            setRows(files);
            setMore(hasMore);
            setError(null);
        }, (failure: unknown) => {
            if (signal?.aborted) return;
            setError(errorMessage(failure, t('chatFiles.loadFailed')));
        });
    }, [t]);

    useEffect(() => {
        const controller = new AbortController();
        load(controller.signal);
        // Another screen's conversation made, sent or deleted a file: read the list again, quietly.
        let timer: number | undefined;
        const later = () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(() => load(), RELOAD_SETTLE_MS);
        };
        const stop = watchUserNews({
            onItem: (item) => {
                if (item.type === 'chat' && FILE_CHANGES.has(item.change)) later();
            },
            onResync: later,
        });
        return () => {
            controller.abort();
            window.clearTimeout(timer);
            stop();
        };
    }, [load]);

    // Every row has its Inode once; the list and the grid draw those.
    const inodes = useMemo(() => (rows ?? []).map((row, index) => ({ row, inode: chatFileInode(row, index) })), [rows]);
    const rowOf = useMemo(() => new Map(inodes.map(({ row, inode }) => [inode.id, row])), [inodes]);
    const sessions = useMemo(() => {
        const titles = new Map<string, string>();
        for (const row of rows ?? []) if (!titles.has(row.session_id)) titles.set(row.session_id, row.session_title);
        return [...titles.entries()];
    }, [rows]);
    const shown = useMemo(() => {
        const wanted = inodes
            .filter(({ row }) => (!address.origin || row.origin === address.origin) && (!address.session || row.session_id === address.session))
            .map(({ inode }) => inode);
        return sortExplorerFiles(wanted, { search: deferredFilter, sort, showHidden: true });
    }, [inodes, address.origin, address.session, deferredFilter, sort]);

    const selected = selectedId !== null ? rowOf.get(selectedId) ?? null : null;
    const selectedInodes = useMemo(() => shown.filter((inode) => inode.id === selectedId), [shown, selectedId]);
    const openIndex = openId !== null ? shown.findIndex((inode) => inode.id === openId) : -1;
    const opened = openIndex >= 0 ? rowOf.get(shown[openIndex].id) ?? null : null;

    const sortBy = (key: string) => setSort((current) => ({ key, direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc' }));
    const select = (_event: React.MouseEvent, file: Inode) => setSelectedId(file.id);
    const open = (file: Inode) => {
        setSelectedId(file.id);
        setOpenId(file.id);
    };
    const save = async (row: ChatFileRow, place: string, id: number) => {
        setSavingId(null);
        try {
            const path = await saveChatFile(row, place);
            setNotice(t('chatFiles.saved', { path }));
        } catch (failure) {
            setNotice(errorMessage(failure, t('chatFiles.saveFailed')));
        }
        setSelectedId(id);
    };

    const origins: Array<{ value: ChatFileOrigin | null; label: string }> = [
        { value: null, label: t('chatFiles.origin.all') },
        { value: 'uploaded', label: t('chatFiles.origin.uploaded') },
        { value: 'generated', label: t('chatFiles.origin.generated') },
    ];
    const layoutButtons: Array<{ value: Layout; label: string; icon: React.ReactNode }> = [
        { value: 'list', label: t('explorer.listView'), icon: <List size={16} aria-hidden="true" /> },
        { value: 'grid', label: t('explorer.gridView'), icon: <LayoutGrid size={16} aria-hidden="true" /> },
    ];
    const sessionTitle = (title: string) => title.trim() || t('chatFiles.untitled');

    return (
        <div className={`animate-fade flex flex-col h-full ${styles.page}`}>
            <ExplorerToolbar
                onMenuClick={onMenuClick}
                onBack={onClose}
                canBack
                pathStack={[]}
                onNavigate={() => {}}
                search={nameFilter}
                onSearchChange={setNameFilter}
                searchInputRef={searchInputRef}
                viewMode={address.layout}
                onViewModeChange={(layout) => setQuery({ as: layout === 'grid' ? 'grid' : null })}
                isMobile={isMobile}
                title={t('chatFiles.title')}
            />
            <div className={styles.bar}>
                <div role="group" aria-label={t('chatFiles.origin.label')} className={`glass ${styles.segments}`}>
                    {origins.map(({ value, label }) => (
                        <button
                            key={label}
                            type="button"
                            aria-pressed={address.origin === value}
                            className={`${styles.segment} ${address.origin === value ? styles.segmentActive : styles.segmentIdle}`}
                            onClick={() => setQuery({ from: value })}
                        >
                            {label}
                        </button>
                    ))}
                </div>
                <select
                    className={`glass-input ${styles.sessionSelect}`}
                    aria-label={t('chatFiles.session.label')}
                    value={address.session ?? ''}
                    onChange={(event) => setQuery({ chat: event.target.value || null })}
                >
                    <option value="">{t('chatFiles.session.all')}</option>
                    {sessions.map(([id, title]) => <option key={id} value={id}>{sessionTitle(title)}</option>)}
                </select>
                <div role="group" aria-label={t('chatFiles.order.label')} className={`glass ${styles.segments}`}>
                    {(['desc', 'asc'] as const).map((direction) => (
                        <button
                            key={direction}
                            type="button"
                            aria-pressed={sort.key === 'mtime' && sort.direction === direction}
                            className={`${styles.segment} ${sort.key === 'mtime' && sort.direction === direction ? styles.segmentActive : styles.segmentIdle}`}
                            onClick={() => setSort({ key: 'mtime', direction })}
                        >
                            {t(direction === 'desc' ? 'chatFiles.order.newest' : 'chatFiles.order.oldest')}
                        </button>
                    ))}
                </div>
                {isMobile && (
                    <div role="group" aria-label={t('explorer.viewMode')} className={`glass ${styles.segments}`}>
                        {layoutButtons.map(({ value, label, icon }) => (
                            <button
                                key={value}
                                type="button"
                                aria-pressed={address.layout === value}
                                aria-label={label}
                                title={label}
                                className={`${styles.segment} ${address.layout === value ? styles.segmentActive : styles.segmentIdle}`}
                                onClick={() => setQuery({ as: value === 'grid' ? 'grid' : null })}
                            >
                                {icon}
                            </button>
                        ))}
                    </div>
                )}
                {selected && (
                    <div className={styles.actions}>
                        <span className={`ui-text-ellipsis ${styles.selectedFrom}`} title={sessionTitle(selected.session_title)}>
                            {t(selected.origin === 'uploaded' ? 'chatFiles.origin.uploadedTo' : 'chatFiles.origin.generatedIn', { title: sessionTitle(selected.session_title) })}
                        </span>
                        <button type="button" className={`glass ${styles.action}`} onClick={() => onOpenSession(selected.session_id)}>
                            <MessageSquare size={16} aria-hidden="true" />
                            <span>{t('chatFiles.openSession')}</span>
                        </button>
                        <a className={`glass ${styles.action}`} href={chatFileUrl(selected)} download={selected.name}>
                            <Download size={16} aria-hidden="true" />
                            <span>{t('chatFiles.download')}</span>
                        </a>
                        <button type="button" className={`glass ${styles.action}`} onClick={() => setSavingId(selectedId)}>
                            <FolderInput size={16} aria-hidden="true" />
                            <span>{t('chatFiles.saveToFolder')}</span>
                        </button>
                    </div>
                )}
            </div>
            {rows !== null && rows.length > 0 && (
                // Nothing here deletes, but deleting a conversation does (feature-gaps-2026-12-28.md).
                <p className={styles.hint}>{t('chatFiles.withConversation')}</p>
            )}
            {notice && (
                <div role="status" className={styles.notice}>
                    <span>{notice}</span>
                    <button type="button" className={`ui-plain-button ${styles.noticeClose}`} aria-label={t('common.close')} title={t('common.close')} onClick={() => setNotice(null)}>
                        <X size={14} aria-hidden="true" />
                    </button>
                </div>
            )}
            {isMobile && (
                <ExplorerSearchRow search={nameFilter} onSearchChange={setNameFilter} searchInputRef={searchInputRef} sort={sort} onSort={sortBy} />
            )}
            <div className={styles.pane}>
                <div ref={scrollRef} className={styles.scroll}>
                    {error ? (
                        <div role="alert" className={styles.message}>{error}</div>
                    ) : rows !== null && shown.length === 0 ? (
                        <div className={styles.message}>{t(rows.length === 0 ? 'chatFiles.empty' : 'chatFiles.noMatches')}</div>
                    ) : address.layout === 'list' ? (
                        <FileList
                            files={shown}
                            selectedFiles={selectedInodes}
                            focusedFileId={selectedId}
                            sortConfig={sort}
                            onSort={sortBy}
                            onFileClick={select}
                            onFileDoubleClick={open}
                            onFileFocus={(file) => setSelectedId(file.id)}
                            loading={rows === null}
                            isMobile={isMobile}
                            optionIdPrefix="chat-file"
                        />
                    ) : (
                        <FileGrid
                            files={shown}
                            selectedFiles={selectedInodes}
                            focusedFileId={selectedId}
                            loading={rows === null}
                            onFileClick={select}
                            onFileDoubleClick={open}
                            onFileFocus={(file) => setSelectedId(file.id)}
                            isMobile={isMobile}
                            scrollContainerRef={scrollRef}
                            optionIdPrefix="chat-file"
                        />
                    )}
                    {more && <div className={styles.message}>{t('chatFiles.more', { count: MAX_LISTED_FILES })}</div>}
                </div>
            </div>
            {opened && (
                <LazyPreviewOverlay
                    key={opened.id}
                    filename={opened.name}
                    detachedFile={{ id: opened.id, url: chatFileUrl(opened), size: opened.size, mime: opened.mime || undefined, office: officeUrlOf(chatFileUrl(opened)) }}
                    onClose={() => setOpenId(null)}
                    hasPrev={openIndex > 0}
                    hasNext={openIndex < shown.length - 1}
                    onPrev={() => openIndex > 0 && open(shown[openIndex - 1])}
                    onNext={() => openIndex < shown.length - 1 && open(shown[openIndex + 1])}
                />
            )}
            {savingId !== null && rowOf.get(savingId) && (
                <PathPickerModal
                    isOpen
                    pick="folder"
                    icon={<FolderInput size={18} aria-hidden="true" />}
                    title={t('chatFiles.saveTitle', { name: rowOf.get(savingId)!.name })}
                    submitLabel={t('chatFiles.saveHere')}
                    onClose={() => setSavingId(null)}
                    onPick={(picked) => void save(rowOf.get(savingId)!, picked.path, savingId)}
                />
            )}
        </div>
    );
};

export default ChatFilesView;
