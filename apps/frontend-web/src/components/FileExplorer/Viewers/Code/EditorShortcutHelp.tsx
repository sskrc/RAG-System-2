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

const keyChipStyle: React.CSSProperties = {
    display: 'inline-block',
    padding: 'var(--space-1) var(--space-3)',
    borderRadius: 'var(--radius-1)',
    background: 'rgba(255, 255, 255, 0.08)',
    border: '1px solid rgba(255, 255, 255, 0.16)',
    borderBottomWidth: '2px',
    color: '#e5e7eb',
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
            <div
                onClick={onClose}
                style={{ position: 'fixed', inset: 0, background: 'rgba(0, 0, 0, 0.6)', backdropFilter: 'blur(4px)', zIndex: 'var(--z-overlay-backdrop)' }}
            />
            <div
                role="dialog"
                aria-modal="true"
                aria-label={t('editorShortcuts.title', 'キーボードショートカット')}
                style={{
                    position: 'fixed', inset: 0, zIndex: 'var(--z-overlay)', display: 'flex',
                    alignItems: 'center', justifyContent: 'center', padding: 'var(--space-6)', pointerEvents: 'none',
                }}
            >
                <div style={{
                    pointerEvents: 'auto',
                    width: '100%',
                    maxWidth: '900px',
                    maxHeight: '86vh',
                    display: 'flex',
                    flexDirection: 'column',
                    background: '#1e1e2e',
                    borderRadius: 'var(--radius-4)',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                    overflow: 'hidden',
                }}>
                    <div style={{
                        display: 'flex', alignItems: 'center', gap: 'var(--space-4)',
                        padding: 'var(--space-6) var(--space-7)', borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                    }}>
                        <Keyboard size={18} color="#93c5fd" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ color: '#f3f4f6', fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>
                                {t('editorShortcuts.title', 'キーボードショートカット')}
                            </div>
                            <div style={{ color: '#9ca3af', fontSize: 'var(--text-2)', marginTop: 'var(--space-1)' }}>
                                {t('editorShortcuts.subtitle', 'VS Code 準拠。★ はこのアプリ独自の割り当てです。')}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label={t('common.close', '閉じる')}
                            style={{
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                width: '30px', height: '30px', borderRadius: 'var(--radius-2)', cursor: 'pointer',
                                background: 'rgba(255, 255, 255, 0.06)', border: '1px solid rgba(255, 255, 255, 0.12)', color: '#d1d5db',
                            }}
                        >
                            <X size={15} />
                        </button>
                    </div>

                    <div style={{ overflowY: 'auto', padding: 'var(--space-6) var(--space-7) var(--space-7)' }}>
                        <div style={{ columnWidth: '380px', columnGap: 'var(--space-8)' }}>
                            {EDITOR_SHORTCUT_GROUPS.map((group) => (
                                <section key={group.titleKey} style={{ breakInside: 'avoid', marginBottom: 'var(--space-7)' }}>
                                    <h3 style={{
                                        margin: '0 0 var(--space-4)', color: '#93c5fd', fontSize: 'var(--text-2)',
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
                                                    padding: 'var(--space-2) 0', borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
                                                }}
                                            >
                                                <dt style={{ flex: '0 0 auto' }}>
                                                    <kbd style={keyChipStyle}>{formatShortcutKeys(row.keys)}</kbd>
                                                </dt>
                                                <dd style={{ margin: 0, flex: 1, color: '#d1d5db', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)' }}>
                                                    {row.custom && <span style={{ color: '#fbbf24', marginRight: 'var(--space-2)' }}>★</span>}
                                                    {t(row.labelKey, row.fallback)}
                                                </dd>
                                            </div>
                                        ))}
                                    </dl>
                                </section>
                            ))}
                        </div>
                        <p style={{ margin: 'var(--space-2) 0 0', color: '#6b7280', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)' }}>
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
