import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Play, Repeat, Square } from 'lucide-react';
import { STAGE } from '../../Common/viewerPalette';
import { ChartCanvas } from './ChartCanvas';
import { clipFrames, clipSeconds, peakOf, peaksOf, type PcmClip } from './pcm';
import { LOOP_BAND, LOOP_EDGE, PLAYHEAD_COLOR, WAVE_CENTRE, WAVE_COLOR } from './palette';
import styles from './ClipPlayer.module.css';

interface ClipPlayerProps {
    clip: PcmClip;
}

const MIN_RATE = 8000;

/** Web Audio takes 8 kHz and up; a slower clip is held sample by sample to reach it. */
function toAudioBuffer(ctx: AudioContext, clip: PcmClip): AudioBuffer {
    const k = clip.sampleRate < MIN_RATE ? Math.ceil(MIN_RATE / clip.sampleRate) : 1;
    const n = clipFrames(clip) * k;
    const buf = ctx.createBuffer(clip.channels.length, Math.max(1, n), clip.sampleRate * k);
    clip.channels.forEach((ch, c) => {
        const dst = buf.getChannelData(c);
        if (k === 1) dst.set(ch);
        else for (let i = 0; i < ch.length; i++) dst.fill(ch[i], i * k, (i + 1) * k);
    });
    return buf;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;

/** Waveform, play / stop, a loop switch (the clip's loop points when it has them) and a position line. */
export const ClipPlayer: React.FC<ClipPlayerProps> = ({ clip }) => {
    const { t } = useTranslation();
    const duration = clipSeconds(clip);
    const hasLoop = clip.loopStart !== undefined && clip.loopEnd !== undefined && clip.loopEnd > clip.loopStart;
    const [loop, setLoop] = useState(hasLoop);
    const [playing, setPlaying] = useState(false);
    const [pos, setPos] = useState(0);
    const [error, setError] = useState(false);
    const ctxRef = useRef<AudioContext | null>(null);
    const srcRef = useRef<AudioBufferSourceNode | null>(null);
    const startedRef = useRef({ at: 0, offset: 0 });
    const frameRef = useRef(0);

    const loopRange = useMemo<[number, number] | null>(() => (hasLoop ? [clip.loopStart! / clip.sampleRate, clip.loopEnd! / clip.sampleRate] : null), [clip, hasLoop]);
    const peaks = useMemo(() => peaksOf(clip, 1200), [clip]);
    const peak = useMemo(() => peakOf(clip), [clip]);

    const halt = useCallback(() => {
        cancelAnimationFrame(frameRef.current);
        const src = srcRef.current;
        srcRef.current = null;
        if (src) { src.onended = null; try { src.stop(); } catch { /* already stopped */ } src.disconnect(); }
        setPlaying(false);
    }, []);

    // A new clip, or leaving: stop what is playing and close the context.
    useEffect(() => () => {
        halt();
        void ctxRef.current?.close();
        ctxRef.current = null;
    }, [clip, halt]);

    const positionNow = useCallback((): number => {
        const ctx = ctxRef.current;
        if (!ctx) return 0;
        let p = startedRef.current.offset + (ctx.currentTime - startedRef.current.at);
        if (srcRef.current?.loop && loopRange && p > loopRange[1]) p = loopRange[0] + ((p - loopRange[0]) % (loopRange[1] - loopRange[0]));
        return Math.min(p, duration);
    }, [duration, loopRange]);

    const start = useCallback((offset: number, looping: boolean) => {
        halt();
        try {
            const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            const ctx = ctxRef.current ?? new Ctor();
            ctxRef.current = ctx;
            void ctx.resume();
            const src = ctx.createBufferSource();
            src.buffer = toAudioBuffer(ctx, clip);
            src.connect(ctx.destination);
            if (looping) {
                src.loop = true;
                src.loopStart = loopRange ? loopRange[0] : 0;
                src.loopEnd = loopRange ? loopRange[1] : duration;
            }
            src.onended = () => { srcRef.current = null; cancelAnimationFrame(frameRef.current); setPlaying(false); setPos(0); };
            const from = Math.min(Math.max(0, offset), Math.max(0, duration - 0.001));
            startedRef.current = { at: ctx.currentTime, offset: from };
            src.start(0, from);
            srcRef.current = src;
            setPlaying(true);
            setError(false);
            const tick = () => { setPos(positionNow()); frameRef.current = requestAnimationFrame(tick); };
            frameRef.current = requestAnimationFrame(tick);
        } catch {
            setError(true);
        }
    }, [clip, duration, halt, loopRange, positionNow]);

    const seek = useCallback((fraction: number) => {
        const p = fraction * duration;
        setPos(p);
        if (playing) start(p, loop);
    }, [duration, loop, playing, start]);

    const toggleLoop = () => {
        const next = !loop;
        setLoop(next);
        if (playing) start(positionNow(), next);
    };

    const draw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number) => {
        const mid = h / 2;
        ctx.strokeStyle = WAVE_CENTRE;
        ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke();
        if (loop && loopRange && duration > 0) {
            const a = (loopRange[0] / duration) * w, b = (loopRange[1] / duration) * w;
            ctx.fillStyle = LOOP_BAND;
            ctx.fillRect(a, 0, Math.max(1, b - a), h);
            ctx.strokeStyle = LOOP_EDGE;
            ctx.beginPath(); ctx.moveTo(a, 0); ctx.lineTo(a, h); ctx.moveTo(b, 0); ctx.lineTo(b, h); ctx.stroke();
        }
        const bins = peaks.length / 2;
        const scale = peak > 0 ? 1 / peak : 1;
        ctx.fillStyle = WAVE_COLOR;
        for (let i = 0; i < bins; i++) {
            const x = (i / bins) * w;
            const lo = peaks[i * 2] * scale, hi = peaks[i * 2 + 1] * scale;
            const y0 = mid - hi * (mid - 2), y1 = mid - lo * (mid - 2);
            ctx.fillRect(x, y0, Math.max(1, w / bins), Math.max(1, y1 - y0));
        }
        if (duration > 0 && (playing || pos > 0)) {
            const x = (pos / duration) * w;
            ctx.strokeStyle = PLAYHEAD_COLOR;
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        }
        ctx.fillStyle = STAGE.ink;
        ctx.font = '10px sans-serif';
        ctx.fillText(clock(0), 4, h - 4);
        ctx.fillText(clock(duration), w - 44, h - 4);
    }, [peaks, peak, loop, loopRange, duration, playing, pos]);

    return (
        <div className={styles.root}>
            <ChartCanvas draw={draw} label={t('preview.audioExtra.waveform')} shape="wave" onSeek={seek} />
            <div className={styles.controls}>
                <button
                    type="button"
                    className="ui-tab-btn"
                    onClick={() => (playing ? halt() : start(pos >= duration ? 0 : pos, loop))}
                    aria-label={playing ? t('preview.audioExtra.stop') : t('preview.audioExtra.play')}
                    title={playing ? t('preview.audioExtra.stop') : t('preview.audioExtra.play')}
                >
                    {playing ? <Square size={13} /> : <Play size={13} />}
                </button>
                <button
                    type="button"
                    className={`ui-tab-btn${loop ? ' is-active' : ''}`}
                    onClick={toggleLoop}
                    aria-pressed={loop}
                    aria-label={t('preview.audioExtra.loop')}
                    title={hasLoop ? t('preview.audioExtra.loopPoints') : t('preview.audioExtra.loopWhole')}
                >
                    <Repeat size={13} />
                </button>
                <span className={styles.time}>{clock(pos)} / {clock(duration)}</span>
                <span className={styles.meta}>
                    {clip.sampleRate} Hz · {t('preview.audioExtra.channelCount', { count: clip.channels.length })} · {t('preview.audioExtra.peak')} {(20 * Math.log10(Math.max(peak, 1e-9))).toFixed(1)} dB
                </span>
                {error && <span className={styles.error}>{t('preview.audioExtra.playFailed')}</span>}
            </div>
        </div>
    );
};

export default ClipPlayer;
