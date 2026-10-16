import React from 'react';
import * as utils from '../../../utils/fileUtils';
import { FILE_KIND_EXTENSIONS, extensionOf, type FileKind } from '../../../utils/fileExtensions';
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
    /**
     * Every extension this viewer could claim, used to build the lookup index
     * in `findViewer`. It narrows the candidates; `test` still decides, so a
     * viewer that also inspects rich metadata keeps working.
     *
     * Omit it only when a match cannot depend on the extension alone. Such a
     * viewer is consulted for every file, which is correct but linear — hence
     * `viewerExtensionCoverage()` and its test, which fail if a declaration
     * is narrower than the `test` it guards.
     */
    extensions?: readonly string[];
    test: (filename: string, richMetadata?: any) => boolean;
    /**
     * For a viewer whose extension also names plain text files: given the text
     * the overlay has read (its head, up to the preview cap), whether this file
     * really is its format. `false` hands the file on to the text editor. Only
     * asked when the overlay reads the file as text at all (PA-190).
     */
    acceptsText?: (text: string, filename: string) => boolean;
    component: React.LazyExoticComponent<React.FC<any>>;
    propsMapper: (common: any) => any;
}

/**
 * Shorthand for declaring `extensions` from the file-kind table. Deduplicated,
 * because kinds overlap (`edaSchematic` and `xschem` both claim `.sch`) and a
 * viewer listing the same extension twice would read as a conflict.
 */
const fromKinds = (...kinds: FileKind[]): readonly string[] => [
    ...new Set(kinds.flatMap((kind) => FILE_KIND_EXTENSIONS[kind] as readonly string[])),
];

/** Where a MIDI / MusicXML player was, carried from the sidebar into the full view. */
export interface MidiHandoff {
    tick: number;
    isPlaying: boolean;
    /** The file it belongs to; handed to no other (PA-212). */
    fileUuid?: string | null;
}

/**
 * The handoff for the file on screen, if it is that file's. Stepping to the
 * next MIDI used to start it from the previous one's position, playing (PA-212).
 */
export const midiHandoffFor = (handoff: MidiHandoff | undefined, fileUuid: string | undefined): MidiHandoff | undefined =>
    handoff && fileUuid && handoff.fileUuid === fileUuid ? handoff : undefined;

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
const EcadPreview = React.lazy(() => import('./Specialized/EcadPreview'));
const EdaSchematicPreview = React.lazy(() => import('./Specialized/EdaSchematicPreview'));
const VcdPreview = React.lazy(() => import('./Specialized/VcdPreview'));
const FitsPreview = React.lazy(() => import('./Specialized/FitsPreview'));
const TouchstonePreview = React.lazy(() => import('./Specialized/TouchstonePreview'));
const NiftiPreview = React.lazy(() => import('./Specialized/NiftiPreview'));
const EdfPreview = React.lazy(() => import('./Specialized/EdfPreview'));
const MoleculePreview = React.lazy(() => import('./Specialized/MoleculePreview'));
const PcapPreview = React.lazy(() => import('./Specialized/PcapPreview'));
const SequencePreview = React.lazy(() => import('./Specialized/SequencePreview'));
const GbDispatchPreview = React.lazy(() => import('./Specialized/GbDispatchPreview'));

const netronProps: ViewerDefinition['propsMapper'] = (c) => ({
    fileUuid: c.actualFileUuid,
    filename: c.actualFilename,
    fileSizeBytes: c.metadata.size,
    shareToken: c.shareToken,
    shareSubPath: c.shareSubPath
});

export const VIEWER_REGISTRY: ViewerDefinition[] = [
    {
        id: 'psd',
        extensions: fromKinds('psd'),
        test: (name) => utils.isPsdFile(name),
        component: PsdPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename })
    },
    {
        id: 'xcf',
        extensions: fromKinds('xcf'),
        test: (name) => utils.isXcfFile(name),
        component: XcfPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename })
    },
    {
        id: 'xbm',
        extensions: fromKinds('xbm'),
        test: (name) => utils.isXbmFile(name),
        component: XbmPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid })
    },
    {
        id: 'xpm',
        extensions: fromKinds('xpm'),
        test: (name) => utils.isXpmFile(name),
        component: XpmPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid })
    },
    {
        id: 'netpbm',
        extensions: fromKinds('netpbm'),
        test: (name) => utils.isNetpbmFile(name),
        component: NetpbmPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid })
    },
    {
        id: 'dds',
        extensions: fromKinds('dds'),
        test: (name) => utils.isDdsFile(name),
        component: DdsPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename, storageMode: c.file?.storage_mode })
    },
    {
        id: 'tga',
        extensions: fromKinds('tga'),
        test: (name) => utils.isTgaFile(name),
        component: TgaPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename, storageMode: c.file?.storage_mode })
    },
    {
        id: 'torrent',
        extensions: fromKinds('torrent'),
        test: (name) => utils.isTorrentFile(name),
        component: TorrentPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid })
    },
    {
        id: 'epub',
        extensions: fromKinds('epub'),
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
        extensions: fromKinds('comicArchive'),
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
        extensions: fromKinds('embeddedPreview'),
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
        extensions: fromKinds('swf'),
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
        extensions: fromKinds('trackerAudio'),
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
        extensions: fromKinds('email'),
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
        extensions: fromKinds('calendar', 'vCard'),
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
        extensions: fromKinds('certificate'),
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
        extensions: fromKinds('parquet'),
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
        extensions: fromKinds('vox'),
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
        extensions: fromKinds('dxf'),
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
        extensions: fromKinds('vensimModel'),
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
        extensions: fromKinds('gds'),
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
        id: 'vcd',
        extensions: fromKinds('vcd'),
        test: (name) => utils.isVcdFile(name),
        component: VcdPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'fits',
        extensions: fromKinds('fits'),
        test: (name) => utils.isFitsFile(name),
        component: FitsPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'touchstone',
        extensions: fromKinds('touchstone'),
        test: (name) => utils.isTouchstoneFile(name),
        component: TouchstonePreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'nifti',
        extensions: [...fromKinds('nifti'), 'gz'],
        test: (name) => utils.isNiftiFile(name),
        component: NiftiPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'edf',
        extensions: fromKinds('edf'),
        test: (name) => utils.isEdfFile(name),
        component: EdfPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'molecule',
        extensions: fromKinds('molecule'),
        test: (name) => utils.isMoleculeFile(name),
        component: MoleculePreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'pcap',
        extensions: fromKinds('pcap'),
        test: (name) => utils.isPcapFile(name),
        component: PcapPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        // `.gb` is also a Game Boy ROM: gb-dispatch below looks at the bytes
        // and hands GenBank text back to this viewer.
        id: 'sequence',
        extensions: fromKinds('bioSequence').filter((extension) => extension !== 'gb'),
        test: (name) => utils.isBioSequenceFile(name) && extensionOf(name) !== 'gb',
        component: SequencePreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'gb-dispatch',
        extensions: ['gb'],
        test: (name) => extensionOf(name) === 'gb',
        component: GbDispatchPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'kicad',
        extensions: fromKinds('kicad'),
        test: (name) => utils.isKicadFile(name),
        component: EcadPreview,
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
        // .sch / .sym / .lib / .net / .brd / .lbr are shared by xschem, KiCad,
        // EAGLE and others: the dispatcher reads the file and picks the viewer
        // from its content, falling back to plain text.
        id: 'eda-schematic',
        extensions: fromKinds('edaSchematic', 'xschem'),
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
        extensions: fromKinds('ai'),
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
        extensions: fromKinds('mhtml'),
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
        extensions: fromKinds('msg'),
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
        extensions: fromKinds('gzip'),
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
        extensions: [...fromKinds('ebook'), 'zip'],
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
        extensions: fromKinds('excalidraw'),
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
        extensions: fromKinds('djvu'),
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
        extensions: fromKinds('plist'),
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
        extensions: fromKinds('har'),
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
        extensions: fromKinds('mpegTsVideo'),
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
        extensions: fromKinds('playlist'),
        test: (name) => utils.isPlaylistFile(name),
        component: PlaylistPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            shareParentUuid: c.shareParentUuid
        })
    },
    {
        id: 'geomap',
        extensions: fromKinds('gpx', 'kml', 'kmz', 'geoJson', 'shapefile', 'fit'),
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
        extensions: fromKinds('url'),
        test: (name) => utils.isUrlFile(name),
        component: UrlPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename })
    },
    {
        id: 'x3d',
        extensions: fromKinds('x3d'),
        test: (name) => utils.isX3dFile(name),
        component: X3dPreview,
        propsMapper: (c) => ({ fileUuid: c.actualFileUuid, filename: c.actualFilename })
    },
    {
        id: 'step',
        extensions: fromKinds('cad'),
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
        extensions: fromKinds('threeD'),
        test: (name) => utils.is3DFile(name),
        component: ThreeDPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            storageMode: c.file?.storage_mode
        })
    },
    {
        id: 'gcode',
        extensions: fromKinds('gCode'),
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
        extensions: fromKinds('midi'),
        test: (name) => utils.isMidiFile(name),
        component: MidiDAWPlayer,
        propsMapper: (c) => ({ 
            fileUuid: c.actualFileUuid, 
            filename: c.actualFilename, 
            initialTick: midiHandoffFor(c.midiHandoff, c.actualFileUuid)?.tick || 0,
            initialPlaying: midiHandoffFor(c.midiHandoff, c.actualFileUuid)?.isPlaying || false,
            onStateChange: (state: { tick: number; isPlaying: boolean }) =>
                c.setMidiHandoff?.({ ...state, fileUuid: c.actualFileUuid }),
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'musicxml',
        extensions: fromKinds('musicXml'),
        test: (name) => utils.isMusicXmlFile(name),
        // `.xml` is also pom.xml and every config file. Those used to land here,
        // fail to render as a score, and leave a CODE tab that could not save
        // (PA-190). `.musicxml` / `.mxl` are not read as text, so they always come.
        acceptsText: (text) => /<score-(partwise|timewise)\b/.test(text.slice(0, 64 * 1024)),
        component: MusicXmlViewer,
        propsMapper: (c) => ({ 
            fileUuid: c.actualFileUuid, 
            filename: c.actualFilename, 
            initialTick: midiHandoffFor(c.midiHandoff, c.actualFileUuid)?.tick || 0,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath,
            readOnly: c.isShareMode,
            onDirtyStateChange: c.setIsDirty,
            registerSaveHandler: c.registerSaveHandler
        })
    },
    {
        id: 'audio-analysis',
        extensions: [...fromKinds('browserPlayableAudio'), 'webm'],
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
        extensions: ['mp4', 'webm', 'ogg', 'mov', 'mkv', 'm4v', 'ogv'],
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
        extensions: fromKinds('sqlite'),
        test: (name) => utils.isSqliteFile(name),
        component: DatabasePreview,
        propsMapper: (c) => ({ uuid: c.actualFileUuid })
    },
    {
        // `.meta` is a TensorFlow MetaGraph (binary protobuf) and also the
        // sidecar Unity writes next to every asset (YAML text). By extension
        // alone the Unity ones opened in Netron, which cannot read them
        // (PA-270); the text decides, and YAML goes to the text editor and its
        // Unity view. An entry of its own ahead of `netron`, so the overlay
        // reads the text for this extension only: the other model files are
        // loaded by the viewer itself (needsPreviewText).
        id: 'netron-meta',
        extensions: ['meta'],
        test: (name) => extensionOf(name) === 'meta',
        acceptsText: (text) => !/^\uFEFF?\s*(%YAML|fileFormatVersion:)/.test(text),
        component: NetronPreview,
        propsMapper: netronProps,
    },
    {
        id: 'netron',
        // Plus the extensions isModelFile reaches through a compound suffix
        // or an exact basename: `.onnx.data`, `.safetensors.index.json`,
        // `pytorch_model.bin`, `serialized_exported_program.json`.
        extensions: [...fromKinds('model'), 'data', 'json', 'bin'],
        test: (name) => utils.isModelFile(name),
        component: NetronPreview,
        propsMapper: netronProps,
    },
    {
        id: 'scratch',
        extensions: fromKinds('scratch'),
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
        extensions: fromKinds('ipynb'),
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
        extensions: fromKinds('dicom'),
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
        extensions: fromKinds('vocaloid'),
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
        extensions: fromKinds('pdf'),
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
        extensions: fromKinds('office'),
        test: (name) => utils.isOfficeFile(name),
        component: DocumentPreview,
        // Collabora saves through WOPI itself, and when its frame closes it
        // saves what is left: the preview offers no save of its own.
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            readOnly: c.isShareMode,
            shareToken: c.shareToken
        })
    },
    {
        id: 'drawio',
        extensions: fromKinds('drawio'),
        test: (name) => utils.isDrawioFile(name),
        component: DrawioPreview,
        // The editor sends each edit as an autosave, which the viewer writes
        // at once: the preview offers no save of its own.
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename,
            readOnly: c.isShareMode,
            shareToken: c.shareToken,
            shareSubPath: c.shareSubPath
        })
    },
    {
        id: 'mmd',
        extensions: fromKinds('pmx'),
        test: (name) => utils.isPmxFile(name),
        component: MMDPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename
        })
    },
    {
        id: 'font',
        extensions: fromKinds('font'),
        test: (name) => utils.isFontFile(name),
        component: FontPreview,
        propsMapper: (c) => ({
            fileUuid: c.actualFileUuid,
            filename: c.actualFilename
        })
    },
    {
        id: 'v86',
        extensions: fromKinds('virtualDisk'),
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

/**
 * Extension → the viewers that could claim it, in registry order.
 *
 * Resolution used to be `VIEWER_REGISTRY.find(v => v.test(name, meta))`: a
 * linear scan over ~56 predicates, run on every render of the preview
 * overlay. The index cuts that to the one or two viewers that declared the
 * extension, plus any viewer that declared none (those cannot be indexed —
 * see `ViewerDefinition.extensions`).
 *
 * Registry order is the tie-breaker for an extension two viewers claim, so
 * candidate lists are built by filtering the registry rather than by
 * appending, and `findViewer` still takes the first `test` that passes. The
 * behaviour is identical to the scan; only the number of predicates called
 * changes.
 */
const UNINDEXABLE_VIEWERS = VIEWER_REGISTRY.filter((viewer) => !viewer.extensions);

const candidateCache = new Map<string, ViewerDefinition[]>();

const candidatesFor = (extension: string): ViewerDefinition[] => {
    const cached = candidateCache.get(extension);
    if (cached) return cached;

    const candidates = extension
        ? VIEWER_REGISTRY.filter(
            (viewer) => !viewer.extensions || viewer.extensions.includes(extension)
        )
        : UNINDEXABLE_VIEWERS;

    candidateCache.set(extension, candidates);
    return candidates;
};

/** The viewer that handles this file, or null to fall back to the built-ins. */
export const findViewer = (
    filename: string,
    richMetadata?: unknown
): ViewerDefinition | null =>
    candidatesFor(extensionOf(filename)).find((viewer) => viewer.test(filename, richMetadata))
    ?? null;

/**
 * Every extension any viewer declares, plus every extension in the file-kind
 * table. The coverage test walks this to prove no declaration is narrower
 * than the `test` it guards — a narrow declaration would make one format
 * silently open in the wrong viewer, which is exactly the regression that
 * kept this index from being built earlier.
 */
export const viewerExtensionCoverage = (): string[] => {
    const all = new Set<string>();
    for (const extensions of Object.values(FILE_KIND_EXTENSIONS)) {
        for (const extension of extensions) all.add(extension);
    }
    for (const viewer of VIEWER_REGISTRY) {
        for (const extension of viewer.extensions ?? []) all.add(extension);
    }
    return [...all].sort();
};
