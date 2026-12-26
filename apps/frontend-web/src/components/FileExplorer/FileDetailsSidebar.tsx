import type { User as Account } from '../UserContext';
import { kindLabelOf } from '../../utils/fileExtensions';
import React from 'react';
import { motion } from 'framer-motion';
import { Trash2, X, Download, Clock, Hash, MoreVertical, Music, Film, AudioLines, Gamepad2, User, Camera, Calendar, RotateCcw, Edit2, Move, Box, Share2, Globe, Copy, ExternalLink, Lock as LockIcon, Link2, Sparkles, Eraser } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Thumbnail } from './Components/Thumbnail';
import MetadataItem from './Components/MetadataItem';
import AiSummarySection from './Sidebar/AiSummarySection';
import type { AiIndexReport } from './Sidebar/aiIndexTypes';
import AclSection from './Sidebar/AclSection';
import ShareSection from './Sidebar/ShareSection';
import type { Inode } from '../../types';
import { formatSize, isUtaformatixSupported, isMidiFile, isWebPublishable } from '../../utils/fileUtils';
import { canOpenAsEmulator, routeArchive } from './Preview/archiveRoute';
import { canRemoveBackground, canSeparate, canUpscale, conversionMediaType, useJobCapabilities } from '../../services/UserJobService';
import { useUserJobActions } from '../../contexts/UserJobsContext';
import { apiClient, errorMessage, publishedPagePath, publishedPageUrl, apiUrl, routes } from '../../lib/api';
import { copyTextToClipboard } from '../../utils/clipboard';
import PublishModal from './Modals/PublishModal';
import PublishDeleteConfirmModal from './Modals/PublishDeleteConfirmModal';
import { useConfig } from '../../contexts/ConfigContext';
import { useApiResource } from '../../hooks/useApiResource';
import styles from './FileDetailsSidebar.module.css';
import { describeRichMetadata, type RichMetadata } from './richMetadata';
import OverlayScrollbar from '../common/OverlayScrollbar';

/** A row of `GET /pages` (PageListItem, api/pages.rs). */
interface PublishedPage {
    slug: string;
    inode_id: number;
    has_password: boolean;
    expires_at: number | null;
}

interface FileDetailsSidebarProps {
    selectedFiles: Inode[];
    setSelectedFiles: (files: Inode[]) => void;
    onDelete: (files: Inode[]) => void;
    onDownload: (files: Inode[]) => void;
    downloadLoading: boolean;
    onOpenUtaformatix: () => void;
    onOpenConversion: () => void;
    onOpenImageUpscale: () => void;
    onOpenSeparation: () => void;
    onOpenEmulator: (file: Inode) => void;
    metadataLoading: boolean;
    richMetadata: RichMetadata | null;
    user: Account | null;
    onEditAcl: () => void;
    summaryStatus: 'none' | 'queued' | 'indexing' | 'completed' | 'stale' | 'error';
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
        onOpenUtaformatix, onOpenConversion, onOpenImageUpscale, onOpenSeparation, onOpenEmulator,
        metadataLoading, richMetadata, user, onEditAcl,
        summaryStatus, aiIndexReport, summaryLoading, showAiSummary,
        onOpenAiIndex,
        onStartRename, onMove,
        onShare,
        isMobile, mobileOpen, onCloseMobile
    } = props;

    // The body's scrollbar is drawn over it rather than beside it: while the
    // next file's sections load, the body overflows for a frame or two, and
    // a classic 6px bar coming and going shifted the centred hero sideways.
    const bodyRef = React.useRef<HTMLDivElement | null>(null);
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
    // What the server converts and upscales, as the dialogs see it.
    const { capabilities: jobCapabilities } = useJobCapabilities();
    const isConvertible = (fileName: string) => conversionMediaType(jobCapabilities, fileName) !== null;
    const { start: startUserJob } = useUserJobActions();
    // No options to choose: the job starts at once, and its PNG goes beside the picture.
    const removeBackground = async (file: Inode) => {
        if (!file.file_uuid) return;
        try {
            await startUserJob({ kind: 'background-removal', source_uuid: file.file_uuid, save_to_storage: true });
        } catch (error) {
            const detail = errorMessage(error, '');
            window.alert(detail ? `${t('sidebar.removeBackgroundFailed')}: ${detail}` : t('sidebar.removeBackgroundFailed'));
        }
    };
    const canBatchConvert = mediaConversionEnabled && selectedFiles.length > 1 && selectedFiles.every(file => isConvertible(file.name));

    const { data: publishedPagesRaw, refresh: refreshPublished } = useApiResource<PublishedPage[]>(
        singleFile && allowPublishing ? apiUrl(routes.pages, { query: { inode_id: singleFile.id } }) : null
    );
    const publishedPages = React.useMemo(
        () => (publishedPagesRaw || []).filter((p) => singleFileId !== null ? p.inode_id === singleFileId : true),
        [publishedPagesRaw, singleFileId]
    );

    const [publishModalOpen, setPublishModalOpen] = React.useState(false);
    const [publishDeleteOpen, setPublishDeleteOpen] = React.useState(false);
    const [publishSlugToDelete, setPublishSlugToDelete] = React.useState<string | null>(null);
    const { data: linkStatus } = useApiResource<{ inherited_shared: boolean; inherited_published: boolean }>(
        singleFile ? apiUrl(routes.fileLinkStatus, { ino: singleFile.id }) : null
    );

    React.useEffect(() => {
        const handleUpdate = (e: Event) => {
            if (singleFileId !== null && (e as CustomEvent<{ fileId?: number } | null>).detail?.fileId === singleFileId) {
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
            className={`sidebar-info ${isMobile ? 'mobile-full-sidebar' : ''}`}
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

            <div ref={bodyRef} className={`sidebar-info-body ui-oscroll ${styles.detailsBody}`}>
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
                                <p className={styles.fileMeta}>{kindLabelOf(selectedFile, t)} · {formatSize(selectedFile.size)}</p>
                                <div className={styles.fileActions}>
                                    <button
                                        className={`ui-outline-action ${styles.downloadButton}`}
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
                                        const canOpenImageUpscale = imageUpscaleEnabled && canUpscale(jobCapabilities, selectedFile.name);
                                        const canOpenConversion = mediaConversionEnabled && isConvertible(selectedFile.name);
                                        const canOpenSeparation = canSeparate(jobCapabilities, selectedFile.name);
                                        const canStartBackgroundRemoval = canRemoveBackground(jobCapabilities, selectedFile.name);
                                        const canOpenEmulator = canOpenAsEmulator(selectedFile.name);
                                        const hasMenuItems = isMidiFile(selectedFile.name) || isUtaformatixSupported(selectedFile.name) || canOpenConversion || canOpenImageUpscale || canStartBackgroundRemoval || canOpenSeparation || canOpenEmulator || (allowPublishing && isWebPublishable(selectedFile));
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

                                                        {canOpenSeparation && (
                                                            <button
                                                                className="ui-menu-row"
                                                                onClick={() => {
                                                                    closeMoreMenu();
                                                                    onOpenSeparation();
                                                                }}
                                                            >
                                                                <AudioLines size={14} />
                                                                {t('sidebar.separateAudio')}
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

                                                        {canStartBackgroundRemoval && (
                                                            <button
                                                                className="ui-menu-row"
                                                                onClick={() => {
                                                                    closeMoreMenu();
                                                                    void removeBackground(selectedFile);
                                                                }}
                                                            >
                                                                <Eraser size={14} />
                                                                {t('sidebar.removeBackground')}
                                                            </button>
                                                        )}

                                                            {canOpenEmulator && (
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
                            {(metadataLoading || (richMetadata && routeArchive({ filename: selectedFile.name, archiveType: richMetadata.archive_type, detectedZipSystem: null }).route !== 'gerber')) && (() => {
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
                                const facts = describeRichMetadata(richMetadata);
                                const resolution = facts.width && facts.height ? `${facts.width} x ${facts.height}` : null;
                                const rows: Array<[React.ReactNode, string, string | null]> = [
                                    [<Music size={14} />, 'title', facts.title],
                                    [<User size={14} />, 'artist', facts.artist],
                                    [<Box size={14} />, 'album', facts.album],
                                    [<Hash size={14} />, 'track', facts.track],
                                    [<Calendar size={14} />, 'date', facts.capturedAt],
                                    [<Camera size={14} />, 'camera', facts.camera],
                                    [<Camera size={14} />, 'lens', facts.lens],
                                    [<Music size={14} />, 'audioCodec', facts.audioCodec],
                                    [<Hash size={14} />, 'audioBitrate', facts.audioBitrate],
                                    [<Hash size={14} />, 'sampleRate', facts.sampleRate],
                                    [<Hash size={14} />, 'channels', facts.channels],
                                    [<Hash size={14} />, 'bitDepth', facts.bitDepth],
                                    [<Film size={14} />, 'videoCodec', facts.videoCodec],
                                    [<Film size={14} />, 'resolution', resolution],
                                    [<Clock size={14} />, 'frameRate', facts.frameRate],
                                    [<Hash size={14} />, 'videoBitrate', facts.videoBitrate],
                                    [<Hash size={14} />, 'pixelFormat', facts.pixelFormat],
                                    [<Clock size={14} />, 'exposure', facts.exposure],
                                    [<Camera size={14} />, 'aperture', facts.aperture],
                                    [<Hash size={14} />, 'iso', facts.iso],
                                    [<Camera size={14} />, 'focalLength', facts.focalLength],
                                    [<Globe size={14} />, 'location', facts.gps],
                                    [<Box size={14} />, 'software', facts.software],
                                ];
                                const shown = rows.filter(([, , value]) => value);
                                if (shown.length === 0) return null;
                                return (
                                    <div className={styles.richMetadataPanel}>
                                        {shown.map(([icon, key, value]) => (
                                            <MetadataItem key={key} icon={icon} label={t(`sidebar.richMetadata.${key}`)} value={value as string} compact variant="row" />
                                        ))}
                                    </div>
                                );
                            })()}


                            {(user?.is_admin || (user && user.uid === selectedFile.owner_uid)) && (
                                    <div className={styles.accessSections}>
                                        <div className={styles.section}>
                                            <h5 className={styles.sectionTitle}>
                                                {t('sidebar.restrictionsTitle') || 'Restrictions'}
                                            </h5>
                                            <AclSection file={selectedFile} onEdit={onEditAcl} />
                                        </div>

                                    {allowSharing && <ShareSection key={selectedFile.id} file={selectedFile} />}

                                    {/* Web公開リストは表示のみ（作成はモーダルで実施） */}
                                    {allowPublishing && isWebPublishable(selectedFile) && publishedPages && publishedPages.length > 0 && (
                                        <div className={styles.section}>
                                            <h5 className={styles.sectionTitle}>
                                                {t('sidebar.webPublished')}
                                            </h5>
                                            <div className={`glass ${styles.publishedList}`}>
                                                {publishedPages.map((p, idx) => {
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
                            )}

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
            <OverlayScrollbar targetRef={bodyRef} className={isMobile ? styles.sheetScrollThumb : undefined} />
            <PublishDeleteConfirmModal
                isOpen={publishDeleteOpen}
                onClose={() => {
                    setPublishDeleteOpen(false);
                    setPublishSlugToDelete(null);
                }}
                onConfirm={async () => {
                    if (!publishSlugToDelete) return;
                    try {
                        await apiClient.delete(apiUrl(routes.page, { slug: publishSlugToDelete }));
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
