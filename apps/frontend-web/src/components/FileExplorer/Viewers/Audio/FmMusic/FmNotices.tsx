import React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Info, VolumeX } from 'lucide-react';
import { decodeSjis } from './fmSongText';
import type { FmSnapshot } from './fmPlayer';
import type { FmRhythmSource, RhythmRefusal } from './rhythmRom';
import styles from './FmNotices.module.css';

// What the person is told about this song and this page: that there is no sound and why, that a song could not be
// read, which files it names that were not found, how the rhythm is sounded. Each is a line, in the viewer's own
// notice bar; none of them is a dialog.


interface FmNoticesProps {
    snapshot: FmSnapshot;
    rhythm: FmRhythmSource;
    /** The ROM the person put next to the song was not used, and why. */
    rhythmRefused: RhythmRefusal | null;
    /** The engine has a rhythm part and the song has used it. */
    rhythmUsed: boolean;
}

const FmNotices: React.FC<FmNoticesProps> = ({ snapshot, rhythm, rhythmRefused, rhythmUsed }) => {
    const { t } = useTranslation();
    const lines: { key: string; tone: 'warning' | 'info' | 'error'; text: string }[] = [];

    if (snapshot.mode === 'silent') {
        if (snapshot.silentReason === 'failed') {
            lines.push({ key: 'silent', tone: 'warning', text: t('preview.fmMusic.silent.failed', { detail: snapshot.silentDetail ? ` (${snapshot.silentDetail})` : '' }) });
        } else if (snapshot.silentReason === 'unsupported') {
            lines.push({ key: 'silent', tone: 'warning', text: t('preview.fmMusic.silent.unsupported') });
        } else {
            lines.push({ key: 'silent', tone: 'warning', text: t('preview.fmMusic.silent.insecure') });
        }
    }

    if (snapshot.error) {
        const known = ['format', 'size', 'unsupported', 'stalled', 'worker', 'nomem'];
        const text = known.includes(snapshot.error.code)
            ? t(`preview.fmMusic.error.${snapshot.error.code}`)
            : t('preview.fmMusic.error.generic', { code: snapshot.error.code });
        lines.push({ key: 'error', tone: 'error', text });
    }

    for (const companion of snapshot.info?.companions ?? []) {
        if (companion.status === 'loaded') continue;
        const name = decodeSjis(companion.nameBytes);
        lines.push({ key: `companion-${companion.slot}`, tone: 'info', text: t(`preview.fmMusic.companion.${companion.status}`, { name }) });
    }

    if (rhythmRefused) {
        // the sentence says what is played instead: the substitute, or nothing where the bundle has none
        const silent = rhythm === 'none' ? 'Silent' : '';
        lines.push({ key: 'rhythm-refused', tone: 'warning', text: t(`preview.fmMusic.rhythm.refused${rhythmRefused === 'size' ? 'Size' : 'Uniform'}${silent}`) });
    }

    if (rhythmUsed) {
        lines.push({ key: 'rhythm', tone: rhythm === 'none' ? 'warning' : 'info', text: t(`preview.fmMusic.rhythm.${rhythm}`) });
    }

    if (lines.length === 0) return null;
    return (
        <div className={styles.notices}>
            {lines.map((line) => (
                <p key={line.key} className={`${styles.notice} ${line.tone === 'error' ? styles.error : ''}`} role={line.tone === 'error' ? 'alert' : 'status'}>
                    {line.key === 'silent' ? <VolumeX size={14} className={styles.icon} /> : line.tone === 'info' ? <Info size={14} className={styles.icon} /> : <AlertTriangle size={14} className={styles.icon} />}
                    <span>{line.text}</span>
                </p>
            ))}
        </div>
    );
};

export default FmNotices;
