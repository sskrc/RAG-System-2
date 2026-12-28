import React, { useState, useEffect, useRef } from 'react';
import { useEventCallback } from '../../../hooks/useEventCallback';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { formatExpiry } from '../../../utils/expiry';
import { Copy, Trash2, Check, Lock as LockIcon, Calendar, ExternalLink, Pencil, Images } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import type { Inode } from '../../../types';
import ShareDeleteConfirmModal from '../Modals/ShareDeleteConfirmModal';
import ListingFailed from './ListingFailed';
import styles from './ShareSection.module.css';
import type { ShareListing } from '../../../types/api.generated';

interface ShareSectionProps {
    file: Inode;
    initialShowCreateForm?: boolean;
    isModal?: boolean;
}


const ShareSection: React.FC<ShareSectionProps> = ({ file, initialShowCreateForm = false, isModal = false }) => {
    const { t } = useTranslation();
    const [shares, setShares] = useState<ShareListing[]>([]);
    const [loading, setLoading] = useState(true);
    // Not read is not "none": the links that exist may still open the file.
    const [loadFailed, setLoadFailed] = useState(false);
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
    const [shareToDelete, setShareToDelete] = useState<ShareListing | null>(null);

    // Only the newest request may set the list. A reply that arrives after a
    // newer fetch (a quick reload after create/delete) is dropped; switching
    // files remounts this section (key={file.id}), so a reply for the
    // previous file never lands here (PA-108).
    const sharesRequestRef = useRef(0);

    const fetchShares = useEventCallback(async () => {
        const request = ++sharesRequestRef.current;
        setLoading(true);
        try {
            const res = await apiClient.get(apiUrl(routes.fileShares, { ino: file.id }));
            if (request !== sharesRequestRef.current) return;
            if (!Array.isArray(res.data)) throw new Error('The list of shares is not a list');
            setShares(res.data);
            setLoadFailed(false);
        } catch (e) {
            if (request !== sharesRequestRef.current) return;
            console.error('Failed to fetch shares:', e);
            setLoadFailed(true);
        } finally {
            if (request === sharesRequestRef.current) setLoading(false);
        }
    });

    useEffect(() => {
        if (file?.id) {
            fetchShares();
        }

        const handleUpdate = (e: Event) => {
            if ((e as CustomEvent<{ fileId?: number } | null>).detail?.fileId === file?.id) {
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
            const res = await apiClient.post(apiUrl(routes.fileShares, { ino: file.id }), {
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

    const handleDelete = (share: ShareListing) => {
        setShareToDelete(share);
        setDeleteModalOpen(true);
    };

    const confirmDelete = async () => {
        if (!shareToDelete) return;
        try {
            await apiClient.delete(apiUrl(routes.share, { token: shareToDelete.handle }));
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

    const copyToClipboard = async (token: string) => {
        // copyTextToClipboard falls back when navigator.clipboard is missing
        // (plain HTTP) and says whether anything was copied (PA-260).
        if (!(await copyTextToClipboard(`${window.location.origin}/share/${token}`))) {
            alert(t('common.clipboardFailed'));
            return;
        }
        setCopying(token);
        setTimeout(() => setCopying(null), 2000);
    };

    // In modal, we only care about the freshly created link; skip pre-existing list.
    if (isModal) {
        if (!lastCreatedToken && !showCreateForm) setShowCreateForm(true);
    } else {
        if (loading && shares.length === 0 && !loadFailed) return null;
        if (shares.length === 0 && !loadFailed && !showCreateForm && !lastCreatedToken) return null;
    }

    if (isModal) {
        const isDirectory = file.kind === 'Directory';
        return (
            <div className={styles.modalBody}>
                <AnimatePresence mode="wait">
                    {lastCreatedToken ? (
                        <motion.div
                            key="success-modal"
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            className={styles.successCard}
                        >
                            <div className={styles.successIcon}>
                                <Check size={20} />
                            </div>
                            <div className={styles.successText}>
                                <p className={styles.successTitle}>
                                    {String(t('sidebar.linkCreated') || 'Link Created!')}
                                </p>
                                <p className={styles.successMessage}>
                                    {String(t('sidebar.readyToShare') || 'Your sharing link is ready to use.')}
                                </p>
                            </div>

                            <div className={styles.linkBar}>
                                <span className={`ui-text-ellipsis ${styles.linkUrl}`}>
                                    {`${window.location.origin}/share/${lastCreatedToken}`}
                                </span>
                                <button
                                    onClick={() => void copyToClipboard(lastCreatedToken)}
                                    className={`${styles.copyButton} ${(copying === lastCreatedToken) ? styles.copyButtonCopied : styles.copyButtonIdle}`}
                                >
                                    {copying === lastCreatedToken ? <Check size={14} /> : <Copy size={14} />}
                                    <span className={styles.copyLabel}>
                                        {copying === lastCreatedToken ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={`/share/${lastCreatedToken}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={styles.openLinkButton}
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
                            className={styles.formReveal}
                        >
                            <div className={styles.modalFormFields}>
                                <div className={styles.modalToggleRow}>
                                    <LockIcon size={14} className={styles.optionIcon} />
                                    <span className={styles.optionLabel}>{String(t('sidebar.passwordProtection') || 'Password Protection')}</span>
                                    <label className={`switch ${styles.optionSwitch}`}>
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
                                        className={`glass-input ${styles.passwordInput}`}
                                    />
                                )}

                                {isDirectory && (
                                    <>
                                        <div className={styles.modalToggleRow}>
                                            <Pencil size={14} className={styles.optionIcon} />
                                            <div className={styles.optionText}>
                                                <span className={styles.optionLabel}>{t('sidebar.allowWrite')}</span>
                                                <span className={`ui-field-hint ${styles.optionHint}`}>{t('sidebar.allowWriteHint')}</span>
                                            </div>
                                            <label className={`switch ${styles.optionSwitch}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={allowWrite}
                                                    onChange={(e) => setAllowWrite(e.target.checked)}
                                                />
                                                <span className="slider round"></span>
                                            </label>
                                        </div>
                                        <div className={styles.modalToggleRow}>
                                            <Images size={14} className={styles.optionIcon} />
                                            <div className={styles.optionText}>
                                                <span className={styles.optionLabel}>{t('sidebar.allowPhotoMode')}</span>
                                                <span className={`ui-field-hint ${styles.optionHint}`}>{t('sidebar.allowPhotoModeHint')}</span>
                                            </div>
                                            <label className={`switch ${styles.optionSwitch}`}>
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

                                <div className={styles.modalExpiryHeader}>
                                    <Calendar size={14} className={styles.optionIcon} />
                                    <span className={styles.optionLabel}>{String(t('sidebar.expiresIn') || 'Expires In')}</span>
                                </div>
                                <div className={styles.expiryChoices}>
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

                                <div className={styles.modalActions}>
                                    <button
                                        onClick={handleCreate}
                                        disabled={creating}
                                        className={`ui-primary-action ${styles.modalCreateButton}`}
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
        <div className={styles.sidebarBody}>
            <div className={styles.sectionHeader}>
                <h5 className={styles.sectionTitle}>
                    {String(t('sidebar.sharing') || 'Sharing')}
                </h5>
            </div>

            <div className={styles.sectionContent}>
                <AnimatePresence mode="wait">
                    {lastCreatedToken ? (
                        <motion.div
                            key="success"
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            className={styles.successCard}
                        >
                            <div className={styles.successIcon}>
                                <Check size={20} />
                            </div>
                            <div className={styles.successText}>
                                <p className={styles.successTitle}>
                                    {String(t('sidebar.linkCreated') || 'Link Created!')}
                                </p>
                                <p className={styles.successMessage}>
                                    {String(t('sidebar.readyToShare') || 'Your sharing link is ready to use.')}
                                </p>
                            </div>

                            <div className={styles.linkBar}>
                                <span className={`ui-text-ellipsis ${styles.linkUrl}`}>
                                    {`${window.location.origin}/share/${lastCreatedToken}`}
                                </span>
                                <button
                                    onClick={() => void copyToClipboard(lastCreatedToken)}
                                    className={`${styles.copyButton} ${(copying === lastCreatedToken) ? styles.copyButtonCopied : styles.copyButtonIdle}`}
                                >
                                    {copying === lastCreatedToken ? <Check size={14} /> : <Copy size={14} />}
                                    <span className={styles.copyLabel}>
                                        {copying === lastCreatedToken ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={`/share/${lastCreatedToken}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={styles.openLinkButton}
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
                            className={styles.formReveal}
                        >
                            {(() => {
                                const isDirectory = file.kind === 'Directory';
                                return (
                            <div className={styles.createForm}>
                                <div className={styles.fieldGroup}>
                                    <div className={styles.toggleRow}>
                                        <LockIcon size={14} className={styles.optionIcon} />
                                        <span className={styles.optionLabel}>{String(t('sidebar.passwordProtection') || 'Password Protection')}</span>
                                        <label className={`switch ${styles.optionSwitch}`}>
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
                                            className={`glass-input ${styles.passwordInput}`}
                                        />
                                    )}
                                </div>

                                {isDirectory && (
                                    <div className={styles.fieldGroup}>
                                        <div className={styles.toggleRow}>
                                            <Pencil size={14} className={styles.optionIcon} />
                                            <div className={styles.optionText}>
                                                <span className={styles.optionLabel}>{t('sidebar.allowWrite')}</span>
                                                <span className={`ui-field-hint ${styles.optionHint}`}>{t('sidebar.allowWriteHint')}</span>
                                            </div>
                                            <label className={`switch ${styles.optionSwitch}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={allowWrite}
                                                    onChange={(e) => setAllowWrite(e.target.checked)}
                                                />
                                                <span className="slider round"></span>
                                            </label>
                                        </div>
                                        <div className={styles.toggleRow}>
                                            <Images size={14} className={styles.optionIcon} />
                                            <div className={styles.optionText}>
                                                <span className={styles.optionLabel}>{t('sidebar.allowPhotoMode')}</span>
                                                <span className={`ui-field-hint ${styles.optionHint}`}>{t('sidebar.allowPhotoModeHint')}</span>
                                            </div>
                                            <label className={`switch ${styles.optionSwitch}`}>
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

                                <div className={styles.fieldGroup}>
                                    <label className={styles.expiryLabel}>
                                        <Calendar size={12} className={styles.optionIcon} />
                                        {String(t('sidebar.expiresIn') || 'Expires In')}
                                    </label>
                                    <div className={styles.expiryChoices}>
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

                                <div className={styles.formActions}>
                                    <button
                                        onClick={() => setShowCreateForm(false)}
                                        className={`ui-secondary-action ${styles.cancelButton}`}
                                    >
                                        {String(t('common.cancel') || 'Cancel')}
                                    </button>
                                    <button
                                        onClick={handleCreate}
                                        disabled={creating}
                                        className={`ui-primary-action ${styles.createButton}`}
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
                            {!isModal && loadFailed && <ListingFailed loading={loading} onRetry={() => { void fetchShares(); }} />}
                            {isModal ? (
                                <div className={styles.modalListSpacer} />
                            ) : Array.isArray(shares) && shares.length > 0 ? (
                                <div className={`glass ${styles.shareList}`}>
                                    {shares.map((share, idx) => {
                                        const shortToken = (share.token ?? share.handle).substring(0, 10).toUpperCase();
                                        const token = share.token;
                                        return (
                                            <div
                                                key={share.handle}
                                                className={`${styles.shareRow} ${(idx === 0) ? styles.shareRowFirst : styles.shareRowFollowing}`}
                                            >
                                                <div className={styles.shareInfo}>
                                                    <span className={`ui-text-ellipsis ${styles.shareToken}`}>
                                                        {shortToken}
                                                    </span>
                                                    {(share.has_password || share.expires_at || share.allow_write || share.allow_photo_mode) && (
                                                        <span className={styles.shareBadges}>
                                                            {share.has_password && (
                                                                <span className={styles.passwordBadge}>
                                                                    <LockIcon size={10} />
                                                                </span>
                                                            )}
                                                            {share.expires_at && (
                                                                <span
                                                                    title={t('shared.expires')}
                                                                    className={styles.expiryBadge}
                                                                >
                                                                    <Calendar size={10} />
                                                                    <span>{formatExpiry(share.expires_at, t)}</span>
                                                                </span>
                                                            )}
                                                            {share.allow_write && (
                                                                <span className={styles.writeBadge}>
                                                                    <Pencil size={10} />
                                                                </span>
                                                            )}
                                                            {share.allow_photo_mode && (
                                                                <span className={styles.photoModeBadge}>
                                                                    <Images size={10} />
                                                                </span>
                                                            )}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className={styles.shareActions}>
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
                                                                onClick={() => void copyToClipboard(token)}
                                                                className={`ui-pill-action${copying === token ? ' is-done' : ''}`}
                                                                title={String(t('sidebar.copyToClipboard'))}
                                                            >
                                                                {copying === token ? <Check size={12} /> : <Copy size={12} />}
                                                            </button>
                                                        </>
                                                    ) : (
                                                        <span className={styles.otherUserNote}>
                                                            {String(t('sidebar.shareByOtherUser'))}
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
                            ) : loadFailed ? null : (
                                <div className={styles.emptyState}>
                                    <p className={styles.emptyNote}>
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
