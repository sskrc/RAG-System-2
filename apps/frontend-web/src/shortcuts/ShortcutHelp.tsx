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
    padding: '2px 7px',
    borderRadius: '6px',
    background: 'var(--surface-hover)',
    border: '1px solid var(--border-strong)',
    borderBottomWidth: '2px',
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-mono)',
    fontSize: '11.5px',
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
                style={{ position: 'fixed', inset: 0, background: 'var(--overlay-scrim)', backdropFilter: 'blur(4px)', zIndex: 12400 }}
            />
            <div
                role="dialog"
                aria-modal="true"
                aria-label={t('shortcuts.title', 'キーボードショートカット')}
                style={{
                    position: 'fixed', inset: 0, zIndex: 12401, display: 'flex',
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
                    background: 'var(--panel-bg)',
                    borderRadius: '16px',
                    border: '1px solid var(--border-color)',
                    boxShadow: 'var(--shadow-lg)',
                    overflow: 'hidden',
                }}>
                    <div style={{
                        display: 'flex', alignItems: 'center', gap: '10px',
                        padding: '16px 20px', borderBottom: '1px solid var(--border-color)',
                    }}>
                        <Keyboard size={18} color="var(--info)" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ color: 'var(--text-primary)', fontSize: '15px', fontWeight: 600 }}>
                                {t('shortcuts.title', 'キーボードショートカット')}
                            </div>
                            <div style={{ color: 'var(--text-secondary)', fontSize: '12px', marginTop: '2px' }}>
                                {t('shortcuts.subtitle', '有効なキーは画面の状態で切り替わります（プレビュー中はプレビューのキーが優先）。')}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={close}
                            aria-label={t('common.close', '閉じる')}
                            style={{
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                width: '30px', height: '30px', borderRadius: '8px', cursor: 'pointer',
                                background: 'var(--surface-color)', border: '1px solid var(--border-color)', color: 'var(--text-secondary)',
                            }}
                        >
                            <X size={15} />
                        </button>
                    </div>

                    <div style={{ overflowY: 'auto', padding: '16px 20px 20px' }}>
                        <div style={{ columnWidth: '380px', columnGap: '28px' }}>
                            {groups.map((group) => (
                                <section key={group.id} style={{ breakInside: 'avoid', marginBottom: '20px' }}>
                                    <h3 style={{
                                        margin: '0 0 8px', color: 'var(--info)', fontSize: '12px',
                                        fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase',
                                    }}>
                                        {t(group.titleKey, group.fallback)}
                                    </h3>
                                    <dl style={{ margin: 0 }}>
                                        {group.rows.map((row) => (
                                            <div
                                                key={row.id}
                                                style={{
                                                    display: 'flex', alignItems: 'baseline', gap: '12px',
                                                    padding: '5px 0', borderBottom: '1px solid var(--border-color)',
                                                }}
                                            >
                                                <dt style={{ flex: '0 0 auto' }}>
                                                    <kbd style={keyChipStyle}>{formatStrokes(row.helpKeys ?? row.keys)}</kbd>
                                                </dt>
                                                <dd style={{ margin: 0, flex: 1, color: 'var(--text-secondary)', fontSize: '12.5px', lineHeight: 1.5 }}>
                                                    {t(row.labelKey, row.fallback)}
                                                </dd>
                                            </div>
                                        ))}
                                    </dl>
                                </section>
                            ))}
                        </div>
                        <p style={{ margin: '4px 0 0', color: 'var(--text-muted)', fontSize: '11.5px', lineHeight: 1.6 }}>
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
