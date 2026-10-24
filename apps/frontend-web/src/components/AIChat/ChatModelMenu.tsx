import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { motion } from 'framer-motion';
import { Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, RotateCcw } from 'lucide-react';
import { ShortcutModalScope } from '../../shortcuts';
import ThinkingEffortSlider from './ThinkingEffortSlider';
import type { ChatModelOption, ThinkingChoice, ThinkingEffort } from './chatTypes';
import styles from './ChatModelMenu.module.css';

interface ChatModelMenuProps {
    models: ChatModelOption[];
    active: ChatModelOption | undefined;
    /** A turn is answering: the model cannot change under it. */
    disabled: boolean;
    onSelect: (id: string) => void;
    /** The thinking steps of the row in use (`useChatAgentSettings`). */
    thinking: ThinkingChoice;
}

type View = 'effort' | 'models';

/** The chip's title: the display name, and that the server did not answer. */
const describe = (model: ChatModelOption | undefined, unreachable: string) => (
    model
        ? [model.label, model.reachable === false ? unreachable : undefined].filter(Boolean).join(' · ')
        : undefined
);

const effortLabel = (t: TFunction, effort: ThinkingEffort) => t(`chat.thinking.efforts.${effort}`);

const items = (menu: HTMLElement | null) => Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? []);

/**
 * The model switcher, opening upward from the composer (the composer sits
 * at the bottom edge, so a native <select> would open off-screen or over the
 * bar). Click or tap outside closes it. Escape goes through the shortcut
 * dispatcher, so inside the preview's chat panel it closes this and not the
 * preview behind it (the dispatcher listens before React, PA-262).
 *
 * Where the row in use has thinking steps to choose from, it opens on them:
 * the step in use, the model's name (which turns the card into the list of
 * models), a reset to the row's own, and the steps as a slider (off, then
 * shallow to deep; thinking-levels-all-2026-10-24.md). Elsewhere it opens on
 * the list. The chip names the step in use.
 *
 * A row whose server did not answer the backend's last check is marked, here
 * and on the chip when it is the one in use, but stays selectable: the check
 * is up to 15 s old (ai-liveness-polling-2026-10-16.md).
 */
const ChatModelMenu: React.FC<ChatModelMenuProps> = ({ models, active, disabled, onSelect, thinking }) => {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const [view, setView] = useState<View>('models');
    const anchorRef = useRef<HTMLDivElement>(null);
    const chipRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const choosable = thinking.efforts.length > 1;
    const currentEffort = thinking.effort ? effortLabel(t, thinking.effort) : null;
    const effortIndex = thinking.effort ? thinking.efforts.indexOf(thinking.effort) : -1;
    // The chip names a depth or "no thinking"; plain "on" needs no word.
    const chipEffort = !choosable || thinking.effort === 'on'
        ? null
        : thinking.effort === 'off' ? t('chat.thinking.offChip') : currentEffort;

    useEffect(() => {
        if (!open) return undefined;
        const closeIfOutside = (event: MouseEvent | TouchEvent) => {
            if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', closeIfOutside);
        document.addEventListener('touchstart', closeIfOutside);
        return () => {
            document.removeEventListener('mousedown', closeIfOutside);
            document.removeEventListener('touchstart', closeIfOutside);
        };
    }, [open]);

    /** Focus what the view is about: the slider, or the model in use. */
    const focusView = (next: View) => {
        window.requestAnimationFrame(() => {
            const panel = panelRef.current;
            if (next === 'effort') {
                panel?.querySelector<HTMLInputElement>('input[type="range"]')?.focus();
                return;
            }
            const all = items(panel);
            (all.find((item) => item.getAttribute('aria-checked') === 'true') ?? all[0])?.focus();
        });
    };

    const show = (next: View) => {
        setView(next);
        focusView(next);
    };

    const openMenu = () => {
        setOpen(true);
        show(choosable ? 'effort' : 'models');
    };

    const close = () => {
        setOpen(false);
        chipRef.current?.focus();
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!open) {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                openMenu();
            }
            return;
        }
        // The slider keeps its own arrows.
        if (view !== 'models') return;
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') return;
        const all = items(panelRef.current);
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

    if (models.length === 0) return null;
    const onEffortCard = choosable && view === 'effort';
    return (
        <div className="chat-model-menu-anchor" ref={anchorRef} onKeyDown={handleKeyDown}>
            {open && <ShortcutModalScope onClose={choosable && view === 'models' ? () => show('effort') : close} />}
            <button
                ref={chipRef}
                type="button"
                className={`chat-model-chip${open ? ' is-open' : ''}`}
                onClick={() => (open ? close() : openMenu())}
                disabled={disabled}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={t('chat.modelSwitcher')}
                title={[describe(active, t('chat.modelUnreachable')), choosable && currentEffort ? `${t('chat.thinking.label')}: ${currentEffort}` : undefined].filter(Boolean).join(' · ') || undefined}
            >
                {active?.reachable === false && <CircleAlert size={14} className="chat-model-unreachable-icon" aria-hidden="true" />}
                <span className="ui-text-ellipsis">{active?.label}</span>
                {chipEffort && <span className="chat-model-chip-effort">{chipEffort}</span>}
                <ChevronDown size={14} className="chat-model-chevron" />
            </button>
            {open && (
                <motion.div
                    key={onEffortCard ? 'effort' : 'models'}
                    ref={panelRef}
                    className={`chat-model-menu${onEffortCard ? ` ${styles.card}` : ''}`}
                    role={onEffortCard ? 'group' : 'menu'}
                    aria-label={onEffortCard ? t('chat.thinking.label') : t('chat.modelSwitcher')}
                    initial={{ opacity: 0, scale: 0.97, y: 6 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    transition={{ duration: 0.12, ease: 'easeOut' }}
                >
                    {onEffortCard ? (
                        <>
                            <div className={styles.head}>
                                <span className={styles.effort} title={t('chat.thinking.hint')}>{currentEffort ?? t('chat.thinking.unset')}</span>
                                <button
                                    type="button"
                                    className={`ui-plain-button ${styles.model}`}
                                    aria-haspopup="menu"
                                    aria-label={`${t('chat.modelSwitcher')}: ${active?.label ?? ''}`}
                                    title={describe(active, t('chat.modelUnreachable'))}
                                    onClick={() => show('models')}
                                >
                                    {active?.reachable === false && <CircleAlert size={12} className="chat-model-unreachable-icon" aria-hidden="true" />}
                                    <span className="ui-text-ellipsis">{active?.label}</span>
                                    <ChevronRight size={14} aria-hidden="true" />
                                </button>
                                <button
                                    type="button"
                                    className={`ui-icon-button ${styles.reset}`}
                                    aria-label={t('chat.thinking.reset')}
                                    title={t('chat.thinking.reset')}
                                    disabled={!thinking.picked}
                                    onClick={thinking.reset}
                                >
                                    <RotateCcw size={15} />
                                </button>
                            </div>
                            <ThinkingEffortSlider
                                labels={thinking.efforts.map((effort) => effortLabel(t, effort))}
                                index={effortIndex >= 0 ? effortIndex : null}
                                label={t('chat.thinking.label')}
                                onChange={(index) => thinking.select(thinking.efforts[index])}
                            />
                        </>
                    ) : (
                        <>
                            {choosable && (
                                <button type="button" role="menuitem" className={`file-context-menu-item chat-model-option ${styles.back}`} onClick={() => show('effort')}>
                                    <ChevronLeft size={14} aria-hidden="true" />
                                    <span className="chat-model-option-label">{t('chat.thinking.label')}</span>
                                </button>
                            )}
                            {models.map((model) => {
                                const selected = model.id === active?.id;
                                return (
                                    <button
                                        key={model.id}
                                        type="button"
                                        role="menuitemradio"
                                        aria-checked={selected}
                                        className={`file-context-menu-item chat-model-option${selected ? ' is-selected' : ''}`}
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
                        </>
                    )}
                </motion.div>
            )}
        </div>
    );
};

export default ChatModelMenu;
