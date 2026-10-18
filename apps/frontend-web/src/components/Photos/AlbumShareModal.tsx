import React, { useCallback, useEffect, useState } from 'react';
import { api, apiClient } from '../../lib/api';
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
import { isAlbumPhotoNotWritable, readError } from './photoShared';
import { copyTextToClipboard } from '../../utils/clipboard';
import type { PhotoAlbum } from './AlbumsView';
import styles from './AlbumShareModal.module.css';
import { useModalLayer } from '../../hooks/useModalLayer';

interface AlbumShare {
  token: string;
  has_password: boolean;
  expires_at: number | null;
  created_at: number;
}

interface AlbumShareModalProps {
  open: boolean;
  album: PhotoAlbum;
  apiBasePath: string;
  onClose: () => void;
}

// The callers show their own error when this throws.
const copyText = async (value: string) => {
  if (!(await copyTextToClipboard(value))) throw new Error('copy failed');
};

const AlbumShareModal: React.FC<AlbumShareModalProps> = ({
  open,
  album,
  apiBasePath,
  onClose,
}) => {
  const { t } = useTranslation();
  const modalLayerRef = useModalLayer('all', { onEscape: onClose });
  const [shares, setShares] = useState<AlbumShare[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [expiryDays, setExpiryDays] = useState<number | null>(null);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [deleteToken, setDeleteToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const endpoint = `${apiBasePath}/albums/${album.id}/shares`;

  const loadShares = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await apiClient.get<AlbumShare[]>(endpoint);
      setShares(Array.isArray(data) ? data : []);
    } catch (requestError: unknown) {
      setError(readError(
        requestError,
        t('photos.albums.shareErrors.load'),
      ));
    } finally {
      setLoading(false);
    }
  }, [endpoint, t]);

  useEffect(() => {
    if (!open) return;
    void loadShares();
  }, [loadShares, open]);

  if (!open) return null;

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
      const { data } = await apiClient.post<AlbumShare>(endpoint, {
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
          setError(t('photos.albums.shareErrors.copy'));
        }
      }
    } catch (requestError: unknown) {
      setError(isAlbumPhotoNotWritable(requestError)
        ? t('photos.albums.shareErrors.notWritable')
        : readError(requestError, t('photos.albums.shareErrors.create')));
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
      setError(t('photos.albums.shareErrors.copy'));
    }
  };

  const deleteShare = async () => {
    if (!deleteToken) return;
    try {
      await apiClient.delete(api.fs(`shares/${deleteToken}`));
      setDeleteToken(null);
      await loadShares();
    } catch (requestError: unknown) {
      setError(readError(
        requestError,
        t('photos.albums.shareErrors.delete'),
      ));
    }
  };

  const modal = (
    <div
      ref={modalLayerRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('photos.albums.shareTitle')}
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
              {t('photos.albums.shareTitle')}
            </strong>
            <span className={styles.albumName}>
              {album.title}
            </span>
          </div>
          <button type="button" className="ui-secondary-action" onClick={onClose} aria-label={t('common.close')}>
            <X size={17} />
          </button>
        </header>

        <div className={styles.dialogBody}>
          <div className={styles.linksHeader}>
            <div>
              <strong className={styles.linksTitle}>{t('photos.albums.shareLinks')}</strong>
              <div className={styles.linksHint}>
                {t('photos.albums.shareHint')}
              </div>
            </div>
            <button type="button" className="ui-primary-action" onClick={() => setCreateOpen((current) => !current)}>
              {createOpen ? <X size={16} /> : <Plus size={16} />}
              {createOpen
                ? t('common.cancel')
                : t('photos.albums.createShare')}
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
                {t('photos.albums.createShare')}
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
              {t('photos.albums.noShareLinks')}
            </div>
          )}

          {shares.map((share) => (
            <div
              key={share.token}
              className={styles.shareRow}
            >
              <div className={styles.shareInfo}>
                <div className={`ui-text-ellipsis ${styles.shareUrl}`}>
                  {`${window.location.origin}/share/${share.token}`}
                </div>
                <div className={styles.shareMeta}>
                  {share.has_password && <span><Lock size={11} /> {t('photos.albums.passwordProtected')}</span>}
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

export default AlbumShareModal;
