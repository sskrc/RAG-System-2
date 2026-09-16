import React, { useCallback, useState, useEffect } from 'react';
import { Folder, ChevronRight, ChevronDown, Move } from 'lucide-react';
import { api, apiClient } from '../../../lib/api';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../../common/NestedModalShell';
import type { Inode } from '../../../types';

interface MoveToModalProps {
    isOpen: boolean;
    onClose: () => void;
    onMove: (destIno: number) => void;
}

export const MoveToModal: React.FC<MoveToModalProps> = ({ isOpen, onClose, onMove }) => {
    const { t } = useTranslation();
    const [directories, setDirectories] = useState<Inode[]>([]);
    const [expanded, setExpanded] = useState<Record<number, boolean>>({ 1: true });
    const [selectedIno, setSelectedIno] = useState<number | null>(null);
    const [loading, setLoading] = useState(false);

    const fetchDirectories = useCallback(async () => {
        setLoading(true);
        try {
            const res = await apiClient.get(api.fs('files'));
            const dirs = res.data.filter((f: Inode) => f.kind === 'Directory');
            setDirectories(dirs);
        } catch (e) {
            console.error('Failed to fetch directories', e);
        }
        setLoading(false);
    }, []);

    useEffect(() => {
        if (isOpen) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-open: fetchDirectories flips loading=true as it fires the request (the rule reports the callee's setState here, and it also counts the post-await ones because the callee is async)
            fetchDirectories();
        }
    }, [fetchDirectories, isOpen]);

    const directoriesByParent = React.useMemo(() => {
        const map = new Map<number, Inode[]>();
        directories.forEach(d => {
            if (d.parent_id !== undefined && d.id !== d.parent_id) {
                const children = map.get(d.parent_id) || [];
                children.push(d);
                map.set(d.parent_id, children);
            }
        });
        return map;
    }, [directories]);

    const renderTree = (parentIno: number, level: number = 0) => {
        const children = directoriesByParent.get(parentIno) || [];

        return children.map(dir => (
            <div key={dir.id} style={{ marginLeft: `${level * 12}px` }}>
                <div
                    className={`ui-selectable-row${selectedIno === dir.id ? ' is-selected' : ''}`}
                    onClick={() => {
                        setSelectedIno(dir.id);
                        setExpanded(prev => ({ ...prev, [dir.id]: !prev[dir.id] }));
                    }}
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 'var(--space-4)',
                        padding: 'var(--space-4) var(--space-5)',
                        borderRadius: 'var(--radius-2)',
                        cursor: 'pointer',
                        transition: 'all var(--duration-base) var(--ease-standard)',
                        background: selectedIno === dir.id ? 'var(--accent-soft)' : undefined,
                        color: selectedIno === dir.id ? 'var(--accent-primary)' : 'var(--text-primary)',
                        marginBottom: 'var(--space-1)'
                    }}
                >
                    {directoriesByParent.has(dir.id) ? (
                        <div style={{ display: 'flex', alignItems: 'center', color: 'var(--text-muted)' }}>
                            {expanded[dir.id] ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </div>
                    ) : (
                        <div style={{ width: 14 }} />
                    )}
                    <Folder size={16} style={{ color: selectedIno === dir.id ? 'var(--accent-primary)' : 'var(--text-muted)' }} />
                    <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-3)', fontWeight: selectedIno === dir.id ? 'var(--weight-semibold)' : 'var(--weight-normal)' }}>
                        {dir.name}
                    </span>
                </div>
                {expanded[dir.id] && renderTree(dir.id, level + 1)}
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
                style={{
                    maxHeight: '400px',
                    overflowY: 'auto',
                    padding: 'var(--space-5)',
                    borderRadius: 'var(--radius-3)',
                    background: 'var(--bar-sunken)',
                    border: '1px solid var(--border-color)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-1)'
                }}
            >
                {loading && directories.length === 0 ? (
                    <div style={{ padding: 'var(--space-9)', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>
                        {t('moveModal.loading')}
                    </div>
                ) : (
                    <>
                        <div
                            className={`ui-selectable-row${selectedIno === 1 ? ' is-selected' : ''}`}
                            onClick={() => {
                                setSelectedIno(1);
                                setExpanded(prev => ({ ...prev, 1: true }));
                            }}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 'var(--space-4)',
                                padding: 'var(--space-4) var(--space-5)',
                                borderRadius: 'var(--radius-2)',
                                cursor: 'pointer',
                                transition: 'all var(--duration-base) var(--ease-standard)',
                                background: selectedIno === 1 ? 'var(--accent-soft)' : undefined,
                                color: selectedIno === 1 ? 'var(--accent-primary)' : 'var(--text-primary)',
                                marginBottom: 'var(--space-1)'
                            }}
                        >
                            <ChevronDown size={14} style={{ color: 'var(--text-muted)' }} />
                            <Folder size={16} style={{ color: selectedIno === 1 ? 'var(--accent-primary)' : 'var(--text-muted)' }} />
                            <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>{t('moveModal.root')}</span>
                        </div>
                        {expanded[1] && renderTree(1, 1)}
                    </>
                )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-5)', paddingTop: 'var(--space-4)' }}>
                <button
                    onClick={onClose}
                    className="ui-secondary-action"
                    style={{ padding: 'var(--space-4) var(--space-7)' }}
                >
                    {t('common.cancel')}
                </button>
                <button
                    disabled={selectedIno === null}
                    onClick={() => selectedIno !== null && onMove(selectedIno)}
                    className="ui-primary-action"
                    style={{ padding: 'var(--space-4) var(--space-8)' }}
                >
                    {t('moveModal.submit')}
                </button>
            </div>
        </NestedModalShell>
    );
};
