import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Origami } from 'lucide-react';
import ViewModeTabs from '../../Common/ViewModeTabs';
import RawText from './RawText';
import { countByKind, parseFold, type Assignment, type CreasePattern } from './origami';
import styles from './OrigamiView.module.css';

interface OrigamiViewProps {
    first: CreasePattern;
    /** The FOLD text, to read other frames; null for a .cp. */
    foldText: string | null;
    filename: string;
    decode: () => string;
}

const KIND_CLASS: Readonly<Record<Assignment, string>> = {
    B: styles.border,
    M: styles.mountain,
    V: styles.valley,
    F: styles.flat,
    U: styles.unassigned,
    C: styles.unassigned,
    J: styles.unassigned,
};

const LEGEND: Assignment[] = ['B', 'M', 'V', 'F', 'U'];

/** A crease pattern as SVG: borders, mountain folds and valley folds each in their own line. */
const OrigamiView: React.FC<OrigamiViewProps> = ({ first, foldText, filename, decode }) => {
    const { t } = useTranslation();
    const [frame, setFrame] = useState(0);
    const [raw, setRaw] = useState(false);
    const cp = useMemo(() => {
        if (frame === 0 || !foldText) return first;
        try { return parseFold(foldText, frame); } catch { return first; }
    }, [first, foldText, frame]);
    const counts = useMemo(() => countByKind(cp), [cp]);
    const decodeRaw = useCallback(() => decode(), [decode]);

    const box = useMemo(() => {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const c of cp.creases) {
            minX = Math.min(minX, c.x1, c.x2); maxX = Math.max(maxX, c.x1, c.x2);
            minY = Math.min(minY, c.y1, c.y2); maxY = Math.max(maxY, c.y1, c.y2);
        }
        const size = Math.max(maxX - minX, maxY - minY, 1e-9);
        const pad = size * 0.04;
        return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
    }, [cp]);

    // Unassigned and flat creases go under the folds that matter.
    const order: Assignment[] = ['F', 'U', 'C', 'J', 'M', 'V', 'B'];

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Origami size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.hobbyData.origami.count', { n: cp.creases.length })}{cp.title ? ` · ${cp.title}` : ''}</span>
                <div className="vw-bar-actions">
                    {cp.frames > 1 && (
                        <select className="vw-field" value={frame} aria-label={t('preview.hobbyData.origami.frame')} onChange={e => setFrame(Number(e.target.value))}>
                            {Array.from({ length: cp.frames }, (_, i) => <option key={i} value={i}>{t('preview.hobbyData.origami.frameN', { n: i + 1 })}</option>)}
                        </select>
                    )}
                    <ViewModeTabs
                        active={raw ? 'raw' : 'cp'}
                        onChange={k => setRaw(k === 'raw')}
                        items={[{ key: 'cp', label: t('preview.hobbyData.origami.pattern') }, { key: 'raw', label: t('preview.hobbyData.raw') }]}
                    />
                </div>
            </div>
            {raw && <RawText decode={decodeRaw} />}
            {!raw && (
                <div className={styles.body}>
                    <div className={styles.stage}>
                        <svg className={styles.svg} viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} role="img" aria-label={t('preview.hobbyData.origami.pattern')} preserveAspectRatio="xMidYMid meet">
                            {order.map(kind => (
                                <g key={kind} className={KIND_CLASS[kind]}>
                                    {cp.creases.filter(c => c.kind === kind).map((c, i) => (
                                        <line key={i} x1={c.x1} y1={c.y1} x2={c.x2} y2={c.y2} vectorEffect="non-scaling-stroke" />
                                    ))}
                                </g>
                            ))}
                        </svg>
                    </div>
                    <aside className={`vw-scroll ${styles.side}`}>
                        <div className="vw-section">{t('preview.hobbyData.origami.legend')}</div>
                        {LEGEND.filter(k => counts[k] > 0 || k === 'M' || k === 'V').map(k => (
                            <div key={k} className={styles.legendRow}>
                                <svg width="32" height="8" aria-hidden="true"><g className={KIND_CLASS[k]}><line x1="0" y1="4" x2="32" y2="4" /></g></svg>
                                <span>{t(`preview.hobbyData.origami.kind.${k}`)}</span>
                                <span className={styles.count}>{counts[k]}</span>
                            </div>
                        ))}
                        {cp.classes.length > 0 && <div className={styles.note}>{cp.classes.join(', ')}</div>}
                        {cp.info.length > 0 && (
                            <div className="vw-kv">
                                {cp.info.map(([k, v]) => (
                                    <React.Fragment key={k}>
                                        <span className="vw-kv-key">{k.replace(/^(file|frame)_/, '')}</span>
                                        <span className="vw-kv-value">{v}</span>
                                    </React.Fragment>
                                ))}
                            </div>
                        )}
                    </aside>
                </div>
            )}
        </div>
    );
};

export default OrigamiView;
