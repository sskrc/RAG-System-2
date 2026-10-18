import React, { useCallback, useState, useEffect, useRef } from 'react';
import { Folder, ChevronRight, ChevronDown, Move, Loader2 } from 'lucide-react';
import { apiClient, errorMessage, isAbortLike, apiUrl, routes } from '../../../lib/api';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../../common/NestedModalShell';
import { useShowHidden } from '../../../hooks/useShowHidden';
import type { Inode } from '../../../types';
import styles from './MoveToModal.module.css';

interface MoveToModalProps {
    isOpen: boolean;
    onClose: () => void;
    onMove: (destIno: number) => void;
}

const ROOT_INO = 1;
const CHILDREN_PAGE_SIZE = 5_000;

/**
 * The subdirectories of `ino`, read page by page from the same children API
 * the explorer lists with (the X-Has-More / X-Next-Offset headers).
 *
 * The tree used to be built from GET /files, which returned the first 100
 * inodes of the whole store, files included: once there were more than 100,
 * newer folders — and everything under them — were not offered at all
 * (PA-41). Loading one level at a time, when it is opened, has no such limit.
 */
const fetchChildDirectories = async (ino: number, signal: AbortSignal): Promise<Inode[]> => {
    const directories: Inode[] = [];
    let offset = 0;
    for (;;) {
        const res = await apiClient.get<Inode[]>(apiUrl(routes.children, { ino }), {
            params: { offset, limit: CHILDREN_PAGE_SIZE },
            signal,
        });
        for (const child of res.data) {
            if (child.kind === 'Directory' && child.id !== ino) directories.push(child);
        }
        const next = Number(res.headers['x-next-offset']);
        if (String(res.headers['x-has-more']) !== 'true' || !Number.isFinite(next) || next <= offset) break;
        offset = next;
    }
    return directories.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
};

export const MoveToModal: React.FC<MoveToModalProps> = ({ isOpen, onClose, onMove }) => {
    const { t } = useTranslation();
    const [showHidden] = useShowHidden();
    // Loaded levels only: a folder missing from the map has not been opened yet.
    const [childrenByParent, setChildrenByParent] = useState<Map<number, Inode[]>>(() => new Map());
    const [loadingParents, setLoadingParents] = useState<Set<number>>(() => new Set());
    const [failedParents, setFailedParents] = useState<Map<number, string>>(() => new Map());
    const [expanded, setExpanded] = useState<Record<number, boolean>>({ [ROOT_INO]: true });
    const [selectedIno, setSelectedIno] = useState<number | null>(null);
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
            const directories = await fetchChildDirectories(ino, signal);
            setChildrenByParent(prev => new Map(prev).set(ino, directories));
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
    }, [t]);

    useEffect(() => {
        if (!isOpen) return;
        const controller = new AbortController();
        void loadChildren(ROOT_INO, controller.signal);
        return () => controller.abort();
    }, [isOpen, loadChildren]);

    const toggleDirectory = (ino: number) => {
        setSelectedIno(ino);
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
        return showHidden ? children : children.filter(dir => !dir.name.startsWith('.'));
    };

    const statusRow = (key: string, level: number, text: string, isError = false) => (
        <div key={key} className={`${styles.statusRow} ${isError ? styles.statusRowError : styles.statusRowPending}`} style={{
            marginLeft: `${level * 12}px`,
        }}>
            {!isError && <Loader2 size={12} className="animate-spin" />}
            <span className="ui-text-ellipsis">{text}</span>
        </div>
    );

    const renderLevel = (parentIno: number, level: number): React.ReactNode => {
        const failure = failedParents.get(parentIno);
        if (failure) return statusRow(`failed-${parentIno}`, level, failure, true);
        if (!childrenByParent.has(parentIno)) {
            return loadingParents.has(parentIno) ? statusRow(`loading-${parentIno}`, level, t('moveModal.loading')) : null;
        }
        return renderTree(parentIno, level);
    };

    const renderTree = (parentIno: number, level: number = 0) => {
        const children = visibleChildren(parentIno);

        return children.map(dir => (
            <div key={dir.id} style={{ marginLeft: `${level * 12}px` }}>
                {/* Choosing a folder also opens it, so the one button says both. */}
                <button
                    type="button"
                    className={`ui-plain-button ui-selectable-row${selectedIno === dir.id ? ' is-selected' : ''} ${styles.folderRow} ${(selectedIno === dir.id) ? styles.folderRowSelected : styles.folderRowUnselected}`}
                    onClick={() => toggleDirectory(dir.id)}
                    aria-expanded={Boolean(expanded[dir.id])}
                    aria-current={selectedIno === dir.id ? 'true' : undefined}
                >
                    {/* Unopened folders get a chevron: whether they have
                        subfolders is only known once they are read. */}
                    {!childrenByParent.has(dir.id) || visibleChildren(dir.id).length > 0 ? (
                        <span className={styles.chevron}>
                            {expanded[dir.id] ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </span>
                    ) : (
                        <span className={styles.chevronSpacer} />
                    )}
                    <Folder size={16} className={`${(selectedIno === dir.id) ? styles.folderIconSelected : styles.folderIconUnselected}`} />
                    <span className={`ui-text-ellipsis ${styles.folderName} ${(selectedIno === dir.id) ? styles.folderNameSelected : styles.folderNameUnselected}`}>
                        {dir.name}
                    </span>
                </button>
                {expanded[dir.id] && renderLevel(dir.id, level + 1)}
            </div>
        ));
    };

    return (
        <NestedModalShell
            isOpen={isOpen}
            onClose={onClose}
            icon={<Move size={20} />}
            title={t('moveModal.title')}
        >
            <div
                className={styles.folderTree}
            >
                {!childrenByParent.has(ROOT_INO) && !failedParents.has(ROOT_INO) ? (
                    <div className={styles.loadingNote}>
                        {t('moveModal.loading')}
                    </div>
                ) : (
                    <>
                        <button
                            type="button"
                            className={`ui-plain-button ui-selectable-row${selectedIno === 1 ? ' is-selected' : ''} ${styles.folderRow} ${(selectedIno === 1) ? styles.folderRowSelected : styles.folderRowUnselected}`}
                            onClick={() => {
                                setSelectedIno(ROOT_INO);
                                setExpanded(prev => ({ ...prev, [ROOT_INO]: true }));
                            }}
                            aria-current={selectedIno === 1 ? 'true' : undefined}
                        >
                            <ChevronDown size={14} className={styles.rootChevron} />
                            <Folder size={16} className={`${(selectedIno === 1) ? styles.folderIconSelected : styles.folderIconUnselected}`} />
                            <span className={styles.rootName}>{t('moveModal.root')}</span>
                        </button>
                        {expanded[ROOT_INO] && renderLevel(ROOT_INO, 1)}
                    </>
                )}
            </div>

            <div className={styles.footerActions}>
                <button
                    onClick={onClose}
                    className="ui-secondary-action"

                >
                    {t('common.cancel')}
                </button>
                <button
                    disabled={selectedIno === null}
                    onClick={() => selectedIno !== null && onMove(selectedIno)}
                    className="ui-primary-action"

                >
                    {t('moveModal.submit')}
                </button>
            </div>
        </NestedModalShell>
    );
};
