import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ChevronDown, ChevronRight } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';
import { arrayMax, arrayMin } from '../../../../utils/arrayExtent';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import styles from './HarPreview.module.css';

// Viewer for HTTP Archive (.har) captures: request table with a timing
// waterfall, expandable to headers per entry.

interface HarPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

interface HarHeader { name: string; value: string }

interface HarEntry {
    startedDateTime: string;
    time: number;
    request: { method: string; url: string; headers?: HarHeader[] };
    response: { status: number; statusText?: string; content?: { size?: number; mimeType?: string }; headers?: HarHeader[] };
}

// The HTTP status class is a STATUS the app is reporting about the capture,
// not a color the file carries, so it reads from the status tokens rather than
// the hand-picked red/amber/sky/green it used to. 3xx lands on --info because
// a redirect is informational rather than a success the user asked for.
const statusColor = (status: number): string => {
    if (status >= 500) return 'var(--danger)';
    if (status >= 400) return 'var(--warning)';
    if (status >= 300) return 'var(--info)';
    if (status >= 200) return 'var(--success)';
    return 'var(--text-muted)';
};

const shortUrl = (url: string): { path: string; host: string } => {
    try {
        const u = new URL(url);
        const path = u.pathname.split('/').pop() || u.pathname || '/';
        return { path: path + (u.search ? u.search.slice(0, 40) : ''), host: u.host };
    } catch {
        return { path: url.slice(0, 80), host: '' };
    }
};

const mimeBadge = (mime?: string): string => {
    if (!mime) return 'other';
    if (mime.includes('json')) return 'json';
    if (mime.includes('html')) return 'html';
    if (mime.includes('javascript')) return 'js';
    if (mime.includes('css')) return 'css';
    if (mime.startsWith('image/')) return 'img';
    if (mime.startsWith('font/') || mime.includes('font')) return 'font';
    if (mime.startsWith('video/') || mime.startsWith('audio/')) return 'media';
    return mime.split(';')[0].split('/').pop() || 'other';
};

const HarPreview: React.FC<HarPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [entries, setEntries] = useState<HarEntry[]>([]);
    const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setEntries([]);
        setExpandedIndex(null);

        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const har = await res.json();
                if (cancelled) return;
                const list = har?.log?.entries;
                if (!Array.isArray(list)) throw new Error(t('preview.har.invalid'));
                setEntries(list);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, t]);

    const timeline = useMemo(() => {
        if (entries.length === 0) return null;
        const starts = entries.map(e => new Date(e.startedDateTime).getTime());
        const begin = arrayMin(starts);
        const end = arrayMax(entries, (e, i) => starts[i] + Math.max(0, e.time || 0));
        const span = Math.max(1, end - begin);
        return { begin, span, starts };
    }, [entries]);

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

    // The header list is the capture speaking, so it takes the syntax roles
    // rather than the chrome text colors: the name is the key of a key/value
    // pair (`.vw-syn-key`, the old #9cdcfe) and the value is the plain ink
    // `.vw-code` already supplies. The grid geometry stays inline because the
    // 140px minimum on the name column is not something `.vw-kv` expresses.
    const headerBlock = (title: string, headers?: HarHeader[]) => headers && headers.length > 0 ? (
        <div className={styles.headerBlock}>
            <div className={styles.headerBlockTitle}>{title}</div>
            <div className={`vw-code ${styles.headerGrid}`}>
                {headers.map((header, i) => (
                    <React.Fragment key={i}>
                        <span className={`vw-syn-key ${styles.headerName}`}>{header.name}</span>
                        <span className={styles.headerValue}>{header.value}</span>
                    </React.Fragment>
                ))}
            </div>
        </div>
    ) : null;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Activity size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.har.requestCount', { count: entries.length })}
                </span>
            </div>
            <div className={`vw-scroll ${styles.tableScroll}`}>
                {/* `.vw-table` is the shared grid for exactly this kind of
                    capture: it owns the sticky head, the cell rules and the
                    zebra, so the head row no longer sticks itself. */}
                <table className="vw-table">
                    <thead>
                        <tr>
                            {[
                                t('preview.har.name'),
                                t('preview.har.method'),
                                t('preview.har.status'),
                                t('preview.har.type'),
                                t('preview.har.size'),
                                t('preview.har.time'),
                                t('preview.har.waterfall'),
                            ].map((label, i) => (
                                <th key={i}>{label}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {entries.map((entry, index) => {
                            const { path, host } = shortUrl(entry.request.url);
                            const size = entry.response?.content?.size ?? 0;
                            const expanded = expandedIndex === index;
                            const left = timeline ? ((timeline.starts[index] - timeline.begin) / timeline.span) * 100 : 0;
                            const width = timeline ? Math.max(0.5, (Math.max(0, entry.time || 0) / timeline.span) * 100) : 0;
                            return (
                                <React.Fragment key={index}>
                                    <tr
                                        onClick={() => setExpandedIndex(expanded ? null : index)}
                                        className={`ui-state-row${expanded ? ' is-inert' : ''} ${styles.entryRow}`}
                                        style={{
                                            // A custom property, not `background`: an inline fill
                                            // would outrank the class's own :hover. The expanded
                                            // row rests one step below the hover tint so the two
                                            // stay distinguishable.
                                            //
                                            // `.vw-table`'s zebra is the more specific selector,
                                            // so on an even row the stripe shows instead of this
                                            // resting fill. The expansion is still legible - the
                                            // chevron turns and the detail row opens underneath -
                                            // so it is left to the shared layer rather than
                                            // fought with a local override.
                                            '--row-base': expanded ? 'var(--surface-hover)' : 'transparent',
                                        }}
                                    >
                                        <td className={styles.nameCell}>
                                            <div className={styles.pathLine}>
                                                {expanded ? <ChevronDown size={12} className={styles.chevron} /> : <ChevronRight size={12} className={styles.chevron} />}
                                                <span className="ui-text-ellipsis" title={entry.request.url}>{path}</span>
                                            </div>
                                            {host && <div className={`ui-text-ellipsis ${styles.hostLine}`}>{host}</div>}
                                        </td>
                                        <td className={styles.methodCell}>{entry.request.method}</td>
                                        <td className={styles.statusCell} style={{ color: statusColor(entry.response.status) }}>
                                            {entry.response.status || '—'}
                                        </td>
                                        <td className={styles.typeCell}>{mimeBadge(entry.response?.content?.mimeType)}</td>
                                        <td className={styles.sizeCell}>{size > 0 ? formatSize(size) : '—'}</td>
                                        <td className={styles.timeCell}>{Math.round(entry.time || 0)} ms</td>
                                        <td className={styles.waterfallCell}>
                                            <div className={styles.waterfallTrack}>
                                                <div className={styles.waterfallBar} style={{ left: `${left}%`, width: `${width}%`, background: statusColor(entry.response.status) }} />
                                            </div>
                                        </td>
                                    </tr>
                                    {expanded && (
                                        <tr>
                                            {/* The detail well is sunken rather than lifted: it is
                                                a block opened inside the table, which is what
                                                --bg-inset names in either theme. */}
                                            <td colSpan={7} className={styles.detailCell}>
                                                <div className={`vw-code ${styles.detailUrl}`}>
                                                    {entry.request.url}
                                                </div>
                                                {headerBlock(t('preview.har.requestHeaders'), entry.request.headers)}
                                                {headerBlock(t('preview.har.responseHeaders'), entry.response.headers)}
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            );
                        })}
                        {entries.length === 0 && (
                            <tr>
                                {/* `filled={false}`: the pane sits inside a table that is
                                    already on the viewer canvas, so it has nothing to cover. */}
                                <td colSpan={7}>
                                    <StatusPane tone="info" filled={false} padded>
                                        {t('preview.har.empty')}
                                    </StatusPane>
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

export default HarPreview;
