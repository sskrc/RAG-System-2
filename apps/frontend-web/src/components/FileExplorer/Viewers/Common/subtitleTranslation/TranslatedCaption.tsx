import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TranslationStatus } from './useSubtitleTranslation';
import { captionAt, type TranslatedCue } from './translationCues';
import styles from './TranslatedCaption.module.css';

interface TranslatedCaptionProps {
    /** The language shown; `null` shows nothing. */
    lang: string | null;
    /** The translated units known (`useSubtitleTranslation`, which the player owns: the transcript list reads the same ones). */
    cues: readonly TranslatedCue[];
    status: TranslationStatus;
    currentTime: number;
    /** The video's own caption plate is the model: same plate, same sizes. */
    compact?: boolean;
    /** Where the caller places it (the fixed part), as the transcript's own caption is. */
    className?: string;
    /** And what it computes (the offset above the controls). */
    style?: React.CSSProperties;
}

/**
 * The video's subtitles in another language, drawn over the frame
 * (chat-features-2026-10-22.md I2). What it draws is given: the player asks
 * for the translation once and the caption and the transcript list share it.
 */
const TranslatedCaption: React.FC<TranslatedCaptionProps> = ({ lang, cues, status, currentTime, compact = false, className, style }) => {
    const { t } = useTranslation();
    const cue = useMemo(() => captionAt(cues, currentTime), [cues, currentTime]);
    if (!lang) return null;
    return (
        <div aria-live="polite" className={className ? `${styles.overlay} ${className}` : styles.overlay} style={style}>
            {cue ? (
                <div className={`${styles.caption} ${compact ? styles.captionCompact : styles.captionRegular}`}>{cue.text}</div>
            ) : (
                (status === 'failed' || status === 'no-model') && (
                    <div className={`${styles.caption} ${styles.captionNotice}`}>{t(status === 'no-model' ? 'preview.subtitleTranslateNoModel' : 'preview.subtitleTranslateFailed')}</div>
                )
            )}
        </div>
    );
};

export default TranslatedCaption;
