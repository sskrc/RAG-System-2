import React, { memo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';
import { useElementWidth } from '../Common/useElementWidth';
import type { Role, Scene, SceneItem } from './industrial/types';
import styles from './IndustrialScene.module.css';

interface IndustrialSceneProps {
    scenes: Scene[];
    /** Notes under the toolbar (a drawing that was cut short). */
    notes?: string[];
}

const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

const ROLE_CLASS: Record<Role, string> = {
    ink: styles.ink, wire: styles.wire, body: styles.body, pin: styles.pin, power: styles.power, port: styles.port, sheet: styles.sheet,
    muted: styles.muted, top: styles.top, bottom: styles.bottom, silk: styles.silk, via: styles.via, outline: styles.outline, warn: styles.warn,
};

const ItemView: React.FC<{ item: SceneItem }> = ({ item }) => {
    const role = ROLE_CLASS[item.r];
    switch (item.t) {
        case 'line':
            return <line className={`${styles.stroke} ${role}`} x1={item.x1} y1={item.y1} x2={item.x2} y2={item.y2} strokeWidth={item.w ?? 1} />;
        case 'poly': {
            const pts = item.closed ? [...item.pts, item.pts[0], item.pts[1]] : item.pts;
            return <polyline className={`${item.fill ? styles.filled : styles.stroke} ${role}`} points={pts.join(' ')} strokeWidth={item.w ?? 1} />;
        }
        case 'rect':
            return <rect className={`${item.fill ? styles.filled : styles.stroke} ${role}`} x={item.x} y={item.y} width={item.w} height={item.h} />;
        case 'ellipse':
            return <ellipse className={`${item.fill ? styles.filled : styles.stroke} ${role}`} cx={item.cx} cy={item.cy} rx={item.rx} ry={item.ry} />;
        default:
            return (
                <text
                    className={`${styles.text} ${role}`}
                    x={item.x}
                    y={item.y}
                    fontSize={item.size}
                    textAnchor={item.anchor ?? 'start'}
                    transform={item.rot ? `rotate(${item.rot} ${item.x} ${item.y})` : undefined}
                >
                    {item.s}
                </text>
            );
    }
};

/** The drawing is made of thousands of items and does not change while it is on screen: draw it once per scene. */
const SceneSvg = memo(function SceneSvg({ scene, width }: { scene: Scene; width: number }) {
    const height = (width * scene.height) / scene.width;
    return (
        <svg className={styles.svg} width={width} height={height} viewBox={`${scene.x} ${scene.y} ${scene.width} ${scene.height}`} role="img" aria-label={scene.name}>
            {scene.items.map((item, i) => <ItemView key={i} item={item} />)}
        </svg>
    );
});

/** Diagrams of a file: one at a time, chosen from a list, with zoom. */
const IndustrialScene: React.FC<IndustrialSceneProps> = ({ scenes, notes }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const [zoom, setZoom] = useState(3);
    const canvasRef = useRef<HTMLDivElement>(null);
    const boxWidth = useElementWidth(canvasRef);
    const scene = scenes[Math.min(index, scenes.length - 1)];
    // 1x is the drawing fitted to the width of the pane (never enlarged past 1.5 px per unit).
    const fit = boxWidth > 0 ? Math.min(1.5, Math.max(0.05, (boxWidth - 24) / scene.width)) : 1;
    const width = Math.max(40, scene.width * fit * ZOOMS[zoom]);

    return (
        <div className={styles.root}>
            <div className={styles.toolbar}>
                {scenes.length > 1 && (
                    <div className={styles.names}>
                        {scenes.map((s, i) => (
                            <button
                                key={`${s.name}-${i}`}
                                type="button"
                                className={`vw-row ${styles.row}${i === index ? ' is-active' : ''}`}
                                aria-pressed={i === index}
                                onClick={() => setIndex(i)}
                            >
                                <span className="vw-row-name">{s.name}</span>
                                {s.count !== undefined && <span className="vw-row-count">{s.count}</span>}
                            </button>
                        ))}
                    </div>
                )}
                <div className={styles.zoom}>
                    <button type="button" className="ui-tab-btn" aria-label={t('preview.industrial.zoomOut')} title={t('preview.industrial.zoomOut')} disabled={zoom === 0} onClick={() => setZoom(z => Math.max(0, z - 1))}>
                        <Minus size={13} />
                    </button>
                    <button type="button" className="ui-tab-btn" aria-label={t('preview.industrial.zoomIn')} title={t('preview.industrial.zoomIn')} disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(z => Math.min(ZOOMS.length - 1, z + 1))}>
                        <Plus size={13} />
                    </button>
                </div>
            </div>
            {notes?.map(n => <div key={n} className={styles.note}>{t(`preview.industrial.note.${n}`, { defaultValue: n })}</div>)}
            <div ref={canvasRef} className={`vw-scroll ${styles.canvas}`}>
                <SceneSvg scene={scene} width={width} />
            </div>
        </div>
    );
};

export default IndustrialScene;
