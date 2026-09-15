import React from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';

interface BackendOfflineProps {
    onRetry: () => void;
    loading?: boolean;
}

const BackendOffline: React.FC<BackendOfflineProps> = ({ onRetry, loading }) => {
    const { t } = useTranslation();

    return (
        <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 'var(--app-viewport-height)',
            width: '100%',
            position: 'fixed',
            top: 0,
            left: 0,
            backgroundColor: 'var(--bg-color)',
            zIndex: 'var(--z-overlay-backdrop)',
            padding: 'var(--space-8)'
        }}>
            <div className="glass" style={{
                padding: 'var(--space-10)',
                borderRadius: 'var(--radius-4)',
                maxWidth: '500px',
                width: '100%',
                textAlign: 'center',
                border: '1px solid var(--accent-border)', // indigo border
                background: 'var(--panel-bg)',
                boxShadow: 'var(--shadow-lg)',
                backdropFilter: 'blur(12px)'
            }}>
                <div style={{ color: 'var(--accent-primary)', marginBottom: 'var(--space-8)' }}>
                    <RefreshCw size={64} className={loading ? 'animate-spin' : ''} style={{ margin: '0 auto', opacity: 0.8 }} />
                </div>
                <h2 style={{ fontSize: 'var(--text-6)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-6)', color: 'var(--text-primary)', letterSpacing: '-0.5px' }}>
                    {t('setup.errorUserTitle')}
                </h2>
                <p style={{ color: 'var(--text-secondary)', marginBottom: 'var(--space-5)', lineHeight: 'var(--leading-normal)', fontSize: 'var(--text-4)' }}>
                    {t('setup.errorUserDesc')}
                </p>
                <p style={{ color: 'var(--text-muted)', marginBottom: 'var(--space-9)', fontSize: 'var(--text-3)' }}>
                    {t('setup.errorContactAdmin')}
                </p>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                    <button
                        onClick={onRetry}
                        disabled={loading}
                        className="ui-primary-action"
                        style={{
                            padding: 'var(--space-5) var(--space-10)',
                            borderRadius: 'var(--radius-3)',
                            margin: '0 auto',
                            fontSize: 'var(--text-4)',
                        }}
                    >
                        {!loading && <RefreshCw size={18} />}
                        {loading ? t('common.processing') : t('setup.retry')}
                    </button>

                    <div style={{
                        marginTop: 'var(--space-6)',
                        paddingTop: 'var(--space-8)',
                        borderTop: '1px solid var(--border-color)',
                        fontSize: 'var(--text-2)',
                        color: 'var(--text-muted)',
                        textAlign: 'center'
                    }}>
                        {t('setup.errorApiDown')}: CORE_API_UNREACHABLE / 502_BAD_GATEWAY
                    </div>
                </div>
            </div>
        </div >
    );
};

export default BackendOffline;
