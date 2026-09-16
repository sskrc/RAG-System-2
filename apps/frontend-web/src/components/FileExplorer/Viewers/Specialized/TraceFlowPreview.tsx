import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ArrowRight, Clock, Box } from 'lucide-react';

interface TraceFlowPreviewProps {
    value: string;
    filename: string;
}

interface TraceEvent {
    name: string;
    cat?: string;
    ph: string; // Phase: B (begin), E (end), X (complete), i (instant), etc.
    ts: number;
    pid: number;
    tid: number;
    args?: any;
    dur?: number;
}

export const TraceFlowPreview: React.FC<TraceFlowPreviewProps> = ({ value }) => {
    const { t } = useTranslation();
    const events = useMemo(() => {
        try {
            const parsed = JSON.parse(value);
            const rawEvents = Array.isArray(parsed) ? parsed : (parsed.traceEvents || []);
            return (rawEvents as TraceEvent[]).sort((a, b) => a.ts - b.ts);
        } catch {
            // Fallback for line-based or malformed files
            return value.split('\n')
                .filter(l => l.trim() !== '')
                .map((line, i) => ({
                    name: line.trim().substring(0, 50),
                    ts: i,
                    ph: 'i',
                    pid: 0,
                    tid: 0
                } as TraceEvent));
        }
    }, [value]);

    return (
        <div style={{ width: '100%', height: '100%', background: '#0f0f0f', color: '#eee', display: 'flex', flexDirection: 'column', fontFamily: 'var(--font-mono)' }}>
            <div style={{ padding: 'var(--space-5) var(--space-6)', borderBottom: '1px solid #333', display: 'flex', gap: 'var(--space-4)', alignItems: 'center', fontSize: 'var(--text-3)', background: '#1a1a1a' }}>
                <Activity size={16} style={{ color: 'var(--info)' }} /> {t('preview.specialized.traceFlowTitle')}
                <span style={{ opacity: 0.5, marginLeft: 'var(--space-4)' }}>{events.length} events</span>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-10)' }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0' }}>
                    {events.slice(0, 100).map((ev, i) => {
                        const isBegin = ev.ph === 'B' || ev.ph === 'X';
                        const isEnd = ev.ph === 'E';

                        return (
                            <React.Fragment key={i}>
                                {/* Connection Line */}
                                {i > 0 && (
                                    <div style={{ width: '2px', height: '30px', background: 'linear-gradient(to bottom, #333, #666)', position: 'relative' }}>
                                        <div style={{ position: 'absolute', bottom: -4, left: -4, borderLeft: '5px solid transparent', borderRight: '5px solid transparent', borderTop: '8px solid #666' }} />
                                    </div>
                                )}

                                {/* Event Node */}
                                <div style={{
                                    minWidth: '280px',
                                    background: isBegin ? '#1e293b' : isEnd ? '#334155' : '#1e1b4b',
                                    border: `1px solid ${isBegin ? '#3b82f6' : '#475569'}`,
                                    borderRadius: 'var(--radius-2)',
                                    padding: 'var(--space-5) var(--space-6)',
                                    boxShadow: 'var(--shadow-sm)',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 'var(--space-3)',
                                    position: 'relative',
                                    margin: 'var(--space-2) 0'
                                }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                        <span style={{ fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', fontSize: 'var(--text-3)' }}>{ev.name}</span>
                                        <span style={{ fontSize: 'var(--text-1)', opacity: 0.6, background: '#0004', padding: 'var(--space-1) var(--space-3)', borderRadius: 'var(--radius-1)' }}>
                                            {ev.ph}
                                        </span>
                                    </div>

                                    <div style={{ display: 'flex', gap: 'var(--space-5)', fontSize: 'var(--text-2)', opacity: 0.7 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                            <Clock size={12} /> {ev.ts.toLocaleString()}µs
                                        </div>
                                        {ev.dur && (
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', color: '#93c5fd' }}>
                                                <ArrowRight size={12} /> {ev.dur.toLocaleString()}µs
                                            </div>
                                        )}
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                            <Box size={12} /> T:{ev.tid}
                                        </div>
                                    </div>

                                    {ev.args && Object.keys(ev.args).length > 0 && (
                                        <div style={{ marginTop: 'var(--space-2)', padding: 'var(--space-2)', background: '#0003', borderRadius: 'var(--radius-1)', fontSize: 'var(--text-1)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {JSON.stringify(ev.args)}
                                        </div>
                                    )}
                                </div>
                            </React.Fragment>
                        );
                    })}

                    {events.length > 100 && (
                        <div style={{ padding: 'var(--space-7)', opacity: 0.5, fontSize: 'var(--text-2)' }}>
                            {t('preview.specialized.moreEvents', { count: events.length - 100 })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default TraceFlowPreview;
