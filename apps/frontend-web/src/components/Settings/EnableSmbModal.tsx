import React, { useState, useEffect } from 'react';
import { apiPost, errorStatus, isApiError, apiUrl, routes } from '../../lib/api';
import { HardDrive, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import NestedModalShell from '../common/NestedModalShell';
import styles from './EnableSmbModal.module.css';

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
            // A wrong password is 400 `invalid_credentials`. It used to be a
            // 401, which the client took for an expired session and sent the
            // page to the sign-in screen (PA-244); skipAuthRedirect keeps that
            // from happening against a backend that still answers 401.
            await apiPost(apiUrl(routes.smbEnable), { password }, { skipAuthRedirect: true });
            onEnabled();
            onClose();
        } catch (err) {
            const status = errorStatus(err);
            if ((status === 400 && isApiError(err) && err.code === 'invalid_credentials') || status === 401) {
                setError(t('settings.smb.invalid_password'));
            } else {
                setError(t('settings.smb.enable_failed'));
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
            title={t('settings.smb.modal_title')}
            width="420px"
            showClose={false}
        >
            <p className={styles.description}>
                {t('settings.smb.modal_description')}
            </p>

            <form onSubmit={handleSubmit} className={styles.credentialsForm}>
                <input
                    className={`glass-input ${styles.usernameInput}`}
                    type="text"
                    value={username}
                    disabled
                    autoComplete="username"
                />
                <input
                    className={`glass-input ${styles.passwordInput}`}
                    autoFocus
                    type="password"
                    value={password}
                    autoComplete="current-password"
                    placeholder={t('settings.smb.password_placeholder')}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape') onClose();
                    }}
                />

                {error && (
                    <div className={styles.errorMessage}>{error}</div>
                )}

                <div className={styles.actions}>
                    <button
                        type="button"
                        onClick={onClose}
                        className={`ui-secondary-action ${styles.cancelButton}`}
                    >
                        {t('common.cancel')}
                    </button>
                    <button
                        type="submit"
                        className={`ui-primary-action ${styles.submitButton} ${(!password || submitting) ? styles.submitButtonDisabled : styles.submitButtonEnabled}`}
                        disabled={!password || submitting}
                    >
                        {submitting && <Loader2 size={16} className="animate-spin" />}
                        {t('settings.smb.enable_confirm')}
                    </button>
                </div>
            </form>
        </NestedModalShell>
    );
};

export default EnableSmbModal;
