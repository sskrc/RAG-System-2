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
import axios from 'axios';
import useSWR from 'swr';
import PublishModal from './Modals/PublishModal';
import PublishDeleteConfirmModal from './Modals/PublishDeleteConfirmModal';
import { useConfig } from '../../contexts/ConfigContext';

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

    const fetcher = React.useCallback((url: string) => axios.get(url).then(r => r.data), []);

    const singleFile = selectedFiles.length === 1 ? selectedFiles[0] : null;
    const isFfmpegSupportedFile = (fileName: string) => (
        (isVideoFile(fileName) || isAudioFile(fileName) || isImageFile(fileName)) && !isModelFile(fileName)
    );
    const canBatchConvert = mediaConversionEnabled && selectedFiles.length > 1 && selectedFiles.every(file => isFfmpegSupportedFile(file.name));

    const { data: publishedPagesRaw, mutate: refreshPublished } = useSWR(
        singleFile && allowPublishing ? `/api/fs/pages?inode_id=${singleFile.id}` : null,
        fetcher,
        { revalidateOnFocus: false }
    );
    const publishedPages = React.useMemo(
        () => (publishedPagesRaw || []).filter((p: any) => singleFile ? p.inode_id === singleFile.id : true),
        [publishedPagesRaw, singleFile?.id]
    );

    const [publishModalOpen, setPublishModalOpen] = React.useState(false);
    const [publishDeleteOpen, setPublishDeleteOpen] = React.useState(false);
    const [publishSlugToDelete, setPublishSlugToDelete] = React.useState<string | null>(null);
    const { data: linkStatus } = useSWR(
        singleFile ? `/api/fs/files/${singleFile.id}/link-status` : null,
        fetcher,
        { revalidateOnFocus: false }
    );

    React.useEffect(() => {
        const handleUpdate = (e: any) => {
            if (singleFile && e.detail?.fileId === singleFile.id) {
                refreshPublished();
            }
        };

        window.addEventListener('published-updated', handleUpdate);
        return () => window.removeEventListener('published-updated', handleUpdate);
    }, [singleFile?.id, refreshPublished]);

    if (selectedFiles.length === 0) return null;
    if (isMobile && !mobileOpen) return null;

    return (
        <motion.aside
            initial={isMobile ? { y: '100%' } : { x: 300, opacity: 0 }}
            animate={isMobile ? { y: 0 } : { x: 0, opacity: 1 }}
            exit={isMobile ? { y: '100%' } : { x: 300, opacity: 0 }}
            className={`glass sidebar-info ${isMobile ? 'mobile-full-sidebar' : ''}`}
            style={isMobile ? {
                position: 'fixed',
                inset: 0,
                width: '100%',
                height: '100%',
                zIndex: 2000,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                background: 'var(--bg-color)',
                paddingTop: 'env(safe-area-inset-top)'
            } : {
                width: '320px',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                height: '100%',
                maxHeight: '100%',
                minHeight: 0
            }}
        >
            <div style={{ padding: '20px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: '16px', fontWeight: 600 }}>
                    {selectedFiles.length === 1 ? t('sidebar.infoTitle') : t('sidebar.summaryTitle')}
                </h3>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    {isMobile ? (
                        <>
                            {selectedFiles.length === 1 && (
                                <button
                                    onClick={() => onStartRename(selectedFiles[0])}
                                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4 }}
                                >
                                    <Edit2 size={18} />
                                </button>
                            )}
                            <button
                                onClick={() => onDelete(selectedFiles)}
                                style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', padding: 4 }}
                            >
                                <Trash2 size={18} />
                            </button>
                            <button
                                onClick={onCloseMobile}
                                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4 }}
                            >
                                <X size={18} />
                            </button>
                        </>
                    ) : (
                        <>
                            {selectedFiles.length === 1 && (
                                <button
                                    onClick={() => onStartRename(selectedFiles[0])}
                                    title={t('common.rename')}
                                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4 }}
                                    onMouseEnter={(e) => e.currentTarget.style.color = 'var(--text-primary)'}
                                    onMouseLeave={(e) => e.currentTarget.style.color = 'var(--text-muted)'}
                                >
                                    <Edit2 size={18} />
                                </button>
                            )}
                            {selectedFiles.length === 1 && allowSharing && (
                                <button
                                    onClick={onShare}
                                    title={t('common.share') || 'Share'}
                                    style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4 }}
                                    onMouseEnter={(e) => e.currentTarget.style.color = 'var(--text-primary)'}
                                    onMouseLeave={(e) => e.currentTarget.style.color = 'var(--text-muted)'}
                                >
                                    <Share2 size={18} />
                                </button>
                            )}
                            <button
                                onClick={() => onMove(selectedFiles)}
                                title={t('common.move')}
                                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4 }}
                                onMouseEnter={(e) => e.currentTarget.style.color = 'var(--text-primary)'}
                                onMouseLeave={(e) => e.currentTarget.style.color = 'var(--text-muted)'}
                            >
                                <Move size={18} />
                            </button>
                            <button
                                onClick={() => onDelete(selectedFiles)}
                                title={t('sidebar.deleteSelected')}
                                style={{ background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', padding: 4 }}
                            >
                                <Trash2 size={18} />
                            </button>
                            <button onClick={() => setSelectedFiles([])} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 4 }}>
                                <X size={18} />
                            </button>
                        </>
                    )}
                </div>
            </div>

            <div style={{
                flex: 1,
                overflowY: 'auto',
                padding: isMobile ? '24px 20px 100px' : '20px',
                display: 'flex',
                flexDirection: 'column',
                gap: '24px',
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
                                    borderRadius: '8px',
                                    overflow: 'hidden',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    margin: '0 auto 16px'
                                }}>
                                    <Thumbnail file={selectedFile} size={64} fallbackIconSize={48} />
                                </div>
                                <h4 style={{ fontSize: '18px', fontWeight: 600, marginBottom: '4px', wordBreak: 'break-all', userSelect: 'none' }}>{selectedFile.name}</h4>
                                <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '12px' }}>{selectedFile.kind} • {formatSize(selectedFile.size)}</p>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', justifyContent: 'center' }}>
                                    <button
                                        onClick={() => onDownload([selectedFile])}
                                        disabled={downloadLoading}
                                        className="glass"
                                        style={{
                                            padding: '8px 16px',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: '8px',
                                            color: downloadLoading ? 'var(--text-muted)' : 'var(--text-primary)',
                                            fontSize: '13px',
                                            fontWeight: 500,
                                            cursor: downloadLoading ? 'not-allowed' : 'pointer',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '8px',
                                            transition: 'all 0.2s ease',
                                            background: 'var(--surface-hover)'
                                        }}
                                        onMouseEnter={(e) => {
                                            if (!downloadLoading) {
                                                e.currentTarget.style.background = 'var(--surface-active)';
                                                e.currentTarget.style.borderColor = 'var(--border-strong)';
                                            }
                                        }}
                                        onMouseLeave={(e) => {
                                            if (!downloadLoading) {
                                                e.currentTarget.style.background = 'var(--surface-hover)';
                                                e.currentTarget.style.borderColor = 'var(--border-color)';
                                            }
                                        }}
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
                                                    onClick={() => setMidiOptionsOpen(p => !p)}
                                                    style={{
                                                        background: 'transparent',
                                                        border: '1px solid var(--border-color)',
                                                        borderRadius: '6px',
                                                        color: 'var(--text-muted)',
                                                        cursor: 'pointer',
                                                        padding: '6px 4px',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        transition: 'all 0.2s ease',
                                                        marginLeft: '4px'
                                                    }}
                                                    onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--text-primary)'; e.currentTarget.style.borderColor = 'var(--text-muted)'; }}
                                                    onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-muted)'; e.currentTarget.style.borderColor = 'var(--text-muted)'; }}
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
                                                            marginTop: '4px',
                                                            background: 'var(--bg-elevated)',
                                                            border: '1px solid var(--border-color)',
                                                            borderRadius: '8px',
                                                            padding: '4px',
                                                            zIndex: 100,
                                                            minWidth: '220px',
                                                            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                                                            display: 'flex',
                                                            flexDirection: 'column',
                                                            gap: '2px'
                                                        }}>
                                                            {isMidiFile(selectedFile.name) && (
                                                                <button
                                                                    disabled={splitLoading}
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        onSplitPolyphony(selectedFile);
                                                                    }}
                                                                    style={{
                                                                        width: '100%',
                                                                        padding: '8px 12px',
                                                                        background: 'transparent',
                                                                        border: 'none',
                                                                        color: splitLoading ? 'var(--text-muted)' : 'var(--text-secondary)',
                                                                        fontSize: '12px',
                                                                        cursor: splitLoading ? 'not-allowed' : 'pointer',
                                                                        borderRadius: '6px',
                                                                        textAlign: 'left',
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        gap: '8px',
                                                                        transition: 'background 0.15s ease'
                                                                    }}
                                                                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-hover)'; }}
                                                                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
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
                                                                    onClick={onOpenUtaformatix}
                                                                    style={{
                                                                        width: '100%',
                                                                        padding: '8px 12px',
                                                                        background: 'transparent',
                                                                        border: 'none',
                                                                        color: 'var(--text-secondary)',
                                                                        fontSize: '12px',
                                                                        cursor: 'pointer',
                                                                        borderRadius: '6px',
                                                                        textAlign: 'left',
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        gap: '8px',
                                                                        transition: 'background 0.15s ease'
                                                                    }}
                                                                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-hover)'; }}
                                                                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                                                >
                                                                    <Music size={14} />
                                                                    {t('sidebar.utaformatix')}
                                                                </button>
                                                            )}

                                                            {canOpenConversion && (
                                                                <button
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        onOpenConversion();
                                                                    }}
                                                                    style={{
                                                                        width: '100%',
                                                                        padding: '8px 12px',
                                                                        background: 'transparent',
                                                                        border: 'none',
                                                                        color: 'var(--text-secondary)',
                                                                        fontSize: '12px',
                                                                        cursor: 'pointer',
                                                                        borderRadius: '6px',
                                                                        textAlign: 'left',
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        gap: '8px',
                                                                        transition: 'background 0.15s ease'
                                                                    }}
                                                                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-hover)'; }}
                                                                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                                                >
                                                                    <Film size={14} />
                                                                    {t('sidebar.convertMedia')}
                                                                </button>
                                                            )}

                                                        {canOpenImageUpscale && (
                                                            <button
                                                                onClick={() => {
                                                                    setMidiOptionsOpen(false);
                                                                    onOpenImageUpscale();
                                                                }}
                                                                style={{
                                                                    width: '100%',
                                                                    padding: '8px 12px',
                                                                    background: 'transparent',
                                                                    border: 'none',
                                                                    color: 'var(--text-secondary)',
                                                                    fontSize: '12px',
                                                                    cursor: 'pointer',
                                                                    borderRadius: '6px',
                                                                    textAlign: 'left',
                                                                    display: 'flex',
                                                                    alignItems: 'center',
                                                                    gap: '8px',
                                                                    transition: 'background 0.15s ease'
                                                                }}
                                                                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-hover)'; }}
                                                                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                                            >
                                                                <Sparkles size={14} />
                                                                {t('sidebar.highResolution')}
                                                            </button>
                                                        )}

                                                            {(isPotentiallyRom(selectedFile.name) || selectedFile.name.toLowerCase().endsWith('.zip')) && (
                                                                <button
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        onOpenEmulator(selectedFile);
                                                                    }}
                                                                    style={{
                                                                        width: '100%',
                                                                        padding: '8px 12px',
                                                                        background: 'transparent',
                                                                        border: 'none',
                                                                        color: 'var(--text-secondary)',
                                                                        fontSize: '12px',
                                                                        cursor: 'pointer',
                                                                        borderRadius: '6px',
                                                                        textAlign: 'left',
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        gap: '8px',
                                                                        transition: 'background 0.15s ease'
                                                                    }}
                                                                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-hover)'; }}
                                                                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                                                >
                                                                    <Gamepad2 size={14} />
                                                                    {t('sidebar.playEmulator')}
                                                                </button>
                                                            )}
                                    {allowPublishing && isWebPublishable(selectedFile) && (
                                                                <button
                                                                    onClick={() => {
                                                                        setMidiOptionsOpen(false);
                                                                        setPublishModalOpen(true);
                                                                    }}
                                                                    style={{
                                                                        width: '100%',
                                                                        padding: '8px 12px',
                                                                        background: 'transparent',
                                                                        border: 'none',
                                                                        color: 'var(--text-secondary)',
                                                                        fontSize: '12px',
                                                                        cursor: 'pointer',
                                                                        borderRadius: '6px',
                                                                        textAlign: 'left',
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        gap: '8px',
                                                                        transition: 'background 0.15s ease'
                                                                    }}
                                                                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-hover)'; }}
                                                                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                                                                >
                                                                    <Globe size={14} />
                                                                    {t('sidebar.publishWeb')}
                                                                </button>
                                                            )}
                                                            {(linkStatus?.inherited_shared || linkStatus?.inherited_published) && (
                                                                <div style={{ width: '100%', padding: '8px 12px', color: 'var(--text-muted)', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '8px' }}>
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

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                <h5 style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                    {t('sidebar.metadataTitle') || 'Information'}
                                </h5>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px' }}>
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
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '10px', padding: '8px 10px', borderRadius: '8px', background: 'var(--surface-color)', border: '1px solid var(--border-color)' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted)', fontSize: '12px', padding: '10px' }}>
                                                <RotateCcw size={14} className="animate-spin" />
                                                <span>{t('sidebar.loadingMetadata')}</span>
                                            </div>
                                        </div>
                                    );
                                }

                                if (!hasAny) return null;

                                return (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '10px', padding: '8px 10px', borderRadius: '8px', background: 'var(--surface-color)', border: '1px solid var(--border-color)' }}>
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
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                                        {!isPhysicalStorage && (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                                <h5 style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                                    {t('sidebar.restrictionsTitle') || 'Restrictions'}
                                                </h5>
                                                <AclSection file={selectedFile} onEdit={onEditAcl} />
                                            </div>
                                        )}

                                    {allowSharing && <ShareSection file={selectedFile} />}

                                    {/* Web公開リストは表示のみ（作成はモーダルで実施） */}
                                    {allowPublishing && isWebPublishable(selectedFile) && publishedPages && publishedPages.length > 0 && (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                            <h5 style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                                {t('sidebar.webPublished')}
                                            </h5>
                                            <div className="glass" style={{ border: '1px solid var(--border-color)', borderRadius: '10px', padding: '8px', display: 'flex', flexDirection: 'column', gap: 0, background: 'rgba(0,0,0,0.2)' }}>
                                                {publishedPages.map((p: any, idx: number) => {
                                                    const slugShort = (p.slug || '').toString().substring(0, 10).toUpperCase();
                                                    return (
                                                        <div
                                                            key={p.slug}
                                                            style={{
                                                                display: 'grid',
                                                                gridTemplateColumns: '1fr auto',
                                                                alignItems: 'center',
                                                                padding: '2px 0',
                                                                borderTop: idx === 0 ? 'none' : '1px solid var(--border-color)',
                                                                gap: '6px'
                                                            }}
                                                        >
                                                            <div style={{ minWidth: 0 }}>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
                                                                    <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-primary)', fontFamily: '"JetBrains Mono", monospace', letterSpacing: '0.04em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                        {slugShort}
                                                                    </span>
                                                                    {(p.has_password || p.expires_at) && (
                                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                                                                            {p.has_password && (
                                                                                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'var(--accent-soft)', color: 'var(--accent-primary)', fontSize: '10px', fontWeight: 700 }}>
                                                                                    <LockIcon size={10} />
                                                                                </span>
                                                                            )}
                                                                            {p.expires_at && (
                                                                                <span
                                                                                    title={new Date(p.expires_at * 1000).toLocaleString()}
                                                                                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: '10px', fontWeight: 700, gap: '4px' }}
                                                                                >
                                                                                    <Calendar size={10} />
                                                                                    <span>{new Date(p.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                                                                                </span>
                                                                            )}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                                <a
                                                                    href={`/pages/${p.slug}`}
                                                                    target="_blank"
                                                                    rel="noreferrer"
                                                                    style={{
                                                                        padding: '1px 4px',
                                                                        borderRadius: '4px',
                                                                        background: 'var(--accent-soft)',
                                                                        border: '1px solid var(--border-color)',
                                                                        color: 'var(--accent-primary)',
                                                                        cursor: 'pointer',
                                                                        display: 'inline-flex',
                                                                        alignItems: 'center',
                                                                        justifyContent: 'center',
                                                                        transition: 'all 0.15s ease',
                                                                        width: '22px',
                                                                        height: '16px',
                                                                        textDecoration: 'none'
                                                                    }}
                                                                    title={t('common.open')}
                                                                >
                                                                    <ExternalLink size={12} />
                                                                </a>
                                                                <button
                                                                    onClick={() => navigator.clipboard?.writeText(`${window.location.origin}/pages/${p.slug}`)}
                                                                    style={{
                                                                        padding: '1px 4px',
                                                                        borderRadius: '4px',
                                                                        background: 'var(--accent-soft)',
                                                                        border: '1px solid var(--border-color)',
                                                                        color: 'var(--accent-primary)',
                                                                        cursor: 'pointer',
                                                                        display: 'inline-flex',
                                                                        alignItems: 'center',
                                                                        justifyContent: 'center',
                                                                        transition: 'all 0.15s ease',
                                                                        width: '22px',
                                                                        height: '16px'
                                                                    }}
                                                                    title={t('common.copy')}
                                                                >
                                                                    <Copy size={12} />
                                                                </button>
                                                                <button
                                                                    onClick={() => {
                                                                        setPublishSlugToDelete(p.slug);
                                                                        setPublishDeleteOpen(true);
                                                                    }}
                                                                    style={{
                                                                        padding: '1px 4px',
                                                                        borderRadius: '4px',
                                                                        background: 'var(--danger-soft)',
                                                                        border: '1px solid var(--danger-border)',
                                                                        color: 'var(--danger)',
                                                                        cursor: 'pointer',
                                                                        display: 'inline-flex',
                                                                        alignItems: 'center',
                                                                        justifyContent: 'center',
                                                                        transition: 'all 0.15s ease',
                                                                        width: '22px',
                                                                        height: '16px'
                                                                    }}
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
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                        <div style={{ textAlign: 'center' }}>
                            <div style={{
                                width: '64px',
                                height: '64px',
                                borderRadius: '16px',
                                background: 'linear-gradient(135deg, var(--accent-primary), var(--accent-secondary))',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                margin: '0 auto 16px',
                                boxShadow: '0 8px 16px rgba(129, 140, 248, 0.2)'
                            }}>
                                <div style={{ position: 'relative' }}>
                                    <X size={32} color="white" />
                                    <div style={{
                                        position: 'absolute',
                                        bottom: -4,
                                        right: -4,
                                        background: 'white',
                                        color: 'var(--accent-primary)',
                                        borderRadius: '50%',
                                        width: '20px',
                                        height: '20px',
                                        fontSize: '10px',
                                        fontWeight: 700,
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center'
                                    }}>
                                        {selectedFiles.length}
                                    </div>
                                </div>
                            </div>
                            <h4 style={{ fontSize: '18px', fontWeight: 600, marginBottom: '4px' }}>{t('sidebar.itemsSelected', { count: selectedFiles.length })}</h4>
                            <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '16px' }}>
                                {t('sidebar.totalSize', { size: formatSize(selectedFiles.reduce((acc, f) => acc + f.size, 0)) })}
                            </p>
                            <button
                                onClick={() => onDownload(selectedFiles)}
                                disabled={downloadLoading}
                                className="glass"
                                style={{
                                    padding: '8px 16px',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: '8px',
                                    color: downloadLoading ? 'var(--text-muted)' : 'var(--text-primary)',
                                    fontSize: '13px',
                                    fontWeight: 500,
                                    cursor: downloadLoading ? 'not-allowed' : 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '8px',
                                    margin: '0 auto',
                                    transition: 'all 0.2s ease',
                                    background: 'var(--surface-hover)'
                                }}
                                onMouseEnter={(e) => {
                                    if (!downloadLoading) {
                                        e.currentTarget.style.background = 'var(--surface-active)';
                                        e.currentTarget.style.borderColor = 'var(--border-strong)';
                                    }
                                }}
                                onMouseLeave={(e) => {
                                    if (!downloadLoading) {
                                        e.currentTarget.style.background = 'var(--surface-hover)';
                                        e.currentTarget.style.borderColor = 'var(--border-color)';
                                    }
                                }}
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
                                    className="glass"
                                    style={{
                                        padding: '8px 16px',
                                        border: '1px solid var(--accent-border)',
                                        borderRadius: '8px',
                                        color: 'var(--text-primary)',
                                        fontSize: '13px',
                                        fontWeight: 500,
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '8px',
                                        margin: '12px auto 0',
                                        transition: 'all 0.2s ease',
                                        background: 'var(--accent-soft)'
                                    }}
                                    onMouseEnter={(e) => {
                                        e.currentTarget.style.background = 'var(--accent-soft)';
                                        e.currentTarget.style.borderColor = 'var(--accent-border)';
                                    }}
                                    onMouseLeave={(e) => {
                                        e.currentTarget.style.background = 'var(--accent-soft)';
                                        e.currentTarget.style.borderColor = 'var(--accent-border)';
                                    }}
                                >
                                    <Film size={16} />
                                    {t('sidebar.convertMedia')}
                                </button>
                            )}
                        </div>

                        <div className="glass" style={{ padding: '16px', background: 'var(--surface-color)' }}>
                            <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '12px' }}>{t('sidebar.selectedItems')}</p>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '300px', overflowY: 'auto' }}>
                                {selectedFiles.slice(0, 5).map(f => (
                                    <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px' }}>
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
                                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                                    </div>
                                ))}
                                {selectedFiles.length > 5 && (
                                    <p style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '4px' }}>{t('sidebar.andMore', { count: selectedFiles.length - 5 })}</p>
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
                        await axios.delete(`/api/fs/pages/${publishSlugToDelete}`);
                        refreshPublished();
                    } catch (e: any) {
                        window.alert(`削除に失敗しました: ${e?.response?.data || e?.message || e}`);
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
