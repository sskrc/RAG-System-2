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
            <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', margin: 0, lineHeight: 'var(--leading-normal)' }}>
                {t('settings.smb.modal_description', 'ログインパスワードを確認するとSMB共有に同じユーザー名とパスワードでアクセスできるようになります。')}
            </p>

            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                <input
                    className="glass-input"
                    type="text"
                    value={username}
                    disabled
                    autoComplete="username"
                    style={{
                        width: '100%',
                        borderRadius: 'var(--radius-2)',
                        padding: 'var(--space-5) var(--space-6)',
                        fontSize: 'var(--text-3)',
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
                        borderRadius: 'var(--radius-2)',
                        padding: 'var(--space-5) var(--space-6)',
                        fontSize: 'var(--text-3)',
                    }}
                />

                {error && (
                    <div style={{ fontSize: 'var(--text-3)', color: 'var(--danger)' }}>{error}</div>
                )}

                <div style={{ display: 'flex', gap: 'var(--space-5)', marginTop: 'var(--space-2)' }}>
                    <button
                        type="button"
                        onClick={onClose}
                        className="ui-secondary-action"
                        style={{ flex: 1, padding: 'var(--space-4)' }}
                    >
                        {t('common.cancel')}
                    </button>
                    <button
                        type="submit"
                        className="ui-primary-action"
                        disabled={!password || submitting}
                        style={{ flex: 1, padding: 'var(--space-4)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)', opacity: !password || submitting ? 0.6 : 1 }}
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
