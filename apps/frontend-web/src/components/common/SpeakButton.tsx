import React from 'react';
import { useTranslation } from 'react-i18next';
import { Square, Volume2 } from 'lucide-react';
import { useRagSpeech } from '../../hooks/useRagSpeech';
import { speechSegments } from '@rag-system/ui-kit/speech/speechText';
import styles from './SpeakButton.module.css';

interface SpeakButtonProps {
    /** Who the reading is (a message, a line of a project): the one player says whose it is. */
    owner: string;
    /** Markdown or plain text; what is not spoken is left out. */
    text: string;
    /** The button's name; the default reads "Read aloud". */
    label?: string;
}

/**
 * "Read this aloud" and, while it is being read, "stop". The page has one
 * player (`speechPlayer`), so starting a reading here stops any other, and
 * every button of the page shows which one is going. Nothing is drawn where
 * the server has no speech engine or the text has nothing to say; a reading
 * that could not be made says why beside the button.
 */
const SpeakButton: React.FC<SpeakButtonProps> = ({ owner, text, label }) => {
    const { t } = useTranslation();
    const speech = useRagSpeech();
    const mine = speech.state.owner === owner && speech.state.status !== 'idle';
    const failure = speech.state.failedOwner === owner ? speech.state.failure : null;
    if (!speech.available) return null;
    if (!mine && speechSegments(text).length === 0) return null;
    const name = mine ? t('speech.stop') : (label ?? t('speech.read'));
    return (
        <span className={styles.speak}>
            <button
                type="button"
                className={`ui-icon-button${mine ? ' is-active' : ''}`}
                onClick={() => (mine ? speech.stop() : speech.speak(owner, text))}
                aria-pressed={mine}
                aria-label={name}
                title={name}
            >
                {mine ? <Square size={14} fill="currentColor" aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
            </button>
            {failure && <span role="status" className={styles.failure}>{t(`speech.failures.${failure}`)}</span>}
        </span>
    );
};

export default SpeakButton;
