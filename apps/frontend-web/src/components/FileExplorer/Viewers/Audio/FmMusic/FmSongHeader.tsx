import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatMediaTime } from '../../../../../utils/fileUtils';
import type { FmSnapshot } from './fmPlayer';
import type { FmSongText } from './fmSongText';
import type { FmEngineView } from './fmView';
import styles from './FmSongHeader.module.css';

// The song's name and who made it, its memo, and what plays it (the engine, the chips), as the file says them.

interface FmSongHeaderProps {
    engine: FmEngineView;
    snapshot: FmSnapshot;
    text: FmSongText | null;
    filename: string;
}

const FmSongHeader: React.FC<FmSongHeaderProps> = ({ engine, snapshot, text, filename }) => {
    const { t } = useTranslation();
    const { durationSec, loopStartSec } = snapshot;
    const credits = [text?.composer, text?.arranger && text.arranger !== text.composer ? t('preview.fmMusic.arrangedBy', { name: text.arranger }) : ''].filter(Boolean).join(' / ');
    return (
        <section className={styles.header} aria-label={t('preview.fmMusic.songInfo')}>
            <h2 className={`ui-text-ellipsis ${styles.title}`}>{text?.title || filename}</h2>
            {credits && <p className={styles.credits}>{credits}</p>}
            {text?.caveat && <p className={styles.caveat} role="note">{text.caveat}</p>}
            <ul className={styles.facts}>
                <li>{engine.name}</li>
                <li>{engine.chips.join(' · ')}</li>
                {durationSec !== null && <li>{t('preview.fmMusic.length', { time: formatMediaTime(durationSec), loops: snapshot.loops })}</li>}
                {loopStartSec !== null && <li>{t('preview.fmMusic.loopPoint', { time: formatMediaTime(loopStartSec) })}</li>}
                {snapshot.measure?.result === 'budget' && <li>{t('preview.fmMusic.lengthUnknown')}</li>}
            </ul>
            {text && text.memo.length > 0 && (
                <details className={styles.memo}>
                    <summary>{t('preview.fmMusic.memo')}</summary>
                    <pre className={`vw-code ${styles.memoText}`}>{text.memo.join('\n')}</pre>
                </details>
            )}
        </section>
    );
};

export default FmSongHeader;
