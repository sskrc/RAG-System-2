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
import { readError } from './photoShared';
import type { PhotoAlbum } from './AlbumsView';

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

const copyText = async (value: string) => {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const input = document.createElement('textarea');
  input.value = value;
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.appendChild(input);
  input.select();
  document.execCommand('copy');
  input.remove();
};

const AlbumShareModal: React.FC<AlbumShareModalProps> = ({
  open,
  album,
  apiBasePath,
  onClose,
}) => {
  const { t } = useTranslation();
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
        t('photos.albums.shareErrors.load', 'Failed to load share links'),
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
          setError(t('photos.albums.shareErrors.copy', 'Failed to copy share link'));
        }
      }
    } catch (requestError: unknown) {
      setError(readError(
        requestError,
        t('photos.albums.shareErrors.create', 'Failed to create share link'),
      ));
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
      setError(t('photos.albums.shareErrors.copy', 'Failed to copy share link'));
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
        t('photos.albums.shareErrors.delete', 'Failed to delete share link'),
      ));
    }
  };

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('photos.albums.shareTitle', 'Share album')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-overlay)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'var(--space-6)',
        background: 'var(--overlay-scrim)',
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="glass"
        style={{
          width: 'min(560px, 100%)',
          maxHeight: 'min(760px, 92vh)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: 'var(--radius-3)',
          border: '1px solid var(--border-color)',
        }}
      >
        <header style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', padding: 'var(--space-6)', borderBottom: '1px solid var(--border-color)' }}>
          <span style={{ width: 38, height: 38, borderRadius: 'var(--radius-2)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-primary)', background: 'var(--accent-soft)', flexShrink: 0 }}>
            <Link2 size={20} />
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <strong style={{ display: 'block', fontSize: 'var(--text-4)' }}>
              {t('photos.albums.shareTitle', 'Share album')}
            </strong>
            <span style={{ display: 'block', marginTop: 'var(--space-1)', color: 'var(--text-muted)', fontSize: 'var(--text-2)', overflowWrap: 'anywhere' }}>
              {album.title}
            </span>
          </div>
          <button type="button" className="ui-secondary-action" onClick={onClose} aria-label={t('common.close', 'Close')}>
            <X size={17} />
          </button>
        </header>

        <div style={{ overflowY: 'auto', padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-4)' }}>
            <div>
              <strong style={{ fontSize: 'var(--text-3)' }}>{t('photos.albums.shareLinks', 'Share links')}</strong>
              <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', marginTop: 'var(--space-1)' }}>
                {t('photos.albums.shareHint', 'Only photos in this album are visible.')}
              </div>
            </div>
            <button type="button" className="ui-primary-action" onClick={() => setCreateOpen((current) => !current)}>
              {createOpen ? <X size={16} /> : <Plus size={16} />}
              {createOpen
                ? t('common.cancel', 'Cancel')
                : t('photos.albums.createShare', 'Create link')}
            </button>
          </div>

          {createOpen && (
            <div style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', borderRadius: 'var(--radius-2)', border: '1px solid var(--border-color)', background: 'var(--surface-color)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>
                <Lock size={15} color="var(--accent-primary)" />
                {t('sidebar.passwordProtection', 'Password protection')}
                <input
                  type="checkbox"
                  checked={usePassword}
                  onChange={(event) => setUsePassword(event.target.checked)}
                  style={{ marginLeft: 'auto' }}
                />
              </label>
              {usePassword && (
                <input
                  type="password"
                  className="glass-input"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={t('sidebar.optionalPassword', 'Password')}
                  autoComplete="new-password"
                />
              )}

              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-4)', color: 'var(--text-muted)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>
                  <Calendar size={14} />
                  {t('sidebar.expiresIn', 'Expires in')}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 'var(--space-3)' }}>
                  {[
                    { label: '24h', value: 1 },
                    { label: '7d', value: 7 },
                    { label: '30d', value: 30 },
                    { label: t('sidebar.noExpiry', 'Never'), value: null },
                  ].map((option) => (
                    <button
                      type="button"
                      key={option.value ?? 'never'}
                      className={expiryDays === option.value ? 'ui-primary-action' : 'ui-secondary-action'}
                      onClick={() => setExpiryDays(option.value)}
                      style={{ justifyContent: 'center', minWidth: 0, padding: 'var(--space-3) var(--space-2)' }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className="ui-primary-action"
                disabled={creating || (usePassword && !password)}
                onClick={() => void createShare()}
                style={{ alignSelf: 'flex-end' }}
              >
                {creating ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />}
                {t('photos.albums.createShare', 'Create link')}
              </button>
            </div>
          )}

          {error && (
            <div style={{ padding: 'var(--space-4) var(--space-5)', borderRadius: 'var(--radius-2)', color: 'var(--danger)', background: 'var(--danger-soft)' }}>
              {error}
            </div>
          )}

          {loading && shares.length === 0 && (
            <div style={{ padding: 'var(--space-8)', textAlign: 'center', color: 'var(--text-muted)' }}>
              <Loader2 size={21} className="animate-spin" />
            </div>
          )}

          {!loading && shares.length === 0 && !createOpen && (
            <div style={{ padding: 'var(--space-9) var(--space-5)', textAlign: 'center', color: 'var(--text-muted)' }}>
              {t('photos.albums.noShareLinks', 'No share links yet')}
            </div>
          )}

          {shares.map((share) => (
            <div
              key={share.token}
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) auto',
                alignItems: 'center',
                gap: 'var(--space-4)',
                padding: 'var(--space-5)',
                borderRadius: 'var(--radius-2)',
                border: '1px solid var(--border-color)',
                background: 'var(--surface-color)',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div className="ui-text-ellipsis" style={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 'var(--text-2)' }}>
                  {`${window.location.origin}/share/${share.token}`}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap', marginTop: 'var(--space-2)', color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                  {share.has_password && <span><Lock size={11} /> {t('photos.albums.passwordProtected', 'Password')}</span>}
                  <span>
                    <Calendar size={11} />{' '}
                    {share.expires_at
                      ? new Date(share.expires_at * 1000).toLocaleString()
                      : t('sidebar.noExpiry', 'Never')}
                  </span>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                <a
                  href={`/share/${share.token}`}
                  target="_blank"
                  rel="noreferrer"
                  className="ui-secondary-action"
                  aria-label={t('common.open', 'Open')}
                  style={{ padding: 'var(--space-3)', textDecoration: 'none' }}
                >
                  <ExternalLink size={15} />
                </a>
                <button
                  type="button"
                  className="ui-secondary-action"
                  onClick={() => void copyShare(share.token)}
                  aria-label={t('sidebar.copyToClipboard', 'Copy')}
                  style={{ padding: 'var(--space-3)' }}
                >
                  {copiedToken === share.token ? <Check size={15} color="var(--success)" /> : <Copy size={15} />}
                </button>
                <button
                  type="button"
                  className="ui-secondary-action"
                  onClick={() => setDeleteToken(share.token)}
                  aria-label={t('sidebar.deleteShare', 'Delete share')}
                  style={{ padding: 'var(--space-3)', color: 'var(--danger)' }}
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
