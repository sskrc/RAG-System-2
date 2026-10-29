import React, { useCallback, useState, useEffect, useRef } from 'react';
import { Folder, File as FileIcon, ChevronRight, ChevronDown, Loader2 } from 'lucide-react';
import { apiClient, errorMessage, isAbortLike, apiUrl, routes } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import NestedModalShell from './NestedModalShell';
import { useShowHidden } from '../../hooks/useShowHidden';
import type { Inode } from '../../types';
import styles from './PathPickerModal.module.css';

/** What the picker hands back: the inode, and its path from the root. */
export interface PickedPath {
    ino: number;
    path: string;
}

interface PathPickerModalProps {
    isOpen: boolean;
    onClose: () => void;
    /** What may be chosen: a folder (the root too), or a file (folders only open). */
    pick: 'folder' | 'file';
    icon?: React.ReactNode;
    title: React.ReactNode;
    submitLabel: React.ReactNode;
    onPick: (picked: PickedPath) => void;
}

const ROOT_INO = 1;
const CHILDREN_PAGE_SIZE = 5_000;

/**
 * The entries of `ino` (folders only, unless `withFiles`), folders first,
 * read page by page from the same children API the explorer lists with (the
 * X-Has-More / X-Next-Offset headers).
 *
 * The tree used to be built from GET /files, which returned the first 100
 * inodes of the whole store, files included: once there were more than 100,
 * newer folders — and everything under them — were not offered at all
 * (PA-41). Loading one level at a time, when it is opened, has no such limit.
 */
const fetchChildren = async (ino: number, withFiles: boolean, signal: AbortSignal): Promise<Inode[]> => {
    const entries: Inode[] = [];
    let offset = 0;
    for (;;) {
        const res = await apiClient.get<Inode[]>(apiUrl(routes.children, { ino }), {
            params: { offset, limit: CHILDREN_PAGE_SIZE },
            signal,
        });
        for (const child of res.data) {
            if (child.id !== ino && (withFiles || child.kind === 'Directory')) entries.push(child);
        }
        const next = Number(res.headers['x-next-offset']);
        if (String(res.headers['x-has-more']) !== 'true' || !Number.isFinite(next) || next <= offset) break;
        offset = next;
    }
    const folder = (inode: Inode) => (inode.kind === 'Directory' ? 0 : 1);
    return entries.sort((a, b) => folder(a) - folder(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
};

const childPath = (parent: string, name: string) => (parent === '/' ? `/${name}` : `${parent}/${name}`);

/**
 * A folder tree to choose a folder or a file from, a level read when it is
 * opened: the explorer's "move to" and the chat's questions that ask for a
 * place (`ask_user` with `pick`, chat-ask-user-2026-10-29.md).
 */
const PathPickerModal: React.FC<PathPickerModalProps> = ({ isOpen, onClose, pick, icon, title, submitLabel, onPick }) => {
    const { t } = useTranslation();
    const [showHidden] = useShowHidden();
    const withFiles = pick === 'file';
    // Loaded levels only: a folder missing from the map has not been opened yet.
    const [childrenByParent, setChildrenByParent] = useState<Map<number, Inode[]>>(() => new Map());
    const [loadingParents, setLoadingParents] = useState<Set<number>>(() => new Set());
    const [failedParents, setFailedParents] = useState<Map<number, string>>(() => new Map());
    const [expanded, setExpanded] = useState<Record<number, boolean>>({ [ROOT_INO]: true });
    const [selected, setSelected] = useState<(PickedPath & { folder: boolean }) | null>(null);
    // One controller for the levels opened by clicking, replaced after an
    // unmount (StrictMode runs the cleanup once in development).
    const expandControllerRef = useRef<AbortController | null>(null);

    useEffect(() => () => expandControllerRef.current?.abort(), []);

    const loadChildren = useCallback(async (ino: number, signal: AbortSignal) => {
        setLoadingParents(prev => new Set(prev).add(ino));
        setFailedParents(prev => {
            if (!prev.has(ino)) return prev;
            const next = new Map(prev);
            next.delete(ino);
            return next;
        });
        try {
            const children = await fetchChildren(ino, withFiles, signal);
            setChildrenByParent(prev => new Map(prev).set(ino, children));
        } catch (e) {
            if (isAbortLike(e)) return;
            console.error('Failed to fetch directories', e);
            setFailedParents(prev => new Map(prev).set(ino, errorMessage(e, t('common.error'))));
        } finally {
            if (!signal.aborted) {
                setLoadingParents(prev => {
                    const next = new Set(prev);
                    next.delete(ino);
                    return next;
                });
            }
        }
    }, [t, withFiles]);

    useEffect(() => {
        if (!isOpen) return;
        const controller = new AbortController();
        void loadChildren(ROOT_INO, controller.signal);
        return () => controller.abort();
    }, [isOpen, loadChildren]);

    const toggleDirectory = (ino: number, path: string) => {
        if (!withFiles) setSelected({ ino, path, folder: true });
        const opening = !expanded[ino];
        setExpanded(prev => ({ ...prev, [ino]: opening }));
        if (opening && !childrenByParent.has(ino) && !loadingParents.has(ino)) {
            if (!expandControllerRef.current || expandControllerRef.current.signal.aborted) {
                expandControllerRef.current = new AbortController();
            }
            void loadChildren(ino, expandControllerRef.current.signal);
        }
    };

    const visibleChildren = (ino: number) => {
        const children = childrenByParent.get(ino) || [];
        return showHidden ? children : children.filter(entry => !entry.name.startsWith('.'));
    };

    const statusRow = (key: string, level: number, text: string, isError = false) => (
        <div key={key} className={`${styles.statusRow} ${isError ? styles.statusRowError : styles.statusRowPending}`} style={{
            marginLeft: `${level * 12}px`,
        }}>
            {!isError && <Loader2 size={12} className="animate-spin" />}
            <span className="ui-text-ellipsis">{text}</span>
        </div>
    );

    const renderLevel = (parentIno: number, parentPath: string, level: number): React.ReactNode => {
        const failure = failedParents.get(parentIno);
        if (failure) return statusRow(`failed-${parentIno}`, level, failure, true);
        if (!childrenByParent.has(parentIno)) {
            return loadingParents.has(parentIno) ? statusRow(`loading-${parentIno}`, level, t('pathPicker.loading')) : null;
        }
        return renderTree(parentIno, parentPath, level);
    };

    const renderTree = (parentIno: number, parentPath: string, level: number) => visibleChildren(parentIno).map(entry => {
        const path = childPath(parentPath, entry.name);
        const isFolder = entry.kind === 'Directory';
        const isSelected = selected?.ino === entry.id;
        return (
            <div key={entry.id} style={{ marginLeft: `${level * 12}px` }}>
                {/* Choosing a folder also opens it, so the one button says both. */}
                <button
                    type="button"
                    className={`ui-plain-button ui-selectable-row${isSelected ? ' is-selected' : ''} ${styles.row} ${isSelected ? styles.rowSelected : styles.rowUnselected}`}
                    onClick={() => (isFolder ? toggleDirectory(entry.id, path) : setSelected({ ino: entry.id, path, folder: false }))}
                    aria-expanded={isFolder ? Boolean(expanded[entry.id]) : undefined}
                    aria-current={isSelected ? 'true' : undefined}
                >
                    {/* Unopened folders get a chevron: whether they have
                        entries is only known once they are read. */}
                    {isFolder && (!childrenByParent.has(entry.id) || visibleChildren(entry.id).length > 0) ? (
                        <span className={styles.chevron}>
                            {expanded[entry.id] ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </span>
                    ) : (
                        <span className={styles.chevronSpacer} />
                    )}
                    {isFolder
                        ? <Folder size={16} className={isSelected ? styles.iconSelected : styles.iconUnselected} />
                        : <FileIcon size={16} className={isSelected ? styles.iconSelected : styles.iconUnselected} />}
                    <span className={`ui-text-ellipsis ${styles.name} ${isSelected ? styles.nameSelected : styles.nameUnselected}`}>
                        {entry.name}
                    </span>
                </button>
                {isFolder && expanded[entry.id] && renderLevel(entry.id, path, level + 1)}
            </div>
        );
    });

    const rootSelected = selected?.ino === ROOT_INO;
    const ready = selected !== null && selected.folder === !withFiles;

    return (
        <NestedModalShell
            isOpen={isOpen}
            onClose={onClose}
            icon={icon}
            title={title}
        >
            <div className={styles.tree}>
                {!childrenByParent.has(ROOT_INO) && !failedParents.has(ROOT_INO) ? (
                    <div className={styles.loadingNote}>
                        {t('pathPicker.loading')}
                    </div>
                ) : (
                    <>
                        <button
                            type="button"
                            className={`ui-plain-button ui-selectable-row${rootSelected ? ' is-selected' : ''} ${styles.row} ${rootSelected ? styles.rowSelected : styles.rowUnselected}`}
                            onClick={() => {
                                if (!withFiles) setSelected({ ino: ROOT_INO, path: '/', folder: true });
                                setExpanded(prev => ({ ...prev, [ROOT_INO]: true }));
                            }}
                            aria-current={rootSelected ? 'true' : undefined}
                        >
                            <ChevronDown size={14} className={styles.rootChevron} />
                            <Folder size={16} className={rootSelected ? styles.iconSelected : styles.iconUnselected} />
                            <span className={styles.rootName}>{t('pathPicker.root')}</span>
                        </button>
                        {expanded[ROOT_INO] && renderLevel(ROOT_INO, '/', 1)}
                    </>
                )}
            </div>

            <div className={styles.footerActions}>
                <button
                    type="button"
                    onClick={onClose}
                    className="ui-secondary-action"
                >
                    {t('common.cancel')}
                </button>
                <button
                    type="button"
                    disabled={!ready}
                    onClick={() => selected && ready && onPick({ ino: selected.ino, path: selected.path })}
                    className="ui-primary-action"
                >
                    {submitLabel}
                </button>
            </div>
        </NestedModalShell>
    );
};

export default PathPickerModal;
