import React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Keyboard, X } from 'lucide-react';
import { ShortcutModalScope } from '../../../../shortcuts';
import { EDITOR_SHORTCUT_GROUPS, formatShortcutKeys } from './editorShortcuts';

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
                aria-label={t('editorShortcuts.title', 'キーボードショートカット')}
                style={{
                    position: 'fixed', inset: 0, zIndex: 'var(--z-overlay)', display: 'flex',
                    alignItems: 'center', justifyContent: 'center', padding: 'var(--space-6)', pointerEvents: 'none',
                }}
            >
                {/* This sheet is application chrome, not a view of the file, so
                    it takes the app's dialog shape and follows the theme even
                    though the editor behind it is still pinned dark. */}
                <div className="modal-sheet" style={{
                    pointerEvents: 'auto',
                    width: '100%',
                    maxWidth: '900px',
                    maxHeight: '86vh',
                }}>
                    <div style={{
                        display: 'flex', alignItems: 'center', gap: 'var(--space-4)',
                        padding: 'var(--space-6) var(--space-7)', borderBottom: '1px solid var(--border-color)',
                    }}>
                        <Keyboard size={18} color="var(--info)" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ color: 'var(--text-primary)', fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>
                                {t('editorShortcuts.title', 'キーボードショートカット')}
                            </div>
                            <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-2)', marginTop: 'var(--space-1)' }}>
                                {t('editorShortcuts.subtitle', 'VS Code 準拠。★ はこのアプリ独自の割り当てです。')}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            className="ui-icon-button ui-icon-button--framed"
                            aria-label={t('common.close', '閉じる')}
                        >
                            <X size={15} />
                        </button>
                    </div>

                    <div style={{ overflowY: 'auto', padding: 'var(--space-6) var(--space-7) var(--space-7)' }}>
                        <div style={{ columnWidth: '380px', columnGap: 'var(--space-8)' }}>
                            {EDITOR_SHORTCUT_GROUPS.map((group) => (
                                <section key={group.titleKey} style={{ breakInside: 'avoid', marginBottom: 'var(--space-7)' }}>
                                    <h3 style={{
                                        margin: '0 0 var(--space-4)', color: 'var(--info)', fontSize: 'var(--text-2)',
                                        fontWeight: 'var(--weight-semibold)', letterSpacing: '0.04em', textTransform: 'uppercase',
                                    }}>
                                        {t(group.titleKey, group.fallback)}
                                    </h3>
                                    <dl style={{ margin: 0 }}>
                                        {group.rows.map((row) => (
                                            <div
                                                key={row.keys + row.labelKey}
                                                style={{
                                                    display: 'flex', alignItems: 'baseline', gap: 'var(--space-5)',
                                                    padding: 'var(--space-2) 0', borderBottom: '1px solid var(--border-hairline)',
                                                }}
                                            >
                                                <dt style={{ flex: '0 0 auto' }}>
                                                    <kbd style={keyChipStyle}>{formatShortcutKeys(row.keys)}</kbd>
                                                </dt>
                                                <dd style={{ margin: 0, flex: 1, color: 'var(--text-secondary)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)' }}>
                                                    {row.custom && <span style={{ color: 'var(--warning)', marginRight: 'var(--space-2)' }}>★</span>}
                                                    {t(row.labelKey, row.fallback)}
                                                </dd>
                                            </div>
                                        ))}
                                    </dl>
                                </section>
                            ))}
                        </div>
                        <p style={{ margin: 'var(--space-2) 0 0', color: 'var(--text-muted)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)' }}>
                            {t('editorShortcuts.browserNote', 'Ctrl+W / Ctrl+N / Ctrl+T / Ctrl+Tab などはブラウザが予約しているため割り当てできません。ファイルの移動は Shift+N / Shift+P（エディタの外）を使ってください。')}
                        </p>
                    </div>
                </div>
            </div>
        </>,
        document.body
    );
};

export default EditorShortcutHelp;
