import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, AlertCircle, ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize } from '../../../../utils/fileUtils';
import { apiFetch } from '../../../../lib/api';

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

    const headerBlock = (title: string, headers?: HarHeader[]) => headers && headers.length > 0 ? (
        <div style={{ marginTop: '8px' }}>
            <div style={{ color: '#fff', fontSize: '12px', fontWeight: 600, marginBottom: '4px' }}>{title}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, auto) 1fr', gap: '2px 12px', fontSize: '12px', fontFamily: 'var(--font-mono)' }}>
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
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e2e', color: '#ddd' }}>
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 16px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#252533', color: '#fff' }}>
                <Activity size={16} />
                <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{filename}</span>
                <span style={{ color: 'var(--text-muted)', fontSize: '13px', flexShrink: 0 }}>
                    {t('preview.har.requestCount', '{{count}} リクエスト', { count: entries.length })}
                </span>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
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
                                <th key={i} style={{ textAlign: 'left', padding: '8px 12px', color: 'var(--text-muted)', fontWeight: 600, borderBottom: '1px solid rgba(255,255,255,0.1)', whiteSpace: 'nowrap' }}>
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
                                        className={`ui-dark-row${expanded ? ' is-inert' : ''}`}
                                        style={{
                                            cursor: 'pointer',
                                            '--row-base': expanded ? 'rgba(255,255,255,0.05)' : 'transparent',
                                            '--row-hover': 'rgba(255,255,255,0.03)',
                                        }}
                                    >
                                        <td style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.05)', maxWidth: '340px' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                {expanded ? <ChevronDown size={12} style={{ flexShrink: 0 }} /> : <ChevronRight size={12} style={{ flexShrink: 0 }} />}
                                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#eee' }} title={entry.request.url}>{path}</span>
                                            </div>
                                            {host && <div style={{ color: 'var(--text-muted)', fontSize: '11px', paddingLeft: '16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{host}</div>}
                                        </td>
                                        <td style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.05)', fontFamily: 'var(--font-mono)' }}>{entry.request.method}</td>
                                        <td style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.05)', color: statusColor(entry.response.status), fontFamily: 'var(--font-mono)' }}>
                                            {entry.response.status || '—'}
                                        </td>
                                        <td style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.05)', color: 'var(--text-muted)' }}>{mimeBadge(entry.response?.content?.mimeType)}</td>
                                        <td style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.05)', whiteSpace: 'nowrap' }}>{size > 0 ? formatSize(size) : '—'}</td>
                                        <td style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.05)', whiteSpace: 'nowrap' }}>{Math.round(entry.time || 0)} ms</td>
                                        <td style={{ padding: '6px 12px', borderBottom: '1px solid rgba(255,255,255,0.05)', minWidth: '160px' }}>
                                            <div style={{ position: 'relative', height: '8px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px', overflow: 'hidden' }}>
                                                <div style={{ position: 'absolute', left: `${left}%`, width: `${width}%`, top: 0, bottom: 0, background: statusColor(entry.response.status), borderRadius: '4px', opacity: 0.85 }} />
                                            </div>
                                        </td>
                                    </tr>
                                    {expanded && (
                                        <tr>
                                            <td colSpan={7} style={{ padding: '8px 24px 16px', borderBottom: '1px solid rgba(255,255,255,0.08)', background: 'rgba(0,0,0,0.2)' }}>
                                                <div style={{ fontSize: '12px', fontFamily: 'var(--font-mono)', color: '#ccc', wordBreak: 'break-all', marginBottom: '4px' }}>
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
                                <td colSpan={7} style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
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
