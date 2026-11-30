import React, { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isImeComposing } from './ui/ime';
import { controls } from './chatControls';
import styles from './MessageEditor.module.css';

interface MessageEditorProps {
    /** The words the message has now. */
    initial: string;
    /** Sends the words as the message again (chat-message-edit-branch-2026-11-30.md). */
    onSubmit: (text: string) => void;
    /** Leaves the message as it is: nothing was changed, here or on the server. */
    onCancel: () => void;
}

/**
 * A message of the user's, opened for editing in its own bubble. Until it is
 * sent nothing changes: the conversation, the server and the box stay as they
 * were, so leaving the page or the conversation loses nothing. Enter sends
 * (Shift+Enter is a new line), Escape cancels; neither while an IME composes.
 */
const MessageEditor: React.FC<MessageEditorProps> = ({ initial, onSubmit, onCancel }) => {
    const { t } = useTranslation();
    const [text, setText] = useState(initial);
    const area = useRef<HTMLTextAreaElement>(null);
    const empty = !text.trim();

    // The box grows with the words, and starts with the caret at their end.
    useLayoutEffect(() => {
        const box = area.current;
        if (!box) return;
        box.style.height = 'auto';
        box.style.height = `${box.scrollHeight}px`;
    }, [text]);
    useLayoutEffect(() => {
        const box = area.current;
        if (!box) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
    }, []);

    const submit = () => {
        if (!empty) onSubmit(text);
    };

    return (
        <div className={styles.editor}>
            <textarea
                ref={area}
                className={styles.input}
                value={text}
                aria-label={t('chat.editing.label')}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if (event.key === 'Escape') {
                        event.preventDefault();
                        onCancel();
                    } else if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        submit();
                    }
                }}
                rows={1}
            />
            <div className={styles.actions}>
                <button type="button" className={controls.secondaryAction} onClick={onCancel}>
                    {t('chat.editing.cancel')}
                </button>
                <button type="button" className={controls.primaryAction} onClick={submit} disabled={empty}>
                    {t('chat.editing.send')}
                </button>
            </div>
        </div>
    );
};

export default MessageEditor;
