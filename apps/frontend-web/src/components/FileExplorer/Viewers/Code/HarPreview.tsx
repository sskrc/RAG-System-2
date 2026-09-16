import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ChevronDown, ChevronRight } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';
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

const statusColor = (status: number): string => {
    if (status >= 500) return '#ef4444';
    if (status >= 400) return '#f59e0b';
    if (status >= 300) return '#38bdf8';
    if (status >= 200) return '#4ade80';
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
        const begin = Math.min(...starts);
        const end = Math.max(...entries.map((e, i) => starts[i] + Math.max(0, e.time || 0)));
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

    const headerBlock = (title: string, headers?: HarHeader[]) => headers && headers.length > 0 ? (
        <div style={{ marginTop: 'var(--space-4)' }}>
            <div style={{ color: '#fff', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-2)' }}>{title}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, auto) 1fr', gap: 'var(--space-1) var(--space-5)', fontSize: 'var(--text-2)', fontFamily: 'var(--font-mono)' }}>
                {headers.map((header, i) => (
                    <React.Fragment key={i}>
                        <span style={{ color: '#9cdcfe', wordBreak: 'break-all' }}>{header.name}</span>
                        <span style={{ color: '#ccc', wordBreak: 'break-all' }}>{header.value}</span>
                    </React.Fragment>
                ))}
            </div>
        </div>
    ) : null;

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--viewer-canvas)', color: '#ddd' }}>
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 'var(--space-4)', padding: 'var(--space-4) var(--space-6)', borderBottom: '1px solid var(--border-color)', background: '#252533', color: '#fff' }}>
                <Activity size={16} />
                <span className="ui-text-ellipsis" style={{ fontWeight: 'var(--weight-semibold)' }}>{filename}</span>
                <span style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', flexShrink: 0 }}>
                    {t('preview.har.requestCount', '{{count}} リクエスト', { count: entries.length })}
                </span>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--text-2)' }}>
                    <thead>
                        <tr style={{ position: 'sticky', top: 0, background: '#252533', zIndex: 1 }}>
                            {[
                                t('preview.har.name', '名前'),
                                t('preview.har.method', 'メソッド'),
                                t('preview.har.status', 'ステータス'),
                                t('preview.har.type', '種類'),
                                t('preview.har.size', 'サイズ'),
                                t('preview.har.time', '時間'),
                                t('preview.har.waterfall', 'ウォーターフォール'),
                            ].map((label, i) => (
                                <th key={i} style={{ textAlign: 'left', padding: 'var(--space-4) var(--space-5)', color: 'var(--text-muted)', fontWeight: 'var(--weight-semibold)', borderBottom: '1px solid var(--border-color)', whiteSpace: 'nowrap' }}>
                                    {label}
                                </th>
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
                                            '--row-base': expanded ? 'rgba(255,255,255,0.05)' : 'transparent',
                                            '--row-hover': 'rgba(255,255,255,0.03)',
                                        }}
                                    >
                                        <td style={{ padding: 'var(--space-3) var(--space-5)', borderBottom: '1px solid var(--border-hairline)', maxWidth: '340px' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                {expanded ? <ChevronDown size={12} style={{ flexShrink: 0 }} /> : <ChevronRight size={12} style={{ flexShrink: 0 }} />}
                                                <span className="ui-text-ellipsis" style={{ color: '#eee' }} title={entry.request.url}>{path}</span>
                                            </div>
                                            {host && <div className="ui-text-ellipsis" style={{ color: 'var(--text-muted)', fontSize: 'var(--text-2)', paddingLeft: 'var(--space-6)' }}>{host}</div>}
                                        </td>
                                        <td style={{ padding: 'var(--space-3) var(--space-5)', borderBottom: '1px solid var(--border-hairline)', fontFamily: 'var(--font-mono)' }}>{entry.request.method}</td>
                                        <td style={{ padding: 'var(--space-3) var(--space-5)', borderBottom: '1px solid var(--border-hairline)', color: statusColor(entry.response.status), fontFamily: 'var(--font-mono)' }}>
                                            {entry.response.status || '—'}
                                        </td>
                                        <td style={{ padding: 'var(--space-3) var(--space-5)', borderBottom: '1px solid var(--border-hairline)', color: 'var(--text-muted)' }}>{mimeBadge(entry.response?.content?.mimeType)}</td>
                                        <td style={{ padding: 'var(--space-3) var(--space-5)', borderBottom: '1px solid var(--border-hairline)', whiteSpace: 'nowrap' }}>{size > 0 ? formatSize(size) : '—'}</td>
                                        <td style={{ padding: 'var(--space-3) var(--space-5)', borderBottom: '1px solid var(--border-hairline)', whiteSpace: 'nowrap' }}>{Math.round(entry.time || 0)} ms</td>
                                        <td style={{ padding: 'var(--space-3) var(--space-5)', borderBottom: '1px solid var(--border-hairline)', minWidth: '160px' }}>
                                            <div style={{ position: 'relative', height: '8px', background: 'var(--border-hairline)', borderRadius: 'var(--radius-1)', overflow: 'hidden' }}>
                                                <div style={{ position: 'absolute', left: `${left}%`, width: `${width}%`, top: 0, bottom: 0, background: statusColor(entry.response.status), borderRadius: 'var(--radius-1)', opacity: 0.85 }} />
                                            </div>
                                        </td>
                                    </tr>
                                    {expanded && (
                                        <tr>
                                            <td colSpan={7} style={{ padding: 'var(--space-4) var(--space-8) var(--space-6)', borderBottom: '1px solid rgba(255,255,255,0.08)', background: 'rgba(0,0,0,0.2)' }}>
                                                <div style={{ fontSize: 'var(--text-2)', fontFamily: 'var(--font-mono)', color: '#ccc', wordBreak: 'break-all', marginBottom: 'var(--space-2)' }}>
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
                                <td colSpan={7} style={{ padding: 'var(--space-9)', textAlign: 'center', color: 'var(--text-muted)' }}>
                                    {t('preview.har.empty', 'エントリがありません')}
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
