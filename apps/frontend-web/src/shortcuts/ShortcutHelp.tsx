import React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Keyboard, X } from 'lucide-react';
import { SHORTCUT_DEFINITIONS, SHORTCUT_GROUPS } from './registry';
import { formatStrokes } from './keys';
import { useShortcutHelp } from './context';
import ShortcutModalScope from './ShortcutModalScope';

// The app-wide counterpart to EditorShortcutHelp, generated from the registry
// so a new binding shows up here without anyone remembering to add a row.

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

const ShortcutHelp: React.FC = () => {
    const { t } = useTranslation();
    const { isOpen, close } = useShortcutHelp();

    if (!isOpen) return null;

    const groups = SHORTCUT_GROUPS
        .map((group) => ({
            ...group,
            rows: SHORTCUT_DEFINITIONS.filter((definition) => definition.group === group.id && !definition.hidden),
        }))
        .filter((group) => group.rows.length > 0);

    return createPortal(
        <>
            <ShortcutModalScope onClose={close} />
            <div
                onClick={close}
                style={{ position: 'fixed', inset: 0, background: 'var(--overlay-scrim)', backdropFilter: 'blur(4px)', zIndex: 'var(--z-help-backdrop)' }}
            />
            <div
                role="dialog"
                aria-modal="true"
                aria-label={t('shortcuts.title', 'キーボードショートカット')}
                style={{
                    position: 'fixed', inset: 0, zIndex: 'var(--z-help)', display: 'flex',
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
                    background: 'var(--panel-bg)',
                    borderRadius: 'var(--radius-4)',
                    border: '1px solid var(--border-color)',
                    boxShadow: 'var(--shadow-lg)',
                    overflow: 'hidden',
                }}>
                    <div style={{
                        display: 'flex', alignItems: 'center', gap: 'var(--space-4)',
                        padding: 'var(--space-6) var(--space-7)', borderBottom: '1px solid var(--border-color)',
                    }}>
                        <Keyboard size={18} color="var(--info)" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ color: 'var(--text-primary)', fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>
                                {t('shortcuts.title', 'キーボードショートカット')}
                            </div>
                            <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-2)', marginTop: 'var(--space-1)' }}>
                                {t('shortcuts.subtitle', '有効なキーは画面の状態で切り替わります（プレビュー中はプレビューのキーが優先）。')}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={close}
                            className="ui-icon-button ui-icon-button--framed"
                            aria-label={t('common.close', '閉じる')}
                        >
                            <X size={15} />
                        </button>
                    </div>

                    <div style={{ overflowY: 'auto', padding: 'var(--space-6) var(--space-7) var(--space-7)' }}>
                        <div style={{ columnWidth: '380px', columnGap: 'var(--space-8)' }}>
                            {groups.map((group) => (
                                <section key={group.id} style={{ breakInside: 'avoid', marginBottom: 'var(--space-7)' }}>
                                    <h3 style={{
                                        margin: '0 0 var(--space-4)', color: 'var(--info)', fontSize: 'var(--text-2)',
                                        fontWeight: 'var(--weight-semibold)', letterSpacing: '0.04em', textTransform: 'uppercase',
                                    }}>
                                        {t(group.titleKey, group.fallback)}
                                    </h3>
                                    <dl style={{ margin: 0 }}>
                                        {group.rows.map((row) => (
                                            <div
                                                key={row.id}
                                                style={{
                                                    display: 'flex', alignItems: 'baseline', gap: 'var(--space-5)',
                                                    padding: 'var(--space-2) 0', borderBottom: '1px solid var(--border-color)',
                                                }}
                                            >
                                                <dt style={{ flex: '0 0 auto' }}>
                                                    <kbd style={keyChipStyle}>{formatStrokes(row.helpKeys ?? row.keys)}</kbd>
                                                </dt>
                                                <dd style={{ margin: 0, flex: 1, color: 'var(--text-secondary)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)' }}>
                                                    {t(row.labelKey, row.fallback)}
                                                </dd>
                                            </div>
                                        ))}
                                    </dl>
                                </section>
                            ))}
                        </div>
                        <p style={{ margin: 'var(--space-2) 0 0', color: 'var(--text-muted)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)' }}>
                            {t('shortcuts.editorNote', 'テキストエディタを開いているときは VS Code 準拠のキーが有効です（Ctrl+K Ctrl+S で一覧）。')}
                        </p>
                    </div>
                </div>
            </div>
        </>,
        document.body
    );
};

export default ShortcutHelp;
