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

    // From / To / CC / Date are the app reporting on the message rather than
    // the message speaking, so they are chrome: the shared key/value grid,
    // whose cells carry the muted label and primary value colors themselves.
    // A row with no content returns null and the grid simply has no row for
    // it, the way the flex rows this replaced did.
    const headerRow = (label: string, content: React.ReactNode) => content ? (
        <React.Fragment>
            <span className="vw-kv-key">{label}</span>
            <span className="vw-kv-value">{content}</span>
        </React.Fragment>
    ) : null;

    return (
        <div className="vw-shell">
            {/* Not `.vw-bar`: that is a single-line strip, and this header is a
                stacked block (subject, four header fields, the attachment row).
                It borrows the bar's own ground token so it still reads as lifted
                off the canvas in either theme. */}
            <div style={{ flexShrink: 0, padding: compact ? 'var(--space-5)' : 'var(--space-6) var(--space-8)', borderBottom: '1px solid var(--border-color)', background: 'var(--viewer-bar)' }}>
                <h2 style={{ margin: '0 0 var(--space-4)', fontSize: compact ? 'var(--text-4)' : 'var(--text-5)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                    <Mail size={compact ? 15 : 18} style={{ flexShrink: 0 }} />
                    {msg.subject || t('preview.email.noSubject', '(件名なし)')}
                </h2>
                {/* `--kv-key` pins the label column to the 64px this viewer has
                    always used, so From / To / CC / Date line up under the
                    subject instead of shrinking to each label's own width. */}
                <div className="vw-kv" style={{ '--kv-key': '64px' }}>
                    {headerRow(t('preview.email.from', '差出人'), msg.from)}
                    {headerRow(t('preview.email.to', '宛先'), msg.to)}
                    {headerRow(t('preview.email.cc', 'CC'), msg.cc)}
                    {headerRow(t('preview.email.date', '日時'), msg.date ? new Date(msg.date).toLocaleString() : null)}
                </div>
                {msg.attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)', marginTop: 'var(--space-4)' }}>
                        {msg.attachments.map((attachment, index) => (
                            /* An attachment chip is a button in all but name, so it
                               wears the app's secondary action: that class owns the
                               resting fill, the border, the ink AND the hover these
                               chips never had. Only the pill's dimensions and the
                               half-opacity for an attachment we could not extract
                               stay here — the action class is sized for a dialog
                               footer, and `:disabled` does not reach an <a>. */
                            <a
                                key={index}
                                className="ui-secondary-action"
                                href={attachment.url || undefined}
                                download={attachment.name}
                                style={{ gap: 'var(--space-3)', borderRadius: 'var(--radius-4)', padding: 'var(--space-2) var(--space-5)', fontSize: 'var(--text-2)', textDecoration: 'none', opacity: attachment.url ? 1 : 0.5 }}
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
                    /* An HTML mail body is somebody else's page: paper, so the
                       frame carries `data-theme="light"` rather than a hardcoded
                       white. That resolves `.vw-paper-frame`'s `--bg-elevated` to
                       the light theme's white, and — because `color-scheme`
                       propagates into an embedded document — also keeps the mail's
                       own unstyled text dark instead of letting the app's dark
                       scheme paint it white on white. */
                    <iframe
                        className="vw-paper-frame vw-paper-frame--fill"
                        data-theme="light"
                        title={msg.subject || 'message'}
                        sandbox=""
                        srcDoc={sanitizedHtml}
                    />
                ) : (
                    /* The plain-text alternative is NOT paper: there is no document
                       to preserve, only text we typeset ourselves, so it is chrome
                       and follows the theme. Pinning it light would leave a
                       text-only message glaring white inside a dark app. */
                    <pre className="vw-scroll" style={{ margin: 0, height: '100%', overflowY: 'auto', padding: 'var(--space-8)', whiteSpace: 'pre-wrap', fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)', fontFamily: 'inherit', boxSizing: 'border-box' }}>
                        {msg.bodyText || t('preview.email.emptyBody', '(本文なし)')}
                    </pre>
                )}
            </div>
        </div>
    );
};

export default MsgPreview;
