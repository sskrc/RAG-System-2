import React from 'react';
import * as utils from '../../../utils/fileUtils';
import { buildContentUrl } from './Common/fileUrls';

export interface ViewerProps {
    file?: any;
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    shareParentUuid?: string;
    richMetadata?: any;
    parentIno?: number;
    storageMode?: 'Object' | 'FileSystem' | 'GoogleDrive';
    // For text editor
    value?: string;
    onChange?: (val: string) => void;
    readOnly?: boolean;
    fileSizeBytes?: number;
    initialData?: string | ArrayBuffer;
    // For MIDI handoff
    initialTick?: number;
}

export interface ViewerDefinition {
    id: string;
    test: (filename: string, richMetadata?: any) => boolean;
    component: React.LazyExoticComponent<React.FC<any>>;
    propsMapper: (common: any) => any;
}

/**
 * Share props every viewer receives, whatever its propsMapper returns.
 *
 * Viewers fetch their own bytes, and a share-link visitor is unauthenticated —
 * a viewer that never sees the token falls back to `/api/fs/...` and 401s.
 * Handing these out centrally means a new viewer cannot forget them; the
 * propsMapper only has to add what is specific to that viewer.
 */
export const resolveViewerProps = (viewer: ViewerDefinition, common: any) => ({
    shareToken: common?.shareToken,
    shareSubPath: common?.shareSubPath,
    shareParentUuid: common?.shareParentUuid,
    ...viewer.propsMapper(common),
});

// Lazy-loaded components
const DatabasePreview = React.lazy(() => import('./Code/DatabasePreview'));
const ThreeDPreview = React.lazy(() => import('./Specialized/ThreeDPreview'));
const GCodeViewer = React.lazy(() => import('./Specialized/GCodeViewer'));
const PsdPreview = React.lazy(() => import('./Image/PsdPreview'));
const MidiDAWPlayer = React.lazy(() => import('./Audio/MidiDAWPlayer'));
const AudioAnalysisPlayer = React.lazy(() => import('./Audio/AudioAnalysisPlayer'));
const VideoPlayer = React.lazy(() => import('./Video/VideoPlayer'));
const DicomPreview = React.lazy(() => import('./Specialized/DicomPreview'));
const DocumentPreview = React.lazy(() => import('./Specialized/DocumentPreview'));
const PdfPreview = React.lazy(() => import('./Specialized/PdfPreview'));
const DrawioPreview = React.lazy(() => import('./Specialized/DrawioPreview'));
const XcfPreview = React.lazy(() => import('./Image/XcfPreview'));
const FontPreview = React.lazy(() => import('./Specialized/FontPreview'));
const MMDPreview = React.lazy(() => import('./Specialized/MMDPreview'));
const ScratchPreview = React.lazy(() => import('./Specialized/ScratchPreview'));
const IpynbPreview = React.lazy(() => import('./Code/IpynbPreview'));
const VocaloidPreview = React.lazy(() => import('./Audio/VocaloidPreview'));
const UrlPreview = React.lazy(() => import('./Specialized/UrlPreview'));
const X3dPreview = React.lazy(() => import('./Specialized/X3dPreview'));
const StepPreview = React.lazy(() => import('./Specialized/StepPreview'));
const XbmPreview = React.lazy(() => import('./Image/XbmPreview'));
const XpmPreview = React.lazy(() => import('./Image/XpmPreview'));
const NetpbmPreview = React.lazy(() => import('./Image/NetpbmPreview'));
const NetronPreview = React.lazy(() => import('./Specialized/NetronPreview'));
const DdsPreview = React.lazy(() => import('./Image/DdsPreview'));
const TgaPreview = React.lazy(() => import('./Image/TgaPreview'));
const TorrentPreview = React.lazy(() => import('./Specialized/TorrentPreview'));
const MusicXmlViewer = React.lazy(() => import('./Specialized/MusicXmlViewer'));
const V86Preview = React.lazy(() => import('./Specialized/V86Preview'));
const EpubPreview = React.lazy(() => import('./Specialized/EpubPreview'));
const GeoMapPreview = React.lazy(() => import('./Specialized/GeoMapPreview'));
const ComicViewer = React.lazy(() => import('./Specialized/ComicViewer'));
const EmbeddedImagePreview = React.lazy(() => import('./Image/EmbeddedImagePreview'));
const SwfPreview = React.lazy(() => import('./Specialized/SwfPreview'));
const TrackerPlayer = React.lazy(() => import('./Audio/TrackerPlayer'));
const EmailPreview = React.lazy(() => import('./Specialized/EmailPreview'));
const CalendarContactPreview = React.lazy(() => import('./Specialized/CalendarContactPreview'));
const CertificatePreview = React.lazy(() => import('./Specialized/CertificatePreview'));
const ParquetPreview = React.lazy(() => import('./Code/ParquetPreview'));
const VoxPreview = React.lazy(() => import('./Specialized/VoxPreview'));
const DxfPreview = React.lazy(() => import('./Specialized/DxfPreview'));
const AiPdfPreview = React.lazy(() => import('./Specialized/AiPdfPreview'));
const PlaylistPreview = React.lazy(() => import('./Specialized/PlaylistPreview'));
const MhtmlPreview = React.lazy(() => import('./Specialized/MhtmlPreview'));
const MsgPreview = React.lazy(() => import('./Specialized/MsgPreview'));
const GzipPreview = React.lazy(() => import('./Specialized/GzipPreview'));
const EbookPreview = React.lazy(() => import('./Specialized/EbookPreview'));
const ExcalidrawPreview = React.lazy(() => import('./Specialized/ExcalidrawPreview'));
const DjvuPreview = React.lazy(() => import('./Specialized/DjvuPreview'));
const PlistPreview = React.lazy(() => import('./Code/PlistPreview'));
const HarPreview = React.lazy(() => import('./Code/HarPreview'));
const MpegtsPlayer = React.lazy(() => import('./Video/MpegtsPlayer'));
const VensimPreview = React.lazy(() => import('./Specialized/VensimPreview'));
const IcLayoutPreview = React.lazy(() => import('./Specialized/IcLayoutPreview'));
const KiCadPreview = React.lazy(() => import('./Specialized/KiCadPreview'));
const EdaSchematicPreview = React.lazy(() => import('./Specialized/EdaSchematicPreview'));

export const VIEWER_REGISTRY: ViewerDefinition[] = [
    {
        id: 'psd',
        test: (name) => utils.isPsdFile(name),
        component: PsdPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename })
    },
    {
        id: 'xcf',
        test: (name) => utils.isXcfFile(name),
        component: XcfPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename })
    },
    {
        id: 'xbm',
        test: (name) => utils.isXbmFile(name),
        component: XbmPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid })
    },
    {
        id: 'xpm',
        test: (name) => utils.isXpmFile(name),
        component: XpmPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid })
    },
    {
        id: 'netpbm',
        test: (name) => utils.isNetpbmFile(name),
        component: NetpbmPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid })
    },
    {
        id: 'dds',
        test: (name) => utils.isDdsFile(name),
        component: DdsPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename, storageMode: c.file?.storage_mode })
    },
    {
        id: 'tga',
        test: (name) => utils.isTgaFile(name),
        component: TgaPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename, storageMode: c.file?.storage_mode })
    },
    {
        id: 'torrent',
        test: (name) => utils.isTorrentFile(name),
        component: TorrentPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid })
    },
    {
        id: 'epub',
        test: (name) => utils.isEpubFile(name),
        component: EpubPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'comic',
        test: (name) => utils.isComicArchiveFile(name),
        component: ComicViewer,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'embedded-image',
        test: (name) => utils.isEmbeddedPreviewFile(name),
        component: EmbeddedImagePreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'swf',
        test: (name) => utils.isSwfFile(name),
        component: SwfPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'tracker',
        test: (name) => utils.isTrackerAudioFile(name),
        component: TrackerPlayer,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'email',
        test: (name) => utils.isEmailFile(name),
        component: EmailPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'calendar-contact',
        test: (name) => utils.isCalendarFile(name) || utils.isVCardFile(name),
        component: CalendarContactPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'certificate',
        test: (name) => utils.isCertificateFile(name),
        component: CertificatePreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'parquet',
        test: (name) => utils.isParquetFile(name),
        component: ParquetPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            fileSizeBytes: c.metadata?.size,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'vox',
        test: (name) => utils.isVoxFile(name),
        component: VoxPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'dxf',
        test: (name) => utils.isDxfFile(name),
        component: DxfPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'vensim',
        test: (name) => utils.isVensimModelFile(name),
        component: VensimPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'gds',
        test: (name) => utils.isGdsFile(name),
        component: IcLayoutPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'kicad',
        test: (name) => utils.isKicadFile(name),
        component: KiCadPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            parentIno: c.file?.parent_id,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            shareParentUuid: c.shareParentUuid
        })
    },
    {
        // .sch / .sym / .lib / .net are shared by xschem, KiCad and others: the
        // dispatcher reads the file and picks the viewer from its content.
        id: 'eda-schematic',
        test: (name) => utils.isEdaSchematicFile(name) || utils.isXschemFile(name),
        component: EdaSchematicPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            parentIno: c.file?.parent_id,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            shareParentUuid: c.shareParentUuid
        })
    },
    {
        id: 'ai-pdf',
        test: (name) => utils.isAiFile(name),
        component: AiPdfPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'mhtml',
        test: (name) => utils.isMhtmlFile(name),
        component: MhtmlPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'msg',
        test: (name) => utils.isMsgFile(name),
        component: MsgPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'gzip',
        test: (name) => utils.isGzipFile(name),
        component: GzipPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'ebook',
        test: (name) => utils.isEbookFile(name),
        component: EbookPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'excalidraw',
        test: (name) => utils.isExcalidrawFile(name),
        component: ExcalidrawPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'djvu',
        test: (name) => utils.isDjvuFile(name),
        component: DjvuPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'plist',
        test: (name) => utils.isPlistFile(name),
        component: PlistPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'har',
        test: (name) => utils.isHarFile(name),
        component: HarPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'mpegts',
        test: (name) => utils.isMpegTsVideoFile(name),
        component: MpegtsPlayer,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'playlist',
        test: (name) => utils.isPlaylistFile(name),
        component: PlaylistPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            parentIno: c.file?.parent_id,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            shareParentUuid: c.shareParentUuid
        })
    },
    {
        id: 'geomap',
        test: (name) => utils.isGeoMapFile(name),
        component: GeoMapPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'url',
        test: (name) => utils.isUrlFile(name),
        component: UrlPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename })
    },
    {
        id: 'x3d',
        test: (name) => utils.isX3dFile(name),
        component: X3dPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename, parentIno: c.file?.parent_id })
    },
    {
        id: 'step',
        test: (name) => utils.isCadFile(name),
        component: StepPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: '3d',
        test: (name) => utils.is3DFile(name),
        component: ThreeDPreview,
        propsMapper: (c) => ({ 
            fileUuid: c.actualFileUuid, 
            filename: c.actualFilename, 
            parentIno: c.file?.parent_id,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            shareParentUuid: c.shareParentUuid,
            storageMode: c.file?.storage_mode
        })
    },
    {
        id: 'gcode',
        test: (name) => utils.isGCodeFile(name),
        component: GCodeViewer,
        propsMapper: (c) => ({ 
            fileUuid: c.actualFileUuid, 
            filename: c.actualFilename, 
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'midi',
        test: (name) => utils.isMidiFile(name),
        component: MidiDAWPlayer,
        propsMapper: (c) => ({ 
            fileUuid: c.actualFileUuid, 
            filename: c.actualFilename, 
            initialTick: c.midiHandoff?.tick || 0,
            initialPlaying: c.midiHandoff?.isPlaying || false,
            onStateChange: c.setMidiHandoff,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'musicxml',
        test: (name) => utils.isMusicXmlFile(name),
        component: MusicXmlViewer,
        propsMapper: (c) => ({ 
            fileUuid: c.actualFileUuid, 
            filename: c.actualFilename, 
            initialTick: c.midiHandoff?.tick || 0,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'audio-analysis',
        test: (name, meta) => utils.isBrowserPlayableAudio(name) || utils.isWebmAudioOnly(name, meta),
        component: AudioAnalysisPlayer,
        propsMapper: (c) => ({ 
            fileUuid: c.actualFileUuid, 
            filename: c.actualFilename, 
            shareToken: c.shareToken, 
            shareSubPath: c.shareSubPath,
            storageMode: c.file?.storage_mode
        })
    },
    {
        id: 'video-native',
        test: (name, meta) => utils.isBrowserPlayableVideo(name) && !utils.isWebmAudioOnly(name, meta),
        component: VideoPlayer,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            onPlayStateChange: c.setSidebarMediaPlaying,
            initialVolume: c.fullscreenVolume,
            storageMode: c.file?.storage_mode,
            sourceUrl: c.isPreview ? c.photoPreviewUrl || undefined : undefined,
            originalSourceUrl: buildContentUrl(c.actualFileUuid, c.shareToken),
            posterUrl: c.photoPreviewPosterUrl || undefined,
            isPreview: c.isPreview,
            onLoadOriginal: c.onLoadOriginalPreview,
            onOriginalLoadError: c.onOriginalLoadError,
            loadOriginalRequested: c.loadOriginalRequested,
            deferOriginalLoad: c.deferOriginalLoad,
        })
    },
    {
        id: 'sqlite',
        test: (name) => utils.isSqliteFile(name),
        component: DatabasePreview,
        propsMapper: (c) => ({ uuid: c.actualFileUuid })
    },
    {
        id: 'netron',
        test: (name) => utils.isModelFile(name),
        component: NetronPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            fileSizeBytes: c.metadata.size,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'scratch',
        test: (name) => utils.isScratchFile(name),
        component: ScratchPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            readOnly: c.isShareMode,
            onDirtyStateChange: c.setIsDirty,
            registerSaveHandler: c.registerSaveHandler
        })
    },
    {
        id: 'ipynb',
        test: (name) => utils.isIpynbFile(name),
        component: IpynbPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'dicom',
        test: (name) => utils.isDicomFile(name),
        component: DicomPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'vocaloid',
        test: (name) => utils.isVocaloidFile(name),
        component: VocaloidPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'pdf',
        test: (name) => utils.isPdfFile(name),
        component: PdfPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'office',
        test: (name) => utils.isOfficeFile(name),
        component: DocumentPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            onDirtyStateChange: c.setIsDirty,
            readOnly: c.isShareMode,
            shareToken: c.shareToken
        })
    },
    {
        id: 'drawio',
        test: (name) => utils.isDrawioFile(name),
        component: DrawioPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            onDirtyStateChange: c.setIsDirty,
            readOnly: c.isShareMode,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'mmd',
        test: (name) => utils.isPmxFile(name),
        component: MMDPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            parentIno: c.file?.parent_id
        })
    },
    {
        id: 'font',
        test: (name) => utils.isFontFile(name),
        component: FontPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename
        })
    },
    {
        id: 'v86',
        test: (name) => utils.isVirtualDiskFile(name),
        component: V86Preview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            fileSizeBytes: c.metadata?.size,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    }
];
