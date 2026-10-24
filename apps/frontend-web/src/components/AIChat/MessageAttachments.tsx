/**
 * A sent message's attachments, inside its bubble: a player for a
 * recording, the picture for an image, name and size for the rest.
 *
 * Split out of `AIChat.tsx` (4,092 lines) as rendering only.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, FileText, Film, Image as ImageIcon, Music } from 'lucide-react';
import ZoomableImage from '../common/ZoomableImage';
import type { ChatAttachment } from './chatTypes';
import { formatBytes, formatDuration, isCameraFrameMarker, mediaKindOfAttachment } from './chatAttachments';
import styles from './MessageAttachments.module.css';

interface MessageAttachmentsProps {
    items: ChatAttachment[];
    compact?: boolean;
}

const MessageAttachments: React.FC<MessageAttachmentsProps> = ({ items, compact = false }) => {
    const { t } = useTranslation();
    if (items.length === 0) return null;
    return (
        <div className={`${styles.attachmentList} ${compact ? styles.attachmentListCompact : styles.attachmentListRegular}`}>
            {items.map((attachment) => {
                const mediaKind = mediaKindOfAttachment(attachment);
                if (mediaKind) {
                    const source = attachment.previewUrl;
                    // `preload="none"` for one just sent: the file is filed
                    // under the conversation only once the turn starts.
                    const preload = attachment.uploadId ? 'none' : 'metadata';
                    return (
                        <div key={attachment.id} className="chat-media-attachment">
                            <div className="chat-media-attachment-head">
                                {mediaKind === 'video' ? <Film size={14} /> : <Music size={14} />}
                                <span className="chat-media-attachment-name">{attachment.name}</span>
                                <span className="chat-media-attachment-meta">
                                    {formatBytes(attachment.size)}
                                    {typeof attachment.duration === 'number' ? ` · ${formatDuration(attachment.duration)}` : ''}
                                </span>
                            </div>
                            {source && !compact && (mediaKind === 'video' ? (
                                <video className="chat-media-player" src={source} controls preload={preload} />
                            ) : (
                                <audio className="chat-media-player chat-media-player--audio" src={source} controls preload={preload} />
                            ))}
                        </div>
                    );
                }
                if (attachment.kind === 'image') {
                    const previewSource = attachment.previewUrl || attachment.dataUrl;
                    return (
                        <div
                            key={attachment.id}
                            className={`${styles.imageCard} ${compact ? styles.imageCardCompact : styles.imageCardRegular}`}
                        >
                            {previewSource && !compact ? (
                                // In the message, a tap opens the picture full
                                // screen. The composer's thumbnails stay plain.
                                <ZoomableImage
                                    src={previewSource}
                                    alt={attachment.name}
                                    className="ui-zoom-trigger ui-zoom-trigger--block"
                                    imageStyle={{ width: '100%', maxHeight: '300px', objectFit: 'cover', display: 'block' }}
                                />
                            ) : previewSource ? (
                                <img
                                    src={previewSource}
                                    alt={attachment.name}
                                    className={styles.imageThumbnail}
                                />
                            ) : (
                                <div
                                    className={`${styles.imagePlaceholder} ${compact ? styles.imagePlaceholderCompact : styles.imagePlaceholderRegular}`}
                                >
                                    <ImageIcon size={20} />
                                    <span className={styles.imagePlaceholderName}>
                                        {attachment.name}
                                    </span>
                                </div>
                            )}
                            {!compact && (
                                <div className={styles.imageCaption}>
                                    {attachment.name} · {formatBytes(attachment.size)}
                                </div>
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
                            {!compact && preview && (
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
