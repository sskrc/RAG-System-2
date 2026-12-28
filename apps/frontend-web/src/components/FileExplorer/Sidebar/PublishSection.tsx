import React, { useEffect, useRef, useState } from 'react';
import { useEventCallback } from '../../../hooks/useEventCallback';
import { apiClient, errorMessage, isValidPageSlug, publishedPagePath, publishedPageUrl, apiUrl, routes } from '../../../lib/api';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { formatExpiry } from '../../../utils/expiry';
import { Copy, Trash2, Check, ExternalLink, Lock as LockIcon, Calendar } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import type { Inode } from '../../../types';
import PublishDeleteConfirmModal from '../Modals/PublishDeleteConfirmModal';
import ListingFailed from './ListingFailed';
import styles from './PublishSection.module.css';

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
    // Not read is not "none": the pages that exist are still public.
    const [loadFailed, setLoadFailed] = useState(false);
    // Only the newest request may set the list: a slow one from before a page
    // was made would take the page off the screen.
    const requestRef = useRef(0);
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

    useEffect(() => {
        setSlug(slugFromName(file?.name));
    }, [file?.name]);

    const fetchEntries = useEventCallback(async () => {
        if (!file?.id) return;
        const request = ++requestRef.current;
        setLoading(true);
        try {
            const res = await apiClient.get(apiUrl(routes.pages, { query: { inode_id: file.id } }));
            if (request !== requestRef.current) return;
            if (!Array.isArray(res.data)) throw new Error('The list of published pages is not a list');
            setEntries(res.data);
            setLoadFailed(false);
        } catch (e) {
            if (request !== requestRef.current) return;
            console.error('Failed to fetch published pages:', e);
            setLoadFailed(true);
        } finally {
            if (request === requestRef.current) setLoading(false);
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
            await apiClient.post(apiUrl(routes.pages), {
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
            await apiClient.delete(apiUrl(routes.page, { slug: slugToDelete }));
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

    if (!isModal && loading && entries.length === 0 && !loadFailed) return null;
    if (!isModal && entries.length === 0 && !loadFailed && !showCreateForm) return null;

    if (isModal) {
        return (
            <div className={styles.modalRoot}>
                <AnimatePresence mode="wait">
                    {lastCreatedSlug ? (
                        <motion.div
                            key="publish-success"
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
                                    {t('publish.created')}
                                </p>
                                <p className={styles.successMessage}>
                                    {t('publish.readyToShare')}
                                </p>
                            </div>
                            <div className={styles.urlBar}>
                                <span className={`ui-text-ellipsis ${styles.urlText}`}>
                                    {publishedPageUrl(lastCreatedSlug)}
                                </span>
                                <button
                                    onClick={() => void copyUrl(lastCreatedSlug)}
                                    className={`${styles.copyButton} ${(copying === lastCreatedSlug) ? styles.copyButtonCopied : styles.copyButtonIdle}`}
                                >
                                    {copying === lastCreatedSlug ? <Check size={14} /> : <Copy size={14} />}
                                    <span className={styles.copyLabel}>
                                        {copying === lastCreatedSlug ? (t('common.copied') || 'Copied!') : (t('common.copy') || 'Copy')}
                                    </span>
                                </button>
                                <a
                                    href={publishedPagePath(lastCreatedSlug)}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={styles.openLink}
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
                            className={styles.modalForm}
                        >
                            <input
                                value={slug}
                                onChange={(e) => setSlug(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && !creating) { e.preventDefault(); void handlePublish(); }
                                }}
                                placeholder="slug"
                                className={`glass-input ${styles.slugInput}`}
                            />
                            {file.kind === 'Directory' && (
                                <p className="ui-field-hint">{t('publish.folderHint')}</p>
                            )}

                            <div className={styles.optionHeader}>
                                <LockIcon size={14} className={styles.optionIcon} />
                                <span className={styles.optionLabel}>{String(t('sidebar.passwordProtection') || 'Password Protection')}</span>
                                <label className={`switch ${styles.passwordSwitch}`}>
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

                            <div className={styles.optionHeader}>
                                <Calendar size={14} className={styles.optionIcon} />
                                <span className={styles.optionLabel}>{String(t('sidebar.expiresIn') || 'Expires In')}</span>
                            </div>
                            <div className={styles.expiryOptions}>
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

                            {/* The action closes the form, as in the share dialog. */}
                            <div className={styles.modalActions}>
                                <button
                                    onClick={handlePublish}
                                    disabled={creating}
                                    className={`ui-primary-action ${styles.modalPublishButton}`}
                                >
                                    {creating ? (t('common.processing') || 'Processing...') : t('publish.publishAction')}
                                </button>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        );
    }

    return (
        <div className={styles.sidebarRoot}>
            <AnimatePresence mode="wait">
                {showCreateForm ? (
                    <motion.div
                        key="pub-form"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        className={styles.createFormReveal}
                    >
                        <div className={`glass ${styles.createForm}`}>
                            <div className={styles.sidebarSlugRow}>
                                <input
                                    value={slug}
                                    onChange={(e) => setSlug(e.target.value)}
                                    placeholder="slug"
                                    className={`glass-input ${styles.slugInput}`}
                                />
                                <button
                                    onClick={handlePublish}
                                    disabled={creating}
                                    className={`ui-primary-action ${styles.publishButton}`}
                                >
                                    {creating ? (t('common.processing') || 'Processing...') : t('publish.publishAction')}
                                </button>
                            </div>
                            {file.kind === 'Directory' && (
                                <p className="ui-field-hint">{t('publish.folderHint')}</p>
                            )}
                            {!isModal && (
                                <div className={styles.formActions}>
                                    <button onClick={() => setShowCreateForm(false)} className={`ui-secondary-action ${styles.cancelButton}`}>
                                        {t('common.cancel') || 'Cancel'}
                                    </button>
                                </div>
                            )}
                        </div>
                    </motion.div>
                ) : null}
            </AnimatePresence>

            {!isModal && loadFailed && <ListingFailed loading={loading} onRetry={() => { void fetchEntries(); }} />}

            {!isModal && entries.length > 0 && (
                <div className={`glass ${styles.publishedList}`}>
                    {entries.map((p, idx) => {
                        const slugUpper = (p.slug || '').toString().substring(0, 10).toUpperCase();
                        return (
                            <div
                                key={p.slug}
                                className={`${styles.publishedRow} ${(idx === 0) ? styles.publishedRowFirst : styles.publishedRowFollowing}`}
                            >
                                <div className={styles.publishedInfo}>
                                    <div className={styles.slugLine}>
                                        <span className={`ui-text-ellipsis ${styles.slugText}`}>
                                            {slugUpper}
                                        </span>
                                        {(p.has_password || p.expires_at) && (
                                            <span className={styles.badges}>
                                                {p.has_password && (
                                                    <span className={styles.passwordBadge}>
                                                        <LockIcon size={10} />
                                                    </span>
                                                )}
                                                {p.expires_at && (
                                                    <span
                                                        title={t('shared.expires')}
                                                        className={styles.expiryBadge}
                                                    >
                                                        <Calendar size={10} />
                                                        <span>{formatExpiry(p.expires_at, t)}</span>
                                                    </span>
                                                )}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <div className={styles.rowActions}>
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
