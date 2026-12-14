/**
 * A message's attachments: the pictures side by side, whole (a tap enlarges
 * one), a small player for a sound, a player for a video,
 * name and size for the rest. The files a call made are drawn the same way,
 * under its tool line (chat-media-output-and-noise-2026-10-28.md). A
 * picture, a video and a sound each have a button that saves the file
 * (chat-ui-feedback-2026-10-29.md U8): a phone's player offers no download.
 * In an app that gives a picker of a place, every file of the conversation has
 * one that saves it into the app (`AttachmentActions`, chat-files-2026-10-30.md U6c).
 * A camera frame's marker folds the words it showed under it, deletable
 * (`CameraWordsCard`, chat-camera-text-2026-10-30.md).
 * In an app that gives a viewer of the conversation's files
 * (`ChatHost.AttachmentPreview`), every file opens in it: a tap on a picture
 * or a card, the open button of a player (chat-attachment-viewer-2026-11-24.md).
 * Without one, a picture enlarges in the chat's lightbox and a score (a music
 * generation's `.abc`) has a button that opens it in the chat's score viewer
 * (yue2-music-backends-2026-10-29.md §6).
 * A slide deck of the user's own conversation has a button that makes it a new design on the
 * work area (`ImportDesignContext`, pptx-into-design-2026-12-11.md); a shared one has none.
 *
 * Split out of `AIChat.tsx` (4,092 lines) as rendering only.
 */

import React, { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText, Film, Image as ImageIcon, LayoutTemplate, Maximize2, Music } from 'lucide-react';
import ZoomableImage from './ui/ZoomableImage';
import MiniAudioPlayer from './MiniAudioPlayer';
import AttachmentActions from './AttachmentActions';
import CameraWordsCard from './CameraWordsCard';
import type { ChatAttachment } from './chatTypes';
import { attachmentViewUrl, formatBytes, formatDuration, isCameraFrameMarker, isScoreAttachment, mediaKindOfAttachment, serverFileId } from './chatAttachments';
import { useChatHost } from './chatHost';
import { useAttachmentUrls } from './attachmentUrls';
import { controls } from './chatControls';
import { ImportDesignContext } from './chatWorkspace';
import styles from './MessageAttachments.module.css';
import type { ChatPlayback } from './chatHost';

interface MessageAttachmentsProps {
    items: ChatAttachment[];
    /** Under a tool line, where nothing follows close below. */
    flush?: boolean;
    /**
     * Opens a file: in the app's viewer (`ChatHost.AttachmentPreview`), or a
     * score in the chat's; `siblings` are the files of the list that open.
     * Without it nothing opens (a picture still enlarges).
     */
    onOpenAttachment?: (attachment: ChatAttachment, siblings: ChatAttachment[], playback?: ChatPlayback) => void;
    /** Deletes the words a camera frame left; without it they cannot be deleted from here. */
    onDeleteCameraWords?: (attachmentId: string) => Promise<void>;
}

/** The slide decks the server makes a design of (`design_import`'s `DECK_EXTENSIONS`). */
const DECK_EXTENSIONS = new Set(['pptx', 'ppsx', 'potx', 'pptm', 'potm', 'ppt', 'pps', 'odp']);

const isSlideDeck = (attachment: Pick<ChatAttachment, 'name'>): boolean => {
    const dot = attachment.name.lastIndexOf('.');
    return dot > 0 && DECK_EXTENSIONS.has(attachment.name.slice(dot + 1).toLowerCase());
};

/** The size when it is known: a job's output comes by its id alone. */
const sizeOf = (attachment: ChatAttachment) => (attachment.size > 0 ? formatBytes(attachment.size) : '');

const MessageAttachments: React.FC<MessageAttachmentsProps> = ({ items, flush = false, onOpenAttachment, onDeleteCameraWords }) => {
    const { t } = useTranslation();
    const { AttachmentPreview } = useChatHost();
    const { attachmentUrl, attachmentPreviewUrl } = useAttachmentUrls();
    const importDesign = useContext(ImportDesignContext);
    const [importing, setImporting] = useState<string | null>(null);
    if (items.length === 0) return null;
    // A deck the server holds (one just sent is not filed yet) becomes a design on the work area.
    const importsDesign = (attachment: ChatAttachment) => Boolean(importDesign && isSlideDeck(attachment) && serverFileId(attachment, attachmentUrl));
    const openAsDesign = async (attachment: ChatAttachment) => {
        if (!importDesign || importing) return;
        setImporting(attachment.id);
        try {
            await importDesign(attachment);
        } finally {
            setImporting(null);
        }
    };
    // In the app's viewer every file that can be read whole; in the chat's own, only a score.
    const viewer = Boolean(onOpenAttachment && AttachmentPreview);
    const opens = (attachment: ChatAttachment) => (viewer
        ? attachmentViewUrl(attachment) !== null
        : Boolean(onOpenAttachment && isScoreAttachment(attachment) && attachment.previewUrl));
    const images = items.filter((attachment) => attachment.kind === 'image');
    const rest = items.filter((attachment) => attachment.kind !== 'image');
    // Paged in the order they are drawn: the pictures first, then the rest.
    const openable = [...images, ...rest].filter(opens);
    const open = (attachment: ChatAttachment) => onOpenAttachment?.(attachment, openable);
    const openLabel = (attachment: ChatAttachment) => t('chat.attachments.openTitle', { name: attachment.name });
    // The button a player has beside its own controls: they stay where they are.
    const openButton = (attachment: ChatAttachment) => viewer && opens(attachment) && (
        <button type="button" className={controls.iconButton} title={openLabel(attachment)} aria-label={openLabel(attachment)} onClick={() => open(attachment)}>
            <Maximize2 size={14} />
        </button>
    );
    return (
        <div className={`${styles.attachmentList} ${flush ? '' : styles.attachmentListSpaced}`}>
            {images.length > 0 && (
                <div className={`${styles.imageGroup} ${images.length > 1 ? styles.imageGroupMany : ''}`}>
                    {images.map((attachment) => {
                        const source = attachment.previewUrl || attachment.dataUrl;
                        const serverId = serverFileId(attachment, attachmentUrl);
                        const displaySource = serverId && attachmentPreviewUrl ? attachmentPreviewUrl(serverId) : source;
                        return (
                            <div key={attachment.id} className={styles.imageCard}>
                                {displaySource && viewer && opens(attachment) ? (
                                    <button
                                        type="button"
                                        className={`${controls.zoomTrigger} ${controls.zoomTriggerBlock}`}
                                        title={openLabel(attachment)}
                                        aria-label={openLabel(attachment)}
                                        onClick={() => open(attachment)}
                                    >
                                        <img src={displaySource} alt={attachment.name} className={styles.imageWhole} />
                                    </button>
                                ) : displaySource ? (
                                    <ZoomableImage
                                        src={displaySource}
                                        alt={attachment.name}
                                        className={`${controls.zoomTrigger} ${controls.zoomTriggerBlock}`}
                                        imageClassName={styles.imageWhole}
                                    />
                                ) : (
                                    <div className={styles.imagePlaceholder}>
                                        <ImageIcon size={20} />
                                        <span className={styles.imagePlaceholderName}>{attachment.name}</span>
                                    </div>
                                )}
                                <div className={styles.imageCaption}>
                                    <span className={`${controls.ellipsis} ${styles.imageCaptionText}`} title={attachment.name}>
                                        {[attachment.name, sizeOf(attachment)].filter(Boolean).join(' · ')}
                                    </span>
                                    <AttachmentActions attachment={attachment} href={source || undefined} />
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
            {rest.map((attachment) => {
                const mediaKind = mediaKindOfAttachment(attachment);
                if (mediaKind) {
                    const source = attachment.previewUrl;
                    // `preload="none"` for one just sent: the file is filed
                    // under the conversation only once the turn starts.
                    const preload = attachment.uploadId ? 'none' : 'metadata';
                    if (mediaKind === 'audio' && source) {
                        return (
                            <MiniAudioPlayer
                                key={attachment.id}
                                src={source}
                                name={attachment.name}
                                meta={sizeOf(attachment)}
                                preload={preload}
                                expand={viewer && opens(attachment) ? {
                                    label: openLabel(attachment),
                                    onExpand: (at, resume) => onOpenAttachment?.(attachment, openable, { ...at, onLeave: resume }),
                                } : undefined}
                                extra={<AttachmentActions attachment={attachment} href={source} />}
                            />
                        );
                    }
                    return (
                        <div key={attachment.id} className={styles.mediaCard}>
                            <div className={styles.mediaHead}>
                                {mediaKind === 'video' ? <Film size={14} /> : <Music size={14} />}
                                <span className={`${controls.ellipsis} ${styles.mediaName}`}>{attachment.name}</span>
                                <span className={styles.mediaMeta}>
                                    {sizeOf(attachment)}
                                    {typeof attachment.duration === 'number' ? ` · ${formatDuration(attachment.duration)}` : ''}
                                </span>
                                {openButton(attachment)}
                                <AttachmentActions attachment={attachment} href={source} />
                            </div>
                            {source && mediaKind === 'video' && (
                                <video className={styles.mediaPlayer} src={source} controls preload={preload} />
                            )}
                        </div>
                    );
                }
                if (isCameraFrameMarker(attachment)) {
                    return <CameraWordsCard key={attachment.id} attachment={attachment} onDelete={onDeleteCameraWords} />;
                }

                const preview = attachment.kind === 'text'
                    ? (attachment.content || '').replace(/\s+/g, ' ').trim().slice(0, 180)
                    : '';
                // Without the app's viewer, a score opens by its own button in the chat's.
                const score = !viewer && opens(attachment);
                const cardOpens = viewer && opens(attachment);
                // A job's file comes by its id alone, with no size.
                const meta = [
                    attachment.size > 0 || !attachment.appFileId ? formatBytes(attachment.size) : '',
                    attachment.truncated ? t('chat.attachments.truncated') : '',
                    attachment.kind === 'document' ? t('chat.attachments.document') : '',
                ].filter(Boolean).join(' · ');
                const fileText = (
                    <>
                        <span className={styles.fileName}>{attachment.name}</span>
                        <span className={styles.fileMeta}>{meta}</span>
                        {preview && <span className={styles.filePreview}>{preview}</span>}
                    </>
                );
                return (
                    <div
                        key={attachment.id}
                        className={styles.fileCard}
                    >
                        {isScoreAttachment(attachment) ? <Music size={14} className={styles.fileIcon} /> : <FileText size={14} className={styles.fileIcon} />}
                        {cardOpens ? (
                            <button
                                type="button"
                                className={`${controls.plainButton} ${styles.fileText}`}
                                title={openLabel(attachment)}
                                onClick={() => open(attachment)}
                            >
                                {fileText}
                            </button>
                        ) : (
                            <div className={styles.fileText}>{fileText}</div>
                        )}
                        {importsDesign(attachment) && (
                            <button
                                type="button"
                                className={`${controls.secondaryAction} ${styles.cardAction}`}
                                title={t('chat.attachments.openAsDesignTitle', { name: attachment.name })}
                                disabled={importing !== null}
                                aria-busy={importing === attachment.id}
                                onClick={() => void openAsDesign(attachment)}
                            >
                                <LayoutTemplate size={14} />
                                {importing === attachment.id ? t('chat.attachments.openingAsDesign') : t('chat.attachments.openAsDesign')}
                            </button>
                        )}
                        {score && (
                            <button
                                type="button"
                                className={`${controls.secondaryAction} ${styles.cardAction}`}
                                title={t('chat.attachments.scoreTitle', { name: attachment.name })}
                                onClick={() => open(attachment)}
                            >
                                <Music size={14} />
                                {t('chat.attachments.score')}
                            </button>
                        )}
                        <AttachmentActions attachment={attachment} />
                    </div>
                );
            })}
        </div>
    );
};

export default MessageAttachments;
