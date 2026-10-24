import React from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines } from 'lucide-react';
import { useMediaAvailability } from '../../hooks/useMediaAvailability';
import { isMicrophoneOpen } from './voiceConversation';
import type { VoiceConversation } from './useVoiceConversation';
import styles from './ComposerVoiceConversationButton.module.css';

interface ComposerVoiceConversationButtonProps {
    conversation: VoiceConversation;
    /** The server can transcribe (`/ai/status` `voice_input`). */
    serverReady: boolean;
}

/**
 * The switch of the spoken conversation (chat-media-input-2026-10-24.md, G2).
 * While it is on, the microphone is open all the time, so the button says so
 * as long as it is: a pulsing mark and what is going on now (listening,
 * hearing you, writing your words, answering, reading). Off, with the reason
 * as its `title`, over plain HTTP, without a recorder, when the server cannot
 * transcribe, or when it cannot read the answers aloud.
 */
const ComposerVoiceConversationButton: React.FC<ComposerVoiceConversationButtonProps> = ({ conversation, serverReady }) => {
    const { t } = useTranslation();
    const media = useMediaAvailability('microphone');
    const open = isMicrophoneOpen(conversation.phase);
    const reason = media.reason
        ?? (serverReady ? null : t('chat.voice.serverOff'))
        ?? (conversation.speechReady ? null : t('chat.voiceChat.needsSpeech'));
    const label = t('chat.voiceChat.toggle');
    const phaseText = open ? t(`chat.voiceChat.phases.${conversation.phase}`) : null;
    // A conversation already on can always be turned off.
    const disabled = !open && reason !== null;
    return (
        <button
            type="button"
            className={`chat-mode-chip${open ? ` ${styles.open}` : ''}`}
            onClick={conversation.toggle}
            disabled={disabled}
            aria-pressed={open}
            aria-label={label}
            title={disabled ? reason ?? label : open ? t('chat.voiceChat.offHint') : t('chat.voiceChat.onHint')}
        >
            <AudioLines size={14} aria-hidden="true" />
            <span>{label}</span>
            {phaseText && <span className={styles.phase} role="status">{phaseText}</span>}
        </button>
    );
};

export default ComposerVoiceConversationButton;
