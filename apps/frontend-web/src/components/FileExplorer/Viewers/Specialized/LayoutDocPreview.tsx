import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import { LAYOUT_COLORS } from './media2/palette';
import { parseIdml, parseSla, wrapText, type LayoutItem, type LayoutSpread } from './media2/layout';
import styles from './LayoutDocPreview.module.css';

interface LayoutDocPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 128 * 1024 * 1024;
const FRAME_COLOR: Record<LayoutItem['kind'], string> = {
    text: LAYOUT_COLORS.textFrame, image: LAYOUT_COLORS.imageFrame, shape: LAYOUT_COLORS.shape, line: LAYOUT_COLORS.line, group: LAYOUT_COLORS.group,
};

const Frame: React.FC<{ item: LayoutItem }> = ({ item }) => {
    const color = FRAME_COLOR[item.kind];
    const { x, y, w, h } = item.box;
    const size = item.size > 0 ? item.size : 10;
    const lines = item.kind === 'text' && item.text ? wrapText(item.text, w, size, Math.max(1, Math.floor(h / (size * 1.2)))) : [];
    return (
        <g transform={`matrix(${item.matrix.join(' ')})`}>
            <path d={item.d} fill="none" stroke={color} strokeWidth={0.75} vectorEffect="non-scaling-stroke" />
            {item.kind === 'image' && <path d={`M${x} ${y}L${x + w} ${y + h}M${x + w} ${y}L${x} ${y + h}`} stroke={color} strokeWidth={0.5} vectorEffect="non-scaling-stroke" />}
            {lines.length > 0 && (
                <text x={x} y={y + size} fontSize={size} fill={LAYOUT_COLORS.ink}>
                    {lines.map((l, i) => <tspan key={i} x={x} dy={i === 0 ? 0 : size * 1.2}>{l}</tspan>)}
                </text>
            )}
        </g>
    );
};

const SpreadView: React.FC<{ spread: LayoutSpread; title: string }> = ({ spread, title }) => {
    const [x0, y0, x1, y1] = spread.bounds;
    const pad = Math.max(x1 - x0, y1 - y0) * 0.02;
    return (
        <svg className={styles.svg} viewBox={`${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`} role="img" aria-label={title}>
            {spread.pages.map((p, i) => (
                <rect key={i} x={p.x} y={p.y} width={p.w} height={p.h} fill={LAYOUT_COLORS.sheet} stroke={LAYOUT_COLORS.sheetEdge} strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {spread.items.map((it, i) => <Frame key={i} item={it} />)}
        </svg>
    );
};

// InDesign IDML and Scribus SLA: the spreads' pages and frames in the page's own
// coordinates (text frames show their text), and the stories' text below.
const LayoutDocPreview: React.FC<LayoutDocPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const [index, setIndex] = useState(0);
    const [showMasters, setShowMasters] = useState(false);
    const result = useMemo(() => {
        if (state.status !== 'ready') return null;
        try {
            const ext = filename.toLowerCase().split('.').pop();
            return { doc: ext === 'sla' ? parseSla(new TextDecoder('utf-8').decode(state.bytes)) : parseIdml(state.bytes) };
        } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [state, filename]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!result) return null;
    if ('error' in result) return <StatusPane tone="error">{t('preview.media2.unreadable', { reason: result.error })}</StatusPane>;
    const { doc } = result;
    const list = showMasters ? doc.masters : doc.spreads;
    const spread = list[Math.min(index, list.length - 1)];
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{doc.format} · {t('preview.media2.layout.spreads', { count: doc.spreads.length })}</span>
                <div className="vw-bar-actions">
                    {doc.masters.length > 0 && (
                        <button type="button" className="ui-tab-btn" aria-pressed={showMasters} onClick={() => { setShowMasters((v) => !v); setIndex(0); }}>
                            {t('preview.media2.layout.masters')}
                        </button>
                    )}
                    {list.length > 1 && (
                        <select className={styles.select} value={Math.min(index, list.length - 1)} onChange={(e) => setIndex(Number(e.target.value))} aria-label={t('preview.media2.layout.spread')} title={t('preview.media2.layout.spread')}>
                            {list.map((s, i) => <option key={i} value={i}>{s.name || `#${i + 1}`}</option>)}
                        </select>
                    )}
                </div>
            </div>
            <div className={`vw-scroll ${styles.body}`}>
                {spread ? <SpreadView spread={spread} title={filename} /> : <StatusPane tone="info">{t('preview.media2.layout.empty')}</StatusPane>}
                {spread && spread.omitted > 0 && <p className="vw-note">{t('preview.media2.layout.omitted', { count: spread.omitted })}</p>}
                {doc.info.length > 0 && (
                    <dl className="vw-kv">
                        {doc.info.map(([k, v]) => (<React.Fragment key={k}><dt className="vw-kv-key">{k}</dt><dd className="vw-kv-value">{v}</dd></React.Fragment>))}
                    </dl>
                )}
                {doc.stories.length > 0 && (
                    <div className={styles.stories}>
                        <h3 className="vw-section">{t('preview.media2.layout.stories', { count: doc.stories.length })}</h3>
                        {doc.stories.slice(0, 60).map((s) => <p key={s.id} className={styles.story}>{s.text}</p>)}
                    </div>
                )}
            </div>
        </div>
    );
};

export default LayoutDocPreview;
