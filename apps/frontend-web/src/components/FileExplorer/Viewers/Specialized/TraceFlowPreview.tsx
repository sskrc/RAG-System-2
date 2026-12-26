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
    args?: Record<string, unknown>;
    dur?: number;
}

const TraceFlowPreview: React.FC<TraceFlowPreviewProps> = ({ value }) => {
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

                                {/* Event Node, tinted by its phase (TraceFlowPreview.module.css). */}
                                <div className={`${styles.eventNode} ${isBegin ? styles.eventNodeBegin : isEnd ? styles.eventNodeEnd : styles.eventNodeInstant}`}>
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
