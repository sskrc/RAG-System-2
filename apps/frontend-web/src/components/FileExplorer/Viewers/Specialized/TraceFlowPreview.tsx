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
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #333', display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px', background: '#1a1a1a' }}>
                <Activity size={16} style={{ color: '#60a5fa' }} /> {t('preview.specialized.traceFlowTitle')}
                <span style={{ opacity: 0.5, marginLeft: '8px' }}>{events.length} events</span>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '40px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0px' }}>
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
                                    borderRadius: '8px',
                                    padding: '12px 16px',
                                    boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '6px',
                                    position: 'relative',
                                    margin: '4px 0'
                                }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                        <span style={{ fontWeight: 600, color: '#f8fafc', fontSize: '13px' }}>{ev.name}</span>
                                        <span style={{ fontSize: '10px', opacity: 0.6, background: '#0004', padding: '2px 6px', borderRadius: '4px' }}>
                                            {ev.ph}
                                        </span>
                                    </div>

                                    <div style={{ display: 'flex', gap: '12px', fontSize: '11px', opacity: 0.7 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <Clock size={12} /> {ev.ts.toLocaleString()}µs
                                        </div>
                                        {ev.dur && (
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#93c5fd' }}>
                                                <ArrowRight size={12} /> {ev.dur.toLocaleString()}µs
                                            </div>
                                        )}
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <Box size={12} /> T:{ev.tid}
                                        </div>
                                    </div>

                                    {ev.args && Object.keys(ev.args).length > 0 && (
                                        <div style={{ marginTop: '4px', padding: '4px', background: '#0003', borderRadius: '4px', fontSize: '10px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {JSON.stringify(ev.args)}
                                        </div>
                                    )}
                                </div>
                            </React.Fragment>
                        );
                    })}

                    {events.length > 100 && (
                        <div style={{ padding: '20px', opacity: 0.5, fontSize: '12px' }}>
                            {t('preview.specialized.moreEvents', { count: events.length - 100 })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default TraceFlowPreview;
