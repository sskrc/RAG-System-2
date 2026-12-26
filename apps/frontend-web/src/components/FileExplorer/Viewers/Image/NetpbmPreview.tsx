import React, { useEffect, useState } from 'react';
import { apiClient, errorMessage } from '../../../../lib/api';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import ImageStage from './ImageStage';

interface NetpbmPreviewProps {
    fileUuid: string;
    filename?: string;
    shareToken?: string;
}

const parseNetpbm = (buffer: ArrayBuffer) => {
    const view = new Uint8Array(buffer);
    let pos = 0;

    const skipWhitespace = () => {
        while (pos < view.length) {
            const char = view[pos];
            if (char === 35) { // # (comment)
                while (pos < view.length && view[pos] !== 10 && view[pos] !== 13) pos++;
            } else if (char <= 32) { // whitespace
                pos++;
            } else {
                break;
            }
        }
    };

    const readToken = () => {
        skipWhitespace();
        const start = pos;
        while (pos < view.length && view[pos] > 32) pos++;
        return new TextDecoder().decode(view.slice(start, pos));
    };

    const readInt = () => {
        const token = readToken();
        return parseInt(token, 10);
    };

    const magic = readToken();
    if (!magic.startsWith('P') || magic.length !== 2) {
        throw new Error('Invalid Netpbm magic: ' + magic);
    }

    const width = readInt();
    const height = readInt();

    // P1 & P4 don't have max value
    let maxValue = 1;
    if (magic !== 'P1' && magic !== 'P4') {
        maxValue = readInt();
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to get canvas context');

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Skip exactly one whitespace character after header for binary formats
    if (['P4', 'P5', 'P6'].includes(magic)) {
        if (pos < view.length && (view[pos] === 10 || view[pos] === 13 || view[pos] === 32 || view[pos] === 9)) {
            pos++;
        }
    }

    if (magic === 'P1') { // ASCII B&W
        for (let i = 0; i < width * height; i++) {
            const val = readInt();
            const pixelIdx = i * 4;
            const color = val === 1 ? 0 : 255;
            data[pixelIdx] = color;
            data[pixelIdx + 1] = color;
            data[pixelIdx + 2] = color;
            data[pixelIdx + 3] = 255;
        }
    } else if (magic === 'P2') { // ASCII Grayscale
        for (let i = 0; i < width * height; i++) {
            const val = readInt();
            const v = (val / maxValue) * 255;
            const pixelIdx = i * 4;
            data[pixelIdx] = v;
            data[pixelIdx + 1] = v;
            data[pixelIdx + 2] = v;
            data[pixelIdx + 3] = 255;
        }
    } else if (magic === 'P3') { // ASCII RGB
        for (let i = 0; i < width * height; i++) {
            const r = readInt();
            const g = readInt();
            const b = readInt();
            const pixelIdx = i * 4;
            data[pixelIdx] = (r / maxValue) * 255;
            data[pixelIdx + 1] = (g / maxValue) * 255;
            data[pixelIdx + 2] = (b / maxValue) * 255;
            data[pixelIdx + 3] = 255;
        }
    } else if (magic === 'P4') { // Binary B&W
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const byteIdx = pos + y * Math.ceil(width / 8) + Math.floor(x / 8);
                const bitIdx = 7 - (x % 8);
                const isSet = (view[byteIdx] & (1 << bitIdx)) !== 0;
                const pixelIdx = (y * width + x) * 4;
                const color = isSet ? 0 : 255;
                data[pixelIdx] = color;
                data[pixelIdx + 1] = color;
                data[pixelIdx + 2] = color;
                data[pixelIdx + 3] = 255;
            }
        }
    } else if (magic === 'P5') { // Binary Grayscale
        for (let i = 0; i < width * height; i++) {
            const val = pos + i < view.length ? view[pos + i] : 0;
            const v = (val / maxValue) * 255;
            const pixelIdx = i * 4;
            data[pixelIdx] = v;
            data[pixelIdx + 1] = v;
            data[pixelIdx + 2] = v;
            data[pixelIdx + 3] = 255;
        }
    } else if (magic === 'P6') { // Binary RGB
        for (let i = 0; i < width * height; i++) {
            const r = pos + i * 3 < view.length ? view[pos + i * 3] : 0;
            const g = pos + i * 3 + 1 < view.length ? view[pos + i * 3 + 1] : 0;
            const b = pos + i * 3 + 2 < view.length ? view[pos + i * 3 + 2] : 0;
            const pixelIdx = i * 4;
            data[pixelIdx] = (r / maxValue) * 255;
            data[pixelIdx + 1] = (g / maxValue) * 255;
            data[pixelIdx + 2] = (b / maxValue) * 255;
            data[pixelIdx + 3] = 255;
        }
    } else {
        throw new Error('Unsupported Netpbm format: ' + magic);
    }

    ctx.putImageData(imageData, 0, 0);
    return { width, height, canvas, magic };
};

const NetpbmPreview: React.FC<NetpbmPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const url = contentUrl(fileUuid);
    const [result, setResult] = useState<{ url: string; canvas?: HTMLCanvasElement; magic?: string; error?: string } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        apiClient.get(url, { signal, responseType: 'arraybuffer' })
            .then((res) => {
                if (signal.aborted) return;
                const { canvas, magic } = parseNetpbm(res.data);
                setResult({ url, canvas, magic });
            })
            .catch((err: unknown) => {
                if (!signal.aborted) setResult({ url, error: errorMessage(err, t('common.errorLoadingFile')) });
            });
        return () => controller.abort();
    }, [url, t]);

    const current = result?.url === url ? result : null;
    if (!current) return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (!current.canvas) return <StatusPane tone="error">{current.error}</StatusPane>;
    return (
        <ImageStage
            source={{ canvas: current.canvas }}
            width={current.canvas.width}
            height={current.canvas.height}
            alt={filename ?? 'Netpbm'}
            info={current.magic}
            pixelArt
        />
    );
};

export default NetpbmPreview;
