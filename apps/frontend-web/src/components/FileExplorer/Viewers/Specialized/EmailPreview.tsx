import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, Mail, Paperclip } from 'lucide-react';
import PostalMime, { type Email } from 'postal-mime';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { buildMailSrcDoc } from '../../../../utils/mailSrcDoc';
import { OPAQUE_BLOB_TYPE } from '../../../../utils/blobType';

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
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const buffer = await res.arrayBuffer();
                if (cancelled) return;

                if (isMbox) {
                    const rawMessages = splitMbox(buffer);
                    const items: MailboxItem[] = [];
                    for (const raw of rawMessages) {
                        try {
                            const parsed = await new PostalMime().parse(raw);
                            items.push({
                                subject: parsed.subject || t('preview.email.noSubject'),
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

    // Blob URLs for the current message's attachments, made once and revoked
    // when the message changes or the view unmounts. Building them inline in
    // render (the old attachmentUrl) leaked a fresh URL on every paint.
    // Never the type the mail claims: an HTML or SVG part opened in a new tab
    // would be a page of the app (blobType.ts, security-review-2026-10-06.md SR-40).
    const attachmentUrls = useMemo(() => {
        return (email?.attachments ?? []).map((attachment) =>
            URL.createObjectURL(new Blob([attachment.content as BlobPart], { type: OPAQUE_BLOB_TYPE })),
        );
    }, [email]);
    useEffect(() => () => {
        attachmentUrls.forEach((url) => URL.revokeObjectURL(url));
    }, [attachmentUrls]);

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

    // A CSP meta blocks the body from loading tracking pixels, remote CSS and
    // fonts; scripts are already dead in the sandbox but stripped too.
    const sanitizedHtml = useMemo(
        () => (email?.html ? buildMailSrcDoc(email.html) : null),
        [email],
    );

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
        );
    }

    if (error) {
        return (
            <StatusPane tone="error">{error}</StatusPane>
        );
    }

    // Mailbox list view. It is an index the app draws ABOUT the file rather
    // than the file's own page, so all of it is chrome and follows the theme;
    // only a message body is paper. The root is both the ground and its own
    // scroll container, which is the case `.vw-ground` exists for — `.vw-shell`
    // would impose `overflow: hidden` on it and there would be nothing to
    // scroll.
    if (isMbox && (selectedIndex === null || !email)) {
        return (
            <div className="vw-ground vw-scroll" style={{ height: '100%', overflowY: 'auto' }}>
                <div style={{ maxWidth: '900px', margin: '0 auto', padding: 'var(--space-7)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginBottom: 'var(--space-6)' }}>
                        <Mail size={18} />
                        <span style={{ fontWeight: 'var(--weight-semibold)' }}>{filename}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>
                            {t('preview.email.messageCount', { count: mailboxItems?.length || 0 })}
                        </span>
                    </div>
                    {/* A bordered group on the viewer ground, i.e. `.vw-card`. Its
                        padding is taken back to zero because the message rows run
                        edge to edge: their separators and their hover fill have to
                        reach the card's own border, which a gutter would break. */}
                    <div className="vw-card" style={{ padding: 0, overflow: 'hidden' }}>
                        {(mailboxItems || []).map((item, index) => (
                            <div
                                className="ui-hover-soft"
                                key={index}
                                onClick={() => void openMailboxMessage(index)}
                                style={{ padding: 'var(--space-5) var(--space-6)', borderTop: index > 0 ? '1px solid var(--border-hairline)' : 'none', cursor: 'pointer' }}
                            >
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-5)' }}>
                                    <span className="ui-text-ellipsis" style={{ fontWeight: 'var(--weight-semibold)' }}>{item.subject}</span>
                                    {item.date && <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', flexShrink: 0 }}>{new Date(item.date).toLocaleString()}</span>}
                                </div>
                                <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', marginTop: 'var(--space-1)' }}>{item.from}</div>
                            </div>
                        ))}
                        {(mailboxItems || []).length === 0 && (
                            /* `filled={false}`: the pane sits inside the card above, and
                               `--viewer-canvas` would paint the card's own surface out. */
                            <StatusPane filled={false} padded>
                                {t('preview.email.emptyMailbox')}
                            </StatusPane>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    if (parsingMessage || !email) {
        return (
            <StatusPane tone="loading" />
        );
    }

    // From / To / CC / Date are the app reporting on the message, not the
    // message speaking, so they are chrome: the shared key/value grid, whose
    // cells carry the muted label and primary value colors themselves. A row
    // whose content is empty returns null and the grid simply has no row for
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
                stacked block (back link, subject, four header fields, the
                attachment row). It borrows the bar's own ground token so it
                still reads as lifted off the canvas in either theme. */}
            <div style={{ flexShrink: 0, padding: compact ? 'var(--space-5)' : 'var(--space-6) var(--space-8)', borderBottom: '1px solid var(--border-color)', background: 'var(--viewer-bar)' }}>
                {isMbox && (
                    <button
                        onClick={() => { setSelectedIndex(null); setEmail(null); }}
                        style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 'var(--space-2)', padding: 0, marginBottom: 'var(--space-4)', fontSize: 'var(--text-3)' }}
                    >
                        <ChevronLeft size={14} />
                        {t('preview.email.backToList')}
                    </button>
                )}
                <h2 style={{ margin: '0 0 var(--space-4)', fontSize: compact ? 'var(--text-4)' : 'var(--text-5)' }}>
                    {email.subject || t('preview.email.noSubject')}
                </h2>
                {/* `--kv-key` pins the label column to the 64px this viewer has
                    always used, so From / To / CC / Date line up under the
                    subject instead of shrinking to each label's own width. */}
                <div className="vw-kv" style={{ '--kv-key': '64px' }}>
                    {headerRow(t('preview.email.from'), addressToString(email.from))}
                    {headerRow(t('preview.email.to'), addressListToString(email.to))}
                    {headerRow(t('preview.email.cc'), addressListToString(email.cc))}
                    {headerRow(t('preview.email.date'), email.date ? new Date(email.date).toLocaleString() : null)}
                </div>
                {email.attachments.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)', marginTop: 'var(--space-4)' }}>
                        {email.attachments.map((attachment, index) => (
                            /* An attachment chip is a button in all but name, so it
                               wears the app's secondary action: that class owns the
                               resting fill, the border, the ink AND the hover these
                               chips never had. Only the pill's dimensions stay here,
                               because the action class is sized for a dialog footer
                               and these sit in a wrapping row under the headers. */
                            <a
                                key={index}
                                className="ui-secondary-action"
                                href={attachmentUrls[index]}
                                download={attachment.filename || `attachment-${index}`}
                                style={{ gap: 'var(--space-3)', borderRadius: 'var(--radius-4)', padding: 'var(--space-2) var(--space-5)', fontSize: 'var(--text-2)', textDecoration: 'none' }}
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
                        title={email.subject || 'email'}
                        sandbox=""
                        srcDoc={sanitizedHtml}
                    />
                ) : (
                    /* The plain-text alternative is NOT paper: there is no document
                       to preserve, only text we typeset ourselves, so it is chrome
                       and follows the theme. Pinning it light would leave a
                       text-only mail glaring white inside a dark app. */
                    <pre className="vw-scroll" style={{ margin: 0, height: '100%', overflowY: 'auto', padding: 'var(--space-8)', whiteSpace: 'pre-wrap', fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)', fontFamily: 'inherit', boxSizing: 'border-box' }}>
                        {email.text || t('preview.email.emptyBody')}
                    </pre>
                )}
            </div>
        </div>
    );
};

export default EmailPreview;
