import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { parseChordPro, transposeChord, type ChordProBlock, type ChordProLine } from './chartScore/chordpro';
import { decodeBytes } from './chartScore/text';
import { useContentUrl } from '../Common/ShareContext';
import { useFileBytes } from '../Common/useFileLoad';
import { TEXT_LIMIT } from './chartScore/limits';
import styles from './ChordProPreview.module.css';

// ChordPro song sheet: chords set above the lyrics they fall on, the {directives} as the
// title block, comments and the chorus / verse / bridge / tab sections, with a transposer.

interface ChordProPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'sheet' | 'source';
type Accidental = 'sharp' | 'flat';

const SECTION_CLASS: Record<ChordProBlock['type'], string> = {
    plain: '', chorus: styles.chorus, verse: styles.verse, bridge: styles.bridge, tab: '', grid: '',
};

const Line: React.FC<{ line: ChordProLine; shift: (chord: string) => string; chords: boolean }> = ({ line, shift, chords }) => {
    if (line.kind === 'empty') return <div className={styles.gap} />;
    if (line.kind === 'raw') return <pre className={styles.raw}>{line.text}</pre>;
    if (line.kind === 'comment') {
        return <div className={`${styles.comment} ${line.style === 'italic' ? styles.italic : ''} ${line.style === 'box' ? styles.box : ''}`}>{line.text}</div>;
    }
    const hasChord = chords && line.segments.some(s => s.chord);
    return (
        <div className={styles.line}>
            {line.segments.map((s, i) => (
                <span key={i} className={styles.segment}>
                    {hasChord && <span className={styles.chord}>{s.chord ? shift(s.chord) : ' '}</span>}
                    <span className={styles.lyric}>{s.text === '' ? ' ' : s.text}</span>
                </span>
            ))}
        </div>
    );
};

const ChordProPreview: React.FC<ChordProPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const file = useFileBytes(contentUrl, TEXT_LIMIT);
    const bytes = file.status === 'ready' ? file.bytes : null;
    const [tab, setTab] = useState<Tab>('sheet');
    const [offset, setOffset] = useState(0);
    const [accidental, setAccidental] = useState<Accidental | null>(null);
    const [chords, setChords] = useState(true);

    const parsed = useMemo(() => {
        if (!bytes) return null;
        const text = decodeBytes(bytes, 'windows-1252');
        return { text, song: parseChordPro(text) };
    }, [bytes]);

    if (file.status === 'error') return <StatusPane tone="error">{file.message}</StatusPane>;
    if (file.status === 'loading' || !parsed) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    const { song, text } = parsed;
    const flats = (accidental ?? (song.prefersFlats ? 'flat' : 'sharp')) === 'flat';
    const shift = (chord: string) => (offset === 0 && accidental === null ? chord : transposeChord(chord, offset, flats));
    const key = song.key ? shift(song.key) : '';
    const offsetLabel = offset > 0 ? `+${offset}` : String(offset);

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{song.title || filename}</span>
                <span className="vw-bar-note">{t('preview.chartScore.chordCount', { count: song.chordCount })}</span>
                {tab === 'sheet' && song.chordCount > 0 && (
                    <div className="vw-bar-actions">
                        <button type="button" className="ui-tab-btn" aria-label={t('preview.chartScore.transposeDown')} title={t('preview.chartScore.transposeDown')} onClick={() => setOffset(o => Math.max(-11, o - 1))}><Minus size={13} /></button>
                        <span className={styles.offset} aria-live="polite">{offsetLabel}</span>
                        <button type="button" className="ui-tab-btn" aria-label={t('preview.chartScore.transposeUp')} title={t('preview.chartScore.transposeUp')} onClick={() => setOffset(o => Math.min(11, o + 1))}><Plus size={13} /></button>
                        <button type="button" className="ui-tab-btn" aria-label={t('preview.chartScore.transposeReset')} title={t('preview.chartScore.transposeReset')} onClick={() => { setOffset(0); setAccidental(null); }}><RotateCcw size={13} /></button>
                        <ViewModeTabs
                            active={flats ? 'flat' : 'sharp'}
                            onChange={setAccidental}
                            items={[{ key: 'sharp', label: '♯' }, { key: 'flat', label: '♭' }]}
                        />
                        <button type="button" className={`ui-tab-btn${chords ? ' is-active' : ''}`} aria-pressed={chords} onClick={() => setChords(c => !c)}>{t('preview.chartScore.showChords')}</button>
                    </div>
                )}
                <div className="vw-bar-actions">
                    <ViewModeTabs active={tab} onChange={setTab} items={[{ key: 'sheet', label: t('preview.chartScore.tabSheet') }, { key: 'source', label: t('preview.chartScore.tabSource') }]} />
                </div>
            </div>
            {tab === 'sheet' ? (
                <div className={`vw-scroll ${styles.sheet}`}>
                    <div className={styles.column}>
                        {song.title && <h2 className={styles.title}>{song.title}</h2>}
                        {song.subtitle && <div className={styles.subtitle}>{song.subtitle}</div>}
                        <div className={styles.credits}>
                            {[song.artist, key && `${t('preview.chartScore.key')} ${key}`, ...song.meta.filter(([k]) => ['capo', 'tempo', 'time', 'composer', 'lyricist', 'album', 'year'].includes(k)).map(([k, v]) => `${k} ${v}`)].filter(Boolean).join('  /  ')}
                        </div>
                        {song.blocks.map((block, i) => (
                            <section key={i} className={`${styles.block} ${SECTION_CLASS[block.type]}`}>
                                {block.label && <div className={styles.sectionLabel}>{block.label}</div>}
                                {block.lines.map((line, j) => <Line key={j} line={line} shift={shift} chords={chords} />)}
                            </section>
                        ))}
                    </div>
                </div>
            ) : (
                <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{text}</pre>
            )}
            {file.truncated && <div className="vw-notice-bar">{t('preview.chartScore.truncated')}</div>}
        </div>
    );
};

export default ChordProPreview;
