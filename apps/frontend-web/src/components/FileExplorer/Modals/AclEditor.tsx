import React, { useState } from 'react';
import { X, Plus, Trash2, Save } from 'lucide-react';
import axios from 'axios';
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
    const [loading, setLoading] = useState(false);
    const [newUid, setNewUid] = useState('');

    const ALL_PERMISSIONS = ['Read', 'Write', 'Execute', 'Delete', 'Admin'];

    const handleSave = async () => {
        setLoading(true);
        try {
            const payloadEntries: Record<string, string[]> = {};
            entries.forEach(e => payloadEntries[e.uid] = e.permissions);

            await axios.put(`/api/fs/files/${fileId}/acl`, {
                entries: payloadEntries,
                inherit,
                inherit_owner: inheritOwner,
                recursive,
                owner_uid: isAdmin ? parseInt(newOwnerUid) : undefined,
                owner_gid: isAdmin ? parseInt(newOwnerGid) : undefined
            });
            onSave();
        } catch (error) {
            console.error('Failed to update ACL:', error);
            alert(t('acl.errors.saveFailed'));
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
        <div style={{
            position: 'fixed', inset: 0, zIndex: 2000,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)'
        }}>
            <motion.div
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                className="glass"
                style={{
                    width: '90%', maxWidth: '600px',
                    background: '#0a0a0f', border: '1px solid rgba(255,255,255,0.1)',
                    borderRadius: '16px', padding: '24px',
                    display: 'flex', flexDirection: 'column', gap: '20px'
                }}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ fontSize: '20px', fontWeight: 600 }}>{t('acl.title')}</h3>
                    <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
                        <X size={24} />
                    </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {isDir && (
                        <>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', fontSize: '14px' }}>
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

                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', fontSize: '14px' }}>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                    <label htmlFor="inherit-owner" style={{ color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('acl.inheritOwner')}</label>
                                    <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{t('acl.inheritOwnerHelp')}</span>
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
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', fontSize: '14px' }}>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                    <label htmlFor="recursive-acl" style={{ color: 'var(--text-secondary)', cursor: 'pointer' }}>{t('acl.recursive')}</label>
                                    <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{t('acl.recursiveHelp')}</span>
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
                        <div style={{ display: 'flex', gap: '12px', padding: '12px', borderRadius: '8px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.05)' }}>
                            <div style={{ flex: 1 }}>
                                <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>{t('acl.ownerUid')}</label>
                                <input
                                    type="text"
                                    value={newOwnerUid}
                                    onChange={e => setNewOwnerUid(e.target.value)}
                                    className="glass-input"
                                    style={{ padding: '6px 10px', fontSize: '13px' }}
                                />
                            </div>
                            <div style={{ flex: 1 }}>
                                <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>{t('acl.ownerGid')}</label>
                                <input
                                    type="text"
                                    value={newOwnerGid}
                                    onChange={e => setNewOwnerGid(e.target.value)}
                                    className="glass-input"
                                    style={{ padding: '6px 10px', fontSize: '13px' }}
                                />
                            </div>
                        </div>
                    )}
                </div>

                <div style={{ flex: 1, overflowY: 'auto', maxHeight: '400px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {entries.map(entry => (
                        <div key={entry.uid} style={{
                            padding: '12px', borderRadius: '8px',
                            background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.05)'
                        }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', alignItems: 'center' }}>
                                <span style={{ fontWeight: 600, color: 'var(--accent-primary)', fontSize: '14px' }}>
                                    {entry.uid === '*' ? t('acl.everyone') : t('acl.uid', { uid: entry.uid })}
                                </span>
                                <button
                                    onClick={() => removeEntry(entry.uid)}
                                    style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', padding: 4 }}
                                    title={t('acl.removeUser')}
                                >
                                    <Trash2 size={16} />
                                </button>
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                                {ALL_PERMISSIONS.map(perm => (
                                    <label key={perm} style={{
                                        display: 'flex', alignItems: 'center', gap: '6px',
                                        fontSize: '12px', color: 'var(--text-secondary)',
                                        background: entry.permissions.includes(perm) ? 'rgba(99, 102, 241, 0.1)' : 'transparent',
                                        padding: '4px 8px', borderRadius: '4px',
                                        border: entry.permissions.includes(perm) ? '1px solid rgba(99, 102, 241, 0.3)' : '1px solid var(--border-color)',
                                        cursor: 'pointer', transition: 'all 0.2s'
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
                        <div style={{ textAlign: 'center', padding: '20px', color: 'var(--text-muted)', fontSize: '13px' }}>
                            {t('acl.noEntries')}
                        </div>
                    )}
                </div>

                <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
                        <input
                            type="text"
                            placeholder={t('acl.placeholder')}
                            value={newUid}
                            onChange={e => setNewUid(e.target.value)}
                            style={{
                                padding: '10px 14px', borderRadius: '8px',
                                background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
                                color: 'white', outline: 'none', fontSize: '13px', width: '100%'
                            }}
                        />
                        <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>{t('acl.helpText')}</span>
                    </div>
                    <button
                        onClick={addEntry}
                        className="ui-secondary-action"
                        style={{ whiteSpace: 'nowrap', alignSelf: 'flex-start', height: '38px', flexShrink: 0 }}
                    >
                        <Plus size={18} /> {t('acl.add')}
                    </button>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '12px' }}>
                    <button
                        onClick={onClose}
                        style={{
                            padding: '10px 24px', borderRadius: '8px',
                            background: 'transparent', border: '1px solid rgba(255,255,255,0.1)',
                            color: 'var(--text-secondary)', cursor: 'pointer'
                        }}
                    >
                        {t('common.cancel')}
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={loading}
                        style={{
                            padding: '10px 24px', borderRadius: '8px',
                            background: 'var(--accent-primary)', border: 'none',
                            color: 'white', cursor: loading ? 'not-allowed' : 'pointer',
                            display: 'flex', alignItems: 'center', gap: '8px'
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
