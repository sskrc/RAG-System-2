import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Calendar, Clock, Loader2, Mail, MapPin, Phone, User } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';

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
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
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

    if (isCalendar) {
        return (
            <div style={{ height: '100%', overflowY: 'auto', background: '#1e1e2e', color: '#ddd' }}>
                <div style={{ maxWidth: '820px', margin: '0 auto', padding: compact ? '12px' : '24px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', color: '#fff' }}>
                        <Calendar size={18} />
                        <span style={{ fontWeight: 600 }}>{filename}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
                            {t('preview.calendar.eventCount', '{{count}} 件の予定', { count: events?.length || 0 })}
                        </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {(events || []).map((event, index) => (
                            <div key={index} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: '10px', padding: '14px 16px', borderLeft: '3px solid var(--accent-primary)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#fff', fontWeight: 600 }}>
                                    {event.summary}
                                    {event.recurring && (
                                        <span style={{ fontSize: '11px', fontWeight: 400, color: 'var(--accent-primary)', border: '1px solid var(--accent-primary)', borderRadius: '10px', padding: '0 8px' }}>
                                            {t('preview.calendar.recurring', '繰り返し')}
                                        </span>
                                    )}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '13px', marginTop: '6px' }}>
                                    <Clock size={13} />
                                    {eventDateLabel(event)}
                                </div>
                                {event.location && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '13px', marginTop: '4px' }}>
                                        <MapPin size={13} />
                                        {event.location}
                                    </div>
                                )}
                                {event.organizer && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)', fontSize: '13px', marginTop: '4px' }}>
                                        <User size={13} />
                                        {event.organizer}
                                    </div>
                                )}
                                {event.description && (
                                    <div style={{ color: '#bbb', fontSize: '13px', marginTop: '8px', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
                                        {event.description}
                                    </div>
                                )}
                            </div>
                        ))}
                        {(events || []).length === 0 && (
                            <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                                {t('preview.calendar.noEvents', '予定が見つかりませんでした')}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div style={{ height: '100%', overflowY: 'auto', background: '#1e1e2e', color: '#ddd' }}>
            <div style={{ maxWidth: '820px', margin: '0 auto', padding: compact ? '12px' : '24px', display: 'grid', gridTemplateColumns: compact ? '1fr' : 'repeat(auto-fill, minmax(320px, 1fr))', gap: '12px' }}>
                {(contacts || []).map((contact, index) => (
                    <div key={index} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: '12px', padding: '18px', border: '1px solid rgba(255,255,255,0.08)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' }}>
                            <div style={{ width: '44px', height: '44px', borderRadius: '50%', background: 'linear-gradient(135deg, #3b82f6, #8b5cf6)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                <User size={20} color="#fff" />
                            </div>
                            <div style={{ minWidth: 0 }}>
                                <div style={{ color: '#fff', fontWeight: 600 }}>{contact.fullName || t('preview.vcard.noName', '(名前なし)')}</div>
                                {(contact.title || contact.org) && (
                                    <div style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
                                        {[contact.title, contact.org].filter(Boolean).join(' · ')}
                                    </div>
                                )}
                            </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                            {contact.phones.map((phone, i) => (
                                <div key={`tel-${i}`} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <Phone size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                    <a href={`tel:${phone}`} style={{ color: 'var(--accent-primary)', textDecoration: 'none' }}>{phone}</a>
                                </div>
                            ))}
                            {contact.emails.map((email, i) => (
                                <div key={`mail-${i}`} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <Mail size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                    <a href={`mailto:${email}`} style={{ color: 'var(--accent-primary)', textDecoration: 'none', wordBreak: 'break-all' }}>{email}</a>
                                </div>
                            ))}
                            {contact.addresses.map((address, i) => (
                                <div key={`adr-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                                    <MapPin size={13} style={{ color: 'var(--text-muted)', flexShrink: 0, marginTop: '3px' }} />
                                    <span>{address}</span>
                                </div>
                            ))}
                            {contact.birthday && (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <Calendar size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                    <span>{contact.birthday}</span>
                                </div>
                            )}
                            {contact.note && (
                                <div style={{ color: '#aaa', marginTop: '6px', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{contact.note}</div>
                            )}
                        </div>
                    </div>
                ))}
                {(contacts || []).length === 0 && (
                    <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)', gridColumn: '1 / -1' }}>
                        {t('preview.vcard.noContacts', '連絡先が見つかりませんでした')}
                    </div>
                )}
            </div>
        </div>
    );
};

export default CalendarContactPreview;
