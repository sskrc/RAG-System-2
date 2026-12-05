import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Calendar, CheckSquare, Clock, MapPin, StickyNote } from 'lucide-react';
import ViewModeTabs from '../../Common/ViewModeTabs';
import RawText from './RawText';
import type { LegacyItem } from './legacy';
import styles from './LegacyCalendarView.module.css';

interface LegacyCalendarViewProps {
    items: LegacyItem[];
    filename: string;
    decode: () => string;
}

const ICONS = { event: Calendar, todo: CheckSquare, note: StickyNote } as const;

/** vCalendar 1.0 events, to-dos and vNotes as cards, in file order. */
const LegacyCalendarView: React.FC<LegacyCalendarViewProps> = ({ items, filename, decode }) => {
    const { t } = useTranslation();
    const [raw, setRaw] = useState(false);
    const decodeRaw = useCallback(() => decode(), [decode]);
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Calendar size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.hobbyData.cal.count', { n: items.length })}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={raw ? 'raw' : 'list'}
                        onChange={k => setRaw(k === 'raw')}
                        items={[{ key: 'list', label: t('preview.hobbyData.cal.list') }, { key: 'raw', label: t('preview.hobbyData.raw') }]}
                    />
                </div>
            </div>
            {raw && <RawText decode={decodeRaw} />}
            {!raw && (
                <div className={`vw-scroll ${styles.list}`}>
                    {items.map((item, i) => {
                        const Icon = ICONS[item.kind];
                        return (
                            <div key={i} className={`vw-card ${styles.card}`}>
                                <div className={styles.summary}>
                                    <Icon size={15} />
                                    <span>{item.summary || t('preview.hobbyData.cal.untitled')}</span>
                                    <span className={styles.kind}>{t(`preview.hobbyData.cal.kind.${item.kind}`)}</span>
                                </div>
                                {item.start && (
                                    <div className={styles.detail}>
                                        <Clock size={13} />
                                        {item.end ? `${item.start} → ${item.end}` : item.start}
                                    </div>
                                )}
                                {item.location && <div className={styles.detail}><MapPin size={13} />{item.location}</div>}
                                {item.description && <div className={styles.description}>{item.description}</div>}
                                {item.extra.length > 0 && (
                                    <div className={styles.extra}>{item.extra.map(([k, v]) => `${k}: ${v}`).join(' · ')}</div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default LegacyCalendarView;
