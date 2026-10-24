import React from 'react';
import { useTranslation } from 'react-i18next';
import { Brain } from 'lucide-react';

/** What the composer needs of the thinking switch (`useChatAgentSettings`). */
export interface ThinkingSwitch {
    /** The model row can be switched; otherwise there is nothing to show. */
    switchable: boolean;
    on: boolean;
    toggle: () => void;
}

/**
 * The thinking switch beside the permission chip. Shown only for a model row
 * whose thinking can be turned off; a row that always thinks or never does
 * has no switch (chat-features-2026-10-22.md T 2).
 */
const ComposerThinkingToggle: React.FC<{ thinking: ThinkingSwitch; disabled: boolean }> = ({ thinking, disabled }) => {
    const { t } = useTranslation();
    if (!thinking.switchable) return null;
    const label = t('chat.thinking.label');
    return (
        <button
            type="button"
            className={`chat-mode-chip${thinking.on ? ' is-on' : ''}`}
            onClick={thinking.toggle}
            disabled={disabled}
            aria-pressed={thinking.on}
            aria-label={label}
            title={thinking.on ? t('chat.thinking.onHint') : t('chat.thinking.offHint')}
        >
            <Brain size={14} aria-hidden="true" />
            <span>{label}</span>
        </button>
    );
};

export default ComposerThinkingToggle;
