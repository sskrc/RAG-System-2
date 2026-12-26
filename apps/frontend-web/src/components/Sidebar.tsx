import React, { useEffect } from 'react';
import { Terminal, User as UserIcon, Crown, ChevronDown, LogOut } from 'lucide-react';
import { useUser } from './UserContext';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useConfig } from '../contexts/ConfigContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { useModalLayer } from '../hooks/useModalLayer';
import { ShortcutModalScope } from '../shortcuts';
import { tabPages } from '../tabPages';
import { TABS, openTab, type TabAccess, type TabId, type TabRoute } from '../router';
import { BREAKPOINT } from '../theme/breakpoints';
import { useApiResource } from '../hooks/useApiResource';
import { apiUrl, routes } from '../lib/api';
import { buildVersionLabel, buildVersionTitle } from '../lib/buildVersion';
import type { BuildVersion } from '../types/api.generated';
import styles from './Sidebar.module.css';

interface SidebarProps {
    activeTab: TabId;
    /** Who is signed in and what is on: the pages listed are the ones they can open (the router's table). */
    access: TabAccess;
    isOpen: boolean;
    setIsOpen: (open: boolean) => void;
}

const Sidebar: React.FC<SidebarProps> = ({ activeTab, access, isOpen, setIsOpen }) => {
    const { t } = useTranslation();
    // Below WIDE the sidebar is a drawer (index.css, `.sidebar-drawer`): off
    // the screen until the menu button opens it, then over everything behind
    // a scrim - a modal dialog. Above it, a column of the page.
    const isDrawerWidth = useIsMobile(BREAKPOINT.WIDE);
    const drawerOpen = isDrawerWidth && isOpen;
    const drawerLayerRef = useModalLayer('all', { onEscape: () => setIsOpen(false) });
    // Widened with the drawer open: there is no drawer to be open any more,
    // and the scrim would otherwise stay over the desktop layout.
    useEffect(() => {
        if (isOpen && !isDrawerWidth) setIsOpen(false);
    }, [isDrawerWidth, isOpen, setIsOpen]);
    const { user, logout } = useUser();
    const { config } = useConfig();
    const instanceName = config?.instance_name?.trim() || 'RAG-System';
    const { data: build } = useApiResource<BuildVersion>(apiUrl(routes.systemVersion));
    const [userMenuOpen, setUserMenuOpen] = React.useState(false);
    const userMenuRef = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        if (!userMenuOpen) return;

        const handlePointerDown = (event: PointerEvent) => {
            if (!userMenuRef.current?.contains(event.target as Node)) {
                setUserMenuOpen(false);
            }
        };

        window.addEventListener('pointerdown', handlePointerDown);
        return () => window.removeEventListener('pointerdown', handlePointerDown);
    }, [userMenuOpen]);

    const visibleTabs = TABS.filter((tab) => tab.available(access));
    const tabButton = (tab: TabRoute) => {
        const Icon = tab.icon;
        const isActive = activeTab === tab.id;
        return (
            <button
                key={tab.id}
                onClick={() => {
                    openTab(tab.id);
                    setIsOpen(false); // Auto-close on mobile
                }}
                // Its code is on the way before the click is made.
                onPointerEnter={() => void tabPages[tab.id].prepare()}
                onFocus={() => void tabPages[tab.id].prepare()}
                className={`ui-nav-item${isActive ? ' is-active' : ''}`}
            >
                <Icon size={18} color={isActive ? 'var(--accent-primary)' : 'currentColor'} />
                <span>{t(tab.labelKey)}</span>
                {isActive && (
                    <div className={styles.activeDot} />
                )}
            </button>
        );
    };

    return (
        <>
            {/* Backdrop for mobile */}
            <AnimatePresence>
                {drawerOpen && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => setIsOpen(false)}
                        data-modal-backdrop
                        className={styles.backdrop}
                    />
                )}
            </AnimatePresence>

            {/* A closed drawer is only moved off the screen, so it is inert:
                Tab used to walk through every button in it. */}
            <div
                ref={drawerOpen ? drawerLayerRef : undefined}
                role={drawerOpen ? 'dialog' : 'navigation'}
                aria-modal={drawerOpen ? true : undefined}
                aria-label={t('sidebar.navigation')}
                inert={isDrawerWidth && !isOpen}
                className={`glass sidebar-drawer ${isOpen ? 'open' : ''}`}
            >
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
                        <div className={`${styles.avatar} ${user?.is_admin ? styles.avatarAdmin : styles.avatarStandard}`}>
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
                            className={`${styles.userMenuChevron} ${userMenuOpen ? styles.userMenuChevronOpen : styles.userMenuChevronClosed}`}
                        />
                    </button>
                    {userMenuOpen && <ShortcutModalScope onClose={() => setUserMenuOpen(false)} />}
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
                        {visibleTabs.filter((tab) => tab.group === 'top').map(tabButton)}
                    </div>

                    <div className={styles.bottomMenu}>
                        {visibleTabs.filter((tab) => tab.group === 'bottom').map(tabButton)}
                    </div>
                </nav>

                <div className={styles.footer}>
                    <div className={styles.versionRow} title={build && buildVersionTitle(build)}>
                        <Terminal size={14} />
                        {build && <span className={styles.versionLabel}>{buildVersionLabel(build)}</span>}
                    </div>
                </div>
            </div>
        </>
    );
};

export default Sidebar;
