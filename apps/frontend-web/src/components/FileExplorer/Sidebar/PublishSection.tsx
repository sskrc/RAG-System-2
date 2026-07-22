import React, { useEffect, useState } from 'react';
import axios from 'axios';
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

    const fetchEntries = async () => {
        if (!file?.id) return;
        setLoading(true);
        try {
            const res = await axios.get(`/api/fs/pages?inode_id=${file.id}`);
            const list = Array.isArray(res.data) ? res.data : [];
            setEntries(list);
        } catch (e) {
            console.error('Failed to fetch published pages:', e);
            setEntries([]);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        setSlug(slugFromName(file?.name));
    }, [file?.name]);

    useEffect(() => {
        if (file?.id) fetchEntries();
    }, [file?.id]);

    const handlePublish = async () => {
        const normalizedSlug = slug.trim();
        if (!normalizedSlug) {
            alert(t('publish.slugRequired'));
            return;
        }
        setCreating(true);
        try {
            await axios.post('/api/fs/pages', {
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
        } catch (e: any) {
            const msg = e?.response?.data || e?.message || String(t('publish.createFailed'));
            alert(typeof msg === 'string' ? msg : String(t('publish.createFailed')));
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
            await axios.delete(`/api/fs/pages/${slugToDelete}`);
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

    const copyUrl = (slug: string) => {
        const url = `${window.location.origin}/pages/${slug}`;
        navigator.clipboard?.writeText(url);
        setCopying(slug);
        setTimeout(() => setCopying(null), 1500);
    };

    if (!isModal && loading && entries.length === 0) return null;
    if (!isModal && entries.length === 0 && !showCreateForm) return null;

    if (isModal) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <AnimatePresence mode="wait">
                    {lastCreatedSlug ? (
                        <motion.div
                            key="publish-success"
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            style={{
                                background: 'rgba(16, 185, 129, 0.05)',
                                border: '1px solid rgba(16, 185, 129, 0.2)',
                                borderRadius: '10px',
                                padding: '16px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '12px',
                                alignItems: 'center'
                            }}
                        >
                            <div style={{ background: 'rgba(16, 185, 129, 0.1)', padding: '8px', borderRadius: '50%', color: '#10b981' }}>
                                <Check size={20} />
                            </div>
                            <div style={{ textAlign: 'center' }}>
                                <p style={{ fontSize: '14px', fontWeight: 600, color: 'white', marginBottom: '4px' }}>
                                    {t('publish.created')}
                                </p>
                                <p style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)' }}>
                                    {t('publish.readyToShare')}
                                </p>
                            </div>
                            <div style={{
                                width: '100%',
                                display: 'flex',
                                alignItems: 'center',
                                background: 'rgba(0,0,0,0.2)',
                                border: '1px solid rgba(255,255,255,0.05)',
                                borderRadius: '6px',
                                overflow: 'hidden'
                            }}>
                                <span style={{ flex: 1, padding: '8px 12px', fontSize: '12px', fontFamily: '"JetBrains Mono", monospace', color: 'rgba(255,255,255,0.8)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {`${window.location.origin}/pages/${lastCreatedSlug}`}
                                </span>
                                <button
                                    onClick={() => copyUrl(lastCreatedSlug)}
                                    style={{
                                        background: copying === lastCreatedSlug ? '#10b981' : 'rgba(255,255,255,0.05)',
                                        border: 'none',
                                        color: 'white',
                                        padding: '8px 14px',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                        transition: 'all 0.2s'
                                    }}
                                >
                                    {copying === lastCreatedSlug ? <Check size={14} /> : <Copy size={14} />}
                                    <span style={{ fontSize: '11px', fontWeight: 600 }}>
                                        {copying === lastCreatedSlug ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={`/pages/${lastCreatedSlug}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    style={{
                                        background: 'rgba(255,255,255,0.05)',
                                        borderLeft: '1px solid rgba(255,255,255,0.08)',
                                        color: 'white',
                                        padding: '8px 10px',
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        transition: 'all 0.2s',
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
                            style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', width: '100%' }}>
                                <input
                                    value={slug}
                                    onChange={(e) => setSlug(e.target.value)}
                                    placeholder="slug"
                                    className="glass-input"
                                    style={{ flex: 1, padding: '8px 10px', fontSize: '12px' }}
                                />
                                <button
                                    onClick={handlePublish}
                                    disabled={creating}
                                    className="ui-primary-action"
                                    style={{ padding: '8px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                                >
                                    {creating ? (t('common.processing') || 'Processing...') : '公開'}
                                </button>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%' }}>
                                <LockIcon size={14} style={{ color: 'var(--accent-primary)' }} />
                                <span style={{ fontSize: '12px', fontWeight: 700 }}>{String(t('sidebar.passwordProtection') || 'Password Protection')}</span>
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
                                    className="ui-input glass-input"
                                    style={{ width: '100%', fontSize: '13px', padding: '8px 12px', borderRadius: '8px' }}
                                />
                            )}

                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%' }}>
                                <Calendar size={14} style={{ color: 'var(--accent-primary)' }} />
                                <span style={{ fontSize: '12px', fontWeight: 700 }}>{String(t('sidebar.expiresIn') || 'Expires In')}</span>
                            </div>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', width: '100%' }}>
                                {[
                                    { label: '24h', value: 1 },
                                    { label: `7d`, value: 7 },
                                    { label: `30d`, value: 30 },
                                    { label: String(t('sidebar.noExpiry') || 'Never'), value: null }
                                ].map(opt => (
                                    <button
                                        key={opt.value === null ? 'never' : opt.value}
                                        onClick={() => setExpiryDays(opt.value)}
                                        className={expiryDays === opt.value ? 'ui-primary-action' : 'ui-secondary-action'}
                                        style={{ flex: 1, padding: '6px 4px', fontSize: '11px', minWidth: '45px', borderRadius: '6px' }}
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <AnimatePresence mode="wait">
                {showCreateForm ? (
                    <motion.div
                        key="pub-form"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        style={{ overflow: 'hidden' }}
                    >
                        <div className="glass" style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <input
                                    value={slug}
                                    onChange={(e) => setSlug(e.target.value)}
                                    placeholder="slug"
                                    className="glass-input"
                                    style={{ flex: 1, padding: '8px 10px', fontSize: '12px' }}
                                />
                                <button
                                    onClick={handlePublish}
                                    disabled={creating}
                                    className="ui-primary-action"
                                    style={{ padding: '8px 10px', fontSize: '12px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                                >
                                    {creating ? (t('common.processing') || 'Processing...') : '公開'}
                                </button>
                            </div>
                            {!isModal && (
                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                    <button onClick={() => setShowCreateForm(false)} className="ui-secondary-action" style={{ padding: '6px 10px', fontSize: '12px' }}>
                                        {t('common.cancel') || 'Cancel'}
                                    </button>
                                </div>
                            )}
                        </div>
                    </motion.div>
                ) : null}
            </AnimatePresence>

            {!isModal && entries.length > 0 && (
                <div className="glass" style={{ border: '1px solid var(--border-color)', borderRadius: '10px', padding: '10px', display: 'flex', flexDirection: 'column', gap: 0, background: 'rgba(0,0,0,0.2)' }}>
                    {entries.map((p, idx) => {
                        const slugUpper = (p.slug || '').toString().substring(0, 10).toUpperCase();
                        return (
                            <div
                                key={p.slug}
                                style={{
                                    display: 'grid',
                                    gridTemplateColumns: '1fr auto',
                                    alignItems: 'center',
                                    padding: '4px 0',
                                    borderTop: idx === 0 ? 'none' : '1px solid var(--border-color)',
                                    gap: '8px'
                                }}
                            >
                                <div style={{ minWidth: 0 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
                                        <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-primary)', fontFamily: '"JetBrains Mono", monospace', letterSpacing: '0.04em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {slugUpper}
                                        </span>
                                        {(p.has_password || p.expires_at) && (
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                                                {p.has_password && (
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'rgba(129,140,248,0.12)', color: 'var(--accent-primary)', fontSize: '10px', fontWeight: 700 }}>
                                                        <LockIcon size={10} />
                                                    </span>
                                                )}
                                                {p.expires_at && (
                                                    <span
                                                        title={formatExpiry(p.expires_at)}
                                                        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'rgba(148,163,184,0.12)', color: 'var(--text-secondary)', fontSize: '10px', fontWeight: 700, gap: '4px' }}
                                                    >
                                                        <Calendar size={10} />
                                                        <span>{new Date(p.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                                                    </span>
                                                )}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    <a
                                        href={`/pages/${p.slug}`}
                                        target="_blank"
                                        rel="noreferrer"
                                        style={{
                                            padding: '1px 4px',
                                            borderRadius: '4px',
                                            background: 'rgba(79, 70, 229, 0.1)',
                                            border: '1px solid rgba(255,255,255,0.1)',
                                            color: 'var(--accent-primary)',
                                            cursor: 'pointer',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            transition: 'all 0.15s ease',
                                            width: '22px',
                                            height: '18px',
                                            textDecoration: 'none'
                                        }}
                                        title={String(t('common.open'))}
                                    >
                                        <ExternalLink size={12} />
                                    </a>
                                    <button
                                        onClick={() => copyUrl(p.slug)}
                                        style={{
                                            padding: '1px 4px',
                                            borderRadius: '4px',
                                            background: 'rgba(79, 70, 229, 0.1)',
                                            border: '1px solid rgba(255,255,255,0.1)',
                                            color: copying === p.slug ? '#10b981' : 'var(--accent-primary)',
                                            cursor: 'pointer',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            transition: 'all 0.15s ease',
                                            width: '22px',
                                            height: '18px'
                                        }}
                                        title={String(t('common.copy'))}
                                    >
                                        {copying === p.slug ? <Check size={12} /> : <Copy size={12} />}
                                    </button>
                                    <button
                                        onClick={() => handleDelete(p.slug)}
                                        style={{
                                            padding: '1px 4px',
                                            borderRadius: '4px',
                                            background: 'rgba(239, 68, 68, 0.1)',
                                            border: '1px solid rgba(239, 68, 68, 0.25)',
                                            color: 'rgba(239, 68, 68, 0.9)',
                                            cursor: 'pointer',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            transition: 'all 0.15s ease',
                                            width: '22px',
                                            height: '18px'
                                        }}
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
