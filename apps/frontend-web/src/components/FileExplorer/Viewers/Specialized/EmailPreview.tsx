import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ChevronLeft, Loader2, Mail, Paperclip } from 'lucide-react';
import PostalMime, { type Email, type Attachment } from 'postal-mime';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';

// Email viewer for .eml (single message) and .mbox (mailbox) files.

interface EmailPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface MailboxItem {
    subject: string;
    from: string;
    date: string | null;
    raw: Uint8Array;
}

// Split an mbox stream on "From " separator lines (RFC 4155)
const splitMbox = (buffer: ArrayBuffer): Uint8Array[] => {
    const bytes = new Uint8Array(buffer);
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const text = decoder.decode(bytes);
    if (!text.startsWith('From ')) return [bytes];

    const messages: Uint8Array[] = [];
    const encoder = new TextEncoder();
    const parts = text.split(/\n(?=From )/);
    for (const part of parts) {
        const withoutSeparator = part.replace(/^From [^\n]*\n/, '');
        // Undo "From-stuffing" of body lines
        const unstuffed = withoutSeparator.replace(/^>+(From )/gm, match => match.slice(1));
        if (withoutSeparator.trim()) messages.push(encoder.encode(unstuffed));
    }
    return messages;
};

const addressToString = (value: Email['from'] | undefined): string => {
    if (!value) return '';
    const name = value.name?.trim();
    const address = 'address' in value ? value.address : undefined;
    if (name && address) return `${name} <${address}>`;
    return name || address || '';
};

const addressListToString = (value: Email['to']): string =>
    (value || []).map(v => addressToString(v as Email['from'])).filter(Boolean).join(', ');

const EmailPreview: React.FC<EmailPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [mailboxItems, setMailboxItems] = useState<MailboxItem[] | null>(null);
    const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
    const [email, setEmail] = useState<Email | null>(null);
    const [parsingMessage, setParsingMessage] = useState(false);
    const objectUrlsRef = useRef<string[]>([]);

    const isMbox = filename.toLowerCase().endsWith('.mbox');

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setEmail(null);
        setMailboxItems(null);
        setSelectedIndex(null);

        (async () => {
            try {
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const buffer = await res.arrayBuffer();
                if (cancelled) return;

                if (isMbox) {
                    const rawMessages = splitMbox(buffer);
                    const items: MailboxItem[] = [];
                    for (const raw of rawMessages) {
                        try {
                            const parsed = await new PostalMime().parse(raw);
                            items.push({
                                subject: parsed.subject || t('preview.email.noSubject', '(件名なし)'),
                                from: addressToString(parsed.from),
                                date: parsed.date || null,
                                raw,
                            });
                        } catch {
                            // Skip unparsable fragments
                        }
                    }
                    if (cancelled) return;
                    setMailboxItems(items);
                } else {
                    const parsed = await new PostalMime().parse(buffer);
                    if (cancelled) return;
                    setEmail(parsed);
                }
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, isMbox, t]);

    useEffect(() => () => {
        objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
        objectUrlsRef.current = [];
    }, []);

    const openMailboxMessage = async (index: number) => {
        const item = mailboxItems?.[index];
        if (!item) return;
        setSelectedIndex(index);
        setParsingMessage(true);
        try {
            const parsed = await new PostalMime().parse(item.raw);
            setEmail(parsed);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setParsingMessage(false);
        }
    };

    const attachmentUrl = (attachment: Attachment) => {
        const blob = new Blob([attachment.content as BlobPart], { type: attachment.mimeType || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        objectUrlsRef.current.push(url);
        return url;
    };

    const sanitizedHtml = useMemo(() => {
        if (!email?.html) return null;
        // Render inside a sandboxed iframe; strip scripts defensively as well
        return email.html
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/\son\w+="[^"]*"/gi, '')
            .replace(/\son\w+='[^']*'/gi, '');
    }, [email]);

    if (loading) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error}</span>
            </div>
        );
    }

    // Mailbox list view
    if (isMbox && (selectedIndex === null || !email)) {
        return (
            <div style={{ height: '100%', overflowY: 'auto', background: '#1e1e2e', color: '#ddd' }}>
                <div style={{ maxWidth: '900px', margin: '0 auto', padding: '20px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', color: '#fff' }}>
                        <Mail size={18} />
                        <span style={{ fontWeight: 600 }}>{filename}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
                            {t('preview.email.messageCount', '{{count}} 件のメッセージ', { count: mailboxItems?.length || 0 })}
                        </span>
                    </div>
                    <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.1)', overflow: 'hidden' }}>
                        {(mailboxItems || []).map((item, index) => (
                            <div
                                key={index}
                                onClick={() => void openMailboxMessage(index)}
                                style={{ padding: '12px 16px', borderTop: index > 0 ? '1px solid rgba(255,255,255,0.06)' : 'none', cursor: 'pointer' }}
                                onMouseEnter={e => { e.currentTarget.style.background = 'rgba(255,255,255,0.05)'; }}
                                onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                            >
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
                                    <span style={{ fontWeight: 600, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.subject}</span>
                                    {item.date && <span style={{ color: 'var(--text-muted)', fontSize: '12px', flexShrink: 0 }}>{new Date(item.date).toLocaleString()}</span>}
                                </div>
                                <div style={{ color: 'var(--text-muted)', fontSize: '13px', marginTop: '2px' }}>{item.from}</div>
                            </div>
                        ))}
                        {(mailboxItems || []).length === 0 && (
                            <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                                {t('preview.email.emptyMailbox', 'メッセージが見つかりませんでした')}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    if (parsingMessage || !email) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                <Loader2 size={24} className="animate-spin" />
            </div>
        );
    }

    const headerRow = (label: string, content: React.ReactNode) => content ? (
        <div style={{ display: 'flex', gap: '8px', fontSize: '13px', lineHeight: 1.6 }}>
            <span style={{ color: 'var(--text-muted)', width: '64px', flexShrink: 0 }}>{label}</span>
            <span style={{ color: '#ddd', wordBreak: 'break-word' }}>{content}</span>
        </div>
    ) : null;

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e2e' }}>
            <div style={{ flexShrink: 0, padding: compact ? '12px' : '16px 24px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#252533' }}>
                {isMbox && (
                    <button
                        onClick={() => { setSelectedIndex(null); setEmail(null); }}
                        style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', padding: 0, marginBottom: '8px', fontSize: '13px' }}
                    >
                        <ChevronLeft size={14} />
                        {t('preview.email.backToList', 'メッセージ一覧へ戻る')}
                    </button>
                )}
                <h2 style={{ margin: '0 0 10px', fontSize: compact ? '15px' : '18px', color: '#fff' }}>
                    {email.subject || t('preview.email.noSubject', '(件名なし)')}
                </h2>
                {headerRow(t('preview.email.from', '差出人'), addressToString(email.from))}
                {headerRow(t('preview.email.to', '宛先'), addressListToString(email.to))}
                {headerRow(t('preview.email.cc', 'CC'), addressListToString(email.cc))}
                {headerRow(t('preview.email.date', '日時'), email.date ? new Date(email.date).toLocaleString() : null)}
                {email.attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '10px' }}>
                        {email.attachments.map((attachment, index) => (
                            <a
                                key={index}
                                href={attachmentUrl(attachment)}
                                download={attachment.filename || `attachment-${index}`}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '16px', padding: '4px 12px', color: '#ddd', fontSize: '12px', textDecoration: 'none' }}
                            >
                                <Paperclip size={12} />
                                {attachment.filename || `attachment-${index}`}
                                <span style={{ color: 'var(--text-muted)' }}>({formatSize(typeof attachment.content === 'string' ? attachment.content.length : attachment.content.byteLength)})</span>
                            </a>
                        ))}
                    </div>
                )}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                {sanitizedHtml ? (
                    <iframe
                        title={email.subject || 'email'}
                        sandbox=""
                        srcDoc={sanitizedHtml}
                        style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
                    />
                ) : (
                    <pre style={{ margin: 0, height: '100%', overflowY: 'auto', padding: '24px', whiteSpace: 'pre-wrap', color: '#ddd', fontSize: '14px', lineHeight: 1.6, fontFamily: 'inherit', boxSizing: 'border-box' }}>
                        {email.text || t('preview.email.emptyBody', '(本文なし)')}
                    </pre>
                )}
            </div>
        </div>
    );
};

export default EmailPreview;
