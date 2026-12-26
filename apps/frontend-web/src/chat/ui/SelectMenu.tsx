import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { isImeComposing } from './ime';
import { controls } from '../chatControls';
import styles from './SelectMenu.module.css';
import { chatHover } from '../chatHover';

/**
 * The chat's dropdown: one value out of a few (the voice of a spoken conversation).
 *
 * A bare `<select>` opens the platform's list over the glass and answers to the platform's keys; this is a trigger and a
 * plate of rows in the chat's own look, and it keeps what a `<select>` had for free: the arrows, Home and End, Escape,
 * Tab, a click outside. It flips upward when the field sits near the bottom of the window.
 *
 * While it is open it holds the keyboard (`data-chat-keys`): what the page listens for in the capture phase of
 * `window` leaves a key typed in it to the chat (README.md), and Escape closes the list and goes no further, so inside a
 * dialog it closes the list and not the dialog.
 */

/** One choice. */
export type SelectMenuOption<T extends string = string> = {
    value: T;
    label: string;
};

type SelectMenuProps<T extends string> = {
    value: T;
    onChange: (value: T) => void;
    options: SelectMenuOption<T>[];
    ariaLabel?: string;
    /** The dense variant, for a cell among other small controls rather than a field of its own. */
    compact?: boolean;
};

/** Matches `max-height` on the plate; the flip only needs the bound. */
const MENU_MAX_HEIGHT = 400;
/** One row of the list, for deciding which way there is room to open. */
const ROW_HEIGHT = 44;

const SelectMenu = <T extends string = string>({ value, onChange, options, ariaLabel, compact = false }: SelectMenuProps<T>) => {
    const [open, setOpen] = useState(false);
    const [above, setAbove] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuId = useId();
    const triggerId = useId();

    // A click or tap outside closes. Registered only while open, so a screen with several of these holds no listeners until one is in use.
    useEffect(() => {
        if (!open) return undefined;
        const closeIfOutside = (event: MouseEvent | TouchEvent) => {
            if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', closeIfOutside);
        document.addEventListener('touchstart', closeIfOutside);
        return () => {
            document.removeEventListener('mousedown', closeIfOutside);
            document.removeEventListener('touchstart', closeIfOutside);
        };
    }, [open]);

    const selected = options.find((option) => option.value === value);
    const optionElements = () => Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);

    // Focus the current value as the list is drawn, so the keyboard lands where the eye does. A frame
    // later, a key typed in between would go to the page.
    useLayoutEffect(() => {
        if (!open) return;
        const items = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? []);
        (items.find((item) => item.getAttribute('aria-selected') === 'true') ?? items[0])?.focus();
    }, [open]);

    const openMenu = () => {
        const rect = triggerRef.current?.getBoundingClientRect();
        if (rect) {
            // A field low on the screen would otherwise open into the fold; open upward when that side has more room.
            const wanted = Math.min(MENU_MAX_HEIGHT, options.length * ROW_HEIGHT);
            const below = window.innerHeight - rect.bottom;
            setAbove(below < wanted && rect.top > below);
        }
        setOpen(true);
    };

    const closeMenu = (refocus = true) => {
        setOpen(false);
        if (refocus) triggerRef.current?.focus();
    };

    const pick = (option: SelectMenuOption<T>) => {
        onChange(option.value);
        closeMenu();
    };

    // The keys are the list's own: they go no further than it (a page's arrow keys do not move under an open list).
    const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (!open) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                event.stopPropagation();
                openMenu();
            }
            return;
        }
        if (event.key === 'Escape') {
            event.stopPropagation();
            // While an input method is composing, Escape is the composition's (it cancels it): the list stays. A key held down closes the
            // list once, with the first press, and the repeats of it are not asked to close what is behind.
            if (isImeComposing(event)) return;
            event.preventDefault();
            if (!event.repeat) closeMenu();
            return;
        }
        if (event.key === 'Tab') {
            setOpen(false);
            return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const items = optionElements();
        if (items.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const current = items.findIndex((item) => item === document.activeElement);
        const next =
            event.key === 'Home'
                ? 0
                : event.key === 'End'
                    ? items.length - 1
                    : event.key === 'ArrowDown'
                        ? (current + 1) % items.length
                        : (current - 1 + items.length) % items.length;
        items[next].focus();
    };

    const iconSize = compact ? 14 : 18;

    return (
        <div
            ref={rootRef}
            className={styles.select}
            data-chat-keys={open ? '' : undefined}
            onKeyDown={handleKeyDown}
        >
            <button
                ref={triggerRef}
                id={triggerId}
                type="button"
                className={`${styles.trigger} ${chatHover.selectTrigger}${compact ? ` ${styles.triggerCompact}` : ''}`}
                role="combobox"
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={menuId}
                aria-label={ariaLabel}
                onClick={() => (open ? closeMenu(false) : openMenu())}
            >
                <span className={styles.value}>
                    <span className={controls.ellipsis}>{selected?.label ?? value}</span>
                </span>
                <ChevronDown size={iconSize} className={styles.chevron} />
            </button>

            {open && (
                <div
                    id={menuId}
                    role="listbox"
                    aria-labelledby={triggerId}
                    className={`${styles.menu}${above ? ` ${styles.menuAbove}` : ''}`}
                >
                    {options.map((option) => {
                        const isSelected = option.value === value;
                        return (
                            <button
                                key={option.value}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`${controls.menuItem} ${styles.option}${isSelected ? ` ${styles.optionSelected}` : ''}`}
                                onClick={() => pick(option)}
                            >
                                <span className={controls.ellipsis}>{option.label}</span>
                                {isSelected && <Check size={16} className={styles.mark} />}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default SelectMenu;
