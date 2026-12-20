/**
 * The places this conversation writes, deletes and moves under without a
 * click, while the composer asks (Issue #28, github-issues-19-30-2026-12-04.md).
 * They are kept on the conversation (`writable_places`) and read by the server
 * for each turn; they hold only while the admin allows full access.
 */

import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { chatErrorMessage } from './chatTransport';
import { useChatModalLayer } from './ui/modalLayer';
import { ChatPortal } from './chatLayer';
import { controls } from './chatControls';
import { useHostWords } from './hostWords';
import ChatPlacesEditor from './ChatPlacesEditor';
import styles from './ChatPlacesDialog.module.css';

interface ChatPlacesDialogProps {
    places: readonly string[];
    onSave: (places: string[]) => Promise<void>;
    onClose: () => void;
}

const ChatPlacesDialog: React.FC<ChatPlacesDialogProps> = ({ places, onSave, onClose }) => {
    const { t } = useTranslation();
    const say = useHostWords();
    const titleId = useId();
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose);
    const [draft, setDraft] = useState<string[]>([...places]);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const save = async () => {
        setBusy(true);
        setProblem(null);
        try {
            await onSave(draft);
            onClose();
        } catch (error) {
            setProblem(t('chat.places.saveFailed', { error: chatErrorMessage(error, '') }));
        } finally {
            setBusy(false);
        }
    };

    return (
        <ChatPortal>
            <div data-chat-backdrop="" className={`${controls.modalBackdrop} ${controls.modalBackdropCenter} ${styles.overlay}`} onClick={onClose}>
                <div
                    ref={layerRef}
                    onKeyDown={onKeyDown}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={titleId}
                    className={`${controls.modalSheet} ${styles.dialog}`}
                    onClick={(event) => event.stopPropagation()}
                >
                    <div className={styles.header}>
                        <h3 id={titleId} className={styles.title}>{say('placesTitle', 'chat.places.title')}</h3>
                        <button type="button" className={controls.iconButton} onClick={onClose} aria-label={t('chat.ui.common.close')} title={t('chat.ui.common.close')}>
                            <X size={20} />
                        </button>
                    </div>
                    <div className={styles.body}>
                        <p className={styles.description}>{say('placesExplain', 'chat.places.explain')}</p>
                        <ChatPlacesEditor places={draft} onChange={setDraft} />
                        {draft.length > 0 && <p className={styles.problem}>{say('placesFullWarning', 'chat.places.fullWarning')}</p>}
                        {problem && <p className={styles.problem} role="alert">{problem}</p>}
                        <div className={styles.actions}>
                            <button type="button" className={controls.secondaryAction} onClick={onClose}>
                                {t('chat.ui.common.cancel')}
                            </button>
                            <button type="button" className={controls.primaryAction} disabled={busy} onClick={() => void save()}>
                                {t('chat.ui.common.save')}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </ChatPortal>
    );
};

export default ChatPlacesDialog;
