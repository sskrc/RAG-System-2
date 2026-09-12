import React, { useState, useEffect } from 'react';
import { api, apiClient, isApiError } from '../../lib/api';
import { HardDrive, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../common/NestedModalShell';

interface EnableSmbModalProps {
    isOpen: boolean;
    onClose: () => void;
    username: string;
    onEnabled: () => void;
}

const EnableSmbModal: React.FC<EnableSmbModalProps> = ({ isOpen, onClose, username, onEnabled }) => {
    const { t } = useTranslation();
    const [password, setPassword] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (isOpen) {
            setPassword('');
            setError(null);
            setSubmitting(false);
        }
    }, [isOpen]);

    const handleSubmit = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!password || submitting) return;
        setSubmitting(true);
        setError(null);
        try {
            await apiClient.post(api.fs('smb/enable'), { password });
            onEnabled();
            onClose();
        } catch (err) {
            if (isApiError(err) && err.status === 401) {
                setError(t('settings.smb.invalid_password', 'パスワードが正しくありません。'));
            } else {
                setError(t('settings.smb.enable_failed', 'SMBアクセスの有効化に失敗しました。'));
            }
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <NestedModalShell
            isOpen={isOpen}
            onClose={onClose}
            icon={<HardDrive size={20} />}
            title={t('settings.smb.modal_title', 'SMBアクセスを有効化')}
            width="420px"
            showClose={false}
        >
            <p style={{ color: 'var(--text-muted)', fontSize: '13px', margin: 0, lineHeight: 1.6 }}>
                {t('settings.smb.modal_description', 'ログインパスワードを確認するとSMB共有に同じユーザー名とパスワードでアクセスできるようになります。')}
            </p>

            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <input
                    className="glass-input"
                    type="text"
                    value={username}
                    disabled
                    autoComplete="username"
                    style={{
                        width: '100%',
                        borderRadius: '8px',
                        padding: '12px 16px',
                        fontSize: '14px',
                        opacity: 0.6,
                    }}
                />
                <input
                    className="glass-input"
                    autoFocus
                    type="password"
                    value={password}
                    autoComplete="current-password"
                    placeholder={t('settings.smb.password_placeholder', 'ログインパスワード')}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape') onClose();
                    }}
                    style={{
                        width: '100%',
                        borderRadius: '8px',
                        padding: '12px 16px',
                        fontSize: '14px',
                    }}
                />

                {error && (
                    <div style={{ fontSize: '13px', color: 'var(--danger)' }}>{error}</div>
                )}

                <div style={{ display: 'flex', gap: '12px', marginTop: '4px' }}>
                    <button
                        type="button"
                        onClick={onClose}
                        className="ui-secondary-action"
                        style={{ flex: 1, padding: '10px' }}
                    >
                        {t('common.cancel')}
                    </button>
                    <button
                        type="submit"
                        className="ui-primary-action"
                        disabled={!password || submitting}
                        style={{ flex: 1, padding: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', opacity: !password || submitting ? 0.6 : 1 }}
                    >
                        {submitting && <Loader2 size={16} className="animate-spin" />}
                        {t('settings.smb.enable_confirm', '有効化')}
                    </button>
                </div>
            </form>
        </NestedModalShell>
    );
};

export default EnableSmbModal;
