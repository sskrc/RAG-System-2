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
                padding: '2px 6px',
                borderRadius: '4px',
                background: 'var(--accent-soft)',
                color: 'var(--accent-primary)',
                fontSize: '10px',
                fontWeight: 600
            }}
        >
            {perm[0]}
        </span>
    );

    return (
        <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--accent-primary)' }}>
                    <Shield size={16} />
                    <h5 style={{ fontSize: '13px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('sidebar.aclTitle')}</h5>
                </div>
                <button
                    onClick={onEdit}
                    className="glass"
                    style={{
                        padding: '4px 8px', borderRadius: '4px', cursor: 'pointer',
                        border: '1px solid var(--border-color)', background: 'var(--surface-hover)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)'
                    }}
                    title={t('sidebar.editAcl')}
                >
                    <Edit size={12} />
                </button>
            </div>

            <div className="glass" style={{ padding: '12px', background: 'rgba(0,0,0,0.2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '12px' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>
                        {t('sidebar.ownerUid', { uid: file.owner_uid })}
                    </span>
                </div>
                <div style={{ margin: '8px -12px 10px -12px', borderTop: '1px solid var(--border-color)' }} />
                {file.acl?.entries && Object.entries(file.acl.entries).length > 0 ? (
                    Object.entries(file.acl.entries).map(([user, perms]) => (
                        <div key={user} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '12px' }}>
                            <span style={{ color: 'var(--text-secondary)' }}>{user === "*" ? t('sidebar.everyone') : t('sidebar.uid', { uid: user })}</span>
                            <div style={{ display: 'flex', gap: '4px' }}>
                                {(perms as string[]).map(renderPermBadge)}
                            </div>
                        </div>
                    ))
                ) : (
                    <p style={{ fontSize: '12px', color: 'var(--text-muted)', textAlign: 'center' }}>{t('sidebar.noAcl')}</p>
                )}
                <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: '1px solid var(--border-color)', fontSize: '11px', color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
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
