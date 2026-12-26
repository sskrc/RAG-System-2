import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelRight } from 'lucide-react';
import type * as AT from '@coderline/alphatab';
import { useFileUrls } from '../Common/ShareContext';
import ViewerPanel from '../Common/ViewerPanel';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import AnimControls from './animScore/AnimControls';
import { useFileBytes } from '../Common/useFileLoad';
import styles from './GuitarProPreview.module.css';
import './GuitarProPreview.skin.css';

/** alphaTab holds the score and its rendering in memory; a Guitar Pro file is a few hundred KB, a big one a few MB. */
const MAX_SCORE_BYTES = 32 * 1024 * 1024;
const FONT_DIRECTORY = '/libs/alphatab/font/';
const SOUND_FONT = '/libs/alphatab/soundfont/sonivox.sf3';
// Loaded by URL, not bundled: the worker and the audio worklet it starts are found next to the module (public/libs/alphatab/README.md).
const ALPHATAB_MODULE = '/libs/alphatab/alphaTab.min.mjs';

type Profile = 'default' | 'tab' | 'score';

interface TrackInfo {
    index: number;
    name: string;
}

interface ScoreInfo {
    title: string;
    artist: string;
    album: string;
    tempo: number;
    tracks: TrackInfo[];
}

const clock = (ms: number): string => {
    const total = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

interface GuitarProPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const GuitarProBody: React.FC<{ bytes: Uint8Array; filename: string }> = ({ bytes, filename }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const viewportRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);
    const [api, setApi] = useState<AT.AlphaTabApi | null>(null);
    const [score, setScore] = useState<ScoreInfo | null>(null);
    const [selected, setSelected] = useState<number[]>([0]);
    const [profile, setProfile] = useState<Profile>('default');
    const [rendering, setRendering] = useState(true);
    const [error, setError] = useState(false);
    const [ready, setReady] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [position, setPosition] = useState({ time: 0, end: 0 });
    const [loop, setLoop] = useState(false);
    const [speed, setSpeed] = useState(1);

    useEffect(() => {
        const host = hostRef.current;
        const viewport = viewportRef.current;
        if (!host || !viewport) return;
        let cancelled = false;
        let created: AT.AlphaTabApi | null = null;
        (async () => {
            try {
                const at = (await import(/* @vite-ignore */ ALPHATAB_MODULE)) as typeof AT;
                if (cancelled) return;
                // The notation is drawn in the page's own ink: the tokens are hex or rgba, which alphaTab reads.
                const ink = getComputedStyle(host);
                const color = (name: string) => ink.getPropertyValue(name).trim();
                const a = new at.AlphaTabApi(host, {
                    core: { fontDirectory: FONT_DIRECTORY },
                    display: {
                        resources: {
                            mainGlyphColor: color('--text-primary'),
                            secondaryGlyphColor: color('--text-muted'),
                            staffLineColor: color('--text-muted'),
                            barSeparatorColor: color('--text-muted'),
                            barNumberColor: color('--text-muted'),
                            scoreInfoColor: color('--text-primary'),
                        },
                    },
                    player: { enablePlayer: true, soundFont: SOUND_FONT, scrollElement: viewport },
                });
                created = a;
                a.scoreLoaded.on((s) => {
                    if (cancelled) return;
                    setScore({
                        title: s.title,
                        artist: s.artist,
                        album: s.album,
                        tempo: s.tempo,
                        tracks: s.tracks.map((track) => ({ index: track.index, name: track.name })),
                    });
                    setSelected([0]);
                });
                a.renderStarted.on(() => { if (!cancelled) setRendering(true); });
                a.renderFinished.on(() => { if (!cancelled) setRendering(false); });
                a.error.on(() => { if (!cancelled) setError(true); });
                a.playerReady.on(() => { if (!cancelled) setReady(true); });
                a.playerStateChanged.on((e) => { if (!cancelled) setPlaying(e.state === 1); });
                a.playerPositionChanged.on((e) => { if (!cancelled) setPosition({ time: e.currentTime, end: e.endTime }); });
                setApi(a);
                a.load(bytes.slice());
            } catch {
                if (!cancelled) setError(true);
            }
        })();
        return () => {
            cancelled = true;
            created?.destroy();
        };
    }, [bytes]);

    useEffect(() => {
        if (!api) return;
        const wanted = profile === 'tab' ? 3 : profile === 'score' ? 2 : 0;
        if (api.settings.display.staveProfile === wanted) return;
        api.settings.display.staveProfile = wanted;
        api.updateSettings();
        api.render();
    }, [api, profile]);

    useEffect(() => {
        if (!api) return;
        api.isLooping = loop;
        api.playbackSpeed = speed;
    }, [api, loop, speed]);

    const toggleTrack = (index: number) => {
        if (!api?.score) return;
        const next = selected.includes(index) ? selected.filter((i) => i !== index) : [...selected, index].sort((x, y) => x - y);
        if (next.length === 0) return;
        const tracks = api.score.tracks;
        setSelected(next);
        api.renderTracks(next.map((i) => tracks[i]));
    };

    const profileItems: { key: Profile; label: string }[] = [
        { key: 'default', label: t('preview.animScore.profileAuto') },
        { key: 'tab', label: t('preview.animScore.profileTab') },
        { key: 'score', label: t('preview.animScore.profileScore') },
    ];

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <span className="vw-bar-title">{score?.title || filename}</span>
                {score?.artist && <span className="vw-bar-note">{score.artist}</span>}
                <div className="vw-bar-tabs">
                    <ViewModeTabs active={profile} items={profileItems} onChange={setProfile} />
                </div>
                <div className="vw-bar-actions">
                    <button
                        type="button"
                        className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}
                        onClick={panel.toggle}
                        aria-expanded={panel.open}
                        aria-label={t('preview.animScore.togglePanel')}
                        title={t('preview.animScore.togglePanel')}
                    >
                        <PanelRight size={14} />
                    </button>
                </div>
            </div>
            <div className={styles.body}>
                <div ref={viewportRef} className={`vw-paper ${styles.viewport}`}>
                    <div ref={hostRef} className={`gp-score ${styles.score}`} />
                    {error && (
                        <div className={styles.overlay}>
                            <StatusPane tone="error">{t('preview.animScore.scoreFailed')}</StatusPane>
                        </div>
                    )}
                    {!error && rendering && (
                        <div className={styles.overlay}>
                            <StatusPane tone="loading" filled={false}>{t('preview.animScore.rendering')}</StatusPane>
                        </div>
                    )}
                </div>
                {panel.open && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        {score && (
                            <>
                                <div className="vw-section">{t('preview.animScore.info')}</div>
                                <dl className="vw-kv">
                                    {score.title && <><dt className="vw-kv-key">{t('preview.animScore.songTitle')}</dt><dd className="vw-kv-value">{score.title}</dd></>}
                                    {score.artist && <><dt className="vw-kv-key">{t('preview.animScore.artist')}</dt><dd className="vw-kv-value">{score.artist}</dd></>}
                                    {score.album && <><dt className="vw-kv-key">{t('preview.animScore.album')}</dt><dd className="vw-kv-value">{score.album}</dd></>}
                                    <dt className="vw-kv-key">{t('preview.animScore.tempo')}</dt>
                                    <dd className="vw-kv-value">{Math.round(score.tempo)} BPM</dd>
                                </dl>
                                <div className="vw-section">{t('preview.animScore.tracks')}<span>{score.tracks.length}</span></div>
                                {score.tracks.map((track) => (
                                    <div key={track.index} className="vw-row">
                                        <button
                                            type="button"
                                            className={`ui-plain-button ${styles.rowButton}`}
                                            aria-pressed={selected.includes(track.index)}
                                            onClick={() => toggleTrack(track.index)}
                                        >
                                            <span className="vw-row-name">{track.name || `${t('preview.animScore.track')} ${track.index + 1}`}</span>
                                        </button>
                                    </div>
                                ))}
                            </>
                        )}
                    </ViewerPanel>
                )}
            </div>
            <AnimControls
                playing={playing}
                disabled={!ready}
                onToggle={() => api?.playPause()}
                seek={{ value: position.time, max: position.end, onChange: (v) => { if (api) api.timePosition = v; } }}
                readout={`${clock(position.time)} / ${clock(position.end)}`}
                loop={{ value: loop, onChange: setLoop }}
                speed={{ value: speed, onChange: setSpeed }}
            />
        </div>
    );
};

const GuitarProPreview: React.FC<GuitarProPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const file = useFileBytes(urls.contentUrl(fileUuid), MAX_SCORE_BYTES);
    if (file.status === 'loading') return <StatusPane tone="loading">{t('preview.animScore.parsing')}</StatusPane>;
    if (file.status === 'error' || file.truncated) {
        return <StatusPane tone="error">{file.status === 'ready' ? t('preview.animScore.tooLarge') : t('preview.animScore.loadFailed')}</StatusPane>;
    }
    return <GuitarProBody key={`${fileUuid}|${shareToken ?? ''}`} bytes={file.bytes} filename={filename} />;
};

export default GuitarProPreview;
