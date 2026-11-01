import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Shield, Trash2 } from 'lucide-react';
import type { BackendConfig, BackendPermission } from '../../types/config';
import { randomUUID } from '@rag-system/ui-kit/utils/randomId';
import styles from './BackendAccessFields.module.css';

/**
 * Owner and ACL of an `fs` / `gdrive` backend. Neither keeps them per entry,
 * so every entry carries these; unset, the backend is root's with an empty
 * ACL and only admins see it (security-review-fixes-2026-10-06.md SR-17).
 */

/** What the form offers. `Admin` (changing the ACL) has no use here: the
 * backend refuses per-entry ACL changes. */
const PERMISSIONS: BackendPermission[] = ['Read', 'Write', 'Execute', 'Delete'];

interface AclRow {
  id: string;
  principal: string;
  permissions: BackendPermission[];
}

const rowsFrom = (acl: BackendConfig['acl']): AclRow[] =>
  Object.entries(acl ?? {}).map(([principal, permissions]) => ({ id: randomUUID(), principal, permissions }));

/** The rows as the backend's map; a row without a principal is not sent. */
const aclFrom = (rows: AclRow[]): Record<string, BackendPermission[]> | null => {
  const entries = rows
    .map((row) => [row.principal.trim(), row.permissions] as const)
    .filter(([principal]) => principal.length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : null;
};

const parseId = (value: string): number | null => {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? null : parsed;
};

interface Props {
  backend: BackendConfig;
  onChange: (field: 'owner_uid' | 'owner_gid' | 'acl', value: unknown) => void;
}

const BackendAccessFields: React.FC<Props> = ({ backend, onChange }) => {
  const { t } = useTranslation();
  // Rows keep their place and an unfinished principal while it is typed;
  // the backend's map is written from them on every change. `source` is the
  // map they stand for: another one (a backend removed above moved this one
  // into its place, or the settings were loaded again) starts them over.
  const [editing, setEditing] = useState(() => ({ rows: rowsFrom(backend.acl), source: backend.acl }));
  if (editing.source !== backend.acl) {
    setEditing({ rows: rowsFrom(backend.acl), source: backend.acl });
  }
  const rows = editing.rows;

  const update = (next: AclRow[]) => {
    const acl = aclFrom(next);
    setEditing({ rows: next, source: acl });
    onChange('acl', acl);
  };
  const togglePermission = (id: string, permission: BackendPermission) =>
    update(
      rows.map((row) =>
        row.id !== id
          ? row
          : {
              ...row,
              permissions: row.permissions.includes(permission)
                ? row.permissions.filter((p) => p !== permission)
                : [...row.permissions, permission],
            },
      ),
    );

  return (
    <div className={`config-card ${styles.accessCard}`}>
      <label className={styles.accessTitle}>
        <Shield size={16} className={styles.accessIcon} /> {t('setup.backend.access')}
      </label>
      <div className={`ui-field-hint ${styles.accessHint}`}>{t('setup.backend.accessHint')}</div>
      <div className={`config-grid-260 ${styles.ownerGrid}`}>
        <div>
          <label className="ui-field-label ui-field-label--sub">{t('setup.backend.ownerUid')}</label>
          <input
            type="number"
            min={0}
            value={backend.owner_uid ?? ''}
            onChange={(e) => onChange('owner_uid', parseId(e.target.value))}
            className="glass-input"
            placeholder={t('setup.backend.ownerUidPlaceholder')}
          />
        </div>
        <div>
          <label className="ui-field-label ui-field-label--sub">{t('setup.backend.ownerGid')}</label>
          <input
            type="number"
            min={0}
            value={backend.owner_gid ?? ''}
            onChange={(e) => onChange('owner_gid', parseId(e.target.value))}
            className="glass-input"
            placeholder={t('setup.backend.ownerGidPlaceholder')}
          />
        </div>
      </div>
      <label className="ui-field-label ui-field-label--sub">{t('setup.backend.acl')}</label>
      <div className={styles.aclList}>
        {rows.length === 0 && <div className="ui-field-hint">{t('setup.backend.noAclEntries')}</div>}
        {rows.map((row) => (
          <div key={row.id} className={styles.aclRow}>
            <input
              type="text"
              value={row.principal}
              onChange={(e) => update(rows.map((r) => (r.id === row.id ? { ...r, principal: e.target.value } : r)))}
              className={`glass-input ${styles.principalInput}`}
              placeholder={t('setup.backend.aclPrincipalPlaceholder')}
              aria-label={t('setup.backend.aclPrincipalPlaceholder')}
            />
            {PERMISSIONS.map((permission) => (
              <label key={permission} className={styles.permissionToggle}>
                <input type="checkbox" checked={row.permissions.includes(permission)} onChange={() => togglePermission(row.id, permission)} />
                {t(`acl.permissions.${permission}`)}
              </label>
            ))}
            <button
              type="button"
              onClick={() => update(rows.filter((r) => r.id !== row.id))}
              aria-label={t('setup.backend.removeAclEntry')}
              title={t('setup.backend.removeAclEntry')}
              className={styles.removeEntryButton}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        <div>
          <button
            type="button"
            className={`config-add-button ${styles.addEntryButton}`}
            onClick={() => update([...rows, { id: randomUUID(), principal: '', permissions: ['Read'] }])}
          >
            <Plus size={14} /> {t('setup.backend.addAclEntry')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default BackendAccessFields;
