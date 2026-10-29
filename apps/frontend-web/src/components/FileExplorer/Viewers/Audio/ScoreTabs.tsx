import React from 'react';
import { useTranslation } from 'react-i18next';
import { Code, Music, Play } from 'lucide-react';
import ViewModeTabs from '../Common/ViewModeTabs';
import styles from './ScoreTabs.module.css';

/** A score's three views: drawn, played, and its text. */
export type ScoreTab = 'score' | 'daw' | 'code';

interface ScoreTabsProps {
    active: ScoreTab;
    onChange: (tab: ScoreTab) => void;
    /** What sits under the bar, over every tab (the ABC viewer's summary). */
    info?: React.ReactNode;
    /** The active tab's content. */
    children: React.ReactNode;
}

/**
 * The frame both score viewers share (MusicXML and ABC): the tab strip on
 * the bar, and the rectangle the active view fills. The score is drawn by
 * `ScoreView`, played by `ScorePlayback` and edited in `TextEditor`.
 */
const ScoreTabs: React.FC<ScoreTabsProps> = ({ active, onChange, info, children }) => {
    const { t } = useTranslation();
    return (
        <div className="vw-shell">
            {/* No `.vw-bar-tabs` wrapper: the tab group carries its own
                `margin-left: auto`, and as the bar's only child that is what
                keeps the strip on the trailing edge where it already sat. */}
            <div className="vw-bar">
                <ViewModeTabs
                    active={active}
                    onChange={onChange}
                    items={[
                        { key: 'score', label: <><Music size={14} />{t('preview.score')}</> },
                        { key: 'daw', label: <><Play size={14} />{t('preview.daw')}</> },
                        { key: 'code', label: <><Code size={14} />{t('preview.code')}</> },
                    ]}
                />
            </div>
            {info}
            {/* Nothing here paints the score. A score is PAPER - black ink on a
                white page, whatever the app chrome is doing - and the page is
                drawn by `ScoreView`, which owns its own ground and is therefore
                where the `data-theme="light"` island belongs. This shell only
                hands it the rectangle, so it deliberately adds no background of
                its own that would show through as a second page colour. */}
            <div className={styles.contentArea}>{children}</div>
        </div>
    );
};

export default ScoreTabs;
