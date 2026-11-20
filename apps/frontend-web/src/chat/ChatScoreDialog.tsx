/**
 * A score a call made or a job of the app's made (a music generation's
 * `.abc`), open in the chat's own score viewer over the conversation
 * (yue2-music-backends-2026-10-29.md §6, chat-product-split-2026-11-07.md G9).
 *
 * Its bytes are read where the transport serves them (the conversation's
 * `attachmentUrl`, or the app's `fileUrl` for a job's file) and handed to the
 * viewer, which draws it and shows its text, read-only. The viewer and its
 * library are loaded when a score is first opened.
 */

import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, X } from 'lucide-react';
import { useChatModalLayer } from './ui/modalLayer';
import { isChatAbort, useChatTransport } from './chatTransport';
import type { ChatAttachment } from './chatTypes';
import { MAX_SCORE_BYTES } from './scoreLimits';
import { ChatPortal } from './chatLayer';
import { controls } from './chatControls';
import styles from './ChatScoreDialog.module.css';

const ScoreViewer = React.lazy(() => import('./ScoreViewer'));

/**
 * The score's view failing (its code could not be loaded, as when the page
 * outlived a release and the file is gone, or drawing threw) is said in the
 * dialog: the chat around it stays.
 */
class ScoreBoundary extends React.Component<{ failed: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
    }

    componentDidCatch(error: unknown) {
        console.error('Failed to show the score:', error);
    }

    render(): React.ReactNode {
        return this.state.failed ? this.props.failed : this.props.children;
    }
}

/** What fills the dialog while the score is read, and when it cannot be shown: the one pane, in two tones. */
const Status: React.FC<{ tone: 'loading' | 'error'; children: React.ReactNode }> = ({ tone, children }) => (
    <div className={tone === 'error' ? `${styles.status} ${styles.statusError}` : styles.status}>
        {tone === 'error' ? <AlertCircle size={32} /> : <Loader2 size={24} className={controls.spin} />}
        <span>{children}</span>
    </div>
);

interface ChatScoreDialogProps {
    attachment: ChatAttachment;
    onClose: () => void;
}

const ChatScoreDialog: React.FC<ChatScoreDialogProps> = ({ attachment, onClose }) => {
    const { t } = useTranslation();
    const titleId = useId();
    const transport = useChatTransport();
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose);
    // A score whose size says it is past what is read is not fetched (a job's file comes with no size, and is read).
    const tooLarge = attachment.size > MAX_SCORE_BYTES;
    const url = tooLarge ? undefined : attachment.previewUrl;
    // The bytes of the score at `url`, or `null` when they could not be read.
    const [read, setRead] = useState<{ url: string; bytes: Uint8Array | null } | null>(null);
    const current = read?.url === url ? read : null;

    useEffect(() => {
        if (!url) return undefined;
        const controller = new AbortController();
        transport.readUrl(url, controller.signal)
            .then((buffer) => setRead({ url, bytes: new Uint8Array(buffer) }))
            .catch((error: unknown) => {
                if (controller.signal.aborted || isChatAbort(error)) return;
                console.error('Failed to read the score:', error);
                setRead({ url, bytes: null });
            });
        return () => controller.abort();
    }, [url, transport]);

    const loading = <Status tone="loading">{t('chat.score.loading')}</Status>;
    const failed = <Status tone="error">{t('chat.score.loadFailed')}</Status>;
    let body: React.ReactNode;
    if (tooLarge) body = <Status tone="error">{t('chat.score.tooLarge')}</Status>;
    else if (!url || current?.bytes === null) body = failed;
    else if (!current) body = loading;
    else {
        body = (
            <ScoreBoundary key={url} failed={failed}>
                <React.Suspense fallback={loading}>
                    <ScoreViewer name={attachment.name} bytes={current.bytes} />
                </React.Suspense>
            </ScoreBoundary>
        );
    }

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
                        <h3 id={titleId} className={`${controls.ellipsis} ${styles.title}`}>{attachment.name}</h3>
                        <button type="button" className={controls.iconButton} onClick={onClose} aria-label={t('chat.ui.common.close')} title={t('chat.ui.common.close')}>
                            <X size={20} />
                        </button>
                    </div>
                    <div className={styles.body}>{body}</div>
                </div>
            </div>
        </ChatPortal>
    );
};

export default ChatScoreDialog;
