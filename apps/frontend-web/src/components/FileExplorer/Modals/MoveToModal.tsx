import React, { useCallback, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Folder, ChevronRight, ChevronDown, Move, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { api, apiClient } from '../../../lib/api';
import { useTranslation } from 'react-i18next';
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
                        gap: '8px',
                        padding: '8px 12px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        transition: 'all 0.2s ease',
                        background: selectedIno === dir.id ? 'var(--accent-soft)' : undefined,
                        color: selectedIno === dir.id ? 'var(--accent-primary)' : 'var(--text-primary)',
                        marginBottom: '2px'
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
                    <span style={{ fontSize: '13px', fontWeight: selectedIno === dir.id ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {dir.name}
                    </span>
                </div>
                {expanded[dir.id] && renderTree(dir.id, level + 1)}
            </div>
        ));
    };

    if (!isOpen) return null;

    return createPortal(
        <AnimatePresence>
            {isOpen && (
                <div style={{
                    position: 'fixed',
                    inset: 0,
                    zIndex: 'var(--z-overlay-backdrop)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '20px'
                }}>
                    <motion.div
                        className="modal-backdrop modal-backdrop--nested"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={onClose}
                    />
                    <motion.div
                        className="modal-content modal-content--nested"
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        onClick={(e) => e.stopPropagation()}
                        style={{ width: '450px', display: 'flex', flexDirection: 'column', gap: '20px' }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                <div style={{
                                    padding: '8px',
                                    borderRadius: '10px',
                                    background: 'var(--accent-soft)',
                                    color: 'var(--accent-primary)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center'
                                }}>
                                    <Move size={20} />
                                </div>
                                <h3 style={{ fontSize: '18px', fontWeight: 600, color: 'var(--text-primary)' }}>{t('moveModal.title')}</h3>
                            </div>
                            <button
                                className="ui-icon-button"
                                onClick={onClose}
                                
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <div
                            style={{
                                maxHeight: '400px',
                                overflowY: 'auto',
                                padding: '12px',
                                borderRadius: '12px',
                                background: 'rgba(0,0,0,0.2)',
                                border: '1px solid var(--border-color)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '2px'
                            }}
                        >
                            {loading && directories.length === 0 ? (
                                <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '14px' }}>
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
                                            gap: '8px',
                                            padding: '8px 12px',
                                            borderRadius: '8px',
                                            cursor: 'pointer',
                                            transition: 'all 0.2s ease',
                                            background: selectedIno === 1 ? 'var(--accent-soft)' : undefined,
                                            color: selectedIno === 1 ? 'var(--accent-primary)' : 'var(--text-primary)',
                                            marginBottom: '2px'
                                        }}
                                    >
                                        <ChevronDown size={14} style={{ color: 'var(--text-muted)' }} />
                                        <Folder size={16} style={{ color: selectedIno === 1 ? 'var(--accent-primary)' : 'var(--text-muted)' }} />
                                        <span style={{ fontSize: '13px', fontWeight: 600 }}>{t('moveModal.root')}</span>
                                    </div>
                                    {expanded[1] && renderTree(1, 1)}
                                </>
                            )}
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', paddingTop: '8px' }}>
                            <button
                                onClick={onClose}
                                className="ui-secondary-action"
                                style={{ padding: '8px 20px' }}
                            >
                                {t('common.cancel')}
                            </button>
                            <button
                                disabled={selectedIno === null}
                                onClick={() => selectedIno !== null && onMove(selectedIno)}
                                className="ui-primary-action"
                                style={{ padding: '8px 24px' }}
                            >
                                {t('moveModal.submit')}
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>,
        document.body
    );
};
