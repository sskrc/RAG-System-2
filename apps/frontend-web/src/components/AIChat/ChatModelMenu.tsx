import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { motion } from 'framer-motion';
import { Brain, Check, ChevronDown, ChevronRight, CircleAlert } from 'lucide-react';
import { ShortcutModalScope } from '../../shortcuts';
import type { ChatModelOption, ThinkingChoice, ThinkingEffort } from './chatTypes';

interface ChatModelMenuProps {
    models: ChatModelOption[];
    active: ChatModelOption | undefined;
    /** A turn is answering: the model cannot change under it. */
    disabled: boolean;
    onSelect: (id: string) => void;
    /** The thinking steps of the row in use (`useChatAgentSettings`). */
    thinking: ThinkingChoice;
}

/** The width the thinking list takes beside the menu (`.chat-model-submenu`), with its gap. */
const SUBMENU_SPACE = 228;

/** The chip's title: the display name, and that the server did not answer. */
const describe = (model: ChatModelOption | undefined, unreachable: string) => (
    model
        ? [model.label, model.reachable === false ? unreachable : undefined].filter(Boolean).join(' · ')
        : undefined
);

/** A step's name. The row's own reads "default" among depths, "on" beside "off" alone. */
const effortLabel = (t: TFunction, effort: ThinkingEffort, efforts: ThinkingEffort[]) => {
    if (effort !== 'default') return t(`chat.thinking.efforts.${effort}`);
    return t(efforts.some((step) => step !== 'off' && step !== 'default') ? 'chat.thinking.efforts.default' : 'chat.thinking.efforts.on');
};

const items = (menu: HTMLElement | null) => Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? []);

const checkedOrFirst = (menu: HTMLElement | null) => {
    const all = items(menu);
    return all.find((item) => item.getAttribute('aria-checked') === 'true') ?? all[0];
};

/**
 * The model switcher: a menu that opens upward from the composer (the
 * composer sits at the bottom edge, so a native <select> would open off-screen
 * or over the bar). Click or tap outside closes it. The arrows move through
 * it here; Escape goes through the shortcut dispatcher, so inside the
 * preview's chat panel it closes the menu and not the preview behind it
 * (the dispatcher listens before React, PA-262).
 *
 * Under the models, the row's thinking: one row that opens the steps beside
 * the menu (off, then shallow to deep; chat-features-2026-10-22.md T 2), or
 * above it where the composer has no room to the left. The chip names the
 * step in use.
 *
 * A row whose server did not answer the backend's last check is marked, here
 * and on the chip when it is the one in use, but stays selectable: the check
 * is up to 15 s old (ai-liveness-polling-2026-10-16.md).
 */
const ChatModelMenu: React.FC<ChatModelMenuProps> = ({ models, active, disabled, onSelect, thinking }) => {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const [effortsOpen, setEffortsOpen] = useState(false);
    const [stacked, setStacked] = useState(false);
    const anchorRef = useRef<HTMLDivElement>(null);
    const chipRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const effortRowRef = useRef<HTMLButtonElement>(null);
    const effortsRef = useRef<HTMLDivElement>(null);
    const hintId = useId();
    const choosable = thinking.efforts.length > 1;
    const currentEffort = effortLabel(t, thinking.effort, thinking.efforts);
    // The chip names a depth or "no thinking"; the row's own needs no word.
    const chipEffort = !choosable || thinking.effort === 'default'
        ? null
        : thinking.effort === 'off' ? t('chat.thinking.offChip') : currentEffort;

    useEffect(() => {
        if (!open) return undefined;
        const closeIfOutside = (event: MouseEvent | TouchEvent) => {
            if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) {
                setOpen(false);
                setEffortsOpen(false);
            }
        };
        document.addEventListener('mousedown', closeIfOutside);
        document.addEventListener('touchstart', closeIfOutside);
        return () => {
            document.removeEventListener('mousedown', closeIfOutside);
            document.removeEventListener('touchstart', closeIfOutside);
        };
    }, [open]);

    const openMenu = () => {
        setOpen(true);
        window.requestAnimationFrame(() => checkedOrFirst(menuRef.current)?.focus());
    };

    const close = () => {
        setOpen(false);
        setEffortsOpen(false);
        chipRef.current?.focus();
    };

    /** Beside the menu where the composer leaves room on its left, else above it. */
    const openEfforts = (focus: boolean) => {
        const shell = anchorRef.current?.closest('.chat-composer-shell');
        const menu = menuRef.current;
        if (shell && menu) setStacked(menu.getBoundingClientRect().left - shell.getBoundingClientRect().left < SUBMENU_SPACE);
        setEffortsOpen(true);
        if (focus) window.requestAnimationFrame(() => checkedOrFirst(effortsRef.current)?.focus());
    };

    const closeEfforts = () => {
        setEffortsOpen(false);
        effortRowRef.current?.focus();
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!open) {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                openMenu();
            }
            return;
        }
        const inEfforts = effortsRef.current?.contains(document.activeElement) ?? false;
        if (inEfforts && event.key === 'ArrowRight') {
            event.preventDefault();
            closeEfforts();
            return;
        }
        if (!inEfforts && document.activeElement === effortRowRef.current && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault();
            openEfforts(true);
            return;
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') return;
        const all = items(inEfforts ? effortsRef.current : menuRef.current);
        if (all.length === 0) return;
        event.preventDefault();
        const current = all.findIndex((item) => item === document.activeElement);
        const next = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? all.length - 1
                : event.key === 'ArrowDown'
                    ? (current + 1) % all.length
                    : (current - 1 + all.length) % all.length;
        all[next].focus();
    };

    // A mouse that moves onto another row folds the steps away, except when
    // they sit above the menu and the way to them crosses the rows; touch
    // only opens them by tapping.
    const foldOnHover = (event: React.PointerEvent) => {
        if (event.pointerType === 'mouse' && !stacked) setEffortsOpen(false);
    };

    if (models.length === 0) return null;
    return (
        <div className="chat-model-menu-anchor" ref={anchorRef} onKeyDown={handleKeyDown}>
            {open && <ShortcutModalScope onClose={effortsOpen ? closeEfforts : close} />}
            <button
                ref={chipRef}
                type="button"
                className={`chat-model-chip${open ? ' is-open' : ''}`}
                onClick={() => (open ? close() : openMenu())}
                disabled={disabled}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={t('chat.modelSwitcher')}
                title={[describe(active, t('chat.modelUnreachable')), choosable ? `${t('chat.thinking.label')}: ${currentEffort}` : undefined].filter(Boolean).join(' · ') || undefined}
            >
                {active?.reachable === false && <CircleAlert size={14} className="chat-model-unreachable-icon" aria-hidden="true" />}
                <span className="ui-text-ellipsis">{active?.label}</span>
                {chipEffort && <span className="chat-model-chip-effort">{chipEffort}</span>}
                <ChevronDown size={14} className="chat-model-chevron" />
            </button>
            {open && (
                <div className={`chat-model-popover${stacked ? ' is-stacked' : ''}`}>
                    <motion.div
                        ref={menuRef}
                        className="chat-model-menu"
                        role="menu"
                        aria-label={t('chat.modelSwitcher')}
                        initial={{ opacity: 0, scale: 0.97, y: 6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        transition={{ duration: 0.12, ease: 'easeOut' }}
                    >
                        {models.map((model) => {
                            const selected = model.id === active?.id;
                            return (
                                <button
                                    key={model.id}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={selected}
                                    className={`file-context-menu-item chat-model-option${selected ? ' is-selected' : ''}`}
                                    onPointerEnter={foldOnHover}
                                    onClick={() => {
                                        onSelect(model.id);
                                        close();
                                    }}
                                >
                                    <span className="chat-model-option-text">
                                        <span className="chat-model-option-label">{model.label}</span>
                                        {model.reachable === false && (
                                            <span className="chat-model-option-meta">
                                                <span className="chat-model-option-unreachable">{t('chat.modelUnreachable')}</span>
                                            </span>
                                        )}
                                    </span>
                                    {selected && <Check size={14} className="chat-model-option-check" />}
                                </button>
                            );
                        })}
                        {choosable && (
                            <>
                                <div className="chat-model-menu-separator" role="separator" />
                                <button
                                    ref={effortRowRef}
                                    type="button"
                                    role="menuitem"
                                    aria-haspopup="menu"
                                    aria-expanded={effortsOpen}
                                    className={`file-context-menu-item chat-model-effort-row${effortsOpen ? ' is-open' : ''}`}
                                    onPointerEnter={(event) => {
                                        if (event.pointerType === 'mouse' && !effortsOpen) openEfforts(false);
                                    }}
                                    onClick={() => (effortsOpen ? setEffortsOpen(false) : openEfforts(true))}
                                >
                                    <Brain size={14} aria-hidden="true" />
                                    <span className="chat-model-effort-name">{t('chat.thinking.label')}</span>
                                    <span className="chat-model-effort-value">{currentEffort}</span>
                                    <ChevronRight size={14} className="chat-model-effort-chevron" aria-hidden="true" />
                                </button>
                            </>
                        )}
                    </motion.div>
                    {choosable && effortsOpen && (
                        <div className="chat-model-menu chat-model-submenu">
                            <p id={hintId} className="chat-model-submenu-hint">{t('chat.thinking.hint')}</p>
                            <div ref={effortsRef} className="chat-model-submenu-items" role="menu" aria-label={t('chat.thinking.label')} aria-describedby={hintId}>
                                {thinking.efforts.map((effort) => {
                                    const selected = effort === thinking.effort;
                                    return (
                                        <button
                                            key={effort}
                                            type="button"
                                            role="menuitemradio"
                                            aria-checked={selected}
                                            className={`file-context-menu-item chat-model-option${selected ? ' is-selected' : ''}`}
                                            onClick={() => {
                                                thinking.select(effort);
                                                close();
                                            }}
                                        >
                                            <span className="chat-model-option-label">
                                                {effortLabel(t, effort, thinking.efforts)}
                                                {effort === thinking.defaultLevel && (
                                                    <span className="chat-model-badge">{t('chat.thinking.defaultBadge')}</span>
                                                )}
                                            </span>
                                            {selected && <Check size={14} className="chat-model-option-check" />}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default ChatModelMenu;
