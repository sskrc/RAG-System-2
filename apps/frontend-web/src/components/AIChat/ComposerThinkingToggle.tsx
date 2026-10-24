import React from 'react';
import { useTranslation } from 'react-i18next';
import { Brain, Gauge } from 'lucide-react';
import SelectMenu from '../common/SelectMenu';
import type { SelectMenuOption } from '../common/SelectMenu';
import type { ThinkingLevel } from '../../types/settings.generated';

/** What the composer needs of the thinking controls (`useChatAgentSettings`). */
export interface ThinkingSwitch {
    /** The model row can be switched; otherwise there is no switch to show. */
    switchable: boolean;
    on: boolean;
    toggle: () => void;
    /** The depths the admin lets the user choose from on this row; none = no choice. */
    levels: ThinkingLevel[];
    /** The user's pick among `levels`; null is the row's own depth. */
    level: ThinkingLevel | null;
    selectLevel: (level: ThinkingLevel | null) => void;
}

type Pick = ThinkingLevel | 'default';

/**
 * The thinking controls beside the permission chip: the switch for a row
 * whose thinking can be turned off, and the depth for a row whose admin
 * offered some (chat-features-2026-10-22.md T 2, 10-24). A row that always
 * thinks has the depth alone; one that never does, or offers no depth, has
 * nothing.
 */
const ComposerThinkingToggle: React.FC<{ thinking: ThinkingSwitch; disabled: boolean }> = ({ thinking, disabled }) => {
    const { t } = useTranslation();
    const showLevels = thinking.levels.length > 0 && (!thinking.switchable || thinking.on);
    if (!thinking.switchable && !showLevels) return null;
    const label = t('chat.thinking.label');
    const levelOptions: SelectMenuOption<Pick>[] = [
        { value: 'default', label: t('chat.thinking.levelDefault') },
        ...thinking.levels.map((level) => ({ value: level as Pick, label: t(`chat.thinking.levels.${level}`) })),
    ];
    return (
        <>
            {thinking.switchable && (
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
            )}
            {showLevels && (
                <span title={t('chat.thinking.levelHint')}>
                    <SelectMenu<Pick>
                        compact
                        icon={Gauge}
                        value={thinking.level ?? 'default'}
                        options={levelOptions}
                        disabled={disabled}
                        ariaLabel={t('chat.thinking.level')}
                        onChange={(value) => thinking.selectLevel(value === 'default' ? null : value)}
                    />
                </span>
            )}
        </>
    );
};

export default ComposerThinkingToggle;
