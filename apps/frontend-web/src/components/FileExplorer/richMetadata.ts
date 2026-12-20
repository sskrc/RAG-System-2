import { useEffect, useRef } from 'react';
import { apiUrl, routes } from '../../lib/api';
import { useApiResource } from '../../hooks/useApiResource';

/**
 * A file's rich metadata: what the server's pipeline extracted from its bytes
 * (`GET files/:uuid/metadata/rich`). ffprobe's output for audio and video
 * (`format`, `streams`), exiftool's for images (its keys at the top level), or
 * a ZIP's listing (`archive_type`, `gerber_files`). The one type, the one
 * fetch ({@link useRichMetadata}) and the one reading of it
 * ({@link describeRichMetadata}); the sidebar, the preview and the media
 * information sheet each had their own of all three (AR-32).
 */
export interface RichStream {
    codec_type?: string;
    codec_name?: unknown;
    codec_long_name?: unknown;
    width?: unknown;
    height?: unknown;
    avg_frame_rate?: unknown;
    r_frame_rate?: unknown;
    pix_fmt?: unknown;
    bit_rate?: unknown;
    sample_rate?: unknown;
    channels?: unknown;
    bits_per_raw_sample?: unknown;
    bits_per_sample?: unknown;
    tags?: Record<string, unknown>;
    [key: string]: unknown;
}

export interface RichMetadata {
    archive_type?: string | null;
    gerber_files?: string[];
    mime?: string | null;
    mime_type?: string | null;
    format?: {
        tags?: Record<string, unknown>;
        duration?: unknown;
        size?: unknown;
        format_name?: unknown;
        bit_rate?: unknown;
        [key: string]: unknown;
    };
    tags?: Record<string, unknown>;
    streams?: RichStream[];
    [key: string]: unknown;
}

/**
 * The endpoint's answer: `ready` with what was extracted, `pending` while the
 * pipeline has not described the bytes the file has now, `none` when there is
 * nothing to extract or the extraction found nothing.
 */
export type RichMetadataAnswer =
    | { state: 'ready'; metadata: RichMetadata }
    | { state: 'pending' }
    | { state: 'none' };

/** The kinds of file the server extracts anything from. */
const RICH_METADATA_EXTENSIONS = new Set([
    'aa', 'aac', 'aax', 'ac3', 'aif', 'aifc', 'aiff', 'alac', 'amr', 'ape', 'au', 'caf',
    'dff', 'dsd', 'dsf', 'dts', 'dtshd', 'eac3', 'flac', 'gsm', 'm4a', 'm4b', 'm4p',
    'mka', 'mp1', 'mp2', 'mp3', 'mpa', 'oga', 'ogg', 'oma', 'opus', 'ra', 'ram', 'rmi',
    'snd', 'spx', 'tak', 'tta', 'voc', 'w64', 'wav', 'weba', 'wma', 'wv',
    '264', '265', '3g2', '3gp', '3gpp', 'amv', 'asf', 'av1', 'avchd', 'avi', 'bik',
    'divx', 'dv', 'dvr-ms', 'evo', 'f4v', 'flc', 'fli', 'flv', 'gifv', 'h264', 'h265',
    'hevc', 'm1v', 'm2t', 'm2ts', 'm2v', 'm4v', 'mkv', 'mk3d', 'mov', 'mp4', 'mpe',
    'mpeg', 'mpg', 'mpv', 'mts', 'mxf', 'ogm', 'ogv', 'qt', 'rm', 'rmvb', 'swf', 'tod',
    'trp', 'ts', 'vob', 'vro', 'webm', 'wm', 'wmv', 'wtv', 'y4m',
    'apng', 'arw', 'avif', 'bmp', 'cin', 'cr2', 'cr3', 'cur', 'dds', 'dib', 'dng', 'dpx',
    'exr', 'gif', 'hdr', 'heic', 'heif', 'hif', 'icns', 'ico', 'j2c', 'j2k', 'jfif', 'jp2',
    'jpc', 'jpe', 'jpeg', 'jpg', 'jxr', 'jxl', 'mng', 'nef', 'pam', 'pbm', 'pcx', 'pfm', 'pgm',
    'png', 'pnm', 'ppm', 'psd', 'qoi', 'ras', 'rgb', 'sgi', 'svg', 'tga', 'tif', 'tiff',
    'wdp', 'webp', 'xbm', 'xpm',
    'zip',
]);

/** Whether the server extracts anything from a file of this name. */
export const hasRichMetadata = (filename: string): boolean => (
    RICH_METADATA_EXTENSIONS.has(filename.split('.').pop()?.toLowerCase() || '')
);

export interface RichMetadataState {
    /** What was extracted: `null` while it is not in, or when there is none. */
    metadata: RichMetadata | null;
    /** The answer is in (`ready` or `none`): what decides by it may decide. */
    known: boolean;
    /** A request is open, or the pipeline has not described the file yet. */
    loading: boolean;
}

/** How often a `pending` answer is asked again, and how many times. */
const PENDING_RETRY_MS = 3000;
const PENDING_RETRIES = 20;

/**
 * The rich metadata of `fileUuid` (in a share when `shareToken` is given).
 * A file whose name the server extracts nothing from is answered at once,
 * without a request. A `pending` answer is asked again every few seconds for
 * a minute: the pipeline describes a new or changed file within seconds.
 */
export function useRichMetadata(
    fileUuid: string | null | undefined,
    { filename, shareToken, enabled = true, version }: {
        filename?: string;
        shareToken?: string;
        enabled?: boolean;
        /**
         * The version of the file's bytes, when the caller follows it: a new one (the file was overwritten) asks
         * again, since what was read described the old bytes (live-sync B7, code-leftovers-2026-12-20.md L10).
         */
        version?: number;
    } = {},
): RichMetadataState {
    const asks = Boolean(enabled && fileUuid && (filename === undefined || hasRichMetadata(filename)));
    const base = asks && fileUuid ? apiUrl(routes.fileRichMetadata, { uuid: fileUuid }, { share: shareToken }) : null;
    const url = base && version !== undefined ? `${base}${base.includes('?') ? '&' : '?'}v=${version}` : base;
    const { data: answer, error, loading, refresh } = useApiResource<RichMetadataAnswer>(url);
    const pending = answer?.state === 'pending';
    const retries = useRef({ url, count: 0 });
    useEffect(() => {
        if (retries.current.url !== url) retries.current = { url, count: 0 };
        if (!pending || retries.current.count >= PENDING_RETRIES) return;
        const timer = window.setTimeout(() => {
            retries.current.count += 1;
            refresh();
        }, PENDING_RETRY_MS);
        return () => window.clearTimeout(timer);
    }, [answer, pending, refresh, url]);
    if (!url) return { metadata: null, known: true, loading: false };
    const failed = error != null && answer === undefined;
    return {
        metadata: answer?.state === 'ready' ? answer.metadata : null,
        known: answer?.state === 'ready' || answer?.state === 'none' || failed,
        loading: loading || pending,
    };
}

/** What the sidebar and the media information sheet show of a file's metadata. */
export interface RichMetadataFacts {
    title: string | null;
    artist: string | null;
    album: string | null;
    track: string | null;
    /** When it was taken or made, as the file says it. */
    capturedAt: string | null;
    modifiedAt: string | null;
    camera: string | null;
    lens: string | null;
    exposure: string | null;
    aperture: string | null;
    iso: string | null;
    focalLength: string | null;
    software: string | null;
    orientation: string | null;
    gps: string | null;
    gpsLatitude: string | null;
    gpsLatitudeRef: string | null;
    gpsLongitude: string | null;
    gpsLongitudeRef: string | null;
    gpsAltitude: number | null;
    address: string | null;
    postalCode: string | null;
    width: number | null;
    height: number | null;
    durationSeconds: number | null;
    fileSize: number | null;
    mime: string | null;
    formatName: string | null;
    audioCodec: string | null;
    audioBitrate: string | null;
    sampleRate: string | null;
    channels: string | null;
    bitDepth: string | null;
    videoCodec: string | null;
    frameRate: string | null;
    videoBitrate: string | null;
    pixelFormat: string | null;
    /** Whether a video stream is there (a WebM with none is audio). */
    hasVideoStream: boolean;
    hasAudioStream: boolean;
}

/** A value worth showing: not empty, not "0", "n/a" or "unknown". */
const metadataText = (value: unknown): string | null => {
    if (value == null) return null;
    if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) return null;
    const text = String(value).trim();
    if (!text || text === '0') return null;
    const lower = text.toLowerCase();
    return lower === 'n/a' || lower === 'unknown' ? null : text;
};

const metadataNumber = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
};

const formatBitrate = (bps: unknown): string | null => {
    const n = metadataNumber(bps);
    if (n == null || n <= 0) return null;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} Mbps`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(0)} kbps`;
    return `${n} bps`;
};

const formatSampleRate = (hz: unknown): string | null => {
    const n = metadataNumber(hz);
    if (n == null || n <= 0) return null;
    if (n >= 1000) return `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)} kHz`;
    return `${n} Hz`;
};

const formatFrameRate = (rate: unknown): string | null => {
    const raw = metadataText(rate);
    if (!raw) return null;
    if (raw.includes('/')) {
        const [a, b] = raw.split('/');
        const num = Number(a);
        const den = Number(b);
        return Number.isFinite(num) && Number.isFinite(den) && den !== 0 && num > 0 ? `${(num / den).toFixed(2)} fps` : null;
    }
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? `${n.toFixed(2)} fps` : null;
};

export const formatExposure = (value: unknown): string | null => {
    const text = metadataText(value);
    if (!text) return null;
    return text.endsWith('s') ? text : `${text} s`;
};

export const formatAperture = (value: unknown): string | null => {
    const text = metadataText(value);
    if (!text) return null;
    return `f/${text.replace(/^f\/?/i, '')}`;
};

export const formatFocalLength = (value: unknown): string | null => {
    const text = metadataText(value);
    if (!text) return null;
    return text.toLowerCase().includes('mm') ? text : `${text} mm`;
};

/** The keys each fact is looked for under, in order. */
const KEYS = {
    title: ['title', 'song_name', 'ObjectName'],
    artist: ['artist', 'album_artist', 'composer', 'author'],
    album: ['album'],
    track: ['track', 'track_number'],
    capturedAt: ['DateTimeOriginal', 'CreateDate', 'creation_time', 'date', 'year'],
    modifiedAt: ['ModifyDate'],
    make: ['Make', 'CameraMake', 'com.apple.quicktime.make'],
    model: ['Model', 'CameraModelName', 'LocalModel', 'com.apple.quicktime.model'],
    lens: ['LensModel', 'LensID', 'Lens', 'LensInfo'],
    exposure: ['ExposureTime', 'ShutterSpeed', 'ShutterSpeedValue'],
    aperture: ['FNumber', 'Aperture', 'ApertureValue'],
    iso: ['ISO', 'ISOSpeedRatings', 'ISOValue'],
    focalLength: ['FocalLength', 'FocalLengthIn35mmFormat'],
    software: ['Software', 'CreatorTool', 'ProcessingSoftware'],
    orientation: ['Orientation'],
    width: ['ImageWidth', 'ExifImageWidth', 'PixelWidth'],
    height: ['ImageHeight', 'ExifImageHeight', 'PixelHeight'],
    fileSize: ['FileSize'],
    mime: ['MIMEType'],
} as const;

const lowerKeys = (record: Record<string, unknown> | undefined): Map<string, unknown> => {
    const map = new Map<string, unknown>();
    for (const [key, value] of Object.entries(record ?? {})) {
        if (!map.has(key.toLowerCase())) map.set(key.toLowerCase(), value);
    }
    return map;
};

/**
 * The facts of `metadata`, each looked for in ffprobe's format tags, then at
 * the top level (exiftool's keys), then in each stream's tags, whatever the
 * case of the key.
 */
export function describeRichMetadata(metadata: RichMetadata | null | undefined): RichMetadataFacts {
    const rich = metadata ?? {};
    const streams = Array.isArray(rich.streams) ? rich.streams : [];
    const places = [
        lowerKeys(rich.format?.tags ?? rich.tags),
        lowerKeys(rich as Record<string, unknown>),
        ...streams.map((stream) => lowerKeys(stream.tags)),
    ];
    const tag = (keys: readonly string[]): string | null => {
        for (const place of places) {
            for (const key of keys) {
                const text = metadataText(place.get(key.toLowerCase()));
                if (text) return text;
            }
        }
        return null;
    };
    const audio = streams.find((stream) => stream?.codec_type === 'audio');
    const video = streams.find((stream) => stream?.codec_type === 'video');
    const make = tag(KEYS.make);
    const model = tag(KEYS.model);
    const camera = make && model && model.toLowerCase().includes(make.toLowerCase())
        ? model
        : [make, model].filter(Boolean).join(' ').trim() || null;
    const lat = tag(['GPSLatitude']);
    const lon = tag(['GPSLongitude']);
    const durationSeconds = metadataNumber(rich.format?.duration);
    const channels = metadataNumber(audio?.channels);
    const bitDepth = metadataText(audio?.bits_per_raw_sample) || metadataText(audio?.bits_per_sample);
    return {
        title: tag(KEYS.title),
        artist: tag(KEYS.artist),
        album: tag(KEYS.album),
        track: tag(KEYS.track),
        capturedAt: tag(KEYS.capturedAt),
        modifiedAt: tag(KEYS.modifiedAt),
        camera,
        lens: tag(KEYS.lens),
        exposure: formatExposure(tag(KEYS.exposure)),
        aperture: formatAperture(tag(KEYS.aperture)),
        iso: tag(KEYS.iso),
        focalLength: formatFocalLength(tag(KEYS.focalLength)),
        software: tag(KEYS.software),
        orientation: tag(KEYS.orientation),
        gps: lat && lon ? `${lat}, ${lon}` : tag(['GPSPosition']),
        gpsLatitude: lat,
        gpsLatitudeRef: tag(['GPSLatitudeRef']),
        gpsLongitude: lon,
        gpsLongitudeRef: tag(['GPSLongitudeRef']),
        gpsAltitude: metadataNumber(tag(['GPSAltitude'])),
        address: tag(['Address', 'LocationShownLocationName', 'LocationCreatedLocationName']),
        postalCode: tag(['PostalCode', 'LocationShownPostalCode', 'LocationCreatedPostalCode']),
        width: metadataNumber(video?.width) ?? metadataNumber(tag(KEYS.width)) ?? metadataNumber(rich.width),
        height: metadataNumber(video?.height) ?? metadataNumber(tag(KEYS.height)) ?? metadataNumber(rich.height),
        durationSeconds: durationSeconds != null && durationSeconds > 0 ? durationSeconds : null,
        fileSize: metadataNumber(tag(KEYS.fileSize)) ?? metadataNumber(rich.format?.size),
        mime: tag(KEYS.mime) || metadataText(rich.mime) || metadataText(rich.mime_type),
        formatName: metadataText(rich.format?.format_name) || metadataText(rich.format_name),
        audioCodec: metadataText(audio?.codec_long_name) || metadataText(audio?.codec_name),
        // The container's rate stands in for a stream's only when the stream
        // is there: an MP3 has no video bitrate.
        audioBitrate: audio ? formatBitrate(audio.bit_rate ?? rich.format?.bit_rate) : null,
        sampleRate: formatSampleRate(audio?.sample_rate),
        channels: channels != null && channels > 0 ? `${channels} ch` : null,
        bitDepth: bitDepth ? `${bitDepth} bit` : null,
        videoCodec: metadataText(video?.codec_long_name) || metadataText(video?.codec_name),
        frameRate: formatFrameRate(video?.avg_frame_rate) || formatFrameRate(video?.r_frame_rate),
        videoBitrate: video ? formatBitrate(video.bit_rate ?? rich.format?.bit_rate) : null,
        pixelFormat: metadataText(video?.pix_fmt),
        hasVideoStream: Boolean(video),
        hasAudioStream: Boolean(audio),
    };
}
