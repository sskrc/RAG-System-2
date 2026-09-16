import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import { ShortcutModalScope } from '../../../../shortcuts';
import type { MonacoApi } from './editorShortcuts';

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
                aria-label={t('editorShortcuts.languagePickerTitle', '言語モードの選択')}
                onKeyDown={handleKeyDown}
                style={{
                    position: 'fixed', inset: 0, zIndex: 'var(--z-overlay)', display: 'flex',
                    alignItems: 'flex-start', justifyContent: 'center', padding: '12vh var(--space-6) var(--space-6)', pointerEvents: 'none',
                }}
            >
                {/* A command palette is application chrome -- it names Monaco's
                    language modes, not anything in the file -- so it takes the
                    app's dialog shape and follows the theme even while the
                    editor behind it is still pinned dark. */}
                <div className="modal-sheet" style={{
                    pointerEvents: 'auto',
                    width: '100%',
                    maxWidth: '520px',
                }}>
                    <input
                        autoFocus
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setActiveIndex(0);
                        }}
                        placeholder={t('editorShortcuts.languagePickerPlaceholder', '言語モードを選択（入力で絞り込み）')}
                        style={{
                            padding: 'var(--space-5)',
                            background: 'transparent',
                            border: 'none',
                            borderBottom: '1px solid var(--border-color)',
                            color: 'var(--text-primary)',
                            fontSize: 'var(--text-3)',
                            // no-outline: autoFocus filter inside an open menu; the menu itself is the focus context
                            outline: 'none',
                        }}
                    />
                    <ul ref={listRef} style={{ margin: 0, padding: 'var(--space-3)', listStyle: 'none', maxHeight: '46vh', overflowY: 'auto' }}>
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
                                    className="ui-state-row"
                                    style={{
                                        display: 'flex', alignItems: 'center', gap: 'var(--space-4)', width: '100%',
                                        padding: 'var(--space-3) var(--space-4)', borderRadius: 'var(--radius-2)', cursor: 'pointer', textAlign: 'left',
                                        border: 'none',
                                        '--row-base': index === activeIndex ? 'var(--accent-soft)' : 'transparent',
                                        '--row-hover': 'var(--accent-soft)',
                                        color: index === activeIndex ? 'var(--accent-on-soft)' : 'var(--text-primary)',
                                        fontSize: 'var(--text-3)',
                                    }}
                                >
                                    <span style={{ width: '14px', flex: '0 0 auto' }}>
                                        {language.id === currentLanguage && <Check size={14} color="var(--success)" />}
                                    </span>
                                    <span className="ui-text-ellipsis" style={{ flex: 1, minWidth: 0 }}>
                                        {language.label}
                                    </span>
                                    <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-2)', whiteSpace: 'nowrap' }}>
                                        {language.extensions}
                                    </span>
                                </button>
                            </li>
                        ))}
                        {matches.length === 0 && (
                            <li className="status-pane status-pane--padded" style={{ fontSize: 'var(--text-2)' }}>
                                {t('editorShortcuts.languagePickerEmpty', '一致する言語モードがありません')}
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
