import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, ListMusic, Music, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { useFileUrls } from '../Common/ShareContext';
import { formatMediaTime, isBrowserPlayableAudio } from '../../../../utils/fileUtils';
import { apiFetch, apiFetchOptional } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { isExternalUrl } from './hlsManifest';
import VideoPlayer from '../Video/VideoPlayer';
import PlaybackToggleButton from '../../../common/PlaybackToggleButton';
import { usePlayerShortcuts } from '../Common/mediaShortcuts';
import { attachHls, type HlsManifest } from '../Video/mediaSources';
import styles from './PlaylistPreview.module.css';
import { useContentUrl } from '../Common/ShareContext';
import { useReadSignal } from '../Common/useReadSignal';

// Playlist viewer for M3U / M3U8 / PLS / CUE. Entries pointing at files in
// the same folder are resolved through the sibling listing (same mechanism
// the 3D viewer uses for textures) and can be played inline.

interface PlaylistPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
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


// HLS media/master playlists carry #EXT-X-* tags; plain M3U track lists do not
const isHlsManifest = (text: string) =>
    text.trimStart().startsWith('#EXTM3U') && /#EXT-X-(TARGETDURATION|STREAM-INF|MEDIA-SEQUENCE|VERSION|MAP)/.test(text);

// ── HLS playback ─────────────────────────────────────────────────────────────

interface HlsPlayerProps extends Omit<HlsManifest, 'text'> {
    manifestText: string;
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

/** The stream in the app's video player, hls.js feeding it (mediaSources.ts). */
const HlsPlayer: React.FC<HlsPlayerProps> = ({ manifestText, resolveLocation, fetchLocationText, fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const unsupported = t('preview.playlist.hlsUnsupported');
    const attach = useMemo(
        () => attachHls({ text: manifestText, resolveLocation, fetchLocationText }, unsupported),
        [manifestText, resolveLocation, fetchLocationText, unsupported],
    );
    return (
        // The frame's box in the flow of the HLS layout; the player fills it.
        <div className={styles.hlsVideo}>
            <VideoPlayer fileUuid={fileUuid} filename={filename} shareToken={shareToken} posterUrl={null} attach={attach} />
        </div>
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
    fileUuid, filename, shareToken,
}) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [playlist, setPlaylist] = useState<ParsedPlaylist | null>(null);
    const [rawText, setRawText] = useState<string>('');
    // Entries that resolved to a URL but would not play: a playlist can name
    // tracks that are not there, and the row has to say so. The sibling listing
    // used to answer that by existence, which only ever worked for a flat
    // folder (viewer-relative-asset-resolution-2026-09-21.md).
    const [unplayable, setUnplayable] = useState<Set<number>>(new Set());
    const [activeIndex, setActiveIndex] = useState<number | null>(null);
    const [playing, setPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [muted, setMuted] = useState(false);
    const audioRef = useRef<HTMLAudioElement>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setLoading(true);
        setError(null);
        setPlaylist(null);
        setActiveIndex(null);
        setPlaying(false);

        (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal });
                const text = (await res.text()).replace(/^\uFEFF/, '').replace(/\r/g, '');
                if (signal.aborted) return;
                setRawText(text);

                const ext = filename.split('.').pop()?.toLowerCase();
                const parsed = ext === 'cue' ? parseCue(text) : (ext === 'pls' ? parsePls(text) : parseM3u(text));
                setPlaylist(parsed);
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!signal.aborted) setLoading(false);
            }
        })();

        return () => controller.abort();
    }, [filename, contentUrl]);

    // Location → content URL, for HLS segments and nested playlists (no
    // audio-extension filter: segments are .ts/.m4s/.aac and friends)
    const { assetResolver } = useFileUrls({ shareToken });
    const resolveAsset = useMemo(
        () => assetResolver(fileUuid),
        [assetResolver, fileUuid]
    );

    const resolveLocation = useCallback((location: string): string | null => {
        if (isExternalUrl(location)) return location;
        // A playlist writes paths, not basenames: `../Album/01.flac` is normal,
        // and so is `segments/0001.ts` in an HLS manifest.
        const url = resolveAsset(location);
        if (url === location) return null;
        // Absolute, because the HLS player reads these out of a blob: manifest: hls.js
        // resolved a root-relative `/api/fs/…` against it to `blob:http:/api/fs/…`,
        // which the local-only loader then refused, so local segments never played.
        return new URL(url, window.location.href).href;
    }, [resolveAsset]);

    const readSignal = useReadSignal(fileUuid);
    const fetchLocationText = useCallback(async (location: string): Promise<string | null> => {
        const url = resolveLocation(location);
        if (!url) return null;
        try {
            const res = await apiFetchOptional(url, { signal: readSignal() });
            if (!res) return null;
            return (await res.text()).replace(/^\uFEFF/, '');
        } catch {
            return null;
        }
    }, [resolveLocation, readSignal]);

    const resolveEntry = useCallback((entry: PlaylistEntry): string | null => {
        if (entry.isExternal) return null;
        const basename = entry.location.replace(/\\/g, '/').split('/').pop()?.split('?')[0]?.toLowerCase();
        if (!basename || !isBrowserPlayableAudio(basename)) return null;
        const url = resolveAsset(entry.location);
        return url === entry.location ? null : url;
    }, [resolveAsset]);

    const resolvedUrls = useMemo(
        () => (playlist?.entries || []).map(resolveEntry),
        [playlist, resolveEntry]
    );
    const isPlayable = useCallback(
        (index: number) => Boolean(resolvedUrls[index]) && !unplayable.has(index),
        [resolvedUrls, unplayable]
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

    // The transport bar and the keys: the track playing, or else the first one that can play.
    const firstPlayable = resolvedUrls.findIndex((_, index) => isPlayable(index));
    const toggleCurrent = () => {
        const index = activeIndex ?? firstPlayable;
        if (index >= 0) togglePlayback(index);
    };
    const seekTo = (seconds: number) => {
        const audio = audioRef.current;
        if (!audio || !Number.isFinite(audio.duration)) return;
        audio.currentTime = Math.min(audio.duration, Math.max(0, seconds));
    };
    const toggleMute = () => {
        const audio = audioRef.current;
        if (audio) audio.muted = !audio.muted;
    };
    // The HLS stream is the video player's, which has its own keys.
    const isHls = isHlsManifest(rawText);
    usePlayerShortcuts({
        togglePlay: toggleCurrent,
        seekBy: (delta) => seekTo((audioRef.current?.currentTime ?? 0) + delta),
        seekToFraction: (fraction) => seekTo(fraction * (audioRef.current?.duration ?? 0)),
        toggleMute,
    }, { enabled: !loading && !isHls });

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
        );
    }

    if (error || !playlist) {
        return (
            <StatusPane tone="error">{error || t('preview.playlist.parseError')}</StatusPane>
        );
    }

    const playableCount = resolvedUrls.filter((_, index) => isPlayable(index)).length;

    if (isHls) {
        return (
            // `.vw-ground` rather than `.vw-shell`: this element is both the
            // ground and its own scroll container, which the shell's
            // `overflow: hidden` would break. The `#ddd` / `#fff` pair it used
            // to set was a dim-body / bright-heading split written by hand;
            // `--text-primary` on the ground and `--text-muted` on the caption
            // is the same split in tokens.
            <div className={`vw-ground vw-scroll ${styles.hlsPane}`}>
                <div className={styles.content}>
                    <div className={styles.header}>
                        <ListMusic size={18} />
                        <span className={`ui-text-ellipsis ${styles.title}`}>{filename}</span>
                        <span className={styles.headerMeta}>
                            {t('preview.playlist.hlsStream')}
                        </span>
                    </div>
                    <HlsPlayer
                        manifestText={rawText}
                        resolveLocation={resolveLocation}
                        fetchLocationText={fetchLocationText}
                        fileUuid={fileUuid}
                        filename={filename}
                        shareToken={shareToken}
                    />
                    <div className={styles.segmentCount}>
                        {t('preview.playlist.hlsSegments', { count: playlist.entries.length })}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="vw-shell">
            <div className={`vw-scroll ${styles.trackScroll}`}>
                <div className={styles.content}>
                    <div className={styles.header}>
                        <ListMusic size={18} />
                        <span className={`ui-text-ellipsis ${styles.title}`}>
                            {playlist.cueTitle || filename}
                        </span>
                        <span className={styles.headerMeta}>
                            {t('preview.playlist.stats', { count: playlist.entries.length, playable: playableCount })}
                        </span>
                    </div>
                    <div className={styles.trackList}>
                        {playlist.entries.map((entry, index) => {
                            const playable = isPlayable(index);
                            const isActive = activeIndex === index;
                            return (
                                /* Both row tints are passed as custom
                                   properties rather than as a `background`,
                                   which is what `.ui-state-row` is for - an
                                   inline fill would outrank the class's own
                                   `:hover`. `--row-hover` stays a step WEAKER
                                   than the playing row's `--row-base`, as the
                                   hand-written 0.06 / 0.04 pair was: a pointer
                                   passing over the list must not look like it
                                   has changed which track is playing. */
                                // pointer-only: anywhere on the row plays the track (the row
                                // holds its external link, so it cannot be a button); the play
                                // icon is the button, and that click is this one.
                                <div
                                    key={index}
                                    onClick={() => playable && togglePlayback(index)}
                                    className={`ui-state-row${playable ? '' : ' is-inert'} ${styles.trackRow} ${(index > 0) ? styles.trackRowFollowing : styles.trackRowFirst} ${playable ? styles.trackRowPlayable : styles.trackRowUnplayable} ${isActive ? styles.trackRowActive : styles.trackRowInactive}`}

                                >
                                    {playable ? (
                                        <button
                                            type="button"
                                            className={`ui-plain-button ${styles.trackIcon} ${styles.trackIconPlayable}`}
                                            aria-label={`${isActive && playing ? t('preview.pause') : t('preview.play')}: ${entry.title}`}
                                            title={isActive && playing ? t('preview.pause') : t('preview.play')}
                                        >
                                            {isActive && playing ? <Pause size={16} /> : <Play size={16} />}
                                        </button>
                                    ) : (
                                        <div className={`${styles.trackIcon} ${styles.trackIconUnplayable}`}>
                                            <Music size={14} />
                                        </div>
                                    )}
                                    <div className={styles.trackText}>
                                        <div className={`ui-text-ellipsis ${styles.trackTitle} ${isActive ? styles.trackTitleActive : styles.trackTitleInactive}`}>
                                            {entry.title}
                                        </div>
                                        <div className={`ui-text-ellipsis ${styles.trackMeta}`}>
                                            {[entry.performer, entry.location].filter(Boolean).join(' · ')}
                                        </div>
                                    </div>
                                    {entry.startSeconds != null && (
                                        <span className={styles.trackStart}>
                                            {formatMediaTime(entry.startSeconds)}
                                        </span>
                                    )}
                                    {entry.duration != null && (
                                        <span className={styles.trackDuration}>
                                            {formatMediaTime(entry.duration)}
                                        </span>
                                    )}
                                    {entry.isExternal && (
                                        <a
                                            href={entry.location}
                                            target="_blank"
                                            rel="noreferrer noopener"
                                            onClick={e => e.stopPropagation()}
                                            aria-label={t('preview.openInNewTab')}
                                            title={t('preview.openInNewTab')}
                                            className={styles.externalLink}
                                        >
                                            <ExternalLink size={14} />
                                        </a>
                                    )}
                                </div>
                            );
                        })}
                        {playlist.entries.length === 0 && (
                            /* `filled={false}`: this is the inside of the track
                               card, not a pane covering the viewer canvas. */
                            <StatusPane tone="info" filled={false} padded>
                                {t('preview.playlist.empty')}
                            </StatusPane>
                        )}
                    </div>
                </div>
            </div>
            {/* The app's own transport: the element plays, the bar is ours
                (the browser's bare `<audio controls>` was the last of those,
                architecture-review-video-source-2026-10-18.md). */}
            <div className={`vw-bar vw-bar--bottom ${styles.playerBar}`}>
                <audio
                    ref={audioRef}
                    className={styles.audioElement}
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
                    onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
                    onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
                    onError={() => {
                        // The track the playlist named is not there (or will
                        // not decode), so the row stops claiming it is.
                        setPlaying(false);
                        setUnplayable((current) => {
                            if (activeIndex === null || current.has(activeIndex)) return current;
                            const next = new Set(current);
                            next.add(activeIndex);
                            return next;
                        });
                    }}
                    onEnded={() => {
                        // Advance to the next playable track
                        if (activeIndex === null) return;
                        for (let i = activeIndex + 1; i < (playlist?.entries.length || 0); i++) {
                            if (isPlayable(i)) { playEntry(i); return; }
                        }
                        setPlaying(false);
                    }}
                />
                <PlaybackToggleButton isPlaying={playing} onClick={toggleCurrent} disabled={firstPlayable < 0} size={32} iconSize={13} />
                <span className={styles.transportTime}>{formatMediaTime(currentTime)}</span>
                <input
                    type="range"
                    min={0}
                    max={duration || 0}
                    step="any"
                    value={Math.min(currentTime, duration || 0)}
                    disabled={!duration}
                    onChange={(event) => seekTo(Number(event.target.value))}
                    aria-label={t('preview.playbackPosition')}
                    className={styles.transportSeek}
                />
                <span className={styles.transportTime}>{formatMediaTime(duration)}</span>
                <button
                    type="button"
                    onClick={toggleMute}
                    aria-label={muted ? t('preview.unmute') : t('preview.mute')}
                    title={muted ? t('preview.unmute') : t('preview.mute')}
                    aria-pressed={muted}
                    className="ui-icon-button"
                >
                    {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
            </div>
        </div>
    );
};

export default PlaylistPreview;
