import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Music, User, Info, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, CornerDownLeft, CornerDownRight, CornerUpLeft, CornerUpRight, MoveVertical, MoveHorizontal } from 'lucide-react';
import styles from './DwiPreview.module.css';

interface DwiPreviewProps {
    value: string;
    filename: string;
}

interface DwiMetadata {
    title?: string;
    artist?: string;
    bpm?: string;
    gap?: string;
}

interface StepData {
    type: string;
    difficulty: string;
    notes: string;
}

/**
 * The colour arrives as a CSS `color` rather than lucide's `color` prop, which
 * lands on the SVG as a `stroke` presentation attribute: lucide's default
 * stroke is already `currentColor`, so going through the cascade makes a
 * `var()` resolve here as reliably as a literal does. The arrow's colour is
 * the chart's own encoding either way - see `colors` below.
 */
const Arrow: React.FC<{ dir: string; color?: string }> = ({ dir, color = 'var(--on-media-text)' }) => {
    switch (dir) {
        case 'left': return <ChevronLeft size={20} style={{ color }} />;
        case 'down': return <ChevronDown size={20} style={{ color }} />;
        case 'up': return <ChevronUp size={20} style={{ color }} />;
        case 'right': return <ChevronRight size={20} style={{ color }} />;
        case 'dl': return <CornerDownLeft size={20} style={{ color }} />;
        case 'dr': return <CornerDownRight size={20} style={{ color }} />;
        case 'ul': return <CornerUpLeft size={20} style={{ color }} />;
        case 'ur': return <CornerUpRight size={20} style={{ color }} />;
        case 'ud': return <MoveVertical size={20} style={{ color }} />;
        case 'lr': return <MoveHorizontal size={20} style={{ color }} />;
        default: return null;
    }
};

const NoteSet: React.FC<{ chars: string }> = ({ chars }) => {
    // Map DWI characters to directions
    const getDirections = (char: string): string[] => {
        const mapping: Record<string, string[]> = {
            '1': ['dl'],
            '2': ['down'],
            '3': ['dr'],
            '4': ['left'],
            '6': ['right'],
            '7': ['ul'],
            '8': ['up'],
            '9': ['ur'],
            'A': ['ud'],
            'B': ['lr'],
        };
        return mapping[char] || [];
    };

    /**
     * Which arrow, by colour - the step chart's own encoding, the way a
     * dance-pad panel is colour-coded. This is drawing data: it says what the
     * file says, so it is fixed in both themes, and the lane it is drawn on is
     * fixed with it.
     *
     * Five of these were mechanically rewritten as --danger / --info /
     * --success / --accent-secondary when those tokens happened to hold the
     * same values in the dark theme. They are literals again, for two reasons:
     * a direction that changes colour when the app's theme does has stopped
     * encoding anything, and in the light theme those tokens resolve to
     * #dc2626 / #1d4ed8 / #047857 / #9333ea, which on a lane that stays
     * near-black is dark on dark.
     */
    const colors: Record<string, string> = {
        left: '#f87171',
        down: '#60a5fa',
        up: '#34d399',
        right: '#facc15',
        dl: '#a78bfa',
        dr: '#fb923c',
        ul: '#c084fc',
        ur: '#f87171',
        ud: '#2dd4bf',
        lr: '#e879f9'
    };

    let dirs: string[] = [];
    if (chars.startsWith('<') && chars.endsWith('>')) {
        const inner = chars.slice(1, -1);
        dirs = Array.from(new Set(inner.split('').flatMap(getDirections)));
    } else {
        dirs = getDirections(chars[0]);
    }

    // An empty beat: the cell keeps the lane's rhythm without drawing a step.
    // It sits on the fixed lane, so the frame is --on-media-border rather than
    // a chrome line; the 0.1 is the "nothing here" signal and stays.
    if (dirs.length === 0) return <div className={styles.emptyBeat} />;

    return (
        <div className={styles.beatArrows}>
            {dirs.map((d, i) => <Arrow key={i} dir={d} color={colors[d] || 'var(--on-media-text)'} />)}
        </div>
    );
};

export const DwiPreview: React.FC<DwiPreviewProps> = ({ value }) => {
    const { t } = useTranslation();
    const { metadata, charts } = useMemo(() => {
        const meta: DwiMetadata = {};
        const stepCharts: StepData[] = [];

        // Basic DWI parsing (#TAG:VALUE;)
        const matches = value.matchAll(/#([A-Z0-9]+):([^;]*);/gi);
        for (const match of matches) {
            const tag = match[1].toUpperCase();
            const val = match[2];

            switch (tag) {
                case 'TITLE': meta.title = val; break;
                case 'ARTIST': meta.artist = val; break;
                case 'BPM': meta.bpm = val; break;
                case 'GAP': meta.gap = val; break;
                case 'SINGLE':
                case 'DOUBLE':
                case 'COUPLE':
                case 'SOLO': {
                    const parts = val.split(':');
                    // DWI SINGLE/DOUBLE tags often have 2 or 3 parts before the notes
                    // Usually: #SINGLE:DIFFICULTY:LEVEL:NOTES; or #SINGLE:DIFFICULTY:NOTES;
                    if (parts.length >= 2) {
                        stepCharts.push({
                            type: tag,
                            difficulty: parts[0],
                            notes: parts[parts.length - 1] // Last part is usually the notes
                        });
                    }
                    break;
                }
            }
        }
        return { metadata: meta, charts: stepCharts };
    }, [value]);

    const parseNotes = (notes: string) => {
        const units: string[] = [];
        let i = 0;
        while (i < notes.length) {
            const c = notes[i];
            if (c === '<') {
                const end = notes.indexOf('>', i);
                if (end !== -1) { units.push(notes.slice(i, end + 1)); i = end + 1; continue; }
            }
            if ('()[]{}'.includes(c)) {
                i++; continue;
            }
            if (c === '!') {
                i += 2; continue;
            }
            if (/[0-9A-B]/.test(c)) {
                units.push(c);
            }
            i++;
        }
        return units;
    };

    return (
        /* The header and the difficulty list are app chrome - they report what
           the file says about itself - so they follow the theme. The lane
           column on the right is where the chart itself is drawn, in the
           direction colours above, so that region keeps a fixed near-black
           ground and everything on it comes from the --on-media family. */
        <div className={`vw-shell ${styles.preview}`}>
            <div className={`vw-bar ${styles.songHeader}`}>
                {/* The pink was this viewer's own decoration rather than
                    anything the file states, so it becomes the app's second
                    accent and follows the theme with the rest of the bar. */}
                <Music size={28} className={styles.songIcon} />
                <div className={styles.songInfo}>
                    <div className={styles.songTitle}>{metadata.title || 'Unknown Title'}</div>
                    <div className={styles.songArtist}>
                        <User size={14} /> {metadata.artist || 'Unknown Artist'}
                    </div>
                </div>
                <div className={styles.timing}>
                    {/* The tempo is the one number a player looks for first,
                        and the yellow it was picked out in is the app's
                        --warning, the only token that carries that emphasis. */}
                    <div className={styles.bpm}>BPM: {metadata.bpm || '???'}</div>
                    <div className={styles.gap}>GAP: {metadata.gap || '0'}ms</div>
                </div>
            </div>

            <div className={styles.body}>
                {/* `.vw-panel` is a scrolling well, which is what this list of
                    difficulties wants; the column layout and the roomier
                    padding stay because the footer note is pinned to the
                    bottom of it with `margin-top: auto`. */}
                <div className={`vw-panel vw-panel--left ${styles.difficultyPanel}`}>
                    <div className="vw-section">{t('preview.dwi.difficulties')}</div>
                    <div className={styles.difficultyList}>
                        {charts.map((c, i) => (
                            <div key={i} className={`vw-card ${styles.difficultyCard}`}>
                                <div className="vw-card-label">{c.type}</div>
                                <div className={styles.difficultyName}>{c.difficulty}</div>
                            </div>
                        ))}
                    </div>

                    <div className={`vw-card ${styles.descriptionCard}`}>
                        <Info size={16} className={styles.descriptionIcon} />
                        {t('preview.dwi.description')}
                    </div>
                </div>

                {/* The lanes. Not `.vw-stage`, which would have to clip the
                    horizontal scroll this region is built on, so it takes the
                    stage's ground directly and `.vw-scroll` for the thin
                    scrollbar it was asking for inline. */}
                <div className={`vw-scroll ${styles.lanes}`}>
                    {charts.map((chart, i) => {
                        const parsedNotes = parseNotes(chart.notes);
                        return (
                            /* One chart, raised off the lane ground the way the
                               hand-written column was - opaque and a shade
                               lighter, not sunk into it. */
                            <div key={i} className={styles.chartColumn}>
                                <div className={styles.chartHeader}>
                                    {chart.difficulty}
                                </div>
                                <div className={styles.chartNotes}>
                                    {parsedNotes.length > 0 ? parsedNotes.slice(0, 500).map((u, ni) => (
                                        <div key={ni} className={styles.noteRow} style={{
                                            // Every eighth row is a measure line, drawn on the
                                            // lane rather than in the chrome.
                                            borderBottom: ni % 8 === 7 ? '1px solid var(--on-media-border)' : 'none',
                                            opacity: u === '0' ? 0.3 : 1
                                        }}>
                                            <NoteSet chars={u} />
                                        </div>
                                    )) : (
                                        <div className={`vw-plate-dim ${styles.noNotes}`}>{t('preview.dwi.noNotes')}</div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};

export default DwiPreview;
