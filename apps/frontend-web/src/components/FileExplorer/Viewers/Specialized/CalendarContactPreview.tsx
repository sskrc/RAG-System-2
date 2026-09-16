import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Calendar, Clock, Mail, MapPin, Phone, User } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

// Viewer for iCalendar (.ics) events and vCard (.vcf / .vcard) contacts.

interface CalendarContactPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface CalendarEvent {
    summary: string;
    start: Date | null;
    end: Date | null;
    allDay: boolean;
    location: string | null;
    description: string | null;
    organizer: string | null;
    recurring: boolean;
}

interface ContactCard {
    fullName: string;
    org: string | null;
    title: string | null;
    phones: string[];
    emails: string[];
    addresses: string[];
    urls: string[];
    birthday: string | null;
    note: string | null;
}

const parseIcs = async (text: string): Promise<CalendarEvent[]> => {
    const ICAL = (await import('ical.js')).default;
    const jcal = ICAL.parse(text);
    const component = new ICAL.Component(jcal);
    const events: CalendarEvent[] = [];

    for (const vevent of component.getAllSubcomponents('vevent')) {
        try {
            const event = new ICAL.Event(vevent);
            const start = event.startDate ? event.startDate.toJSDate() : null;
            const end = event.endDate ? event.endDate.toJSDate() : null;
            events.push({
                summary: event.summary || '(no title)',
                start,
                end,
                allDay: Boolean(event.startDate?.isDate),
                location: event.location || null,
                description: event.description || null,
                organizer: event.organizer ? String(event.organizer).replace(/^mailto:/i, '') : null,
                recurring: event.isRecurring(),
            });
        } catch {
            // Skip broken events
        }
    }

    events.sort((a, b) => (a.start?.getTime() || 0) - (b.start?.getTime() || 0));
    return events;
};

// Minimal vCard parser (3.0 / 4.0): unfold lines, collect common fields
const parseVcf = (text: string): ContactCard[] => {
    const unfolded = text.replace(/\r/g, '').replace(/\n[ \t]/g, '');
    const cards: ContactCard[] = [];
    let current: ContactCard | null = null;

    for (const line of unfolded.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (/^BEGIN:VCARD$/i.test(trimmed)) {
            current = { fullName: '', org: null, title: null, phones: [], emails: [], addresses: [], urls: [], birthday: null, note: null };
            continue;
        }
        if (/^END:VCARD$/i.test(trimmed)) {
            if (current) cards.push(current);
            current = null;
            continue;
        }
        if (!current) continue;

        const colonIndex = trimmed.indexOf(':');
        if (colonIndex === -1) continue;
        const key = trimmed.slice(0, colonIndex).split(';')[0].toUpperCase().replace(/^ITEM\d+\./i, '');
        const value = trimmed.slice(colonIndex + 1)
            .replace(/\\n/gi, '\n')
            .replace(/\\,/g, ',')
            .replace(/\\;/g, ';');

        switch (key) {
            case 'FN': current.fullName = value; break;
            case 'N': if (!current.fullName) current.fullName = value.split(';').filter(Boolean).reverse().join(' '); break;
            case 'ORG': current.org = value.split(';').filter(Boolean).join(' / '); break;
            case 'TITLE': current.title = value; break;
            case 'TEL': if (value) current.phones.push(value); break;
            case 'EMAIL': if (value) current.emails.push(value); break;
            case 'ADR': {
                const address = value.split(';').filter(Boolean).join(', ');
                if (address) current.addresses.push(address);
                break;
            }
            case 'URL': if (value) current.urls.push(value); break;
            case 'BDAY': current.birthday = value; break;
            case 'NOTE': current.note = value; break;
            default: break;
        }
    }

    return cards;
};

const CalendarContactPreview: React.FC<CalendarContactPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [events, setEvents] = useState<CalendarEvent[] | null>(null);
    const [contacts, setContacts] = useState<ContactCard[] | null>(null);

    const isCalendar = filename.toLowerCase().endsWith('.ics');

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setEvents(null);
        setContacts(null);

        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const text = (await res.text()).replace(/^\uFEFF/, '');
                if (cancelled) return;

                if (isCalendar) {
                    setEvents(await parseIcs(text));
                } else {
                    setContacts(parseVcf(text));
                }
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, isCalendar]);

    const eventDateLabel = useMemo(() => (event: CalendarEvent) => {
        if (!event.start) return '--';
        const dateOptions: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' };
        const timeOptions: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
        const startDate = event.start.toLocaleDateString(undefined, dateOptions);
        if (event.allDay) return startDate;
        const startTime = event.start.toLocaleTimeString(undefined, timeOptions);
        const endTime = event.end ? event.end.toLocaleTimeString(undefined, timeOptions) : null;
        const sameDay = event.end && event.start.toDateString() === event.end.toDateString();
        if (endTime && sameDay) return `${startDate} ${startTime} - ${endTime}`;
        if (event.end) return `${startDate} ${startTime} → ${event.end.toLocaleDateString(undefined, dateOptions)} ${endTime}`;
        return `${startDate} ${startTime}`;
    }, []);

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

    if (isCalendar) {
        return (
            /* An .ics listing is chrome all the way down: a table the app draws
               about the file, with none of the file's own pixels anywhere in it,
               so every colour below comes from the semantic tokens. `.vw-ground`
               supplies the canvas and the base ink this element used to write
               inline, and `.vw-scroll` the scrollbar skin - it cannot be
               `.vw-shell`, which hides the overflow this element scrolls on. */
            <div className="vw-ground vw-scroll" style={{ height: '100%', overflowY: 'auto' }}>
                <div style={{ maxWidth: '820px', margin: '0 auto', padding: compact ? 'var(--space-5)' : 'var(--space-8)' }}>
                    {/* No colour of its own any more: the #fff here only read as
                        emphasis against the #ddd the root used to set, and
                        --text-primary is already the brightest ink either theme
                        has. The semibold filename still carries the heading. */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginBottom: 'var(--space-6)' }}>
                        <Calendar size={18} />
                        <span style={{ fontWeight: 'var(--weight-semibold)' }}>{filename}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>
                            {t('preview.calendar.eventCount', '{{count}} 件の予定', { count: events?.length || 0 })}
                        </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                        {(events || []).map((event, index) => (
                            /* `.vw-card` is the shared bordered group on the
                               viewer ground, and it keeps the event raised above
                               the canvas in both themes the way the 4% white wash
                               did in dark. The accent stripe stays inline: it is
                               this viewer's own mark for "an event", and the
                               vocabulary has no modifier for a leading rule. */
                            <div key={index} className="vw-card" style={{ borderLeft: '3px solid var(--accent-primary)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontWeight: 'var(--weight-semibold)' }}>
                                    {event.summary}
                                    {event.recurring && (
                                        <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-normal)', color: 'var(--accent-primary)', border: '1px solid var(--accent-primary)', borderRadius: 'var(--radius-2)', padding: '0 var(--space-4)' }}>
                                            {t('preview.calendar.recurring', '繰り返し')}
                                        </span>
                                    )}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--text-3)', marginTop: 'var(--space-3)' }}>
                                    <Clock size={13} />
                                    {eventDateLabel(event)}
                                </div>
                                {event.location && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--text-3)', marginTop: 'var(--space-2)' }}>
                                        <MapPin size={13} />
                                        {event.location}
                                    </div>
                                )}
                                {event.organizer && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-muted)', fontSize: 'var(--text-3)', marginTop: 'var(--space-2)' }}>
                                        <User size={13} />
                                        {event.organizer}
                                    </div>
                                )}
                                {event.description && (
                                    <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-3)', marginTop: 'var(--space-4)', whiteSpace: 'pre-wrap', lineHeight: 'var(--leading-normal)' }}>
                                        {event.description}
                                    </div>
                                )}
                            </div>
                        ))}
                        {(events || []).length === 0 && (
                            <StatusPane tone="info" padded>
                                {t('preview.calendar.noEvents', '予定が見つかりませんでした')}
                            </StatusPane>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    return (
        /* Same reading as the calendar branch above - chrome throughout, and the
           root is its own scroll container - so the same two classes. */
        <div className="vw-ground vw-scroll" style={{ height: '100%', overflowY: 'auto' }}>
            <div style={{ maxWidth: '820px', margin: '0 auto', padding: compact ? 'var(--space-5)' : 'var(--space-8)', display: 'grid', gridTemplateColumns: compact ? '1fr' : 'repeat(auto-fill, minmax(320px, 1fr))', gap: 'var(--space-5)' }}>
                {(contacts || []).map((contact, index) => (
                    <div key={index} className="vw-card">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', marginBottom: 'var(--space-5)' }}>
                            {/* The disc is decoration, not status and not the
                                file's own colour: it is the app's identity mark
                                for a contact that carries no photo, so it takes
                                the same accent gradient the details sidebar puts
                                under a file with no thumbnail and follows the
                                theme with it. The glyph is --on-solid rather than
                                inherited currentColor because what is behind it
                                is a solid fill in both themes; inheriting would
                                turn it near-black on indigo in the light theme. */}
                            <div style={{ width: '44px', height: '44px', borderRadius: '50%', background: 'linear-gradient(135deg, var(--accent-primary), var(--accent-secondary))', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                <User size={20} color="var(--on-solid)" />
                            </div>
                            <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 'var(--weight-semibold)' }}>{contact.fullName || t('preview.vcard.noName', '(名前なし)')}</div>
                                {(contact.title || contact.org) && (
                                    <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)' }}>
                                        {[contact.title, contact.org].filter(Boolean).join(' · ')}
                                    </div>
                                )}
                            </div>
                        </div>
                        {/* Deliberately not `.vw-kv`: the leading cell of each of
                            these rows is an icon rather than a label, and the
                            address row aligns to its first line instead of
                            centring, which a shared two-column grid would
                            flatten. The rows were already token-clean. */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', fontSize: 'var(--text-3)' }}>
                            {contact.phones.map((phone, i) => (
                                <div key={`tel-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                    <Phone size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                    <a href={`tel:${phone}`} style={{ color: 'var(--accent-primary)', textDecoration: 'none' }}>{phone}</a>
                                </div>
                            ))}
                            {contact.emails.map((email, i) => (
                                <div key={`mail-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                    <Mail size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                    <a href={`mailto:${email}`} style={{ color: 'var(--accent-primary)', textDecoration: 'none', wordBreak: 'break-all' }}>{email}</a>
                                </div>
                            ))}
                            {contact.addresses.map((address, i) => (
                                <div key={`adr-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-4)' }}>
                                    <MapPin size={13} style={{ color: 'var(--text-muted)', flexShrink: 0, marginTop: 'var(--space-1)' }} />
                                    <span>{address}</span>
                                </div>
                            ))}
                            {contact.birthday && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                    <Calendar size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                    <span>{contact.birthday}</span>
                                </div>
                            )}
                            {contact.note && (
                                <div style={{ color: 'var(--text-secondary)', marginTop: 'var(--space-3)', whiteSpace: 'pre-wrap', lineHeight: 'var(--leading-normal)' }}>{contact.note}</div>
                            )}
                        </div>
                    </div>
                ))}
                {(contacts || []).length === 0 && (
                    /* The wrapper is here only to span the grid: <StatusPane>
                       takes a className but not a style, and `grid-column` is the
                       one thing this call site needs that no class carries. */
                    <div style={{ gridColumn: '1 / -1' }}>
                        <StatusPane tone="info" padded>
                            {t('preview.vcard.noContacts', '連絡先が見つかりませんでした')}
                        </StatusPane>
                    </div>
                )}
            </div>
        </div>
    );
};

export default CalendarContactPreview;
