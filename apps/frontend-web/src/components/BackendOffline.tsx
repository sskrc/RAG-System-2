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
            background: '#1a1b1e', // Fallback dark color
            backgroundColor: 'var(--bg-color, #1a1b1e)',
            zIndex: 9999,
            padding: '24px'
        }}>
            <div className="glass" style={{
                padding: '40px',
                borderRadius: '16px',
                maxWidth: '500px',
                width: '100%',
                textAlign: 'center',
                border: '1px solid rgba(79, 70, 229, 0.2)', // indigo border
                background: 'rgba(30, 32, 35, 0.8)',
                boxShadow: '0 20px 50px -10px rgba(0, 0, 0, 0.5)',
                backdropFilter: 'blur(12px)'
            }}>
                <div style={{ color: '#6366f1', marginBottom: '24px' }}>
                    <RefreshCw size={64} className={loading ? 'animate-spin' : ''} style={{ margin: '0 auto', opacity: 0.8 }} />
                </div>
                <h2 style={{ fontSize: '26px', fontWeight: 700, marginBottom: '16px', color: '#ffffff', letterSpacing: '-0.5px' }}>
                    {t('setup.errorUserTitle')}
                </h2>
                <p style={{ color: 'rgba(255, 255, 255, 0.7)', marginBottom: '12px', lineHeight: 1.6, fontSize: '15px' }}>
                    {t('setup.errorUserDesc')}
                </p>
                <p style={{ color: 'rgba(255, 255, 255, 0.4)', marginBottom: '32px', fontSize: '13px' }}>
                    {t('setup.errorContactAdmin')}
                </p>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <button
                        onClick={onRetry}
                        disabled={loading}
                        className="ui-primary-action"
                        style={{
                            padding: '14px 40px',
                            borderRadius: '12px',
                            margin: '0 auto',
                            fontSize: '15px',
                        }}
                    >
                        {!loading && <RefreshCw size={18} />}
                        {loading ? t('common.processing') : t('setup.retry')}
                    </button>

                    <div style={{
                        marginTop: '16px',
                        paddingTop: '24px',
                        borderTop: '1px solid rgba(255,255,255,0.05)',
                        fontSize: '11px',
                        color: 'rgba(255,255,255,0.2)',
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
