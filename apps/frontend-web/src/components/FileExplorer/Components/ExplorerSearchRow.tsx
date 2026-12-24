import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpDown, ChevronDown, ChevronUp, Search } from 'lucide-react';
import { SORT_KEYS } from './FileList';
import type { ExplorerSort } from '../utils/useExplorerView';
import styles from './ExplorerSearchRow.module.css';

interface ExplorerSearchRowProps {
    search: string;
    onSearchChange: (value: string) => void;
    searchInputRef: React.RefObject<HTMLInputElement | null>;
    sort: ExplorerSort;
    onSort: (key: string) => void;
}

/**
 * The phone's search box and sort menu, above the listing. Below WIDE the
 * column header is hidden -- 43px to say "Name" and "Size", which the rows
 * underneath already say -- so the sort control it carried moves here.
 */
const ExplorerSearchRow: React.FC<ExplorerSearchRowProps> = ({ search, onSearchChange, searchInputRef, sort, onSort }) => {
    const { t } = useTranslation();
    const [menuOpen, setMenuOpen] = useState(false);
    const anchorRef = useRef<HTMLDivElement>(null);

    // Same shape as the create/upload menus in ExplorerToolbar: a pointer
    // anywhere outside the anchor closes it. `touchstart` is passive -- the
    // menu only closes, it never needs to swallow the touch.
    useEffect(() => {
        if (!menuOpen) return undefined;
        const closeOnOutside = (event: PointerEvent | MouseEvent | TouchEvent) => {
            if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) setMenuOpen(false);
        };
        document.addEventListener('pointerdown', closeOnOutside);
        document.addEventListener('touchstart', closeOnOutside, { passive: true });
        return () => {
            document.removeEventListener('pointerdown', closeOnOutside);
            document.removeEventListener('touchstart', closeOnOutside);
        };
    }, [menuOpen]);

    const directionIcon = sort.direction === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />;
    return (
        <div className={`flex items-center explorer-search-row ${styles.searchRow}`}>
            <div className={`flex-1 ${styles.searchField}`}>
                <Search size={16} className={styles.searchIcon} />
                <input
                    ref={searchInputRef}
                    type="text"
                    placeholder={t('explorer.searchPlaceholder')}
                    aria-label={t('explorer.searchLabel')}
                    value={search}
                    onChange={(e) => onSearchChange(e.target.value)}
                    className={`w-full bg-surface ${styles.searchInput}`}
                />
            </div>
            <div ref={anchorRef} className={styles.sortMenuAnchor}>
                <button
                    type="button"
                    className="explorer-sort-button"
                    aria-expanded={menuOpen}
                    aria-label={t('explorer.sort.label')}
                    onClick={() => setMenuOpen((open) => !open)}
                >
                    <ArrowUpDown size={14} />
                    <span className="ui-text-ellipsis">{t(`explorer.sort.${sort.key}`)}</span>
                    {directionIcon}
                </button>
                {menuOpen && (
                    <div className="explorer-sort-menu">
                        {SORT_KEYS.map((key) => (
                            <button
                                key={key}
                                type="button"
                                className="file-context-menu-item"
                                onClick={() => {
                                    onSort(key);
                                    setMenuOpen(false);
                                }}
                            >
                                <span className="explorer-sort-menu-mark">{sort.key === key && directionIcon}</span>
                                {t(`explorer.sort.${key}`)}
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};

export default ExplorerSearchRow;
