import React from 'react';
import { motion } from 'framer-motion';
import { Trash2, X, Download, Clock, Hash, MoreVertical, Music, Film, Gamepad2, User, Camera, Calendar, RotateCcw, Edit2, Move, Box, Share2, Globe, Copy, ExternalLink, Lock as LockIcon, Link2, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Thumbnail } from './Components/Thumbnail';
import MetadataItem from './Components/MetadataItem';
import AiSummarySection from './Sidebar/AiSummarySection';
import type { AiIndexReport } from './Sidebar/aiIndexTypes';
import AclSection from './Sidebar/AclSection';
import ShareSection from './Sidebar/ShareSection';
import type { Inode } from '../../types';
import { formatSize, isUtaformatixSupported, isVideoFile, isAudioFile, isImageFile, isPotentiallyRom, isMidiFile, isModelFile, isWebPublishable, isUpscaleableImageFile } from '../../utils/fileUtils';
import { api, apiClient, errorMessage, publishedPagePath, publishedPageUrl } from '../../lib/api';
import { copyTextToClipboard } from '../../utils/clipboard';
import PublishModal from './Modals/PublishModal';
import PublishDeleteConfirmModal from './Modals/PublishDeleteConfirmModal';
import { useConfig } from '../../contexts/ConfigContext';
import { useApiResource } from '../../hooks/useApiResource';

interface FileDetailsSidebarProps {
    selectedFiles: Inode[];
    setSelectedFiles: (files: Inode[]) => void;
    onDelete: (files: Inode[]) => void;
    onDownload: (files: Inode[]) => void;
    downloadLoading: boolean;
    midiOptionsOpen: boolean;
    setMidiOptionsOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
    splitLoading: boolean;
    onSplitPolyphony: (file: Inode) => void;
    onOpenUtaformatix: () => void;
    onOpenConversion: () => void;
    onOpenImageUpscale: () => void;
    onOpenEmulator: (file: Inode) => void;
    metadataLoading: boolean;
    richMetadata: any;
    user: any;
    onEditAcl: () => void;
    summaryStatus: 'none' | 'queued' | 'indexing' | 'completed' | 'error';
    aiIndexReport: AiIndexReport | null;
    summaryLoading: boolean;
    showAiSummary: boolean;
    onOpenAiIndex?: () => void;
    midiMenuRef: React.RefObject<HTMLDivElement>;
    onStartRename: (file: Inode) => void;
    onMove: (files: Inode[]) => void;
    isMobile?: boolean;
    mobileOpen?: boolean;
    onCloseMobile?: () => void;
    onShare: () => void;
}

const FileDetailsSidebar: React.FC<FileDetailsSidebarProps> = (props) => {
    const { t } = useTranslation();
    const { config } = useConfig();
    const allowSharing = config?.allow_sharing !== false;
    const allowPublishing = config?.allow_publishing !== false;
    const mediaConversionEnabled = config?.media_conversion_enabled !== false;
    const imageUpscaleEnabled = config?.image_upscale_enabled !== false;
    const {
        selectedFiles, setSelectedFiles, onDelete, onDownload, downloadLoading,
        midiOptionsOpen, setMidiOptionsOpen, splitLoading, onSplitPolyphony,
        onOpenUtaformatix, onOpenConversion, onOpenImageUpscale, onOpenEmulator,
        metadataLoading, richMetadata, user, onEditAcl,
        summaryStatus, aiIndexReport, summaryLoading, showAiSummary,
        onOpenAiIndex,
        midiMenuRef,
        onStartRename, onMove,
        onShare,
        isMobile, mobileOpen, onCloseMobile
    } = props;

    const singleFile = selectedFiles.length === 1 ? selectedFiles[0] : null;
    const singleFileId = singleFile ? singleFile.id : null;
    const isFfmpegSupportedFile = (fileName: string) => (
        (isVideoFile(fileName) || isAudioFile(fileName) || isImageFile(fileName)) && !isModelFile(fileName)
    );
    const canBatchConvert = mediaConversionEnabled && selectedFiles.length > 1 && selectedFiles.every(file => isFfmpegSupportedFile(file.name));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: publishedPagesRaw, refresh: refreshPublished } = useApiResource<any[]>(
        singleFile && allowPublishing ? api.fs(`pages?inode_id=${singleFile.id}`) : null
    );
    const publishedPages = React.useMemo(
        () => (publishedPagesRaw || []).filter((p: any) => singleFileId !== null ? p.inode_id === singleFileId : true),
        [publishedPagesRaw, singleFileId]
    );

    const [publishModalOpen, setPublishModalOpen] = React.useState(false);
    const [publishDeleteOpen, setPublishDeleteOpen] = React.useState(false);
    const [publishSlugToDelete, setPublishSlugToDelete] = React.useState<string | null>(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: linkStatus } = useApiResource<any>(
        singleFile ? api.fs(`files/${singleFile.id}/link-status`) : null
    );

    React.useEffect(() => {
        const handleUpdate = (e: any) => {
            if (singleFileId !== null && e.detail?.fileId === singleFileId) {
                refreshPublished();
            }
        };

        window.addEventListener('published-updated', handleUpdate);
        return () => window.removeEventListener('published-updated', handleUpdate);
    }, [singleFileId, refreshPublished]);

    if (selectedFiles.length === 0) return null;
    if (isMobile && !mobileOpen) return null;

    return (
        <motion.aside
            initial={isMobile ? { y: '100%' } : { x: 300, opacity: 0 }}
            animate={isMobile ? { y: 0 } : { x: 0, opacity: 1 }}
            exit={isMobile ? { y: '100%' } : { x: 300, opacity: 0 }}
            className={`glass sidebar-info ${isMobile ? 'mobile-full-sidebar' : ''}`}
        >
            <div style={{ padding: 'var(--space-7)', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>
                    {selectedFiles.length === 1 ? t('sidebar.infoTitle') : t('sidebar.summaryTitle')}
                </h3>
                <div style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'center' }}>
                    {isMobile ? (
                        <>
                            {selectedFiles.length === 1 && (
                                <button
                                    onClick={() => onStartRename(selectedFiles[0])}
                                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 'var(--space-2)' }}
                                >
                                    <Edit2 size={18} />
                                </button>
                            )}
                            <button
                                className="ui-icon-button ui-icon-button--danger"
                                onClick={() => onDelete(selectedFiles)}
                            >
                                <Trash2 size={18} />
                            </button>
                            <button
                                className="ui-icon-button"
                                onClick={onCloseMobile}
                            >
                                <X size={18} />
                            </button>
                        </>
                    ) : (
                        <>
                            {selectedFiles.length === 1 && (
                                <button
                                    className="ui-icon-button"
                                    onClick={() => onStartRename(selectedFiles[0])}
                                    title={t('common.rename')}
                                >
                                    <Edit2 size={18} />
                                </button>
                            )}
                            {selectedFiles.length === 1 && allowSharing && (
                                <button
                                    className="ui-icon-button"
                                    onClick={onShare}
                                    title={t('common.share') || 'Share'}
                                >
                                    <Share2 size={18} />
                                </button>
                            )}
                            <button
                                className="ui-icon-button"
                                onClick={() => onMove(selectedFiles)}
                                title={t('common.move')}
                            >
                                <Move size={18} />
                            </button>
                            <button
                                className="ui-icon-button ui-icon-button--danger"
                                onClick={() => onDelete(selectedFiles)}
                                title={t('sidebar.deleteSelected')}
                            >
                                <Trash2 size={18} />
                            </button>
                            <button className="ui-icon-button" onClick={() => setSelectedFiles([])}>
                                <X size={18} />
                            </button>
                        </>
                    )}
                </div>
            </div>

            <div className="sidebar-info-body" style={{
                flex: 1,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-8)',
                minHeight: 0,
                WebkitOverflowScrolling: 'touch'
            }}>
                {selectedFiles.length === 1 ? (() => {
                    const selectedFile = selectedFiles[0];
                    return (
                        <>
                            <div style={{ textAlign: 'center' }}>
                                {/* No plate behind this: Thumbnail shows a plain
                                    glyph for anything without a thumbnail, and a
                                    tinted rounded box around a glyph reads as an
                                    empty picture frame. The box stays as a fixed
                                    slot so the heading below it does not move,
                                    and the fallback glyph is sized to fill it
                                    rather than take the grid-calibrated 40%. */}
                                <div style={{
                                    width: '64px',
                                    height: '64px',
                                    borderRadius: 'var(--radius-2)',
                                    overflow: 'hidden',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    margin: '0 auto var(--space-6)'
                                }}>
                                    <Thumbnail file={selectedFile} size={64} fallbackIconSize={48} />
                                </div>
                                <h4 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-2)', wordBreak: 'break-all', userSelect: 'none' }}>{selectedFile.name}</h4>
                                <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginBottom: 'var(--space-5)' }}>{selectedFile.kind} • {formatSize(selectedFile.size)}</p>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', justifyContent: 'center' }}>
                                    <button
                                        className="ui-outline-action"
                                        onClick={() => onDownload([selectedFile])}
                                        disabled={downloadLoading}
                                    >
                                        {downloadLoading ? (
                                            <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}>
                                                <Clock size={16} />
                                            </motion.div>
                                        ) : <Download size={16} />}
                                        {downloadLoading ? t('common.downloading') : t('common.download')}
                                    </button>

                                    {(() => {
                                        const canOpenImageUpscale = imageUpscaleEnabled && isUpscaleableImageFile(selectedFile.name);
                                        const canOpenConversion = mediaConversionEnabled && isFfmpegSupportedFile(selectedFile.name);
                                        const canOpenEmulator = isPotentiallyRom(selectedFile.name) || selectedFile.name.toLowerCase().endsWith('.zip');
                                        const hasMenuItems = isMidiFile(selectedFile.name) || isUtaformatixSupported(selectedFile.name) || canOpenConversion || canOpenImageUpscale || canOpenEmulator || (allowPublishing && isWebPublishable(selectedFile));
                                        return hasMenuItems ? (
                                            <div ref={midiMenuRef} style={{ position: 'relative' }}>
                                                <button
                                                    className="ui-icon-button ui-icon-button--bordered"
                                                    onClick={() => setMidiOptionsOpen(p => !p)}
                                                    style={{ marginLeft: 'var(--space-2)' }}
                                                    title={t('sidebar.otherOptions')}
                                                >
                                                    <MoreVertical size={16} />
                                                </button>
                                                {midiOptionsOpen && (
                                                    <>
                                                        <div style={{ position: 'fixed', inset: 0, zIndex: 99 }} onClick={() => setMidiOptionsOpen(false)} />
                                                        <div style={{
                                                            position: 'absolute',
                                                            top: '100%',
                                                            right: 0,
                                                            marginTop: 'var(--space-2)',
                                                            background: 'var(--bg-elevated)',
                                                            border: '1px solid var(--border-color)',
                                                            borderRadius: 'var(--radius-2)',
                                                            padding: 'var(--space-2)',
                                                            zIndex: 100,
                                                            minWidth: '220px',
                                                            boxShadow: 'var(--shadow-md)',
                                                            display: 'flex',
                                                            flexDirection: 'column',
                                                            gap: 'var(--space-1)'
                                                        }}>
                                                            {isMidiFile(selectedFile.name) && (
                                                                <button
                                                                    className="ui-menu-row"
                                                                    disabled={splitLoading}
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        onSplitPolyphony(selectedFile);
                                                                    }}
                                                                >
                                                                    {splitLoading ? (
                                                                        <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}>
                                                                            <Clock size={14} />
                                                                        </motion.div>
                                                                    ) : <Download size={14} />}
                                                                    {splitLoading ? t('common.processing') : t('sidebar.monoSplit')}
                                                                </button>
                                                            )}

                                                            {isUtaformatixSupported(selectedFile.name) && (
                                                                <button
                                                                    className="ui-menu-row"
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        onOpenUtaformatix();
                                                                    }}
                                                                >
                                                                    <Music size={14} />
                                                                    {t('sidebar.utaformatix')}
                                                                </button>
                                                            )}

                                                            {canOpenConversion && (
                                                                <button
                                                                    className="ui-menu-row"
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        onOpenConversion();
                                                                    }}
                                                                >
                                                                    <Film size={14} />
                                                                    {t('sidebar.convertMedia')}
                                                                </button>
                                                            )}

                                                        {canOpenImageUpscale && (
                                                            <button
                                                                className="ui-menu-row"
                                                                onClick={() => {
                                                                    setMidiOptionsOpen(false);
                                                                    onOpenImageUpscale();
                                                                }}
                                                            >
                                                                <Sparkles size={14} />
                                                                {t('sidebar.highResolution')}
                                                            </button>
                                                        )}

                                                            {(isPotentiallyRom(selectedFile.name) || selectedFile.name.toLowerCase().endsWith('.zip')) && (
                                                                <button
                                                                    className="ui-menu-row"
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        onOpenEmulator(selectedFile);
                                                                    }}
                                                                >
                                                                    <Gamepad2 size={14} />
                                                                    {t('sidebar.playEmulator')}
                                                                </button>
                                                            )}
                                    {allowPublishing && isWebPublishable(selectedFile) && (
                                                                <button
                                                                    className="ui-menu-row"
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        setPublishModalOpen(true);
                                                                    }}
                                                                >
                                                                    <Globe size={14} />
                                                                    {t('sidebar.publishWeb')}
                                                                </button>
                                                            )}
                                                            {(linkStatus?.inherited_shared || linkStatus?.inherited_published) && (
                                                                <div style={{ width: '100%', padding: 'var(--space-4) var(--space-5)', color: 'var(--text-muted)', fontSize: 'var(--text-2)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                                                    <Link2 size={14} />
                                                                    {t('sidebar.inheritedSharePublish')}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </>
                                                )}
                                            </div>
                                        ) : null;
                                    })()}
                                </div>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                                <h5 style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                    {t('sidebar.metadataTitle') || 'Information'}
                                </h5>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 'var(--space-5)' }}>
                                    <MetadataItem icon={<Clock size={14} />} label={t('sidebar.modified')} value={selectedFile.mtime ? new Date(selectedFile.mtime).toLocaleDateString() : '-'} />
                                    <MetadataItem icon={<Hash size={14} />} label={t('sidebar.inode')} value={selectedFile.id?.toString() || '-'} />
                                </div>
                            </div>

                            {/* Rich Metadata Section */}
                            {(metadataLoading || (richMetadata && richMetadata.archive_type !== 'gerber')) && (() => {
                                const tags = richMetadata?.format?.tags || {};
                                const streams = Array.isArray(richMetadata?.streams) ? richMetadata.streams : [];
                                const audioStream = streams.find((s: any) => s?.codec_type === 'audio');
                                const videoStream = streams.find((s: any) => s?.codec_type === 'video');

                                const sv = (v: any) => {
                                    if (v === null || v === undefined) return null;
                                    const s = String(v).trim();
                                    if (!s) return null;
                                    if (s === '0') return null;
                                    if (s.toLowerCase() === 'n/a' || s.toLowerCase() === 'unknown') return null;
                                    return s;
                                };

                                const formatBitrate = (bps: any) => {
                                    const n = Number(bps);
                                    if (!Number.isFinite(n) || n <= 0) return null;
                                    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} Mbps`;
                                    if (n >= 1_000) return `${(n / 1_000).toFixed(0)} kbps`;
                                    return `${n} bps`;
                                };

                                const formatSampleRate = (hz: any) => {
                                    const n = Number(hz);
                                    if (!Number.isFinite(n) || n <= 0) return null;
                                    if (n >= 1000) return `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)} kHz`;
                                    return `${n} Hz`;
                                };

                                const formatFps = (rate: any) => {
                                    if (!rate) return null;
                                    const raw = String(rate);
                                    if (raw.includes('/')) {
                                        const [a, b] = raw.split('/');
                                        const num = Number(a);
                                        const den = Number(b);
                                        if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
                                            return `${(num / den).toFixed(2)} fps`;
                                        }
                                        return null;
                                    }
                                    const n = Number(raw);
                                    if (!Number.isFinite(n) || n <= 0) return null;
                                    return `${n.toFixed(2)} fps`;
                                };

                                const getTag = (keys: string[]) => {
                                    if (!richMetadata) return null;
                                    // 1. Try ffprobe format tags
                                    for (const k of keys) {
                                        const val = tags[k] || tags[k.toLowerCase()] || tags[k.toUpperCase()];
                                        const normalized = sv(val);
                                        if (normalized) return normalized;
                                    }
                                    // 2. Try top-level keys (exiftool format)
                                    for (const k of keys) {
                                        const titleCase = k.charAt(0).toUpperCase() + k.slice(1);
                                        const val = richMetadata[k] || richMetadata[titleCase] || richMetadata[k.toLowerCase()] || richMetadata[k.toUpperCase()];
                                        const normalized = sv(val);
                                        if (normalized) return normalized;
                                    }
                                    // 3. Try stream-level tags (sometimes ffprobe puts them there)
                                    for (const s of streams) {
                                        const stags = s.tags || {};
                                        for (const k of keys) {
                                            const val = stags[k] || stags[k.toLowerCase()] || stags[k.toUpperCase()];
                                            const normalized = sv(val);
                                            if (normalized) return normalized;
                                        }
                                    }
                                    return null;
                                };

                                // Common Media Tags
                                const artist = getTag(['artist', 'album_artist', 'composer', 'author']);
                                const album = getTag(['album']);
                                const title = getTag(['title', 'song_name', 'ObjectName']);
                                const date = getTag(['date', 'year', 'DateTimeOriginal', 'CreateDate', 'ModifyDate']);
                                const track = getTag(['track', 'track_number']);

                                // Audio Info
                                const audioCodec = sv(audioStream?.codec_long_name || audioStream?.codec_name || null);
                                const audioBitrate = formatBitrate(audioStream?.bit_rate || richMetadata?.format?.bit_rate);
                                const sampleRate = formatSampleRate(audioStream?.sample_rate);
                                const audioChannels = Number(audioStream?.channels) > 0 ? `${audioStream.channels} ch` : null;
                                const bitDepth = sv(audioStream?.bits_per_raw_sample || audioStream?.bits_per_sample);

                                // Video/Image Info
                                const videoCodec = sv(videoStream?.codec_long_name || videoStream?.codec_name || null);
                                const width = sv(videoStream?.width || richMetadata?.ImageWidth || richMetadata?.ExifImageWidth);
                                const height = sv(videoStream?.height || richMetadata?.ImageHeight || richMetadata?.ExifImageHeight);
                                const resolution = (width && height) ? `${width} x ${height}` : null;

                                const videoFps = formatFps(videoStream?.avg_frame_rate || videoStream?.r_frame_rate);
                                const videoBitrate = formatBitrate(videoStream?.bit_rate || richMetadata?.format?.bit_rate);
                                const pixelFormat = sv(videoStream?.pix_fmt || null);

                                // Exif/Camera Specific
                                const make = getTag(['make', 'CameraMake']);
                                const model = getTag(['model', 'CameraModelName', 'LocalModel']);
                                const camera = (make && model && model.toLowerCase().includes(make.toLowerCase()))
                                    ? model
                                    : (make || model ? `${make || ''} ${model || ''}`.trim() : null);

                                const exposureTime = getTag(['ExposureTime', 'ShutterSpeed', 'ShutterSpeedValue']);
                                const fNumber = getTag(['FNumber', 'Aperture', 'ApertureValue']);
                                const iso = getTag(['ISO', 'ISOSpeedRatings', 'ISOValue']);
                                const focalLength = getTag(['FocalLength', 'FocalLengthIn35mmFormat']);
                                const lensModel = getTag(['LensModel', 'Lens', 'LensInfo']);
                                const software = getTag(['Software', 'CreatorTool', 'ProcessingSoftware']);

                                const lat = getTag(['GPSLatitude']);
                                const lon = getTag(['GPSLongitude']);
                                const gps = (lat && lon) ? `${lat}, ${lon}` : getTag(['GPSPosition']);

                                const hasAny = title || artist || album || track || date || camera || lensModel || audioCodec || audioBitrate || sampleRate || audioChannels || bitDepth || videoCodec || resolution || videoFps || videoBitrate || pixelFormat || exposureTime || fNumber || iso || focalLength || gps || software;

                                if (metadataLoading) {
                                    return (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-4)', padding: 'var(--space-4)', borderRadius: 'var(--radius-2)', background: 'var(--surface-color)', border: '1px solid var(--border-color)' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)', fontSize: 'var(--text-2)', padding: 'var(--space-4)' }}>
                                                <RotateCcw size={14} className="animate-spin" />
                                                <span>{t('sidebar.loadingMetadata')}</span>
                                            </div>
                                        </div>
                                    );
                                }

                                if (!hasAny) return null;

                                return (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-4)', padding: 'var(--space-4)', borderRadius: 'var(--radius-2)', background: 'var(--surface-color)', border: '1px solid var(--border-color)' }}>
                                        {title && <MetadataItem icon={<Music size={14} />} label={t('sidebar.richMetadata.title')} value={title} compact variant="row" />}
                                        {artist && <MetadataItem icon={<User size={14} />} label={t('sidebar.richMetadata.artist')} value={artist} compact variant="row" />}
                                        {album && <MetadataItem icon={<Box size={14} />} label={t('sidebar.richMetadata.album')} value={album} compact variant="row" />}
                                        {track && <MetadataItem icon={<Hash size={14} />} label={t('sidebar.richMetadata.track')} value={track} compact variant="row" />}
                                        {date && <MetadataItem icon={<Calendar size={14} />} label={t('sidebar.richMetadata.date')} value={date} compact variant="row" />}

                                        {camera && <MetadataItem icon={<Camera size={14} />} label={t('sidebar.richMetadata.camera')} value={camera} compact variant="row" />}
                                        {lensModel && <MetadataItem icon={<Camera size={14} />} label={t('sidebar.richMetadata.lens')} value={lensModel} compact variant="row" />}

                                        {audioCodec && <MetadataItem icon={<Music size={14} />} label={t('sidebar.richMetadata.audioCodec')} value={audioCodec} compact variant="row" />}
                                        {audioBitrate && <MetadataItem icon={<Hash size={14} />} label={t('sidebar.richMetadata.audioBitrate')} value={audioBitrate} compact variant="row" />}
                                        {sampleRate && <MetadataItem icon={<Hash size={14} />} label={t('sidebar.richMetadata.sampleRate')} value={sampleRate} compact variant="row" />}
                                        {audioChannels && <MetadataItem icon={<Hash size={14} />} label={t('sidebar.richMetadata.channels')} value={audioChannels} compact variant="row" />}
                                        {bitDepth && <MetadataItem icon={<Hash size={14} />} label={t('sidebar.richMetadata.bitDepth')} value={`${bitDepth} bit`} compact variant="row" />}

                                        {videoCodec && <MetadataItem icon={<Film size={14} />} label={t('sidebar.richMetadata.videoCodec')} value={videoCodec} compact variant="row" />}
                                        {resolution && <MetadataItem icon={<Film size={14} />} label={t('sidebar.richMetadata.resolution')} value={resolution} compact variant="row" />}
                                        {videoFps && <MetadataItem icon={<Clock size={14} />} label={t('sidebar.richMetadata.frameRate')} value={videoFps} compact variant="row" />}
                                        {videoBitrate && <MetadataItem icon={<Hash size={14} />} label={t('sidebar.richMetadata.videoBitrate')} value={videoBitrate} compact variant="row" />}
                                        {pixelFormat && <MetadataItem icon={<Hash size={14} />} label={t('sidebar.richMetadata.pixelFormat')} value={pixelFormat} compact variant="row" />}

                                        {exposureTime && <MetadataItem icon={<Clock size={14} />} label={t('sidebar.richMetadata.exposure')} value={exposureTime} compact variant="row" />}
                                        {fNumber && <MetadataItem icon={<Camera size={14} />} label={t('sidebar.richMetadata.aperture')} value={fNumber.startsWith('f/') ? fNumber : `f/${fNumber}`} compact variant="row" />}
                                        {iso && <MetadataItem icon={<Hash size={14} />} label={t('sidebar.richMetadata.iso')} value={iso} compact variant="row" />}
                                        {focalLength && <MetadataItem icon={<Camera size={14} />} label={t('sidebar.richMetadata.focalLength')} value={focalLength} compact variant="row" />}
                                        {gps && <MetadataItem icon={<Globe size={14} />} label={t('sidebar.richMetadata.location')} value={gps} compact variant="row" />}
                                        {software && <MetadataItem icon={<Box size={14} />} label={t('sidebar.richMetadata.software')} value={software} compact variant="row" />}
                                    </div>
                                );
                            })()}


                            {(() => {
                                const isPhysicalStorage = selectedFile.storage_mode === 'FileSystem';
                                return (user?.is_admin || (user && user.uid === selectedFile.owner_uid)) && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-7)' }}>
                                        {!isPhysicalStorage && (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                                                <h5 style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                                    {t('sidebar.restrictionsTitle') || 'Restrictions'}
                                                </h5>
                                                <AclSection file={selectedFile} onEdit={onEditAcl} />
                                            </div>
                                        )}

                                    {allowSharing && <ShareSection key={selectedFile.id} file={selectedFile} />}

                                    {/* Web公開リストは表示のみ（作成はモーダルで実施） */}
                                    {allowPublishing && isWebPublishable(selectedFile) && publishedPages && publishedPages.length > 0 && (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                                            <h5 style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                                {t('sidebar.webPublished')}
                                            </h5>
                                            <div className="glass" style={{ borderRadius: 'var(--radius-2)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 0, background: 'var(--bar-sunken)' }}>
                                                {publishedPages.map((p: any, idx: number) => {
                                                    const slugShort = (p.slug || '').toString().substring(0, 10).toUpperCase();
                                                    return (
                                                        <div
                                                            key={p.slug}
                                                            style={{
                                                                display: 'grid',
                                                                gridTemplateColumns: '1fr auto',
                                                                alignItems: 'center',
                                                                padding: 'var(--space-1) 0',
                                                                borderTop: idx === 0 ? 'none' : '1px solid var(--border-color)',
                                                                gap: 'var(--space-3)'
                                                            }}
                                                        >
                                                            <div style={{ minWidth: 0 }}>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
                                                                    <span className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)', fontFamily: '"JetBrains Mono", monospace', letterSpacing: '0.04em' }}>
                                                                        {slugShort}
                                                                    </span>
                                                                    {(p.has_password || p.expires_at) && (
                                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', flexShrink: 0 }}>
                                                                            {p.has_password && (
                                                                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--accent-soft)', color: 'var(--accent-primary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                                                    <LockIcon size={10} />
                                                                                </span>
                                                                            )}
                                                                            {p.expires_at && (
                                                                                <span
                                                                                    title={new Date(p.expires_at * 1000).toLocaleString()}
                                                                                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)', gap: 'var(--space-2)' }}
                                                                                >
                                                                                    <Calendar size={10} />
                                                                                    <span>{new Date(p.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                                                                                </span>
                                                                            )}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                                <a
                                                                    href={publishedPagePath(p.slug)}
                                                                    target="_blank"
                                                                    rel="noreferrer"
                                                                    className="ui-pill-action"
                                                                    title={t('common.open')}
                                                                >
                                                                    <ExternalLink size={12} />
                                                                </a>
                                                                <button
                                                                    onClick={() => {
                                                                        // Over plain HTTP navigator.clipboard is missing and
                                                                        // the click did nothing at all (PA-260).
                                                                        void copyTextToClipboard(publishedPageUrl(p.slug)).then((copied) => {
                                                                            if (!copied) window.alert(t('common.clipboardFailed'));
                                                                        });
                                                                    }}
                                                                    className="ui-pill-action"
                                                                    title={t('common.copy')}
                                                                >
                                                                    <Copy size={12} />
                                                                </button>
                                                                <button
                                                                    onClick={() => {
                                                                        setPublishSlugToDelete(p.slug);
                                                                        setPublishDeleteOpen(true);
                                                                    }}
                                                                    className="ui-pill-action ui-pill-action--danger"
                                                                    title={t('common.delete')}
                                                                >
                                                                    <Trash2 size={12} />
                                                                </button>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                    </div>
                                );
                            })()}

                            {selectedFile.kind === 'File' && showAiSummary && (
                            <AiSummarySection
                                status={summaryStatus}
                                report={aiIndexReport}
                                loading={summaryLoading}
                                onOpenFullIndex={onOpenAiIndex}
                            />
                        )}

                        </>
                    );
                })() : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-8)' }}>
                        <div style={{ textAlign: 'center' }}>
                            <div style={{
                                width: '64px',
                                height: '64px',
                                borderRadius: 'var(--radius-4)',
                                background: 'linear-gradient(135deg, var(--accent-primary), var(--accent-secondary))',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                margin: '0 auto var(--space-6)',
                                boxShadow: '0 8px 16px var(--accent-border)',
                                // The glyph and the count chip sit on an accent
                                // gradient, so both are fixed against it rather
                                // than against the page: --text-primary as the
                                // chip's fill turned it near-black on indigo in
                                // the light theme, and --accent-primary inverts
                                // too dark to read on the white chip.
                                color: 'var(--text-on-accent)'
                            }}>
                                <div style={{ position: 'relative' }}>
                                    <X size={32} />
                                    <div style={{
                                        position: 'absolute',
                                        bottom: -4,
                                        right: -4,
                                        background: 'var(--text-on-accent)',
                                        color: 'var(--accent-solid)',
                                        borderRadius: '50%',
                                        width: '20px',
                                        height: '20px',
                                        fontSize: 'var(--text-1)',
                                        fontWeight: 'var(--weight-bold)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center'
                                    }}>
                                        {selectedFiles.length}
                                    </div>
                                </div>
                            </div>
                            <h4 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-2)' }}>{t('sidebar.itemsSelected', { count: selectedFiles.length })}</h4>
                            <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginBottom: 'var(--space-6)' }}>
                                {t('sidebar.totalSize', { size: formatSize(selectedFiles.reduce((acc, f) => acc + f.size, 0)) })}
                            </p>
                            <button
                                className="ui-outline-action"
                                onClick={() => onDownload(selectedFiles)}
                                disabled={downloadLoading}
                                style={{ margin: '0 auto' }}
                            >
                                {downloadLoading ? (
                                    <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }}>
                                        <Clock size={16} />
                                    </motion.div>
                                ) : <Download size={16} />}
                                {downloadLoading ? t('sidebar.preparingZip') : t('sidebar.downloadZip')}
                            </button>

                            {canBatchConvert && (
                                <button
                                    onClick={onOpenConversion}
                                    className="ui-outline-accent"
                                    style={{ margin: 'var(--space-5) auto 0' }}
                                >
                                    <Film size={16} />
                                    {t('sidebar.convertMedia')}
                                </button>
                            )}
                        </div>

                        <div className="glass" style={{ padding: 'var(--space-6)' }}>
                            <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)', marginBottom: 'var(--space-5)' }}>{t('sidebar.selectedItems')}</p>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', maxHeight: '300px', overflowY: 'auto' }}>
                                {selectedFiles.slice(0, 5).map(f => (
                                    <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-2)' }}>
                                        {/* Needs an explicit height: .thumbnail-image
                                            is height:100%, so against an auto-height
                                            parent the image collapsed to nothing. And
                                            40% of 14px is a 5px glyph, i.e. invisible. */}
                                        <div style={{
                                            width: 14,
                                            height: 14,
                                            flexShrink: 0,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center'
                                        }}>
                                            <Thumbnail file={f} size={14} fallbackIconSize={14} />
                                        </div>
                                        <span className="ui-text-ellipsis" >{f.name}</span>
                                    </div>
                                ))}
                                {selectedFiles.length > 5 && (
                                    <p style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', marginTop: 'var(--space-2)' }}>{t('sidebar.andMore', { count: selectedFiles.length - 5 })}</p>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div >
            <PublishDeleteConfirmModal
                isOpen={publishDeleteOpen}
                onClose={() => {
                    setPublishDeleteOpen(false);
                    setPublishSlugToDelete(null);
                }}
                onConfirm={async () => {
                    if (!publishSlugToDelete) return;
                    try {
                        await apiClient.delete(api.page(publishSlugToDelete));
                        refreshPublished();
                    } catch (e) {
                        const detail = errorMessage(e, '');
                        window.alert(detail ? `${t('publish.deleteFailed')}: ${detail}` : t('publish.deleteFailed'));
                    } finally {
                        setPublishDeleteOpen(false);
                        setPublishSlugToDelete(null);
                    }
                }}
                slug={publishSlugToDelete || ''}
            />
            <PublishModal isOpen={publishModalOpen} onClose={() => setPublishModalOpen(false)} file={singleFile || null} />
        </motion.aside>
    );
};

export default FileDetailsSidebar;
