import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ChevronDown, ChevronRight } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';
import { arrayMax, arrayMin } from '../../../../utils/arrayExtent';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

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
                if (!Array.isArray(list)) throw new Error(t('preview.har.invalid', 'HAR ログが見つかりませんでした'));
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
        <div style={{ marginTop: 'var(--space-4)' }}>
            <div style={{ color: 'var(--text-primary)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-2)' }}>{title}</div>
            <div className="vw-code" style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, auto) 1fr', gap: 'var(--space-1) var(--space-5)' }}>
                {headers.map((header, i) => (
                    <React.Fragment key={i}>
                        <span className="vw-syn-key" style={{ wordBreak: 'break-all' }}>{header.name}</span>
                        <span style={{ wordBreak: 'break-all' }}>{header.value}</span>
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
                    {t('preview.har.requestCount', '{{count}} リクエスト', { count: entries.length })}
                </span>
            </div>
            <div className="vw-scroll" style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
                {/* `.vw-table` is the shared grid for exactly this kind of
                    capture: it owns the sticky head, the cell rules and the
                    zebra, so the head row no longer sticks itself. */}
                <table className="vw-table">
                    <thead>
                        <tr>
                            {[
                                t('preview.har.name', '名前'),
                                t('preview.har.method', 'メソッド'),
                                t('preview.har.status', 'ステータス'),
                                t('preview.har.type', '種類'),
                                t('preview.har.size', 'サイズ'),
                                t('preview.har.time', '時間'),
                                t('preview.har.waterfall', 'ウォーターフォール'),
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
                                        className={`ui-state-row${expanded ? ' is-inert' : ''}`}
                                        style={{
                                            cursor: 'pointer',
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
                                        <td style={{ maxWidth: '340px' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                {expanded ? <ChevronDown size={12} style={{ flexShrink: 0 }} /> : <ChevronRight size={12} style={{ flexShrink: 0 }} />}
                                                <span className="ui-text-ellipsis" title={entry.request.url}>{path}</span>
                                            </div>
                                            {host && <div className="ui-text-ellipsis" style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', paddingLeft: 'var(--space-6)' }}>{host}</div>}
                                        </td>
                                        <td style={{ fontFamily: 'var(--font-mono)' }}>{entry.request.method}</td>
                                        <td style={{ color: statusColor(entry.response.status), fontFamily: 'var(--font-mono)' }}>
                                            {entry.response.status || '—'}
                                        </td>
                                        <td style={{ color: 'var(--text-muted)' }}>{mimeBadge(entry.response?.content?.mimeType)}</td>
                                        <td style={{ whiteSpace: 'nowrap' }}>{size > 0 ? formatSize(size) : '—'}</td>
                                        <td style={{ whiteSpace: 'nowrap' }}>{Math.round(entry.time || 0)} ms</td>
                                        <td style={{ minWidth: '160px' }}>
                                            <div style={{ position: 'relative', height: '8px', background: 'var(--border-hairline)', borderRadius: 'var(--radius-1)', overflow: 'hidden' }}>
                                                <div style={{ position: 'absolute', left: `${left}%`, width: `${width}%`, top: 0, bottom: 0, background: statusColor(entry.response.status), borderRadius: 'var(--radius-1)', opacity: 0.85 }} />
                                            </div>
                                        </td>
                                    </tr>
                                    {expanded && (
                                        <tr>
                                            {/* The detail well is sunken rather than lifted: it is
                                                a block opened inside the table, which is what
                                                --bg-inset names in either theme. */}
                                            <td colSpan={7} style={{ padding: 'var(--space-4) var(--space-8) var(--space-6)', background: 'var(--bg-inset)' }}>
                                                <div className="vw-code" style={{ wordBreak: 'break-all', marginBottom: 'var(--space-2)' }}>
                                                    {entry.request.url}
                                                </div>
                                                {headerBlock(t('preview.har.requestHeaders', 'リクエストヘッダー'), entry.request.headers)}
                                                {headerBlock(t('preview.har.responseHeaders', 'レスポンスヘッダー'), entry.response.headers)}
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
                                        {t('preview.har.empty', 'エントリがありません')}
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
