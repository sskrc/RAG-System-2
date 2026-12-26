import React, { useCallback, useEffect, useState } from 'react';
import { apiClient, apiUrl, routes } from '../../lib/api';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  Calendar,
  Check,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Lock,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import ShareDeleteConfirmModal from '../FileExplorer/Modals/ShareDeleteConfirmModal';
import { readError } from '../Photos/photoShared';
import { copyTextToClipboard } from '../../utils/clipboard';
import styles from './LinkShareModal.module.css';
import { useModalLayer } from '../../hooks/useModalLayer';
import { ownShareListings, type OwnShareListing } from '../../utils/shareLinks';

export interface LinkShareModalProps {
  /** The dialog's heading (what is shared, as a kind: an album, a conversation). */
  title: string;
  /** What is shared, by its name. */
  subject: string;
  /** What a link gives whoever opens it. */
  hint: string;
  /** The owner's links of it: GET lists them, POST makes one. */
  endpoint: string;
  /** The words for a refusal to make a link that is the subject's own, when there is one. */
  createRefusal?: (error: unknown) => string | null;
  /** Goes up when the links changed elsewhere: they are read again (code-leftovers-2026-12-20.md L11). */
  reloadKey?: number;
  onClose: () => void;
}

// The callers show their own error when this throws.
const copyText = async (value: string) => {
  if (!(await copyTextToClipboard(value))) throw new Error('copy failed');
};

/**
 * The links of one thing that is shared by link (`/share/<token>`): a photo
 * album, a conversation of the AI chat (chat-share-link-2026-11-22.md). Each
 * may carry a password and an expiry; a new one is copied as it is made.
 */
const LinkShareModal: React.FC<LinkShareModalProps> = ({
  title,
  subject,
  hint,
  endpoint,
  createRefusal,
  reloadKey = 0,
  onClose,
}) => {
  const { t } = useTranslation();
  const modalLayerRef = useModalLayer('all', { onEscape: onClose });
  const [shares, setShares] = useState<OwnShareListing[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [expiryDays, setExpiryDays] = useState<number | null>(null);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [deleteToken, setDeleteToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadShares = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await apiClient.get(endpoint);
      setShares(ownShareListings(data));
    } catch (requestError: unknown) {
      setError(readError(
        requestError,
        t('share.errors.load'),
      ));
    } finally {
      setLoading(false);
    }
  }, [endpoint, t]);

  useEffect(() => {
    void loadShares();
  }, [loadShares, reloadKey]);

  const resetForm = () => {
    setUsePassword(false);
    setPassword('');
    setExpiryDays(null);
    setCreateOpen(false);
  };

  const createShare = async () => {
    setCreating(true);
    setError(null);
    try {
      const { data } = await apiClient.post<{ token?: string }>(endpoint, {
        password: usePassword ? password : null,
        expires_in_seconds: expiryDays == null ? null : expiryDays * 24 * 60 * 60,
      });
      resetForm();
      await loadShares();
      const token = data?.token;
      if (token) {
        try {
          await copyText(`${window.location.origin}/share/${token}`);
          setCopiedToken(token);
          window.setTimeout(() => setCopiedToken(null), 2000);
        } catch {
          setError(t('share.errors.copy'));
        }
      }
    } catch (requestError: unknown) {
      setError(createRefusal?.(requestError) ?? readError(requestError, t('share.errors.create')));
    } finally {
      setCreating(false);
    }
  };

  const copyShare = async (token: string) => {
    try {
      await copyText(`${window.location.origin}/share/${token}`);
      setCopiedToken(token);
      window.setTimeout(() => setCopiedToken(null), 2000);
    } catch {
      setError(t('share.errors.copy'));
    }
  };

  const deleteShare = async () => {
    if (!deleteToken) return;
    try {
      await apiClient.delete(apiUrl(routes.share, { token: deleteToken }));
      setDeleteToken(null);
      await loadShares();
    } catch (requestError: unknown) {
      setError(readError(
        requestError,
        t('share.errors.delete'),
      ));
    }
  };

  const modal = (
    <div
      ref={modalLayerRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className={styles.backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className={`glass ${styles.dialog}`}
      >
        <header className={styles.header}>
          <span className={styles.headerIcon}>
            <Link2 size={20} />
          </span>
          <div className={styles.headerText}>
            <strong className={styles.title}>
              {title}
            </strong>
            <span className={styles.albumName}>
              {subject}
            </span>
          </div>
          <button type="button" className="ui-secondary-action" onClick={onClose} aria-label={t('common.close')}>
            <X size={17} />
          </button>
        </header>

        <div className={styles.dialogBody}>
          <div className={styles.linksHeader}>
            <div>
              <strong className={styles.linksTitle}>{t('share.links')}</strong>
              <div className={styles.linksHint}>
                {hint}
              </div>
            </div>
            <button type="button" className={`${createOpen ? 'ui-secondary-action' : 'ui-primary-action'} ${styles.createToggle}`} onClick={() => setCreateOpen((current) => !current)}>
              {createOpen ? <X size={16} /> : <Plus size={16} />}
              {createOpen
                ? t('common.cancel')
                : t('share.createLink')}
            </button>
          </div>

          {createOpen && (
            <div className={styles.createForm}>
              <label className={styles.passwordToggle}>
                <Lock size={15} color="var(--accent-primary)" />
                {t('sidebar.passwordProtection')}
                <input
                  type="checkbox"
                  checked={usePassword}
                  onChange={(event) => setUsePassword(event.target.checked)}
                  className={styles.passwordCheckbox}
                />
              </label>
              {usePassword && (
                <input
                  type="password"
                  className="glass-input"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={t('sidebar.optionalPassword')}
                  autoComplete="new-password"
                />
              )}

              <div>
                <div className={styles.expiryLabel}>
                  <Calendar size={14} />
                  {t('sidebar.expiresIn')}
                </div>
                <div className={styles.expiryOptions}>
                  {[
                    { label: '24h', value: 1 },
                    { label: '7d', value: 7 },
                    { label: '30d', value: 30 },
                    { label: t('sidebar.noExpiry'), value: null },
                  ].map((option) => (
                    <button
                      type="button"
                      key={option.value ?? 'never'}
                      className={`${expiryDays === option.value ? 'ui-primary-action' : 'ui-secondary-action'} ${styles.expiryOption}`}
                      onClick={() => setExpiryDays(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className={`ui-primary-action ${styles.createSubmit}`}
                disabled={creating || (usePassword && !password)}
                onClick={() => void createShare()}
              >
                {creating ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />}
                {t('share.createLink')}
              </button>
            </div>
          )}

          {error && (
            <div className={styles.errorBanner}>
              {error}
            </div>
          )}

          {loading && shares.length === 0 && (
            <div className={styles.loadingState}>
              <Loader2 size={21} className="animate-spin" />
            </div>
          )}

          {!loading && shares.length === 0 && !createOpen && (
            <div className={styles.noLinks}>
              {t('share.noLinks')}
            </div>
          )}

          {shares.map((share) => (
            <div
              key={share.handle}
              className={styles.shareRow}
            >
              <div className={styles.shareInfo}>
                <div className={`ui-text-ellipsis ${styles.shareUrl}`}>
                  {`${window.location.origin}/share/${share.token}`}
                </div>
                <div className={styles.shareMeta}>
                  {share.has_password && <span><Lock size={11} /> {t('share.passwordProtected')}</span>}
                  <span>
                    <Calendar size={11} />{' '}
                    {share.expires_at
                      ? new Date(share.expires_at * 1000).toLocaleString()
                      : t('sidebar.noExpiry')}
                  </span>
                </div>
              </div>
              <div className={styles.shareActions}>
                <a
                  href={`/share/${share.token}`}
                  target="_blank"
                  rel="noreferrer"
                  className={`ui-secondary-action ${styles.openLink}`}
                  aria-label={t('common.open')}
                >
                  <ExternalLink size={15} />
                </a>
                <button
                  type="button"
                  className={`ui-secondary-action ${styles.copyButton}`}
                  onClick={() => void copyShare(share.token)}
                  aria-label={t('sidebar.copyToClipboard')}
                >
                  {copiedToken === share.token ? <Check size={15} color="var(--success)" /> : <Copy size={15} />}
                </button>
                <button
                  type="button"
                  className={`ui-secondary-action ${styles.deleteButton}`}
                  onClick={() => setDeleteToken(share.token)}
                  aria-label={t('sidebar.deleteShare')}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );

  return (
    <>
      {createPortal(modal, document.body)}
      <ShareDeleteConfirmModal
        isOpen={deleteToken != null}
        token={deleteToken ?? ''}
        onClose={() => setDeleteToken(null)}
        onConfirm={() => void deleteShare()}
      />
    </>
  );
};

export default LinkShareModal;
