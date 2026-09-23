import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiClient } from '../../lib/api';
import { RefreshCw, Clock, User, Menu } from 'lucide-react';
import { motion } from 'framer-motion';
import OverlayScrollbar from '../common/OverlayScrollbar';

interface AuditEntry {
    id: number;
    timestamp: string | number;
    uid: number;
    gid: number;
    action: string;
    path: string;
    status: number;
    detail: string | null;
}

const KNOWN_ACTIONS = new Set(['UPLOAD', 'LOOKUP', 'DELETE', 'START', 'ERROR', 'STOP']);

/* One string for the header and the rows: they have to agree, and they did not
   once the action column was widened on only one of them. The action track was
   100px, which UPSERT_DONE and PATH_RESOLVE overran - a grid item does not clip
   on its own, so the chip printed straight over the path beside it. The track
   is wider now AND the chip ellipsizes, because the next action name added to
   the backend will overrun any width chosen here. */
const LOG_COLUMNS = '120px 80px 110px 136px 1fr 100px';

const parseServiceAction = (log: AuditEntry): { service: string; action: string } => {
    const serviceInDetail = log.detail?.match(/(?:^|;\s*)service=([^;]+)/)?.[1]?.trim();
    const actionUpper = (log.action || '').toUpperCase().trim();
    if (serviceInDetail) {
        return {
            service: serviceInDetail,
            action: KNOWN_ACTIONS.has(actionUpper) ? actionUpper : actionUpper || 'LOOKUP',
        };
    }

    return {
        service: 'FS',
        action: KNOWN_ACTIONS.has(actionUpper) ? actionUpper : actionUpper || 'LOOKUP',
    };
};

const LogViewer: React.FC<{ onMenuClick?: () => void }> = ({ onMenuClick }) => {
    const { t } = useTranslation();
    const [logs, setLogs] = useState<AuditEntry[]>([]);
    const [loading, setLoading] = useState(true);
    const lastIdRef = useRef<number | null>(null);
    const logScrollRef = useRef<HTMLDivElement | null>(null);


    const fetchLogs = async (isInitial = false) => {
        if (!isInitial && loading) return;
        setLoading(true);
        try {
            const sinceId = lastIdRef.current;
            const url = sinceId
                ? api.fs(`logs?limit=100&since_id=${sinceId}`)
                : api.fs('logs?limit=50');

            const resp = await apiClient.get<AuditEntry[]>(url);
            const newLogs = resp.data;

            if (newLogs.length > 0) {
                // Determine the highest ID among new logs for subsequent fetches
                const maxId = Math.max(...newLogs.map(l => l.id));
                if (lastIdRef.current === null || maxId > lastIdRef.current) {
                    lastIdRef.current = maxId;
                }

                setLogs(prev => {
                    if (isInitial) return newLogs.slice(0, 200);
                    // Prepend new logs and de-duplicate by audit id to avoid unstable rendering
                    // when many events are inserted in a short time.
                    const seen = new Set<number>();
                    const merged: AuditEntry[] = [];
                    for (const item of [...newLogs, ...prev]) {
                        if (seen.has(item.id)) continue;
                        seen.add(item.id);
                        merged.push(item);
                        if (merged.length >= 200) break;
                    }
                    return merged;
                });
            }
        } catch (err) {
            console.error('Failed to fetch logs:', err);
        }
        setLoading(false);
    };

    // The mount effect below must run exactly once (it owns the SSE connection),
    // but fetchLogs is re-created on every render. An effect event lets the
    // one-shot effect call the latest closure without listing it as a dependency.
    const fetchInitialLogs = useEffectEvent(() => fetchLogs(true));

    useEffect(() => {
        let es: EventSource | null = null;
        let reconnectTimer: number | null = null;
        let stopped = false;

        const connect = () => {
            if (stopped) return;
            const sinceId = lastIdRef.current;
            const url = sinceId
                ? api.fs(`logs/events?since_id=${sinceId}`)
                : api.fs('logs/events');
            es = new EventSource(url, { withCredentials: true });

            es.onmessage = (ev) => {
                try {
                    const incoming = JSON.parse(ev.data) as AuditEntry[];
                    if (!Array.isArray(incoming) || incoming.length === 0) return;

                    const maxId = Math.max(...incoming.map(l => l.id));
                    if (lastIdRef.current === null || maxId > lastIdRef.current) {
                        lastIdRef.current = maxId;
                    }

                    setLogs(prev => {
                        const seen = new Set<number>();
                        const merged: AuditEntry[] = [];
                        for (const item of [...incoming, ...prev]) {
                            if (seen.has(item.id)) continue;
                            seen.add(item.id);
                            merged.push(item);
                            if (merged.length >= 200) break;
                        }
                        return merged;
                    });
                } catch (err) {
                    console.error('Failed to parse log SSE payload:', err);
                }
            };

            es.onerror = () => {
                es?.close();
                es = null;
                if (!stopped) {
                    reconnectTimer = window.setTimeout(connect, 1500);
                }
            };
        };

        fetchInitialLogs().finally(connect);

        return () => {
            stopped = true;
            if (reconnectTimer !== null) {
                window.clearTimeout(reconnectTimer);
            }
            es?.close();
        };
    }, []);

    const formatTime = (ts: any) => {
        // Handle { secs_since_epoch: n, nanos_since_epoch: n } or primitive number
        let d: Date;
        if (typeof ts === 'object' && ts !== null && 'secs_since_epoch' in ts) {
            d = new Date(ts.secs_since_epoch * 1000);
        } else if (typeof ts === 'number') {
            d = new Date(ts * 1000);
        } else {
            d = new Date(ts);
        }
        return d.toLocaleString();
    };

    return (
        <div className="animate-fade ui-stack-fill app-gutter" style={{ gap: 'var(--space-6)' }}>
            <header className="ui-toolbar">
                <div className="ui-toolbar-group">
                    {onMenuClick && (
                        <button
                            onClick={onMenuClick}
                            className="mobile-only-flex glass ui-drawer-button"
                        >
                            <Menu size={20} />
                        </button>
                    )}
                    <div>
                        <h2 style={{ fontSize: 'var(--text-title)', fontWeight: 'var(--weight-semibold)' }}>{t('logs.title')}</h2>
                        <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>{t('logs.subtitle')}</p>
                    </div>
                </div>
                <button
                    onClick={() => fetchLogs(false)}
                    className="ui-secondary-action"
                    style={{ padding: 'var(--space-4) var(--space-5)' }}
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    <span>{t('logs.refresh')}</span>
                </button>
            </header>

            <div className="glass ui-list-panel">
                <div className="ui-list-header" style={{
                    display: 'grid',
                    gridTemplateColumns: LOG_COLUMNS,
                    padding: 'var(--space-6) var(--space-8)',
                    borderBottom: '1px solid var(--border-color)',
                }}>
                    <div>{t('logs.columns.time')}</div>
                    <div>{t('logs.columns.uid')}</div>
                    <div>{t('logs.columns.service')}</div>
                    <div>{t('logs.columns.action')}</div>
                    <div>{t('logs.columns.path')}</div>
                    <div style={{ textAlign: 'right' }}>{t('logs.columns.status')}</div>
                </div>

                <div ref={logScrollRef} className="ui-list-scroll ui-oscroll" style={{ padding: 'var(--space-4)' }}>
                    {logs.map((log, i) => {
                        const parsed = parseServiceAction(log);
                        const action = parsed.action;
                        const service = parsed.service;
                        // One status role per action, so the chip follows the theme
                        // instead of staying a dark-theme green on a light row.
                        const tone =
                            action === 'ERROR' ? 'danger' :
                                action === 'DELETE' ? 'warning' :
                                    action === 'STOP' ? 'success' : 'info';
                        const actionBg = `var(--${tone}-soft)`;
                        const actionColor = `var(--${tone})`;
                        return (
                            <motion.div
                                key={log.id ?? `${String(log.timestamp)}-${log.uid}-${log.path}-${i}`}
                                initial={{ opacity: 0, x: -10 }}
                                animate={{ opacity: 1, x: 0 }}
                                className="ui-list-row ui-hover-soft"
                                style={{
                                    display: 'grid',
                                    gridTemplateColumns: LOG_COLUMNS,
                                    padding: 'var(--space-5) var(--space-6)',
                                }}
                            >
                                <div style={{ color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                    <Clock size={12} />
                                    {formatTime(log.timestamp)}
                                </div>
                                <div style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                    <User size={12} />
                                    {log.uid}
                                </div>
                                <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>
                                    {service}
                                </div>
                                <div style={{ minWidth: 0, display: 'flex' }}>
                                    <span className="ui-text-ellipsis" title={action} style={{
                                        padding: 'var(--space-1) var(--space-4)',
                                        borderRadius: 'var(--radius-1)',
                                        fontSize: 'var(--text-2)',
                                        fontWeight: 'var(--weight-semibold)',
                                        background: actionBg,
                                        color: actionColor
                                    }}>
                                        {action}
                                    </span>
                                </div>
                                <div className="ui-text-ellipsis" style={{ color: 'var(--text-primary)', fontFamily: 'monospace' }}>
                                    {log.path}
                                </div>
                                <div style={{ textAlign: 'right' }}>
                                    <span style={{
                                        fontSize: 'var(--text-2)',
                                        color: log.status === 0 ? 'var(--success)' : 'var(--danger)'
                                    }}>
                                        ● {log.status === 0 ? 'OK' : `ERR(${log.status})`}
                                    </span>
                                </div>
                            </motion.div>
                        );
                    })}
                </div>
            </div>
            <OverlayScrollbar targetRef={logScrollRef} />
        </div>
    );
};

export default LogViewer;
