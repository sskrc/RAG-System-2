import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { Check, ChevronDown, CircleAlert } from 'lucide-react';
import { ShortcutModalScope } from '../../shortcuts';
import type { ChatModelOption } from './chatTypes';

interface ChatModelMenuProps {
    models: ChatModelOption[];
    active: ChatModelOption | undefined;
    /** A turn is answering: the model cannot change under it. */
    disabled: boolean;
    onSelect: (id: string) => void;
}

const describe = (model: ChatModelOption | undefined, unreachable: string) => (
    model
        ? [model.provider, model.model, model.url, model.reachable === false ? unreachable : undefined].filter(Boolean).join(' · ')
        : undefined
);

/**
 * The model switcher: a listbox that opens upward from the composer (the
 * composer sits at the bottom edge, so a native <select> would open off-screen
 * or over the bar). Click or tap outside closes it. The arrows move through
 * it here; Escape goes through the shortcut dispatcher, so inside the
 * preview's chat panel it closes the list and not the preview behind it
 * (the dispatcher listens before React, PA-262).
 *
 * A row whose server did not answer the backend's last check is marked, here
 * and on the chip when it is the one in use, but stays selectable: the check
 * is up to 15 s old (ai-liveness-polling-2026-10-16.md).
 */
const ChatModelMenu: React.FC<ChatModelMenuProps> = ({ models, active, disabled, onSelect }) => {
    const { t } = useTranslation();
    const [open, setOpen] = useState(false);
    const anchorRef = useRef<HTMLDivElement>(null);
    const chipRef = useRef<HTMLButtonElement>(null);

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

    const options = () => Array.from(anchorRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);

    const openMenu = () => {
        setOpen(true);
        window.requestAnimationFrame(() => {
            const all = options();
            (all.find((option) => option.getAttribute('aria-selected') === 'true') ?? all[0])?.focus();
        });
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
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home' && event.key !== 'End') return;
        const all = options();
        if (all.length === 0) return;
        event.preventDefault();
        const current = all.findIndex((option) => option === document.activeElement);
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
    return (
        <div className="chat-model-menu-anchor" ref={anchorRef} onKeyDown={handleKeyDown}>
            {open && <ShortcutModalScope onClose={close} />}
            <button
                ref={chipRef}
                type="button"
                className={`chat-model-chip${open ? ' is-open' : ''}`}
                onClick={() => (open ? setOpen(false) : openMenu())}
                disabled={disabled}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-label={t('chat.modelSwitcher')}
                title={describe(active, t('chat.modelUnreachable'))}
            >
                {active?.reachable === false && <CircleAlert size={14} className="chat-model-unreachable-icon" aria-hidden="true" />}
                <span className="ui-text-ellipsis">{active?.label}</span>
                <ChevronDown size={14} className="chat-model-chevron" />
            </button>
            {open && (
                <motion.div
                    className="chat-model-menu"
                    role="listbox"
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
                                role="option"
                                aria-selected={selected}
                                className={`file-context-menu-item chat-model-option${selected ? ' is-selected' : ''}`}
                                onClick={() => {
                                    onSelect(model.id);
                                    close();
                                }}
                            >
                                <span className="chat-model-option-text">
                                    <span className="chat-model-option-label">{model.label}</span>
                                    <span className="chat-model-option-meta">
                                        {model.reachable === false && (
                                            <span className="chat-model-option-unreachable">{t('chat.modelUnreachable')}</span>
                                        )}
                                        {[model.provider, model.model, model.group].filter(Boolean).join(' · ')}
                                    </span>
                                </span>
                                {selected && <Check size={14} className="chat-model-option-check" />}
                            </button>
                        );
                    })}
                </motion.div>
            )}
        </div>
    );
};

export default ChatModelMenu;
