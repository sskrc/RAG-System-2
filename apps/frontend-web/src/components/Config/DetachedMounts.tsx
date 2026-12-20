import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Cloud, Folder, Trash2, Unplug } from 'lucide-react';
import { apiClient, errorMessage, apiUrl, routes } from '../../lib/api';
import { watchUserNews } from '../../lib/userNews';
import ConfirmDialog from '../common/ConfirmDialog';
import styles from './DetachedMounts.module.css';

/** One external mount, as `GET /api/fs/admin/mounts` lists it. */
interface MountListing {
  id: number;
  config_id: string;
  kind: 'local_dir' | 'drive';
  attached: boolean;
  /** How many entries the tree keeps for it. */
  entries: number;
}

/**
 * The mounts the settings no longer name. Their entries stay in the tree,
 * with the shares, pages and photos that refer to them, so that naming the
 * mount again brings everything back. Removing one here takes those entries
 * away for good; the host folder's and the Drive's own files stay
 * (architecture-review-2026-10-16.md 段 S13f).
 *
 * `reloadKey` changes when the settings are saved: a mount dropped by the
 * save shows up here then. Another admin's save or removal is heard as the
 * settings' news (code-leftovers-2026-12-20.md L12). Shown only in the
 * runtime settings, where there is a session to hear it with.
 */
const DetachedMounts: React.FC<{ reloadKey: number }> = ({ reloadKey }) => {
  const { t } = useTranslation();
  const [mounts, setMounts] = useState<MountListing[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<MountListing | null>(null);
  const [removedCount, setRemovedCount] = useState(0);
  const [heard, setHeard] = useState(0);

  useEffect(() => watchUserNews({
    onItem: (item) => {
      if (item.type === 'settings') setHeard((count) => count + 1);
    },
    onResync: () => setHeard((count) => count + 1),
  }), []);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<MountListing[]>(apiUrl(routes.adminMounts))
      .then(({ data }) => {
        if (cancelled) return;
        setMounts(data.filter((mount) => !mount.attached));
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e, t('setup.backend.detachedLoadFailed')));
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey, removedCount, heard, t]);

  const remove = async (mount: MountListing) => {
    try {
      await apiClient.delete(apiUrl(routes.adminMount, { id: mount.id }));
      setPending(null);
      setRemovedCount((count) => count + 1);
    } catch (e: unknown) {
      setPending(null);
      setError(errorMessage(e, t('setup.backend.detachedRemoveFailed')));
    }
  };

  if (mounts.length === 0 && !error) return null;

  return (
    <div className={`config-card ${styles.card}`}>
      <div className={styles.title}>
        <Unplug size={16} className={styles.titleIcon} /> {t('setup.backend.detachedTitle')}
      </div>
      <p className={`ui-field-hint ${styles.hint}`}>{t('setup.backend.detachedHint')}</p>
      {error && <p className={styles.error}>{error}</p>}
      <ul className={styles.list}>
        {mounts.map((mount) => (
          <li key={mount.id} className={styles.row}>
            {mount.kind === 'drive' ? <Cloud size={16} className={styles.kindIcon} /> : <Folder size={16} className={styles.kindIcon} />}
            <span className={`ui-text-ellipsis ${styles.name}`}>{mount.config_id}</span>
            <span className={styles.entries}>{t('setup.backend.detachedEntries', { count: mount.entries })}</span>
            <button
              type="button"
              onClick={() => setPending(mount)}
              aria-label={t('setup.backend.detachedRemove', { name: mount.config_id })}
              title={t('setup.backend.detachedRemove', { name: mount.config_id })}
              className={styles.removeButton}
            >
              <Trash2 size={16} />
            </button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        isOpen={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={() => (pending ? remove(pending) : undefined)}
        icon={<Trash2 size={24} />}
        title={t('setup.backend.detachedConfirmTitle')}
        message={
          <>
            <strong>{pending?.config_id}</strong>
            <br />
            {t('setup.backend.detachedConfirmMessage', { count: pending?.entries ?? 0 })}
          </>
        }
      />
    </div>
  );
};

export default DetachedMounts;
