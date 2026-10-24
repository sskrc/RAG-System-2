import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUp, Plus, ShieldAlert, ShieldCheck, Square } from 'lucide-react';
import { isImeComposing } from '../../utils/ime';
import type { ChatModelOption, ContextUsage, PermissionMode } from './chatTypes';
import type { ChatComposerState } from './useChatComposer';
import ComposerAttachments from './ComposerAttachments';
import ContextGauge from './ContextGauge';
import ChatModelMenu from './ChatModelMenu';
import ComposerSpeechControls from './ComposerSpeechControls';
import ComposerThinkingToggle from './ComposerThinkingToggle';
import type { ThinkingSwitch } from './ComposerThinkingToggle';
import ComposerMicButton from './ComposerMicButton';
import ComposerVoiceConversationButton from './ComposerVoiceConversationButton';
import ComposerCameraShare, { CameraShareIndicator } from './ComposerCameraShare';
import type { CameraShare } from './useCameraShare';
import type { VoiceConversation } from './useVoiceConversation';
import ComposerCameraButton from './ComposerCameraButton';
import styles from './ChatComposer.module.css';

const ACCEPT = 'image/*,text/*,audio/*,video/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff,.heic,.heif,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.odt,.ods,.odp,.rtf,.txt,.md,.json,.jsonl,.csv,.tsv,.yaml,.yml,.toml,.ini,.cfg,.conf,.log,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.rs,.go,.java,.c,.cpp,.h,.hpp,.cs,.rb,.php,.sh,.sql,.diff,.patch,.tex,.svg';
/** About six lines; past it the box scrolls. */
const MAX_INPUT_HEIGHT = 140;

interface ChatComposerProps {
    composer: ChatComposerState;
    /** A turn is answering: the send button stops it, and Enter does not send. */
    loading: boolean;
    onSend: () => void;
    permissionMode: PermissionMode;
    fullAccessAllowed: boolean;
    onTogglePermission: () => void;
    thinking: ThinkingSwitch;
    contextUsage: ContextUsage | null;
    models: ChatModelOption[];
    activeModel: ChatModelOption | undefined;
    onSelectModel: (id: string) => void;
    /** Why the last action did nothing (a refused full access, a turn still running). */
    notice: string | null;
    /** The server can turn a recording into words (`/ai/status` `voice_input`). */
    voiceInput: boolean;
    /** The camera button is shown (`cameraOffered`: the picture can reach a model). */
    cameraOffered: boolean;
    /** A line for the notice under the box. */
    onNotice: (message: string) => void;
    /** The spoken conversation (the microphone open turn after turn). */
    voiceConversation: VoiceConversation;
    /** The camera shown to the model during the spoken conversation. */
    cameraShare: CameraShare;
    autoFocus?: boolean;
}

/**
 * The box at the bottom of the chat: the attachment tray, the text, and the
 * bar under it with attach / permission mode / context gauge / model / send.
 */
const ChatComposer: React.FC<ChatComposerProps> = ({
    composer,
    loading,
    onSend,
    permissionMode,
    fullAccessAllowed,
    onTogglePermission,
    thinking,
    contextUsage,
    models,
    activeModel,
    onSelectModel,
    notice,
    voiceInput,
    cameraOffered,
    onNotice,
    voiceConversation,
    cameraShare,
    autoFocus,
}) => {
    const { t } = useTranslation();
    const { input, attachments, attachmentNotice, textareaRef, fileInputRef } = composer;
    const full = permissionMode === 'full';

    useEffect(() => {
        if (!autoFocus) return undefined;
        const timer = window.setTimeout(composer.focus, 0);
        return () => window.clearTimeout(timer);
    }, [autoFocus, composer.focus]);

    // The box grows with its text up to MAX_INPUT_HEIGHT.
    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.min(textarea.scrollHeight, MAX_INPUT_HEIGHT)}px`;
        textarea.style.overflowY = textarea.scrollHeight > MAX_INPUT_HEIGHT ? 'auto' : 'hidden';
    }, [input, textareaRef]);

    const placeholder = attachments.some((attachment) => attachment.kind === 'image')
        ? t('chat.placeholderImage')
        : attachments.length > 0 ? t('chat.placeholderAttachment') : t('chat.placeholder');

    return (
        <div className={`chat-composer ${styles.composer}`}>
            <AnimatePresence>
                {(attachments.length > 0 || attachmentNotice) && (
                    <motion.div
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 8 }}
                    >
                        <ComposerAttachments
                            attachments={attachments}
                            attachmentNotice={attachmentNotice}
                            onRemove={composer.removeAttachment}
                        />
                    </motion.div>
                )}
            </AnimatePresence>

            <CameraShareIndicator share={cameraShare} />

            <div className={`chat-composer-shell${full ? ' is-full' : ''}`}>
                <input
                    type="file"
                    ref={fileInputRef}
                    onChange={composer.onFileInput}
                    accept={ACCEPT}
                    multiple
                    className={styles.fileInput}
                />
                <textarea
                    className="chat-composer-input"
                    ref={textareaRef}
                    value={input}
                    onChange={composer.onChange}
                    onKeyDown={(e) => {
                        // The Enter that confirms a conversion is not a send (PA-282).
                        if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
                            e.preventDefault();
                            if (!loading) onSend();
                        }
                    }}
                    onPaste={composer.onPaste}
                    placeholder={placeholder}
                    rows={1}
                />
                <div className="chat-composer-bar">
                    <button
                        type="button"
                        className="chat-composer-icon"
                        onClick={() => fileInputRef.current?.click()}
                        aria-label={t('chat.attach')}
                        title={t('chat.attach')}
                    >
                        <Plus size={20} />
                    </button>
                    <ComposerMicButton serverReady={voiceInput} onWords={composer.insertDictation} onFailure={onNotice} />
                    {cameraOffered && <ComposerCameraButton onPicture={(file) => void composer.attachFiles([file])} onNotice={onNotice} />}
                    <button
                        type="button"
                        className={`chat-mode-chip${full ? ' is-full' : ''}`}
                        onClick={onTogglePermission}
                        aria-pressed={full}
                        aria-disabled={!fullAccessAllowed}
                        title={!fullAccessAllowed
                            ? t('chat.permission.disabled')
                            : full ? t('chat.permission.fullHint') : t('chat.permission.askHint')}
                    >
                        {full ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
                        <span>{full ? t('chat.permission.full') : t('chat.permission.ask')}</span>
                    </button>
                    <ComposerThinkingToggle thinking={thinking} disabled={loading} />
                    <ComposerSpeechControls />
                    <ComposerVoiceConversationButton conversation={voiceConversation} serverReady={voiceInput} />
                    <ComposerCameraShare share={cameraShare} conversationOpen={voiceConversation.phase !== 'off'} />
                    <div className="chat-composer-spacer" />
                    <ContextGauge usage={contextUsage} />
                    <ChatModelMenu
                        models={models}
                        active={activeModel}
                        disabled={loading}
                        onSelect={onSelectModel}
                    />
                    <button
                        type="button"
                        className={`chat-send-button${loading ? ' is-stop' : ''}`}
                        onClick={onSend}
                        disabled={!loading && (!input.trim() && attachments.length === 0)}
                        aria-label={loading ? t('chat.stop') : t('chat.send')}
                    >
                        {loading ? <Square size={16} fill="currentColor" /> : <ArrowUp size={18} />}
                    </button>
                </div>
            </div>
            {notice && (
                <div className="chat-composer-notice" role="status">{notice}</div>
            )}
        </div>
    );
};

export default ChatComposer;
