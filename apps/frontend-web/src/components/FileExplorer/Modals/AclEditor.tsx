import React, { useId, useState } from 'react';
import { X, Trash2, Save } from 'lucide-react';
import { apiClient, errorMessage, apiUrl, routes } from '../../../lib/api';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import styles from './AclEditor.module.css';
import { useModalLayer } from '@rag-system/ui-kit/hooks/useModalLayer';

interface AclEntry {
    uid: string;
    permissions: string[];
}

const ALL_PERMISSIONS = ['Read', 'Write', 'Execute', 'Delete', 'Admin'];

const togglePermission = (permissions: string[], perm: string) =>
    permissions.includes(perm) ? permissions.filter(p => p !== perm) : [...permissions, perm];

/** A new user's row starts with Read, the access an entry is usually added for. */
const emptyDraft = (): AclEntry => ({ uid: '', permissions: ['Read'] });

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
    // The new user's row is edited in place: its permissions are chosen as the
    // name is typed, and Save takes it with the rest. There is no Add step
    // between typing a name and choosing what it may do.
    const [draft, setDraft] = useState<AclEntry>(emptyDraft);
    const draftUid = draft.uid.trim();
    const draftDuplicate = draftUid !== '' && entries.some(e => e.uid === draftUid);

    const handleSave = async () => {
        if (draftDuplicate) return;
        setLoading(true);
        try {
            const payloadEntries: Record<string, string[]> = {};
            entries.forEach(e => payloadEntries[e.uid] = e.permissions);
            if (draftUid) payloadEntries[draftUid] = draft.permissions;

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

    /** Enter moves the typed user into the list and opens a fresh row for the next one. */
    const commitDraft = () => {
        if (!draftUid || draftDuplicate) return;
        setEntries([...entries, { uid: draftUid, permissions: draft.permissions }]);
        setDraft(emptyDraft());
    };

    const removeEntry = (uid: string) => {
        setEntries(entries.filter(e => e.uid !== uid));
    };

    const toggleEntryPermission = (uid: string, perm: string) => {
        setEntries(entries.map(e => e.uid === uid ? { ...e, permissions: togglePermission(e.permissions, perm) } : e));
    };

    const entryLabel = (uid: string) => {
        if (uid === '*') return t('acl.everyone');
        return /^\d+$/.test(uid) ? t('acl.uid', { uid }) : uid;
    };

    const permissionToggles = (permissions: string[], onToggle: (perm: string) => void) => (
        <div className={styles.permissionList}>
            {ALL_PERMISSIONS.map(perm => (
                <label key={perm} className={`${styles.permissionToggle} ${permissions.includes(perm) ? styles.permissionToggleChecked : styles.permissionToggleUnchecked}`}>
                    <input
                        type="checkbox"
                        checked={permissions.includes(perm)}
                        onChange={() => onToggle(perm)}
                        className={styles.permissionCheckbox}
                    />
                    {t(`acl.permissions.${perm}`)}
                </label>
            ))}
        </div>
    );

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
                                    {entryLabel(entry.uid)}
                                </span>
                                <button
                                    onClick={() => removeEntry(entry.uid)}
                                    className={styles.removeEntryButton}
                                    title={t('acl.removeUser')}
                                >
                                    <Trash2 size={16} />
                                </button>
                            </div>
                            {permissionToggles(entry.permissions, perm => toggleEntryPermission(entry.uid, perm))}
                        </div>
                    ))}
                    {entries.length === 0 && !draftUid && (
                        <div className={styles.emptyNote}>
                            {t('acl.noEntries')}
                        </div>
                    )}
                </div>

                <div className={`${styles.entryCard} ${styles.draftCard}`}>
                    <div className={styles.newUidField}>
                        <input
                            type="text"
                            placeholder={t('acl.placeholder')}
                            aria-label={t('acl.newUser')}
                            aria-invalid={draftDuplicate}
                            value={draft.uid}
                            onChange={e => setDraft({ ...draft, uid: e.target.value })}
                            onKeyDown={e => {
                                if (e.key === 'Enter') { e.preventDefault(); commitDraft(); }
                            }}
                            className={`glass-input ${styles.newUidInput}`}
                        />
                        {draftDuplicate
                            ? <span role="alert" className={styles.newUidError}>{t('acl.errors.uidExists')}</span>
                            : <span className={styles.newUidHelp}>{t('acl.helpText')}</span>}
                    </div>
                    {permissionToggles(draft.permissions, perm => setDraft({ ...draft, permissions: togglePermission(draft.permissions, perm) }))}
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
                        disabled={loading || draftDuplicate}
                        className={`${styles.saveButton} ${(loading || draftDuplicate) ? styles.saveButtonBusy : styles.saveButtonIdle}`}
                    >
                        {loading ? t('common.processing') : <><Save size={18} /> {t('acl.saveChanges')}</>}
                    </button>
                </div>
            </motion.div>
        </div>
    );
};

export default AclEditor;
