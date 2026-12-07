import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { describeGameData } from './gameData/describe';
import { LAYOUT_COLORS, tileColor } from './gameData/palette';
import type { Drawing, GamePicture, GameReport, GameSection } from './gameData/types';
import { useGameFile } from './gameAsset/useGameFile';
import type { Io } from './gameAsset/binary';
import TreeView from './TreeView';
import styles from './GameDataPreview.module.css';

interface GameDataPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

/** A decoded icon (scaled up in whole steps) or a stored PNG/JPEG, which the browser decodes straight onto the canvas (no object URL to revoke). */
const PictureTile: React.FC<{ picture: GamePicture }> = ({ picture }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const px = picture.pixels;
    const enc = picture.encoded;
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return undefined;
        if (px) {
            canvas.width = px.width; canvas.height = px.height;
            ctx.putImageData(new ImageData(px.rgba, px.width, px.height), 0, 0);
            return undefined;
        }
        if (!enc) return undefined;
        let cancelled = false;
        createImageBitmap(new Blob([enc.bytes as BlobPart], { type: enc.mime })).then(
            (bitmap) => {
                if (!cancelled) { canvas.width = bitmap.width; canvas.height = bitmap.height; ctx.drawImage(bitmap, 0, 0); }
                bitmap.close();
            },
            () => { /* a picture the browser cannot decode stays blank */ },
        );
        return () => { cancelled = true; };
    }, [px, enc]);
    return (
        <figure className={styles.tile}>
            <canvas
                ref={ref}
                className={px ? styles.icon : styles.stored}
                style={px ? { width: px.width * Math.max(1, Math.floor(192 / px.width)) } : undefined}
                role="img"
                aria-label={picture.caption}
            />
            <figcaption className={styles.caption}>{picture.caption}</figcaption>
        </figure>
    );
};

const DrawingCanvas: React.FC<{ drawing: Drawing; label: string }> = ({ drawing, label }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        if (drawing.type === 'grid') {
            canvas.width = drawing.width; canvas.height = drawing.height;
            const img = ctx.createImageData(drawing.width, drawing.height);
            for (let i = 0; i < drawing.cells.length; i++) {
                const [r, g, b] = tileColor(drawing.cells[i]);
                img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255;
            }
            ctx.putImageData(img, 0, 0);
            return;
        }
        const s = drawing.segments;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < s.length; i += 2) {
            if (i % 4 === 0) { x0 = Math.min(x0, s[i], s[i + 2]); x1 = Math.max(x1, s[i], s[i + 2]); }
            else { y0 = Math.min(y0, s[i], s[i + 1]); y1 = Math.max(y1, s[i], s[i + 1]); }
        }
        const W = 1000, pad = 16;
        const scale = (W - 2 * pad) / Math.max(1e-6, x1 - x0);
        const H = Math.min(900, Math.max(200, Math.ceil((y1 - y0) * scale + 2 * pad)));
        canvas.width = W; canvas.height = H;
        ctx.fillStyle = LAYOUT_COLORS.ground;
        ctx.fillRect(0, 0, W, H);
        if (!Number.isFinite(x0)) return;
        const k = Math.min(scale, (H - 2 * pad) / Math.max(1e-6, y1 - y0));
        const inks = [LAYOUT_COLORS.track, LAYOUT_COLORS.turnout, LAYOUT_COLORS.other];
        ctx.lineWidth = 1.5;
        for (let kind = 0; kind < 3; kind++) {
            ctx.strokeStyle = inks[kind];
            ctx.beginPath();
            for (let i = 0; i < drawing.kinds.length; i++) {
                if (drawing.kinds[i] !== kind) continue;
                ctx.moveTo(pad + (s[i * 4] - x0) * k, H - pad - (s[i * 4 + 1] - y0) * k);
                ctx.lineTo(pad + (s[i * 4 + 2] - x0) * k, H - pad - (s[i * 4 + 3] - y0) * k);
            }
            ctx.stroke();
        }
    }, [drawing]);
    return <canvas ref={ref} className={drawing.type === 'grid' ? styles.grid : styles.plan} role="img" aria-label={label} />;
};

const SectionView: React.FC<{ section: GameSection }> = ({ section }) => {
    const { t } = useTranslation();
    if (section.kind === 'strip') return null;
    const title = section.title ? t(`preview.gameData.section.${section.title.replace(/ /g, '_')}`, { defaultValue: section.title }) : null;
    return (
        <section className={styles.section}>
            {title && <h3 className="vw-section">{title}</h3>}
            {section.kind === 'kv' && (
                <dl className="vw-kv">
                    {section.rows.map(([k, v], i) => (
                        <React.Fragment key={i}>
                            <dt className="vw-kv-key">{k}</dt>
                            <dd className={`vw-kv-value ${styles.value}`}>{v}</dd>
                        </React.Fragment>
                    ))}
                </dl>
            )}
            {section.kind === 'table' && (
                <>
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>{section.head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
                        <tbody>{section.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={styles.cell}>{c}</td>)}</tr>)}</tbody>
                    </table>
                    {(section.total ?? section.rows.length) > section.rows.length && (
                        <p className={styles.more}>{t('preview.gameAsset.moreRows', { shown: section.rows.length, total: section.total })}</p>
                    )}
                </>
            )}
            {section.kind === 'text' && <pre className={`vw-code ${styles.text}`}>{section.text}</pre>}
            {section.kind === 'tree' && <TreeView root={section.root} />}
            {section.kind === 'pictures' && <div className={styles.tiles}>{section.pictures.map((p, i) => <PictureTile key={i} picture={p} />)}</div>}
            {section.kind === 'drawing' && <DrawingCanvas drawing={section.drawing} label={title ?? ''} />}
        </section>
    );
};

type Tab = 'report' | 'source';

const GameDataPreview: React.FC<GameDataPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const load = useMemo(() => (io: Io): Promise<GameReport> => describeGameData(io, filename), [filename]);
    const file = useGameFile(fileUuid, shareToken, filename, load);
    const [tab, setTab] = useState<Tab>('report');
    if (file.error) return <StatusPane tone="error">{t('preview.gameAsset.error', { detail: file.error })}</StatusPane>;
    if (file.loading || !file.value) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    const report = file.value;
    const source = report.source;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{report.summary}</span>
                {source !== undefined && (
                    <div className="vw-bar-actions">
                        <ViewModeTabs
                            active={tab}
                            onChange={setTab}
                            items={[{ key: 'report', label: t('preview.gameAsset.tabReport') }, { key: 'source', label: t('preview.gameAsset.tabSource') }]}
                        />
                    </div>
                )}
            </div>
            {tab === 'source' && source !== undefined
                ? <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{source.slice(0, 2_000_000)}</pre>
                : (
                    <div className={`vw-scroll ${styles.body}`}>
                        {report.note && <p className={styles.note}>{t(`preview.gameData.note.${report.note}`)}</p>}
                        {report.sections.map((s, i) => <SectionView key={i} section={s} />)}
                    </div>
                )}
        </div>
    );
};

export default GameDataPreview;
