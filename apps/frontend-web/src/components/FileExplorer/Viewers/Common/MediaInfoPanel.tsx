import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { buildContentUrl } from './fileUrls';
import { formatSize } from '../../../../utils/fileUtils';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

// Codec/track details for media the browser cannot play, via MediaInfoLib
// (WASM). Only the head of the file is fetched; that is enough for most
// containers except MP4s with a trailing moov (which are playable anyway).

interface MediaInfoPanelProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    fileSizeBytes?: number;
}

interface TrackView {
    type: string;
    rows: Array<[string, string]>;
}

const HEAD_BYTES = 16 * 1024 * 1024;

const pickFields = (track: Record<string, unknown>, fields: Array<[string, string]>): Array<[string, string]> => {
    const rows: Array<[string, string]> = [];
    for (const [key, label] of fields) {
        const value = track[key];
        if (value === undefined || value === null || value === '') continue;
        rows.push([label, String(value)]);
    }
    return rows;
};

const fetchHead = async (url: string, limit: number): Promise<Uint8Array> => {
    const res = await apiFetch(url, { headers: { Range: `bytes=0-${limit - 1}` } });
    if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
    if (!res.body) {
        const buf = await res.arrayBuffer();
        return new Uint8Array(buf.slice(0, limit));
    }
    // Cap the read even when the server ignores Range and streams the full body
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < limit) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.length;
    }
    void reader.cancel().catch(() => {});
    const merged = new Uint8Array(Math.min(total, limit));
    let offset = 0;
    for (const chunk of chunks) {
        const take = Math.min(chunk.length, merged.length - offset);
        merged.set(chunk.subarray(0, take), offset);
        offset += take;
        if (offset >= merged.length) break;
    }
    return merged;
};

const MediaInfoPanel: React.FC<MediaInfoPanelProps> = ({ fileUuid, shareToken, fileSizeBytes }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [tracks, setTracks] = useState<TrackView[]>([]);

    useEffect(() => {
        let cancelled = false;
        let mediainfo: { close: () => void } | null = null;
        setLoading(true);
        setError(null);
        setTracks([]);

        (async () => {
            try {
                const [{ default: mediaInfoFactory }, head] = await Promise.all([
                    import('mediainfo.js'),
                    fetchHead(buildContentUrl(fileUuid, shareToken), HEAD_BYTES),
                ]);
                if (cancelled) return;

                const mi = await mediaInfoFactory({
                    format: 'object',
                    locateFile: () => '/libs/mediainfo/MediaInfoModule.wasm',
                });
                mediainfo = mi;
                if (cancelled) return;

                const totalSize = fileSizeBytes && fileSizeBytes > 0 ? fileSizeBytes : head.length;
                const result = await mi.analyzeData(
                    () => totalSize,
                    (chunkSize, offset) => {
                        if (offset >= head.length) return new Uint8Array(0);
                        return head.subarray(offset, Math.min(offset + chunkSize, head.length));
                    }
                );
                if (cancelled) return;

                const views: TrackView[] = [];
                for (const track of result?.media?.track || []) {
                    const type = String(track['@type'] || 'General');
                    const data = track as unknown as Record<string, unknown>;
                    let rows: Array<[string, string]> = [];
                    if (type === 'General') {
                        rows = pickFields(data, [
                            ['Format', t('preview.mediaInfoPanel.format', 'フォーマット')],
                            ['Format_Profile', t('preview.mediaInfoPanel.profile', 'プロファイル')],
                            ['Duration_String', t('preview.mediaInfoPanel.duration', '長さ')],
                            ['OverallBitRate_String', t('preview.mediaInfoPanel.bitrate', 'ビットレート')],
                            ['Title', t('preview.mediaInfoPanel.title', 'タイトル')],
                            ['Encoded_Application_String', t('preview.mediaInfoPanel.writingApp', '作成アプリ')],
                        ]);
                    } else if (type === 'Video') {
                        rows = pickFields(data, [
                            ['Format', t('preview.mediaInfoPanel.codec', 'コーデック')],
                            ['Format_Profile', t('preview.mediaInfoPanel.profile', 'プロファイル')],
                            ['Width', t('preview.mediaInfoPanel.width', '幅')],
                            ['Height', t('preview.mediaInfoPanel.height', '高さ')],
                            ['FrameRate', t('preview.mediaInfoPanel.frameRate', 'フレームレート')],
                            ['BitRate_String', t('preview.mediaInfoPanel.bitrate', 'ビットレート')],
                            ['BitDepth', t('preview.mediaInfoPanel.bitDepth', 'ビット深度')],
                            ['ColorSpace', t('preview.mediaInfoPanel.colorSpace', '色空間')],
                        ]);
                    } else if (type === 'Audio') {
                        rows = pickFields(data, [
                            ['Format', t('preview.mediaInfoPanel.codec', 'コーデック')],
                            ['Channels', t('preview.mediaInfoPanel.channels', 'チャンネル数')],
                            ['SamplingRate_String', t('preview.mediaInfoPanel.samplingRate', 'サンプリングレート')],
                            ['BitRate_String', t('preview.mediaInfoPanel.bitrate', 'ビットレート')],
                            ['BitDepth', t('preview.mediaInfoPanel.bitDepth', 'ビット深度')],
                            ['Duration_String', t('preview.mediaInfoPanel.duration', '長さ')],
                        ]);
                    } else {
                        rows = pickFields(data, [
                            ['Format', t('preview.mediaInfoPanel.format', 'フォーマット')],
                            ['Language_String', t('preview.mediaInfoPanel.language', '言語')],
                            ['Title', t('preview.mediaInfoPanel.title', 'タイトル')],
                        ]);
                    }
                    if (rows.length > 0) views.push({ type, rows });
                }
                setTracks(views);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
                mediainfo?.close();
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, fileSizeBytes, t]);

    if (loading) {
        // `filled={false}`: this panel is nested inside the "cannot play this
        // file" card, which already paints its own surface -- the pane's
        // --viewer-canvas fill would punch a hole in it.
        return (
            <StatusPane tone="loading" filled={false} padded>
                {t('preview.mediaInfoPanel.analyzing', 'メディア情報を解析中…')}
            </StatusPane>
        );
    }

    if (error || tracks.length === 0) {
        // Analysis is best-effort; stay quiet when nothing was found
        return null;
    }

    return (
        <div style={{ width: '100%', textAlign: 'left' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', color: 'var(--text-primary)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-4)' }}>
                <Info size={14} />
                {t('preview.mediaInfoPanel.title2', 'メディア情報')}
                {typeof fileSizeBytes === 'number' && fileSizeBytes > 0 && (
                    <span style={{ color: 'var(--text-muted)', fontWeight: 'var(--weight-normal)' }}>({formatSize(fileSizeBytes)})</span>
                )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                {tracks.map((track, index) => (
                    <div key={index} className="vw-card">
                        {/* The track kind keeps the accent rather than
                            `.vw-card-label`'s muted grey: it is the only thing
                            distinguishing one of these cards from the next when
                            a file carries three audio streams. */}
                        <div className="vw-card-label" style={{ color: 'var(--accent-primary)' }}>
                            {track.type}
                        </div>
                        {/* The label column is pinned so the same field lines up
                            across the track cards below each other; `.vw-kv` shrinks
                            to fit by default, which is right for a lone card. */}
                        <div className="vw-kv" style={{ '--kv-key': '110px' }}>
                            {track.rows.map(([label, value], rowIndex) => (
                                <React.Fragment key={rowIndex}>
                                    <span className="vw-kv-key">{label}</span>
                                    <span className="vw-kv-value">{value}</span>
                                </React.Fragment>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};

export default MediaInfoPanel;
