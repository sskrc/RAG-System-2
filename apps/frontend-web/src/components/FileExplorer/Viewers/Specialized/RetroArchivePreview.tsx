import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { openArchive, type ArchiveRow } from './gameAsset/archive';
import { sizeText, type Io } from './gameAsset/binary';
import { WAD_MAP } from './gameAsset/palette';
import { decodeFlat, decodePatch, paletteGrid, readMapOutline, type MapOutline, type Picture, type Wad } from './gameAsset/wad';
import { useGameFile } from './gameAsset/useGameFile';
import styles from './RetroArchivePreview.module.css';

interface RetroArchivePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

/** Rows drawn at once; the filter narrows the rest. */
const ROW_LIMIT = 2000;

type Detail = { kind: 'map'; outline: MapOutline } | { kind: 'picture'; picture: Picture } | { kind: 'none' };

/** What a WAD lump looks like: the map's outline, a palette, a patch or a flat. */
async function lumpDetail(io: Io, wad: Wad, palette: Uint8Array | null, row: ArchiveRow): Promise<Detail> {
    const lump = row.lump;
    if (!lump) return { kind: 'none' };
    if (lump.kind === 'map' || lump.kind === 'map-part') return { kind: 'map', outline: await readMapOutline(io, wad, lump.map ?? lump.name) };
    if (!palette) return { kind: 'none' };
    if (lump.kind === 'palette') return { kind: 'picture', picture: paletteGrid(palette) };
    if (lump.size === 0 || lump.size > 4 * 1024 * 1024) return { kind: 'none' };
    const bytes = await io.read(lump.offset, lump.offset + lump.size);
    const picture = lump.kind === 'flat' ? decodeFlat(bytes, palette) : decodePatch(bytes, palette);
    return picture ? { kind: 'picture', picture } : { kind: 'none' };
}

const MapCanvas: React.FC<{ outline: MapOutline }> = ({ outline }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        const { lines, twoSided } = outline;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < lines.length; i += 2) {
            if (i % 4 === 0 || i % 4 === 2) { x0 = Math.min(x0, lines[i]); x1 = Math.max(x1, lines[i]); }
            if (i % 4 === 1 || i % 4 === 3) { y0 = Math.min(y0, lines[i]); y1 = Math.max(y1, lines[i]); }
        }
        const W = 900, H = 700, pad = 12;
        canvas.width = W; canvas.height = H;
        ctx.clearRect(0, 0, W, H);
        if (!Number.isFinite(x0)) return;
        const s = Math.min((W - 2 * pad) / Math.max(1, x1 - x0), (H - 2 * pad) / Math.max(1, y1 - y0));
        const px = (x: number) => pad + (x - x0) * s, py = (y: number) => H - pad - (y - y0) * s;
        ctx.lineWidth = 1;
        for (const pass of [1, 0]) {
            ctx.strokeStyle = pass ? WAD_MAP.passable : WAD_MAP.solid;
            ctx.beginPath();
            for (let i = 0; i < twoSided.length; i++) {
                if (twoSided[i] !== pass) continue;
                ctx.moveTo(px(lines[i * 4]), py(lines[i * 4 + 1]));
                ctx.lineTo(px(lines[i * 4 + 2]), py(lines[i * 4 + 3]));
            }
            ctx.stroke();
        }
    }, [outline]);
    return <canvas ref={ref} className={styles.canvas} />;
};

const PictureCanvas: React.FC<{ picture: Picture }> = ({ picture }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        canvas.width = picture.width; canvas.height = picture.height;
        ctx.putImageData(new ImageData(picture.rgba, picture.width, picture.height), 0, 0);
    }, [picture]);
    return <canvas ref={ref} className={`${styles.canvas} ${styles.pixelated}`} />;
};

interface Picked { key: string; detail?: Detail; error?: string }

const RetroArchivePreview: React.FC<RetroArchivePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const load = useMemo(() => (io: Io) => openArchive(io, filename), [filename]);
    const file = useGameFile(fileUuid, shareToken, filename, load);
    const [filter, setFilter] = useState('');
    const [selected, setSelected] = useState<number | null>(null);
    const [picked, setPicked] = useState<Picked | null>(null);
    const archive = file.value;
    const rows = archive?.rows;
    const shown = useMemo(() => {
        if (!rows) return [];
        const q = filter.trim().toLowerCase();
        const out: { row: ArchiveRow; index: number }[] = [];
        for (let i = 0; i < rows.length && out.length < ROW_LIMIT; i++) {
            if (!q || rows[i].name.toLowerCase().includes(q) || rows[i].kind.includes(q)) out.push({ row: rows[i], index: i });
        }
        return out;
    }, [rows, filter]);

    const wad = archive?.wad ?? null;
    const io = file.io;
    const palette = archive?.palette ?? null;
    const selectedRow = selected !== null && rows ? rows[selected] : null;
    const pickKey = `${fileUuid}:${selected}`;
    useEffect(() => {
        if (!wad || !io || !selectedRow) return;
        let cancelled = false;
        lumpDetail(io, wad, palette, selectedRow).then(
            (detail) => { if (!cancelled) setPicked({ key: pickKey, detail }); },
            (e: unknown) => { if (!cancelled) setPicked({ key: pickKey, error: e instanceof Error ? e.message : String(e) }); },
        );
        return () => { cancelled = true; };
    }, [wad, io, palette, selectedRow, pickKey]);

    if (file.error) return <StatusPane tone="error">{t('preview.gameAsset.error', { detail: file.error })}</StatusPane>;
    if (file.loading || !archive) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    const current = picked?.key === pickKey ? picked : null;
    const total = archive.rows.length;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{archive.summary}</span>
                <div className="vw-bar-actions">
                    <input
                        type="search"
                        className={`vw-field ${styles.filter}`}
                        value={filter}
                        placeholder={t('preview.gameAsset.filter')}
                        aria-label={t('preview.gameAsset.filter')}
                        onChange={(e) => setFilter(e.target.value)}
                    />
                </div>
            </div>
            <div className={`vw-shell--row ${styles.main}`}>
                <div className={`vw-scroll ${styles.list}`}>
                    <dl className={`vw-kv ${styles.info}`}>
                        {archive.info.map(([k, v], i) => (
                            <React.Fragment key={i}>
                                <dt className="vw-kv-key">{k}</dt>
                                <dd className={`vw-kv-value ${styles.value}`}>{v}</dd>
                            </React.Fragment>
                        ))}
                    </dl>
                    {archive.note && <p className={styles.note}>{t(`preview.gameAsset.note.${archive.note}`)}</p>}
                    <ul className={styles.rows}>
                        {shown.map(({ row, index }) => (
                            <li key={index}>
                                {wad ? (
                                    <button
                                        type="button"
                                        className={`vw-row ${index === selected ? 'is-active' : ''}`}
                                        aria-pressed={index === selected}
                                        onClick={() => setSelected(index)}
                                    >
                                        <span className="vw-row-name">{row.name}</span>
                                        <span className={styles.kind}>{row.kind}</span>
                                        <span className="vw-row-count">{row.size === undefined ? '' : sizeText(row.size)}</span>
                                    </button>
                                ) : (
                                    <div className={`vw-row ${styles.plain}`}>
                                        <span className="vw-row-name">{row.name}</span>
                                        <span className={styles.kind}>{row.kind}</span>
                                        <span className="vw-row-count">{row.size === undefined ? '' : sizeText(row.size)}</span>
                                    </div>
                                )}
                            </li>
                        ))}
                    </ul>
                    {archive.table && (
                        <table className="vw-table vw-table--numeric">
                            <thead><tr>{archive.table.head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
                            <tbody>{archive.table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
                        </table>
                    )}
                    {(total > shown.length) && <p className={styles.note}>{t('preview.gameAsset.moreRows', { shown: shown.length, total })}</p>}
                </div>
                {wad && (
                    <div className={styles.detail}>
                        {!selectedRow && <p className={styles.note}>{t('preview.gameAsset.pickLump')}</p>}
                        {selectedRow && !current && <p className={styles.note}>{t('preview.loadingPreview')}</p>}
                        {current?.error && <p className={styles.note}>{current.error}</p>}
                        {current?.detail?.kind === 'map' && (
                            <>
                                <MapCanvas outline={current.detail.outline} />
                                <p className={styles.note}>{t('preview.gameAsset.mapSummary', { lines: current.detail.outline.lines.length / 4, things: current.detail.outline.things, sectors: current.detail.outline.sectors })}</p>
                            </>
                        )}
                        {current?.detail?.kind === 'picture' && <PictureCanvas picture={current.detail.picture} />}
                        {current?.detail?.kind === 'none' && <p className={styles.note}>{t('preview.gameAsset.noPicture')}</p>}
                    </div>
                )}
            </div>
        </div>
    );
};


export default RetroArchivePreview;
