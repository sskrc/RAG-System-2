import React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Info, VolumeX } from 'lucide-react';
import { EXTERNAL_TONE_SLOT, type CompanionProblem } from './companions';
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
    /** Files the song names that were not taken, and why. */
    companionProblems: readonly CompanionProblem[];
    /** The files the song names are being looked for. */
    companionsPending: boolean;
}

const FmNotices: React.FC<FmNoticesProps> = ({ snapshot, rhythm, rhythmRefused, rhythmUsed, companionProblems, companionsPending }) => {
    const { t } = useTranslation();
    const lines: { key: string; tone: 'warning' | 'info' | 'error'; text: string }[] = [];

    if (snapshot.mode === 'silent') {
        if (snapshot.silentReason === 'failed') {
            lines.push({ key: 'silent', tone: 'warning', text: t('preview.fmMusic.silent.failed', { detail: snapshot.silentDetail ? ` (${snapshot.silentDetail})` : '', rate: snapshot.engine?.sampleRate ?? '?' }) });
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

    if (companionsPending) {
        lines.push({ key: 'companion-loading', tone: 'info', text: t('preview.fmMusic.companion.loading') });
    }

    // a file that was not taken says why; for the others the engine's own state says it (not found, broken, not played)
    const explained = new Set(companionProblems.map((problem) => problem.slot));
    for (const companion of snapshot.info?.companions ?? []) {
        if (companion.status === 'loaded' || explained.has(companion.slot)) continue;
        if (companion.status === 'needed' && companionsPending) continue;
        const name = decodeSjis(companion.nameBytes);
        // the voice file of a song with no tone table is not named in the song: its sentence is its own
        const text = companion.slot === EXTERNAL_TONE_SLOT ? t('preview.fmMusic.companion.tone') : t(`preview.fmMusic.companion.${companion.status}`, { name });
        lines.push({ key: `companion-${companion.slot}`, tone: companion.slot === EXTERNAL_TONE_SLOT ? 'warning' : 'info', text });
    }
    for (const problem of companionProblems) {
        lines.push({ key: `companion-problem-${problem.slot}`, tone: 'warning', text: t(`preview.fmMusic.companion.problem.${problem.reason}`, { name: problem.name }) });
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
