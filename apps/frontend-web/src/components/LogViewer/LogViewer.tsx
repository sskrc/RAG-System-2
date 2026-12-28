import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, routes } from '../../lib/api';
import { RefreshCw, Clock, User } from 'lucide-react';
import { motion } from 'framer-motion';
import OverlayScrollbar from '../common/OverlayScrollbar';
import { useReconnectingEventSource } from '../../hooks/useReconnectingEventSource';
import styles from './LogViewer.module.css';
import PageHeader from '../common/PageHeader';
import { addNewer, addOlder, keepNewest, keptOnArrival, LIVE_ROWS, NO_ROWS, type LogRows } from './logRows';

/** One row of the audit log (the backend's `AuditEntry`). */
interface AuditEntry {
    id: number;
    /** serde's form of a SystemTime. */
    timestamp: { secs_since_epoch: number; nanos_since_epoch: number };
    /** Where it came in (web, share, webdav, wopi, editor, chat, conversion, upscale, mount) or the job (index). */
    source: string;
    action: string;
    /** Whose log the row is in: the rights it used. */
    authority_uid: number;
    /** Who did it; null for a share's visitor or a job. */
    actor_uid: number | null;
    actor_gid: number | null;
    ino: number | null;
    full_path: string;
    status: number;
    detail: string | null;
}

/* One string for the header and the rows: they have to agree, and they did not
   once the action column was widened on only one of them. The action track was
   100px, which UPSERT_DONE and PATH_RESOLVE overran - a grid item does not clip
   on its own, so the chip printed straight over the path beside it. The track
   is wider now AND the chip ellipsizes, because the next action name added to
   the backend will overrun any width chosen here. */
const LOG_COLUMNS = '152px 72px 104px 144px minmax(0, 1fr) 80px';

/** The most rows one message of the stream carries (`stream_logs`, api/logs.rs). */
const STREAM_BATCH = 200;

/** Within this of its top (px), the list is at its top. */
const AT_TOP = 8;

/** One status role per action, so the chip follows the theme instead of
    staying a dark-theme green on a light row. */
const actionTone = (action: string): 'danger' | 'warning' | 'success' | 'info' => {
    switch (action.toLowerCase()) {
        case 'error':
            return 'danger';
        case 'delete':
            return 'warning';
        case 'stop':
        case 'complete':
            return 'success';
        default:
            return 'info';
    }
};

const LogViewer: React.FC<{ onMenuClick?: () => void }> = ({ onMenuClick }) => {
    const { t } = useTranslation();
    const [held, setHeld] = useState<LogRows<AuditEntry>>(NO_ROWS);
    const [loading, setLoading] = useState(false);
    // The last read asked for failed: what is shown may be old, or nothing.
    const [readFailed, setReadFailed] = useState(false);
    const [stream, setStream] = useState<'connecting' | 'live' | 'broken'>('connecting');
    const lastIdRef = useRef<number | null>(null);
    // Rows asked for backwards stay when new ones arrive.
    const keepRef = useRef(LIVE_ROWS);
    const readingRef = useRef(false);
    const logScrollRef = useRef<HTMLDivElement | null>(null);

    const takeNewer = (rows: AuditEntry[], limit: number) => {
        if (rows.length === 0) return;
        lastIdRef.current = rows.reduce((high, row) => Math.max(high, row.id), lastIdRef.current ?? 0);
        const keep = keepRef.current;
        const atTop = (logScrollRef.current?.scrollTop ?? 0) <= AT_TOP;
        setHeld((prev) => addNewer(prev, rows, limit, keptOnArrival(prev.rows.length, rows.length, keep, atTop)));
    };

    /** Back at the top, what was kept for the reader below goes. */
    const cutBackAtTop = (list: HTMLElement) => {
        const keep = keepRef.current;
        if (list.scrollTop <= AT_TOP && held.rows.length > keep) setHeld((prev) => keepNewest(prev, keep));
    };

    /** One read at a time: a second press while one runs does nothing. */
    const read = async (query: { limit: number; since_id?: number; before_id?: number }, take: (rows: AuditEntry[]) => void) => {
        if (readingRef.current) return;
        readingRef.current = true;
        setLoading(true);
        try {
            const resp = await apiClient.get<AuditEntry[]>(apiUrl(routes.logs, { query }));
            take(resp.data);
            setReadFailed(false);
        } catch (err) {
            console.error('Failed to fetch logs:', err);
            setReadFailed(true);
        } finally {
            readingRef.current = false;
            setLoading(false);
        }
    };

    const fetchNewer = () => {
        const sinceId = lastIdRef.current;
        const limit = sinceId ? 100 : 50;
        return read(sinceId ? { limit, since_id: sinceId } : { limit }, (rows) => takeNewer(rows, limit));
    };

    const fetchOlder = (below: number) =>
        read({ limit: 100, before_id: below }, (rows) => {
            keepRef.current += rows.length;
            setHeld((prev) => addOlder(prev, below, rows, 100));
        });

    // The mount effect below must run exactly once, but fetchNewer is re-created
    // on every render. An effect event lets the one-shot effect call the latest
    // closure without listing it as a dependency.
    const fetchInitialLogs = useEffectEvent(fetchNewer);

    // The stream starts once the first page is in, so `since_id` picks up
    // exactly where it ends; a reconnect resumes from the newest entry seen.
    const [streamReady, setStreamReady] = useState(false);
    useEffect(() => {
        void fetchInitialLogs().finally(() => setStreamReady(true));
    }, []);

    useReconnectingEventSource({
        enabled: streamReady,
        url: () => {
            const sinceId = lastIdRef.current;
            return sinceId ? apiUrl(routes.logEvents, { query: { since_id: sinceId } }) : apiUrl(routes.logEvents);
        },
        onOpen: () => setStream('live'),
        onDisconnect: () => setStream('broken'),
        onMessage: (ev) => {
            try {
                const incoming = JSON.parse(ev.data) as AuditEntry[] | { error: string };
                if (!Array.isArray(incoming)) {
                    // The server could not read the log; it goes on trying.
                    console.error('The log stream reported an error:', incoming.error);
                    setStream('broken');
                    return;
                }
                setStream('live');
                takeNewer(incoming, STREAM_BATCH);
            } catch (err) {
                console.error('Failed to parse log SSE payload:', err);
            }
        },
    });

    const logs = held.rows;
    const oldest = logs[logs.length - 1]?.id;
    const formatTime = (ts: AuditEntry['timestamp']) => new Date(ts.secs_since_epoch * 1000).toLocaleString();

    return (
        <div className={`animate-fade ui-stack-fill app-gutter ${styles.logView}`}>
            <PageHeader
                title={t('logs.title')}
                description={t('logs.subtitle')}
                onMenuClick={onMenuClick}
                actions={(
                    <button
                        type="button"
                        onClick={() => void fetchNewer()}
                        disabled={loading}
                        className="ui-secondary-action"
                    >
                        <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
                        <span>{t('logs.refresh')}</span>
                    </button>
                )}
            />

            {(readFailed || stream === 'broken') && (
                <p className={styles.problem} role="status">
                    {readFailed ? t('logs.readFailed') : t('logs.reconnecting')}
                </p>
            )}

            <div className="glass ui-list-panel">
                <div className={`ui-list-header ${styles.columnHeader}`} style={{
                    gridTemplateColumns: LOG_COLUMNS,
                }}>
                    <div>{t('logs.columns.time')}</div>
                    <div>{t('logs.columns.uid')}</div>
                    <div>{t('logs.columns.service')}</div>
                    <div>{t('logs.columns.action')}</div>
                    <div>{t('logs.columns.path')}</div>
                    <div className={styles.statusHeading}>{t('logs.columns.status')}</div>
                </div>

                <div ref={logScrollRef} className="ui-list-scroll ui-oscroll" onScroll={(event) => cutBackAtTop(event.currentTarget)}>
                    {logs.map((log) => {
                        const tone = actionTone(log.action);
                        const actionBg = `var(--${tone}-soft)`;
                        const actionColor = `var(--${tone})`;
                        return (
                            <React.Fragment key={log.id}>
                            <motion.div
                                initial={{ opacity: 0, x: -10 }}
                                animate={{ opacity: 1, x: 0 }}
                                className={`ui-list-row ui-hover-soft ${styles.logRow}`}
                                style={{
                                    gridTemplateColumns: LOG_COLUMNS,
                                }}
                            >
                                <div className={styles.timeCell}>
                                    <Clock size={12} />
                                    {formatTime(log.timestamp)}
                                </div>
                                <div className={styles.uidCell} title={log.actor_uid === null ? undefined : String(log.actor_uid)}>
                                    <User size={12} />
                                    {log.authority_uid}
                                </div>
                                <div className={styles.serviceCell}>
                                    {log.source}
                                </div>
                                <div className={styles.actionCell}>
                                    <span className={`ui-text-ellipsis ${styles.actionChip}`} title={log.action} style={{
                                        background: actionBg,
                                        color: actionColor
                                    }}>
                                        {log.action.toUpperCase()}
                                    </span>
                                </div>
                                <div className={`ui-text-ellipsis ${styles.pathCell}`} title={log.detail ?? undefined}>
                                    {log.full_path}
                                </div>
                                <div className={styles.statusCell}>
                                    <span className={`${styles.statusIndicator} ${(log.status === 0) ? styles.statusIndicatorOk : styles.statusIndicatorError}`}>
                                        ● {log.status === 0 ? 'OK' : `ERR(${log.status})`}
                                    </span>
                                </div>
                            </motion.div>
                            {held.gaps.includes(log.id) && (
                                <button type="button" className={`ui-plain-button ${styles.moreRows}`} disabled={loading} onClick={() => void fetchOlder(log.id)}>
                                    {t('logs.gap')}
                                </button>
                            )}
                            </React.Fragment>
                        );
                    })}
                    {oldest !== undefined && (held.complete
                        ? <p className={styles.endOfLog}>{t('logs.noOlder')}</p>
                        : (
                            <button type="button" className={`ui-plain-button ${styles.moreRows}`} disabled={loading} onClick={() => void fetchOlder(oldest)}>
                                {t('logs.older')}
                            </button>
                        ))}
                    {oldest === undefined && !loading && streamReady && !readFailed && <p className={styles.endOfLog}>{t('logs.empty')}</p>}
                </div>
            </div>
            <OverlayScrollbar targetRef={logScrollRef} />
        </div>
    );
};

export default LogViewer;
