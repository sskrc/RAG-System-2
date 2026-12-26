import React, { useEffect, useState } from 'react';
import { apiClient, errorMessage } from '../../../../lib/api';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import ImageStage from './ImageStage';

interface XbmPreviewProps {
    fileUuid: string;
    filename?: string;
    shareToken?: string;
}

const parseXbm = (text: string) => {
    const parseNum = (raw: string) => {
        const v = raw.trim().toLowerCase();
        if (v.startsWith('0x')) return parseInt(v, 16);
        return parseInt(v, 10);
    };

    const widthMatch =
        text.match(/#define\s+[^\s]*_width\s+([0-9]+|0x[0-9a-fA-F]+)/) ||
        text.match(/#define\s+width\s+([0-9]+|0x[0-9a-fA-F]+)/);
    const heightMatch =
        text.match(/#define\s+[^\s]*_height\s+([0-9]+|0x[0-9a-fA-F]+)/) ||
        text.match(/#define\s+height\s+([0-9]+|0x[0-9a-fA-F]+)/);
    if (!widthMatch || !heightMatch) {
        throw new Error('Invalid XBM format: Missing dimensions');
    }

    const width = parseNum(widthMatch[1]);
    const height = parseNum(heightMatch[1]);

    // Accept common XBM declarations:
    // static unsigned char name_bits[] = {...}
    // static const unsigned char name_bits[] = {...}
    // static char name_bits[] = {...}
    // static unsigned short name_bits[] = {...}
    const bitsMatch = text.match(/static\s+(?:const\s+)?(?:unsigned\s+)?(?:char|short|int)\s+[^\s[]*_bits\s*\[\]\s*=\s*\{([\s\S]*?)\}\s*;/m);
    if (!bitsMatch) {
        throw new Error('Invalid XBM format: Missing bits data');
    }

    const cleanedBits = bitsMatch[1]
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/.*$/gm, ' ')
        .replace(/\s+/g, ' ');
    const byteStrings = cleanedBits.split(',').map(s => s.trim()).filter(s => s.length > 0);
    const bytes = byteStrings.map(s => parseNum(s));

    return { width, height, bytes };
};

/**
 * The bitmap at its pixel size. Set bits are the black foreground; clear ones
 * stay transparent, which the checker (or the white backdrop) shows through.
 */
const paintXbm = ({ width, height, bytes }: { width: number; height: number; bytes: number[] }): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    const imageData = ctx.createImageData(width, height);
    const bytesPerRow = Math.ceil(width / 8);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const byte = bytes[y * bytesPerRow + Math.floor(x / 8)];
            if ((byte & (1 << (x % 8))) !== 0) imageData.data[(y * width + x) * 4 + 3] = 255;
        }
    }
    ctx.putImageData(imageData, 0, 0);
    return canvas;
};

const XbmPreview: React.FC<XbmPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const url = contentUrl(fileUuid);
    const [result, setResult] = useState<{ url: string; canvas?: HTMLCanvasElement; error?: string } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        apiClient.get(url, { signal, responseType: 'text' })
            .then((res) => {
                if (!signal.aborted) setResult({ url, canvas: paintXbm(parseXbm(res.data)) });
            })
            .catch((err: unknown) => {
                if (signal.aborted) return;
                console.error('Failed to load XBM:', err);
                setResult({ url, error: errorMessage(err, t('preview.contentLoadFailed')) });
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
            alt={filename ?? 'XBM'}
            pixelArt
        />
    );
};

export default XbmPreview;
