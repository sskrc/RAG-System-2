import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { apiFetch } from '../../../../lib/api';
import { useFileUrls } from '../Common/ShareContext';
import { readAll, utf8, type Io } from './gameAsset/binary';
import { drawLdtkLevel, drawTmx, ldtkExtent, tmxExtent, type TileSource } from './gameAsset/tileDraw';
import { parseLdtk, parseTmx, parseTsx, type LdtkProject, type TmxMap, type Tileset } from './gameAsset/tiled';
import { useGameFile } from './gameAsset/useGameFile';
import styles from './TileMapPreview.module.css';

interface TileMapPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Parsed = { kind: 'tmx'; map: TmxMap } | { kind: 'ldtk'; project: LdtkProject };

const MAX_TEXT = 128 * 1024 * 1024;

async function loadTileMap(io: Io, ext: string): Promise<Parsed> {
    const text = utf8(await readAll(io, MAX_TEXT));
    return ext === 'ldtk' ? { kind: 'ldtk', project: parseLdtk(text) } : { kind: 'tmx', map: parseTmx(text) };
}

/** `a/b` + `../c.png` -> `a/c.png`; the folder of the file that holds the reference is `dir`. */
function joinPath(dir: string, rel: string): string {
    const out: string[] = [];
    for (const part of `${dir}/${rel}`.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..' && out.length && out[out.length - 1] !== '..') out.pop();
        else out.push(part);
    }
    return out.join('/');
}

const dirOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

interface Assets { key: string; sources: TileSource[]; images: Map<number, ImageBitmap | null> }

const TileMapPreview: React.FC<TileMapPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    const load = useMemo(() => (io: Io) => loadTileMap(io, ext), [ext]);
    const file = useGameFile(fileUuid, shareToken, load);
    const [assets, setAssets] = useState<Assets | null>(null);
    const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
    const [levelIndex, setLevelIndex] = useState(0);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const parsed = file.value;
    const assetKey = `${fileUuid}:${filename}`;

    // The tileset pictures sit next to the map (a .tsx names its own image): read them as siblings, without them tiles are drawn as colours.
    useEffect(() => {
        if (!parsed) return;
        const controller = new AbortController();
        const { signal } = controller;
        const image = async (path: string): Promise<ImageBitmap | null> => {
            try {
                const res = await apiFetch(urls.relativeAssetUrl(fileUuid, path), { signal });
                return await createImageBitmap(await res.blob());
            } catch { return null; }
        };
        const text = async (path: string): Promise<string | null> => {
            try { return await (await apiFetch(urls.relativeAssetUrl(fileUuid, path), { signal })).text(); } catch { return null; }
        };
        (async () => {
            const sources: TileSource[] = [];
            const images = new Map<number, ImageBitmap | null>();
            if (parsed.kind === 'tmx') {
                for (const ts of parsed.map.tilesets) {
                    let set: Tileset = ts;
                    let base = '';
                    if (ts.source) {
                        const xml = await text(joinPath('', ts.source));
                        base = dirOf(joinPath('', ts.source));
                        if (xml) { try { set = parseTsx(xml, ts.firstgid, ts.source); } catch { /* the colours stay */ } }
                    }
                    sources.push({ set, image: set.image ? await image(joinPath(base, set.image)) : null });
                    if (signal.aborted) return;
                }
            } else {
                for (const ts of parsed.project.tilesets) images.set(ts.uid, ts.relPath ? await image(joinPath('', ts.relPath)) : null);
            }
            if (!signal.aborted) setAssets({ key: assetKey, sources, images });
        })();
        return () => controller.abort();
    }, [parsed, urls, fileUuid, assetKey]);

    const readyAssets = assets?.key === assetKey ? assets : null;
    const level = parsed?.kind === 'ldtk' ? parsed.project.levels[Math.min(levelIndex, parsed.project.levels.length - 1)] : null;

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx || !parsed) return;
        if (parsed.kind === 'tmx') {
            const extent = tmxExtent(parsed.map);
            canvas.width = Math.max(1, Math.round(extent.width * extent.scale));
            canvas.height = Math.max(1, Math.round(extent.height * extent.scale));
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            drawTmx(ctx, parsed.map, readyAssets?.sources ?? [], hidden, extent);
        } else if (level) {
            const extent = ldtkExtent(level);
            canvas.width = Math.max(1, Math.round(extent.width * extent.scale));
            canvas.height = Math.max(1, Math.round(extent.height * extent.scale));
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            drawLdtkLevel(ctx, parsed.project, level, readyAssets?.images ?? new Map(), hidden, extent);
        }
    }, [parsed, level, readyAssets, hidden]);

    if (file.error) return <StatusPane tone="error">{t('preview.gameAsset.error', { detail: file.error })}</StatusPane>;
    if (file.loading || !parsed) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const toggle = (i: number) => setHidden((prev) => { const next = new Set(prev); if (next.has(i)) next.delete(i); else next.add(i); return next; });
    const layerNames = parsed.kind === 'tmx'
        ? parsed.map.layers.map((l) => ({ name: l.name || t('preview.gameAsset.unnamed'), note: l.kind === 'object' ? t('preview.gameAsset.objects', { count: l.objects.length }) : `${l.width}x${l.height}` }))
        : (level?.layers ?? []).map((l) => ({ name: l.id, note: l.type }));
    const summary = parsed.kind === 'tmx'
        ? `${parsed.map.orientation} / ${parsed.map.width}x${parsed.map.height} / ${parsed.map.tilewidth}x${parsed.map.tileheight}`
        : `LDtk ${parsed.project.version} / ${parsed.project.levels.length} levels`;
    const noPictures = readyAssets !== null && (parsed.kind === 'tmx' ? readyAssets.sources.every((s) => !s.image) : [...readyAssets.images.values()].every((i) => !i));

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{summary}</span>
            </div>
            <div className={`vw-shell--row ${styles.main}`}>
                <div className={`vw-scroll ${styles.stage}`}>
                    {level?.external
                        ? <p className={styles.note}>{t('preview.gameAsset.externalLevel')}</p>
                        : <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={filename} />}
                    {noPictures && <p className={styles.note}>{t('preview.gameAsset.noTilesetPicture')}</p>}
                    {parsed.kind === 'tmx' && parsed.map.orientation !== 'orthogonal' && <p className={styles.note}>{t('preview.gameAsset.orthogonalOnly', { orientation: parsed.map.orientation })}</p>}
                </div>
                <div className={`vw-scroll ${styles.side}`}>
                    {parsed.kind === 'ldtk' && (
                        <>
                            <h3 className="vw-section">{t('preview.gameAsset.levels')}</h3>
                            <ul className={styles.list}>
                                {parsed.project.levels.map((lv, i) => (
                                    <li key={i}>
                                        <button type="button" className={`vw-row ${lv === level ? 'is-active' : ''}`} aria-pressed={lv === level} onClick={() => { setLevelIndex(i); setHidden(new Set()); }}>
                                            <span className="vw-row-name">{lv.id}</span>
                                            <span className="vw-row-count">{lv.w}x{lv.h}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                    <h3 className="vw-section">{t('preview.gameAsset.layers')}</h3>
                    <ul className={styles.list}>
                        {layerNames.map((l, i) => (
                            <li key={i}>
                                <button type="button" className={`vw-row ${hidden.has(i) ? 'is-off' : ''}`} aria-pressed={!hidden.has(i)} onClick={() => toggle(i)}>
                                    <span className="vw-row-name">{l.name}</span>
                                    <span className="vw-row-count">{l.note}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    {parsed.kind === 'tmx' && parsed.map.properties.length > 0 && (
                        <>
                            <h3 className="vw-section">{t('preview.gameAsset.properties')}</h3>
                            <dl className="vw-kv">
                                {parsed.map.properties.map(([k, v], i) => <React.Fragment key={i}><dt className="vw-kv-key">{k}</dt><dd className={`vw-kv-value ${styles.value}`}>{v}</dd></React.Fragment>)}
                            </dl>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

export default TileMapPreview;
