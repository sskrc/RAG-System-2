import React from 'react';
import { useTranslation } from 'react-i18next';
import { Volume2 } from 'lucide-react';
import { useSpeech } from '../../hooks/useSpeech';
import SelectMenu from '../common/SelectMenu';

/**
 * Reading answers aloud, beside the permission chip: the switch that reads
 * each answer by itself when it is done, and the voice (chat-features-2026-10-22.md
 * F). Drawn only where the server has a speech engine. Both are this
 * browser's and this user's (`speechSettings`).
 */
const ComposerSpeechControls: React.FC = () => {
    const { t } = useTranslation();
    const speech = useSpeech();
    if (!speech.available) return null;
    const label = t('speech.auto.label');
    return (
        <>
            <button
                type="button"
                className={`chat-mode-chip${speech.autoRead ? ' is-on' : ''}`}
                onClick={() => speech.setAutoRead(!speech.autoRead)}
                aria-pressed={speech.autoRead}
                aria-label={label}
                title={speech.autoRead ? t('speech.auto.onHint') : t('speech.auto.offHint')}
            >
                <Volume2 size={14} aria-hidden="true" />
                <span>{label}</span>
            </button>
            {speech.voices.length > 1 && speech.voice && (
                <SelectMenu
                    compact
                    value={speech.voice}
                    options={speech.voices.map((voice) => ({ value: voice.id, label: voice.name }))}
                    ariaLabel={t('speech.voice')}
                    onChange={speech.setVoice}
                />
            )}
        </>
    );
};

export default ComposerSpeechControls;
