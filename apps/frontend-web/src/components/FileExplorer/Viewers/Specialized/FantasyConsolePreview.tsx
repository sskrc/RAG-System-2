import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { readAll, utf8, type Io } from './gameAsset/binary';
import { parseP8, parseP8Png, parseTic, type Cart, type TicChunk } from './gameAsset/fantasy';
import { mapPicture, paletteOf, sheetPicture } from './gameAsset/fantasyDraw';
import type { Picture } from './gameAsset/wad';
import { useGameFile } from './gameAsset/useGameFile';
import styles from './FantasyConsolePreview.module.css';

interface FantasyConsolePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

interface Loaded { cart: Cart; chunks: TicChunk[]; /** The PNG of a .p8.png, as it looks (label and frame). */ cover: Picture | null }

const MAX_BYTES = 64 * 1024 * 1024;

async function loadCart(io: Io, filename: string): Promise<Loaded> {
    const lower = filename.toLowerCase();
    const bytes = await readAll(io, MAX_BYTES);
    if (lower.endsWith('.png')) {
        const { cart, picture } = parseP8Png(bytes);
        return { cart, chunks: [], cover: { width: picture.width, height: picture.height, rgba: new Uint8ClampedArray(picture.rgba) } };
    }
    if (lower.endsWith('.tic')) return { ...parseTic(bytes), cover: null };
    return { cart: parseP8(utf8(bytes)), chunks: [], cover: null };
}

type Tab = 'code' | 'sprites' | 'map' | 'cover' | 'chunks';

const Canvas: React.FC<{ picture: Picture; label: string; scale?: number }> = ({ picture, label, scale = 1 }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        canvas.width = picture.width; canvas.height = picture.height;
        ctx.putImageData(new ImageData(picture.rgba, picture.width, picture.height), 0, 0);
    }, [picture]);
    return <canvas ref={ref} className={styles.canvas} style={{ width: picture.width * scale }} role="img" aria-label={label} />;
};

const FantasyConsolePreview: React.FC<FantasyConsolePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const load = useMemo(() => (io: Io) => loadCart(io, filename), [filename]);
    const file = useGameFile(fileUuid, shareToken, filename, load);
    const [tab, setTab] = useState<Tab>('code');
    const loaded = file.value;
    const pictures = useMemo(() => {
        if (!loaded) return null;
        const { cart } = loaded;
        const colors = paletteOf(cart);
        const sheet = cart.sheet ? sheetPicture(cart.sheet, colors, false) : null;
        const sprites = cart.sprites ? sheetPicture(cart.sprites, colors, false) : null;
        const base = cart.sheet ?? cart.sprites;
        return {
            sheet, sprites,
            map: base ? mapPicture(cart, base, colors) : null,
            label: cart.label ? sheetPicture(cart.label, colors, false) : null,
        };
    }, [loaded]);

    if (file.error) return <StatusPane tone="error">{t('preview.gameAsset.error', { detail: file.error })}</StatusPane>;
    if (file.loading || !loaded || !pictures) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    const { cart, chunks, cover } = loaded;
    const tabs: { key: Tab; label: string }[] = [{ key: 'code', label: t('preview.gameAsset.tabCode') }];
    if (pictures.sheet || pictures.sprites) tabs.push({ key: 'sprites', label: t('preview.gameAsset.tabSprites') });
    if (pictures.map) tabs.push({ key: 'map', label: t('preview.gameAsset.tabMap') });
    if (cover || pictures.label) tabs.push({ key: 'cover', label: t('preview.gameAsset.tabCover') });
    if (chunks.length) tabs.push({ key: 'chunks', label: t('preview.gameAsset.tabChunks') });
    const active = tabs.some((x) => x.key === tab) ? tab : 'code';
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{[cart.system, ...cart.info.map(([k, v]) => `${k} ${v}`)].join(' / ')}</span>
                <div className="vw-bar-actions"><ViewModeTabs active={active} onChange={setTab} items={tabs} /></div>
            </div>
            <div className={`vw-scroll ${styles.body}`}>
                {active === 'code' && (
                    cart.packed
                        ? <p className={styles.note}>{t('preview.gameAsset.packedCode', { format: cart.packed })}</p>
                        : <pre className={`vw-code ${styles.code}`}>{cart.code}</pre>
                )}
                {active === 'sprites' && (
                    <div className={styles.sheets}>
                        {pictures.sheet && <Canvas picture={pictures.sheet} label={t('preview.gameAsset.tabSprites')} scale={3} />}
                        {pictures.sprites && <Canvas picture={pictures.sprites} label={t('preview.gameAsset.tabSprites')} scale={3} />}
                    </div>
                )}
                {active === 'map' && pictures.map && <Canvas picture={pictures.map} label={t('preview.gameAsset.tabMap')} />}
                {active === 'cover' && (
                    <div className={styles.sheets}>
                        {cover && <Canvas picture={cover} label={t('preview.gameAsset.tabCover')} scale={3} />}
                        {pictures.label && <Canvas picture={pictures.label} label={t('preview.gameAsset.tabCover')} scale={3} />}
                    </div>
                )}
                {active === 'chunks' && (
                    <table className="vw-table vw-table--numeric">
                        <thead><tr><th>{t('preview.gameAsset.chunk')}</th><th>bank</th><th>{t('preview.gameAsset.bytes')}</th></tr></thead>
                        <tbody>{chunks.map((c, i) => <tr key={i}><td>{c.name}</td><td>{c.bank}</td><td>{c.size}</td></tr>)}</tbody>
                    </table>
                )}
            </div>
        </div>
    );
};

export default FantasyConsolePreview;
