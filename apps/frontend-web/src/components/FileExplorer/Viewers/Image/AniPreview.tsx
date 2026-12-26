import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import ImageStage from './ImageStage';
import FramePlaybackControls from './FramePlaybackControls';
import { ANI_LIMITS, AniFormatError, parseAni, type AniStep } from './aniFormat';
import { useFramePlayback } from './useFramePlayback';
import styles from './AniPreview.module.css';

interface AniPreviewProps {
    fileUuid: string;
    filename?: string;
    shareToken?: string;
}

interface Decoded {
    frames: ImageBitmap[];
    steps: AniStep[];
    width: number;
    height: number;
}

/**
 * The frames decoded by the browser's ICO decoder, each checked against the
 * size a cursor can have: the directory's numbers were checked by the parser,
 * but the image inside could still claim another size.
 */
const decodeAni = async (bytes: Uint8Array): Promise<Decoded> => {
    const ani = parseAni(bytes);
    const frames: ImageBitmap[] = [];
    try {
        for (const ico of ani.frames) {
            const bitmap = await createImageBitmap(new Blob([ico as BlobPart], { type: 'image/x-icon' }));
            frames.push(bitmap);
            if (bitmap.width > ANI_LIMITS.maxFrameSide || bitmap.height > ANI_LIMITS.maxFrameSide) {
                throw new AniFormatError('a frame is larger than a cursor');
            }
        }
    } catch (error) {
        frames.forEach((frame) => frame.close());
        throw error instanceof AniFormatError ? error : new AniFormatError('a frame does not decode');
    }
    return {
        frames,
        steps: ani.steps,
        width: Math.max(...frames.map((f) => f.width)),
        height: Math.max(...frames.map((f) => f.height)),
    };
};

/**
 * The body, read until it passes `max` (a response with no length, or one
 * that says less than it sends, is not read to its end).
 */
const readCapped = async (response: Response, max: number): Promise<Uint8Array> => {
    if (Number(response.headers.get('content-length') ?? 0) > max) throw new AniFormatError('too large');
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array(await response.arrayBuffer());
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) {
            void reader.cancel();
            throw new AniFormatError('too large');
        }
        parts.push(value);
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
        bytes.set(part, at);
        at += part.byteLength;
    }
    return bytes;
};

const AniStage: React.FC<{ decoded: Decoded; alt: string }> = ({ decoded, alt }) => {
    const durations = useMemo(() => decoded.steps.map((s) => s.durationMs), [decoded]);
    const playback = useFramePlayback(durations);
    const frame = decoded.steps[playback.index].frame;
    return (
        <div className="vw-shell">
            <div className={styles.stage}>
                <ImageStage source={{ frame: decoded.frames[frame] }} width={decoded.width} height={decoded.height} alt={alt} pixelArt />
            </div>
            <FramePlaybackControls
                step={playback.index}
                steps={decoded.steps.length}
                frame={frame}
                frames={decoded.frames.length}
                playing={playback.playing}
                speed={playback.speed}
                onTogglePlaying={playback.togglePlaying}
                onStep={playback.step}
                onCycleSpeed={playback.cycleSpeed}
            />
        </div>
    );
};

/** An animated cursor (`.ani`): its frames played on the image stage, with its own timing. */
const AniPreview: React.FC<AniPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const url = urls.contentUrl(fileUuid);
    const [result, setResult] = useState<{ url: string; decoded?: Decoded; error?: string } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let decoded: Decoded | undefined;
        void (async () => {
            try {
                decoded = await decodeAni(await readCapped(await apiFetch(url, { signal }), ANI_LIMITS.maxFileBytes));
                if (!signal.aborted) setResult({ url, decoded });
                else decoded.frames.forEach((frame) => frame.close());
            } catch (error) {
                if (!signal.aborted) setResult({ url, error: error instanceof AniFormatError ? error.message : String(error) });
            }
        })();
        return () => {
            controller.abort();
            decoded?.frames.forEach((frame) => frame.close());
        };
    }, [url]);

    const current = result?.url === url ? result : null;
    if (!current) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (!current.decoded) {
        return <StatusPane tone="error">{t('preview.image.ani.invalid', { reason: current.error })}</StatusPane>;
    }
    return <AniStage key={url} decoded={current.decoded} alt={filename || t('preview.image.ani.alt')} />;
};

export default AniPreview;
