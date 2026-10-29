/**
 * A message's attachments: the pictures side by side, whole (a tap enlarges
 * one), the explorer's player in small for a sound, a player for a video,
 * name and size for the rest. The files a call made are drawn the same way,
 * under its tool line (chat-media-output-and-noise-2026-10-28.md). A
 * picture, a video and a sound each have a button that saves the file
 * (chat-ui-feedback-2026-10-29.md U8): a phone's player offers no download.
 * A score (a music generation's `.abc`) has one that opens it in the score
 * viewer (yue2-music-backends-2026-10-29.md §6).
 *
 * Split out of `AIChat.tsx` (4,092 lines) as rendering only.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, Download, FileText, Film, Image as ImageIcon, Music } from 'lucide-react';
import ZoomableImage from '../common/ZoomableImage';
import MiniAudioPlayer from './MiniAudioPlayer';
import type { ChatAttachment } from './chatTypes';
import { formatBytes, formatDuration, isCameraFrameMarker, isScoreAttachment, mediaKindOfAttachment } from './chatAttachments';
import styles from './MessageAttachments.module.css';

interface MessageAttachmentsProps {
    items: ChatAttachment[];
    /** Under a tool line, where nothing follows close below. */
    flush?: boolean;
    /** Opens a score in the score viewer; without it, a score is a file like any other. */
    onOpenScore?: (attachment: ChatAttachment) => void;
}

/** The size when it is known: a job's output comes by its id alone. */
const sizeOf = (attachment: ChatAttachment) => (attachment.size > 0 ? formatBytes(attachment.size) : '');

/**
 * Saves the file under its name. Every source is this page's own (an
 * attachment, a job's file, or the bytes of one just sent), so `download`
 * holds.
 */
export const AttachmentDownload: React.FC<{ href: string; name: string }> = ({ href, name }) => {
    const { t } = useTranslation();
    const label = t('chat.attachments.download', { name });
    return (
        <a className={`ui-icon-button ${styles.download}`} href={href} download={name} aria-label={label} title={label}>
            <Download size={15} />
        </a>
    );
};

const MessageAttachments: React.FC<MessageAttachmentsProps> = ({ items, flush = false, onOpenScore }) => {
    const { t } = useTranslation();
    if (items.length === 0) return null;
    const images = items.filter((attachment) => attachment.kind === 'image');
    const rest = items.filter((attachment) => attachment.kind !== 'image');
    return (
        <div className={`${styles.attachmentList} ${flush ? '' : styles.attachmentListSpaced}`}>
            {images.length > 0 && (
                <div className={`${styles.imageGroup} ${images.length > 1 ? styles.imageGroupMany : ''}`}>
                    {images.map((attachment) => {
                        const source = attachment.previewUrl || attachment.dataUrl;
                        return (
                            <div key={attachment.id} className={styles.imageCard}>
                                {source ? (
                                    <ZoomableImage
                                        src={source}
                                        alt={attachment.name}
                                        className="ui-zoom-trigger ui-zoom-trigger--block"
                                        imageClassName={styles.imageWhole}
                                    />
                                ) : (
                                    <div className={styles.imagePlaceholder}>
                                        <ImageIcon size={20} />
                                        <span className={styles.imagePlaceholderName}>{attachment.name}</span>
                                    </div>
                                )}
                                <div className={styles.imageCaption}>
                                    <span className={`ui-text-ellipsis ${styles.imageCaptionText}`} title={attachment.name}>
                                        {[attachment.name, sizeOf(attachment)].filter(Boolean).join(' · ')}
                                    </span>
                                    {source && <AttachmentDownload href={source} name={attachment.name} />}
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
                                extra={<AttachmentDownload href={source} name={attachment.name} />}
                            />
                        );
                    }
                    return (
                        <div key={attachment.id} className="chat-media-attachment">
                            <div className="chat-media-attachment-head">
                                {mediaKind === 'video' ? <Film size={14} /> : <Music size={14} />}
                                <span className="chat-media-attachment-name">{attachment.name}</span>
                                <span className="chat-media-attachment-meta">
                                    {sizeOf(attachment)}
                                    {typeof attachment.duration === 'number' ? ` · ${formatDuration(attachment.duration)}` : ''}
                                </span>
                                {source && <AttachmentDownload href={source} name={attachment.name} />}
                            </div>
                            {source && mediaKind === 'video' && (
                                <video className="chat-media-player" src={source} controls preload={preload} />
                            )}
                        </div>
                    );
                }
                if (isCameraFrameMarker(attachment)) {
                    return (
                        <div key={attachment.id} className={styles.fileCard}>
                            <Camera size={14} className={styles.fileIcon} />
                            <div className={styles.fileText}>
                                <div className={styles.fileName}>{t('chat.camera.unsaved')}</div>
                            </div>
                        </div>
                    );
                }

                const preview = attachment.kind === 'text'
                    ? (attachment.content || '').replace(/\s+/g, ' ').trim().slice(0, 180)
                    : '';
                const score = Boolean(onOpenScore && isScoreAttachment(attachment) && (attachment.fileUuid || attachment.previewUrl));
                // A job's file comes by its id alone, with no size.
                const meta = [
                    attachment.size > 0 || !attachment.fileUuid ? formatBytes(attachment.size) : '',
                    attachment.truncated ? t('chat.attachments.truncated') : '',
                    attachment.kind === 'document' ? t('chat.attachments.document') : '',
                ].filter(Boolean).join(' · ');
                return (
                    <div
                        key={attachment.id}
                        className={styles.fileCard}
                    >
                        {score ? <Music size={14} className={styles.fileIcon} /> : <FileText size={14} className={styles.fileIcon} />}
                        <div className={styles.fileText}>
                            <div className={styles.fileName}>
                                {attachment.name}
                            </div>
                            <div className={styles.fileMeta}>
                                {meta}
                            </div>
                            {preview && (
                                <div className={styles.filePreview}>
                                    {preview}
                                </div>
                            )}
                        </div>
                        {score && (
                            <button
                                type="button"
                                className={`ui-secondary-action ${styles.openScore}`}
                                title={t('chat.attachments.scoreTitle', { name: attachment.name })}
                                onClick={() => onOpenScore?.(attachment)}
                            >
                                <Music size={14} />
                                {t('chat.attachments.score')}
                            </button>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

export default MessageAttachments;
