import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff } from 'lucide-react';
import ImageStage from '../Image/ImageStage';
import FramePlaybackControls from '../Image/FramePlaybackControls';
import { useFramePlayback } from '../Image/useFramePlayback';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import { decodeFax, detectFax } from './media2/ccitt';
import { decodeIvf, decodeMng, type Frames } from './media2/frames';
import { decodeJbig } from './media2/jbig';
import { decodeMdpTile, MDP_TILE, parseMdp, type MdpDoc, type MdpLayer } from './media2/mdp';
import styles from './Media2ImagePreview.module.css';

interface Media2ImagePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 256 * 1024 * 1024;

const bilevel = (pixels: Uint8Array, width: number, height: number): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    const img = ctx.createImageData(width, height);
    for (let i = 0; i < width * height; i++) {
        const v = pixels[i] ? 0 : 255;
        img.data[i * 4] = v;
        img.data[i * 4 + 1] = v;
        img.data[i * 4 + 2] = v;
        img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
};

const BLEND: Record<string, GlobalCompositeOperation> = {
    multiply: 'multiply', screen: 'screen', overlay: 'overlay', add: 'lighter', darken: 'darken', lighten: 'lighten',
    colordodge: 'color-dodge', colorburn: 'color-burn', hardlight: 'hard-light', softlight: 'soft-light', difference: 'difference',
};

/** The visible layers of an MDP document, bottom first, onto one canvas. */
function composeMdp(doc: MdpDoc, hidden: ReadonlySet<string>): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = doc.width;
    canvas.height = doc.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    const byId = new Map(doc.layers.map((l) => [l.id, l]));
    const shown = (l: MdpLayer): boolean => {
        for (let cur: MdpLayer | undefined = l, guard = 0; cur && guard < 64; cur = byId.get(cur.parentId), guard++) {
            if (!cur.visible || hidden.has(cur.id)) return false;
        }
        return true;
    };
    const tile = document.createElement('canvas');
    tile.width = MDP_TILE;
    tile.height = MDP_TILE;
    const tctx = tile.getContext('2d');
    if (!tctx) return canvas;
    for (const layer of doc.layers) {
        if (layer.type === 'folder' || !shown(layer)) continue;
        const own = document.createElement('canvas');
        own.width = doc.width;
        own.height = doc.height;
        const octx = own.getContext('2d');
        if (!octx) continue;
        for (const tl of layer.tiles) {
            const rgba = decodeMdpTile(layer, tl);
            if (rgba) {
                const img = tctx.createImageData(MDP_TILE, MDP_TILE);
                img.data.set(rgba);
                tctx.putImageData(img, 0, 0);
                octx.drawImage(tile, layer.ofsx + tl.col * MDP_TILE, layer.ofsy + tl.row * MDP_TILE);
            }
        }
        ctx.globalAlpha = layer.alpha / 255;
        ctx.globalCompositeOperation = BLEND[layer.mode.toLowerCase().replace(/[^a-z]/g, '')] ?? 'source-over';
        ctx.drawImage(own, 0, 0);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    return canvas;
}

const MdpView: React.FC<{ doc: MdpDoc; filename: string }> = ({ doc, filename }) => {
    const { t } = useTranslation();
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    const canvas = useMemo(() => composeMdp(doc, hidden), [doc, hidden]);
    const toggle = (id: string) => setHidden((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const rows = [...doc.layers].reverse();
    return (
        <div className="vw-shell">
            <div className={styles.layout}>
                <div className={styles.stage}>
                    <ImageStage source={{ canvas }} width={canvas.width} height={canvas.height} alt={filename} info={`MDP · ${doc.dpi} dpi`} />
                </div>
                <div className={styles.layers}>
                    {rows.map((l) => {
                        const on = l.visible && !hidden.has(l.id);
                        return (
                            <button key={l.id} type="button" className={styles.layer} aria-pressed={on} onClick={() => toggle(l.id)} title={t('preview.media2.mdp.toggleLayer')}>
                                {on ? <Eye size={14} /> : <EyeOff size={14} />}
                                <span>{l.name || l.id}</span>
                            </button>
                        );
                    })}
                </div>
            </div>
            {doc.unreadable > 0 && <p className={styles.note}>{t('preview.media2.mdp.unreadable', { count: doc.unreadable })}</p>}
        </div>
    );
};

const AnimationView: React.FC<{ frames: Frames; filename: string }> = ({ frames, filename }) => {
    const { t } = useTranslation();
    const playback = useFramePlayback(frames.delays);
    const bm = frames.bitmaps[playback.index];
    if (!bm) return <StatusPane tone="info">{t('preview.media2.anim.none', { detail: frames.notes.join(', ') })}</StatusPane>;
    return (
        <div className="vw-shell">
            <div className={styles.stage}>
                <ImageStage source={{ frame: bm }} width={frames.width} height={frames.height} alt={filename} info={frames.info[0]?.[1]} />
            </div>
            {frames.bitmaps.length > 1 && (
                <FramePlaybackControls
                    step={playback.index} steps={frames.bitmaps.length} frame={playback.index} frames={frames.bitmaps.length}
                    playing={playback.playing} speed={playback.speed}
                    onTogglePlaying={playback.togglePlaying} onStep={playback.step} onCycleSpeed={playback.cycleSpeed}
                />
            )}
            {frames.notes.length > 0 && <p className={styles.note}>{t('preview.media2.anim.notes', { list: frames.notes.join(', ') })}</p>}
        </div>
    );
};

type Decoded =
    | { kind: 'canvas'; canvas: HTMLCanvasElement; info: string; note?: string }
    | { kind: 'mdp'; doc: MdpDoc }
    | { kind: 'animation'; load: () => Promise<Frames> };

function decode(bytes: Uint8Array, ext: string, filename: string): Decoded {
    if (ext === 'mdp') return { kind: 'mdp', doc: parseMdp(bytes) };
    if (ext === 'mng' || ext === 'jng') return { kind: 'animation', load: () => decodeMng(bytes) };
    if (ext === 'ivf') return { kind: 'animation', load: () => decodeIvf(bytes) };
    if (ext === 'g3' || ext === 'g4' || ext === 'fax') {
        const opt = detectFax(bytes, filename);
        const img = decodeFax(bytes, opt);
        if (img.height === 0) throw new Error('no fax lines decoded');
        return { kind: 'canvas', canvas: bilevel(img.pixels, img.width, img.height), info: `${opt.mode.toUpperCase()} · ${opt.width}`, note: img.errors ? String(img.errors) : undefined };
    }
    const img = decodeJbig(bytes);
    return { kind: 'canvas', canvas: bilevel(img.pixels, img.width, img.height), info: `JBIG1 · ${img.layers}`, note: img.planes > 1 ? String(img.planes) : undefined };
}

// MediBang .mdp (layers), JBIG1 (.jbg .jbig .bie), fax streams (.g3 .g4 .fax) and
// the animations .mng .jng .ivf.
const Media2ImagePreview: React.FC<Media2ImagePreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    const decoded = useMemo(() => {
        if (state.status !== 'ready') return null;
        try {
            return { ok: decode(state.bytes, ext, filename) };
        } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [state, ext, filename]);
    const [frames, setFrames] = useState<{ source: object; value?: Frames; error?: string } | null>(null);
    const ok = decoded && 'ok' in decoded ? decoded.ok : null;
    const animation = ok?.kind === 'animation' ? ok : null;
    useEffect(() => {
        if (!animation) return undefined;
        let alive = true;
        animation.load().then(
            (value) => { if (alive) setFrames({ source: animation, value }); },
            (e: unknown) => { if (alive) setFrames({ source: animation, error: e instanceof Error ? e.message : String(e) }); },
        );
        return () => { alive = false; };
    }, [animation]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!decoded) return null;
    if ('error' in decoded) return <StatusPane tone="error">{t('preview.media2.unreadable', { reason: decoded.error })}</StatusPane>;
    const d = decoded.ok;
    if (d.kind === 'mdp') return <MdpView doc={d.doc} filename={filename} />;
    if (d.kind === 'animation') {
        const mine = frames?.source === d ? frames : null;
        if (!mine) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
        if (mine.error || !mine.value) return <StatusPane tone="error">{t('preview.media2.unreadable', { reason: mine.error ?? '' })}</StatusPane>;
        return <AnimationView frames={mine.value} filename={filename} />;
    }
    return (
        <div className="vw-shell">
            <div className={styles.stage}>
                <ImageStage source={{ canvas: d.canvas }} width={d.canvas.width} height={d.canvas.height} alt={filename} info={d.info} />
            </div>
            {d.note && <p className={styles.note}>{t('preview.media2.imageNote', { detail: d.note })}</p>}
        </div>
    );
};

export default Media2ImagePreview;
