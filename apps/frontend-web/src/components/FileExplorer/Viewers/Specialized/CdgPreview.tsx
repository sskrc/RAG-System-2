import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pause, Play } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { useFileUrls } from '../Common/ShareContext';
import { CDG_HEIGHT, CDG_PACKETS_PER_SECOND, CDG_WIDTH, CdgDecoder } from './chartScore/cdg';
import { useFileBytes } from '../Common/useFileLoad';
import { TEXT_LIMIT } from './chartScore/limits';
import styles from './CdgPreview.module.css';

// CD+G karaoke graphics: the 24-byte packets decoded into the 300 x 216 screen and played at
// 300 packets a second. A sound file with the same name next to it (.mp3 .ogg .wav .flac .m4a)
// is played along and sets the clock; without one the screen runs on its own clock.

interface CdgPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const AUDIO_EXTENSIONS = ['mp3', 'ogg', 'wav', 'flac', 'm4a', 'opus'];

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const CdgPreview: React.FC<CdgPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const file = useFileBytes(urls.contentUrl(fileUuid), TEXT_LIMIT);
    const bytes = file.status === 'ready' ? file.bytes : null;
    const decoder = useMemo(() => (bytes ? new CdgDecoder(bytes) : null), [bytes]);
    const [playing, setPlaying] = useState(false);
    const [time, setTime] = useState(0);
    const [audio, setAudio] = useState<{ key: string; url: string | null } | null>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const audioRef = useRef<HTMLAudioElement>(null);
    const imageRef = useRef<ImageData | null>(null);
    const clockRef = useRef({ base: 0, wall: 0 });
    const timeRef = useRef(0);

    // The sound file next to the graphics, when there is one.
    const stem = filename.replace(/\.[^.]+$/, '');
    const audioKey = `${fileUuid}|${shareToken ?? ''}`;
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            for (const ext of AUDIO_EXTENSIONS) {
                const url = urls.relativeAssetUrl(fileUuid, `${stem}.${ext}`);
                try {
                    await fetchHead(url, 1, { signal });
                    if (!signal.aborted) setAudio({ key: audioKey, url });
                    return;
                } catch {
                    if (signal.aborted) return;
                    // not there: try the next extension
                }
            }
            setAudio({ key: audioKey, url: null });
        })();
        return () => controller.abort();
    }, [urls, fileUuid, stem, audioKey]);
    const audioUrl = audio?.key === audioKey ? audio.url : null;

    const paint = useCallback((seconds: number) => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!decoder || !canvas || !ctx) return;
        decoder.seek(seconds * CDG_PACKETS_PER_SECOND);
        imageRef.current ??= ctx.createImageData(CDG_WIDTH, CDG_HEIGHT);
        decoder.paint(imageRef.current.data);
        ctx.putImageData(imageRef.current, 0, 0);
    }, [decoder]);

    const seek = useCallback((seconds: number) => {
        timeRef.current = seconds;
        clockRef.current = { base: seconds, wall: performance.now() };
        if (audioRef.current) audioRef.current.currentTime = seconds;
        paint(seconds);
        setTime(seconds);
    }, [paint]);

    useEffect(() => { paint(0); }, [paint]);

    useEffect(() => {
        if (!playing || !decoder) return;
        const el = audioRef.current;
        const hasAudio = Boolean(el && audioUrl);
        if (hasAudio && el) void el.play().catch(() => undefined);
        clockRef.current = { base: timeRef.current, wall: performance.now() };
        let frame = 0;
        let lastShown = 0;
        const tick = (now: number) => {
            const t0 = hasAudio && el ? el.currentTime : clockRef.current.base + (now - clockRef.current.wall) / 1000;
            if (t0 >= decoder.seconds) {
                timeRef.current = decoder.seconds;
                paint(decoder.seconds);
                setTime(decoder.seconds);
                setPlaying(false);
                return;
            }
            timeRef.current = t0;
            paint(t0);
            if (now - lastShown > 100) { lastShown = now; setTime(t0); }
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => {
            cancelAnimationFrame(frame);
            if (hasAudio && el) el.pause();
        };
    }, [playing, decoder, audioUrl, paint]);

    if (file.status === 'error') return <StatusPane tone="error">{file.message}</StatusPane>;
    if (file.status === 'loading' || !decoder) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (decoder.packets === 0 || decoder.graphicsPackets() === 0) {
        return <StatusPane tone="error">{t('preview.chartScore.cdgInvalid')}</StatusPane>;
    }

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.chartScore.cdgSummary', { packets: decoder.packets, length: clock(decoder.seconds) })}
                    {audioUrl ? ` / ${t('preview.chartScore.cdgAudio', { name: `${stem}` })}` : ` / ${t('preview.chartScore.cdgSilent')}`}
                </span>
            </div>
            <div className={styles.stage}>
                <canvas ref={canvasRef} className={styles.screen} width={CDG_WIDTH} height={CDG_HEIGHT} role="img" aria-label={t('preview.chartScore.cdgScreen')} />
            </div>
            <div className={styles.controls}>
                <button
                    type="button"
                    className="ui-tab-btn"
                    aria-label={playing ? t('preview.chartScore.pause') : t('preview.chartScore.play')}
                    title={playing ? t('preview.chartScore.pause') : t('preview.chartScore.play')}
                    aria-pressed={playing}
                    onClick={() => {
                        if (!playing && time >= decoder.seconds) seek(0);
                        setPlaying(p => !p);
                    }}
                >
                    {playing ? <Pause size={14} /> : <Play size={14} />}
                </button>
                <input
                    type="range"
                    className={styles.slider}
                    min={0}
                    max={Math.max(1, decoder.seconds)}
                    step={0.1}
                    value={time}
                    aria-label={t('preview.chartScore.position')}
                    onChange={(e) => seek(Number(e.target.value))}
                />
                <span className={styles.time}>{clock(time)} / {clock(decoder.seconds)}</span>
            </div>
            {audioUrl && <audio ref={audioRef} src={audioUrl} preload="auto" />}
            {file.truncated && <div className="vw-notice-bar">{t('preview.chartScore.truncated')}</div>}
        </div>
    );
};

export default CdgPreview;
