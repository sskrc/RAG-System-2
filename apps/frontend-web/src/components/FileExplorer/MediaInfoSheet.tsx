import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
    AlertTriangle,
    Aperture,
    Camera,
    Check,
    ChevronRight,
    Clock,
    ExternalLink,
    Film,
    Hash,
    Info,
    Loader2,
    MapPin,
    Pencil,
    Search,
    User,
    UserRoundX,
    X,
} from 'lucide-react';
import { ShortcutModalScope } from '../../shortcuts';
import { useTranslation } from 'react-i18next';
import { useViewportMetrics } from '../../hooks/useViewportMetrics';
import MetadataItem from './Components/MetadataItem';
import { formatMediaTime, formatSize } from '../../utils/fileUtils';
import { api } from '../../lib/api';
import { useExternalService } from '../../config';
import ExternalServiceUnavailable from '../common/ExternalServiceUnavailable';
import { BREAKPOINT } from '../../theme/breakpoints';

const SMART_THUMBNAIL_ROOT_MARGIN = '10% 0px';

const DeferredThumbnailImage: React.FC<{
    src: string;
    alt?: string;
    style?: React.CSSProperties;
    onError?: React.ReactEventHandler<HTMLImageElement>;
}> = ({ src, alt = '', style, onError }) => {
    const imgRef = useRef<HTMLImageElement | null>(null);
    const [shouldLoad, setShouldLoad] = useState(false);

    // Reset during render when the src changes (same pattern as Thumbnail.tsx):
    // doing it in the effect below let the <img> commit with the new src while
    // `shouldLoad` was still true from the previous image, starting a request
    // before the observer had a chance to defer it.
    const [loadedFor, setLoadedFor] = useState(src);
    if (loadedFor !== src) {
        setLoadedFor(src);
        setShouldLoad(false);
    }

    // Without IntersectionObserver there is nothing to wait for, so the src is
    // set on the first render instead of by an effect setState.
    const lazyLoads = typeof IntersectionObserver !== 'undefined';

    useEffect(() => {
        const node = imgRef.current;
        if (!node || !src || !lazyLoads) return undefined;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    setShouldLoad(true);
                    observer.disconnect();
                }
            },
            { root: null, rootMargin: SMART_THUMBNAIL_ROOT_MARGIN, threshold: 0 },
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [src, lazyLoads]);

    return (
        <img
            ref={imgRef}
            src={src && (shouldLoad || !lazyLoads) ? src : undefined}
            alt={alt}
            onError={onError}
            style={style}
        />
    );
};

export interface PreviewPhotoAsset {
    size?: number | null;
    mime?: string | null;
    media_type?: string | null;
    width?: number | null;
    height?: number | null;
    duration_ms?: number | null;
    captured_at?: string | null;
    modified_at?: number | null;
    gps_lat?: number | null;
    gps_lon?: number | null;
    gps_alt?: number | null;
    place_label?: string | null;
    full_address?: string | null;
    postal_code?: string | null;
    camera_make?: string | null;
    camera_model?: string | null;
    lens_model?: string | null;
    iso?: string | null;
    f_number?: string | null;
    exposure_time?: string | null;
    focal_length?: string | null;
    orientation?: string | null;
    photo_index_status?: string;
    derivative_status?: string | null;
    derivative_error?: string | null;
    derivative_updated_at?: number | null;
    face_count?: number | null;
    has_faces?: boolean;
    preview_url?: string | null;
    thumbnail_url?: string | null;
    high_quality_url?: string | null;
}

export interface PreviewPhotoFace {
    id: number;
    person_id?: number | null;
    person_name?: string | null;
    person_is_unnamed?: boolean;
    effective_cluster_id?: number | null;
    effective_cluster_key?: string | null;
    cluster_key?: string | null;
    frame_ms?: number | null;
    bbox_x?: number | null;
    bbox_y?: number | null;
    bbox_w?: number | null;
    bbox_h?: number | null;
    confidence?: number | null;
    manual_status?: string;
}

export interface PreviewPhotoDetail {
    asset: PreviewPhotoAsset;
    faces: PreviewPhotoFace[];
}

export interface PreviewPhotoPerson {
    id: number;
    display_name: string;
    is_unnamed?: boolean;
    primary_cluster_id?: number | null;
    representative_face_id?: number | null;
    cluster_ids: number[];
    asset_count?: number;
    face_count?: number;
}

interface PreviewMetadata {
    name: string;
    size: number;
    mime?: string | null;
    width?: number | null;
    height?: number | null;
    durationMs?: number | null;
    mediaType?: string | null;
}

interface RichStream {
    codec_type?: string;
    width?: unknown;
    height?: unknown;
    avg_frame_rate?: unknown;
    r_frame_rate?: unknown;
    codec_long_name?: unknown;
    codec_name?: unknown;
    pix_fmt?: unknown;
    tags?: Record<string, unknown>;
    [key: string]: unknown;
}

interface RichMetadata {
    format?: {
        tags?: Record<string, unknown>;
        duration?: unknown;
        size?: unknown;
        format_name?: unknown;
        [key: string]: unknown;
    };
    tags?: Record<string, unknown>;
    streams?: RichStream[];
    [key: string]: unknown;
}

interface MediaInfoSheetProps {
    layout?: 'sheet' | 'inline';
    open: boolean;
    onClose: () => void;
    metadata: PreviewMetadata;
    richMetadata?: RichMetadata;
    photoDetail?: PreviewPhotoDetail | null;
    faceThumbnailUrl?: (faceId: number) => string;
    onFaceSelect?: (face: PreviewPhotoFace) => void;
    onFaceSetName?: (face: PreviewPhotoFace, name: string) => Promise<void>;
    onFaceMarkNotFace?: (face: PreviewPhotoFace) => Promise<void>;
    onFaceMoveToPerson?: (
        face: PreviewPhotoFace,
        person: PreviewPhotoPerson,
    ) => Promise<void>;
    onFaceUnassign?: (face: PreviewPhotoFace) => Promise<void>;
    loadFacePeople?: () => Promise<PreviewPhotoPerson[]>;
    /** Session-local rotation (degrees) already applied client-side but not yet
     * reflected in the fetched metadata; shifts the displayed Orientation. */
    sessionRotationDegrees?: number;
}

const faceThumbnailUrlById = (faceId: number) => api.fs(`photos/faces/${faceId}/thumbnail`);

const ORIENTATION_DEGREES_BY_LABEL: Record<string, number> = {
    'Horizontal (normal)': 0,
    'Mirror horizontal': 0,
    'Rotate 180': 180,
    'Mirror vertical': 0,
    'Mirror horizontal and rotate 270 CW': 270,
    'Rotate 90 CW': 90,
    'Mirror horizontal and rotate 90 CW': 90,
    'Rotate 270 CW': 270,
};

const ORIENTATION_NUMERIC_DEGREES: Record<string, number> = {
    '1': 0, '2': 0, '3': 180, '4': 0, '5': 270, '6': 90, '7': 90, '8': 270,
};

const ORIENTATION_LABEL_BY_DEGREES = ['Horizontal (normal)', 'Rotate 90 CW', 'Rotate 180', 'Rotate 270 CW'];

const applySessionRotationToOrientation = (
    base: string | null | undefined,
    deltaDegrees: number,
): string | null | undefined => {
    if (!deltaDegrees) return base;
    const trimmed = base?.trim() ?? '';
    const baseDegrees = ORIENTATION_DEGREES_BY_LABEL[trimmed]
        ?? ORIENTATION_NUMERIC_DEGREES[trimmed]
        ?? 0;
    const total = (((baseDegrees + deltaDegrees) % 360) + 360) % 360;
    return ORIENTATION_LABEL_BY_DEGREES[Math.round(total / 90) % 4];
};

const asText = (value: unknown): string | null => {
    if (value == null) return null;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed ? trimmed : null;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return null;
};

const asNumber = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
};

const formatCoordinate = (value: number | null | undefined) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return value.toFixed(5);
};

const normalizeHemisphere = (value: unknown) => {
    const text = asText(value)?.toUpperCase();
    if (!text) return null;
    for (const token of text.split(/[^A-Z]+/).filter(Boolean)) {
        if (token === 'S' || token === 'SOUTH' || token === 'W' || token === 'WEST') return -1;
        if (token === 'N' || token === 'NORTH' || token === 'E' || token === 'EAST') return 1;
    }
    return null;
};

const parseCoordinateValue = (value: unknown, ref?: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value)) {
        const hemisphere = normalizeHemisphere(ref);
        return hemisphere === -1 ? -Math.abs(value) : hemisphere === 1 ? Math.abs(value) : value;
    }

    const text = asText(value);
    if (!text) return null;

    const hemisphere = normalizeHemisphere(text) ?? normalizeHemisphere(ref);
    const decimalMatch = text.match(/[-+]?\d+(?:\.\d+)?/);
    if (!decimalMatch) return null;

    const hasDmsMarkers = /[°º'′"″]|deg|degrees?/i.test(text);
    const numbers = text.match(/[-+]?\d+(?:\.\d+)?/g) ?? [];
    let coordinate: number | null = null;

    if ((hasDmsMarkers || (hemisphere != null && numbers.length >= 2)) && numbers.length >= 1) {
        const degrees = Number(numbers[0]);
        const minutes = Number(numbers[1] ?? 0);
        const seconds = Number(numbers[2] ?? 0);
        if ([degrees, minutes, seconds].every(Number.isFinite)) {
            const sign = degrees < 0 ? -1 : 1;
            coordinate = sign * (Math.abs(degrees) + (minutes / 60) + (seconds / 3600));
        }
    }

    if (coordinate == null) {
        const parsed = Number(decimalMatch[0]);
        if (Number.isFinite(parsed)) {
            coordinate = parsed;
        }
    }

    if (coordinate == null) return null;
    if (hemisphere === -1) return -Math.abs(coordinate);
    if (hemisphere === 1) return Math.abs(coordinate);
    return coordinate;
};

const formatDateTime = (value: string | number | Date | null | undefined) => {
    if (value == null) return null;
    const date = value instanceof Date
        ? value
        : typeof value === 'number'
            ? new Date(value)
            : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        weekday: 'long',
        hour: '2-digit',
        minute: '2-digit',
    });
};

const deriveFormatBadge = (mime?: string | null, filename?: string, richMetadata?: RichMetadata) => {
    const mimeValue = asText(mime);
    const mimeSubtype = mimeValue?.split('/')[1];
    if (mimeSubtype) {
        const clean = mimeSubtype.replace(/^x-/i, '').toUpperCase();
        if (clean !== 'OCTET-STREAM') return clean;
    }

    const ext = filename?.split('.').pop()?.trim();
    if (ext) return ext.toUpperCase();

    const formatName = asText(richMetadata?.format?.format_name) || asText(richMetadata?.format_name);
    if (formatName) return formatName.split(',')[0].trim().toUpperCase();

    return null;
};

const formatFps = (rate: unknown) => {
    const value = asText(rate);
    if (!value) return null;
    if (value.includes('/')) {
        const [a, b] = value.split('/');
        const num = Number(a);
        const den = Number(b);
        if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
            return `${(num / den).toFixed(2)} fps`;
        }
        return null;
    }

    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return null;
    return `${num.toFixed(2)} fps`;
};

const normalizeExposure = (value: unknown) => {
    const text = asText(value);
    if (!text) return null;
    if (text.endsWith('s')) return text;
    return `${text} s`;
};

const normalizeAperture = (value: unknown) => {
    const text = asText(value);
    if (!text) return null;
    const stripped = text.replace(/^f\/?/i, '');
    return `f/${stripped}`;
};

const normalizeFocalLength = (value: unknown) => {
    const text = asText(value);
    if (!text) return null;
    return text.toLowerCase().includes('mm') ? text : `${text} mm`;
};

const buildOpenStreetMapEmbedUrl = (lat: number, lon: number) => {
    const delta = 0.01;
    const bbox = [
        lon - delta,
        lat - delta,
        lon + delta,
        lat + delta,
    ].join(',');
    return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${lat},${lon}`;
};

const buildOpenStreetMapPageUrl = (lat: number, lon: number) =>
    `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`;

interface MapPreviewCardProps {
    lat: number;
    lon: number;
    placeLabel?: string | null;
    title: string;
    openLabel: string;
    unavailableLabel: string;
}

const MapPreviewCard: React.FC<MapPreviewCardProps> = ({ lat, lon, placeLabel, title, openLabel, unavailableLabel }) => {
    const [loadFailed, setLoadFailed] = useState(false);
    // The embed hands the photo's coordinates to openstreetmap.org, so it
    // follows the same switch as the tile-based maps (Settings → External
    // services → Maps). Off means no request leaves the page; the "open in
    // OpenStreetMap" link stays, since that is the user's own click.
    const tileService = useExternalService('mapTiles');
    const mapAllowed = !tileService.isLoading && tileService.available;
    const mapUrl = useMemo(() => buildOpenStreetMapEmbedUrl(lat, lon), [lat, lon]);
    const mapPageUrl = useMemo(() => buildOpenStreetMapPageUrl(lat, lon), [lat, lon]);

    return (
        <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-4)',
        }}>
            <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 'var(--space-5)',
            }}>
                <strong style={{ fontSize: 'var(--text-3)', letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                    {placeLabel || title}
                </strong>
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-4)',
                    flexWrap: 'wrap',
                    justifyContent: 'flex-end',
                }}>
                    <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                        {lat.toFixed(5)}, {lon.toFixed(5)}
                    </span>
                    <a
                        href={mapPageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="ui-secondary-action"
                        style={{
                            padding: 'var(--space-3) var(--space-4)',
                            fontSize: 'var(--text-2)',
                            textDecoration: 'none',
                        }}
                    >
                        {openLabel}
                    </a>
                </div>
            </div>
            <div style={{
                position: 'relative',
                minHeight: '220px',
                borderRadius: 'var(--radius-4)',
                overflow: 'hidden',
                border: '1px solid var(--border-color)',
                background: 'linear-gradient(135deg, var(--info-soft), var(--panel-strong))',
                boxShadow: 'var(--shadow-lg)',
            }}>
                {mapAllowed && !loadFailed && (
                    <iframe
                        title={placeLabel || 'Map'}
                        src={mapUrl}
                        style={{
                            position: 'absolute',
                            inset: 0,
                            width: '100%',
                            height: '100%',
                            border: 'none',
                            pointerEvents: 'auto',
                            filter: 'saturate(0.92) contrast(0.98)',
                        }}
                        loading="lazy"
                        sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
                        referrerPolicy="no-referrer"
                        onLoad={() => setLoadFailed(false)}
                        onError={() => setLoadFailed(true)}
                    />
                )}
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    // A vignette that settles foreign map tiles into the card. Fractions of
                    // --on-media-plate rather than the token itself (0.5 would flatten the map),
                    // and on-media rather than a theme wash because mapnik tiles are light in
                    // both themes.
                    background: 'linear-gradient(180deg, color-mix(in srgb, var(--on-media-plate) 10%, transparent), color-mix(in srgb, var(--on-media-plate) 44%, transparent))',
                    pointerEvents: 'none',
                }} />
                {loadFailed && (
                    <div style={{
                        position: 'absolute',
                        inset: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--on-media-text-muted)',
                        background: 'var(--on-media-scrim)',
                        padding: 'var(--space-6)',
                        textAlign: 'center',
                    }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', alignItems: 'center' }}>
                            <MapPin size={28} />
                            <span>{unavailableLabel}</span>
                        </div>
                    </div>
                )}
                {!tileService.isLoading && !tileService.available && (
                    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-6)' }}>
                        <ExternalServiceUnavailable service="mapTiles" state={tileService} compact />
                    </div>
                )}
            </div>
        </div>
    );
};

const PersonFaceChip: React.FC<{
    name: string;
    thumbnailUrl: string;
    onSelect?: (anchor: HTMLButtonElement) => void;
    selectLabel?: string;
}> = ({ name, thumbnailUrl, onSelect, selectLabel }) => {
    const [failed, setFailed] = useState(false);

    return (
        <button
            type="button"
            title={selectLabel || name}
            onClick={(event) => onSelect?.(event.currentTarget)}
            disabled={!onSelect}
            aria-label={selectLabel || name}
            className="media-info-person-chip no-preview-zoom"
            style={{
                width: '76px',
                minWidth: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 'var(--space-3)',
                margin: 0,
                padding: 'var(--space-2)',
                border: 'none',
                borderRadius: 'var(--radius-3)',
                background: 'transparent',
                color: 'inherit',
                appearance: 'none',
                cursor: onSelect ? 'pointer' : 'default',
            }}
        >
            <span style={{
                width: '58px',
                height: '58px',
                borderRadius: 'var(--radius-pill)',
                overflow: 'hidden',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--surface-active)',
                border: '1px solid var(--border-color)',
                color: 'var(--text-muted)',
                boxShadow: 'var(--shadow-md)',
            }}>
                {failed ? (
                    <User size={24} />
                ) : (
                    <DeferredThumbnailImage
                        src={thumbnailUrl}
                        alt=""
                        onError={() => setFailed(true)}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                )}
            </span>
            <span className="ui-text-ellipsis" style={{
                width: '100%',
                color: 'var(--text-primary)',
                fontSize: 'var(--text-2)',
                fontWeight: 'var(--weight-bold)',
                lineHeight: 'var(--leading-tight)',
                textAlign: 'center',
}}>
                {name || '\u00a0'}
            </span>
        </button>
    );
};

type FaceMenuAnchor = {
    left: number;
    top: number;
    width: number;
    height: number;
};

type FaceActionMode = 'menu' | 'name' | 'reassign' | 'not-face';

const FaceActionOverlay: React.FC<{
    face: PreviewPhotoFace;
    anchor: FaceMenuAnchor;
    thumbnailUrl: string;
    onClose: () => void;
    onJump?: (face: PreviewPhotoFace) => void;
    onSetName?: (face: PreviewPhotoFace, name: string) => Promise<void>;
    onMarkNotFace?: (face: PreviewPhotoFace) => Promise<void>;
    onMoveToPerson?: (face: PreviewPhotoFace, person: PreviewPhotoPerson) => Promise<void>;
    onUnassign?: (face: PreviewPhotoFace) => Promise<void>;
    loadPeople?: () => Promise<PreviewPhotoPerson[]>;
    personThumbnailUrl: (faceId: number) => string;
}> = ({
    face,
    anchor,
    thumbnailUrl,
    onClose,
    onJump,
    onSetName,
    onMarkNotFace,
    onMoveToPerson,
    onUnassign,
    loadPeople,
    personThumbnailUrl,
}) => {
    const { t } = useTranslation();
    const viewport = useViewportMetrics();
    const fallbackViewportWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
    const fallbackViewportHeight = typeof window !== 'undefined' ? window.innerHeight : 0;
    const [mode, setMode] = useState<FaceActionMode>('menu');
    const [nameDraft, setNameDraft] = useState('');
    const [people, setPeople] = useState<PreviewPhotoPerson[]>([]);
    const [peopleLoading, setPeopleLoading] = useState(false);
    const [search, setSearch] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const personName = face.person_is_unnamed ? '' : (face.person_name?.trim() || '');
    const isUnnamed = face.person_id == null || face.person_is_unnamed || !personName;
    const canJump = Boolean(
        onJump && (face.person_id != null || face.effective_cluster_id != null),
    );

    useEffect(() => {
        if (mode !== 'reassign' || !loadPeople) return undefined;
        let cancelled = false;
        setPeopleLoading(true);
        setError(null);
        void loadPeople()
            .then((items) => {
                if (!cancelled) setPeople(items);
            })
            .catch((loadError: unknown) => {
                if (!cancelled) {
                    setError(loadError instanceof Error
                        ? loadError.message
                        : t('preview.mediaInfo.faceActions.loadPeopleFailed', 'Failed to load people'));
                }
            })
            .finally(() => {
                if (!cancelled) setPeopleLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [loadPeople, mode, t]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !busy) onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [busy, onClose]);

    const runAction = async (action: () => Promise<void>) => {
        setBusy(true);
        setError(null);
        try {
            await action();
            onClose();
        } catch (actionError: unknown) {
            setError(actionError instanceof Error
                ? actionError.message
                : t('preview.mediaInfo.faceActions.actionFailed', 'The operation failed'));
        } finally {
            setBusy(false);
        }
    };

    const menuButtonStyle = (danger = false): React.CSSProperties => ({
        width: '100%',
        minHeight: '42px',
        padding: 'var(--space-4) var(--space-5)',
        border: 'none',
        borderRadius: 'var(--radius-2)',
        background: 'transparent',
        color: danger ? 'var(--danger)' : 'var(--text-primary)',
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--space-4)',
        textAlign: 'left',
        fontSize: 'var(--text-3)',
        fontWeight: 'var(--weight-bold)',
        cursor: 'pointer',
    });

    if (mode === 'menu') {
        const viewportMargin = 12;
        const viewportWidth = Math.max(viewport.width || fallbackViewportWidth, 320);
        const viewportHeight = Math.max(viewport.height || fallbackViewportHeight, 240);
        const visibleButtons = [
            isUnnamed && onSetName,
            canJump,
            onMarkNotFace,
            !isUnnamed && onMoveToPerson && onUnassign,
        ].filter(Boolean).length;
        const menuEstimatedHeight = 64 + (visibleButtons * 48);
        const menuHeight = Math.max(0, Math.min(menuEstimatedHeight, viewportHeight - (viewportMargin * 2)));
        const showBelow = (viewportHeight - (anchor.top + anchor.height) - viewportMargin) >= Math.min(menuEstimatedHeight, 220)
            || (viewportHeight - (anchor.top + anchor.height) - viewportMargin) >= (anchor.top - viewportMargin);
        const menuWidth = Math.max(0, Math.min(312, viewportWidth - (viewportMargin * 2)));
        const left = Math.min(
            viewportWidth - menuWidth - viewportMargin,
            Math.max(viewportMargin, anchor.left + anchor.width / 2 - menuWidth / 2),
        );
        const top = showBelow
            ? Math.min(
                viewportHeight - menuHeight - viewportMargin,
                anchor.top + anchor.height + 8,
            )
            : Math.max(
                viewportMargin,
                anchor.top - menuHeight - 8,
            );
        return createPortal(
            <>
                {/* Holds the keyboard while the menu is up, so the preview
                    overlay below does not act on Escape or the arrow keys. */}
                <ShortcutModalScope />
                <div
                    role="presentation"
                    onPointerDown={onClose}
                    style={{ position: 'fixed', inset: 0, zIndex: 'var(--z-over-viewer-backdrop)' }}
                />
                <motion.div
                    role="menu"
                    initial={{ opacity: 0, scale: 0.96, y: showBelow ? -4 : 4 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    className="glass no-preview-zoom"
                    style={{
                        position: 'fixed',
                        zIndex: 'var(--z-over-viewer-menu)',
                        left,
                        top,
                        width: menuWidth,
                        maxHeight: menuHeight,
                        boxSizing: 'border-box',
                        padding: 'var(--space-4)',
                        borderRadius: 'var(--radius-3)',
                        border: '1px solid var(--border-color)',
                        background: 'var(--panel-strong)',
                        boxShadow: 'var(--shadow-lg)',
                        overflowY: 'auto',
                    }}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 'var(--space-4)',
                        padding: 'var(--space-3) var(--space-4) var(--space-4)',
                        borderBottom: '1px solid var(--border-color)',
                        marginBottom: 'var(--space-2)',
                    }}>
                        <span style={{
                            width: 34,
                            height: 34,
                            borderRadius: '50%',
                            overflow: 'hidden',
                            background: 'var(--surface-active)',
                            flex: '0 0 auto',
                        }}>
                            <DeferredThumbnailImage
                                src={thumbnailUrl}
                                alt=""
                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                            />
                        </span>
                        <span className="ui-text-ellipsis" style={{
                            minWidth: 0,
                            fontSize: 'var(--text-2)',
                            fontWeight: 'var(--weight-bold)',
                            color: 'var(--text-primary)',
}}>
                            {personName || t('preview.mediaInfo.faceActions.unnamed', 'Name not set')}
                        </span>
                    </div>

                    {isUnnamed && onSetName && (
                        <button
                            type="button"
                            role="menuitem"
                            style={menuButtonStyle()}
                            onClick={() => {
                                setError(null);
                                setMode('name');
                            }}
                        >
                            <Pencil size={17} />
                            <span style={{ flex: 1 }}>
                                {t('preview.mediaInfo.faceActions.setName', 'Set name')}
                            </span>
                            <ChevronRight size={16} />
                        </button>
                    )}

                    {canJump && (
                        <button
                            type="button"
                            role="menuitem"
                            style={menuButtonStyle()}
                            onClick={() => {
                                onClose();
                                onJump?.(face);
                            }}
                        >
                            <ExternalLink size={17} />
                            {t('preview.mediaInfo.faceActions.jump', 'Open in People')}
                        </button>
                    )}

                    {onMarkNotFace && (
                        <button
                            type="button"
                            role="menuitem"
                            style={menuButtonStyle(true)}
                            onClick={() => {
                                setError(null);
                                setMode('not-face');
                            }}
                        >
                            <AlertTriangle size={17} />
                            {t(
                                'preview.mediaInfo.faceActions.notFace',
                                'This is not a human face',
                            )}
                        </button>
                    )}

                    {!isUnnamed && onMoveToPerson && onUnassign && (
                        <button
                            type="button"
                            role="menuitem"
                            style={menuButtonStyle(true)}
                            onClick={() => {
                                setError(null);
                                setMode('reassign');
                            }}
                        >
                            <UserRoundX size={17} />
                            <span className="ui-text-ellipsis" style={{
                                flex: 1,
                                minWidth: 0,
}}>
                                {t('preview.mediaInfo.faceActions.notPerson', {
                                    name: personName,
                                    defaultValue: 'This is not {{name}}',
                                })}
                            </span>
                            <ChevronRight size={16} />
                        </button>
                    )}
                </motion.div>
            </>,
            document.body,
        );
    }

    const filteredPeople = people
        .filter((person) => person.id !== face.person_id)
        .filter((person) => !person.is_unnamed && person.display_name.trim())
        .filter((person) => (
            !search.trim()
            || person.display_name.toLowerCase().includes(search.trim().toLowerCase())
        ));
    const dialogTitle = mode === 'name'
        ? t('preview.mediaInfo.faceActions.setName', 'Set name')
        : mode === 'not-face'
            ? t('preview.mediaInfo.faceActions.notFace', 'This is not a human face')
            : t('preview.mediaInfo.faceActions.notPerson', {
                name: personName,
                defaultValue: 'This is not {{name}}',
            });

    return createPortal(
        <div style={{
            position: 'fixed',
            top: viewport.offsetTop,
            left: viewport.offsetLeft,
            width: viewport.width || fallbackViewportWidth,
            height: viewport.height || fallbackViewportHeight,
            zIndex: 'var(--z-over-viewer-sheet)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: `${viewport.width < BREAKPOINT.COMPACT ? 12 : 18}px`,
            boxSizing: 'border-box',
            overflow: 'hidden',
        }}>
            <ShortcutModalScope />
            <motion.div
                className="modal-backdrop modal-backdrop--nested"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                onClick={() => {
                    if (!busy) onClose();
                }}
                style={{ '--backdrop-blur': '8px' }}
            />
            <motion.div
                role="dialog"
                aria-modal="true"
                aria-label={dialogTitle}
                initial={{ opacity: 0, scale: 0.96, y: 14 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                className="modal-sheet modal-sheet--nested"
                onClick={(event) => event.stopPropagation()}
                style={{ width: mode === 'reassign' ? 'min(620px, 100%)' : 'min(420px, 100%)', maxHeight: viewport.height > 0 ? `${Math.min(720, Math.max(0, viewport.height - ((viewport.width < BREAKPOINT.COMPACT ? 12 : 18) * 2)))}px` : 'min(720px, calc(var(--app-viewport-height) - 36px))' }}
            >
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-4)',
                    padding: 'var(--space-6)',
                    borderBottom: '1px solid var(--border-color)',
                }}>
                    <strong className="ui-text-ellipsis" style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 'var(--text-4)',
}}>
                        {dialogTitle}
                    </strong>
                    <button
                        type="button"
                        className="ui-secondary-action"
                        onClick={onClose}
                        disabled={busy}
                        aria-label={t('common.close', 'Close')}
                        style={{ width: 34, height: 34, padding: 0, borderRadius: 'var(--radius-2)' }}
                    >
                        <X size={17} />
                    </button>
                </div>

                <div style={{
                    padding: 'var(--space-6)',
                    overflowY: 'auto',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-5)',
                }}>
                    {mode === 'name' && (
                        <form
                            onSubmit={(event) => {
                                event.preventDefault();
                                const nextName = nameDraft.trim();
                                if (nextName && onSetName) {
                                    void runAction(() => onSetName(face, nextName));
                                }
                            }}
                            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}
                        >
                            <input
                                autoFocus
                                className="glass-input"
                                value={nameDraft}
                                onChange={(event) => setNameDraft(event.target.value)}
                                placeholder={t(
                                    'preview.mediaInfo.faceActions.namePlaceholder',
                                    'Person name',
                                )}
                                disabled={busy}
                            />
                            <button
                                type="submit"
                                className="ui-primary-action"
                                disabled={busy || !nameDraft.trim()}
                                style={{ alignSelf: 'flex-end' }}
                            >
                                {busy ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                                {t('common.save', 'Save')}
                            </button>
                        </form>
                    )}

                    {mode === 'not-face' && (
                        <>
                            <p style={{
                                margin: 0,
                                color: 'var(--text-secondary)',
                                fontSize: 'var(--text-3)',
                                lineHeight: 'var(--leading-normal)',
                            }}>
                                {t(
                                    'preview.mediaInfo.faceActions.notFaceConfirm',
                                    'Remove this detection from People? This only affects this face.',
                                )}
                            </p>
                            <button
                                type="button"
                                disabled={busy || !onMarkNotFace}
                                onClick={() => {
                                    if (onMarkNotFace) void runAction(() => onMarkNotFace(face));
                                }}
                                style={{
                                    alignSelf: 'flex-end',
                                    minHeight: 40,
                                    padding: 'var(--space-4) var(--space-5)',
                                    borderRadius: 'var(--radius-2)',
                                    border: '1px solid var(--danger-border)',
                                    background: 'var(--danger-soft)',
                                    color: 'var(--danger)',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 'var(--space-4)',
                                    fontWeight: 'var(--weight-bold)',
                                    cursor: busy ? 'wait' : 'pointer',
                                }}
                            >
                                {busy ? <Loader2 size={16} className="animate-spin" /> : <AlertTriangle size={16} />}
                                {t('preview.mediaInfo.faceActions.notFace', 'This is not a human face')}
                            </button>
                        </>
                    )}

                    {mode === 'reassign' && (
                        <>
                            <p style={{
                                margin: 0,
                                color: 'var(--text-secondary)',
                                fontSize: 'var(--text-3)',
                                lineHeight: 'var(--leading-normal)',
                            }}>
                                {t(
                                    'preview.mediaInfo.faceActions.chooseDestination',
                                    'Assign this face to another person, or leave it unassigned.',
                                )}
                            </p>
                            <div style={{ position: 'relative' }}>
                                <Search
                                    size={16}
                                    style={{
                                        position: 'absolute',
                                        left: 12,
                                        top: '50%',
                                        transform: 'translateY(-50%)',
                                        color: 'var(--text-muted)',
                                        pointerEvents: 'none',
                                    }}
                                />
                                <input
                                    className="glass-input"
                                    value={search}
                                    onChange={(event) => setSearch(event.target.value)}
                                    placeholder={t(
                                        'preview.mediaInfo.faceActions.searchPeople',
                                        'Search people',
                                    )}
                                    style={{ width: '100%', paddingLeft: 'var(--space-9)' }}
                                    disabled={busy}
                                />
                            </div>

                            <div style={{
                                minHeight: 120,
                                maxHeight: 330,
                                overflowY: 'auto',
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                                gap: 'var(--space-4)',
                            }}>
                                {peopleLoading ? (
                                    <div style={{
                                        gridColumn: '1 / -1',
                                        minHeight: 120,
                                        display: 'grid',
                                        placeItems: 'center',
                                        color: 'var(--text-muted)',
                                    }}>
                                        <Loader2 size={22} className="animate-spin" />
                                    </div>
                                ) : filteredPeople.length === 0 ? (
                                    <div style={{
                                        gridColumn: '1 / -1',
                                        minHeight: 120,
                                        display: 'grid',
                                        placeItems: 'center',
                                        color: 'var(--text-muted)',
                                        fontSize: 'var(--text-3)',
                                    }}>
                                        {t(
                                            'preview.mediaInfo.faceActions.noPeople',
                                            'No other people found',
                                        )}
                                    </div>
                                ) : filteredPeople.map((person) => (
                                    <button
                                        key={person.id}
                                        type="button"
                                        disabled={busy}
                                        onClick={() => {
                                            if (onMoveToPerson) {
                                                void runAction(() => onMoveToPerson(face, person));
                                            }
                                        }}
                                        style={{
                                            minWidth: 0,
                                            padding: 'var(--space-4)',
                                            borderRadius: 'var(--radius-3)',
                                            border: '1px solid var(--border-color)',
                                            background: 'var(--surface-hover)',
                                            color: 'var(--text-primary)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 'var(--space-4)',
                                            cursor: busy ? 'wait' : 'pointer',
                                            textAlign: 'left',
                                        }}
                                    >
                                        <span style={{
                                            width: 38,
                                            height: 38,
                                            flex: '0 0 auto',
                                            borderRadius: '50%',
                                            overflow: 'hidden',
                                            display: 'grid',
                                            placeItems: 'center',
                                            background: 'var(--surface-active)',
                                        }}>
                                            {person.representative_face_id ? (
                                                <DeferredThumbnailImage
                                                    src={personThumbnailUrl(person.representative_face_id)}
                                                    alt=""
                                                    style={{
                                                        width: '100%',
                                                        height: '100%',
                                                        objectFit: 'cover',
                                                    }}
                                                />
                                            ) : <User size={18} />}
                                        </span>
                                        <span className="ui-text-ellipsis" style={{
                                            minWidth: 0,
                                            fontSize: 'var(--text-2)',
                                            fontWeight: 'var(--weight-bold)',
}}>
                                            {person.display_name}
                                        </span>
                                    </button>
                                ))}
                            </div>

                            <button
                                type="button"
                                disabled={busy || !onUnassign}
                                onClick={() => {
                                    if (onUnassign) void runAction(() => onUnassign(face));
                                }}
                                style={{
                                    minHeight: 42,
                                    padding: 'var(--space-4) var(--space-5)',
                                    borderRadius: 'var(--radius-2)',
                                    border: '1px solid var(--danger-border)',
                                    background: 'var(--danger-soft)',
                                    color: 'var(--danger)',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 'var(--space-4)',
                                    fontWeight: 'var(--weight-bold)',
                                    cursor: busy ? 'wait' : 'pointer',
                                }}
                            >
                                {busy ? <Loader2 size={16} className="animate-spin" /> : <UserRoundX size={16} />}
                                {t('preview.mediaInfo.faceActions.unassign', 'Leave unassigned')}
                            </button>
                        </>
                    )}

                    {error && (
                        <div style={{
                            padding: 'var(--space-4) var(--space-5)',
                            borderRadius: 'var(--radius-2)',
                            border: '1px solid var(--danger-border)',
                            background: 'var(--danger-soft)',
                            color: 'var(--danger)',
                            fontSize: 'var(--text-2)',
                        }}>
                            {error}
                        </div>
                    )}
                </div>
            </motion.div>
        </div>,
        document.body,
    );
};

const MediaInfoSheet: React.FC<MediaInfoSheetProps> = ({
    layout,
    open,
    onClose,
    metadata,
    richMetadata,
    photoDetail,
    faceThumbnailUrl,
    onFaceSelect,
    onFaceSetName,
    onFaceMarkNotFace,
    onFaceMoveToPerson,
    onFaceUnassign,
    loadFacePeople,
    sessionRotationDegrees = 0,
}) => {
    const { t } = useTranslation();
    const [faceAction, setFaceAction] = useState<{
        face: PreviewPhotoFace;
        anchor: FaceMenuAnchor;
    } | null>(null);

    const asset = photoDetail?.asset;
    const faces = useMemo(
        () => (photoDetail?.faces ?? []).filter(
            (face) => face.manual_status !== 'not_a_face' && face.manual_status !== 'ignored',
        ),
        [photoDetail?.faces],
    );
    const isVideo = (metadata.mediaType || asset?.media_type || '').toLowerCase() === 'video';

    const rich = richMetadata && typeof richMetadata === 'object' ? richMetadata : {};
    const tags = rich?.format?.tags || rich?.tags || {};
    const streams = Array.isArray(rich?.streams) ? (rich.streams as RichStream[]) : [];
    const videoStream: RichStream | undefined = streams.find((stream) => stream?.codec_type === 'video');
    const audioStream: RichStream | undefined = streams.find((stream) => stream?.codec_type === 'audio');
    const videoFrameRate = videoStream ? (videoStream.avg_frame_rate || videoStream.r_frame_rate) : null;

    const getTag = (keys: string[]) => {
        for (const key of keys) {
            const candidates = [
                tags?.[key],
                tags?.[key.toLowerCase()],
                tags?.[key.toUpperCase()],
                rich?.[key],
                rich?.[key.toLowerCase()],
                rich?.[key.toUpperCase()],
            ];

            for (const candidate of candidates) {
                const text = asText(candidate);
                if (text) return text;
            }
        }

        for (const stream of streams) {
            const streamTags = stream?.tags || {};
            for (const key of keys) {
                const candidates = [
                    streamTags?.[key],
                    streamTags?.[key.toLowerCase()],
                    streamTags?.[key.toUpperCase()],
                ];

                for (const candidate of candidates) {
                    const text = asText(candidate);
                    if (text) return text;
                }
            }
        }

        return null;
    };

    const capturedAt = formatDateTime(asset?.captured_at) || formatDateTime(getTag(['DateTimeOriginal', 'CreateDate', 'ModifyDate', 'creation_time']));

    const modifiedAt = formatDateTime(asset?.modified_at ? asset.modified_at * 1000 : null) || formatDateTime(getTag(['ModifyDate']));

    const cameraMake = asset?.camera_make || getTag(['Make', 'CameraMake', 'com.apple.quicktime.make']);
    const cameraModel = asset?.camera_model || getTag(['Model', 'CameraModelName', 'LocalModel', 'com.apple.quicktime.model']);
    const camera = (cameraMake && cameraModel && cameraModel.toLowerCase().includes(cameraMake.toLowerCase()))
        ? cameraModel
        : [cameraMake, cameraModel].filter(Boolean).join(' ').trim() || null;

    const lensModel = asset?.lens_model || getTag(['LensModel', 'LensID', 'LensInfo']);
    const iso = asset?.iso || getTag(['ISO', 'ISOSpeedRatings', 'ISOValue']);
    const aperture = normalizeAperture(asset?.f_number || getTag(['FNumber', 'Aperture', 'ApertureValue']));
    const exposure = normalizeExposure(asset?.exposure_time || getTag(['ExposureTime', 'ShutterSpeed', 'ShutterSpeedValue']));
    const focalLength = normalizeFocalLength(asset?.focal_length || getTag(['FocalLength', 'FocalLengthIn35mmFormat']));
    const orientation = applySessionRotationToOrientation(
        asset?.orientation || getTag(['Orientation']),
        sessionRotationDegrees,
    );

    const width = asset?.width
        ?? asNumber(getTag(['ImageWidth', 'ExifImageWidth']))
        ?? asNumber(videoStream?.width)
        ?? asNumber(rich?.width);
    const height = asset?.height
        ?? asNumber(getTag(['ImageHeight', 'ExifImageHeight']))
        ?? asNumber(videoStream?.height)
        ?? asNumber(rich?.height);

    const durationMs = asset?.duration_ms
        ?? (asNumber(rich?.format?.duration) != null ? Math.round(asNumber(rich?.format?.duration)! * 1000) : null);

    const mediaMime = asset?.mime || metadata.mime || getTag(['MIMEType']) || null;
    const formatBadge = deriveFormatBadge(mediaMime, metadata.name, richMetadata);
    const fileSize = asset?.size ?? metadata.size ?? asNumber(rich?.FileSize) ?? asNumber(rich?.format?.size) ?? null;

    const summaryPieces: string[] = [];
    if (isVideo && durationMs != null) {
        summaryPieces.push(formatMediaTime(durationMs / 1000));
    }
    if (!isVideo && width && height) {
        const megapixels = (width * height) / 1_000_000;
        summaryPieces.push(`${megapixels >= 10 ? Math.round(megapixels) : megapixels.toFixed(1)} MP`);
    }
    if (width && height) {
        summaryPieces.push(`${width} × ${height}`);
    }
    if (fileSize != null) {
        summaryPieces.push(formatSize(fileSize));
    }

    const locationLabel = asset?.place_label || null;
    const fullAddress = asset?.full_address
        || asText(getTag(['Address', 'LocationShownLocationName', 'LocationCreatedLocationName']))
        || null;
    const postalCode = asset?.postal_code
        || asText(getTag(['PostalCode', 'LocationShownPostalCode', 'LocationCreatedPostalCode']))
        || null;
    const richGpsLat = parseCoordinateValue(getTag(['GPSLatitude']), getTag(['GPSLatitudeRef']));
    const richGpsLon = parseCoordinateValue(getTag(['GPSLongitude']), getTag(['GPSLongitudeRef']));
    const assetGpsLat = typeof asset?.gps_lat === 'number' && Number.isFinite(asset.gps_lat) ? asset.gps_lat : null;
    const assetGpsLon = typeof asset?.gps_lon === 'number' && Number.isFinite(asset.gps_lon) ? asset.gps_lon : null;
    const gpsLat = richGpsLat ?? assetGpsLat;
    const gpsLon = richGpsLon ?? assetGpsLon;
    const gpsAlt = asset?.gps_alt ?? asNumber(getTag(['GPSAltitude']));
    const coordinates = gpsLat != null && gpsLon != null
        ? `${formatCoordinate(gpsLat)}, ${formatCoordinate(gpsLon)}`
        : null;

    const peopleFaces = useMemo(() => {
        const unknownPerson = t('preview.mediaInfo.unknownPerson', 'Unknown');
        // Videos carry one face record per sampled frame, so collapse records
        // that resolve to the same person/cluster into a single chip.
        const byIdentity = new Map<string, PreviewPhotoFace>();
        for (const face of faces) {
            const identity = face.person_id != null
                ? `person:${face.person_id}`
                : face.effective_cluster_id != null
                    ? `cluster:${face.effective_cluster_id}`
                    : `face:${face.id}`;
            const current = byIdentity.get(identity);
            if (!current || (face.confidence ?? 0) > (current.confidence ?? 0)) {
                byIdentity.set(identity, face);
            }
        }
        return Array.from(byIdentity.values()).map((face) => ({
            face,
            name: face.person_is_unnamed ? '' : (asText(face.person_name) || ''),
            accessibleName: face.person_is_unnamed
                ? unknownPerson
                : (asText(face.person_name) || unknownPerson),
        }));
    }, [faces, t]);
    const faceTotal = peopleFaces.length || asset?.face_count || 0;

    const hasOverview = Boolean(capturedAt || modifiedAt || camera || formatBadge || summaryPieces.length > 0);
    const hasPhotoMeta = Boolean(lensModel || iso || aperture || exposure || focalLength || orientation);
    const hasVideoMeta = isVideo && Boolean(durationMs != null || videoStream || audioStream || width || height || formatFps(videoFrameRate));
    const hasLocation = Boolean(locationLabel || fullAddress || postalCode || coordinates || gpsAlt != null);
    const hasPeople = peopleFaces.length > 0;

    const headerDate = capturedAt || modifiedAt || null;
    const isInline = layout === 'inline';
    const shouldRender = isInline || open;
    const hasFaceMenu = Boolean(
        onFaceSelect
        || onFaceSetName
        || onFaceMarkNotFace
        || onFaceMoveToPerson
        || onFaceUnassign,
    );
    const locationMap = gpsLat != null && gpsLon != null ? (
        <MapPreviewCard
            lat={gpsLat}
            lon={gpsLon}
            placeLabel={locationLabel}
            title={t('preview.mediaInfo.map', 'Map')}
            openLabel={t('preview.mediaInfo.openMap', 'Open map')}
            unavailableLabel={t('preview.mediaInfo.mapUnavailable', 'Map preview unavailable')}
        />
    ) : null;

    const content = (
        <div
            className={isInline ? 'media-info-inline__content' : 'media-info-sheet__panel glass'}
            style={isInline ? {
                display: 'flex',
                flexDirection: 'column',
                width: '100%',
                height: '100%',
                minHeight: 0,
            } : undefined}
        >
            {!isInline && (
                <div style={{
                    display: 'flex',
                    justifyContent: 'center',
                    padding: 'var(--space-5) 0 var(--space-3)',
                }}>
                    <div style={{
                        width: '44px',
                        height: '5px',
                        borderRadius: 'var(--radius-pill)',
                        background: 'var(--border-strong)',
                    }} />
                </div>
            )}

            <div style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 'var(--space-6)',
                padding: isInline ? '0 0 var(--space-4)' : '0 var(--space-6) var(--space-4)',
            }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                    {headerDate && (
                        <div style={{
                            fontSize: 'var(--text-5)',
                            lineHeight: 'var(--leading-tight)',
                            fontWeight: 'var(--weight-bold)',
                            color: 'var(--text-primary)',
                            marginBottom: 'var(--space-1)',
                            wordBreak: 'break-word',
                        }}>
                            {headerDate}
                        </div>
                    )}
                    <div style={{
                        fontSize: 'var(--text-3)',
                        lineHeight: 'var(--leading-normal)',
                        color: 'var(--text-muted)',
                        wordBreak: 'break-word',
                    }}>
                        {metadata.name}
                    </div>
                </div>

                {!isInline && (
                    <button
                        type="button"
                        onClick={onClose}
                        className="ui-secondary-action"
                        style={{
                            padding: 'var(--space-4)',
                            flexShrink: 0,
                        }}
                        aria-label={t('common.close', 'Close')}
                    >
                        <X size={18} />
                    </button>
                )}
            </div>

            <div style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 'var(--space-4)',
                padding: isInline ? '0 0 var(--space-5)' : '0 var(--space-6) var(--space-5)',
            }}>
                {formatBadge && (
                    <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-3)',
                        padding: 'var(--space-3) var(--space-5)',
                        borderRadius: 'var(--radius-pill)',
                        background: 'var(--surface-active)',
                        color: 'var(--text-primary)',
                        fontSize: 'var(--text-2)',
                        fontWeight: 'var(--weight-bold)',
                        letterSpacing: '0.03em',
                    }}>
                        <Info size={13} />
                        {formatBadge}
                    </span>
                )}
                {hasPeople && (
                    <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 'var(--space-3)',
                        padding: 'var(--space-3) var(--space-5)',
                        borderRadius: 'var(--radius-pill)',
                        background: 'var(--accent-soft)',
                        color: 'var(--accent-on-soft)',
                        fontSize: 'var(--text-2)',
                        fontWeight: 'var(--weight-bold)',
                    }}>
                        <User size={13} />
                        {t('preview.mediaInfo.peopleCount', { count: faceTotal, defaultValue: '{{count}} faces' })}
                    </span>
                )}
            </div>

            <div style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-6)',
                flex: 1,
                minHeight: 0,
                padding: isInline ? '0' : '0 var(--space-6) calc(16px + env(safe-area-inset-bottom))',
                overflowY: 'auto',
                WebkitOverflowScrolling: 'touch',
            }} className="scrollbar-hidden">
                {hasOverview && (
                    <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                        <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 'var(--space-4)',
                        }}>
                            <strong style={{ fontSize: 'var(--text-3)', letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                                {t('preview.mediaInfo.overview', 'Overview')}
                            </strong>
                        </div>
                        <div className="glass" style={{
                            padding: 'var(--space-5) var(--space-5) var(--space-4)',
                            borderRadius: 'var(--radius-4)',
                            background: 'var(--surface-hover)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 'var(--space-4)',
                        }}>
                            {camera && (
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 'var(--space-5)',
                                }}>
                                    <div style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 'var(--space-4)',
                                        minWidth: 0,
                                        color: 'var(--text-primary)',
                                    }}>
                                        <Camera size={15} style={{ color: 'var(--text-muted)' }} />
                                        <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>
                                            {camera}
                                        </span>
                                    </div>
                                </div>
                            )}
                            {summaryPieces.length > 0 && (
                                <div style={{
                                    fontSize: 'var(--text-3)',
                                    color: 'var(--text-secondary)',
                                    lineHeight: 'var(--leading-normal)',
                                }}>
                                    {summaryPieces.join(' • ')}
                                </div>
                            )}
                            {metadata.mediaType === 'video' && durationMs != null && (
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 'var(--space-4)',
                                    color: 'var(--text-secondary)',
                                    fontSize: 'var(--text-3)',
                                }}>
                                    <Clock size={14} />
                                    <span>{formatMediaTime(durationMs / 1000)}</span>
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {hasPhotoMeta && (
                    <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                        <strong style={{ fontSize: 'var(--text-3)', letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                            {t('preview.mediaInfo.camera', 'Camera')}
                        </strong>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                            {lensModel && <MetadataItem icon={<Camera size={14} />} label={t('preview.mediaInfo.lens', 'Lens')} value={lensModel} compact variant="row" />}
                            {iso && <MetadataItem icon={<Hash size={14} />} label={t('preview.mediaInfo.iso', 'ISO')} value={iso} compact variant="row" />}
                            {aperture && <MetadataItem icon={<Aperture size={14} />} label={t('preview.mediaInfo.aperture', 'Aperture')} value={aperture} compact variant="row" />}
                            {exposure && <MetadataItem icon={<Clock size={14} />} label={t('preview.mediaInfo.exposure', 'Exposure')} value={exposure} compact variant="row" />}
                            {focalLength && <MetadataItem icon={<Camera size={14} />} label={t('preview.mediaInfo.focalLength', 'Focal length')} value={focalLength} compact variant="row" />}
                            {orientation && <MetadataItem icon={<Film size={14} />} label={t('preview.mediaInfo.orientation', 'Orientation')} value={orientation} compact variant="row" />}
                        </div>
                    </section>
                )}

                {hasVideoMeta && (
                    <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                        <strong style={{ fontSize: 'var(--text-3)', letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                            {t('preview.mediaInfo.video', 'Video')}
                        </strong>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                            {durationMs != null && <MetadataItem icon={<Clock size={14} />} label={t('preview.mediaInfo.duration', 'Duration')} value={formatMediaTime(durationMs / 1000)} compact variant="row" />}
                            {width && height && <MetadataItem icon={<Film size={14} />} label={t('preview.mediaInfo.resolution', 'Resolution')} value={`${width} × ${height}`} compact variant="row" />}
                            {formatFps(videoFrameRate) && <MetadataItem icon={<Film size={14} />} label={t('preview.mediaInfo.frameRate', 'Frame rate')} value={formatFps(videoFrameRate) as string} compact variant="row" />}
                            {asText(videoStream?.codec_long_name || videoStream?.codec_name) && <MetadataItem icon={<Film size={14} />} label={t('preview.mediaInfo.videoCodec', 'Video codec')} value={asText(videoStream?.codec_long_name || videoStream?.codec_name) as string} compact variant="row" />}
                            {asText(audioStream?.codec_long_name || audioStream?.codec_name) && <MetadataItem icon={<Film size={14} />} label={t('preview.mediaInfo.audioCodec', 'Audio codec')} value={asText(audioStream?.codec_long_name || audioStream?.codec_name) as string} compact variant="row" />}
                            {asText(videoStream?.pix_fmt) && <MetadataItem icon={<Hash size={14} />} label={t('preview.mediaInfo.pixelFormat', 'Pixel format')} value={asText(videoStream?.pix_fmt) as string} compact variant="row" />}
                        </div>
                    </section>
                )}

                {hasLocation && (
                    <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                        <strong style={{ fontSize: 'var(--text-3)', letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                            {t('preview.mediaInfo.location', 'Location')}
                        </strong>
                        {locationMap}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                            {locationLabel && <MetadataItem icon={<MapPin size={14} />} label={t('preview.mediaInfo.place', 'Place')} value={locationLabel} compact variant="row" />}
                            {fullAddress && <MetadataItem icon={<MapPin size={14} />} label={t('preview.mediaInfo.address', 'Address')} value={fullAddress} compact variant="row" />}
                            {postalCode && <MetadataItem icon={<Hash size={14} />} label={t('preview.mediaInfo.postalCode', 'Postal code')} value={postalCode} compact variant="row" />}
                            {coordinates && <MetadataItem icon={<MapPin size={14} />} label={t('preview.mediaInfo.coordinates', 'Coordinates')} value={coordinates} compact variant="row" />}
                            {gpsAlt != null && <MetadataItem icon={<MapPin size={14} />} label={t('preview.mediaInfo.altitude', 'Altitude')} value={`${gpsAlt} m`} compact variant="row" />}
                        </div>
                    </section>
                )}

                {hasPeople && (
                    <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                        <strong style={{ fontSize: 'var(--text-3)', letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                            {t('preview.mediaInfo.people', 'People')}
                        </strong>
                        <div style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            gap: 'var(--space-5) var(--space-4)',
                        }}>
                            {peopleFaces.map((face) => (
                                <PersonFaceChip
                                    key={face.face.id}
                                    name={face.name}
                                    thumbnailUrl={(faceThumbnailUrl || faceThumbnailUrlById)(face.face.id)}
                                    onSelect={hasFaceMenu
                                        ? (anchor) => {
                                            const rect = anchor.getBoundingClientRect();
                                            setFaceAction({
                                                face: face.face,
                                                anchor: {
                                                    left: rect.left,
                                                    top: rect.top,
                                                    width: rect.width,
                                                    height: rect.height,
                                                },
                                            });
                                        }
                                        : undefined}
                                    selectLabel={t(
                                        'preview.mediaInfo.faceActions.openMenu',
                                        {
                                            name: face.accessibleName,
                                            defaultValue: 'Open actions for {{name}}',
                                        },
                                    )}
                                />
                            ))}
                        </div>
                    </section>
                )}
            </div>
        </div>
    );

    const visibleFaceAction = faceAction
        && faces.some((face) => face.id === faceAction.face.id)
        ? faceAction
        : null;
    const faceActionOverlay = visibleFaceAction ? (
        <FaceActionOverlay
            key={visibleFaceAction.face.id}
            face={visibleFaceAction.face}
            anchor={visibleFaceAction.anchor}
            thumbnailUrl={(faceThumbnailUrl || faceThumbnailUrlById)(visibleFaceAction.face.id)}
            onClose={() => setFaceAction(null)}
            onJump={onFaceSelect}
            onSetName={onFaceSetName}
            onMarkNotFace={onFaceMarkNotFace}
            onMoveToPerson={onFaceMoveToPerson}
            onUnassign={onFaceUnassign}
            loadPeople={loadFacePeople}
            personThumbnailUrl={faceThumbnailUrl || faceThumbnailUrlById}
        />
    ) : null;

    if (!shouldRender) return null;

    if (isInline) {
        return (
            <>
                <div className="media-info-inline" aria-label={t('preview.mediaInfo.title', 'Info')}>
                    {content}
                </div>
                {faceActionOverlay}
            </>
        );
    }

    return (
        <>
            <AnimatePresence>
                {open && (
                    <motion.aside
                        key="media-info-sheet"
                        className="media-info-sheet"
                        role="dialog"
                        aria-modal="true"
                        aria-label={t('preview.mediaInfo.title', 'Info')}
                        initial={{ y: '100%', opacity: 0.9 }}
                        animate={{ y: 0, opacity: 1 }}
                        exit={{ y: '100%', opacity: 0.9 }}
                        transition={{ type: 'spring', stiffness: 320, damping: 34 }}
                        style={{
                            pointerEvents: 'auto',
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        {content}
                    </motion.aside>
                )}
            </AnimatePresence>
            {faceActionOverlay}
        </>
    );
};

export default MediaInfoSheet;
