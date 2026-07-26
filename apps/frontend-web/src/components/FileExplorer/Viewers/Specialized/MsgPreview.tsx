import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Loader2, Mail, Paperclip } from 'lucide-react';
import MsgReader from '@kenjiuno/msgreader';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';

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
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error || !msg) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error || t('preview.msg.parseError', 'メッセージを解析できませんでした')}</span>
            </div>
        );
    }

    const sanitizedHtml = msg.bodyHtml
        ? msg.bodyHtml
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/\son\w+="[^"]*"/gi, '')
            .replace(/\son\w+='[^']*'/gi, '')
        : null;

    const headerRow = (label: string, content: React.ReactNode) => content ? (
        <div style={{ display: 'flex', gap: '8px', fontSize: '13px', lineHeight: 1.6 }}>
            <span style={{ color: 'var(--text-muted)', width: '64px', flexShrink: 0 }}>{label}</span>
            <span style={{ color: '#ddd', wordBreak: 'break-word' }}>{content}</span>
        </div>
    ) : null;

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e2e' }}>
            <div style={{ flexShrink: 0, padding: compact ? '12px' : '16px 24px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#252533' }}>
                <h2 style={{ margin: '0 0 10px', fontSize: compact ? '15px' : '18px', color: '#fff', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Mail size={compact ? 15 : 18} style={{ flexShrink: 0 }} />
                    {msg.subject || t('preview.email.noSubject', '(件名なし)')}
                </h2>
                {headerRow(t('preview.email.from', '差出人'), msg.from)}
                {headerRow(t('preview.email.to', '宛先'), msg.to)}
                {headerRow(t('preview.email.cc', 'CC'), msg.cc)}
                {headerRow(t('preview.email.date', '日時'), msg.date ? new Date(msg.date).toLocaleString() : null)}
                {msg.attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '10px' }}>
                        {msg.attachments.map((attachment, index) => (
                            <a
                                key={index}
                                href={attachment.url || undefined}
                                download={attachment.name}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '16px', padding: '4px 12px', color: '#ddd', fontSize: '12px', textDecoration: 'none', opacity: attachment.url ? 1 : 0.5 }}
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
                    <pre style={{ margin: 0, height: '100%', overflowY: 'auto', padding: '24px', whiteSpace: 'pre-wrap', color: '#ddd', fontSize: '14px', lineHeight: 1.6, fontFamily: 'inherit', boxSizing: 'border-box' }}>
                        {msg.bodyText || t('preview.email.emptyBody', '(本文なし)')}
                    </pre>
                )}
            </div>
        </div>
    );
};

export default MsgPreview;
