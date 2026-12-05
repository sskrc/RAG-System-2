import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image as ImageIcon, Map as MapIcon, Mountain } from 'lucide-react';
import ViewModeTabs from '../Common/ViewModeTabs';
import ImageStage from '../Image/ImageStage';
import StatusPane from '../../../common/StatusPane';
import ExternalServiceUnavailable from '../../../common/ExternalServiceUnavailable';
import { apiFetch, apiFetchOptional, errorMessage } from '../../../../lib/api';
import { formatTileUrl, useExternalService } from '../../../../config';
import { useFileUrls } from '../Common/ShareContext';
import { MAX_ZOOM, MIN_ZOOM, TILE_SIZE, getFitView, project, unproject, visibleTiles } from './geomap/mercator';
import { type DemGrid, epsgFromPrj, looksLikeAsciiGrid, readAsciiGrid, readBilFlt, readHgt, renderDem } from './geo/dem';
import { DEM_RAMP, demRampCss } from './geo/palette';
import { MAX_TEXT_BYTES } from './geo/limits';
import styles from './DemPreview.module.css';

interface DemPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const stemOf = (filename: string) => filename.replace(/\.[^.]+$/, '');
const fmtM = (v: number) => `${Math.round(v * 10) / 10} m`;

interface Loaded { grid: DemGrid; image: { width: number; height: number; rgba: Uint8ClampedArray }; hdr: boolean }

const DemPreview: React.FC<DemPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [mode, setMode] = useState<'image' | 'map'>('image');

    useEffect(() => {
        let cancelled = false;
        const run = async () => {
            setLoaded(null);
            setError(null);
            setMode('image');
            try {
                const lower = filename.toLowerCase();
                const response = await apiFetch(urls.contentUrl(fileUuid));
                const buffer = new Uint8Array(await response.arrayBuffer());
                if (buffer.byteLength > MAX_TEXT_BYTES * 4) throw new Error('too large');
                let grid: DemGrid;
                let hdr = false;
                if (lower.endsWith('.hgt')) {
                    grid = readHgt(buffer, filename);
                } else if (lower.endsWith('.asc')) {
                    if (!looksLikeAsciiGrid(buffer)) throw new Error('ASC: not an ESRI ASCII grid');
                    grid = readAsciiGrid(buffer);
                } else {
                    // .bil / .flt: the header is a sibling file, and so is the projection.
                    const stem = stemOf(filename);
                    const hdrRes = await apiFetchOptional(urls.relativeAssetUrl(fileUuid, `${stem}.hdr`));
                    const hdrText = hdrRes ? await hdrRes.text() : null;
                    hdr = hdrText != null;
                    grid = readBilFlt(buffer, hdrText, lower.endsWith('.flt'));
                    if (grid.extent && !grid.geographic) {
                        const prjRes = await apiFetchOptional(urls.relativeAssetUrl(fileUuid, `${stem}.prj`));
                        const prj = prjRes ? await prjRes.text() : null;
                        // A .prj naming a geographic CRS makes plain degrees of numbers that looked like metres: never the case here (cell < 1 is the test).
                        if (epsgFromPrj(prj) === 4326) grid = { ...grid, geographic: true };
                    }
                }
                if (cancelled) return;
                setLoaded({ grid, image: renderDem(grid, DEM_RAMP), hdr });
            } catch (e) {
                if (cancelled) return;
                setError(e instanceof Error ? e.message : errorMessage(e, 'error'));
            }
        };
        void run();
        return () => { cancelled = true; };
    }, [urls, fileUuid, filename]);

    const canvas = useMemo(() => {
        if (!loaded) return null;
        const c = document.createElement('canvas');
        c.width = loaded.image.width;
        c.height = loaded.image.height;
        c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(loaded.image.rgba), loaded.image.width, loaded.image.height), 0, 0);
        return c;
    }, [loaded]);

    if (error) {
        const key = error === 'hdr-missing' || error === 'hdr-invalid' || error === 'hdr-short' ? `preview.geoExtra.dem.${error}` : null;
        return <StatusPane tone="error">{t('preview.geoExtra.dem.failed')}: {key ? t(key) : error}</StatusPane>;
    }
    if (!loaded || !canvas) return <StatusPane tone="loading">{t('preview.geoExtra.dem.loading')}</StatusPane>;

    const { grid } = loaded;
    const mappable = grid.extent != null && grid.geographic;
    const e = grid.extent;
    return (
        <div className={`vw-shell ${styles.shell}`}>
            <div className={`vw-bar ${styles.header}`}>
                <div className={styles.chips}>
                    <span className={styles.chip}><Mountain size={13} />{grid.format}</span>
                    <span className={styles.chip}>{grid.width} x {grid.height}</span>
                    <span className={styles.chip}>{fmtM(grid.min)} - {fmtM(grid.max)}</span>
                    {e && grid.geographic && (
                        <span className={styles.chip}>{e.south.toFixed(3)}, {e.west.toFixed(3)} - {e.north.toFixed(3)}, {e.east.toFixed(3)}</span>
                    )}
                    {grid.voids > 0 && <span className={styles.chip}>{t('preview.geoExtra.dem.voids', { percent: ((grid.voids / grid.values.length) * 100).toFixed(1) })}</span>}
                </div>
                {mappable && (
                    <ViewModeTabs
                        active={mode}
                        onChange={setMode}
                        items={[
                            { key: 'image', label: <><ImageIcon size={14} />{t('preview.geoExtra.dem.shaded')}</> },
                            { key: 'map', label: <><MapIcon size={14} />{t('preview.geoExtra.dem.onMap')}</> },
                        ]}
                    />
                )}
            </div>
            {!mappable && <p className={styles.note}>{t(grid.extent ? 'preview.geoExtra.dem.noMapProjected' : filename.toLowerCase().endsWith('.hgt') ? 'preview.geoExtra.dem.noMapName' : 'preview.geoExtra.dem.noMapNoExtent')}</p>}
            <div className={styles.body}>
                <div className={styles.stage}>
                    {mode === 'image' || !mappable
                        ? <div className={styles.fill}><ImageStage source={{ canvas }} width={canvas.width} height={canvas.height} alt={filename} info={grid.format} /></div>
                        : <DemOverMap grid={grid} source={canvas} />}
                </div>
                <aside className={styles.legend} aria-label={t('preview.geoExtra.dem.legend')}>
                    <span className={styles.legendValue}>{fmtM(grid.max)}</span>
                    <div className={styles.legendBar} style={{ background: demRampCss() }} />
                    <span className={styles.legendValue}>{fmtM(grid.min)}</span>
                    <span className={styles.legendTitle}>{t('preview.geoExtra.dem.legend')}</span>
                    {grid.facts.map(([k, v]) => (
                        <span key={k} className={styles.legendFact}>{t(`preview.geoExtra.dem.fact.${k}`, { defaultValue: k })}: {v}</span>
                    ))}
                    <span className={styles.legendFact}>{t('preview.geoExtra.dem.cell', { x: grid.cellX.toFixed(1), y: grid.cellY.toFixed(1) })}</span>
                </aside>
            </div>
        </div>
    );
};

/** The shaded relief laid over the basemap, reprojected from degrees to Web Mercator, fitted to the pane. */
const DemOverMap: React.FC<{ grid: DemGrid; source: HTMLCanvasElement }> = ({ grid, source }) => {
    const { t } = useTranslation();
    const tileService = useExternalService('mapTiles');
    const tileTemplate = tileService.available ? tileService.url : null;
    const hostRef = useRef<HTMLDivElement>(null);
    const overlayRef = useRef<HTMLCanvasElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    const [opacity, setOpacity] = useState(0.65);
    const ext = grid.extent!;

    useEffect(() => {
        const node = hostRef.current;
        if (!node) return;
        const update = () => setSize({ width: node.clientWidth, height: node.clientHeight });
        update();
        const observer = new ResizeObserver(update);
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    const view = useMemo(() => (size.width > 0 && size.height > 0
        ? getFitView({ minLat: ext.south, maxLat: ext.north, minLon: ext.west, maxLon: ext.east }, size.width, size.height, 24)
        : null), [size, ext]);

    const geometry = useMemo(() => {
        if (!view) return null;
        const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.zoom));
        const tileZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom)));
        const scale = 2 ** (zoom - tileZoom);
        const c = project(view.centerLat, view.centerLon, tileZoom);
        const topLeft = { x: c.x - size.width / (2 * scale), y: c.y - size.height / (2 * scale) };
        const toScreen = (lat: number, lon: number) => { const p = project(lat, lon, tileZoom); return { x: (p.x - topLeft.x) * scale, y: (p.y - topLeft.y) * scale }; };
        const tiles = tileTemplate
            ? visibleTiles(topLeft, size.width, size.height, scale, tileZoom).map(tile => ({
                key: `${tileZoom}:${tile.x}:${tile.y}`,
                src: formatTileUrl(tileTemplate, { z: tileZoom, x: tile.wrappedX, y: tile.y }),
                left: (tile.x * TILE_SIZE - topLeft.x) * scale,
                top: (tile.y * TILE_SIZE - topLeft.y) * scale,
                size: TILE_SIZE * scale,
            }))
            : [];
        return { tileZoom, scale, topLeft, toScreen, tiles };
    }, [view, size, tileTemplate]);

    useEffect(() => {
        const canvas = overlayRef.current;
        if (!canvas || !geometry) return;
        canvas.width = size.width;
        canvas.height = size.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, size.width, size.height);
        const nw = geometry.toScreen(ext.north, ext.west);
        const se = geometry.toScreen(ext.south, ext.east);
        const rows = Math.max(1, Math.ceil(se.y - nw.y));
        // Mercator rows are not evenly spaced in latitude: one strip per screen row.
        for (let r = 0; r < rows && r < 4096; r += 1) {
            const y = nw.y + r;
            const lat = unproject(0, (y / geometry.scale) + geometry.topLeft.y, geometry.tileZoom).lat;
            const f = (ext.north - lat) / (ext.north - ext.south);
            if (f < 0 || f >= 1) continue;
            const sy = Math.min(source.height - 1, Math.floor(f * source.height));
            ctx.drawImage(source, 0, sy, source.width, 1, nw.x, y, se.x - nw.x, 1.5);
        }
    }, [geometry, size, source, ext]);

    return (
        <div className={styles.mapWrap}>
            <div ref={hostRef} className={`vw-stage ${styles.map}`}>
                {geometry?.tiles.map(tile => (
                    <img key={tile.key} src={tile.src} alt="" className={styles.tile} style={{ left: tile.left, top: tile.top, width: tile.size, height: tile.size }} />
                ))}
                <canvas ref={overlayRef} className={styles.overlay} style={{ opacity }} />
                {!tileService.isLoading && !tileService.available && (
                    <div className={styles.tilesMissing}><ExternalServiceUnavailable service="mapTiles" state={tileService} compact /></div>
                )}
            </div>
            <label className={`vw-plate ${styles.opacity}`}>
                {t('preview.geoExtra.dem.opacity')}
                <input type="range" min={0.1} max={1} step={0.05} value={opacity} onChange={event => setOpacity(Number(event.target.value))} />
            </label>
        </div>
    );
};

export default DemPreview;
