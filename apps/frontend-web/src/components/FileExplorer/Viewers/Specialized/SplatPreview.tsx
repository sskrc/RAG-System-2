import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { useContentUrl } from '../Common/ShareContext';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { createThreeHost } from '../Common/threeHost';
import StatusPane from '../../../common/StatusPane';
import { parseKsplat, parseSplat, parseSpz, type SplatCloud } from './model3dExtra/splat';
import { buildSplatObject, type SplatMode } from './model3dExtra/splatScene';
import styles from './SplatPreview.module.css';

interface SplatPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

/** A .splat is 32 bytes a splat, so this is four million of them; the head of a larger file is shown. */
const MAX_BYTES = 128 * 1024 * 1024;

type Result = { key: string; cloud?: SplatCloud; truncated?: boolean; error?: string };

function parse(filename: string, bytes: Uint8Array): SplatCloud {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    if (ext === 'ksplat') return parseKsplat(bytes);
    if (ext === 'spz') return parseSpz(bytes);
    return parseSplat(bytes);
}

const SplatPreview: React.FC<SplatPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const key = `${fileUuid}:${filename}`;
    const [result, setResult] = useState<Result | null>(null);
    const [mode, setMode] = useState<SplatMode>('gaussian');
    const mountRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        fetchHead(contentUrl, MAX_BYTES, { signal }).then(
            (head) => {
                if (signal.aborted) return;
                setResult({ key, cloud: parse(filename, head.bytes), truncated: head.truncated });
            },
            (error: unknown) => { if (!signal.aborted) setResult({ key, error: error instanceof Error ? error.message : String(error) }); },
        ).catch((error: unknown) => {
            // a file the parser refuses
            if (!signal.aborted) setResult({ key, error: error instanceof Error ? error.message : String(error) });
        });
        return () => controller.abort();
    }, [key, contentUrl, filename]);

    const cloud = result?.key === key ? result.cloud : undefined;

    useEffect(() => {
        const container = mountRef.current;
        if (!cloud || !container) return;
        const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 1e6);
        // The .splat family has y pointing down: looking with that up keeps scenes upright.
        camera.up.set(0, cloud.yDown ? -1 : 1, 0);
        const host = createThreeHost(container, { camera, renderer: { alpha: true } });
        host.scene.background = new THREE.Color(hexToInt(STAGE.ground));
        const splats = buildSplatObject(cloud, mode);
        host.scene.add(splats.object);
        splats.fitCamera(camera, host.controls!);
        const stopFrames = host.onFrame(() => splats.update(camera));
        const stopResize = host.onResize(() => splats.resize(host.renderer));
        splats.resize(host.renderer);
        return () => {
            stopFrames();
            stopResize();
            host.dispose();
        };
    }, [cloud, mode]);

    if (!result || result.key !== key) return <StatusPane tone="loading">{t('preview.model3dExtra.loading')}</StatusPane>;
    if (!cloud) return <StatusPane tone="error">{t('preview.model3dExtra.readFailed', { detail: result.error ?? '' })}</StatusPane>;

    return (
        <div className={`vw-stage vw-stage--grab ${styles.stage}`}>
            <div ref={mountRef} className={styles.mount} />
            <div className={`vw-plate vw-plate--top-right ${styles.modePlate}`}>
                {(['gaussian', 'points'] as const).map((m) => (
                    <button
                        key={m}
                        type="button"
                        className={`vw-media-btn${mode === m ? ' is-active' : ''}`}
                        aria-pressed={mode === m}
                        onClick={() => setMode(m)}
                    >
                        {t(`preview.model3dExtra.splat.mode.${m}`)}
                    </button>
                ))}
            </div>
            <div className={`vw-plate vw-plate--bottom-left vw-plate-dim ${styles.statsPlate}`}>
                {mode === 'points' && <span className="vw-plate-warning">{t('preview.model3dExtra.splat.simple')}</span>}
                <span>{t('preview.model3dExtra.splat.count', { shown: cloud.count.toLocaleString(), total: cloud.total.toLocaleString() })}</span>
                {result.truncated && <span>{t('preview.model3dExtra.splat.truncated')}</span>}
            </div>
            <div className="vw-plate vw-plate--bottom-right vw-hint">
                {t('preview.specialized.dragRotateScrollZoom')}
            </div>
        </div>
    );
};

export default SplatPreview;
