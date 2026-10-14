import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import { ShortcutModalScope } from '../../../../shortcuts';
import type { MonacoApi } from './editorShortcuts';
import styles from './EditorLanguagePicker.module.css';

// Monaco's own language metadata type is not reachable through the type
// re-exports available here, so the shape is declared locally.
interface MonacoLanguageInfo {
    id: string;
    aliases?: string[];
    extensions?: string[];
}

interface LanguageEntry {
    id: string;
    label: string;
    extensions: string;
}

interface EditorLanguagePickerProps {
    monaco: MonacoApi | null;
    currentLanguage: string;
    onSelect: (languageId: string) => void;
    onClose: () => void;
}

/**
 * Ctrl+K M — VS Code's "Change Language Mode", scoped to the open file. The
 * parent mounts it only while it is open, so the filter starts empty each time.
 */
const EditorLanguagePicker: React.FC<EditorLanguagePickerProps> = ({
    monaco,
    currentLanguage,
    onSelect,
    onClose,
}) => {
    const { t } = useTranslation();
    const [query, setQuery] = useState('');
    const [activeIndex, setActiveIndex] = useState(0);
    const listRef = useRef<HTMLUListElement | null>(null);

    const languages = useMemo<LanguageEntry[]>(() => {
        if (!monaco) return [];
        return (monaco.languages.getLanguages() as MonacoLanguageInfo[])
            .map((language): LanguageEntry => ({
                id: language.id,
                label: language.aliases?.[0] || language.id,
                extensions: (language.extensions || []).join(' '),
            }))
            .sort((a: LanguageEntry, b: LanguageEntry) => a.label.localeCompare(b.label));
    }, [monaco]);

    const matches = useMemo(() => {
        const needle = query.trim().toLowerCase();
        if (!needle) return languages;
        return languages.filter((language) => (
            language.label.toLowerCase().includes(needle)
            || language.id.toLowerCase().includes(needle)
            || language.extensions.toLowerCase().includes(needle)
        ));
    }, [languages, query]);

    useEffect(() => {
        const active = listRef.current?.children[activeIndex];
        if (active instanceof HTMLElement) active.scrollIntoView({ block: 'nearest' });
    }, [activeIndex, matches]);

    const handleKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (matches.length === 0) return;
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setActiveIndex((current) => (current + step + matches.length) % matches.length);
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            const picked = matches[activeIndex];
            if (picked) onSelect(picked.id);
            return;
        }
        // Escape is handled by the modal scope below, which also keeps it from
        // reaching the preview overlay.
    };

    return createPortal(
        <>
            <ShortcutModalScope onClose={onClose} />
            <div className="modal-backdrop" onClick={onClose} />
            <div
                role="dialog"
                aria-modal="true"
                aria-label={t('editorShortcuts.languagePickerTitle')}
                onKeyDown={handleKeyDown}
                className={styles.dialogLayer}
            >
                {/* A command palette is application chrome -- it names Monaco's
                    language modes, not anything in the file -- so it takes the
                    app's dialog shape and follows the theme even while the
                    editor behind it is still pinned dark. */}
                <div className={`modal-sheet ${styles.paletteSheet}`}>
                    <input
                        autoFocus
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setActiveIndex(0);
                        }}
                        placeholder={t('editorShortcuts.languagePickerPlaceholder')}
                        className={styles.filterInput}
                    />
                    <ul ref={listRef} className={styles.languageList}>
                        {matches.map((language, index) => (
                            <li key={language.id}>
                                <button
                                    type="button"
                                    onMouseEnter={() => setActiveIndex(index)}
                                    onClick={() => onSelect(language.id)}
                                    // `.ui-state-row` rather than an inline fill: the
                                    // highlight is state-driven (the arrow keys move it
                                    // as well as the pointer), so it goes in as
                                    // `--row-base`. `--row-hover` is pinned to the same
                                    // wash because the pointer entering a row also makes
                                    // it the active one -- two different tints here would
                                    // read as two different kinds of selection.
                                    className={`ui-state-row ${styles.languageRow}`}
                                    style={{
                                        '--row-base': index === activeIndex ? 'var(--accent-soft)' : 'transparent',
                                        color: index === activeIndex ? 'var(--accent-on-soft)' : 'var(--text-primary)',
                                    }}
                                >
                                    <span className={styles.currentMark}>
                                        {language.id === currentLanguage && <Check size={14} color="var(--success)" />}
                                    </span>
                                    <span className={`ui-text-ellipsis ${styles.languageLabel}`}>
                                        {language.label}
                                    </span>
                                    <span className={styles.languageExtensions}>
                                        {language.extensions}
                                    </span>
                                </button>
                            </li>
                        ))}
                        {matches.length === 0 && (
                            <li className={`status-pane status-pane--padded ${styles.emptyNote}`}>
                                {t('editorShortcuts.languagePickerEmpty')}
                            </li>
                        )}
                    </ul>
                </div>
            </div>
        </>,
        document.body
    );
};

export default EditorLanguagePicker;
