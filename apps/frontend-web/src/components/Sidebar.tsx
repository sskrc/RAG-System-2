import React from 'react';
import {
    LayoutDashboard, FolderTree, ScrollText, MessageSquare,
    Terminal, Settings, User as UserIcon, Crown, ChevronDown, LogOut, Images
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useUser } from './UserContext';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useConfig } from '../contexts/ConfigContext';

interface SidebarProps {
    activeTab: string;
    setActiveTab: (tab: string) => void;
    isOpen: boolean;
    setIsOpen: (open: boolean) => void;
}

interface MenuItem {
    id: string;
    icon: LucideIcon;
    label: string;
    adminOnly: boolean;
    aiOnly?: boolean;
    photosOnly?: boolean;
}

const Sidebar: React.FC<SidebarProps> = ({ activeTab, setActiveTab, isOpen, setIsOpen }) => {
    const { t } = useTranslation();
    const { user, logout } = useUser();
    const { config } = useConfig();
    const aiEnabled = config?.ai_processing_enabled !== false;
    const photosEnabled = config?.photo_explorer_enabled === true;
    const instanceName = config?.instance_name?.trim() || 'RAG-System';
    const [userMenuOpen, setUserMenuOpen] = React.useState(false);
    const userMenuRef = React.useRef<HTMLDivElement>(null);
    const isMenuItemVisible = (item: MenuItem) => {
        if (item.adminOnly && !user?.is_admin) return false;
        if (item.aiOnly && !aiEnabled) return false;
        if (item.photosOnly && !photosEnabled) return false;
        return true;
    };

    React.useEffect(() => {
        if (!userMenuOpen) return;

        const handlePointerDown = (event: PointerEvent) => {
            if (!userMenuRef.current?.contains(event.target as Node)) {
                setUserMenuOpen(false);
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setUserMenuOpen(false);
            }
        };

        window.addEventListener('pointerdown', handlePointerDown);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('pointerdown', handlePointerDown);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [userMenuOpen]);

    const topMenuItems: MenuItem[] = [
        { id: 'explorer', icon: FolderTree, label: t('sidebar.menu.explorer'), adminOnly: false },
        { id: 'photos', icon: Images, label: t('sidebar.menu.photos'), adminOnly: false, photosOnly: true },
        { id: 'chat', icon: MessageSquare, label: t('sidebar.menu.chat'), adminOnly: false, aiOnly: true },
    ].filter(isMenuItemVisible);

    const bottomMenuItems: MenuItem[] = [
        { id: 'dashboard', icon: LayoutDashboard, label: t('sidebar.menu.dashboard'), adminOnly: true },
        { id: 'logs', icon: ScrollText, label: t('sidebar.menu.logs'), adminOnly: true },
        { id: 'settings', icon: Settings, label: t('sidebar.menu.settings'), adminOnly: false },
    ].filter(isMenuItemVisible);

    return (
        <>
            {/* Backdrop for mobile */}
            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => setIsOpen(false)}
                        className="mobile-backdrop"
                        style={{
                            position: 'fixed',
                            inset: 0,
                            background: 'var(--overlay-scrim)',
                            backdropFilter: 'blur(4px)',
                            zIndex: 900
                        }}
                    />
                )}
            </AnimatePresence>

            <div className={`glass sidebar-drawer ${isOpen ? 'open' : ''}`} style={{
                width: '260px',
                margin: '16px',
                marginRight: '8px',
                display: 'flex',
                flexDirection: 'column',
                padding: '20px',
                zIndex: 1000,
                transition: 'transform 0.3s cubic-bezier(0.4, 0, 0.2, 1)'
            }}>
                <div style={{ marginBottom: '32px', padding: '0 12px' }}>
                    <h1 className="gradient-text" style={{ fontSize: '20px', fontWeight: 700, letterSpacing: '-0.5px' }}>
                        {instanceName}
                    </h1>
                    <p style={{ color: 'var(--text-muted)', fontSize: '11px', fontWeight: 500, marginTop: '4px' }}>
                        {instanceName.toUpperCase()} MANAGEMENT
                    </p>
                </div>

                <div ref={userMenuRef} style={{ padding: '0 12px', marginBottom: '24px', position: 'relative' }}>
                    <button
                        type="button"
                        className="glass"
                        aria-haspopup="menu"
                        aria-expanded={userMenuOpen}
                        onClick={() => setUserMenuOpen(open => !open)}
                        style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px',
                            padding: '10px',
                            borderRadius: '12px',
                            border: '1px solid var(--border-color)',
                            background: 'var(--surface-hover)',
                            color: 'inherit',
                            cursor: 'pointer',
                            userSelect: 'none',
                            textAlign: 'left'
                        }}
                    >
                        <div style={{
                            width: '32px',
                            height: '32px',
                            borderRadius: '8px',
                            // Decorative avatar gradients: the gold one is the admin marker and
                            // stays gold in both themes.
                            background: user?.is_admin ? 'linear-gradient(135deg, #FFD700, #FFA500)' : 'linear-gradient(135deg, var(--accent-solid), #0ea5e9)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'white'
                        }}>
                            {user?.is_admin ? <Crown size={16} /> : <UserIcon size={16} />}
                        </div>
                        <div style={{ flex: 1, overflow: 'hidden' }}>
                            <div style={{ color: 'var(--text-primary)', fontSize: '13px', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {user?.username}
                            </div>
                            <div style={{ color: 'var(--text-muted)', fontSize: '11px' }}>
                                UID: {user?.uid}
                            </div>
                        </div>
                        <ChevronDown
                            size={16}
                            style={{
                                color: 'var(--text-muted)',
                                transform: userMenuOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                                transition: 'transform 0.2s ease'
                            }}
                        />
                    </button>
                    <AnimatePresence>
                        {userMenuOpen && (
                            <motion.div
                                role="menu"
                                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                exit={{ opacity: 0, y: -6, scale: 0.98 }}
                                transition={{ duration: 0.16, ease: 'easeOut' }}
                                style={{
                                    position: 'absolute',
                                    left: '12px',
                                    right: '12px',
                                    top: 'calc(100% + 8px)',
                                    zIndex: 1100,
                                    padding: '6px',
                                    borderRadius: '10px',
                                    border: '1px solid var(--border-color)',
                                    background: 'var(--panel-strong)',
                                    backdropFilter: 'blur(16px)',
                                    boxShadow: 'var(--shadow-md)'
                                }}
                            >
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                        setUserMenuOpen(false);
                                        logout();
                                    }}
                                    style={{
                                        width: '100%',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '10px',
                                        padding: '10px 12px',
                                        border: 'none',
                                        borderRadius: '8px',
                                        background: 'transparent',
                                        color: 'var(--danger)',
                                        cursor: 'pointer',
                                        fontSize: '13px',
                                        fontWeight: 600,
                                        textAlign: 'left'
                                    }}
                                    onMouseEnter={(e) => e.currentTarget.style.background = 'var(--danger-soft)'}
                                    onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                                >
                                    <LogOut size={16} />
                                    <span>{t('sidebar.userMenu.logout')}</span>
                                </button>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                <nav style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                    <div>
                        {topMenuItems.map((item) => {
                            const Icon = item.icon;
                            const isActive = activeTab === item.id;
                            return (
                                <button
                                    key={item.id}
                                    onClick={() => {
                                        setActiveTab(item.id);
                                        setIsOpen(false); // Auto-close on mobile
                                    }}
                                    style={{
                                        width: '100%',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '12px',
                                        padding: '12px 16px',
                                        border: 'none',
                                        background: isActive ? 'var(--surface-color)' : 'transparent',
                                        color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                                        borderRadius: '12px',
                                        cursor: 'pointer',
                                        transition: 'var(--transition-smooth)',
                                        marginBottom: '4px',
                                        fontWeight: isActive ? 600 : 400,
                                        textAlign: 'left'
                                    }}
                                >
                                    <Icon size={18} color={isActive ? 'var(--accent-primary)' : 'currentColor'} />
                                    <span>{item.label}</span>
                                    {isActive && (
                                        <div style={{
                                            marginLeft: 'auto',
                                            width: '4px',
                                            height: '4px',
                                            borderRadius: '2px',
                                            background: 'var(--accent-primary)'
                                        }} />
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    <div style={{ marginTop: 'auto', paddingTop: '16px', borderTop: '1px solid var(--border-color)' }}>
                        {bottomMenuItems.map((item) => {
                            const Icon = item.icon;
                            const isActive = activeTab === item.id;
                            return (
                                <button
                                    key={item.id}
                                    onClick={() => {
                                        setActiveTab(item.id);
                                        setIsOpen(false); // Auto-close on mobile
                                    }}
                                    style={{
                                        width: '100%',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '12px',
                                        padding: '12px 16px',
                                        border: 'none',
                                        background: isActive ? 'var(--surface-color)' : 'transparent',
                                        color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                                        borderRadius: '12px',
                                        cursor: 'pointer',
                                        transition: 'var(--transition-smooth)',
                                        marginBottom: '4px',
                                        fontWeight: isActive ? 600 : 400,
                                        textAlign: 'left'
                                    }}
                                >
                                    <Icon size={18} color={isActive ? 'var(--accent-primary)' : 'currentColor'} />
                                    <span>{item.label}</span>
                                    {isActive && (
                                        <div style={{
                                            marginLeft: 'auto',
                                            width: '4px',
                                            height: '4px',
                                            borderRadius: '2px',
                                            background: 'var(--accent-primary)'
                                        }} />
                                    )}
                                </button>
                            );
                        })}
                    </div>
                </nav>

                <div style={{ marginTop: 'auto', borderTop: '1px solid var(--border-color)', paddingTop: '16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px', opacity: 0.6 }}>
                        <Terminal size={14} />
                        <span style={{ fontSize: '12px' }}>v0.1.0-alpha</span>
                    </div>
                </div>
            </div>
        </>
    );
};

export default Sidebar;
