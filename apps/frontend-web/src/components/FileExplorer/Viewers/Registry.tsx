import React from 'react';
import * as utils from '../../../utils/fileUtils';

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
            posterUrl: c.photoPreviewPosterUrl || undefined,
            isPreview: c.isPreview,
            onLoadOriginal: c.onLoadOriginalPreview,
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
            shareSubPath: c.shareSubPath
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
