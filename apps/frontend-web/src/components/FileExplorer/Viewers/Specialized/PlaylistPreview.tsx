import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ExternalLink, ListMusic, Loader2, Music, Pause, Play } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { formatMediaTime, isBrowserPlayableAudio } from '../../../../utils/fileUtils';

// Playlist viewer for M3U / M3U8 / PLS / CUE. Entries pointing at files in
// the same folder are resolved through the sibling listing (same mechanism
// the 3D viewer uses for textures) and can be played inline.

interface PlaylistPreviewProps {
    fileUuid: string;
    filename: string;
    parentIno?: number;
    shareToken?: string;
    shareSubPath?: string;
    shareParentUuid?: string;
    compact?: boolean;
}

interface PlaylistEntry {
    title: string;
    location: string;      // path or URL as written in the playlist
    duration: number | null;
    startSeconds: number | null; // CUE INDEX 01 offset into the shared file
    performer: string | null;
    isExternal: boolean;
}

interface ParsedPlaylist {
    kind: 'm3u' | 'pls' | 'cue';
    entries: PlaylistEntry[];
    cueTitle: string | null;
}

const isExternalUrl = (value: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value);

// HLS media/master playlists carry #EXT-X-* tags; plain M3U track lists do not
const isHlsManifest = (text: string) =>
    text.trimStart().startsWith('#EXTM3U') && /#EXT-X-(TARGETDURATION|STREAM-INF|MEDIA-SEQUENCE|VERSION|MAP)/.test(text);

// ── HLS playback ─────────────────────────────────────────────────────────────

interface HlsPlayerProps {
    manifestText: string;
    resolveLocation: (location: string) => string | null;
    fetchLocationText: (location: string) => Promise<string | null>;
}

// Rewrite every URI in the manifest to an app content URL (or, for nested
// variant playlists, to a blob of the recursively rewritten manifest) so that
// hls.js can play segments stored as sibling files.
const rewriteManifest = async (
    text: string,
    resolveLocation: (location: string) => string | null,
    fetchLocationText: (location: string) => Promise<string | null>,
    objectUrls: string[],
    depth: number,
): Promise<string> => {
    const rewriteUri = async (uri: string): Promise<string> => {
        if (isExternalUrl(uri) || uri.startsWith('data:') || uri.startsWith('blob:')) return uri;
        if (/\.m3u8?$/i.test(uri.split('?')[0]) && depth < 2) {
            const nested = await fetchLocationText(uri);
            if (nested !== null) {
                const rewritten = await rewriteManifest(nested, resolveLocation, fetchLocationText, objectUrls, depth + 1);
                const url = URL.createObjectURL(new Blob([rewritten], { type: 'application/vnd.apple.mpegurl' }));
                objectUrls.push(url);
                return url;
            }
        }
        return resolveLocation(uri) || uri;
    };

    const lines = text.split('\n');
    const output: string[] = [];
    for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, '');
        if (!line.trim()) { output.push(line); continue; }
        if (line.startsWith('#')) {
            const uriAttr = line.match(/URI="([^"]+)"/);
            if (uriAttr) {
                output.push(line.replace(uriAttr[0], `URI="${await rewriteUri(uriAttr[1])}"`));
            } else {
                output.push(line);
            }
            continue;
        }
        output.push(await rewriteUri(line.trim()));
    }
    return output.join('\n');
};

const HlsPlayer: React.FC<HlsPlayerProps> = ({ manifestText, resolveLocation, fetchLocationText }) => {
    const { t } = useTranslation();
    const videoRef = useRef<HTMLVideoElement>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;

        let cancelled = false;
        let hls: { destroy: () => void } | null = null;
        const objectUrls: string[] = [];

        (async () => {
            try {
                const rewritten = await rewriteManifest(manifestText, resolveLocation, fetchLocationText, objectUrls, 0);
                if (cancelled) return;
                const manifestUrl = URL.createObjectURL(new Blob([rewritten], { type: 'application/vnd.apple.mpegurl' }));
                objectUrls.push(manifestUrl);

                const { default: Hls } = await import('hls.js');
                if (cancelled) return;
                if (Hls.isSupported()) {
                    const instance = new Hls({ enableWorker: true });
                    hls = instance;
                    instance.on(Hls.Events.ERROR, (_event, data) => {
                        if (data.fatal) setError(`${data.type}: ${data.details}`);
                    });
                    instance.loadSource(manifestUrl);
                    instance.attachMedia(video);
                } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
                    video.src = manifestUrl;
                } else {
                    setError(t('preview.playlist.hlsUnsupported', 'このブラウザは HLS 再生に対応していません'));
                }
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            }
        })();

        return () => {
            cancelled = true;
            try { hls?.destroy(); } catch { /* already destroyed */ }
            objectUrls.forEach(url => URL.revokeObjectURL(url));
        };
    }, [manifestText, resolveLocation, fetchLocationText, t]);

    if (error) {
        return (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted)', fontSize: '13px', padding: '12px 16px', background: 'rgba(255,255,255,0.03)', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.1)' }}>
                <AlertCircle size={16} style={{ flexShrink: 0 }} />
                <span>{error}</span>
            </div>
        );
    }

    return (
        <video
            ref={videoRef}
            controls
            playsInline
            style={{ width: '100%', aspectRatio: '16/9', background: '#000', borderRadius: '12px' }}
        />
    );
};

const parseM3u = (text: string): ParsedPlaylist => {
    const entries: PlaylistEntry[] = [];
    let pendingTitle: string | null = null;
    let pendingDuration: number | null = null;

    for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('#EXTINF:')) {
            const payload = line.slice('#EXTINF:'.length);
            const commaIndex = payload.indexOf(',');
            const duration = Number(payload.slice(0, commaIndex === -1 ? undefined : commaIndex).split(' ')[0]);
            pendingDuration = Number.isFinite(duration) && duration > 0 ? duration : null;
            pendingTitle = commaIndex === -1 ? null : payload.slice(commaIndex + 1).trim() || null;
            continue;
        }
        if (line.startsWith('#')) continue;
        entries.push({
            title: pendingTitle || line.replace(/\\/g, '/').split('/').pop() || line,
            location: line,
            duration: pendingDuration,
            startSeconds: null,
            performer: null,
            isExternal: isExternalUrl(line),
        });
        pendingTitle = null;
        pendingDuration = null;
    }
    return { kind: 'm3u', entries, cueTitle: null };
};

const parsePls = (text: string): ParsedPlaylist => {
    const files = new Map<number, string>();
    const titles = new Map<number, string>();
    const lengths = new Map<number, number>();

    for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        const match = line.match(/^(File|Title|Length)(\d+)\s*=\s*(.*)$/i);
        if (!match) continue;
        const [, key, indexRaw, value] = match;
        const index = Number(indexRaw);
        if (/^file$/i.test(key)) files.set(index, value.trim());
        else if (/^title$/i.test(key)) titles.set(index, value.trim());
        else if (/^length$/i.test(key)) lengths.set(index, Number(value.trim()));
    }

    const entries: PlaylistEntry[] = Array.from(files.keys()).sort((a, b) => a - b).map(index => {
        const location = files.get(index) || '';
        const length = lengths.get(index);
        return {
            title: titles.get(index) || location.replace(/\\/g, '/').split('/').pop() || location,
            location,
            duration: Number.isFinite(length) && (length as number) > 0 ? (length as number) : null,
            startSeconds: null,
            performer: null,
            isExternal: isExternalUrl(location),
        };
    });
    return { kind: 'pls', entries, cueTitle: null };
};

const cueTimeToSeconds = (value: string): number | null => {
    const match = value.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})$/);
    if (!match) return null;
    const [, mm, ss, ff] = match;
    return Number(mm) * 60 + Number(ss) + Number(ff) / 75; // 75 frames per second
};

const parseCue = (text: string): ParsedPlaylist => {
    const entries: PlaylistEntry[] = [];
    let albumTitle: string | null = null;
    let albumPerformer: string | null = null;
    let currentFile: string | null = null;
    let current: PlaylistEntry | null = null;

    const unquote = (value: string) => value.trim().replace(/^"(.*)"$/, '$1');

    for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        const fileMatch = line.match(/^FILE\s+(.+)\s+\w+$/i);
        if (fileMatch) { currentFile = unquote(fileMatch[1]); continue; }

        if (/^TRACK\s+\d+/i.test(line)) {
            if (current) entries.push(current);
            current = {
                title: `Track ${entries.length + 1}`,
                location: currentFile || '',
                duration: null,
                startSeconds: null,
                performer: albumPerformer,
                isExternal: false,
            };
            continue;
        }

        const titleMatch = line.match(/^TITLE\s+(.+)$/i);
        if (titleMatch) {
            if (current) current.title = unquote(titleMatch[1]);
            else albumTitle = unquote(titleMatch[1]);
            continue;
        }
        const performerMatch = line.match(/^PERFORMER\s+(.+)$/i);
        if (performerMatch) {
            if (current) current.performer = unquote(performerMatch[1]);
            else albumPerformer = unquote(performerMatch[1]);
            continue;
        }
        const indexMatch = line.match(/^INDEX\s+01\s+(.+)$/i);
        if (indexMatch && current) {
            current.startSeconds = cueTimeToSeconds(indexMatch[1]);
        }
    }
    if (current) entries.push(current);
    return { kind: 'cue', entries, cueTitle: [albumPerformer, albumTitle].filter(Boolean).join(' - ') || null };
};

const PlaylistPreview: React.FC<PlaylistPreviewProps> = ({
    fileUuid, filename, parentIno, shareToken, shareParentUuid, compact = false,
}) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [playlist, setPlaylist] = useState<ParsedPlaylist | null>(null);
    const [rawText, setRawText] = useState<string>('');
    const [siblings, setSiblings] = useState<Map<string, string>>(new Map()); // basename(lower) -> uuid
    const [activeIndex, setActiveIndex] = useState<number | null>(null);
    const [playing, setPlaying] = useState(false);
    const audioRef = useRef<HTMLAudioElement>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setPlaylist(null);
        setActiveIndex(null);
        setPlaying(false);

        (async () => {
            try {
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const text = (await res.text()).replace(/^\uFEFF/, '').replace(/\r/g, '');
                if (cancelled) return;
                setRawText(text);

                const ext = filename.split('.').pop()?.toLowerCase();
                const parsed = ext === 'cue' ? parseCue(text) : (ext === 'pls' ? parsePls(text) : parseM3u(text));
                setPlaylist(parsed);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, filename]);

    // Sibling files, for resolving playlist entries to playable URLs
    useEffect(() => {
        let cancelled = false;
        const url = shareToken
            ? (shareParentUuid ? `/api/v1/public/shares/${shareToken}/content?uuid=${encodeURIComponent(shareParentUuid)}` : null)
            : (parentIno ? `/api/fs/metadata/${parentIno}/children` : null);
        if (!url) return;

        (async () => {
            try {
                const res = await fetch(url);
                if (!res.ok) return;
                const list = await res.json();
                if (cancelled || !Array.isArray(list)) return;
                const map = new Map<string, string>();
                for (const item of list) {
                    if (item?.kind === 'File' && item?.file_uuid && item?.name) {
                        map.set(String(item.name).toLowerCase(), String(item.file_uuid));
                    }
                }
                setSiblings(map);
            } catch {
                // Sibling resolution is best-effort
            }
        })();

        return () => { cancelled = true; };
    }, [parentIno, shareToken, shareParentUuid]);

    // Location → content URL, for HLS segments and nested playlists (no
    // audio-extension filter: segments are .ts/.m4s/.aac and friends)
    const resolveLocation = useCallback((location: string): string | null => {
        if (isExternalUrl(location)) return location;
        const basename = location.replace(/\\/g, '/').split('/').pop()?.split('?')[0]?.toLowerCase();
        if (!basename) return null;
        const uuid = siblings.get(basename);
        if (!uuid) return null;
        return buildContentUrl(uuid, shareToken);
    }, [siblings, shareToken]);

    const fetchLocationText = useCallback(async (location: string): Promise<string | null> => {
        const url = resolveLocation(location);
        if (!url) return null;
        try {
            const res = await fetch(url);
            if (!res.ok) return null;
            return (await res.text()).replace(/^\uFEFF/, '');
        } catch {
            return null;
        }
    }, [resolveLocation]);

    const resolveEntry = useCallback((entry: PlaylistEntry): string | null => {
        if (entry.isExternal) return null;
        const basename = entry.location.replace(/\\/g, '/').split('/').pop()?.toLowerCase();
        if (!basename) return null;
        const uuid = siblings.get(basename);
        if (!uuid) return null;
        if (!isBrowserPlayableAudio(basename)) return null;
        return buildContentUrl(uuid, shareToken);
    }, [siblings, shareToken]);

    const resolvedUrls = useMemo(
        () => (playlist?.entries || []).map(resolveEntry),
        [playlist, resolveEntry]
    );

    const playEntry = useCallback((index: number) => {
        const playlistData = playlist;
        const audio = audioRef.current;
        if (!playlistData || !audio) return;
        const entry = playlistData.entries[index];
        const url = resolvedUrls[index];
        if (!url) return;

        const sameSource = audio.dataset.sourceUrl === url;
        if (!sameSource) {
            audio.src = url;
            audio.dataset.sourceUrl = url;
        }
        const start = entry.startSeconds ?? 0;
        const seekAndPlay = () => {
            if (playlistData.kind === 'cue' || !sameSource) audio.currentTime = start;
            void audio.play();
        };
        if (!sameSource) {
            audio.addEventListener('loadedmetadata', seekAndPlay, { once: true });
            audio.load();
        } else {
            seekAndPlay();
        }
        setActiveIndex(index);
    }, [playlist, resolvedUrls]);

    const togglePlayback = useCallback((index: number) => {
        const audio = audioRef.current;
        if (activeIndex === index && audio) {
            if (audio.paused) void audio.play();
            else audio.pause();
            return;
        }
        playEntry(index);
    }, [activeIndex, playEntry]);

    if (loading) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error || !playlist) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error || t('preview.playlist.parseError', 'プレイリストを解析できませんでした')}</span>
            </div>
        );
    }

    const playableCount = resolvedUrls.filter(Boolean).length;
    const isHls = isHlsManifest(rawText);

    if (isHls) {
        return (
            <div style={{ height: '100%', overflowY: 'auto', background: '#1e1e2e', color: '#ddd' }}>
                <div style={{ maxWidth: '820px', margin: '0 auto', padding: compact ? '12px' : '24px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', color: '#fff' }}>
                        <ListMusic size={18} />
                        <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{filename}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: '13px', flexShrink: 0 }}>
                            {t('preview.playlist.hlsStream', 'HLS ストリーム')}
                        </span>
                    </div>
                    <HlsPlayer
                        manifestText={rawText}
                        resolveLocation={resolveLocation}
                        fetchLocationText={fetchLocationText}
                    />
                    <div style={{ color: 'var(--text-muted)', fontSize: '12px', marginTop: '12px' }}>
                        {t('preview.playlist.hlsSegments', 'セグメント参照 {{count}} 件(同じフォルダ内のファイルを解決して再生します)', { count: playlist.entries.length })}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e2e', color: '#ddd' }}>
            <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
                <div style={{ maxWidth: '820px', margin: '0 auto', padding: compact ? '12px' : '24px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', color: '#fff' }}>
                        <ListMusic size={18} />
                        <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {playlist.cueTitle || filename}
                        </span>
                        <span style={{ color: 'var(--text-muted)', fontSize: '13px', flexShrink: 0 }}>
                            {t('preview.playlist.stats', '{{count}} トラック ({{playable}} 再生可能)', { count: playlist.entries.length, playable: playableCount })}
                        </span>
                    </div>
                    <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.1)', overflow: 'hidden' }}>
                        {playlist.entries.map((entry, index) => {
                            const playable = Boolean(resolvedUrls[index]);
                            const isActive = activeIndex === index;
                            return (
                                <div
                                    key={index}
                                    onClick={() => playable && togglePlayback(index)}
                                    style={{
                                        display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 16px',
                                        borderTop: index > 0 ? '1px solid rgba(255,255,255,0.06)' : 'none',
                                        cursor: playable ? 'pointer' : 'default',
                                        background: isActive ? 'rgba(255,255,255,0.06)' : 'transparent',
                                    }}
                                    onMouseEnter={e => { if (playable && !isActive) e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; }}
                                    onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'transparent'; }}
                                >
                                    <div style={{ width: '28px', height: '28px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: playable ? 'var(--accent-primary)' : 'var(--text-muted)' }}>
                                        {isActive && playing ? <Pause size={16} /> : (playable ? <Play size={16} /> : <Music size={14} />)}
                                    </div>
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div style={{ color: isActive ? 'var(--accent-primary)' : '#eee', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '14px' }}>
                                            {entry.title}
                                        </div>
                                        <div style={{ color: 'var(--text-muted)', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {[entry.performer, entry.location].filter(Boolean).join(' · ')}
                                        </div>
                                    </div>
                                    {entry.startSeconds != null && (
                                        <span style={{ color: 'var(--text-muted)', fontSize: '12px', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>
                                            {formatMediaTime(entry.startSeconds)}
                                        </span>
                                    )}
                                    {entry.duration != null && (
                                        <span style={{ color: 'var(--text-muted)', fontSize: '12px', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>
                                            {formatMediaTime(entry.duration)}
                                        </span>
                                    )}
                                    {entry.isExternal && (
                                        <a
                                            href={entry.location}
                                            target="_blank"
                                            rel="noreferrer noopener"
                                            onClick={e => e.stopPropagation()}
                                            style={{ color: 'var(--accent-primary)', flexShrink: 0, display: 'flex' }}
                                        >
                                            <ExternalLink size={14} />
                                        </a>
                                    )}
                                </div>
                            );
                        })}
                        {playlist.entries.length === 0 && (
                            <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted)' }}>
                                {t('preview.playlist.empty', 'トラックが見つかりませんでした')}
                            </div>
                        )}
                    </div>
                </div>
            </div>
            <div style={{ flexShrink: 0, padding: '8px 16px', borderTop: '1px solid rgba(255,255,255,0.1)', background: '#252533' }}>
                <audio
                    ref={audioRef}
                    controls
                    style={{ width: '100%', height: '36px' }}
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onEnded={() => {
                        // Advance to the next playable track
                        if (activeIndex === null) return;
                        for (let i = activeIndex + 1; i < (playlist?.entries.length || 0); i++) {
                            if (resolvedUrls[i]) { playEntry(i); return; }
                        }
                        setPlaying(false);
                    }}
                />
            </div>
        </div>
    );
};

export default PlaylistPreview;
