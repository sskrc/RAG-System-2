import React, { useEffect, useState } from 'react';
import { apiClient, errorMessage } from '../../../../lib/api';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import { parseXpm } from './xpmParse';
import ImageStage from './ImageStage';

interface XpmPreviewProps {
    fileUuid: string;
    filename?: string;
    shareToken?: string;
}

/** The pixmap at its pixel size: hex colours through ImageData, named ones by the canvas. */
const paintXpm = ({ width, height, pixels }: { width: number; height: number; pixels: string[][] }): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const color = pixels[y][x];
            if (!color.startsWith('#')) continue;
            const idx = (y * width + x) * 4;
            data[idx] = parseInt(color.slice(1, 3), 16);
            data[idx + 1] = parseInt(color.slice(3, 5), 16);
            data[idx + 2] = parseInt(color.slice(5, 7), 16);
            data[idx + 3] = 255;
        }
    }
    ctx.putImageData(imageData, 0, 0);
    // Named colours ('red', 'None' is transparent): the canvas knows the names.
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const color = pixels[y][x];
            if (color === 'transparent' || color.startsWith('#')) continue;
            ctx.fillStyle = color;
            ctx.fillRect(x, y, 1, 1);
        }
    }
    return canvas;
};

const XpmPreview: React.FC<XpmPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const url = contentUrl(fileUuid);
    const [result, setResult] = useState<{ url: string; canvas?: HTMLCanvasElement; error?: string } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        apiClient.get(url, { signal, responseType: 'text' })
            .then((res) => {
                if (!signal.aborted) setResult({ url, canvas: paintXpm(parseXpm(res.data)) });
            })
            .catch((err: unknown) => {
                if (!signal.aborted) setResult({ url, error: errorMessage(err, t('common.errorLoadingFile')) });
            });
        return () => controller.abort();
    }, [url, t]);

    // Another file reads as "loading" until its own result is in.
    const current = result?.url === url ? result : null;
    if (!current) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (!current.canvas) return <StatusPane tone="error">{current.error}</StatusPane>;
    return (
        <ImageStage
            source={{ canvas: current.canvas }}
            width={current.canvas.width}
            height={current.canvas.height}
            alt={filename ?? 'XPM'}
            pixelArt
        />
    );
};

export default XpmPreview;
