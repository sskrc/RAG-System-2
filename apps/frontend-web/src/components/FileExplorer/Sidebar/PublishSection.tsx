import React, { useEffect, useState } from 'react';
import { useEventCallback } from '../../../hooks/useEventCallback';
import { api, apiClient, errorMessage, isValidPageSlug, publishedPagePath, publishedPageUrl } from '../../../lib/api';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { Copy, Trash2, Check, ExternalLink, Lock as LockIcon, Calendar } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import type { Inode } from '../../../types';
import PublishDeleteConfirmModal from '../Modals/PublishDeleteConfirmModal';

interface PublishSectionProps {
    file: Inode;
    initialShowCreateForm?: boolean;
    isModal?: boolean;
}

interface Published {
    slug: string;
    inode_id: number;
    is_dir: boolean;
    owner_uid: number;
    has_password: boolean;
    expires_at: number | null;
}

const slugFromName = (name?: string) =>
    (name || '')
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9._-]/g, '')
        .replace(/\.+/g, '.')
        .replace(/^-+|-+$/g, '');

const PublishSection: React.FC<PublishSectionProps> = ({ file, initialShowCreateForm = false, isModal = false }) => {
    const { t } = useTranslation();
    const [entries, setEntries] = useState<Published[]>([]);
    const [loading, setLoading] = useState(true);
    const [creating, setCreating] = useState(false);
    const [showCreateForm, setShowCreateForm] = useState(initialShowCreateForm);
    const [slug, setSlug] = useState(slugFromName(file?.name));
    const [copying, setCopying] = useState<string | null>(null);
    const [lastCreatedSlug, setLastCreatedSlug] = useState<string | null>(null);
    const [password, setPassword] = useState('');
    const [usePassword, setUsePassword] = useState(false);
    const [expiryDays, setExpiryDays] = useState<number | null>(null);
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [slugToDelete, setSlugToDelete] = useState<string | null>(null);

    const formatExpiry = (unixSeconds: number | null) => {
        if (!unixSeconds) return String(t('sidebar.noExpiry') || 'No expiry');
        const date = new Date(unixSeconds * 1000);
        return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    };


    useEffect(() => {
        setSlug(slugFromName(file?.name));
    }, [file?.name]);

    const fetchEntries = useEventCallback(async () => {
        if (!file?.id) return;
        setLoading(true);
        try {
            const res = await apiClient.get(api.fs(`pages?inode_id=${file.id}`));
            const list = Array.isArray(res.data) ? res.data : [];
            setEntries(list);
        } catch (e) {
            console.error('Failed to fetch published pages:', e);
            setEntries([]);
        } finally {
            setLoading(false);
        }
    });

    useEffect(() => {
        if (file?.id) fetchEntries();
    }, [file?.id, fetchEntries]);

    const handlePublish = async () => {
        const normalizedSlug = slug.trim();
        if (!normalizedSlug) {
            alert(t('publish.slugRequired'));
            return;
        }
        if (!isValidPageSlug(normalizedSlug)) {
            alert(t('publish.slugInvalid'));
            return;
        }
        setCreating(true);
        try {
            await apiClient.post(api.fs('pages'), {
                slug: normalizedSlug,
                inode_id: file.id,
                password: usePassword ? password : null,
                expires_in_seconds: expiryDays ? expiryDays * 24 * 60 * 60 : null,
            });
            window.dispatchEvent(new CustomEvent('published-updated', { detail: { fileId: file.id } }));
            setLastCreatedSlug(normalizedSlug);
            setShowCreateForm(false);
            setPassword('');
            setUsePassword(false);
            setExpiryDays(null);
            if (!isModal) fetchEntries();
        } catch (e) {
            alert(errorMessage(e, String(t('publish.createFailed'))));
        } finally {
            setCreating(false);
        }
    };

    const handleDelete = async (slug: string) => {
        setSlugToDelete(slug);
        setDeleteModalOpen(true);
    };

    const confirmDelete = async () => {
        if (!slugToDelete) return;
        try {
            await apiClient.delete(api.page(slugToDelete));
            window.dispatchEvent(new CustomEvent('published-updated', { detail: { fileId: file.id } }));
            fetchEntries();
            if (lastCreatedSlug === slugToDelete) setLastCreatedSlug(null);
        } catch {
            alert(t('publish.deleteFailed'));
        } finally {
            setDeleteModalOpen(false);
            setSlugToDelete(null);
        }
    };

    const copyUrl = async (slug: string) => {
        // navigator.clipboard is missing over plain HTTP; the check mark used
        // to show anyway (PA-260).
        if (!(await copyTextToClipboard(publishedPageUrl(slug)))) {
            alert(t('common.clipboardFailed'));
            return;
        }
        setCopying(slug);
        setTimeout(() => setCopying(null), 1500);
    };

    if (!isModal && loading && entries.length === 0) return null;
    if (!isModal && entries.length === 0 && !showCreateForm) return null;

    if (isModal) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                <AnimatePresence mode="wait">
                    {lastCreatedSlug ? (
                        <motion.div
                            key="publish-success"
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            style={{
                                background: 'var(--success-soft)',
                                border: '1px solid var(--success-border)',
                                borderRadius: 'var(--radius-2)',
                                padding: 'var(--space-6)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 'var(--space-5)',
                                alignItems: 'center'
                            }}
                        >
                            <div style={{ background: 'var(--success-soft)', padding: 'var(--space-4)', borderRadius: '50%', color: 'var(--success)' }}>
                                <Check size={20} />
                            </div>
                            <div style={{ textAlign: 'center' }}>
                                <p style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', marginBottom: 'var(--space-2)' }}>
                                    {t('publish.created')}
                                </p>
                                <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>
                                    {t('publish.readyToShare')}
                                </p>
                            </div>
                            <div style={{
                                width: '100%',
                                display: 'flex',
                                alignItems: 'center',
                                background: 'var(--bar-sunken)',
                                border: '1px solid var(--border-color)',
                                borderRadius: 'var(--radius-1)',
                                overflow: 'hidden'
                            }}>
                                <span className="ui-text-ellipsis" style={{ flex: 1, padding: 'var(--space-4) var(--space-5)', fontSize: 'var(--text-2)', fontFamily: '"JetBrains Mono", monospace', color: 'var(--text-primary)' }}>
                                    {publishedPageUrl(lastCreatedSlug)}
                                </span>
                                <button
                                    onClick={() => void copyUrl(lastCreatedSlug)}
                                    style={{
                                        background: copying === lastCreatedSlug ? 'var(--success-solid)' : 'var(--surface-hover)',
                                        border: 'none',
                                        color: copying === lastCreatedSlug ? 'var(--on-solid)' : 'var(--text-primary)',
                                        padding: 'var(--space-4) var(--space-5)',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 'var(--space-3)',
                                        transition: 'all var(--duration-base)'
                                    }}
                                >
                                    {copying === lastCreatedSlug ? <Check size={14} /> : <Copy size={14} />}
                                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>
                                        {copying === lastCreatedSlug ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={publishedPagePath(lastCreatedSlug)}
                                    target="_blank"
                                    rel="noreferrer"
                                    style={{
                                        background: 'var(--surface-hover)',
                                        borderLeft: '1px solid var(--border-color)',
                                        color: 'var(--text-primary)',
                                        padding: 'var(--space-4)',
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        transition: 'all var(--duration-base)',
                                        textDecoration: 'none'
                                    }}
                                    title={String(t('common.open') || 'Open')}
                                >
                                    <ExternalLink size={14} />
                                </a>
                            </div>
                        </motion.div>
                    ) : (
                        <motion.div
                            key="pub-form-modal"
                            initial={{ opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: 4 }}
                            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', width: '100%' }}>
                                <input
                                    value={slug}
                                    onChange={(e) => setSlug(e.target.value)}
                                    placeholder="slug"
                                    className="glass-input"
                                    style={{ flex: 1, padding: 'var(--space-4)', fontSize: 'var(--text-2)' }}
                                />
                                <button
                                    onClick={handlePublish}
                                    disabled={creating}
                                    className="ui-primary-action"
                                    style={{ padding: 'var(--space-4)', fontSize: 'var(--text-2)', gap: 'var(--space-3)' }}
                                >
                                    {creating ? (t('common.processing') || 'Processing...') : t('publish.publishAction')}
                                </button>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', width: '100%' }}>
                                <LockIcon size={14} style={{ color: 'var(--accent-primary)' }} />
                                <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{String(t('sidebar.passwordProtection') || 'Password Protection')}</span>
                                <label className="switch" style={{ marginLeft: 'auto', transform: 'scale(0.85)', transformOrigin: 'right center' }}>
                                    <input
                                        type="checkbox"
                                        checked={usePassword}
                                        onChange={(e) => setUsePassword(e.target.checked)}
                                    />
                                    <span className="slider round"></span>
                                </label>
                            </div>
                            {usePassword && (
                                <input
                                    type="text"
                                    placeholder={String(t('sidebar.optionalPassword') || 'Optional')}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    className="glass-input"
                                    style={{ fontSize: 'var(--text-3)', padding: 'var(--space-4) var(--space-5)' }}
                                />
                            )}

                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', width: '100%' }}>
                                <Calendar size={14} style={{ color: 'var(--accent-primary)' }} />
                                <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{String(t('sidebar.expiresIn') || 'Expires In')}</span>
                            </div>
                            <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', width: '100%' }}>
                                {[
                                    { label: '24h', value: 1 },
                                    { label: `7d`, value: 7 },
                                    { label: `30d`, value: 30 },
                                    { label: String(t('sidebar.noExpiry') || 'Never'), value: null }
                                ].map(opt => (
                                    <button
                                        key={opt.value === null ? 'never' : opt.value}
                                        onClick={() => setExpiryDays(opt.value)}
                                        className={`ui-action-segment ${expiryDays === opt.value ? 'ui-primary-action' : 'ui-secondary-action'}`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        );
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <AnimatePresence mode="wait">
                {showCreateForm ? (
                    <motion.div
                        key="pub-form"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        style={{ overflow: 'hidden' }}
                    >
                        <div className="glass" style={{ padding: 'var(--space-5)', borderRadius: 'var(--radius-2)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                <input
                                    value={slug}
                                    onChange={(e) => setSlug(e.target.value)}
                                    placeholder="slug"
                                    className="glass-input"
                                    style={{ flex: 1, padding: 'var(--space-4)', fontSize: 'var(--text-2)' }}
                                />
                                <button
                                    onClick={handlePublish}
                                    disabled={creating}
                                    className="ui-primary-action"
                                    style={{ padding: 'var(--space-4)', fontSize: 'var(--text-2)', gap: 'var(--space-3)' }}
                                >
                                    {creating ? (t('common.processing') || 'Processing...') : t('publish.publishAction')}
                                </button>
                            </div>
                            {!isModal && (
                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                    <button onClick={() => setShowCreateForm(false)} className="ui-secondary-action" style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-2)' }}>
                                        {t('common.cancel') || 'Cancel'}
                                    </button>
                                </div>
                            )}
                        </div>
                    </motion.div>
                ) : null}
            </AnimatePresence>

            {!isModal && entries.length > 0 && (
                <div className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 0, background: 'var(--bar-sunken)' }}>
                    {entries.map((p, idx) => {
                        const slugUpper = (p.slug || '').toString().substring(0, 10).toUpperCase();
                        return (
                            <div
                                key={p.slug}
                                style={{
                                    display: 'grid',
                                    gridTemplateColumns: '1fr auto',
                                    alignItems: 'center',
                                    padding: 'var(--space-2) 0',
                                    borderTop: idx === 0 ? 'none' : '1px solid var(--border-color)',
                                    gap: 'var(--space-4)'
                                }}
                            >
                                <div style={{ minWidth: 0 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
                                        <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', fontFamily: '"JetBrains Mono", monospace', letterSpacing: '0.04em' }}>
                                            {slugUpper}
                                        </span>
                                        {(p.has_password || p.expires_at) && (
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', flexShrink: 0 }}>
                                                {p.has_password && (
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--accent-soft)', color: 'var(--accent-primary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                        <LockIcon size={10} />
                                                    </span>
                                                )}
                                                {p.expires_at && (
                                                    <span
                                                        title={formatExpiry(p.expires_at)}
                                                        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', gap: 'var(--space-2)' }}
                                                    >
                                                        <Calendar size={10} />
                                                        <span>{new Date(p.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                                                    </span>
                                                )}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                    <a
                                        href={publishedPagePath(p.slug)}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="ui-pill-action"
                                        title={String(t('common.open'))}
                                    >
                                        <ExternalLink size={12} />
                                    </a>
                                    <button
                                        onClick={() => void copyUrl(p.slug)}
                                        className={`ui-pill-action${copying === p.slug ? ' is-done' : ''}`}
                                        title={String(t('common.copy'))}
                                    >
                                        {copying === p.slug ? <Check size={12} /> : <Copy size={12} />}
                                    </button>
                                    <button
                                        onClick={() => handleDelete(p.slug)}
                                        className="ui-pill-action ui-pill-action--danger"
                                        title={String(t('common.delete'))}
                                    >
                                        <Trash2 size={12} />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
            <PublishDeleteConfirmModal
                isOpen={deleteModalOpen}
                onClose={() => {
                    setDeleteModalOpen(false);
                    setSlugToDelete(null);
                }}
                onConfirm={confirmDelete}
                slug={slugToDelete || ''}
            />
        </div>
    );
};

export default PublishSection;
