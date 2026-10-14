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
import styles from './Sidebar.module.css';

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
                        className={styles.backdrop}
                    />
                )}
            </AnimatePresence>

            <div className={`glass sidebar-drawer ${isOpen ? 'open' : ''}`}>
                <div className={styles.brand}>
                    <h1 className={`gradient-text ${styles.instanceName}`}>
                        {instanceName}
                    </h1>
                    <p className={styles.instanceTagline}>
                        {instanceName.toUpperCase()} MANAGEMENT
                    </p>
                </div>

                <div ref={userMenuRef} className={styles.userMenu}>
                    <button
                        type="button"
                        className={`glass ${styles.userMenuTrigger}`}
                        aria-haspopup="menu"
                        aria-expanded={userMenuOpen}
                        onClick={() => setUserMenuOpen(open => !open)}
                    >
                        <div className={styles.avatar} style={{
                            // Decorative avatar gradients: the gold one is the admin marker and
                            // stays gold in both themes. The ordinary one runs between
                            // the two solid fills, which is what keeps the white glyph
                            // legible on it once the theme flips.
                            background: user?.is_admin ? 'linear-gradient(135deg, #FFD700, #FFA500)' : 'linear-gradient(135deg, var(--accent-solid), var(--info-solid))'
                        }}>
                            {user?.is_admin ? <Crown size={16} /> : <UserIcon size={16} />}
                        </div>
                        <div className={styles.userInfo}>
                            <div className={`ui-text-ellipsis ${styles.username}`}>
                                {user?.username}
                            </div>
                            <div className={styles.userUid}>
                                UID: {user?.uid}
                            </div>
                        </div>
                        <ChevronDown
                            size={16}
                            className={styles.userMenuChevron}
                            style={{
                                transform: userMenuOpen ? 'rotate(180deg)' : 'rotate(0deg)'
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
                                className={styles.userMenuPopover}
                            >
                                <button
                                    className={`ui-danger-row ${styles.logoutButton}`}
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                        setUserMenuOpen(false);
                                        logout();
                                    }}
                                >
                                    <LogOut size={16} />
                                    <span>{t('sidebar.userMenu.logout')}</span>
                                </button>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                <nav className={styles.nav}>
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
                                    className={`ui-nav-item${isActive ? ' is-active' : ''}`}
                                >
                                    <Icon size={18} color={isActive ? 'var(--accent-primary)' : 'currentColor'} />
                                    <span>{item.label}</span>
                                    {isActive && (
                                        <div className={styles.activeDot} />
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    <div className={styles.bottomMenu}>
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
                                    className={`ui-nav-item${isActive ? ' is-active' : ''}`}
                                >
                                    <Icon size={18} color={isActive ? 'var(--accent-primary)' : 'currentColor'} />
                                    <span>{item.label}</span>
                                    {isActive && (
                                        <div className={styles.activeDot} />
                                    )}
                                </button>
                            );
                        })}
                    </div>
                </nav>

                <div className={styles.footer}>
                    <div className={styles.versionRow}>
                        <Terminal size={14} />
                        <span className={styles.versionLabel}>v0.1.0-alpha</span>
                    </div>
                </div>
            </div>
        </>
    );
};

export default Sidebar;
