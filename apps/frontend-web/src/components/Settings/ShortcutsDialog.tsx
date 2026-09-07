import React from 'react';
import { Keyboard, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';

// One row of the reference. `keys` holds the alternatives that trigger the same
// action, and each alternative holds the keys pressed together:
//   [['Ctrl', 'A']]        -> Ctrl + A
//   [['Space'], ['K']]     -> Space / K
type Shortcut = { keys: string[][]; action: string };
type ShortcutGroup = { title: string; shortcuts: Shortcut[] };

interface ShortcutsDialogProps {
    open: boolean;
    onClose: () => void;
}

const isApplePlatform = () => {
    if (typeof navigator === 'undefined') return false;
    const platform = navigator.platform || '';
    return /Mac|iPhone|iPad|iPod/.test(platform) || /Mac OS X/.test(navigator.userAgent || '');
};

const ShortcutsDialog: React.FC<ShortcutsDialogProps> = ({ open, onClose }) => {
    const { t } = useTranslation();
    const isMobile = useIsMobile();

    // Escape closes the reference without disturbing whatever is behind it.
    React.useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [onClose, open]);

    if (!open) return null;

    const mod = isApplePlatform() ? '⌘' : 'Ctrl';
    const alt = isApplePlatform() ? 'Option' : 'Alt';

    const groups: ShortcutGroup[] = [
        {
            title: t('settings.shortcuts.groups.explorer', 'File list'),
            shortcuts: [
                { keys: [['↑'], ['↓'], ['←'], ['→']], action: t('settings.shortcuts.actions.moveSelection', 'Move the selection') },
                { keys: [['Shift', '↑'], ['Shift', '↓'], ['Shift', '←'], ['Shift', '→']], action: t('settings.shortcuts.actions.extendSelection', 'Extend the selection') },
                { keys: [[mod, 'A']], action: t('settings.shortcuts.actions.selectAll', 'Select all') },
                { keys: [['Space']], action: t('settings.shortcuts.actions.previewOrAdd', 'Open the preview, or add to the selection') },
                { keys: [['Enter']], action: t('settings.shortcuts.actions.open', 'Open') },
                { keys: [['F2']], action: t('settings.shortcuts.actions.rename', 'Rename') },
                { keys: [['Delete']], action: t('settings.shortcuts.actions.trash', 'Move to trash') },
                { keys: [['Shift', 'Delete']], action: t('settings.shortcuts.actions.deleteForever', 'Delete permanently') },
                { keys: [[mod, 'C'], [mod, 'X'], [mod, 'V']], action: t('settings.shortcuts.actions.clipboard', 'Copy / cut / paste') },
                { keys: [[mod, 'F']], action: t('settings.shortcuts.actions.search', 'Search') },
                { keys: [[mod, 'Shift', '1-4'], [mod, 'Shift', '5-8']], action: t('settings.shortcuts.actions.viewMode', 'Grid view / list view') },
                { keys: [[alt, '↑']], action: t('settings.shortcuts.actions.goUp', 'Go up one level') },
                { keys: [[alt, '←'], [alt, '→']], action: t('settings.shortcuts.actions.history', 'Back / forward') },
                { keys: [[alt, 'Enter']], action: t('settings.shortcuts.actions.details', 'Show details') },
            ],
        },
        {
            title: t('settings.shortcuts.groups.preview', 'Preview'),
            shortcuts: [
                { keys: [['Esc']], action: t('settings.shortcuts.actions.closePreview', 'Close (leaves fullscreen first)') },
                { keys: [['←'], ['→']], action: t('settings.shortcuts.actions.prevNextFile', 'Previous / next file') },
                { keys: [['Shift', 'N'], ['Shift', 'P']], action: t('settings.shortcuts.actions.prevNextFileFromPlayer', 'Next / previous file (works while using the player)') },
                { keys: [['Space']], action: t('settings.shortcuts.actions.playPause', 'Play / pause') },
                { keys: [[mod, 'S']], action: t('settings.shortcuts.actions.save', 'Save (text and drawio files)') },
                { keys: [[mod, 'L']], action: t('settings.shortcuts.actions.aiChat', 'Toggle AI chat') },
            ],
        },
        {
            title: t('settings.shortcuts.groups.player', 'Video and audio player'),
            shortcuts: [
                { keys: [['Space'], ['K']], action: t('settings.shortcuts.actions.playPause', 'Play / pause') },
                { keys: [['J'], ['L']], action: t('settings.shortcuts.actions.seek10', 'Back / forward 10 seconds') },
                { keys: [['←'], ['→']], action: t('settings.shortcuts.actions.seek5', 'Back / forward 5 seconds') },
                { keys: [['↑'], ['↓']], action: t('settings.shortcuts.actions.volume', 'Volume up / down 5%') },
                { keys: [['M']], action: t('settings.shortcuts.actions.mute', 'Toggle mute') },
                { keys: [['F']], action: t('settings.shortcuts.actions.fullscreen', 'Toggle fullscreen') },
                { keys: [['C']], action: t('settings.shortcuts.actions.subtitles', 'Toggle subtitles') },
                { keys: [['0-9']], action: t('settings.shortcuts.actions.seekPercent', 'Jump to 0%-90% of the timeline') },
                { keys: [['Home'], ['End']], action: t('settings.shortcuts.actions.startEnd', 'Jump to the start / end') },
                { keys: [[','], ['.']], action: t('settings.shortcuts.actions.frameStep', 'Step back / forward one frame') },
                { keys: [['Shift', ','], ['Shift', '.']], action: t('settings.shortcuts.actions.playbackRate', 'Decrease / increase the playback speed') },
            ],
        },
        {
            title: t('settings.shortcuts.groups.comic', 'Comic viewer'),
            shortcuts: [
                { keys: [['←'], ['→']], action: t('settings.shortcuts.actions.turnPage', 'Turn the page (follows the reading direction)') },
            ],
        },
    ];

    const keyChip = (label: string, key: string) => (
        <kbd
            key={key}
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                minWidth: '24px',
                justifyContent: 'center',
                padding: '3px 7px',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                background: 'rgba(255, 255, 255, 0.06)',
                boxShadow: 'inset 0 -1px 0 rgba(0, 0, 0, 0.25)',
                fontSize: '12px',
                fontFamily: 'inherit',
                fontWeight: 600,
                lineHeight: 1.4,
                whiteSpace: 'nowrap',
                color: 'var(--text-primary)',
            }}
        >
            {label}
        </kbd>
    );

    const separator = (label: string, key: string) => (
        <span key={key} style={{ fontSize: '11px', color: 'var(--text-muted)', padding: '0 1px' }}>{label}</span>
    );

    return (
        <div
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 1200,
                background: 'rgba(0, 0, 0, 0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: isMobile ? '12px' : '24px',
            }}
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div
                className="glass"
                role="dialog"
                aria-modal="true"
                aria-label={t('settings.shortcuts.title', 'Keyboard shortcuts')}
                style={{
                    width: 'min(760px, 100%)',
                    maxHeight: 'min(760px, calc(var(--app-viewport-height) - 32px))',
                    borderRadius: '8px',
                    border: '1px solid var(--border-color)',
                    boxShadow: '0 24px 80px rgba(0,0,0,0.45)',
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    color: 'var(--text-primary)',
                    background: 'rgba(20, 20, 24, 0.96)',
                }}
            >
                <div
                    style={{
                        height: '48px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        padding: '0 14px',
                        borderBottom: '1px solid var(--border-color)',
                        background: 'rgba(255,255,255,0.04)',
                        flexShrink: 0,
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, fontWeight: 700 }}>
                        <Keyboard size={18} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {t('settings.shortcuts.title', 'Keyboard shortcuts')}
                        </span>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="glass"
                        aria-label={t('common.close', 'Close')}
                        title={t('common.close', 'Close')}
                        style={{
                            width: '34px',
                            height: '34px',
                            border: '1px solid var(--border-color)',
                            borderRadius: '8px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--text-primary)',
                            cursor: 'pointer',
                            flexShrink: 0,
                        }}
                    >
                        <X size={16} />
                    </button>
                </div>

                <div style={{ padding: isMobile ? '14px' : '20px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '22px' }}>
                    <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-muted)', lineHeight: 1.6 }}>
                        {t(
                            'settings.shortcuts.description',
                            'The player keys follow YouTube and are active while the player has focus. Click the player, or just open a video or audio file, to arm them.',
                        )}
                    </p>

                    {groups.map((group) => (
                        <section key={group.title} style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                            <h4
                                style={{
                                    margin: '0 0 8px',
                                    fontSize: '12px',
                                    fontWeight: 700,
                                    letterSpacing: '0.06em',
                                    textTransform: 'uppercase',
                                    color: 'var(--accent-primary)',
                                }}
                            >
                                {group.title}
                            </h4>
                            {group.shortcuts.map((shortcut, index) => (
                                <div
                                    key={`${group.title}-${index}`}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'baseline',
                                        justifyContent: 'space-between',
                                        gap: '16px',
                                        padding: '7px 0',
                                        borderTop: index === 0 ? 'none' : '1px solid rgba(255,255,255,0.05)',
                                        flexDirection: isMobile ? 'column' : 'row',
                                    }}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', flexShrink: 0 }}>
                                        {shortcut.keys.map((combo, comboIndex) => (
                                            <React.Fragment key={comboIndex}>
                                                {comboIndex > 0 && separator('/', `alt-${comboIndex}`)}
                                                {combo.map((key, keyIndex) => (
                                                    <React.Fragment key={keyIndex}>
                                                        {keyIndex > 0 && separator('+', `plus-${comboIndex}-${keyIndex}`)}
                                                        {keyChip(key, `${comboIndex}-${keyIndex}`)}
                                                    </React.Fragment>
                                                ))}
                                            </React.Fragment>
                                        ))}
                                    </div>
                                    <div style={{ fontSize: '13px', color: 'var(--text-muted)', textAlign: isMobile ? 'left' : 'right', minWidth: 0 }}>
                                        {shortcut.action}
                                    </div>
                                </div>
                            ))}
                        </section>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default ShortcutsDialog;
