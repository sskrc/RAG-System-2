import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Mail, Paperclip } from 'lucide-react';
import MsgReader from '@kenjiuno/msgreader';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

// Viewer for Outlook .msg files (CFB container), the binary sibling of .eml.

interface MsgPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface MsgAttachmentView {
    name: string;
    size: number;
    url: string | null;
}

interface MsgView {
    subject: string | null;
    from: string | null;
    to: string | null;
    cc: string | null;
    date: string | null;
    bodyHtml: string | null;
    bodyText: string | null;
    attachments: MsgAttachmentView[];
}

const MsgPreview: React.FC<MsgPreviewProps> = ({ fileUuid, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [msg, setMsg] = useState<MsgView | null>(null);
    const objectUrlsRef = useRef<string[]>([]);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setMsg(null);

        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const buffer = await res.arrayBuffer();
                if (cancelled) return;

                const reader = new MsgReader(buffer);
                const data = reader.getFileData();

                const recipientsOf = (type: string) => (data.recipients || [])
                    .filter(r => (r.recipType || 'to') === type)
                    .map(r => r.name && r.email && r.name !== r.email ? `${r.name} <${r.email}>` : (r.email || r.name || ''))
                    .filter(Boolean)
                    .join(', ');

                const attachments: MsgAttachmentView[] = (data.attachments || []).map((att, index) => {
                    let url: string | null = null;
                    let size = att.contentLength || 0;
                    try {
                        const file = reader.getAttachment(att);
                        const blob = new Blob([file.content as BlobPart], { type: 'application/octet-stream' });
                        size = file.content?.byteLength ?? size;
                        url = URL.createObjectURL(blob);
                        objectUrlsRef.current.push(url);
                    } catch {
                        // Attachment extraction is best-effort
                    }
                    return {
                        name: att.fileName || att.name || `attachment-${index}`,
                        size,
                        url,
                    };
                });

                const sender = data.senderName && data.senderEmail && data.senderName !== data.senderEmail
                    ? `${data.senderName} <${data.senderEmail}>`
                    : (data.senderEmail || data.senderName || null);

                setMsg({
                    subject: data.subject || null,
                    from: sender,
                    to: recipientsOf('to') || null,
                    cc: recipientsOf('cc') || null,
                    date: data.messageDeliveryTime || data.clientSubmitTime || null,
                    bodyHtml: data.bodyHtml || null,
                    bodyText: data.body || null,
                    attachments,
                });
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken]);

    useEffect(() => () => {
        objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
        objectUrlsRef.current = [];
    }, []);

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
        );
    }

    if (error || !msg) {
        return (
            <StatusPane tone="error">{error || t('preview.msg.parseError', 'メッセージを解析できませんでした')}</StatusPane>
        );
    }

    const sanitizedHtml = msg.bodyHtml
        ? msg.bodyHtml
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/\son\w+="[^"]*"/gi, '')
            .replace(/\son\w+='[^']*'/gi, '')
        : null;

    const headerRow = (label: string, content: React.ReactNode) => content ? (
        <div style={{ display: 'flex', gap: 'var(--space-4)', fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)' }}>
            <span style={{ color: 'var(--text-muted)', width: '64px', flexShrink: 0 }}>{label}</span>
            <span style={{ color: '#ddd', wordBreak: 'break-word' }}>{content}</span>
        </div>
    ) : null;

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--viewer-canvas)' }}>
            <div style={{ flexShrink: 0, padding: compact ? 'var(--space-5)' : 'var(--space-6) var(--space-8)', borderBottom: '1px solid var(--border-color)', background: '#252533' }}>
                <h2 style={{ margin: '0 0 var(--space-4)', fontSize: compact ? 'var(--text-4)' : 'var(--text-5)', color: '#fff', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                    <Mail size={compact ? 15 : 18} style={{ flexShrink: 0 }} />
                    {msg.subject || t('preview.email.noSubject', '(件名なし)')}
                </h2>
                {headerRow(t('preview.email.from', '差出人'), msg.from)}
                {headerRow(t('preview.email.to', '宛先'), msg.to)}
                {headerRow(t('preview.email.cc', 'CC'), msg.cc)}
                {headerRow(t('preview.email.date', '日時'), msg.date ? new Date(msg.date).toLocaleString() : null)}
                {msg.attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)', marginTop: 'var(--space-4)' }}>
                        {msg.attachments.map((attachment, index) => (
                            <a
                                key={index}
                                href={attachment.url || undefined}
                                download={attachment.name}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-3)', background: 'var(--surface-hover)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 'var(--radius-4)', padding: 'var(--space-2) var(--space-5)', color: '#ddd', fontSize: 'var(--text-2)', textDecoration: 'none', opacity: attachment.url ? 1 : 0.5 }}
                            >
                                <Paperclip size={12} />
                                {attachment.name}
                                <span style={{ color: 'var(--text-muted)' }}>({formatSize(attachment.size)})</span>
                            </a>
                        ))}
                    </div>
                )}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                {sanitizedHtml ? (
                    <iframe
                        title={msg.subject || 'message'}
                        sandbox=""
                        srcDoc={sanitizedHtml}
                        style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
                    />
                ) : (
                    <pre style={{ margin: 0, height: '100%', overflowY: 'auto', padding: 'var(--space-8)', whiteSpace: 'pre-wrap', color: '#ddd', fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)', fontFamily: 'inherit', boxSizing: 'border-box' }}>
                        {msg.bodyText || t('preview.email.emptyBody', '(本文なし)')}
                    </pre>
                )}
            </div>
        </div>
    );
};

export default MsgPreview;
