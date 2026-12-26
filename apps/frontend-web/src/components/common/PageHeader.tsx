import React from 'react';
import DrawerMenuButton from './DrawerMenuButton';
import styles from './PageHeader.module.css';

interface PageHeaderProps {
    title: React.ReactNode;
    /** What the page is, or how much is in it. One line. */
    description?: React.ReactNode;
    onMenuClick?: () => void;
    /** The page's own actions, at the right end. */
    actions?: React.ReactNode;
}

/** The top of a page: its name, a line about it, and what can be done on it. */
const PageHeader: React.FC<PageHeaderProps> = ({ title, description, onMenuClick, actions }) => (
    <header className={styles.header}>
        {onMenuClick && <DrawerMenuButton onClick={onMenuClick} />}
        <div className={styles.text}>
            <h2 className={styles.title}>{title}</h2>
            {description && <p className={styles.description}>{description}</p>}
        </div>
        {actions && <div className={styles.actions}>{actions}</div>}
    </header>
);

export default PageHeader;
