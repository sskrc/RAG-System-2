import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Layers, Plus } from 'lucide-react';
import SelectMenu from '../../common/SelectMenu';
import type { SelectMenuOption } from '../../common/SelectMenu';
import styles from './GroupPicker.module.css';

const NEW_GROUP = '\u0000new';

/**
 * The row's GPU group, picked from the groups the rows already name, or a
 * new name typed in. Free typing let `gpu1` and `gpu 1` become two groups
 * that both load onto the same card.
 */
const GroupPicker: React.FC<{
    id: string;
    value: string;
    groups: { name: string; members: number[] }[];
    /** How many rows each group has besides this one, for the option's second line. */
    describe: (name: string) => string;
    disabled: boolean;
    onChange: (group: string) => void;
}> = ({ id, value, groups, describe, disabled, onChange }) => {
    const { t } = useTranslation();
    const [typing, setTyping] = useState(false);
    const [draft, setDraft] = useState('');
    const options: SelectMenuOption[] = [
        ...groups.map((group) => ({ value: group.name, icon: Layers, label: group.name, meta: describe(group.name) })),
        { value: NEW_GROUP, icon: Plus, label: t('settings.aiBackends.group.new') },
    ];
    if (typing) {
        const commit = () => {
            const name = draft.trim();
            if (name) onChange(name);
            setTyping(false);
            setDraft('');
        };
        return (
            <div className={styles.newGroup}>
                <input
                    id={id}
                    type="text"
                    className="glass-input"
                    value={draft}
                    placeholder={t('settings.aiBackends.group.newPlaceholder')}
                    autoFocus
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commit(); }
                        if (e.key === 'Escape') { e.preventDefault(); setTyping(false); }
                    }}
                />
                <button type="button" className="ui-secondary-action" onClick={commit}>
                    {t('settings.aiBackends.group.add')}
                </button>
            </div>
        );
    }
    return (
        <SelectMenu
            id={id}
            value={value}
            options={options}
            disabled={disabled}
            ariaLabel={t('settings.aiBackends.fields.group')}
            onChange={(next) => (next === NEW_GROUP ? setTyping(true) : onChange(next))}
        />
    );
};

export default GroupPicker;
