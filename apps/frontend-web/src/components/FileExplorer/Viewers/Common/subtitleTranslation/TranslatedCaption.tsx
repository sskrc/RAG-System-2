import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSubtitleTranslation } from './useSubtitleTranslation';
import { captionAt } from './translationCues';
import styles from './TranslatedCaption.module.css';

interface TranslatedCaptionProps {
    fileUuid: string;
    /** The language to translate into; `null` shows nothing and asks nothing. */
    lang: string | null;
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
 * (chat-features-2026-10-22.md I2). It owns its fetching
 * (`useSubtitleTranslation`), so the player only says which language.
 */
const TranslatedCaption: React.FC<TranslatedCaptionProps> = ({ fileUuid, lang, currentTime, compact = false, className, style }) => {
    const { t } = useTranslation();
    const { cues, status } = useSubtitleTranslation(fileUuid, lang, currentTime);
    const cue = useMemo(() => captionAt(cues, currentTime), [cues, currentTime]);
    if (!lang) return null;
    return (
        <div aria-live="polite" className={className ? `${styles.overlay} ${className}` : styles.overlay} style={style}>
            {cue ? (
                <div className={`${styles.caption} ${compact ? styles.captionCompact : styles.captionRegular}`}>{cue.text}</div>
            ) : (
                status === 'failed' && <div className={`${styles.caption} ${styles.captionNotice}`}>{t('preview.subtitleTranslateFailed')}</div>
            )}
        </div>
    );
};

export default TranslatedCaption;
