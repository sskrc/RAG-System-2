import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ArrowRight, Clock, Box } from 'lucide-react';
import styles from './TraceFlowPreview.module.css';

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
        <div className={`vw-shell ${styles.viewer}`}>
            <div className="vw-bar">
                <Activity size={16} className={styles.titleIcon} /> {t('preview.specialized.traceFlowTitle')}
                <span className={`vw-bar-note ${styles.eventCount}`}>{events.length} events</span>
            </div>

            <div className={`vw-scroll ${styles.flowScroll}`}>
                <div className={styles.flowColumn}>
                    {events.slice(0, 100).map((ev, i) => {
                        const isBegin = ev.ph === 'B' || ev.ph === 'X';
                        const isEnd = ev.ph === 'E';

                        return (
                            <React.Fragment key={i}>
                                {/* Connection Line. The connector is the viewer's own drawing of
                                    "and then", not anything the trace says, so it follows the
                                    theme: it fades from the ordinary rule colour into the strong
                                    one so the arrowhead still reads as the end of the line. */}
                                {i > 0 && (
                                    <div className={styles.connector}>
                                        <div className={styles.connectorArrow} />
                                    </div>
                                )}

                                {/* Event Node.
                                    The three fills and two frames below encode the event's PHASE
                                    (begin / complete, end, instant), so they are drawing data and
                                    stay literals: the phase is what the trace file says, not a
                                    status the app is reporting, and two people looking at the same
                                    trace in different themes should not see different spans.

                                    Because that ground is therefore fixed across themes, the ink on
                                    it has to be fixed too, which is what the `--on-media-*` family
                                    is: light-on-dark in every theme. `--text-primary` here would
                                    invert to near-black on a slate card the moment the app goes
                                    light - the exact bug that family exists to prevent. */}
                                <div className={styles.eventNode} style={{
                                    background: isBegin ? '#1e293b' : isEnd ? '#334155' : '#1e1b4b',
                                    border: `1px solid ${isBegin ? '#3b82f6' : '#475569'}`,
                                    borderRadius: 'var(--radius-2)'
                                }}>
                                    <div className={styles.eventHeader}>
                                        <span className={styles.eventName}>{ev.name}</span>
                                        <span className={styles.phaseBadge}>
                                            {ev.ph}
                                        </span>
                                    </div>

                                    <div className={styles.eventMeta}>
                                        <div className={styles.metaTimestamp}>
                                            <Clock size={12} /> {ev.ts.toLocaleString()}µs
                                        </div>
                                        {ev.dur && (
                                            <div className={styles.metaDuration}>
                                                <ArrowRight size={12} /> {ev.dur.toLocaleString()}µs
                                            </div>
                                        )}
                                        <div className={styles.metaThread}>
                                            <Box size={12} /> T:{ev.tid}
                                        </div>
                                    </div>

                                    {ev.args && Object.keys(ev.args).length > 0 && (
                                        <div className={styles.eventArgs}>
                                            {JSON.stringify(ev.args)}
                                        </div>
                                    )}
                                </div>
                            </React.Fragment>
                        );
                    })}

                    {events.length > 100 && (
                        <div className="vw-note">
                            {t('preview.specialized.moreEvents', { count: events.length - 100 })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default TraceFlowPreview;
