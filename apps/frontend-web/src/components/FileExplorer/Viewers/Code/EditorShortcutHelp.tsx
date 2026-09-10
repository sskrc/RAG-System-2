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
    padding: '2px 7px',
    borderRadius: '6px',
    background: 'rgba(255, 255, 255, 0.08)',
    border: '1px solid rgba(255, 255, 255, 0.16)',
    borderBottomWidth: '2px',
    color: '#e5e7eb',
    fontFamily: 'var(--font-mono)',
    fontSize: '11.5px',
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
                    alignItems: 'center', justifyContent: 'center', padding: '16px', pointerEvents: 'none',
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
                    borderRadius: '16px',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
                    overflow: 'hidden',
                }}>
                    <div style={{
                        display: 'flex', alignItems: 'center', gap: '10px',
                        padding: '16px 20px', borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                    }}>
                        <Keyboard size={18} color="#93c5fd" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ color: '#f3f4f6', fontSize: '15px', fontWeight: 600 }}>
                                {t('editorShortcuts.title', 'キーボードショートカット')}
                            </div>
                            <div style={{ color: '#9ca3af', fontSize: '12px', marginTop: '2px' }}>
                                {t('editorShortcuts.subtitle', 'VS Code 準拠。★ はこのアプリ独自の割り当てです。')}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label={t('common.close', '閉じる')}
                            style={{
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                width: '30px', height: '30px', borderRadius: '8px', cursor: 'pointer',
                                background: 'rgba(255, 255, 255, 0.06)', border: '1px solid rgba(255, 255, 255, 0.12)', color: '#d1d5db',
                            }}
                        >
                            <X size={15} />
                        </button>
                    </div>

                    <div style={{ overflowY: 'auto', padding: '16px 20px 20px' }}>
                        <div style={{ columnWidth: '380px', columnGap: '28px' }}>
                            {EDITOR_SHORTCUT_GROUPS.map((group) => (
                                <section key={group.titleKey} style={{ breakInside: 'avoid', marginBottom: '20px' }}>
                                    <h3 style={{
                                        margin: '0 0 8px', color: '#93c5fd', fontSize: '12px',
                                        fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase',
                                    }}>
                                        {t(group.titleKey, group.fallback)}
                                    </h3>
                                    <dl style={{ margin: 0 }}>
                                        {group.rows.map((row) => (
                                            <div
                                                key={row.keys + row.labelKey}
                                                style={{
                                                    display: 'flex', alignItems: 'baseline', gap: '12px',
                                                    padding: '5px 0', borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
                                                }}
                                            >
                                                <dt style={{ flex: '0 0 auto' }}>
                                                    <kbd style={keyChipStyle}>{formatShortcutKeys(row.keys)}</kbd>
                                                </dt>
                                                <dd style={{ margin: 0, flex: 1, color: '#d1d5db', fontSize: '12.5px', lineHeight: 1.5 }}>
                                                    {row.custom && <span style={{ color: '#fbbf24', marginRight: '4px' }}>★</span>}
                                                    {t(row.labelKey, row.fallback)}
                                                </dd>
                                            </div>
                                        ))}
                                    </dl>
                                </section>
                            ))}
                        </div>
                        <p style={{ margin: '4px 0 0', color: '#6b7280', fontSize: '11.5px', lineHeight: 1.6 }}>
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
