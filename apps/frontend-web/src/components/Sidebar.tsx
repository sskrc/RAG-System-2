import React, { useEffect } from 'react';
import { ChevronsUpDown, Database, LogOut, User as UserIcon } from 'lucide-react';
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
                aria-current={isActive ? 'page' : undefined}
                className={`ui-nav-item${isActive ? ' is-active' : ''}`}
            >
                <Icon size={18} />
                <span>{t(tab.labelKey)}</span>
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
                className={`sidebar-drawer ${isOpen ? 'open' : ''}`}
            >
                <div className={styles.brand}>
                    <span className={styles.brandMark} aria-hidden="true"><Database size={16} /></span>
                    <h1 className={`ui-text-ellipsis ${styles.instanceName}`} title={instanceName}>{instanceName}</h1>
                </div>

                <nav className={styles.nav}>
                    <div className={styles.navGroup}>
                        {visibleTabs.filter((tab) => tab.group === 'top').map(tabButton)}
                    </div>

                    <div className={`${styles.navGroup} ${styles.bottomMenu}`}>
                        {visibleTabs.filter((tab) => tab.group === 'bottom').map(tabButton)}
                    </div>
                </nav>

                <div ref={userMenuRef} className={styles.userMenu}>
                    <button
                        type="button"
                        className={`ui-hover-soft ${styles.userMenuTrigger}`}
                        aria-haspopup="menu"
                        aria-expanded={userMenuOpen}
                        onClick={() => setUserMenuOpen(open => !open)}
                    >
                        <span className={styles.avatar} aria-hidden="true">
                            {user?.username ? user.username.slice(0, 1).toUpperCase() : <UserIcon size={16} />}
                        </span>
                        <div className={styles.userInfo}>
                            <div className={`ui-text-ellipsis ${styles.username}`}>
                                {user?.username}
                            </div>
                            {user?.is_admin && <div className={styles.userRole}>{t('sidebar.userMenu.admin')}</div>}
                        </div>
                        <ChevronsUpDown size={16} className={styles.userMenuChevron} />
                    </button>
                    {userMenuOpen && <ShortcutModalScope onClose={() => setUserMenuOpen(false)} />}
                    <AnimatePresence>
                        {userMenuOpen && (
                            <motion.div
                                role="menu"
                                initial={{ opacity: 0, y: 6 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: 6 }}
                                transition={{ duration: 0.16, ease: 'easeOut' }}
                                className={`ui-popup ${styles.userMenuPopover}`}
                            >
                                <div className={styles.userMenuFacts}>
                                    <div>UID: {user?.uid}</div>
                                    {build && <div title={buildVersionTitle(build)}>{buildVersionLabel(build)}</div>}
                                </div>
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
            </div>
        </>
    );
};

export default Sidebar;
