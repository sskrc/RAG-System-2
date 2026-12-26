import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { motion } from 'framer-motion';
import { Check, ChevronDown, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import ThinkingEffortSlider from './ThinkingEffortSlider';
import type { ChatModelOption, ThinkingChoice, ThinkingEffort } from './chatTypes';
import { dialogKeyDown } from './ui/modalLayer';
import { bundleCapabilities, splitModels, windowLabel } from './chatModels';
import { controls } from './chatControls';
import styles from './ChatModelMenu.module.css';
import { chatHover } from './chatHover';

interface ChatModelMenuProps {
    models: ChatModelOption[];
    active: ChatModelOption | undefined;
    /**
     * A turn is answering. The menu still opens: what is picked goes with the
     * next message, and the menu says so (chat-ui-feedback-2026-10-29.md U1).
     */
    answering: boolean;
    onSelect: (id: string) => void;
    /** The thinking steps of the row in use (`useChatAgentSettings`). */
    thinking: ThinkingChoice;
}

type View = 'effort' | 'models';

const effortLabel = (t: TFunction, effort: ThinkingEffort) => t(`chat.thinking.efforts.${effort}`);

const items = (menu: HTMLElement | null) => Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? []);

/**
 * The model switcher, opening upward from the composer (the composer sits
 * at the bottom edge, so a native <select> would open off-screen or over the
 * bar). Click or tap outside closes it. While it is open it owns the keyboard
 * (the keys of `dialogKeyDown`: none goes on to the page, Escape is its own), so in
 * a panel beside a viewer Escape closes this and not the viewer behind it. An app
 * whose own handler listens in the capture phase of `window` hears the key first,
 * and has to leave the chat's keys to it (README.md).
 *
 * Where the row in use has thinking steps to choose from, it opens on them:
 * the step in use, the model's name (which turns the card into the list of
 * models), a reset to the row's own, and the steps as a slider (off, then
 * shallow to deep; thinking-levels-all-2026-10-24.md). Elsewhere it opens on
 * the list. The chip names the step in use and is only as wide as that word:
 * a slot as wide as the widest step left a gap after the name. What must not
 * move when the chip grows are the buttons on the left, and they keep their
 * size in the bar's CSS (chat-composer-narrow-bar-2026-10-29.md).
 *
 * Bundles (the admin's sets of rows that are the same model) come after the
 * rows, apart under their own heading: a bundle's line says how many rows
 * serve it and what it can do (the least of its rows). Picking one makes it
 * the conversation's model; which row answers is the message's to say
 * (ai-router-2026-11-01.md F5).
 *
 * A row whose server did not answer the backend's last check is not in
 * `models` at all: the server leaves it out (ai-feature-availability-2026-10-27.md).
 */
const ChatModelMenu: React.FC<ChatModelMenuProps> = ({ models, active, answering, onSelect, thinking }) => {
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
    const chipWord = (effort: ThinkingEffort | null) => (!effort || effort === 'on'
        ? null
        : effort === 'off' ? t('chat.thinking.offChip') : effortLabel(t, effort));
    const chipEffort = choosable ? chipWord(thinking.effort) : null;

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

    // Focus what the view is about, the slider or the model in use, as it is drawn. A frame later was
    // too late: an Escape typed in between went to the page, and a click into the box lost its focus
    // to the menu (performance-2026-12-26.md).
    useLayoutEffect(() => {
        if (!open) return;
        const panel = panelRef.current;
        const slider = panel?.querySelector<HTMLInputElement>('input[type="range"]');
        if (slider) {
            slider.focus();
            return;
        }
        const all = items(panel);
        (all.find((item) => item.getAttribute('aria-checked') === 'true') ?? all[0])?.focus();
    }, [open, view]);

    const openMenu = () => {
        setView(choosable ? 'effort' : 'models');
        setOpen(true);
    };

    const close = () => {
        setOpen(false);
        chipRef.current?.focus();
    };

    /**
     * Focus going to another element of the page (Tab out of the last item, say) closes the menu: it
     * holds the keyboard only while focus is in it (a key typed anywhere else is the page's, and
     * Escape would no longer reach it). Focus going nowhere (a click on what is no control, the window
     * left) is not that: a click outside is the mousedown above, and the window coming back finds the menu as it was.
     */
    const closeWhenFocusLeaves = (event: React.FocusEvent<HTMLDivElement>) => {
        if (open && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!open) {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                openMenu();
            }
            return;
        }
        // Escape steps back (from the list to the steps) before it closes; a key typed here is the menu's.
        dialogKeyDown(event, choosable && view === 'models' ? () => setView('effort') : close);
        if (event.key === 'Escape') return;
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
    const { rows, bundles } = splitModels(models);
    /** A bundle's second line: its rows, then what it can do. */
    const bundleMeta = (model: ChatModelOption) => {
        const capabilities = bundleCapabilities(model);
        return [
            t('chat.bundle.rows', { rows: model.members.length }),
            capabilities.images ? t('chat.bundle.images') : null,
            capabilities.thinking ? t('chat.thinking.label') : null,
            capabilities.window !== null ? windowLabel(capabilities.window) : null,
        ].filter(Boolean).join(' · ');
    };
    const renderOption = (model: ChatModelOption) => {
        const selected = model.id === active?.id;
        return (
            <button
                key={model.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={`${controls.menuItem} ${styles.option}${selected ? ` ${styles.optionSelected}` : ''}`}
                onClick={() => {
                    onSelect(model.id);
                    close();
                }}
            >
                <span className={styles.optionText}>
                    <span className={controls.ellipsis}>{model.label}</span>
                    {model.kind === 'bundle' && <span className={`${controls.ellipsis} ${styles.optionMeta}`}>{bundleMeta(model)}</span>}
                </span>
                {selected && <Check size={14} className={styles.optionCheck} />}
            </button>
        );
    };
    const onEffortCard = choosable && view === 'effort';
    return (
        <div className={styles.anchor} ref={anchorRef} onKeyDown={handleKeyDown} onBlur={closeWhenFocusLeaves}>
            <button
                ref={chipRef}
                type="button"
                className={`${styles.chip} ${chatHover.modelChip}`}
                onClick={() => (open ? close() : openMenu())}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={t('chat.modelSwitcher')}
                title={[active?.label, choosable && currentEffort ? `${t('chat.thinking.label')}: ${currentEffort}` : undefined].filter(Boolean).join(' · ') || undefined}
            >
                <span className={controls.ellipsis}>{active?.label}</span>
                {chipEffort && <span className={styles.chipEffort}>{chipEffort}</span>}
                <ChevronDown size={14} className={`${styles.chevron}${open ? ` ${styles.chevronOpen}` : ''}`} />
            </button>
            {open && (
                <motion.div
                    key={onEffortCard ? 'effort' : 'models'}
                    ref={panelRef}
                    // It holds the keyboard while it is open, as a dialog does (README.md, ui/modalLayer.ts).
                    data-chat-keys=""
                    className={`${styles.modelMenu}${onEffortCard ? ` ${styles.card}` : ''}`}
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
                                    className={`${controls.plainButton} ${styles.model}`}
                                    aria-haspopup="menu"
                                    aria-label={`${t('chat.modelSwitcher')}: ${active?.label ?? ''}`}
                                    title={active?.label}
                                    onClick={() => setView('models')}
                                >
                                    <span className={controls.ellipsis}>{active?.label}</span>
                                    <ChevronRight size={14} aria-hidden="true" />
                                </button>
                                <button
                                    type="button"
                                    className={`${controls.iconButton} ${styles.reset}`}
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
                            {answering && <p className={styles.nextTurn}>{t('chat.thinking.nextTurn')}</p>}
                        </>
                    ) : (
                        <>
                            {choosable && (
                                <button type="button" role="menuitem" className={`${controls.menuItem} ${styles.option} ${styles.back}`} onClick={() => setView('effort')}>
                                    <ChevronLeft size={14} aria-hidden="true" />
                                    <span className={controls.ellipsis}>{t('chat.thinking.label')}</span>
                                </button>
                            )}
                            {rows.map((model) => renderOption(model))}
                            {bundles.length > 0 && (
                                <>
                                    {rows.length > 0 && <div role="separator" className={styles.separator} />}
                                    <div role="group" aria-label={t('chat.bundle.title')} className={styles.group}>
                                        <div className={styles.groupLabel} title={t('chat.bundle.hint')} aria-hidden="true">{t('chat.bundle.title')}</div>
                                        {bundles.map((model) => renderOption(model))}
                                    </div>
                                </>
                            )}
                            {answering && <p className={`${styles.nextTurn} ${styles.nextTurnInList}`}>{t('chat.thinking.nextTurn')}</p>}
                        </>
                    )}
                </motion.div>
            )}
        </div>
    );
};

export default ChatModelMenu;
