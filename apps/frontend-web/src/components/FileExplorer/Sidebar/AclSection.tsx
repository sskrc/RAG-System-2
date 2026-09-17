import React from 'react';
import { Shield, Edit } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../../../types';

interface AclSectionProps {
    file: Inode;
    onEdit: () => void;
}

const AclSection: React.FC<AclSectionProps> = ({ file, onEdit }) => {
    const { t } = useTranslation();

    const renderPermBadge = (perm: string) => (
        <span
            key={perm}
            style={{
                padding: 'var(--space-1) var(--space-3)',
                borderRadius: 'var(--radius-1)',
                background: 'var(--accent-soft)',
                color: 'var(--accent-primary)',
                fontSize: 'var(--text-1)',
                fontWeight: 'var(--weight-semibold)'
            }}
        >
            {perm[0]}
        </span>
    );

    return (
        <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-5)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--accent-primary)' }}>
                    <Shield size={16} />
                    <h5 style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('sidebar.aclTitle')}</h5>
                </div>
                <button
                    onClick={onEdit}
                    className="glass"
                    style={{
                        padding: 'var(--space-2) var(--space-4)',
                        borderRadius: 'var(--radius-1)',
                        cursor: 'pointer',
                        background: 'var(--surface-hover)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--text-secondary)',
                    }}
                    title={t('sidebar.editAcl')}
                >
                    <Edit size={12} />
                </button>
            </div>

            <div className="glass" style={{ padding: 'var(--space-5)', background: 'var(--bar-sunken)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-4)', fontSize: 'var(--text-2)' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>
                        {t('sidebar.ownerUid', { uid: file.owner_uid })}
                    </span>
                </div>
                <div style={{ margin: 'var(--space-4) -12px var(--space-4) -12px', borderTop: '1px solid var(--border-color)' }} />
                {file.acl?.entries && Object.entries(file.acl.entries).length > 0 ? (
                    Object.entries(file.acl.entries).map(([user, perms]) => (
                        <div key={user} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-4)', fontSize: 'var(--text-2)' }}>
                            <span style={{ color: 'var(--text-secondary)' }}>{user === "*" ? t('sidebar.everyone') : t('sidebar.uid', { uid: user })}</span>
                            <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                {(perms as string[]).map(renderPermBadge)}
                            </div>
                        </div>
                    ))
                ) : (
                    <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textAlign: 'center' }}>{t('sidebar.noAcl')}</p>
                )}
                <div style={{ marginTop: 'var(--space-4)', paddingTop: 'var(--space-4)', borderTop: '1px solid var(--border-color)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>{t('sidebar.inheritParents')}:</span>
                        <span style={{ color: file.acl?.inherit ? 'var(--success)' : 'var(--danger)' }}>{file.acl?.inherit ? t('sidebar.yes') : t('sidebar.no')}</span>
                    </div>
                    {file.kind === 'Directory' && (
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>{t('sidebar.inheritOwner')}:</span>
                            <span style={{ color: file.acl?.inherit_owner ? 'var(--success)' : 'var(--danger)' }}>{file.acl?.inherit_owner ? t('sidebar.yes') : t('sidebar.no')}</span>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default AclSection;
