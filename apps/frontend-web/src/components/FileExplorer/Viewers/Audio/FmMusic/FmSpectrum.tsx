import React, { useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useElementWidth } from '../../Common/useElementWidth';
import { fitCanvas } from './canvasFit';
import { drawSpectrum, spectrumBars } from './fmDraw';
import { useDevicePixelRatio } from './useDevicePixelRatio';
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
/** The bars and their peaks below this share of the height are nothing. */
const QUIET = 0.01;

const FmSpectrum: React.FC<FmSpectrumProps> = ({ player, silent, reducedMotion }) => {
    const { t } = useTranslation();
    const hostRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(hostRef);
    const bins = useRef<Uint8Array<ArrayBuffer> | null>(null);
    const peaks = useRef<number[]>([]);

    // the loop runs while the song plays, and a moment after it stops (the analyser smooths: the bars fall), and then rests
    const status = useSyncExternalStore(player.subscribe, () => player.getSnapshot().status, () => 'idle');

    // the device pixel ratio changes (a zoom, another monitor) while the spectrum rests: it is made again for the new ratio
    const ratio = useDevicePixelRatio();

    useFrameLoop((_now, dt) => {
        const canvas = canvasRef.current;
        if (!canvas || width <= 0) return true;
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;
        const fitted = fitCanvas(canvas, width, HEIGHT, window.devicePixelRatio);
        ctx.setTransform(fitted.dpr, 0, 0, fitted.dpr, 0, 0);
        const analyser = player.analyser;
        if (!analyser) {
            drawSpectrum(ctx, width, HEIGHT, null, null);
            // no sound here: nothing will come until the engine is up (the status changes then and wakes the loop)
            return false;
        }
        if (!bins.current || bins.current.length !== analyser.frequencyBinCount) bins.current = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(bins.current);
        const bars = spectrumBars(bins.current, BARS, analyser.context.sampleRate);
        if (peaks.current.length !== bars.length) peaks.current = bars.slice();
        peaks.current = bars.map((value, i) => (reducedMotion ? value : Math.max(value, peaks.current[i] - PEAK_FALL_PER_SEC * dt)));
        drawSpectrum(ctx, width, HEIGHT, bars, reducedMotion ? null : peaks.current);
        // stopped, and what is drawn has fallen to nothing: rest
        const playing = player.getSnapshot().status === 'playing';
        return playing || Math.max(...bars, ...peaks.current) > QUIET;
    }, reducedMotion, `${status}:${width}:${ratio}`);

    return (
        <div ref={hostRef} className={styles.spectrum}>
            <canvas ref={canvasRef} aria-hidden="true" className={styles.canvas} style={{ width: `${width}px`, height: `${HEIGHT}px` }} />
            {silent && <span className={styles.none}>{t('preview.fmMusic.noSpectrum')}</span>}
        </div>
    );
};

export default FmSpectrum;
