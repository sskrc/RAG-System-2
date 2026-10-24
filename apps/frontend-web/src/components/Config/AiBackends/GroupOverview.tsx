import React from 'react';
import { useTranslation } from 'react-i18next';
import { Layers } from 'lucide-react';
import styles from './GroupOverview.module.css';

/**
 * The groups side by side, each with the rows in it. The one rule a group
 * stands for is said once, here, instead of inside a paragraph about urls.
 */
const GroupOverview: React.FC<{
    groups: { name: string; members: number[] }[];
    nameOf: (index: number) => string;
}> = ({ groups, nameOf }) => {
    const { t } = useTranslation();
    if (!groups.length) return null;
    return (
        <div className={styles.overview}>
            <div className="ui-field-hint">{t('settings.aiBackends.group.rule')}</div>
            <ul className={styles.list}>
                {groups.map((group) => (
                    <li key={group.name} className={styles.group}>
                        <span className={styles.groupName}><Layers size={14} aria-hidden="true" /> {group.name}</span>
                        <span className={styles.members}>{group.members.map(nameOf).join('・')}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
};

export default GroupOverview;
