import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { User, Info, Target, Drum, Apple, Layers } from 'lucide-react';
import styles from './OsuPreview.module.css';

interface OsuPreviewProps {
    value: string;
    filename: string;
}

interface OsuMetadata {
    Title?: string;
    Artist?: string;
    Creator?: string;
    Version?: string;
    Mode?: string;
    CircleSize?: string;
    OverallDifficulty?: string;
    ApproachRate?: string;
}

interface HitObject {
    x: number;
    y: number;
    time: number;
    type: number;
}

export const OsuPreview: React.FC<OsuPreviewProps> = ({ value }) => {
    const { t } = useTranslation();
    const { metadata, hitObjects } = useMemo(() => {
        const meta: OsuMetadata = {};
        const objects: HitObject[] = [];
        let section = '';

        const lines = value.split('\n');
        lines.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('//')) return;

            if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
                section = trimmed.slice(1, -1);
                return;
            }

            if (section === 'General' || section === 'Metadata' || section === 'Difficulty') {
                const parts = trimmed.split(':');
                if (parts.length >= 2) {
                    const key = parts[0].trim() as keyof OsuMetadata;
                    const val = parts.slice(1).join(':').trim();
                    (meta as any)[key] = val;
                }
            } else if (section === 'HitObjects') {
                const parts = trimmed.split(',');
                if (parts.length >= 3) {
                    objects.push({
                        x: parseInt(parts[0]),
                        y: parseInt(parts[1]),
                        time: parseInt(parts[2]),
                        type: parseInt(parts[3]),
                    });
                }
            }
        });

        return { metadata: meta, hitObjects: objects };
    }, [value]);

    const modeInfo = useMemo(() => {
        const mode = parseInt(metadata.Mode || '0');
        /* The four hues below are drawing data, not chrome. Which one appears is
           decided by the beatmap's own [General] Mode field, and each is the
           identity osu! gives that mode (taiko red, catch green, mania purple,
           standard pink), so re-tinting them with the theme would erase the
           distinction the colour is carrying. Left as literals for the same
           reason a layer swatch keeps its fill. */
        switch (mode) {
            case 1: return { name: 'Taiko', icon: <Drum size={24} className={styles.taikoIcon} /> };
            case 2: return { name: 'Catch', icon: <Apple size={24} className={styles.catchIcon} /> };
            case 3: return { name: 'Mania', icon: <Layers size={24} className={styles.maniaIcon} /> };
            default: return { name: 'osu!', icon: <Target size={24} className={styles.standardIcon} /> };
        }
    }, [metadata.Mode]);

    return (
        <div className={`vw-shell ${styles.viewRoot}`}>
            {/* The header keeps its own generous padding and gap - it is a two-line
                block, not the single-line strip `.vw-bar` is padded for - but takes
                the bar's ground, rule and ink, which sit one step above the canvas
                exactly as this header's hand-written #1a1a1a did above #121212. */}
            <div className={`vw-bar ${styles.header}`}>
                {modeInfo.icon}
                <div className={styles.titleBlock}>
                    <div className={styles.title}>{metadata.Title || t('preview.osu.unknownBeatmap')}</div>
                    {/* Secondary ink rather than the 0.6 opacity this line carried:
                        fading near-black ink on a light bar costs far more
                        legibility than fading light ink on a dark one. */}
                    <div className={styles.artistLine}>
                        <User size={14} /> {metadata.Artist} | {t('preview.osu.creator')}: {metadata.Creator}
                    </div>
                </div>
                <div className={styles.versionBlock}>
                    {/* The difficulty name was drawn in amber to set it apart from
                        the title, and `--warning` is the only token that stays amber
                        in both themes - it is being used for its colour, not to
                        report a problem. The literal #facc15 could not stay: on the
                        light theme's white bar it measures under 2:1. */}
                    <div className={styles.versionName}>{metadata.Version || t('preview.osu.standard')}</div>
                    <div className={`vw-bar-note ${styles.modeNote}`}>{t('preview.osu.mode')}: {modeInfo.name}</div>
                </div>
            </div>

            <div className={styles.body}>
                {/* Stats Sidebar */}
                <div
                    className={`vw-panel vw-panel--left vw-scroll ${styles.statsSidebar}`}
                    /* The ground is overridden on purpose. `.vw-panel` is a well -
                       sunken, for a panel the content sits NEXT to - and this column
                       was drawn the other way round: #0d0d0d beside the objects
                       pane's #050505, i.e. lifted above it. Taking the class's own
                       ground would reverse which of the two columns reads as the
                       surface, so the relationship stays and only the literal goes;
                       `--bg-elevated` is also where #0d0d0d lands token-for-token. */
                >
                    <div className={`vw-section ${styles.sectionTitle}`}>{t('preview.osu.difficultyStats')}</div>
                    <div className={styles.statList}>
                        {[
                            { label: t('preview.osu.circleSize'), val: metadata.CircleSize },
                            { label: t('preview.osu.overallDifficulty'), val: metadata.OverallDifficulty },
                            { label: t('preview.osu.approachRate'), val: metadata.ApproachRate },
                        ].map((stat, i) => (
                            /* The left rule here is decoration, not data: it is the
                               same pink on every stat and for every mode, so unlike
                               the mode icon it follows the app's accent. */
                            <div key={i} className={`vw-card ${styles.statCard}`}>
                                <div className={`vw-card-label ${styles.statLabel}`}>{stat.label}</div>
                                <div className={styles.statValue}>{stat.val || '0'}</div>
                            </div>
                        ))}
                    </div>

                    <div className={`vw-card ${styles.modeDescription}`}>
                        <Info size={16} className={styles.descriptionIcon} />
                        {t('preview.osu.description', { mode: metadata.Mode })}
                    </div>
                </div>

                {/* Objects View. No ground of its own: this column IS the viewer's
                    canvas, so it lets `.vw-shell` paint it and stays the lower of the
                    two columns, which is how the #050505 it used to carry read next
                    to the panel. */}
                <div className={`vw-scroll ${styles.objectsPane}`}>
                    <div className={`vw-section ${styles.sectionTitle}`}>{t('preview.osu.hitObjects', { count: hitObjects.length })}</div>
                    <div className={styles.objectList}>
                        {hitObjects.slice(0, 500).map((obj, i) => (
                            <div key={i} className={`vw-card ${styles.objectRow}`} style={{
                                /* Drawing data: the rule encodes the hit object's own
                                   type out of [HitObjects] - circle, slider, or
                                   anything else - so it stays a literal while the
                                   frame around it follows the theme, the same split
                                   `.vw-swatch` makes between fill and border. */
                                borderLeft: `2px solid ${obj.type & 1 ? '#ec4899' : obj.type & 2 ? '#3b82f6' : '#6b7280'}`
                            }}>
                                <span className={styles.objectTime}>{obj.time}ms</span>
                                <span className={styles.objectType}>{obj.type & 1 ? 'HitCircle' : obj.type & 2 ? 'Slider' : obj.type & 12 ? 'Spinner' : 'Object'}</span>
                                <span className={styles.objectPosition}>({obj.x}, {obj.y})</span>
                            </div>
                        ))}
                        {hitObjects.length > 500 && (
                            /* The viewer apologising for its own 500-row cut, which
                               is what `.vw-note` is; it carries both the padding and
                               the muted ink the 0.3 opacity here stood in for. */
                            <div className={`vw-note ${styles.moreObjectsNote}`}>
                                {t('preview.osu.moreObjects', { count: hitObjects.length - 500 })}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default OsuPreview;
