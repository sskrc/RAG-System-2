import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';
import { STAGE } from '../../Common/viewerPalette';
import styles from './FuseMap.module.css';

// The fuse grid of a JEDEC file as a bitmap: one pixel a fuse, a blown (1)
// fuse in ink, an intact one on the ground. The row width is a choice, since a
// fuse list says nothing about the device's own row length.

const WIDTHS = [32, 64, 128, 256, 512, 1024] as const;
const MAX_ZOOM = 16;

const rgbOf = (hex: string): [number, number, number] => [
    parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16),
];

interface FuseMapProps {
    fuses: Uint8Array;
}

const FuseMap: React.FC<FuseMapProps> = ({ fuses }) => {
    const { t } = useTranslation();
    const initial = WIDTHS.find(w => w * w >= fuses.length) ?? WIDTHS[WIDTHS.length - 1];
    const [cols, setCols] = useState<number>(initial);
    const [zoom, setZoom] = useState(Math.max(1, Math.min(6, Math.floor(512 / initial))));
    const [hover, setHover] = useState<number | null>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const rows = Math.ceil(fuses.length / cols);

    const colors = useMemo(() => ({ ground: rgbOf(STAGE.ground), ink: rgbOf(STAGE.ink) }), []);
    useEffect(() => {
        const cv = canvasRef.current;
        const ctx = cv?.getContext('2d');
        if (!cv || !ctx) return;
        cv.width = cols;
        cv.height = rows;
        const img = ctx.createImageData(cols, rows);
        const px = img.data;
        for (let i = 0; i < cols * rows; i++) {
            const c = i < fuses.length && fuses[i] ? colors.ink : colors.ground;
            px[i * 4] = c[0]; px[i * 4 + 1] = c[1]; px[i * 4 + 2] = c[2]; px[i * 4 + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
    }, [fuses, cols, rows, colors]);

    const onMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const r = e.currentTarget.getBoundingClientRect();
        const x = Math.floor((e.clientX - r.left) / zoom);
        const y = Math.floor((e.clientY - r.top) / zoom);
        const i = y * cols + x;
        setHover(x >= 0 && x < cols && i >= 0 && i < fuses.length ? i : null);
    };

    return (
        <div className={styles.root}>
            <div className={styles.bar}>
                <label className="vw-bar-note" htmlFor="fuse-width">{t('preview.embedded.fuseWidth')}</label>
                <select id="fuse-width" className="vw-field" value={cols} onChange={e => setCols(Number(e.target.value))}>
                    {WIDTHS.map(w => <option key={w} value={w}>{w}</option>)}
                </select>
                <button type="button" className="ui-plain-button" onClick={() => setZoom(z => Math.max(1, z - 1))} aria-label={t('preview.embedded.zoomOut')} title={t('preview.embedded.zoomOut')}><Minus size={14} /></button>
                <span className="vw-bar-note">×{zoom}</span>
                <button type="button" className="ui-plain-button" onClick={() => setZoom(z => Math.min(MAX_ZOOM, z + 1))} aria-label={t('preview.embedded.zoomIn')} title={t('preview.embedded.zoomIn')}><Plus size={14} /></button>
                <span className={`vw-bar-note ${styles.readout}`}>
                    {hover === null ? t('preview.embedded.fuseTotal', { count: fuses.length }) : t('preview.embedded.fuseAt', { index: hover, value: fuses[hover], row: Math.floor(hover / cols), col: hover % cols })}
                </span>
            </div>
            <div className={`vw-scroll ${styles.stage}`}>
                <canvas
                    ref={canvasRef}
                    className={styles.canvas}
                    style={{ width: cols * zoom, height: rows * zoom }}
                    onMouseMove={onMove}
                    onMouseLeave={() => setHover(null)}
                    role="img"
                    aria-label={t('preview.embedded.fuseMap')}
                />
            </div>
        </div>
    );
};

export default FuseMap;
