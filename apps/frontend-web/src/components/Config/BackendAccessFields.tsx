import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Shield, Trash2 } from 'lucide-react';
import type { BackendConfig, BackendPermission } from '../../types/config';
import { randomUUID } from '../../utils/randomId';

/**
 * Owner and ACL of an `fs` / `gdrive` backend. Neither keeps them per entry,
 * so every entry carries these; unset, the backend is root's with an empty
 * ACL and only admins see it (security-review-2026-10-06.md SR-17).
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
    <div className="config-card" style={{ borderRadius: 'var(--radius-4)', background: 'var(--bar-sunken)', border: '1px solid var(--border-color)', marginTop: 'var(--space-6)' }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>
        <Shield size={16} style={{ color: 'var(--info)' }} /> {t('setup.backend.access')}
      </label>
      <div className="ui-field-hint" style={{ marginBottom: 'var(--space-6)' }}>{t('setup.backend.accessHint')}</div>
      <div className="config-grid-260" style={{ display: 'grid', gap: 'var(--space-6)', marginBottom: 'var(--space-6)' }}>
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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        {rows.length === 0 && <div className="ui-field-hint">{t('setup.backend.noAclEntries')}</div>}
        {rows.map((row) => (
          <div key={row.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-5)' }}>
            <input
              type="text"
              value={row.principal}
              onChange={(e) => update(rows.map((r) => (r.id === row.id ? { ...r, principal: e.target.value } : r)))}
              className="glass-input"
              placeholder={t('setup.backend.aclPrincipalPlaceholder')}
              aria-label={t('setup.backend.aclPrincipalPlaceholder')}
              style={{ flex: '0 1 10rem', minWidth: 0 }}
            />
            {PERMISSIONS.map((permission) => (
              <label key={permission} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', fontSize: 'var(--text-2)', cursor: 'pointer' }}>
                <input type="checkbox" checked={row.permissions.includes(permission)} onChange={() => togglePermission(row.id, permission)} />
                {t(`acl.permissions.${permission}`)}
              </label>
            ))}
            <button
              type="button"
              onClick={() => update(rows.filter((r) => r.id !== row.id))}
              aria-label={t('setup.backend.removeAclEntry')}
              title={t('setup.backend.removeAclEntry')}
              style={{ padding: 'var(--space-3)', background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer' }}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        <div>
          <button
            type="button"
            className="config-add-button"
            onClick={() => update([...rows, { id: randomUUID(), principal: '', permissions: ['Read'] }])}
            style={{ padding: 'var(--space-4) var(--space-6)', background: 'var(--info-soft)', border: 'none', borderRadius: 'var(--radius-2)', color: 'var(--info)', cursor: 'pointer', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}
          >
            <Plus size={14} /> {t('setup.backend.addAclEntry')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default BackendAccessFields;
