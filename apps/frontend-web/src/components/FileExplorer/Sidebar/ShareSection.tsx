import React, { useState, useEffect, useRef } from 'react';
import { useEventCallback } from '../../../hooks/useEventCallback';
import { api, apiClient } from '../../../lib/api';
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
    /** Only for shares you created (or as an admin): the token acts with its
     * creator's rights, so other people's shares arrive without one. */
    token: string | null;
    /** Opaque id for revoking a share without seeing its token. */
    handle: string;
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
    const [shareToDelete, setShareToDelete] = useState<Share | null>(null);

    const formatExpiry = (unixSeconds: number | null) => {
        if (!unixSeconds) return String(t('sidebar.noExpiry') || 'No expiry');
        const date = new Date(unixSeconds * 1000);
        return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    };


    // Only the newest request may set the list. A reply that arrives after a
    // newer fetch (a quick reload after create/delete) is dropped; switching
    // files remounts this section (key={file.id}), so a reply for the
    // previous file never lands here (PA-108).
    const sharesRequestRef = useRef(0);

    const fetchShares = useEventCallback(async () => {
        const request = ++sharesRequestRef.current;
        setLoading(true);
        try {
            const res = await apiClient.get(api.fs(`files/${file.id}/shares`));
            if (request !== sharesRequestRef.current) return;
            if (Array.isArray(res.data)) {
                setShares(res.data);
            } else {
                setShares([]);
            }
        } catch (e) {
            if (request !== sharesRequestRef.current) return;
            console.error('Failed to fetch shares:', e);
            setShares([]);
        } finally {
            if (request === sharesRequestRef.current) setLoading(false);
        }
    });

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
    }, [file?.id, fetchShares]);


    const handleCreate = async () => {
        setCreating(true);
        try {
            const expires_in_seconds = expiryDays ? (expiryDays * 24 * 60 * 60) : null;
            const isDirectory = file.kind === 'Directory';
            const res = await apiClient.post(api.fs(`files/${file.id}/shares`), {
                // An empty field means no password, as its placeholder says.
                // Sent as "", it was stored as a password anyone could type:
                // the share showed a lock and opened for everybody (PA-145).
                password: usePassword && password ? password : null,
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

    const handleDelete = (share: Share) => {
        setShareToDelete(share);
        setDeleteModalOpen(true);
    };

    const confirmDelete = async () => {
        if (!shareToDelete) return;
        try {
            await apiClient.delete(api.fs(`shares/${shareToDelete.handle}`));
            window.dispatchEvent(new CustomEvent('shares-updated', { detail: { fileId: file.id } }));
            fetchShares();
            if (shareToDelete.token && lastCreatedToken === shareToDelete.token) setLastCreatedToken(null);
        } catch {
            alert(t('share.deleteFailed'));
        } finally {
            setDeleteModalOpen(false);
            setShareToDelete(null);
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                <AnimatePresence mode="wait">
                    {lastCreatedToken ? (
                        <motion.div
                            key="success-modal"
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
                                    {String(t('sidebar.linkCreated') || 'Link Created!')}
                                </p>
                                <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>
                                    {String(t('sidebar.readyToShare') || 'Your sharing link is ready to use.')}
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
                                    {`${window.location.origin}/share/${lastCreatedToken}`}
                                </span>
                                <button
                                    onClick={() => copyToClipboard(lastCreatedToken)}
                                    style={{
                                        background: copying === lastCreatedToken ? 'var(--success-solid)' : 'var(--surface-hover)',
                                        border: 'none',
                                        color: copying === lastCreatedToken ? 'var(--on-solid)' : 'var(--text-primary)',
                                        padding: 'var(--space-4) var(--space-5)',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 'var(--space-3)',
                                        transition: 'all var(--duration-base)'
                                    }}
                                >
                                    {copying === lastCreatedToken ? <Check size={14} /> : <Copy size={14} />}
                                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>
                                        {copying === lastCreatedToken ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={`/share/${lastCreatedToken}`}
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
                            key="form-modal"
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            style={{ overflow: 'hidden' }}
                        >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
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

                                {isDirectory && (
                                    <>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                            <Pencil size={14} style={{ color: 'var(--accent-primary)' }} />
                                            <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{String(t('sidebar.allowWrite') || 'Allow Write')}</span>
                                            <label className="switch" style={{ marginLeft: 'auto', transform: 'scale(0.85)', transformOrigin: 'right center' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={allowWrite}
                                                    onChange={(e) => setAllowWrite(e.target.checked)}
                                                />
                                                <span className="slider round"></span>
                                            </label>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                            <Images size={14} style={{ color: 'var(--accent-primary)' }} />
                                            <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{String(t('sidebar.allowPhotoMode') || 'Allow Photo Mode')}</span>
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

                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                    <Calendar size={14} style={{ color: 'var(--accent-primary)' }} />
                                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{String(t('sidebar.expiresIn') || 'Expires In')}</span>
                                </div>
                                <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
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

                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                    <button
                                        onClick={handleCreate}
                                        disabled={creating}
                                        className="ui-primary-action"
                                        style={{ minWidth: '160px', padding: 'var(--space-4) var(--space-5)' }}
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h5 style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    {String(t('sidebar.sharing') || 'Sharing')}
                </h5>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                <AnimatePresence mode="wait">
                    {lastCreatedToken ? (
                        <motion.div
                            key="success"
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
                                    {String(t('sidebar.linkCreated') || 'Link Created!')}
                                </p>
                                <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>
                                    {String(t('sidebar.readyToShare') || 'Your sharing link is ready to use.')}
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
                                    {`${window.location.origin}/share/${lastCreatedToken}`}
                                </span>
                                <button
                                    onClick={() => copyToClipboard(lastCreatedToken)}
                                    style={{
                                        background: copying === lastCreatedToken ? 'var(--success-solid)' : 'var(--surface-hover)',
                                        border: 'none',
                                        color: copying === lastCreatedToken ? 'var(--on-solid)' : 'var(--text-primary)',
                                        padding: 'var(--space-4) var(--space-5)',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 'var(--space-3)',
                                        transition: 'all var(--duration-base)'
                                    }}
                                >
                                    {copying === lastCreatedToken ? <Check size={14} /> : <Copy size={14} />}
                                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>
                                        {copying === lastCreatedToken ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={`/share/${lastCreatedToken}`}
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
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', background: 'var(--surface-color)', padding: 'var(--space-6)', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-color)' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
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
                                </div>

                                {isDirectory && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', width: '100%' }}>
                                            <Pencil size={14} style={{ color: 'var(--accent-primary)' }} />
                                            <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{String(t('sidebar.allowWrite') || 'Allow Write')}</span>
                                            <label className="switch" style={{ marginLeft: 'auto', transform: 'scale(0.85)', transformOrigin: 'right center' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={allowWrite}
                                                    onChange={(e) => setAllowWrite(e.target.checked)}
                                                />
                                                <span className="slider round"></span>
                                            </label>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', width: '100%' }}>
                                            <Images size={14} style={{ color: 'var(--accent-primary)' }} />
                                            <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>{String(t('sidebar.allowPhotoMode') || 'Allow Photo Mode')}</span>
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

                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                                    <label style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)', fontWeight: 'var(--weight-semibold)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                        <Calendar size={12} style={{ color: 'var(--accent-primary)' }} />
                                        {String(t('sidebar.expiresIn') || 'Expires In')}
                                    </label>
                                    <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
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
                                </div>

                                <div style={{ display: 'flex', gap: 'var(--space-5)', marginTop: 'var(--space-2)' }}>
                                    <button
                                        onClick={() => setShowCreateForm(false)}
                                        className="ui-secondary-action"
                                        style={{ flex: 1, padding: 'var(--space-4)' }}
                                    >
                                        {String(t('common.cancel') || 'Cancel')}
                                    </button>
                                    <button
                                        onClick={handleCreate}
                                        disabled={creating}
                                        className="ui-primary-action"
                                        style={{ flex: 1.5, padding: 'var(--space-4)' }}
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
                                <div style={{ padding: 'var(--space-4) 0' }} />
                            ) : Array.isArray(shares) && shares.length > 0 ? (
                                <div className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 0, background: 'var(--bar-sunken)' }}>
                                    {shares.map((share, idx) => {
                                        const shortToken = (share.token ?? share.handle).substring(0, 10).toUpperCase();
                                        const token = share.token;
                                        return (
                                            <div
                                                key={share.handle}
                                                style={{
                                                    display: 'grid',
                                                    gridTemplateColumns: '1fr auto',
                                                    alignItems: 'center',
                                                    padding: 'var(--space-1) 0',
                                                    borderTop: idx === 0 ? 'none' : '1px solid var(--border-color)',
                                                    gap: 'var(--space-3)'
                                                }}
                                            >
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', minWidth: 0 }}>
                                                    <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', fontFamily: '"JetBrains Mono", monospace', letterSpacing: '0.04em' }}>
                                                        {shortToken}
                                                    </span>
                                                    {(share.has_password || share.expires_at || share.allow_write || share.allow_photo_mode) && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                            {share.has_password && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--accent-soft)', color: 'var(--accent-primary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                                    <LockIcon size={10} />
                                                                </span>
                                                            )}
                                                            {share.expires_at && (
                                                                <span
                                                                    title={formatExpiry(share.expires_at)}
                                                                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', gap: 'var(--space-2)' }}
                                                                >
                                                                    <Calendar size={10} />
                                                                    <span>{new Date(share.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                                                                </span>
                                                            )}
                                                            {share.allow_write && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--success-soft)', color: 'var(--success)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                                    <Pencil size={10} />
                                                                </span>
                                                            )}
                                                            {share.allow_photo_mode && (
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--info-soft)', color: 'var(--info)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                                    <Images size={10} />
                                                                </span>
                                                            )}
                                                        </span>
                                                    )}
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                    {token ? (
                                                        <>
                                                            <a
                                                                href={`/share/${token}`}
                                                                target="_blank"
                                                                rel="noreferrer"
                                                                className="ui-pill-action"
                                                                title={String(t('common.open') || 'Open')}
                                                            >
                                                                <ExternalLink size={12} />
                                                            </a>
                                                            <button
                                                                onClick={() => copyToClipboard(token)}
                                                                className={`ui-pill-action${copying === token ? ' is-done' : ''}`}
                                                                title={String(t('sidebar.copyToClipboard'))}
                                                            >
                                                                {copying === token ? <Check size={12} /> : <Copy size={12} />}
                                                            </button>
                                                        </>
                                                    ) : (
                                                        <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>
                                                            {String(t('sidebar.shareByOtherUser', "Another user's link"))}
                                                        </span>
                                                    )}
                                                    <button
                                                        onClick={() => handleDelete(share)}
                                                        className="ui-pill-action ui-pill-action--danger"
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
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-5)', padding: 'var(--space-8) 0' }}>
                                    <p style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)', textAlign: 'center' }}>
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
                token={shareToDelete ? (shareToDelete.token ?? shareToDelete.handle) : ''}
                onClose={() => {
                    setDeleteModalOpen(false);
                    setShareToDelete(null);
                }}
                onConfirm={confirmDelete}
            />
        </div>
    );
};

export default ShareSection;
