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
import styles from './FileDetailsSidebar.module.css';

interface FileDetailsSidebarProps {
    selectedFiles: Inode[];
    setSelectedFiles: (files: Inode[]) => void;
    onDelete: (files: Inode[]) => void;
    onDownload: (files: Inode[]) => void;
    downloadLoading: boolean;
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
        onOpenUtaformatix, onOpenConversion, onOpenImageUpscale, onOpenEmulator,
        metadataLoading, richMetadata, user, onEditAcl,
        summaryStatus, aiIndexReport, summaryLoading, showAiSummary,
        onOpenAiIndex,
        onStartRename, onMove,
        onShare,
        isMobile, mobileOpen, onCloseMobile
    } = props;

    const singleFile = selectedFiles.length === 1 ? selectedFiles[0] : null;
    const singleFileId = singleFile ? singleFile.id : null;
    // The "other options" menu, open for one file: selecting another closes it.
    const [moreMenuFileId, setMoreMenuFileId] = React.useState<number | null>(null);
    const moreMenuOpen = moreMenuFileId !== null && moreMenuFileId === singleFileId;
    const closeMoreMenu = () => setMoreMenuFileId(null);
    const [splitLoading, setSplitLoading] = React.useState(false);
    // A MIDI file's chords, split into one mono track per voice and downloaded.
    const splitPolyphony = async (file: Inode) => {
        if (!file.file_uuid) return;
        setSplitLoading(true);
        try {
            const { splitAndDownload } = await import('../../utils/midiPolyphonySplitter');
            await splitAndDownload(file.file_uuid, file.name);
        } catch (err) {
            console.error('Split failed:', err);
        }
        setSplitLoading(false);
    };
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
            <div className={styles.header}>
                <h3 className={styles.headerTitle}>
                    {selectedFiles.length === 1 ? t('sidebar.infoTitle') : t('sidebar.summaryTitle')}
                </h3>
                <div className={styles.headerActions}>
                    {isMobile ? (
                        <>
                            {selectedFiles.length === 1 && (
                                <button
                                    onClick={() => onStartRename(selectedFiles[0])}
                                    aria-label={t('common.rename')}
                                    title={t('common.rename')}
                                    className={styles.mobileRenameButton}
                                >
                                    <Edit2 size={18} />
                                </button>
                            )}
                            <button
                                className="ui-icon-button ui-icon-button--danger"
                                onClick={() => onDelete(selectedFiles)}
                                aria-label={t('sidebar.deleteSelected')}
                                title={t('sidebar.deleteSelected')}
                            >
                                <Trash2 size={18} />
                            </button>
                            <button
                                className="ui-icon-button"
                                onClick={onCloseMobile}
                                aria-label={t('common.close')}
                                title={t('common.close')}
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
                            <button
                                className="ui-icon-button"
                                onClick={() => setSelectedFiles([])}
                                aria-label={t('explorer.clearSelection')}
                                title={t('explorer.clearSelection')}
                            >
                                <X size={18} />
                            </button>
                        </>
                    )}
                </div>
            </div>

            <div className={`sidebar-info-body ${styles.detailsBody}`}>
                {selectedFiles.length === 1 ? (() => {
                    const selectedFile = selectedFiles[0];
                    return (
                        <>
                            <div className={styles.fileHero}>
                                {/* No plate behind this: Thumbnail shows a plain
                                    glyph for anything without a thumbnail, and a
                                    tinted rounded box around a glyph reads as an
                                    empty picture frame. The box stays as a fixed
                                    slot so the heading below it does not move,
                                    and the fallback glyph is sized to fill it
                                    rather than take the grid-calibrated 40%. */}
                                <div className={styles.fileThumbSlot}>
                                    <Thumbnail file={selectedFile} size={64} fallbackIconSize={48} />
                                </div>
                                <h4 className={styles.fileName}>{selectedFile.name}</h4>
                                <p className={styles.fileMeta}>{selectedFile.kind} • {formatSize(selectedFile.size)}</p>
                                <div className={styles.fileActions}>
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
                                            <div className={styles.moreMenuAnchor}>
                                                <button
                                                    className={`ui-icon-button ui-icon-button--bordered ${styles.moreMenuButton}`}
                                                    onClick={() => setMoreMenuFileId(moreMenuOpen ? null : selectedFile.id)}
                                                    title={t('sidebar.otherOptions')}
                                                >
                                                    <MoreVertical size={16} />
                                                </button>
                                                {moreMenuOpen && (
                                                    <>
                                                        <div className={styles.moreMenuBackdrop} onClick={closeMoreMenu} />
                                                        <div className={styles.moreMenu}>
                                                            {isMidiFile(selectedFile.name) && (
                                                                <button
                                                                    className="ui-menu-row"
                                                                    disabled={splitLoading}
                                                                    onClick={() => {
                                                                        closeMoreMenu();
                                                                        void splitPolyphony(selectedFile);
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
                                                                        closeMoreMenu();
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
                                                                        closeMoreMenu();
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
                                                                    closeMoreMenu();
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
                                                                        closeMoreMenu();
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
                                                                        closeMoreMenu();
                                                                        setPublishModalOpen(true);
                                                                    }}
                                                                >
                                                                    <Globe size={14} />
                                                                    {t('sidebar.publishWeb')}
                                                                </button>
                                                            )}
                                                            {(linkStatus?.inherited_shared || linkStatus?.inherited_published) && (
                                                                <div className={styles.inheritedLinkNote}>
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

                            <div className={styles.section}>
                                <h5 className={styles.sectionTitle}>
                                    {t('sidebar.metadataTitle') || 'Information'}
                                </h5>
                                <div className={styles.basicInfoGrid}>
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
                                        <div className={styles.richMetadataPanel}>
                                            <div className={styles.richMetadataLoading}>
                                                <RotateCcw size={14} className="animate-spin" />
                                                <span>{t('sidebar.loadingMetadata')}</span>
                                            </div>
                                        </div>
                                    );
                                }

                                if (!hasAny) return null;

                                return (
                                    <div className={styles.richMetadataPanel}>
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
                                    <div className={styles.accessSections}>
                                        {!isPhysicalStorage && (
                                            <div className={styles.section}>
                                                <h5 className={styles.sectionTitle}>
                                                    {t('sidebar.restrictionsTitle') || 'Restrictions'}
                                                </h5>
                                                <AclSection file={selectedFile} onEdit={onEditAcl} />
                                            </div>
                                        )}

                                    {allowSharing && <ShareSection key={selectedFile.id} file={selectedFile} />}

                                    {/* Web公開リストは表示のみ（作成はモーダルで実施） */}
                                    {allowPublishing && isWebPublishable(selectedFile) && publishedPages && publishedPages.length > 0 && (
                                        <div className={styles.section}>
                                            <h5 className={styles.sectionTitle}>
                                                {t('sidebar.webPublished')}
                                            </h5>
                                            <div className={`glass ${styles.publishedList}`}>
                                                {publishedPages.map((p: any, idx: number) => {
                                                    const slugShort = (p.slug || '').toString().substring(0, 10).toUpperCase();
                                                    return (
                                                        <div
                                                            key={p.slug}
                                                            className={`${styles.publishedRow} ${(idx === 0) ? styles.publishedRowFirst : styles.publishedRowFollowing}`}
                                                        >
                                                            <div className={styles.publishedInfo}>
                                                                <div className={styles.publishedSlugLine}>
                                                                    <span className={`ui-text-ellipsis ${styles.publishedSlug}`}>
                                                                        {slugShort}
                                                                    </span>
                                                                    {(p.has_password || p.expires_at) && (
                                                                        <span className={styles.publishedBadges}>
                                                                            {p.has_password && (
                                                                                <span className={styles.passwordBadge}>
                                                                                    <LockIcon size={10} />
                                                                                </span>
                                                                            )}
                                                                            {p.expires_at && (
                                                                                <span
                                                                                    title={new Date(p.expires_at * 1000).toLocaleString()}
                                                                                    className={styles.expiryBadge}
                                                                                >
                                                                                    <Calendar size={10} />
                                                                                    <span>{new Date(p.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                                                                                </span>
                                                                            )}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            <div className={styles.publishedActions}>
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
                    <div className={styles.selectionSummary}>
                        <div className={styles.selectionHero}>
                            <div className={styles.selectionIcon}>
                                <div className={styles.countChipAnchor}>
                                    <X size={32} />
                                    <div className={styles.countChip}>
                                        {selectedFiles.length}
                                    </div>
                                </div>
                            </div>
                            <h4 className={styles.selectionTitle}>{t('sidebar.itemsSelected', { count: selectedFiles.length })}</h4>
                            <p className={styles.selectionTotalSize}>
                                {t('sidebar.totalSize', { size: formatSize(selectedFiles.reduce((acc, f) => acc + f.size, 0)) })}
                            </p>
                            <button
                                className={`ui-outline-action ${styles.zipDownloadButton}`}
                                onClick={() => onDownload(selectedFiles)}
                                disabled={downloadLoading}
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
                                    className={`ui-outline-accent ${styles.batchConvertButton}`}
                                >
                                    <Film size={16} />
                                    {t('sidebar.convertMedia')}
                                </button>
                            )}
                        </div>

                        <div className={`glass ${styles.selectedItemsPanel}`}>
                            <p className={styles.selectedItemsLabel}>{t('sidebar.selectedItems')}</p>
                            <div className={styles.selectedItemsList}>
                                {selectedFiles.slice(0, 5).map(f => (
                                    <div key={f.id} className={styles.selectedItemRow}>
                                        {/* Needs an explicit height: .thumbnail-image
                                            is height:100%, so against an auto-height
                                            parent the image collapsed to nothing. And
                                            40% of 14px is a 5px glyph, i.e. invisible. */}
                                        <div className={styles.selectedItemThumb}>
                                            <Thumbnail file={f} size={14} fallbackIconSize={14} />
                                        </div>
                                        <span className="ui-text-ellipsis" >{f.name}</span>
                                    </div>
                                ))}
                                {selectedFiles.length > 5 && (
                                    <p className={styles.selectedItemsMore}>{t('sidebar.andMore', { count: selectedFiles.length - 5 })}</p>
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
