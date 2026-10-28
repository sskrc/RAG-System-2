/**
 * A message's attachments: the pictures side by side, whole (a tap enlarges
 * one), the explorer's player in small for a sound, a player for a video,
 * name and size for the rest. The files a call made are drawn the same way,
 * under its tool line (chat-media-output-and-noise-2026-10-28.md).
 *
 * Split out of `AIChat.tsx` (4,092 lines) as rendering only.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, FileText, Film, Image as ImageIcon, Music } from 'lucide-react';
import ZoomableImage from '../common/ZoomableImage';
import MiniAudioPlayer from './MiniAudioPlayer';
import type { ChatAttachment } from './chatTypes';
import { formatBytes, formatDuration, isCameraFrameMarker, mediaKindOfAttachment } from './chatAttachments';
import styles from './MessageAttachments.module.css';

interface MessageAttachmentsProps {
    items: ChatAttachment[];
    /** Under a tool line, where nothing follows close below. */
    flush?: boolean;
}

/** The size when it is known: a job's output comes by its id alone. */
const sizeOf = (attachment: ChatAttachment) => (attachment.size > 0 ? formatBytes(attachment.size) : '');

const MessageAttachments: React.FC<MessageAttachmentsProps> = ({ items, flush = false }) => {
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
                                <div className={`ui-text-ellipsis ${styles.imageCaption}`} title={attachment.name}>
                                    {[attachment.name, sizeOf(attachment)].filter(Boolean).join(' · ')}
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
                        return <MiniAudioPlayer key={attachment.id} src={source} name={attachment.name} meta={sizeOf(attachment)} preload={preload} />;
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
                return (
                    <div
                        key={attachment.id}
                        className={styles.fileCard}
                    >
                        <FileText size={14} className={styles.fileIcon} />
                        <div className={styles.fileText}>
                            <div className={styles.fileName}>
                                {attachment.name}
                            </div>
                            <div className={styles.fileMeta}>
                                {formatBytes(attachment.size)}{attachment.truncated ? ` · ${t('chat.attachments.truncated')}` : ''}
                                {attachment.kind === 'document' ? ` · ${t('chat.attachments.document')}` : ''}
                            </div>
                            {preview && (
                                <div className={styles.filePreview}>
                                    {preview}
                                </div>
                            )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
};

export default MessageAttachments;
