import React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Keyboard, X } from 'lucide-react';
import { ShortcutModalScope } from '../../../../shortcuts';
import { EDITOR_SHORTCUT_GROUPS, formatShortcutKeys } from './editorShortcuts';
import styles from './EditorShortcutHelp.module.css';

interface EditorShortcutHelpProps {
    isOpen: boolean;
    onClose: () => void;
}

// Deliberately the same chip as the app-wide sheet in
// `src/shortcuts/ShortcutHelp.tsx`: the two are read side by side (that one
// points at this one in its footer note), so a drift between them reads as a
// bug. Kept as a local object rather than a shared class because those two
// files are the only callers.
const keyChipStyle: React.CSSProperties = {
    display: 'inline-block',
    padding: 'var(--space-1) var(--space-3)',
    borderRadius: 'var(--radius-1)',
    background: 'var(--surface-hover)',
    border: '1px solid var(--border-strong)',
    borderBottomWidth: '2px',
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--text-2)',
    whiteSpace: 'nowrap',
};

const EditorShortcutHelp: React.FC<EditorShortcutHelpProps> = ({ isOpen, onClose }) => {
    const { t } = useTranslation();

    if (!isOpen) return null;

    return createPortal(
        <>
            {/* Takes the keyboard from everything underneath -- the preview
                overlay included -- and wires Escape to close. */}
            <ShortcutModalScope onClose={onClose} />
            <div className="modal-backdrop" onClick={onClose} />
            <div
                role="dialog"
                aria-modal="true"
                aria-label={t('editorShortcuts.title')}
                className={styles.dialogLayer}
            >
                {/* This sheet is application chrome, not a view of the file, so
                    it takes the app's dialog shape and follows the theme even
                    though the editor behind it is still pinned dark. */}
                <div className={`modal-sheet ${styles.sheet}`}>
                    <div className={styles.header}>
                        <Keyboard size={18} color="var(--info)" />
                        <div className={styles.headerText}>
                            <div className={styles.title}>
                                {t('editorShortcuts.title')}
                            </div>
                            <div className={styles.subtitle}>
                                {t('editorShortcuts.subtitle')}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            className="ui-icon-button ui-icon-button--framed"
                            aria-label={t('common.close')}
                        >
                            <X size={15} />
                        </button>
                    </div>

                    <div className={styles.body}>
                        <div className={styles.groupColumns}>
                            {EDITOR_SHORTCUT_GROUPS.map((group) => (
                                <section key={group.titleKey} className={styles.group}>
                                    <h3 className={styles.groupTitle}>
                                        {t(group.titleKey, group.fallback)}
                                    </h3>
                                    <dl className={styles.shortcutList}>
                                        {group.rows.map((row) => (
                                            <div
                                                key={row.keys + row.labelKey}
                                                className={styles.shortcutRow}
                                            >
                                                <dt className={styles.shortcutKeys}>
                                                    <kbd style={keyChipStyle}>{formatShortcutKeys(row.keys)}</kbd>
                                                </dt>
                                                <dd className={styles.shortcutLabel}>
                                                    {row.custom && <span className={styles.customMark}>★</span>}
                                                    {t(row.labelKey, row.fallback)}
                                                </dd>
                                            </div>
                                        ))}
                                    </dl>
                                </section>
                            ))}
                        </div>
                        <p className={styles.browserNote}>
                            {t('editorShortcuts.browserNote')}
                        </p>
                    </div>
                </div>
            </div>
        </>,
        document.body
    );
};

export default EditorShortcutHelp;
