import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Grid3x3 } from 'lucide-react';
import ImageStage from '../Image/ImageStage';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { apiFetchOptional } from '../../../../lib/api';
import { toHex } from './palette/color';
import { useFileBytes } from '../Common/useFileLoad';
import { drawNametable, drawTileSheet, emphasisVariants, systemPaletteOf, tileCount } from './tile/chr';
import { PRESETS, type PaletteRgb } from './tile/nesPalette';
import styles from './TilePreview.module.css';

// NES graphics: tiles (.chr, 2 bits per pixel, 8x8) as a sheet, a nametable (.nam)
// drawn with the .chr of the same name beside it, and the system palette (.pal).
// The palette of a tile file is not in the file, so it is chosen here.

interface TilePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Kind = 'chr' | 'nam' | 'pal';
interface Siblings { forFile: string; chr: Uint8Array | null; pal: Uint8Array | null }

const MAX_BYTES = 1024 * 1024;
const stemOf = (name: string) => name.replace(/\.[^.]+$/, '');

const toCanvas = (img: { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> }): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d')?.putImageData(new ImageData(img.rgba, img.width, img.height), 0, 0);
    return c;
};

const SystemPalette: React.FC<{ bytes: Uint8Array }> = ({ bytes }) => {
    const { t } = useTranslation();
    const variants = useMemo(() => emphasisVariants(bytes), [bytes]);
    const [variant, setVariant] = useState(0);
    const [hover, setHover] = useState<number | null>(null);
    const colors = variants[Math.min(variant, variants.length - 1)];
    const rgb = hover !== null ? colors[hover] : null;
    return (
        <div className="vw-shell">
            <div className={`vw-bar ${styles.header}`}>
                <span className="vw-bar-title">{t('preview.imageExtra.tile.systemPalette')}</span>
                {variants.length > 1 && (
                    <ViewModeTabs
                        active={String(variant)}
                        onChange={(k) => setVariant(Number(k))}
                        items={variants.map((_, i) => ({ key: String(i), label: t('preview.imageExtra.tile.variant', { n: i }) }))}
                    />
                )}
                <span className="vw-bar-note">
                    {rgb && hover !== null ? `$${hover.toString(16).toUpperCase().padStart(2, '0')}  ${toHex([...rgb] as [number, number, number])}` : t('preview.imageExtra.tile.hover')}
                </span>
            </div>
            <div className={`vw-ground vw-scroll ${styles.paletteBody}`}>
                <div className={styles.paletteGrid}>
                    {colors.map((c, i) => (
                        <button
                            key={i}
                            type="button"
                            className={styles.cell}
                            style={{ background: toHex([...c] as [number, number, number]) }}
                            aria-label={`$${i.toString(16).toUpperCase().padStart(2, '0')} ${toHex([...c] as [number, number, number])}`}
                            title={`$${i.toString(16).toUpperCase().padStart(2, '0')}`}
                            onMouseEnter={() => setHover(i)}
                            onFocus={() => setHover(i)}
                        />
                    ))}
                </div>
            </div>
        </div>
    );
};

const TilePreview: React.FC<TilePreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const ext = filename.toLowerCase().split('.').pop();
    const kind: Kind = ext === 'nam' ? 'nam' : ext === 'pal' ? 'pal' : 'chr';
    const [siblings, setSiblings] = useState<Siblings | null>(null);
    const [preset, setPreset] = useState(1);
    const [sub, setSub] = useState(0);
    const [bank, setBank] = useState(0);
    const [gap, setGap] = useState(false);

    useEffect(() => {
        if (kind === 'pal') return;
        const controller = new AbortController();
        const { signal } = controller;
        const stem = stemOf(filename);
        const read = async (name: string) => {
            const res = await apiFetchOptional(urls.relativeAssetUrl(fileUuid, name), { signal });
            return res ? new Uint8Array(await res.arrayBuffer()).subarray(0, MAX_BYTES) : null;
        };
        void (async () => {
            const [chr, pal] = await Promise.all([kind === 'nam' ? read(`${stem}.chr`) : Promise.resolve(null), read(`${stem}.pal`).catch(() => null)]);
            if (!signal.aborted) setSiblings({ forFile: fileUuid, chr, pal });
        })().catch(() => { if (!signal.aborted) setSiblings({ forFile: fileUuid, chr: null, pal: null }); });
        return () => controller.abort();
    }, [fileUuid, filename, kind, urls]);

    const sib = siblings?.forFile === fileUuid ? siblings : null;
    const system = useMemo(() => systemPaletteOf(sib?.pal ?? null), [sib]);
    const sets = useMemo((): PaletteRgb[][] => PRESETS[preset].sets.map((s) => s.map((i) => system[i])), [preset, system]);
    const bytes = state.status === 'ready' ? state.bytes : null;
    const chr = kind === 'chr' ? bytes : sib?.chr ?? null;
    const canvas = useMemo(() => {
        if (!bytes || kind === 'pal') return null;
        if (kind === 'chr') return toCanvas(drawTileSheet(bytes, sets[sub], gap));
        return chr ? toCanvas(drawNametable(bytes, chr, bank, sets)) : null;
    }, [bytes, kind, chr, sets, sub, gap, bank]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (kind === 'pal') return <SystemPalette bytes={state.bytes} />;
    if (kind === 'nam' && !sib) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    const hasTwoBanks = chr ? tileCount(chr) > 256 : false;

    return (
        <div className="vw-shell">
            <div className={`vw-bar ${styles.header}`}>
                <ViewModeTabs
                    active={String(preset)}
                    onChange={(k) => setPreset(Number(k))}
                    items={PRESETS.map((p, i) => ({ key: String(i), label: t(`preview.imageExtra.tile.preset.${p.key}`) }))}
                />
                {kind === 'chr' && (
                    <ViewModeTabs
                        active={String(sub)}
                        onChange={(k) => setSub(Number(k))}
                        items={[0, 1, 2, 3].map((i) => ({ key: String(i), label: String(i + 1) }))}
                    />
                )}
                {kind === 'nam' && hasTwoBanks && (
                    <ViewModeTabs
                        active={String(bank)}
                        onChange={(k) => setBank(Number(k))}
                        items={[0, 1].map((i) => ({ key: String(i), label: t('preview.imageExtra.tile.bank', { n: i }) }))}
                    />
                )}
                {kind === 'chr' && (
                    <button
                        type="button"
                        className={`ui-icon-button${gap ? ' is-active' : ''}`}
                        aria-pressed={gap}
                        aria-label={t('preview.imageExtra.tile.grid')}
                        title={t('preview.imageExtra.tile.grid')}
                        onClick={() => setGap((v) => !v)}
                    >
                        <Grid3x3 size={16} />
                    </button>
                )}
                <span className="vw-bar-note">
                    {kind === 'chr' ? t('preview.imageExtra.tile.tiles', { count: tileCount(state.bytes) }) : t('preview.imageExtra.tile.nametable')}
                    {sib?.pal ? ` · ${t('preview.imageExtra.tile.ownPalette')}` : ''}
                </span>
            </div>
            {canvas ? (
                <div className={styles.stage}>
                    <div className={styles.fill}>
                        <ImageStage source={{ canvas }} width={canvas.width} height={canvas.height} alt={filename} pixelArt info={kind.toUpperCase()} />
                    </div>
                </div>
            ) : (
                <>
                    <p className="vw-note">{t('preview.imageExtra.tile.noChr', { name: `${stemOf(filename)}.chr` })}</p>
                    <NametableIndices bytes={state.bytes} />
                </>
            )}
        </div>
    );
};

/** Without the tiles: the nametable's tile numbers as a grid of hexadecimal bytes. */
const NametableIndices: React.FC<{ bytes: Uint8Array }> = ({ bytes }) => {
    const rows = Array.from({ length: 30 }, (_, y) => Array.from({ length: 32 }, (_, x) => (bytes[y * 32 + x] ?? 0).toString(16).toUpperCase().padStart(2, '0')).join(' '));
    return <pre className={`vw-ground vw-scroll ${styles.indices}`}>{rows.join('\n')}</pre>;
};

export default TilePreview;
