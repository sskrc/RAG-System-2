import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeftRight } from 'lucide-react';
import ImageStage from '../Image/ImageStage';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { useFileBytes } from './imageExtra/useFileBytes';
import { composeStereo, eyeFrom, type StereoMode } from './stereo/compose';
import { extractMpo } from './stereo/mpo';
import styles from './StereoPhotoPreview.module.css';

// 3D stereo photos: MPO (two JPEGs in one file), JPS and PNS (left and right
// side by side in one JPEG / PNG). Side by side, cross-eyed, red-cyan
// anaglyph, or one eye at a time.

interface StereoPhotoPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

interface Eyes { left: HTMLCanvasElement; right: HTMLCanvasElement; count: number }
type Decoded = { source: Uint8Array } & ({ eyes: Eyes } | { error: string });

const MAX_BYTES = 96 * 1024 * 1024;

const loadImage = (bytes: Uint8Array, mime: string): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('the browser cannot decode the image')); };
        img.src = url;
    });

const decodeEyes = async (bytes: Uint8Array, filename: string): Promise<Eyes> => {
    const ext = filename.toLowerCase().split('.').pop();
    if (ext === 'mpo') {
        const jpegs = extractMpo(bytes);
        const first = await loadImage(jpegs[0], 'image/jpeg');
        const second = jpegs.length > 1 ? await loadImage(jpegs[1], 'image/jpeg') : first;
        return {
            left: eyeFrom(first, 0, 0, first.naturalWidth, first.naturalHeight),
            right: eyeFrom(second, 0, 0, second.naturalWidth, second.naturalHeight),
            count: jpegs.length,
        };
    }
    const img = await loadImage(bytes, ext === 'pns' ? 'image/png' : 'image/jpeg');
    const half = Math.floor(img.naturalWidth / 2);
    const a = eyeFrom(img, 0, 0, half, img.naturalHeight);
    const b = eyeFrom(img, half, 0, half, img.naturalHeight);
    // JPS and PNS are written for cross-eyed viewing: the right eye's picture is on the left.
    return { left: b, right: a, count: 2 };
};

const StereoPhotoPreview: React.FC<StereoPhotoPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const [decoded, setDecoded] = useState<Decoded | null>(null);
    const [mode, setMode] = useState<StereoMode>('parallel');
    const [swap, setSwap] = useState(false);

    useEffect(() => {
        if (state.status !== 'ready') return;
        let alive = true;
        const source = state.bytes;
        void (async () => {
            try {
                const eyes = await decodeEyes(source, filename);
                if (alive) setDecoded({ source, eyes });
            } catch (e) {
                if (alive) setDecoded({ source, error: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => { alive = false; };
    }, [state, filename]);

    const current = state.status === 'ready' && decoded?.source === state.bytes ? decoded : null;
    const eyes = current && 'eyes' in current ? current.eyes : null;
    const canvas = useMemo(() => {
        if (!eyes) return null;
        const [l, r] = swap ? [eyes.right, eyes.left] : [eyes.left, eyes.right];
        try { return composeStereo(mode, l, r); } catch { return null; }
    }, [eyes, mode, swap]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!current) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if ('error' in current) return <StatusPane tone="error">{t('preview.imageExtra.stereo.unreadable', { reason: current.error })}</StatusPane>;
    if (!eyes || !canvas) return <StatusPane tone="error">{t('preview.imageExtra.stereo.unreadable', { reason: 'canvas' })}</StatusPane>;

    return (
        <div className="vw-shell">
            <div className={`vw-bar ${styles.header}`}>
                <ViewModeTabs
                    active={mode}
                    onChange={setMode}
                    items={[
                        { key: 'parallel', label: t('preview.imageExtra.stereo.parallel') },
                        { key: 'cross', label: t('preview.imageExtra.stereo.cross') },
                        { key: 'anaglyph', label: t('preview.imageExtra.stereo.anaglyph') },
                        { key: 'left', label: t('preview.imageExtra.stereo.left') },
                        { key: 'right', label: t('preview.imageExtra.stereo.right') },
                    ]}
                />
                <button
                    type="button"
                    className={`ui-icon-button${swap ? ' is-active' : ''}`}
                    aria-pressed={swap}
                    aria-label={t('preview.imageExtra.stereo.swap')}
                    title={t('preview.imageExtra.stereo.swap')}
                    onClick={() => setSwap((v) => !v)}
                >
                    <ArrowLeftRight size={16} />
                </button>
                <span className="vw-bar-note">{t('preview.imageExtra.stereo.eye', { width: eyes.left.width, height: eyes.left.height, count: eyes.count })}</span>
            </div>
            <div className={styles.stage}>
                <div className={styles.fill}>
                    <ImageStage source={{ canvas }} width={canvas.width} height={canvas.height} alt={filename} info={t(`preview.imageExtra.stereo.${mode}`)} />
                </div>
            </div>
            {eyes.count < 2 && <p className="vw-note vw-note--ruled-top">{t('preview.imageExtra.stereo.single')}</p>}
        </div>
    );
};

export default StereoPhotoPreview;
