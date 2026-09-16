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
                padding: 'var(--space-1) var(--space-3)',
                borderRadius: 'var(--radius-1)',
                // The keycap's lip is a thicker bottom border, not an inset
                // shadow: the shadow was a raw black that stayed black when
                // the theme went light. Same expression as the twin keycap in
                // src/shortcuts/ShortcutHelp.tsx.
                border: '1px solid var(--border-strong)',
                borderBottomWidth: '2px',
                background: 'var(--surface-hover)',
                fontSize: 'var(--text-2)',
                fontFamily: 'inherit',
                fontWeight: 'var(--weight-semibold)',
                lineHeight: 'var(--leading-normal)',
                whiteSpace: 'nowrap',
                color: 'var(--text-primary)',
            }}
        >
            {label}
        </kbd>
    );

    const separator = (label: string, key: string) => (
        <span key={key} style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', padding: '0 var(--space-1)' }}>{label}</span>
    );

    return (
        <div
            className="modal-backdrop modal-backdrop--center"
            style={{ zIndex: 'var(--z-overlay-stacked)', padding: 'var(--pad-section)' }}
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div
                className="modal-sheet"
                role="dialog"
                aria-modal="true"
                aria-label={t('settings.shortcuts.title', 'Keyboard shortcuts')}
                style={{
                    width: 'min(760px, 100%)',
                    maxHeight: 'min(760px, calc(var(--app-viewport-height) - 32px))',
                    borderRadius: 'var(--radius-2)',
                }}
            >
                <div
                    style={{
                        height: '48px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--space-5)',
                        padding: '0 var(--space-5)',
                        borderBottom: '1px solid var(--border-color)',
                        background: 'var(--surface-hover)',
                        flexShrink: 0,
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0, fontWeight: 'var(--weight-bold)' }}>
                        <Keyboard size={18} />
                        <span className="ui-text-ellipsis" >
                            {t('settings.shortcuts.title', 'Keyboard shortcuts')}
                        </span>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="ui-icon-button ui-icon-button--framed"
                        aria-label={t('common.close', 'Close')}
                        title={t('common.close', 'Close')}
                    >
                        <X size={16} />
                    </button>
                </div>

                <div style={{ padding: isMobile ? 'var(--space-5)' : 'var(--space-7)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-7)' }}>
                    <p style={{ margin: 0, fontSize: 'var(--text-3)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                        {t(
                            'settings.shortcuts.description',
                            'The player keys follow YouTube and are active while the player has focus. Click the player, or just open a video or audio file, to arm them.',
                        )}
                    </p>

                    {groups.map((group) => (
                        <section key={group.title} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                            <h4
                                style={{
                                    margin: '0 0 var(--space-4)',
                                    fontSize: 'var(--text-2)',
                                    fontWeight: 'var(--weight-bold)',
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
                                        gap: 'var(--space-6)',
                                        padding: 'var(--space-3) 0',
                                        borderTop: index === 0 ? 'none' : '1px solid var(--border-color)',
                                        flexDirection: isMobile ? 'column' : 'row',
                                    }}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap', flexShrink: 0 }}>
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
                                    <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)', textAlign: isMobile ? 'left' : 'right', minWidth: 0 }}>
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
