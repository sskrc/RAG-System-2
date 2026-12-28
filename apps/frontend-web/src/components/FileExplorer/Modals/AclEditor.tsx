import React, { useId, useState } from 'react';
import { X, Trash2, Save } from 'lucide-react';
import { apiClient, errorMessage, apiUrl, routes } from '../../../lib/api';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import styles from './AclEditor.module.css';
import { useModalLayer } from '../../../hooks/useModalLayer';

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
    // How many entries below a saved change left alone (the server's
    // `skipped`): it was dropped, and the change passed for a whole one
    // (feature-gaps-2026-12-28.md 19). The dialog stays open to say so, and
    // closes as a save does: the folder's own change was made.
    const [skippedBelow, setSkippedBelow] = useState(0);
    const close = skippedBelow > 0 ? onSave : onClose;
    const modalLayerRef = useModalLayer('all', { onEscape: close });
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

    /** What Save sends: the list, and the row being typed. */
    const entriesToSave = () => {
        const next: Record<string, string[]> = {};
        entries.forEach(e => next[e.uid] = e.permissions);
        if (draftUid) next[draftUid] = draft.permissions;
        return next;
    };
    // Each item is checked by its own ACL alone (`common/acl.rs`), and takes
    // the folder's only as it is made: a right taken away here stays on what
    // is inside already.
    const nextEntries = entriesToSave();
    const takesRightsAway = Object.entries(initialAcl.entries)
        .some(([uid, permissions]) => permissions.some(perm => !nextEntries[uid]?.includes(perm)));

    const handleSave = async () => {
        if (draftDuplicate) return;
        setLoading(true);
        setSkippedBelow(0);
        try {
            const response = await apiClient.put<{ skipped: number }>(apiUrl(routes.fileAcl, { ino: fileId }), {
                entries: nextEntries,
                inherit,
                inherit_owner: inheritOwner,
                recursive,
                owner_uid: ownerUidChanged ? nextOwnerUid : undefined,
                owner_gid: ownerGidChanged ? nextOwnerGid : undefined,
                recursive_owner: recursive && recursiveOwner && (ownerUidChanged || ownerGidChanged),
            });
            if (response.data.skipped > 0) setSkippedBelow(response.data.skipped);
            else onSave();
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
                    <button type="button" onClick={close} aria-label={t('common.close')} title={t('common.close')} className={styles.closeButton}>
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
                            className="glass-input"
                        />
                        {draftDuplicate
                            ? <span role="alert" className={styles.newUidError}>{t('acl.errors.uidExists')}</span>
                            : <span className={styles.newUidHelp}>{t('acl.helpText')}</span>}
                    </div>
                    {permissionToggles(draft.permissions, perm => setDraft({ ...draft, permissions: togglePermission(draft.permissions, perm) }))}
                </div>

                {isDir && !recursive && takesRightsAway && (
                    <p role="note" className={`ui-field-hint ${styles.note}`}>{t('acl.existingKeepRights')}</p>
                )}
                {skippedBelow > 0 && (
                    <p role="alert" className={`ui-field-hint ${styles.note} ${styles.skippedNote}`}>
                        {t('acl.skippedBelow', { count: skippedBelow })}
                    </p>
                )}

                <div className={styles.footerActions}>
                    <button
                        onClick={close}
                        className={styles.cancelButton}
                    >
                        {skippedBelow > 0 ? t('common.close') : t('common.cancel')}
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
