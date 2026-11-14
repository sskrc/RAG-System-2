import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useElementWidth } from '../../Common/useElementWidth';
import { drawSpectrum, spectrumBars } from './fmDraw';
import { useFrameLoop } from './useFrameLoop';
import type { FmPlayer } from './fmPlayer';
import styles from './FmSpectrum.module.css';

// The spectrum of what is played, from the output's analyser. It exists where there is sound: a silent run has no
// analyser, and says so instead of drawing a flat line that would read as a silent song.

interface FmSpectrumProps {
    player: FmPlayer;
    /** The page has no sound (plain HTTP, no Worklet, or the output failed). */
    silent: boolean;
    reducedMotion: boolean;
}

const HEIGHT = 56;
const BARS = 48;
const PEAK_FALL_PER_SEC = 0.6;

const FmSpectrum: React.FC<FmSpectrumProps> = ({ player, silent, reducedMotion }) => {
    const { t } = useTranslation();
    const hostRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(hostRef);
    const bins = useRef<Uint8Array<ArrayBuffer> | null>(null);
    const peaks = useRef<number[]>([]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || width <= 0) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(HEIGHT * dpr);
    }, [width]);

    useFrameLoop((_now, dt) => {
        const canvas = canvasRef.current;
        const analyser = player.analyser;
        if (!canvas || width <= 0) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (!analyser) {
            drawSpectrum(ctx, width, HEIGHT, null, null);
            return;
        }
        if (!bins.current || bins.current.length !== analyser.frequencyBinCount) bins.current = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(bins.current);
        const bars = spectrumBars(bins.current, BARS, analyser.context.sampleRate);
        if (peaks.current.length !== bars.length) peaks.current = bars.slice();
        peaks.current = bars.map((value, i) => (reducedMotion ? value : Math.max(value, peaks.current[i] - PEAK_FALL_PER_SEC * dt)));
        drawSpectrum(ctx, width, HEIGHT, bars, reducedMotion ? null : peaks.current);
    }, reducedMotion);

    return (
        <div ref={hostRef} className={styles.spectrum}>
            <canvas ref={canvasRef} aria-hidden="true" className={styles.canvas} style={{ width: `${width}px`, height: `${HEIGHT}px` }} />
            {silent && <span className={styles.none}>{t('preview.fmMusic.noSpectrum')}</span>}
        </div>
    );
};

export default FmSpectrum;
