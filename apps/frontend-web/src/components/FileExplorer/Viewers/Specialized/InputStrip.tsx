import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { StripRow } from './gameAsset/report';
import { INPUT_STRIP } from './gameAsset/palette';
import styles from './InputStrip.module.css';

interface InputStripProps {
    frames: number;
    rows: StripRow[];
}

const WIDTH = 1200;
const ROW_HEIGHT = 12;

/** One row of the strip: a pixel column holds the frames that fall in it, lit when any of them has the button down. */
const StripRowCanvas: React.FC<{ frames: number; row: StripRow }> = ({ frames, row }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const w = Math.max(1, Math.min(WIDTH, frames));
        canvas.width = w;
        canvas.height = ROW_HEIGHT;
        ctx.fillStyle = INPUT_STRIP.off;
        ctx.fillRect(0, 0, w, ROW_HEIGHT);
        ctx.fillStyle = INPUT_STRIP.on;
        for (let x = 0; x < w; x++) {
            const from = Math.floor((x * frames) / w), to = Math.max(from + 1, Math.floor(((x + 1) * frames) / w));
            for (let f = from; f < to; f++) {
                if (row.bits[f]) { ctx.fillRect(x, 0, 1, ROW_HEIGHT); break; }
            }
        }
    }, [frames, row]);
    return <canvas ref={ref} className={styles.row} role="img" aria-label={row.label} />;
};

/** Controller input over time: a row per button, frames left to right. */
const InputStrip: React.FC<InputStripProps> = ({ frames, rows }) => {
    const { t } = useTranslation();
    return (
        <div className={styles.strip}>
            {rows.map((row) => (
                <React.Fragment key={row.label}>
                    <span className={styles.label}>{row.label}</span>
                    <StripRowCanvas frames={frames} row={row} />
                </React.Fragment>
            ))}
            <span />
            <span className={styles.axis}>
                <span>0</span>
                <span>{t('preview.gameAsset.frames', { count: frames })}</span>
            </span>
        </div>
    );
};

export default InputStrip;
