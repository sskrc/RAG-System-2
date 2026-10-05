/**
 * A sent message's attachments, inside its bubble: a player for a
 * recording, the picture for an image, name and size for the rest.
 *
 * Split out of `AIChat.tsx` (4,092 lines) as rendering only.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { FileText, Film, Image as ImageIcon, Music } from 'lucide-react';
import ZoomableImage from '../common/ZoomableImage';
import type { ChatAttachment } from './chatTypes';
import { formatBytes, formatDuration, mediaKindOfAttachment } from './chatAttachments';

interface MessageAttachmentsProps {
    items: ChatAttachment[];
    compact?: boolean;
}

const MessageAttachments: React.FC<MessageAttachmentsProps> = ({ items, compact = false }) => {
    const { t } = useTranslation();
    if (items.length === 0) return null;
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginBottom: compact ? 0 : 'var(--space-5)' }}>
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
                            style={{
                                borderRadius: 'var(--radius-2)',
                                overflow: 'hidden',
                                border: '1px solid var(--border-color)',
                                background: 'var(--surface-color)',
                                width: compact ? '104px' : 'min(360px, 100%)',
                                position: 'relative',
                            }}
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
                                    style={{ width: '100%', maxHeight: '104px', objectFit: 'cover', display: 'block' }}
                                />
                            ) : (
                                <div
                                    style={{
                                        width: '100%',
                                        height: compact ? '104px' : '180px',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        flexDirection: 'column',
                                        gap: 'var(--space-3)',
                                        background: 'var(--surface-color)',
                                        color: 'var(--text-muted)',
                                    }}
                                >
                                    <ImageIcon size={20} />
                                    <span style={{ fontSize: 'var(--text-2)', textAlign: 'center', padding: '0 var(--space-4)', overflowWrap: 'anywhere' }}>
                                        {attachment.name}
                                    </span>
                                </div>
                            )}
                            {!compact && (
                                <div style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                                    {attachment.name} · {formatBytes(attachment.size)}
                                </div>
                            )}
                        </div>
                    );
                }

                const preview = attachment.kind === 'text'
                    ? (attachment.content || '').replace(/\s+/g, ' ').trim().slice(0, 180)
                    : '';
                return (
                    <div
                        key={attachment.id}
                        style={{
                            borderRadius: 'var(--radius-2)',
                            border: '1px solid var(--border-color)',
                            background: 'var(--surface-color)',
                            padding: 'var(--space-4)',
                            display: 'flex',
                            gap: 'var(--space-4)',
                            alignItems: 'flex-start',
                            minWidth: 0,
                        }}
                    >
                        <FileText size={14} style={{ flexShrink: 0, marginTop: 'var(--space-1)', color: 'var(--text-muted)' }} />
                        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                            <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', overflowWrap: 'anywhere' }}>
                                {attachment.name}
                            </div>
                            <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                                {formatBytes(attachment.size)}{attachment.truncated ? ` · ${t('chat.attachments.truncated')}` : ''}
                                {attachment.kind === 'document' ? ` · ${t('chat.attachments.document')}` : ''}
                            </div>
                            {!compact && preview && (
                                <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', overflowWrap: 'anywhere' }}>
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
