import React, { useId, useState } from 'react';
import { X, Plus, Trash2, Save } from 'lucide-react';
import { apiClient, errorMessage, apiUrl, routes } from '../../../lib/api';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import styles from './AclEditor.module.css';
import { useModalLayer } from '../../../hooks/useModalLayer';

interface AclEntry {
    uid: string;
    permissions: string[];
}

interface AclEditorProps {
    fileId: number;
    initialAcl: {
        entries: Record<string, string[]>;
        inherit: boolean;
        inherit_owner: boolean;
    };
    ownerUid: number;
    ownerGid: number;
    isDir: boolean;
    isAdmin: boolean;
    onClose: () => void;
    onSave: () => void;
}

const AclEditor: React.FC<AclEditorProps> = ({ fileId, initialAcl, ownerUid, ownerGid, isDir, isAdmin, onClose, onSave }) => {
    const { t } = useTranslation();
    const modalLayerRef = useModalLayer('all', { onEscape: onClose });
    const titleId = useId();
    const [entries, setEntries] = useState<AclEntry[]>(
        Object.entries(initialAcl.entries).map(([uid, perms]) => ({ uid, permissions: perms }))
    );
    const [inherit, setInherit] = useState(initialAcl.inherit);
    const [inheritOwner, setInheritOwner] = useState(initialAcl.inherit_owner);
    const [recursive, setRecursive] = useState(false);
    const [newOwnerUid, setNewOwnerUid] = useState(ownerUid.toString());
    const [newOwnerGid, setNewOwnerGid] = useState(ownerGid.toString());
    const [recursiveOwner, setRecursiveOwner] = useState(false);
    // Only a changed owner is sent. Sending the current one with every save
    // made a recursive update give every file below to this folder's owner
    // (PA-6); the server now also ignores an unchanged value.
    const nextOwnerUid = parseInt(newOwnerUid);
    const nextOwnerGid = parseInt(newOwnerGid);
    const ownerUidChanged = isAdmin && Number.isFinite(nextOwnerUid) && nextOwnerUid !== ownerUid;
    const ownerGidChanged = isAdmin && Number.isFinite(nextOwnerGid) && nextOwnerGid !== ownerGid;
    const [loading, setLoading] = useState(false);
    const [newUid, setNewUid] = useState('');

    const ALL_PERMISSIONS = ['Read', 'Write', 'Execute', 'Delete', 'Admin'];

    const handleSave = async () => {
        setLoading(true);
        try {
            const payloadEntries: Record<string, string[]> = {};
            entries.forEach(e => payloadEntries[e.uid] = e.permissions);

            await apiClient.put(apiUrl(routes.fileAcl, { ino: fileId }), {
                entries: payloadEntries,
                inherit,
                inherit_owner: inheritOwner,
                recursive,
                owner_uid: ownerUidChanged ? nextOwnerUid : undefined,
                owner_gid: ownerGidChanged ? nextOwnerGid : undefined,
                recursive_owner: recursive && recursiveOwner && (ownerUidChanged || ownerGidChanged),
            });
            onSave();
        } catch (error) {
            console.error('Failed to update ACL:', error);
            alert(errorMessage(error, t('acl.errors.saveFailed')));
        } finally {
            setLoading(false);
        }
    };

    const addEntry = () => {
        if (!newUid) return;
        if (entries.find(e => e.uid === newUid)) {
            alert(t('acl.errors.uidExists'));
            return;
        }
        setEntries([...entries, { uid: newUid, permissions: ['Read'] }]);
        setNewUid('');
    };

    const removeEntry = (uid: string) => {
        setEntries(entries.filter(e => e.uid !== uid));
    };

    const togglePermission = (uid: string, perm: string) => {
        setEntries(entries.map(e => {
            if (e.uid !== uid) return e;
            if (e.permissions.includes(perm)) {
                return { ...e, permissions: e.permissions.filter(p => p !== perm) };
            } else {
                return { ...e, permissions: [...e.permissions, perm] };
            }
        }));
    };

    return (
        <div className="modal-backdrop modal-backdrop--center">
            <motion.div
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                ref={modalLayerRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className={`modal-content ${styles.dialog}`}
            >
                <div className={styles.header}>
                    <h3 id={titleId} className={styles.title}>{t('acl.title')}</h3>
                    <button type="button" onClick={onClose} aria-label={t('common.close')} title={t('common.close')} className={styles.closeButton}>
                        <X size={24} />
                    </button>
                </div>

                <div className={styles.optionsSection}>
                    {isDir && (
                        <>
                            <div className={styles.toggleRow}>
                                <label htmlFor="inherit-acl" className={styles.toggleLabel}>{t('acl.inherit')}</label>
                                <label className="switch">
                                    <input
                                        id="inherit-acl"
                                        type="checkbox"
                                        checked={inherit}
                                        onChange={e => setInherit(e.target.checked)}
                                    />
                                    <span className="slider round"></span>
                                </label>
                            </div>

                            <div className={styles.toggleRow}>
                                <div className={styles.toggleText}>
                                    <label htmlFor="inherit-owner" className={styles.toggleLabel}>{t('acl.inheritOwner')}</label>
                                    <span className={styles.toggleHelp}>{t('acl.inheritOwnerHelp')}</span>
                                </div>
                                <label className="switch">
                                    <input
                                        id="inherit-owner"
                                        type="checkbox"
                                        checked={inheritOwner}
                                        onChange={e => setInheritOwner(e.target.checked)}
                                    />
                                    <span className="slider round"></span>
                                </label>
                            </div>
                            <div className={styles.toggleRow}>
                                <div className={styles.toggleText}>
                                    <label htmlFor="recursive-acl" className={styles.toggleLabel}>{t('acl.recursive')}</label>
                                    <span className={styles.toggleHelp}>{t('acl.recursiveHelp')}</span>
                                </div>
                                <label className="switch">
                                    <input
                                        id="recursive-acl"
                                        type="checkbox"
                                        checked={recursive}
                                        onChange={e => setRecursive(e.target.checked)}
                                    />
                                    <span className="slider round"></span>
                                </label>
                            </div>
                        </>
                    )}

                    {isAdmin && (
                        <div className={styles.ownerFields}>
                            <div className={styles.ownerField}>
                                <label className="ui-field-label ui-field-label--sub">{t('acl.ownerUid')}</label>
                                <input
                                    type="text"
                                    value={newOwnerUid}
                                    onChange={e => setNewOwnerUid(e.target.value)}
                                    className={`glass-input ${styles.ownerInput}`}
                                />
                            </div>
                            <div className={styles.ownerField}>
                                <label className="ui-field-label ui-field-label--sub">{t('acl.ownerGid')}</label>
                                <input
                                    type="text"
                                    value={newOwnerGid}
                                    onChange={e => setNewOwnerGid(e.target.value)}
                                    className={`glass-input ${styles.ownerInput}`}
                                />
                            </div>
                        </div>
                    )}

                    {isAdmin && isDir && recursive && (ownerUidChanged || ownerGidChanged) && (
                        <div className={styles.toggleRow}>
                            <div className={styles.toggleText}>
                                <label htmlFor="recursive-owner" className={styles.toggleLabel}>{t('acl.recursiveOwner')}</label>
                                <span className={styles.toggleHelp}>{t('acl.recursiveOwnerHelp')}</span>
                            </div>
                            <label className="switch">
                                <input
                                    id="recursive-owner"
                                    type="checkbox"
                                    checked={recursiveOwner}
                                    onChange={e => setRecursiveOwner(e.target.checked)}
                                />
                                <span className="slider round"></span>
                            </label>
                        </div>
                    )}
                </div>

                <div className={styles.entryList}>
                    {entries.map(entry => (
                        <div key={entry.uid} className={styles.entryCard}>
                            <div className={styles.entryHeader}>
                                <span className={styles.entryUid}>
                                    {entry.uid === '*' ? t('acl.everyone') : t('acl.uid', { uid: entry.uid })}
                                </span>
                                <button
                                    onClick={() => removeEntry(entry.uid)}
                                    className={styles.removeEntryButton}
                                    title={t('acl.removeUser')}
                                >
                                    <Trash2 size={16} />
                                </button>
                            </div>
                            <div className={styles.permissionList}>
                                {ALL_PERMISSIONS.map(perm => (
                                    <label key={perm} className={`${styles.permissionToggle} ${entry.permissions.includes(perm) ? styles.permissionToggleChecked : styles.permissionToggleUnchecked}`}>
                                        <input
                                            type="checkbox"
                                            checked={entry.permissions.includes(perm)}
                                            onChange={() => togglePermission(entry.uid, perm)}
                                            className={styles.permissionCheckbox}
                                        />
                                        {t(`acl.permissions.${perm}`)}
                                    </label>
                                ))}
                            </div>
                        </div>
                    ))}
                    {entries.length === 0 && (
                        <div className={styles.emptyNote}>
                            {t('acl.noEntries')}
                        </div>
                    )}
                </div>

                <div className={styles.addEntryRow}>
                    <div className={styles.newUidField}>
                        <input
                            type="text"
                            placeholder={t('acl.placeholder')}
                            value={newUid}
                            onChange={e => setNewUid(e.target.value)}
                            className={`glass-input ${styles.newUidInput}`}
                        />
                        <span className={styles.newUidHelp}>{t('acl.helpText')}</span>
                    </div>
                    <button
                        onClick={addEntry}
                        className={`ui-secondary-action ${styles.addEntryButton}`}
                    >
                        <Plus size={18} /> {t('acl.add')}
                    </button>
                </div>

                <div className={styles.footerActions}>
                    <button
                        onClick={onClose}
                        className={styles.cancelButton}
                    >
                        {t('common.cancel')}
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={loading}
                        className={`${styles.saveButton} ${loading ? styles.saveButtonBusy : styles.saveButtonIdle}`}
                    >
                        {loading ? t('common.processing') : <><Save size={18} /> {t('acl.saveChanges')}</>}
                    </button>
                </div>
            </motion.div>
        </div>
    );
};

export default AclEditor;
