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
            padding: '24px'
        }}>
            <div className="glass" style={{
                padding: '40px',
                borderRadius: '16px',
                maxWidth: '500px',
                width: '100%',
                textAlign: 'center',
                border: '1px solid var(--accent-border)', // indigo border
                background: 'var(--panel-bg)',
                boxShadow: 'var(--shadow-lg)',
                backdropFilter: 'blur(12px)'
            }}>
                <div style={{ color: 'var(--accent-primary)', marginBottom: '24px' }}>
                    <RefreshCw size={64} className={loading ? 'animate-spin' : ''} style={{ margin: '0 auto', opacity: 0.8 }} />
                </div>
                <h2 style={{ fontSize: '24px', fontWeight: 700, marginBottom: '16px', color: 'var(--text-primary)', letterSpacing: '-0.5px' }}>
                    {t('setup.errorUserTitle')}
                </h2>
                <p style={{ color: 'var(--text-secondary)', marginBottom: '12px', lineHeight: 1.5, fontSize: '16px' }}>
                    {t('setup.errorUserDesc')}
                </p>
                <p style={{ color: 'var(--text-muted)', marginBottom: '32px', fontSize: '14px' }}>
                    {t('setup.errorContactAdmin')}
                </p>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <button
                        onClick={onRetry}
                        disabled={loading}
                        className="ui-primary-action"
                        style={{
                            padding: '12px 40px',
                            borderRadius: '12px',
                            margin: '0 auto',
                            fontSize: '16px',
                        }}
                    >
                        {!loading && <RefreshCw size={18} />}
                        {loading ? t('common.processing') : t('setup.retry')}
                    </button>

                    <div style={{
                        marginTop: '16px',
                        paddingTop: '24px',
                        borderTop: '1px solid var(--border-color)',
                        fontSize: '12px',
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
