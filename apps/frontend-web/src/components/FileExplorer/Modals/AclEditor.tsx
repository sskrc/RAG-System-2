import React, { useState } from 'react';
import { X, Plus, Trash2, Save } from 'lucide-react';
import { api, apiClient } from '../../../lib/api';
import { aclSaveFailureMessage } from './aclSaveFailure';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';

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

            await apiClient.put(api.fs(`files/${fileId}/acl`), {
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
            alert(aclSaveFailureMessage(error, t));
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
                className="modal-content"
                style={{ width: '90%', maxWidth: '600px', display: 'flex', flexDirection: 'column', gap: 'var(--space-7)' }}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)' }}>{t('acl.title')}</h3>
                    <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
                        <X size={24} />
                    </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                    {isDir && (
                        <>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-5)', fontSize: 'var(--text-3)' }}>
                                <label htmlFor="inherit-acl" style={{ color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('acl.inherit')}</label>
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

                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-5)', fontSize: 'var(--text-3)' }}>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                    <label htmlFor="inherit-owner" style={{ color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('acl.inheritOwner')}</label>
                                    <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{t('acl.inheritOwnerHelp')}</span>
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
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-5)', fontSize: 'var(--text-3)' }}>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                    <label htmlFor="recursive-acl" style={{ color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('acl.recursive')}</label>
                                    <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{t('acl.recursiveHelp')}</span>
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
                        <div style={{ display: 'flex', gap: 'var(--space-5)', padding: 'var(--space-5)', borderRadius: 'var(--radius-2)', background: 'var(--surface-color)', border: '1px solid var(--border-color)' }}>
                            <div style={{ flex: 1 }}>
                                <label className="ui-field-label ui-field-label--sub">{t('acl.ownerUid')}</label>
                                <input
                                    type="text"
                                    value={newOwnerUid}
                                    onChange={e => setNewOwnerUid(e.target.value)}
                                    className="glass-input"
                                    style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-3)' }}
                                />
                            </div>
                            <div style={{ flex: 1 }}>
                                <label className="ui-field-label ui-field-label--sub">{t('acl.ownerGid')}</label>
                                <input
                                    type="text"
                                    value={newOwnerGid}
                                    onChange={e => setNewOwnerGid(e.target.value)}
                                    className="glass-input"
                                    style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-3)' }}
                                />
                            </div>
                        </div>
                    )}

                    {isAdmin && isDir && recursive && (ownerUidChanged || ownerGidChanged) && (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-5)', fontSize: 'var(--text-3)' }}>
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                                <label htmlFor="recursive-owner" style={{ color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('acl.recursiveOwner')}</label>
                                <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{t('acl.recursiveOwnerHelp')}</span>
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

                <div style={{ flex: 1, overflowY: 'auto', maxHeight: '400px', display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                    {entries.map(entry => (
                        <div key={entry.uid} style={{
                            padding: 'var(--space-5)', borderRadius: 'var(--radius-2)',
                            background: 'var(--surface-color)', border: '1px solid var(--border-color)'
                        }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-4)', alignItems: 'center' }}>
                                <span style={{ fontWeight: 'var(--weight-semibold)', color: 'var(--accent-primary)', fontSize: 'var(--text-3)' }}>
                                    {entry.uid === '*' ? t('acl.everyone') : t('acl.uid', { uid: entry.uid })}
                                </span>
                                <button
                                    onClick={() => removeEntry(entry.uid)}
                                    style={{ background: 'none', border: 'none', color: 'var(--danger)', cursor: 'pointer', padding: 'var(--space-2)' }}
                                    title={t('acl.removeUser')}
                                >
                                    <Trash2 size={16} />
                                </button>
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                                {ALL_PERMISSIONS.map(perm => (
                                    <label key={perm} style={{
                                        display: 'flex', alignItems: 'center', gap: 'var(--space-3)',
                                        fontSize: 'var(--text-2)', color: 'var(--text-secondary)',
                                        background: entry.permissions.includes(perm) ? 'var(--accent-soft)' : 'transparent',
                                        padding: 'var(--space-2) var(--space-4)', borderRadius: 'var(--radius-1)',
                                        border: entry.permissions.includes(perm) ? '1px solid var(--accent-border)' : '1px solid var(--border-color)',
                                        cursor: 'pointer', transition: 'all var(--duration-base)'
                                    }}>
                                        <input
                                            type="checkbox"
                                            checked={entry.permissions.includes(perm)}
                                            onChange={() => togglePermission(entry.uid, perm)}
                                            style={{ display: 'none' }}
                                        />
                                        {t(`acl.permissions.${perm}`)}
                                    </label>
                                ))}
                            </div>
                        </div>
                    ))}
                    {entries.length === 0 && (
                        <div style={{ textAlign: 'center', padding: 'var(--space-7)', color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>
                            {t('acl.noEntries')}
                        </div>
                    )}
                </div>

                <div style={{ display: 'flex', gap: 'var(--space-5)', alignItems: 'flex-start' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', flex: 1 }}>
                        <input
                            type="text"
                            placeholder={t('acl.placeholder')}
                            value={newUid}
                            onChange={e => setNewUid(e.target.value)}
                            className="glass-input"
                            style={{ fontSize: 'var(--text-3)' }}
                        />
                        <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>{t('acl.helpText')}</span>
                    </div>
                    <button
                        onClick={addEntry}
                        className="ui-secondary-action"
                        style={{ whiteSpace: 'nowrap', alignSelf: 'flex-start', height: '38px', flexShrink: 0 }}
                    >
                        <Plus size={18} /> {t('acl.add')}
                    </button>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-5)', marginTop: 'var(--space-5)' }}>
                    <button
                        onClick={onClose}
                        style={{
                            padding: 'var(--space-4) var(--space-8)', borderRadius: 'var(--radius-2)',
                            background: 'transparent', border: '1px solid var(--border-color)',
                            color: 'var(--text-secondary)', cursor: 'pointer'
                        }}
                    >
                        {t('common.cancel')}
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={loading}
                        style={{
                            padding: 'var(--space-4) var(--space-8)', borderRadius: 'var(--radius-2)',
                            background: 'var(--accent-solid)', border: 'none',
                            color: 'var(--text-on-accent)', cursor: loading ? 'not-allowed' : 'pointer',
                            display: 'flex', alignItems: 'center', gap: 'var(--space-4)'
                        }}
                    >
                        {loading ? t('common.processing') : <><Save size={18} /> {t('acl.saveChanges')}</>}
                    </button>
                </div>
            </motion.div>
        </div>
    );
};

export default AclEditor;
