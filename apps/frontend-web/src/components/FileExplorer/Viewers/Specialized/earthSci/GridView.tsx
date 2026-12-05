import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../../common/StatusPane';
import ImageStage from '../../Image/ImageStage';
import { fmtNum, type Grid, type GridLayer } from './types';
import { rampColor, rampCss } from './palette';
import styles from './GridView.module.css';

/** A grid this many cells on its longer side or fewer is drawn as square pixels (a tiny 8x6 field would otherwise be a blurred speck). */
const PIXEL_ART_MAX_CELLS = 256;

interface LoadResult { key: string; grid?: Grid; error?: string }

function drawGrid(grid: Grid): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = grid.width;
    canvas.height = grid.height;
    const data = new Uint8ClampedArray(grid.width * grid.height * 4);
    const span = grid.max - grid.min || 1;
    for (let i = 0; i < grid.values.length; i++) {
        const v = grid.values[i];
        if (Number.isNaN(v)) continue;
        const c = rampColor((v - grid.min) / span);
        data[i * 4] = c[0]; data[i * 4 + 1] = c[1]; data[i * 4 + 2] = c[2]; data[i * 4 + 3] = 255;
    }
    canvas.getContext('2d')?.putImageData(new ImageData(data, grid.width, grid.height), 0, 0);
    return canvas;
}

const LayerView: React.FC<{ layer: GridLayer }> = ({ layer }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState<number[]>(() => layer.dimSizes.map(() => 0));
    const [result, setResult] = useState<LoadResult | null>(null);
    const key = `${layer.id}\u0000${index.join(',')}`;

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const grid = await layer.load(index);
                if (!cancelled) setResult({ key, grid });
            } catch (e) {
                if (!cancelled) setResult({ key, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => { cancelled = true; };
    }, [layer, index, key]);

    const current = result && result.key === key ? result : null;
    const grid = current?.grid ?? null;
    const canvas = useMemo(() => (grid ? drawGrid(grid) : null), [grid]);

    return (
        <div className={styles.layer}>
            {layer.dimSizes.length > 0 && (
                <div className={styles.sliders}>
                    {layer.dimSizes.map((size, k) => size > 1 && (
                        <label key={layer.dimLabels[k] + k} className={styles.slider}>
                            <span className="vw-kv-key">{layer.dimLabels[k]}</span>
                            <input
                                type="range" className={styles.range} min={0} max={size - 1} step={1} value={index[k]}
                                aria-label={layer.dimLabels[k]}
                                onChange={e => setIndex(prev => prev.map((v, j) => (j === k ? Number(e.target.value) : v)))}
                            />
                            <span className="vw-kv-value">{index[k] + 1} / {size}</span>
                        </label>
                    ))}
                </div>
            )}
            <div className={styles.body}>
                <div className={styles.stage}>
                    {!current && <StatusPane tone="loading">{t('preview.earthSci.loadingField')}</StatusPane>}
                    {current?.error && <StatusPane tone="error">{t('preview.earthSci.fieldFailed', { message: current.error })}</StatusPane>}
                    {grid && canvas && (
                        <div className={styles.fill}>
                            <ImageStage source={{ canvas }} width={grid.width} height={grid.height} pixelArt={Math.max(grid.width, grid.height) <= PIXEL_ART_MAX_CELLS} alt={layer.label} info={`${grid.width} x ${grid.height}`} />
                        </div>
                    )}
                </div>
                {grid && (
                    <aside className={styles.legend} aria-label={t('preview.earthSci.legend')}>
                        <span className={styles.legendValue}>{fmtNum(grid.max)}</span>
                        <div className={styles.legendBar} style={{ background: rampCss() }} />
                        <span className={styles.legendValue}>{fmtNum(grid.min)}</span>
                        {layer.unit && <span className={styles.legendUnit}>{layer.unit}</span>}
                    </aside>
                )}
            </div>
        </div>
    );
};

const GridView: React.FC<{ layers: GridLayer[] }> = ({ layers }) => {
    const { t } = useTranslation();
    const [selected, setSelected] = useState(0);
    const layer = layers[Math.min(selected, layers.length - 1)];
    return (
        <div className={styles.root}>
            {layers.length > 1 && (
                <div className={`vw-scroll ${styles.list}`}>
                    <div className="vw-section">{t('preview.earthSci.fields')}<span className={styles.count}>{layers.length.toLocaleString()}</span></div>
                    {layers.map((l, i) => (
                        <button key={l.id} type="button" className={`vw-row${i === selected ? ' is-active' : ''}`} aria-pressed={i === selected} onClick={() => setSelected(i)}>
                            <span className="vw-row-name">{l.label}</span>
                        </button>
                    ))}
                </div>
            )}
            <div className={styles.main}>
                {layer.detail && <div className={styles.detail}>{layer.detail}</div>}
                <LayerView key={layer.id} layer={layer} />
            </div>
        </div>
    );
};

export default GridView;
