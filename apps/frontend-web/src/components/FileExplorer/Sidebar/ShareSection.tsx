import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Copy, Trash2, Check, Lock as LockIcon, Calendar, ExternalLink, Pencil, Images } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import type { Inode } from '../../../types';
import ShareDeleteConfirmModal from '../Modals/ShareDeleteConfirmModal';

interface ShareSectionProps {
    file: Inode;
    initialShowCreateForm?: boolean;
    isModal?: boolean;
}

interface Share {
    token: string;
    inode_id: number;
    has_password: boolean;
    expires_at: number | null;
    created_at: number;
    allow_write?: boolean;
    allow_photo_mode?: boolean;
}

const ShareSection: React.FC<ShareSectionProps> = ({ file, initialShowCreateForm = false, isModal = false }) => {
    const { t } = useTranslation();
    const [shares, setShares] = useState<Share[]>([]);
    const [loading, setLoading] = useState(true);
    const [creating, setCreating] = useState(false);
    const [showCreateForm, setShowCreateForm] = useState(initialShowCreateForm);

    // Form state
    const [password, setPassword] = useState('');
    const [usePassword, setUsePassword] = useState(false);
    const [allowWrite, setAllowWrite] = useState(false);
    const [allowPhotoMode, setAllowPhotoMode] = useState(false);
    const [expiryDays, setExpiryDays] = useState<number | null>(null);
    const [copying, setCopying] = useState<string | null>(null);
    const [lastCreatedToken, setLastCreatedToken] = useState<string | null>(null);

    // Delete Modal state
    const [deleteModalOpen, setDeleteModalOpen] = useState(false);
    const [tokenToDelete, setTokenToDelete] = useState<string | null>(null);

    const formatExpiry = (unixSeconds: number | null) => {
        if (!unixSeconds) return String(t('sidebar.noExpiry') || 'No expiry');
        const date = new Date(unixSeconds * 1000);
        return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    };


    useEffect(() => {
        if (file?.id) {
            fetchShares();
        }

        const handleUpdate = (e: any) => {
            if (e.detail?.fileId === file?.id) {
                fetchShares();
            }
        };

        window.addEventListener('shares-updated', handleUpdate);
        return () => window.removeEventListener('shares-updated', handleUpdate);
    }, [file?.id]);

    const fetchShares = async () => {
        setLoading(true);
        try {
            const res = await axios.get(`/api/fs/files/${file.id}/shares`);
            if (Array.isArray(res.data)) {
                setShares(res.data);
            } else {
                setShares([]);
            }
        } catch (e) {
            console.error('Failed to fetch shares:', e);
            setShares([]);
        } finally {
            setLoading(false);
        }
    };

    const handleCreate = async () => {
        setCreating(true);
        try {
            const expires_in_seconds = expiryDays ? (expiryDays * 24 * 60 * 60) : null;
            const isDirectory = file.kind === 'Directory';
            const res = await axios.post(`/api/fs/files/${file.id}/shares`, {
                password: usePassword ? password : null,
                expires_in_seconds,
                allow_write: isDirectory ? allowWrite : false,
                allow_photo_mode: isDirectory ? allowPhotoMode : false
            });

            const newToken = res.data.token;
            setLastCreatedToken(newToken);
            setShowCreateForm(false);
            setPassword('');
            setUsePassword(false);
            setAllowWrite(false);
            setAllowPhotoMode(false);

            window.dispatchEvent(new CustomEvent('shares-updated', { detail: { fileId: file.id } }));
            fetchShares();
        } catch {
            alert(t('share.createFailed'));
        } finally {
            setCreating(false);
        }
    };

    const handleDelete = (token: string) => {
        setTokenToDelete(token);
        setDeleteModalOpen(true);
    };

    const confirmDelete = async () => {
        if (!tokenToDelete) return;
        try {
            await axios.delete(`/api/fs/shares/${tokenToDelete}`);
            window.dispatchEvent(new CustomEvent('shares-updated', { detail: { fileId: file.id } }));
            fetchShares();
            if (lastCreatedToken === tokenToDelete) setLastCreatedToken(null);
        } catch {
            alert(t('share.deleteFailed'));
        } finally {
            setDeleteModalOpen(false);
            setTokenToDelete(null);
        }
    };

    const copyToClipboard = (token: string) => {
        try {
            const url = `${window.location.origin}/share/${token}`;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(url);
                setCopying(token);
                setTimeout(() => setCopying(null), 2000);
            } else {
                // Fallback for non-secure contexts
                const textArea = document.createElement("textarea");
                textArea.value = url;
                document.body.appendChild(textArea);
                textArea.select();
                document.execCommand('copy');
                document.body.removeChild(textArea);
                setCopying(token);
                setTimeout(() => setCopying(null), 2000);
            }
        } catch (err) {
            console.error('Failed to copy: ', err);
        }
    };

    // In modal, we only care about the freshly created link; skip pre-existing list.
    if (isModal) {
        if (!lastCreatedToken && !showCreateForm) setShowCreateForm(true);
    } else {
        if (loading && shares.length === 0) return null;
        if (shares.length === 0 && !showCreateForm && !lastCreatedToken) return null;
    }

    if (isModal) {
        const isDirectory = file.kind === 'Directory';
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <AnimatePresence mode="wait">
                    {lastCreatedToken ? (
                        <motion.div
                            key="success-modal"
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
                                    {String(t('sidebar.linkCreated') || 'Link Created!')}
                                </p>
                                <p style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)' }}>
                                    {String(t('sidebar.readyToShare') || 'Your sharing link is ready to use.')}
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
                                    {`${window.location.origin}/share/${lastCreatedToken}`}
                                </span>
                                <button
                                    onClick={() => copyToClipboard(lastCreatedToken)}
                                    style={{
                                        background: copying === lastCreatedToken ? '#10b981' : 'rgba(255,255,255,0.05)',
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
                                    {copying === lastCreatedToken ? <Check size={14} /> : <Copy size={14} />}
                                    <span style={{ fontSize: '11px', fontWeight: 600 }}>
                                        {copying === lastCreatedToken ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={`/share/${lastCreatedToken}`}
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
                            key="form-modal"
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            style={{ overflow: 'hidden' }}
                        >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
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

                                {isDirectory && (
                                    <>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                            <Pencil size={14} style={{ color: 'var(--accent-primary)' }} />
                                            <span style={{ fontSize: '12px', fontWeight: 700 }}>{String(t('sidebar.allowWrite') || 'Allow Write')}</span>
                                            <label className="switch" style={{ marginLeft: 'auto', transform: 'scale(0.85)', transformOrigin: 'right center' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={allowWrite}
                                                    onChange={(e) => setAllowWrite(e.target.checked)}
                                                />
                                                <span className="slider round"></span>
                                            </label>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                            <Images size={14} style={{ color: 'var(--accent-primary)' }} />
                                            <span style={{ fontSize: '12px', fontWeight: 700 }}>{String(t('sidebar.allowPhotoMode') || 'Allow Photo Mode')}</span>
                                            <label className="switch" style={{ marginLeft: 'auto', transform: 'scale(0.85)', transformOrigin: 'right center' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={allowPhotoMode}
                                                    onChange={(e) => setAllowPhotoMode(e.target.checked)}
                                                />
                                                <span className="slider round"></span>
                                            </label>
                                        </div>
                                    </>
                                )}

                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <Calendar size={14} style={{ color: 'var(--accent-primary)' }} />
                                    <span style={{ fontSize: '12px', fontWeight: 700 }}>{String(t('sidebar.expiresIn') || 'Expires In')}</span>
                                </div>
                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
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

                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                    <button
                                        onClick={handleCreate}
                                        disabled={creating}
                                        className="ui-primary-action"
                                        style={{ minWidth: '160px', padding: '8px 12px', fontSize: '13px' }}
                                    >
                                        {creating ? String(t('common.processing') || 'Processing...') : String(t('sidebar.createShareLink') || 'Create Share Link')}
                                    </button>
                                </div>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        );
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h5 style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    {String(t('sidebar.sharing') || 'Sharing')}
                </h5>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <AnimatePresence mode="wait">
                    {lastCreatedToken ? (
                        <motion.div
                            key="success"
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
                                    {String(t('sidebar.linkCreated') || 'Link Created!')}
                                </p>
                                <p style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)' }}>
                                    {String(t('sidebar.readyToShare') || 'Your sharing link is ready to use.')}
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
                                    {`${window.location.origin}/share/${lastCreatedToken}`}
                                </span>
                                <button
                                    onClick={() => copyToClipboard(lastCreatedToken)}
                                    style={{
                                        background: copying === lastCreatedToken ? '#10b981' : 'rgba(255,255,255,0.05)',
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
                                    {copying === lastCreatedToken ? <Check size={14} /> : <Copy size={14} />}
                                    <span style={{ fontSize: '11px', fontWeight: 600 }}>
                                        {copying === lastCreatedToken ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={`/share/${lastCreatedToken}`}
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
                    ) : showCreateForm ? (
                        <motion.div
                            key="form"
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            style={{ overflow: 'hidden' }}
                        >
                            {(() => {
                                const isDirectory = file.kind === 'Directory';
                                return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', background: 'rgba(255,255,255,0.02)', padding: '16px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.05)' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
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
                                </div>

                                {isDirectory && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%' }}>
                                            <Pencil size={14} style={{ color: 'var(--accent-primary)' }} />
                                            <span style={{ fontSize: '12px', fontWeight: 700 }}>{String(t('sidebar.allowWrite') || 'Allow Write')}</span>
                                            <label className="switch" style={{ marginLeft: 'auto', transform: 'scale(0.85)', transformOrigin: 'right center' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={allowWrite}
                                                    onChange={(e) => setAllowWrite(e.target.checked)}
                                                />
                                                <span className="slider round"></span>
                                            </label>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%' }}>
                                            <Images size={14} style={{ color: 'var(--accent-primary)' }} />
                                            <span style={{ fontSize: '12px', fontWeight: 700 }}>{String(t('sidebar.allowPhotoMode') || 'Allow Photo Mode')}</span>
                                            <label className="switch" style={{ marginLeft: 'auto', transform: 'scale(0.85)', transformOrigin: 'right center' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={allowPhotoMode}
                                                    onChange={(e) => setAllowPhotoMode(e.target.checked)}
                                                />
                                                <span className="slider round"></span>
                                            </label>
                                        </div>
                                    </div>
                                )}

                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    <label style={{ fontSize: '11px', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                        <Calendar size={12} style={{ color: 'var(--accent-primary)' }} />
                                        {String(t('sidebar.expiresIn') || 'Expires In')}
                                    </label>
                                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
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
                                </div>

                                <div style={{ display: 'flex', gap: '12px', marginTop: '4px' }}>
                                    <button
                                        onClick={() => setShowCreateForm(false)}
                                        className="ui-secondary-action"
                                        style={{ flex: 1, padding: '8px', fontSize: '13px' }}
                                    >
                                        {String(t('common.cancel') || 'Cancel')}
                                    </button>
                                    <button
                                        onClick={handleCreate}
                                        disabled={creating}
                                        className="ui-primary-action"
                                        style={{ flex: 1.5, padding: '8px', fontSize: '13px' }}
                                    >
                                        {creating ? String(t('common.processing') || 'Processing...') : String(t('sidebar.createShareLink') || 'Create Share Link')}
                                    </button>
                                </div>
                            </div>
                                );
                            })()}
                        </motion.div>
                    ) : (
                        <motion.div key="list">
                            {isModal ? (
                                <div style={{ padding: '8px 0' }} />
                            ) : Array.isArray(shares) && shares.length > 0 ? (
                                <div className="glass" style={{ border: '1px solid var(--border-color)', borderRadius: '10px', padding: '8px', display: 'flex', flexDirection: 'column', gap: 0, background: 'rgba(0,0,0,0.2)' }}>
                                    {shares.map((share, idx) => {
                                        const shortToken = share.token ? share.token.substring(0, 10).toUpperCase() : '???';
                                        return (
                                            <div
                                                key={share.token}
                                                style={{
                                                    display: 'grid',
                                                    gridTemplateColumns: '1fr auto',
                                                    alignItems: 'center',
                                                    padding: '2px 0',
                                                    borderTop: idx === 0 ? 'none' : '1px solid var(--border-color)',
                                                    gap: '6px'
                                                }}
                                            >
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                                                    <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text-primary)', fontFamily: '"JetBrains Mono", monospace', letterSpacing: '0.04em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                        {shortToken}
                                                    </span>
                                                    {(share.has_password || share.expires_at || share.allow_write || share.allow_photo_mode) && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                                            {share.has_password && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'rgba(129,140,248,0.12)', color: 'var(--accent-primary)', fontSize: '10px', fontWeight: 700 }}>
                                                                    <LockIcon size={10} />
                                                                </span>
                                                            )}
                                                            {share.expires_at && (
                                                                <span
                                                                    title={formatExpiry(share.expires_at)}
                                                                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'rgba(148,163,184,0.12)', color: 'var(--text-secondary)', fontSize: '10px', fontWeight: 700, gap: '4px' }}
                                                                >
                                                                    <Calendar size={10} />
                                                                    <span>{new Date(share.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                                                                </span>
                                                            )}
                                                            {share.allow_write && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'rgba(16,185,129,0.12)', color: '#34d399', fontSize: '10px', fontWeight: 700 }}>
                                                                    <Pencil size={10} />
                                                                </span>
                                                            )}
                                                            {share.allow_photo_mode && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'rgba(56,189,248,0.12)', color: '#38bdf8', fontSize: '10px', fontWeight: 700 }}>
                                                                    <Images size={10} />
                                                                </span>
                                                            )}
                                                        </span>
                                                    )}
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                    <a
                                                        href={`/share/${share.token}`}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        style={{
                                                            padding: '1px 4px',
                                                            borderRadius: '4px',
                                                            background: 'rgba(129, 140, 248, 0.1)',
                                                            border: '1px solid rgba(255,255,255,0.1)',
                                                            color: 'var(--accent-primary)',
                                                            cursor: 'pointer',
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            transition: 'all 0.15s ease',
                                                            width: '22px',
                                                            height: '16px',
                                                            textDecoration: 'none'
                                                        }}
                                                        title={String(t('common.open') || 'Open')}
                                                    >
                                                        <ExternalLink size={12} />
                                                    </a>
                                                    <button
                                                        onClick={() => copyToClipboard(share.token)}
                                                        style={{
                                                            padding: '1px 4px',
                                                            borderRadius: '4px',
                                                            background: 'rgba(129, 140, 248, 0.1)',
                                                            border: '1px solid rgba(255,255,255,0.1)',
                                                            color: copying === share.token ? '#10b981' : 'var(--accent-primary)',
                                                            cursor: 'pointer',
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            transition: 'all 0.15s ease',
                                                            width: '22px',
                                                            height: '16px'
                                                        }}
                                                        title={String(t('sidebar.copyToClipboard'))}
                                                    >
                                                        {copying === share.token ? <Check size={12} /> : <Copy size={12} />}
                                                    </button>
                                                    <button
                                                        onClick={() => handleDelete(share.token)}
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
                                                            height: '16px'
                                                        }}
                                                        title={String(t('sidebar.deleteShare'))}
                                                    >
                                                        <Trash2 size={12} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', padding: '24px 0' }}>
                                    <p style={{ fontSize: '13px', color: 'var(--text-muted)', textAlign: 'center' }}>
                                        {String(t('sidebar.shareEmptyState') || 'No active sharing links.')}
                                    </p>
                                </div>
                            )}
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>

            <ShareDeleteConfirmModal
                isOpen={deleteModalOpen}
                token={tokenToDelete || ''}
                onClose={() => {
                    setDeleteModalOpen(false);
                    setTokenToDelete(null);
                }}
                onConfirm={confirmDelete}
            />
        </div>
    );
};

export default ShareSection;
