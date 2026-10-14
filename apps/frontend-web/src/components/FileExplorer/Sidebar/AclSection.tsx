import React from 'react';
import { Shield, Edit } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Inode } from '../../../types';
import styles from './AclSection.module.css';

interface AclSectionProps {
    file: Inode;
    onEdit: () => void;
}

const AclSection: React.FC<AclSectionProps> = ({ file, onEdit }) => {
    const { t } = useTranslation();

    const renderPermBadge = (perm: string) => (
        <span
            key={perm}
            className={styles.permBadge}
        >
            {perm[0]}
        </span>
    );

    return (
        <div>
            <div className={styles.header}>
                <div className={styles.titleGroup}>
                    <Shield size={16} />
                    <h5 className={styles.title}>{t('sidebar.aclTitle')}</h5>
                </div>
                <button
                    onClick={onEdit}
                    className={`glass ${styles.editButton}`}
                    title={t('sidebar.editAcl')}
                >
                    <Edit size={12} />
                </button>
            </div>

            <div className={`glass ${styles.aclPanel}`}>
                <div className={styles.ownerRow}>
                    <span className={styles.ownerLabel}>
                        {t('sidebar.ownerUid', { uid: file.owner_uid })}
                    </span>
                </div>
                <div className={styles.divider} />
                {file.acl?.entries && Object.entries(file.acl.entries).length > 0 ? (
                    Object.entries(file.acl.entries).map(([user, perms]) => (
                        <div key={user} className={styles.entryRow}>
                            <span className={styles.entryUser}>{user === "*" ? t('sidebar.everyone') : t('sidebar.uid', { uid: user })}</span>
                            <div className={styles.entryPerms}>
                                {(perms as string[]).map(renderPermBadge)}
                            </div>
                        </div>
                    ))
                ) : (
                    <p className={styles.emptyNote}>{t('sidebar.noAcl')}</p>
                )}
                <div className={styles.inheritSettings}>
                    <div className={styles.inheritRow}>
                        <span>{t('sidebar.inheritParents')}:</span>
                        <span className={`${file.acl?.inherit ? styles.inheritValueYes : styles.inheritValueNo}`}>{file.acl?.inherit ? t('sidebar.yes') : t('sidebar.no')}</span>
                    </div>
                    {file.kind === 'Directory' && (
                        <div className={styles.inheritRow}>
                            <span>{t('sidebar.inheritOwner')}:</span>
                            <span className={`${file.acl?.inherit_owner ? styles.inheritValueYes : styles.inheritValueNo}`}>{file.acl?.inherit_owner ? t('sidebar.yes') : t('sidebar.no')}</span>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default AclSection;
