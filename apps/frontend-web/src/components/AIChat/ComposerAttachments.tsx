/**
 * The composer's attachment chips, and the notice about files it turned
 * away.
 *
 * Split out of `AIChat.tsx` (4,092 lines) as rendering only. The list, the
 * notice and the uploads behind the chips stay in `ChatInterface`.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, FileText, Film, Music, X } from 'lucide-react';
import type { ChatAttachment } from './chatTypes';
import { formatBytes, formatDuration } from './chatAttachments';

interface ComposerAttachmentsProps {
    attachments: ChatAttachment[];
    attachmentNotice: string | null;
    onRemove: (id: string) => void;
}

const ComposerAttachments: React.FC<ComposerAttachmentsProps> = ({ attachments, attachmentNotice, onRemove }) => {
    const { t } = useTranslation();

    /** The second line of a recording's chip: where its upload and transcription stand. */
    const mediaChipStatus = (attachment: ChatAttachment) => {
        const kind = attachment.kind === 'video' ? t('chat.attachments.video') : t('chat.attachments.audio');
        if (attachment.uploadState === 'uploading') {
            return t('chat.attachments.uploading', { percent: Math.round((attachment.uploadProgress ?? 0) * 100) });
        }
        const length = typeof attachment.duration === 'number' ? ` · ${formatDuration(attachment.duration)}` : '';
        const transcript = attachment.transcriptState === 'ready'
            ? t('chat.attachments.transcribed')
            : attachment.transcriptState === 'failed'
                ? t('chat.attachments.transcribeFailed')
                : attachment.transcriptState === 'running'
                    // The server's line already says what it is doing
                    // ("文字起こし中 (経過 30 秒)", "GPU を空けています").
                    ? attachment.transcriptDetail || t('chat.attachments.transcribing')
                    : '';
        return `${kind}${length}${transcript ? ` · ${transcript}` : ''}`;
    };

    if (attachments.length === 0 && !attachmentNotice) return null;
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', marginBottom: 'var(--space-5)' }}>
            {attachmentNotice && (
                <div
                    role="status"
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 'var(--space-4)',
                        border: '1px solid var(--warning-border)',
                        background: 'var(--warning-soft)',
                        color: 'var(--warning)',
                        borderRadius: 'var(--radius-2)',
                        padding: 'var(--space-4)',
                        fontSize: 'var(--text-2)',
                    }}
                >
                    <AlertTriangle size={14} />
                    <span>{attachmentNotice}</span>
                </div>
            )}
            {attachments.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                    {attachments.map((attachment) => (
                        <div
                            key={attachment.id}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 'var(--space-4)',
                                border: '1px solid var(--border-color)',
                                background: 'var(--surface-color)',
                                borderRadius: 'var(--radius-2)',
                                padding: attachment.kind === 'image' ? 'var(--space-3) var(--space-10) var(--space-3) var(--space-3)' : 'var(--space-4) var(--space-10) var(--space-4) var(--space-4)',
                                maxWidth: '280px',
                                position: 'relative',
                                overflow: 'hidden',
                            }}
                        >
                            {attachment.kind === 'image' ? (
                                <img
                                    src={attachment.previewUrl || attachment.dataUrl}
                                    alt={attachment.name}
                                    style={{ width: '44px', height: '44px', objectFit: 'cover', borderRadius: 'var(--radius-1)' }}
                                />
                            ) : attachment.kind === 'video' ? (
                                <Film size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                            ) : attachment.kind === 'audio' ? (
                                <Music size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                            ) : (
                                <FileText size={16} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                            )}
                            <div style={{ minWidth: 0, flex: 1 }}>
                                <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', color: 'var(--text-primary)' }}>
                                    {attachment.name}
                                </div>
                                <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                                    {attachment.kind === 'audio' || attachment.kind === 'video'
                                        ? mediaChipStatus(attachment)
                                        : `${attachment.kind === 'image'
                                            ? t('chat.attachments.image')
                                            : attachment.kind === 'document'
                                                ? t('chat.attachments.document')
                                                : t('chat.attachments.text')} · ${formatBytes(attachment.size)}`}
                                </div>
                                {attachment.uploadState === 'uploading' && (
                                    <div className="ai-tool-progress-track chat-media-upload-track">
                                        <div
                                            className="chat-media-upload-bar"
                                            style={{ width: `${Math.round((attachment.uploadProgress ?? 0) * 100)}%` }}
                                        />
                                    </div>
                                )}
                            </div>
                            <button
                                type="button"
                                onPointerDown={(event) => {
                                    event.stopPropagation();
                                }}
                                onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    onRemove(attachment.id);
                                }}
                                aria-label={t('chat.attachments.remove')}
                                title={t('chat.attachments.remove')}
                                style={{
                                    position: 'absolute',
                                    top: '6px',
                                    right: '6px',
                                    width: '28px',
                                    height: '28px',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-pill)',
                                    // A near-opaque plate, not a surface tint: the button overlaps
                                    // the chip (and, for an image attachment, its thumbnail), so it
                                    // has to carry --text-primary on its own ground in both themes.
                                    background: 'var(--panel-strong)',
                                    color: 'var(--text-primary)',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: 0,
                                    zIndex: 1,
                                    flexShrink: 0,
                                    touchAction: 'manipulation',
                                }}
                            >
                                <X size={14} />
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default ComposerAttachments;
