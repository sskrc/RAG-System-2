import React from 'react';
import * as utils from '../../../utils/fileUtils';
import {
    FILE_KIND_EXTENSIONS, FILE_NAME_KINDS, basenameOf, suffixesOf, type FileKind,
} from '../../../utils/fileExtensions';
import { lazyPart, type Readable } from '../../../utils/lazyPart';
import type { RichMetadata } from '../richMetadata';
import type { PreviewViewerContext } from '../Preview/previewTypes';
import { enginesFor, sharedFmExtensions } from './Audio/FmMusic/fmEngines';
import { folderExitProps, folderViewerProps, siblingViewerProps } from './folderFormats';
import {
    ANNOTATION_SHARED_EXTENSIONS,
    ARCHIVE_SNIFF_EXTENSIONS,
    BIOSIGNAL_SHARED_EXTENSIONS,
    CAE2D_SHARED_EXTENSIONS,
    DATA_MODEL_SHARED_EXTENSIONS,
    DCC_SHARED_EXTENSIONS,
    DEV_FORENSIC_SHARED_EXTENSIONS,
    DOC_FORMAT_SHARED_EXTENSIONS,
    FANTASY_SNIFF_EXTENSIONS,
    GAME_AUDIO_SHARED_EXTENSIONS,
    GAME_DATA_SNIFF_EXTENSIONS,
    GAME_REPORT_SNIFF_EXTENSIONS,
    GLYPH_FONT_SHARED_EXTENSIONS,
    HDF5_SHARED_EXTENSIONS,
    IMPULSE_SHARED_EXTENSIONS,
    INDUSTRIAL_SHARED_EXTENSIONS,
    LEGO_SHARED_EXTENSIONS,
    MODEL3D_SHARED_EXTENSIONS,
    RETRO_ARCHIVE_SNIFF_EXTENSIONS,
    RETRO_IMAGE_SNIFF_EXTENSIONS,
    SER_SHARED_EXTENSIONS,
    SIM_SNIFF_EXTENSIONS,
    SOURCE_ASSET_SNIFF_EXTENSIONS,
    TILE_SNIFF_EXTENSIONS,
} from './sniffExtensions';
import { sniffTests } from './sniffLoader';

/**
 * What every viewer is given, whatever its row says: the file, and the share
 * it is read through. A share-link visitor is unauthenticated, so a viewer
 * that never saw the token fell back to `/api/fs/...` and 401'd; handing
 * these out here means a new row cannot forget them.
 */
export interface ViewerFileProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

/** The parts of `PreviewOpenAt` a viewer may take (`ViewerMatch.takes`). */
export type ViewerOpenAtKey = 'page' | 'seconds' | 'view';

/** What decides that a viewer takes a file. */
interface ViewerMatch {
    id: string;
    /**
     * Every extension this viewer could claim, compound ones included
     * (`nii.gz`): `findViewer` asks only the viewers that declare one of the
     * file's suffixes. It narrows the candidates; `test` still decides, so a
     * viewer that also inspects rich metadata keeps working.
     * `viewerExtensionCoverage()` and its test fail if a declaration is
     * narrower than the `test` it guards.
     */
    extensions: readonly string[];
    /** Whole file names this viewer claims whatever their suffix (`pytorch_model.bin`). */
    fileNames?: readonly string[];
    test: (filename: string, richMetadata?: RichMetadata | null) => boolean;
    /**
     * For extensions other formats share: the file's head (its first
     * `PREVIEW_SNIFF_BYTES`) says whether it is this viewer's format, by the
     * row's test in `sniffTests.ts`
     * (architecture-review-viewer-sniff-2026-10-18.md). The overlay reads the
     * head once and asks the candidates in order (`chooseViewer`); a file
     * none of them takes opens as text, or as hex when the head is binary.
     * `extensions`, when given, are the row's extensions that need the look;
     * the others are taken without reading. The tests are not here because
     * they bring the formats' parsers, which the table is read without.
     */
    sniff?: { extensions?: readonly string[] };
    /** The viewer can draw the file from bytes in hand (`ViewerBytesProps`): the gzip wrapper's payload. */
    fromBytes?: boolean;
    /**
     * Where to open the file that the viewer takes (`PreviewOpenAt`'s `page`,
     * `seconds`, `view`): what its `props` reads of `openAt`. The chat's
     * `view_file` tells the model which it used (chat-view-file-as-image-2026-12-01.md);
     * the registry's test fails when this and `props` disagree.
     */
    takes?: readonly ViewerOpenAtKey[];
    /**
     * The viewer reads more of the file than its bytes, from the server's
     * routes of an explorer's file (its SQLite tables, its archive, its
     * thumbnail, Collabora's WOPI): a file outside the explorer (a
     * conversation's) has none, and is not offered to it
     * (chat-attachment-viewer-2026-11-24.md).
     */
    needsServer?: boolean;
    /**
     * The viewer reads a folder that its name says is of its format
     * (`folderFormats.ts`): a file of the same name (`x.d` is also D source,
     * `x.gdb` a GDB script) is not its, and goes on to the rows after.
     * `chooseViewer` asks `isFolder`.
     */
    folderOnly?: boolean;
}

/**
 * The file's content in hand, for a viewer whose row says `fromBytes`: the
 * gzip wrapper inflates `trace.vcd.gz` and hands the VCD viewer the payload.
 * Without it the viewer reads the file from the server.
 */
export interface ViewerBytesProps {
    bytes?: Uint8Array;
}

/** A registry row, as the preview uses it (`defineViewer` makes them). */
export interface ViewerDefinition extends ViewerMatch {
    component: React.ComponentType<Record<string, unknown>> & Readable;
    /** The viewer's own props, beyond `ViewerFileProps`, from what the preview knows. */
    props: (context: PreviewViewerContext) => object;
}

/** The props of a lazy viewer component. */
type LazyProps<L> = L extends { readonly _result: React.JSXElementConstructor<infer P> } ? P : never;
/** Its props beyond the ones every viewer gets. */
type OwnProps<L> = Omit<LazyProps<L>, keyof ViewerFileProps | keyof ViewerBytesProps>;
/** `props` is required when the component has a required prop of its own. */
type RowProps<L> = object extends OwnProps<L>
    ? { props?: (context: PreviewViewerContext) => OwnProps<L> }
    : { props: (context: PreviewViewerContext) => OwnProps<L> };
type SharedKeys<L> = Extract<keyof LazyProps<L>, keyof ViewerFileProps>;
/** The component takes the common props it names as the preview gives them. */
type TakesFileProps<L> = Pick<ViewerFileProps, SharedKeys<L>> extends Pick<LazyProps<L>, SharedKeys<L>>
    ? unknown
    : { component: never };
/** `fromBytes` only on a component that takes `bytes`. */
type TakesBytes<L> = 'bytes' extends keyof LazyProps<L>
    ? (LazyProps<L> extends ViewerBytesProps ? unknown : { fromBytes?: false })
    : { fromBytes?: false };

/**
 * A registry row, typed by its component (architecture-review-viewer-registry-2026-10-18.md):
 * `props` returns exactly the props the component takes beyond
 * `ViewerFileProps`, so renaming a viewer's prop fails to compile here
 * rather than rendering it with `undefined`. The contract used to be
 * `React.FC<any>` and `(common: any) => any`, and 65 of 66 rows wrote out
 * the same `fileUuid: c.actualFileUuid`.
 */
const defineViewer = <L extends { readonly _result: unknown } & Readable>(
    row: ViewerMatch & { component: L } & RowProps<L> & TakesFileProps<L> & TakesBytes<L>,
): ViewerDefinition => ({
    id: row.id,
    extensions: row.extensions,
    fileNames: row.fileNames,
    test: row.test,
    sniff: row.sniff,
    fromBytes: row.fromBytes,
    takes: row.takes,
    needsServer: row.needsServer,
    folderOnly: row.folderOnly,
    component: row.component as unknown as ViewerDefinition['component'],
    props: (row as { props?: (context: PreviewViewerContext) => object }).props ?? (() => ({})),
});

/** The props `viewer` is rendered with for the file the preview shows. */
export const resolveViewerProps = (viewer: ViewerDefinition, context: PreviewViewerContext): ViewerFileProps & object => ({
    fileUuid: context.actualFileUuid,
    filename: context.actualFilename,
    shareToken: context.shareToken,
    shareParentUuid: context.shareParentUuid,
    ...viewer.props(context),
});

/** The file's size, for viewers that read only part of it. */
const fileSize = (c: PreviewViewerContext) => ({ fileSizeBytes: c.fileSizeBytes });
/** A viewer that edits and saves the file: read-only through a share link, and for a file outside the explorer. */
const saving = (c: PreviewViewerContext) => ({
    readOnly: c.readOnly,
    onDirtyStateChange: c.setIsDirty,
    registerSaveHandler: c.registerSaveHandler,
});

/**
 * Shorthand for declaring `extensions` from the file-kind table. Deduplicated,
 * because kinds overlap (`edaSchematic` and `xschem` both claim `.sch`) and a
 * viewer listing the same extension twice would read as a conflict.
 */
const fromKinds = (...kinds: FileKind[]): readonly string[] => [
    ...new Set(kinds.flatMap((kind) => FILE_KIND_EXTENSIONS[kind] as readonly string[])),
];

/** The whole file names the kind table gives these kinds (`FILE_NAME_KINDS`). */
const fileNamesOfKinds = (...kinds: FileKind[]): readonly string[] =>
    Object.entries(FILE_NAME_KINDS)
        .filter(([, named]) => named.some((kind) => kinds.includes(kind)))
        .map(([name]) => name);

// Lazy-loaded components
const DatabasePreview = lazyPart(() => import('./Code/DatabasePreview'));
const AnkiPreview = lazyPart(() => import('./Specialized/AnkiPreview'));
const MailArchivePreview = lazyPart(() => import('./Specialized/MailArchivePreview'));
const ArchiveListingPreview = lazyPart(() => import('./Specialized/ArchiveListingPreview'));
const ZarrPreview = lazyPart(() => import('./Specialized/ZarrPreview'));
const FolderDocPreview = lazyPart(() => import('./Specialized/FolderDocPreview'));
const ResolveArchivePreview = lazyPart(() => import('./Specialized/ResolveArchivePreview'));
const OpenFoamPreview = lazyPart(() => import('./Specialized/OpenFoamPreview'));
const GdbPreview = lazyPart(() => import('./Specialized/GdbPreview'));
const FolderDataPreview = lazyPart(() => import('./Specialized/FolderDataPreview'));
const SlideFolderPreview = lazyPart(() => import('./Specialized/SlideFolderPreview'));
const ThreeDPreview = lazyPart(() => import('./Specialized/ThreeDPreview'));
const PhotometricPreview = lazyPart(() => import('./Specialized/PhotometricPreview'));
const SecureDataPreview = lazyPart(() => import('./Specialized/SecureDataPreview'));
const CapturePreview = lazyPart(() => import('./Specialized/CapturePreview'));
const MessagePreview = lazyPart(() => import('./Specialized/MessagePreview'));
const GCodeViewer = lazyPart(() => import('./Specialized/GCodeViewer'));
const PsdPreview = lazyPart(() => import('./Image/PsdPreview'));
const MidiDAWPlayer = lazyPart(() => import('./Audio/MidiDAWPlayer'));
const AudioAnalysisPlayer = lazyPart(() => import('./Audio/AudioAnalysisPlayer'));
const DicomPreview = lazyPart(() => import('./Specialized/DicomPreview'));
const DocumentPreview = lazyPart(() => import('./Specialized/DocumentPreview'));
const PdfPreview = lazyPart(() => import('./Specialized/PdfPreview'));
const DrawioPreview = lazyPart(() => import('./Specialized/DrawioPreview'));
const XcfPreview = lazyPart(() => import('./Image/XcfPreview'));
const FontPreview = lazyPart(() => import('./Specialized/FontPreview'));
const MMDPreview = lazyPart(() => import('./Specialized/MMDPreview'));
const ScratchPreview = lazyPart(() => import('./Specialized/ScratchPreview'));
const IpynbPreview = lazyPart(() => import('./Code/IpynbPreview'));
const VocaloidPreview = lazyPart(() => import('./Audio/VocaloidPreview'));
const VoiceProjectPreview = lazyPart(() => import('./Audio/VoiceProjectPreview'));
const UrlPreview = lazyPart(() => import('./Specialized/UrlPreview'));
const X3dPreview = lazyPart(() => import('./Specialized/X3dPreview'));
const StepPreview = lazyPart(() => import('./Specialized/StepPreview'));
const MotionCapturePreview = lazyPart(() => import('./Specialized/MotionCapturePreview'));
const SplatPreview = lazyPart(() => import('./Specialized/SplatPreview'));
const DocMarkupPreview = lazyPart(() => import('./Specialized/DocMarkupPreview'));
const BibliographyPreview = lazyPart(() => import('./Specialized/BibliographyPreview'));
const JsonCanvasPreview = lazyPart(() => import('./Specialized/JsonCanvasPreview'));
const MindMapPreview = lazyPart(() => import('./Specialized/MindMapPreview'));
const XpsPreview = lazyPart(() => import('./Specialized/XpsPreview'));
const XbmPreview = lazyPart(() => import('./Image/XbmPreview'));
const XpmPreview = lazyPart(() => import('./Image/XpmPreview'));
const NetpbmPreview = lazyPart(() => import('./Image/NetpbmPreview'));
const NetronPreview = lazyPart(() => import('./Specialized/NetronPreview'));
const TgaPreview = lazyPart(() => import('./Image/TgaPreview'));
const AniPreview = lazyPart(() => import('./Image/AniPreview'));
const TorrentPreview = lazyPart(() => import('./Specialized/TorrentPreview'));
const MusicXmlViewer = lazyPart(() => import('./Specialized/MusicXmlViewer'));
const AbcScoreViewer = lazyPart(() => import('./Specialized/AbcScoreViewer'));
const SerPreview = lazyPart(() => import('./Specialized/SerPreview'));
const LegoPreview = lazyPart(() => import('./Specialized/LegoPreview'));
const V86Preview = lazyPart(() => import('./Specialized/V86Preview'));
const EpubPreview = lazyPart(() => import('./Specialized/EpubPreview'));
const GeoMapPreview = lazyPart(() => import('./Specialized/GeoMapPreview'));
const DemPreview = lazyPart(() => import('./Specialized/DemPreview'));
const GenomicsTrackPreview = lazyPart(() => import('./Specialized/GenomicsTrackPreview'));
const PhylogenyPreview = lazyPart(() => import('./Specialized/PhylogenyPreview'));
const AlignmentPreview = lazyPart(() => import('./Specialized/AlignmentPreview'));
const SignalPlotPreview = lazyPart(() => import('./Specialized/SignalPlotPreview'));
const ProfilePreview = lazyPart(() => import('./Specialized/ProfilePreview'));
const CoveragePreview = lazyPart(() => import('./Specialized/CoveragePreview'));
const TestReportPreview = lazyPart(() => import('./Specialized/TestReportPreview'));
const DevArtifactPreview = lazyPart(() => import('./Specialized/DevArtifactPreview'));
const DataModelPreview = lazyPart(() => import('./Specialized/DataModelPreview'));
const DevForensicPreview = lazyPart(() => import('./Specialized/DevForensicPreview'));
const PerfettoPreview = lazyPart(() => import('./Specialized/PerfettoPreview'));
const GameDataPreview = lazyPart(() => import('./Specialized/GameDataPreview'));
const ComicViewer = lazyPart(() => import('./Specialized/ComicViewer'));
const EmbeddedImagePreview = lazyPart(() => import('./Image/EmbeddedImagePreview'));
const EmbeddedThumbPreview = lazyPart(() => import('./Specialized/EmbeddedThumbPreview'));
const Cae2dPreview = lazyPart(() => import('./Specialized/Cae2dPreview'));
const DccPreview = lazyPart(() => import('./Specialized/DccPreview'));
const SwfPreview = lazyPart(() => import('./Specialized/SwfPreview'));
const TrackerPlayer = lazyPart(() => import('./Audio/TrackerPlayer'));
const FmMusicSource = lazyPart(() => import('./Audio/FmMusic/FmMusicSource'));
const EmailPreview = lazyPart(() => import('./Specialized/EmailPreview'));
const CalendarContactPreview = lazyPart(() => import('./Specialized/CalendarContactPreview'));
const CertificatePreview = lazyPart(() => import('./Specialized/CertificatePreview'));
const ParquetPreview = lazyPart(() => import('./Code/ParquetPreview'));
const VoxPreview = lazyPart(() => import('./Specialized/VoxPreview'));
const DxfPreview = lazyPart(() => import('./Specialized/DxfPreview'));
const AiPdfPreview = lazyPart(() => import('./Specialized/AiPdfPreview'));
const PlaylistPreview = lazyPart(() => import('./Specialized/PlaylistPreview'));
const MhtmlPreview = lazyPart(() => import('./Specialized/MhtmlPreview'));
const MsgPreview = lazyPart(() => import('./Specialized/MsgPreview'));
const GzipPreview = lazyPart(() => import('./Specialized/GzipPreview'));
const GenealogyPreview = lazyPart(() => import('./Specialized/GenealogyPreview'));
const TimetablePreview = lazyPart(() => import('./Specialized/TimetablePreview'));
const EmbroideryPreview = lazyPart(() => import('./Specialized/EmbroideryPreview'));
const HobbyDataPreview = lazyPart(() => import('./Specialized/HobbyDataPreview'));
const MetafilePreview = lazyPart(() => import('./Specialized/MetafilePreview'));
const PalettePreview = lazyPart(() => import('./Specialized/PalettePreview'));
const IccProfilePreview = lazyPart(() => import('./Specialized/IccProfilePreview'));
const StereoPhotoPreview = lazyPart(() => import('./Specialized/StereoPhotoPreview'));
const LivePhotoPreview = lazyPart(() => import('./Specialized/LivePhotoPreview'));
const TilePreview = lazyPart(() => import('./Specialized/TilePreview'));
const LutPreview = lazyPart(() => import('./Specialized/LutPreview'));
const SlicePreview = lazyPart(() => import('./Specialized/SlicePreview'));
const EbookPreview = lazyPart(() => import('./Specialized/EbookPreview'));
const ExcalidrawPreview = lazyPart(() => import('./Specialized/ExcalidrawPreview'));
const DjvuPreview = lazyPart(() => import('./Specialized/DjvuPreview'));
const PlistPreview = lazyPart(() => import('./Code/PlistPreview'));
const HarPreview = lazyPart(() => import('./Code/HarPreview'));
const MpegtsPlayer = lazyPart(() => import('./Video/MpegtsPlayer'));
const VensimPreview = lazyPart(() => import('./Specialized/VensimPreview'));
const SoundBankPreview = lazyPart(() => import('./Specialized/SoundBankPreview'));
const GameAudioPreview = lazyPart(() => import('./Specialized/GameAudioPreview'));
const ImpulseResponsePreview = lazyPart(() => import('./Specialized/ImpulseResponsePreview'));
const AnnotationTierPreview = lazyPart(() => import('./Specialized/AnnotationTierPreview'));
const GameReportPreview = lazyPart(() => import('./Specialized/GameReportPreview'));
const TileMapPreview = lazyPart(() => import('./Specialized/TileMapPreview'));
const RetroArchivePreview = lazyPart(() => import('./Specialized/RetroArchivePreview'));
const VoxelPreview = lazyPart(() => import('./Specialized/VoxelPreview'));
const SourceAssetPreview = lazyPart(() => import('./Specialized/SourceAssetPreview'));
const FantasyConsolePreview = lazyPart(() => import('./Specialized/FantasyConsolePreview'));
const IcLayoutPreview = lazyPart(() => import('./Specialized/IcLayoutPreview'));
const EcadPreview = lazyPart(() => import('./Specialized/EcadPreview'));
const XschemPreview = lazyPart(() => import('./Specialized/XschemPreview'));
const VcdPreview = lazyPart(() => import('./Specialized/VcdPreview'));
const FitsPreview = lazyPart(() => import('./Specialized/FitsPreview'));
const TouchstonePreview = lazyPart(() => import('./Specialized/TouchstonePreview'));
const NiftiPreview = lazyPart(() => import('./Specialized/NiftiPreview'));
const TractographyPreview = lazyPart(() => import('./Specialized/TractographyPreview'));
const ProjectTimelinePreview = lazyPart(() => import('./Specialized/ProjectTimelinePreview'));
const NukePreview = lazyPart(() => import('./Specialized/NukePreview'));
const CdlPreview = lazyPart(() => import('./Specialized/CdlPreview'));
const GerberLayerPreview = lazyPart(() => import('./Specialized/GerberLayerPreview'));
const CircuitDocPreview = lazyPart(() => import('./Specialized/CircuitDocPreview'));
const LogicCapturePreview = lazyPart(() => import('./Specialized/LogicCapturePreview'));
const ChemDrawingPreview = lazyPart(() => import('./Specialized/ChemDrawingPreview'));
const SciDataPreview = lazyPart(() => import('./Specialized/SciDataPreview'));
const FirmwarePreview = lazyPart(() => import('./Specialized/FirmwarePreview'));
const FpgaPreview = lazyPart(() => import('./Specialized/FpgaPreview'));
const HwDescPreview = lazyPart(() => import('./Specialized/HwDescPreview'));
const AutomotivePreview = lazyPart(() => import('./Specialized/AutomotivePreview'));
const RobotPreview = lazyPart(() => import('./Specialized/RobotPreview'));
const FlightLogPreview = lazyPart(() => import('./Specialized/FlightLogPreview'));
const EdfPreview = lazyPart(() => import('./Specialized/EdfPreview'));
const MoleculePreview = lazyPart(() => import('./Specialized/MoleculePreview'));
const MicroscopyPreview = lazyPart(() => import('./Specialized/MicroscopyPreview'));
const EarthSciPreview = lazyPart(() => import('./Specialized/EarthSciPreview'));
const ReadAlignmentPreview = lazyPart(() => import('./Specialized/ReadAlignmentPreview'));
const IndustrialPreview = lazyPart(() => import('./Specialized/IndustrialPreview'));
const Media2ImagePreview = lazyPart(() => import('./Specialized/Media2ImagePreview'));
const BrushPreview = lazyPart(() => import('./Specialized/BrushPreview'));
const LayoutDocPreview = lazyPart(() => import('./Specialized/LayoutDocPreview'));
const ProjectTreePreview = lazyPart(() => import('./Specialized/ProjectTreePreview'));
const AudioProjectPreview = lazyPart(() => import('./Specialized/AudioProjectPreview'));
const RecomposerPreview = lazyPart(() => import('./Specialized/RecomposerPreview'));
const PmdSongPreview = lazyPart(() => import('./Specialized/PmdSongPreview'));
const DocFormatPreview = lazyPart(() => import('./Specialized/DocFormatPreview'));
const GlyphFontPreview = lazyPart(() => import('./Specialized/GlyphFontPreview'));
const MassSpecPreview = lazyPart(() => import('./Specialized/MassSpecPreview'));
const NmrPreview = lazyPart(() => import('./Specialized/NmrPreview'));
const PlasmidMapPreview = lazyPart(() => import('./Specialized/PlasmidMapPreview'));
const RetroImagePreview = lazyPart(() => import('./Image/RetroImagePreview'));
const DataTablePreview = lazyPart(() => import('./Specialized/DataTablePreview'));
const BinaryJsonPreview = lazyPart(() => import('./Specialized/BinaryJsonPreview'));
const TableauPreview = lazyPart(() => import('./Specialized/TableauPreview'));
const BoardGamePreview = lazyPart(() => import('./Specialized/BoardGamePreview'));
const PcapPreview = lazyPart(() => import('./Specialized/PcapPreview'));
const SequencePreview = lazyPart(() => import('./Specialized/SequencePreview'));
const ChordProPreview = lazyPart(() => import('./Specialized/ChordProPreview'));
const RhythmChartPreview = lazyPart(() => import('./Specialized/RhythmChartPreview'));
const ScoreTablePreview = lazyPart(() => import('./Specialized/ScoreTablePreview'));
const CdgPreview = lazyPart(() => import('./Specialized/CdgPreview'));
const CaptionPreview = lazyPart(() => import('./Specialized/CaptionPreview'));
const NetworkGraphPreview = lazyPart(() => import('./Specialized/NetworkGraphPreview'));
const DiagramPreview = lazyPart(() => import('./Specialized/DiagramPreview'));
const LottiePreview = lazyPart(() => import('./Specialized/LottiePreview'));
const RivePreview = lazyPart(() => import('./Specialized/RivePreview'));
const ScriptPreview = lazyPart(() => import('./Specialized/ScriptPreview'));
const TwinePreview = lazyPart(() => import('./Specialized/TwinePreview'));
const LedgerPreview = lazyPart(() => import('./Specialized/LedgerPreview'));
const IdlPreview = lazyPart(() => import('./Specialized/IdlPreview'));
const ProtoWirePreview = lazyPart(() => import('./Specialized/ProtoWirePreview'));
const MinecraftPackPreview = lazyPart(() => import('./Specialized/MinecraftPackPreview'));
const ScSheetPreview = lazyPart(() => import('./Specialized/ScSheetPreview'));
const SeamlyPreview = lazyPart(() => import('./Specialized/SeamlyPreview'));
const Jbig2Preview = lazyPart(() => import('./Specialized/Jbig2Preview'));
const SvgaPreview = lazyPart(() => import('./Specialized/SvgaPreview'));
const GuitarProPreview = lazyPart(() => import('./Specialized/GuitarProPreview'));
const DataEnginePreview = lazyPart(() => import('./Specialized/DataEnginePreview'));
const VegaPreview = lazyPart(() => import('./Specialized/VegaPreview'));
const RootPreview = lazyPart(() => import('./Specialized/RootPreview'));
const Cad3dPreview = lazyPart(() => import('./Specialized/Cad3dPreview'));
const Hdf5Preview = lazyPart(() => import('./Specialized/Hdf5Preview'));
const TypstPreview = lazyPart(() => import('./Specialized/TypstPreview'));
const HwpPreview = lazyPart(() => import('./Specialized/HwpPreview'));
const ChmPreview = lazyPart(() => import('./Specialized/ChmPreview'));
const D2Preview = lazyPart(() => import('./Specialized/D2Preview'));
const LogContainerPreview = lazyPart(() => import('./Specialized/LogContainerPreview'));


export const VIEWER_REGISTRY: ViewerDefinition[] = [
    defineViewer({
        id: 'psd',
        extensions: fromKinds('psd'),
        test: (name) => utils.isPsdFile(name),
        component: PsdPreview,
    }),
    defineViewer({
        id: 'xcf',
        extensions: fromKinds('xcf'),
        test: (name) => utils.isXcfFile(name),
        component: XcfPreview,
    }),
    defineViewer({
        id: 'xbm',
        extensions: fromKinds('xbm'),
        test: (name) => utils.isXbmFile(name),
        component: XbmPreview,
    }),
    defineViewer({
        id: 'xpm',
        extensions: fromKinds('xpm'),
        test: (name) => utils.isXpmFile(name),
        component: XpmPreview,
    }),
    defineViewer({
        id: 'netpbm',
        extensions: fromKinds('netpbm'),
        test: (name) => utils.isNetpbmFile(name),
        component: NetpbmPreview,
    }),
    defineViewer({
        id: 'tga',
        extensions: fromKinds('tga'),
        test: (name) => utils.isTgaFile(name),
        component: TgaPreview,
    }),
    // before retro-image: `.bw` is bigWig here when the head says so, and an SGI image there when it does not
    defineViewer({
        id: 'genomics-track',
        extensions: fromKinds('genomicsVariant', 'genomicsTrack'),
        test: (name) => utils.isGenomicsVariantFile(name) || utils.isGenomicsTrackFile(name),
        sniff: { extensions: ['bw', 'bb'] },
        component: GenomicsTrackPreview,
    }),
    // Q13: before 'doc-format', 'fm-music' and 'molecule' (`.dmp` is also an FM voice, `.pdb` a molecule or PalmDoc, `.class` a Mach-O fat binary, `.map` a source map): the head decides, and a file this sniff refuses goes on to those rows or to text
    defineViewer({ id: 'perfetto', extensions: fromKinds('perfetto'), test: (name) => utils.isPerfettoFile(name), component: PerfettoPreview }),
    defineViewer({
        id: 'devForensic',
        extensions: fromKinds('devForensic'),
        fileNames: fileNamesOfKinds('devForensic'),
        test: (name) => utils.isDevForensicFile(name),
        sniff: { extensions: DEV_FORENSIC_SHARED_EXTENSIONS },
        component: DevForensicPreview,
    }),
    // Q11: before 'molecule' (`.pdb`: a PalmDoc / eReader database goes here, a text PDB falls through) and before every row that shares hlp / one / lit / dvi
    defineViewer({
        id: 'doc-format',
        extensions: fromKinds('docFormat', 'docFormatShared'),
        test: (name) => utils.isDocFormatFile(name),
        sniff: { extensions: DOC_FORMAT_SHARED_EXTENSIONS },
        component: DocFormatPreview,
    }),
    // Q11: before 'edf' (`.bdf`: STARTFONT is a font; anything else falls through to EDF / Nastran) and before 'font'
    defineViewer({
        id: 'glyph-font',
        extensions: fromKinds('glyphFont'),
        test: (name) => utils.isGlyphFontFile(name),
        sniff: { extensions: GLYPH_FONT_SHARED_EXTENSIONS },
        component: GlyphFontPreview,
    }),
    // before edf (`.set`, which it takes unseen), data-model (a MATLAB v7.3 `.mat`), netron (`.h5`, which it takes unseen), molecule-sim and earthSci (`.nc`):
    // `.nc` `.mat` `.set` `.h5` `.hdf5` `.hd5` are its only by the HDF5 signature (a Keras `.h5` stays Netron's), the others are taken unseen
    defineViewer({
        id: 'hdf5',
        extensions: fromKinds('hdf5'),
        test: (name) => utils.isHdf5File(name),
        sniff: { extensions: HDF5_SHARED_EXTENSIONS },
        component: Hdf5Preview,
        props: fileSize,
    }),
    // before phylogeny (`.nex`), msa-alignment (`.sto`) and automotive (`.trc`): their sniffs say no and the file falls through
    defineViewer({
        id: 'edf',
        extensions: fromKinds('edf'),
        test: (name) => utils.isEdfFile(name),
        // `.gdf` (GUESS graph), `.xdf` (X68000 disk), `.atr` (Atari disk): taken when the head carries the biosignal mark
        sniff: { extensions: BIOSIGNAL_SHARED_EXTENSIONS },
        component: EdfPreview,
    }),
    defineViewer({
        id: 'motionCapture',
        extensions: fromKinds('motionCapture'),
        test: (name) => utils.isMotionCaptureFile(name),
        // `.trc` is also a Vector CAN trace, `.sto` a Stockholm alignment: taken when the head is OpenSim's
        sniff: { extensions: ['trc', 'sto'] },
        component: MotionCapturePreview,
    }),
    defineViewer({
        id: 'phylogeny',
        extensions: fromKinds('phylogeny'),
        test: (name) => utils.isPhylogenyFile(name),
        component: PhylogenyPreview,
    }),
    defineViewer({
        id: 'msa-alignment',
        extensions: fromKinds('msaAlignment'),
        test: (name) => utils.isMsaAlignmentFile(name),
        sniff: { extensions: ['maf', 'sto'] },
        component: AlignmentPreview,
    }),
    defineViewer({
        id: 'retro-image',
        extensions: fromKinds('retroImage'),
        test: (name) => utils.isRetroImageFile(name),
        // `.bw` is also bigWig, `.ase` Adobe's swatch file, and `.pic` / `.pi` / `.ff` / `.rgb` anything: only a file with the format's mark is this viewer's
        sniff: { extensions: [...RETRO_IMAGE_SNIFF_EXTENSIONS] },
        component: RetroImagePreview,
    }),
    defineViewer({
        id: 'genealogy',
        extensions: fromKinds('genealogy'),
        test: (name) => utils.isGenealogyFile(name),
        component: GenealogyPreview,
    }),
    defineViewer({
        id: 'timetable',
        extensions: fromKinds('timetable'),
        test: (name) => utils.isTimetableFile(name),
        component: TimetablePreview,
    }),
    defineViewer({
        id: 'embroidery',
        extensions: fromKinds('embroidery'),
        test: (name) => utils.isEmbroideryFile(name),
        // `.exp` is also MSVC's export file (a COFF object) and `.xxx` can be anything: only a file that is neither COFF, `ar` nor text is Melco's
        sniff: { extensions: ['exp', 'xxx'] },
        component: EmbroideryPreview,
    }),
    defineViewer({
        id: 'hobbyData',
        extensions: fromKinds('hobbyData'),
        test: (name) => utils.isHobbyDataFile(name),
        // `.mmf` is also Yamaha SMAF audio; `.cp`, `.recipe` and `.cal` are names other tools use: only text that reads as Meal-Master / crease lines / a schema.org Recipe / a vCalendar is this viewer's.
        sniff: { extensions: ['mmf', 'cp', 'recipe', 'cal'] },
        component: HobbyDataPreview,
    }),
    defineViewer({
        id: 'metafile',
        extensions: fromKinds('metafile'),
        test: (name) => utils.isMetafileFile(name),
        component: MetafilePreview,
    }),
    // `.ase` is also Aseprite (retro-image) and `.pal` NES tiles: the three sniffs are exclusive (ASEF / RIFF or JASC / 192- or 1536-byte bare file), so their order does not matter
    defineViewer({
        id: 'palette',
        extensions: fromKinds('palette'),
        test: (name) => utils.isPaletteFile(name),
        sniff: { extensions: ['ase', 'pal'] },
        component: PalettePreview,
    }),
    defineViewer({
        id: 'icc-profile',
        extensions: fromKinds('iccProfile'),
        test: (name) => utils.isIccProfileFile(name),
        component: IccProfilePreview,
    }),
    defineViewer({
        id: 'stereo-photo',
        extensions: fromKinds('stereoPhoto'),
        test: (name) => utils.isStereoPhotoFile(name),
        component: StereoPhotoPreview,
    }),
    defineViewer({
        id: 'live-photo',
        extensions: fromKinds('livePhoto'),
        test: (name) => utils.isLivePhotoFile(name),
        component: LivePhotoPreview,
    }),
    defineViewer({
        id: 'tile-graphics',
        extensions: fromKinds('tileGraphics'),
        test: (name) => utils.isTileGraphicsFile(name),
        // `.pal` is also a RIFF / JASC palette and `.chr` a Borland BGI font: the head tells them apart
        sniff: { extensions: [...TILE_SNIFF_EXTENSIONS] },
        component: TilePreview,
    }),
    // before the code editor's volume preview: `.cube` is a LUT here when it has LUT_*_SIZE, a Gaussian cube there when it does not
    defineViewer({
        id: 'lut',
        extensions: fromKinds('lut'),
        test: (name) => utils.isLutFile(name),
        sniff: { extensions: ['cube'] },
        component: LutPreview,
    }),
    defineViewer({
        id: 'slice-file',
        extensions: fromKinds('sliceFile'),
        test: (name) => utils.isSliceFile(name),
        // `.ctb` is also an AutoCAD plot style table
        sniff: { extensions: ['ctb'] },
        component: SlicePreview,
    }),
    defineViewer({
        id: 'dataTable',
        extensions: fromKinds('dataTable'),
        test: (name) => utils.isDataTableFile(name),
        // `.sav` is also a game's save file: only a file that starts `$FL2` / `$FL3` is SPSS's.
        sniff: { extensions: ['sav'] },
        component: DataTablePreview,
        props: fileSize,
    }),
    defineViewer({
        id: 'data-model',
        extensions: fromKinds('dataModel'),
        // `data.mdb` is LMDB's file; `.mdb` alone is Access
        fileNames: ['data.mdb'],
        test: (name) => utils.isDataModelFile(name) || basenameOf(name) === 'data.mdb',
        // `.mat` is also a Unity material and plain text, `.uml` PlantUML source, `.lmdb` often a text list: taken when the head is this family's
        sniff: { extensions: DATA_MODEL_SHARED_EXTENSIONS },
        component: DataModelPreview,
    }),
    defineViewer({
        id: 'binaryJson',
        extensions: fromKinds('binaryJson'),
        test: (name) => utils.isBinaryJsonFile(name),
        // `.ion` is also the Ion shell's script: taken when the head is the Ion version marker
        sniff: { extensions: ['ion'] },
        component: BinaryJsonPreview,
        props: fileSize,
    }),
    defineViewer({
        id: 'tableau',
        extensions: fromKinds('tableau'),
        test: (name) => utils.isTableauFile(name),
        component: TableauPreview,
        props: fileSize,
    }),
    defineViewer({
        id: 'boardGame',
        extensions: fromKinds('boardGame'),
        test: (name) => utils.isBoardGameFile(name),
        component: BoardGamePreview,
    }),
    defineViewer({
        id: 'ani',
        extensions: fromKinds('ani'),
        test: (name) => utils.isAniFile(name),
        component: AniPreview,
    }),
    defineViewer({
        id: 'torrent',
        extensions: fromKinds('torrent'),
        test: (name) => utils.isTorrentFile(name),
        component: TorrentPreview,
    }),
    defineViewer({
        id: 'epub',
        extensions: fromKinds('epub'),
        test: (name) => utils.isEpubFile(name),
        component: EpubPreview,
    }),
    defineViewer({
        id: 'comic',
        extensions: fromKinds('comicArchive'),
        test: (name) => utils.isComicArchiveFile(name),
        component: ComicViewer,
        needsServer: true,
    }),
    defineViewer({
        id: 'embedded-image',
        extensions: fromKinds('embeddedPreview'),
        test: (name) => utils.isEmbeddedPreviewFile(name),
        // `.key` is Keynote's zip, and also a PEM private key (the certificate row below, which sniffs the other way)
        sniff: { extensions: ['key'] },
        component: EmbeddedImagePreview,
    }),
    defineViewer({
        id: 'embedded-thumb',
        extensions: fromKinds('embeddedThumb'),
        test: (name) => utils.isEmbeddedThumbFile(name),
        // `.pub` is also an SSH public key, `.max` OrCAD's, `.fig` MATLAB's and xfig's; `.mxd` is taken the same way (an OLE file or not): a head that is not the format falls through to text or hex
        sniff: { extensions: ['pub', 'max', 'fig', 'mxd'] },
        component: EmbeddedThumbPreview,
        props: fileSize,
    }),
    defineViewer({
        id: 'swf',
        extensions: fromKinds('swf'),
        test: (name) => utils.isSwfFile(name),
        component: SwfPreview,
    }),
    // Q9: `.mng` is also in the media list and `.gbr` is a Gerber layer, `.sla` an ASCII STL, `.dcr` Kodak RAW: these go before the rows that share them; a sniff that says no falls through
    defineViewer({ id: 'media2-image', extensions: fromKinds('mediaImage2'), test: (name) => utils.isMediaImage2File(name), component: Media2ImagePreview }),
    // `.gbr` is also Gerber: only a GIMP head (`GIMP` at byte 20) is this viewer's
    defineViewer({
        id: 'brush-tip',
        extensions: fromKinds('brushTip'),
        test: (name) => utils.isBrushTipFile(name),
        sniff: { extensions: ['gbr'] },
        component: BrushPreview,
    }),
    // `.sla` is also an ASCII STL: only a Scribus head is this viewer's
    defineViewer({
        id: 'layout-doc',
        extensions: fromKinds('layoutDoc'),
        test: (name) => utils.isLayoutDocFile(name),
        sniff: { extensions: ['sla'] },
        component: LayoutDocPreview,
    }),
    // `.dcr` is also Kodak RAW and `.dir` is a name for anything: only a RIFX / XFIR head is this viewer's
    defineViewer({
        id: 'project-tree',
        extensions: fromKinds('projectTree'),
        test: (name) => utils.isProjectTreeFile(name),
        sniff: { extensions: ['dcr', 'dir'] },
        component: ProjectTreePreview,
    }),
    // the next three go before every row that shares one of their extensions (fm-music `.gbs`, molecule `.sdf`, testReport `.tap`, demgrid and secureData `.asc`, and the media `.raw` / `.sr`): a sniff that says no falls through to those
    defineViewer({
        id: 'gerber-layer',
        extensions: fromKinds('gerberLayer'),
        test: (name) => utils.isGerberLayerFile(name),
        // `.gbr` is also a GIMP brush and `.gbs` a Game Boy sound file: only Gerber text is this viewer's
        sniff: { extensions: ['gbr', 'gbs'] },
        component: GerberLayerPreview,
    }),
    defineViewer({
        id: 'circuit-doc',
        extensions: fromKinds('circuitDoc'),
        test: (name) => utils.isCircuitDocFile(name),
        // `.asc` (PGP / ASCII grid / CAN), `.raw` (audio), `.def` (module definition), `.sdf` (molecules), `.tap` (TAP reports), `.plt` (gnuplot), `.epro` (zsh headers), `.eprj`: only the circuit formats are this viewer's
        sniff: { extensions: ['asc', 'raw', 'def', 'sdf', 'tap', 'plt', 'epro', 'eprj'] },
        component: CircuitDocPreview,
    }),
    defineViewer({
        id: 'logic-capture',
        extensions: fromKinds('logicCapture'),
        test: (name) => utils.isLogicCaptureFile(name),
        // `.sr` is also an image / media extension: only a zip with sigrok's `metadata` entry is a capture
        sniff: { extensions: ['sr'] },
        component: LogicCapturePreview,
    }),
    // P9b: before every row that shares one of their extensions (binary `.hex`, audio `.dts`, molecule `.sdf`, demgrid and secureData `.asc`); a sniff that says no falls through to those. `.asc` is asked of circuit-doc (LTspice), then here, then demgrid and PGP: the four are exclusive
    defineViewer({
        id: 'firmware',
        extensions: fromKinds('firmwareImage'),
        test: (name) => utils.isFirmwareImageFile(name),
        // `.hex` is also a plain binary dump: only Intel HEX lines are this viewer's
        sniff: { extensions: ['hex'] },
        component: FirmwarePreview,
    }),
    defineViewer({
        id: 'fpga',
        extensions: fromKinds('fpgaConfig'),
        test: (name) => utils.isFpgaConfigFile(name),
        component: FpgaPreview,
    }),
    defineViewer({
        id: 'hwDescription',
        extensions: fromKinds('hwDescription'),
        test: (name) => utils.isHwDescriptionFile(name),
        // `.dts` is also DTS audio: only a device tree is this viewer's
        sniff: { extensions: ['dts'] },
        component: HwDescPreview,
    }),
    // Q8: before automotive (`.trc`) and the built-in binary / ROM bodies (`.bin`, `.dat`): the head decides, a sniff that says no falls through. `.trc` is also an OpenSim marker file (the motionCapture row above sniffs first; the two are exclusive) and a PEAK trace; `.mdf` is also an archive
    defineViewer({
        id: 'industrial',
        extensions: fromKinds('industrial'),
        test: (name) => utils.isIndustrialFile(name),
        // `.mod` is also a tracker module, `.mdl` a Vensim / Half-Life model, `.mo` a gettext catalog, `.src` / `.ls` / `.bag` / `.ccsds` anything: taken when the head is this family's
        sniff: { extensions: INDUSTRIAL_SHARED_EXTENSIONS },
        component: IndustrialPreview,
    }),
    // before fm-music: a GRAMS `.spc` is this viewer's by its head, and an SNES-SPC700 `.spc` goes on to the FM-music row
    defineViewer({
        id: 'signalPlot',
        extensions: fromKinds('signalSanger', 'signalFcs', 'signalJcamp', 'signalSpc', 'signalSeismic', 'signalWellLog', 'signalInstrument'),
        test: (name) => utils.isSignalPlotFile(name),
        sniff: { extensions: ['spc', 'las', 'isf', 'mf4', 'mdf', 'dat', 'trc', 'bin', 'wfm'] },
        component: SignalPlotPreview,
    }),
    defineViewer({
        id: 'automotive',
        extensions: fromKinds('automotive'),
        test: (name) => utils.isAutomotiveFile(name),
        // `.trc` (other trace formats), `.asc` (LTspice / DEM / PGP) and `.dbc` (Visual FoxPro): only a PEAK trace, a Vector ASCII log or a CAN database in text is this viewer's
        sniff: { extensions: ['trc', 'asc', 'dbc'] },
        component: AutomotivePreview,
    }),
    defineViewer({
        id: 'robotModel',
        extensions: fromKinds('robotModel'),
        test: (name) => utils.isRobotModelFile(name),
        // `.sdf` is also MDL molecules and delay files: only `<sdf` is this viewer's
        sniff: { extensions: ['sdf'] },
        component: RobotPreview,
    }),
    defineViewer({
        id: 'flightLog',
        extensions: fromKinds('flightLog'),
        test: (name) => utils.isFlightLogFile(name),
        // `.tlog` is also a plain log: only an 8-byte time and a MAVLink packet start (0xFE / 0xFD) is this viewer's
        sniff: { extensions: ['tlog'] },
        component: FlightLogPreview,
    }),
    defineViewer({
        id: 'chemDrawing',
        extensions: fromKinds('chemDrawing'),
        test: (name) => utils.isChemDrawingFile(name),
        // `.smi` is also SAMI, a subtitle format: only a file that reads as SMILES is this viewer's
        sniff: { extensions: ['smi'] },
        component: ChemDrawingPreview,
    }),
    defineViewer({
        id: 'chordpro',
        extensions: fromKinds('chordPro'),
        test: (name) => utils.isChordProFile(name),
        // `.pro` is also a Qt project, Prolog and IDL: only ChordPro's directives / chord lines are this viewer's
        sniff: { extensions: ['pro'] },
        component: ChordProPreview,
    }),
    defineViewer({
        id: 'rhythm-chart',
        extensions: fromKinds('rhythmChart', 'rhythmChartShared'),
        test: (name) => utils.isRhythmChartFile(name),
        // `.sm` `.sus` `.usc` `.chart` have other uses, so the head decides; the rest are taken by name
        sniff: { extensions: ['sm', 'sus', 'usc', 'chart'] },
        component: RhythmChartPreview,
    }),
    defineViewer({
        id: 'score-table',
        extensions: fromKinds('scoreTable'),
        test: (name) => utils.isScoreTableFile(name),
        // `.mml` is also MathML (XML)
        sniff: { extensions: ['mml'] },
        component: ScoreTablePreview,
    }),
    defineViewer({
        id: 'cdg',
        extensions: fromKinds('cdg'),
        test: (name) => utils.isCdgFile(name),
        component: CdgPreview,
    }),
    defineViewer({
        id: 'caption',
        extensions: fromKinds('caption', 'captionShared'),
        test: (name) => utils.isCaptionFile(name),
        // `.smi` is SMILES too (chemDrawing, which sniffs the other way), `.sub` is a CD image / VobSub, `.idx` and `.sup` are generic: the head decides
        sniff: { extensions: ['smi', 'sub', 'idx', 'sup'] },
        component: CaptionPreview,
    }),
    defineViewer({
        id: 'network-graph',
        extensions: fromKinds('networkGraph'),
        test: (name) => utils.isNetworkGraphFile(name),
        // `.gml` is also CityGML (geomap) and `.gdf` BioSig (edf); the sniffs are exclusive (`graph [` / `nodedef>` only)
        sniff: { extensions: ['gml', 'gdf'] },
        component: NetworkGraphPreview,
    }),
    defineViewer({
        id: 'text-diagram',
        extensions: fromKinds('textDiagram'),
        test: (name) => utils.isTextDiagramFile(name),
        component: DiagramPreview,
    }),
    defineViewer({
        id: 'sciData',
        extensions: fromKinds('sciData'),
        test: (name) => utils.isSciDataFile(name),
        component: SciDataPreview,
    }),
    // Q10: before audio-analysis (`.wav` with an ACID / ADM / channel-assignment chunk, `.dsf` that is a PSF) and before the extension-only rows of other kinds
    defineViewer({
        id: 'audio-project',
        extensions: fromKinds('audioProject', 'audioProjectShared'),
        test: (name) => utils.isAudioProjectFile(name),
        // the extensions other formats share: the head decides (an ordinary `.wav` or a DSD `.dsf` goes on to the audio player); the rest (vstpreset, aaf, bwf, amb, the PSF family ...) are taken unseen
        sniff: { extensions: fromKinds('audioProjectShared') },
        component: AudioProjectPreview,
    }),
    defineViewer({
        id: 'recomposer',
        extensions: fromKinds('recomposer'),
        test: (name) => utils.isRecomposerFile(name),
        // `.rcp` is also an Emacs package recipe
        sniff: { extensions: ['rcp'] },
        component: RecomposerPreview,
    }),
    // before 'mmd': a `.pmd` is a PMD song (PC-98 FM music) when its head is one; MikuMikuDance's model goes on to the mmd row
    defineViewer({
        id: 'pmd-song',
        extensions: ['pmd'],
        test: (name) => name.toLowerCase().endsWith('.pmd'),
        sniff: {},
        component: PmdSongPreview,
        props: fileSize,
    }),
    // before the tracker player: `.dmf` is DefleMask's (this viewer, by its mark) and X-Tracker's (the tracker player's, when the sniff says no)
    defineViewer({
        id: 'fm-music',
        // every FM-music extension the kind table has: `test` is narrower, it passes what an engine of fmEngines.ts takes
        extensions: fromKinds('fmMusic', 'fmMusicShared'),
        test: (name) => enginesFor(name).length > 0,
        // an extension other formats share (`.m` is MATLAB too) is taken when an engine says the head is its format; the rest are taken unseen
        sniff: { extensions: sharedFmExtensions() },
        component: FmMusicSource,
        props: fileSize,
    }),
    // before the tracker player: `.amf` is a tracker module too, taken as 3D only when the head is the XML or a zip
    defineViewer({
        id: 'amf3d',
        extensions: ['amf'],
        test: (name) => name.toLowerCase().endsWith('.amf'),
        sniff: {},
        component: ThreeDPreview,
        takes: ['view'],
        props: (c) => ({ view: c.openAt?.view, still: c.still }),
    }),
    defineViewer({
        id: 'tracker',
        extensions: fromKinds('trackerAudio'),
        test: (name) => utils.isTrackerAudioFile(name),
        // `.mod` is also `go.mod` and Modula-2 source: a tracker module is binary
        sniff: { extensions: ['mod'] },
        component: TrackerPlayer,
    }),
    defineViewer({
        id: 'email',
        extensions: fromKinds('email'),
        test: (name) => utils.isEmailFile(name),
        component: EmailPreview,
    }),
    defineViewer({
        id: 'calendar-contact',
        extensions: fromKinds('calendar', 'vCard'),
        test: (name) => utils.isCalendarFile(name) || utils.isVCardFile(name),
        component: CalendarContactPreview,
    }),
    defineViewer({
        id: 'certificate',
        extensions: [...fromKinds('certificate'), 'key'],
        // `.key` is taken only for PEM text (a private key, listed without its contents); Keynote's zip is the embedded-image row's
        test: (name) => utils.isCertificateFile(name) || /\.key$/i.test(name),
        sniff: { extensions: ['key'] },
        component: CertificatePreview,
    }),
    defineViewer({
        id: 'parquet',
        extensions: fromKinds('parquet'),
        test: (name) => utils.isParquetFile(name),
        component: ParquetPreview,
        props: fileSize,
    }),
    defineViewer({
        id: 'vox',
        extensions: fromKinds('vox'),
        test: (name) => utils.isVoxFile(name),
        // `.vox` is also Dialogic ADPCM audio: MagicaVoxel starts `VOX `
        sniff: { extensions: ['vox'] },
        component: VoxPreview,
        takes: ['view'],
        props: (c) => ({ view: c.openAt?.view, still: c.still }),
    }),
    defineViewer({
        id: 'dxf',
        extensions: fromKinds('dxf'),
        test: (name) => utils.isDxfFile(name),
        component: DxfPreview,
    }),
    defineViewer({
        id: 'soundBank',
        extensions: fromKinds('soundBank'),
        test: (name) => utils.isSoundBankFile(name),
        component: SoundBankPreview,
    }),
    defineViewer({
        id: 'gameAudio',
        extensions: fromKinds('gameAudio'),
        test: (name) => utils.isGameAudioFile(name),
        // `.bnk` (FM voice bank), `.acb` (Adobe colour book), `.awb`, `.sph`, `.avr`, `.paf`, `.adx` (ECU definition): taken when the head carries the format's own mark
        sniff: { extensions: GAME_AUDIO_SHARED_EXTENSIONS },
        component: GameAudioPreview,
    }),
    defineViewer({
        id: 'impulseResponse',
        extensions: fromKinds('impulseResponse'),
        test: (name) => utils.isImpulseResponseFile(name),
        // `.ir` `.ki` `.sdir` carry vendor data too: taken only when the head is a WAVE or AIFF
        sniff: { extensions: IMPULSE_SHARED_EXTENSIONS },
        component: ImpulseResponsePreview,
    }),
    defineViewer({
        id: 'phoneticAnnotation',
        extensions: fromKinds('phoneticAnnotation'),
        test: (name) => utils.isPhoneticAnnotationFile(name),
        // `.lab` is also plain text / a colour book: taken when the head is `start end label` lines
        sniff: { extensions: ANNOTATION_SHARED_EXTENSIONS },
        component: AnnotationTierPreview,
    }),
    defineViewer({
        id: 'source-asset',
        extensions: fromKinds('sourceAsset'),
        test: (name) => utils.isSourceAssetFile(name),
        // Before vensim: `.mdl` is taken here only for a Quake `IDPO` head
        sniff: { extensions: [...SOURCE_ASSET_SNIFF_EXTENSIONS] },
        component: SourceAssetPreview,
    }),
    defineViewer({
        id: 'game-report',
        extensions: fromKinds('gameReport'),
        test: (name) => utils.isGameReportFile(name),
        sniff: { extensions: [...GAME_REPORT_SNIFF_EXTENSIONS] },
        component: GameReportPreview,
    }),
    defineViewer({
        id: 'tile-map',
        extensions: fromKinds('tileMap'),
        test: (name) => utils.isTileMapFile(name),
        component: TileMapPreview,
    }),
    defineViewer({
        id: 'retro-archive',
        extensions: fromKinds('retroArchive'),
        test: (name) => utils.isRetroArchiveFile(name),
        // `.xdf` and `.atr` are shared with edf: taken only for a disk's boot sector
        sniff: { extensions: [...RETRO_ARCHIVE_SNIFF_EXTENSIONS] },
        component: RetroArchivePreview,
    }),
    defineViewer({
        id: 'voxel-model',
        extensions: fromKinds('voxelModel'),
        test: (name) => utils.isVoxelModelFile(name),
        component: VoxelPreview,
    }),
    defineViewer({
        id: 'fantasy-console',
        extensions: fromKinds('fantasyConsole'),
        test: (name) => utils.isFantasyConsoleFile(name),
        sniff: { extensions: [...FANTASY_SNIFF_EXTENSIONS] },
        component: FantasyConsolePreview,
    }),
    defineViewer({
        id: 'vensim',
        extensions: fromKinds('vensimModel'),
        test: (name) => utils.isVensimModelFile(name),
        // `.mdl` is also an older Simulink model: that one opens as text.
        sniff: {},
        component: VensimPreview,
        props: (c) => ({ ...saving(c), contentVersion: c.file?.content_version }),
    }),
    defineViewer({
        id: 'gds',
        extensions: fromKinds('gds'),
        test: (name) => utils.isGdsFile(name),
        component: IcLayoutPreview,
    }),
    defineViewer({
        id: 'vcd',
        extensions: fromKinds('vcd'),
        test: (name) => utils.isVcdFile(name),
        fromBytes: true,
        component: VcdPreview,
    }),
    defineViewer({
        id: 'fits',
        extensions: fromKinds('fits'),
        test: (name) => utils.isFitsFile(name),
        fromBytes: true,
        component: FitsPreview,
    }),
    defineViewer({
        id: 'ser-video',
        extensions: fromKinds('serVideo'),
        test: (name) => utils.isSerVideoFile(name),
        // `.ser` is also a Java serialized object; SER video begins `LUCAM-RECORDER`
        sniff: { extensions: SER_SHARED_EXTENSIONS },
        component: SerPreview,
    }),
    defineViewer({
        id: 'lego',
        extensions: fromKinds('lego'),
        test: (name) => utils.isLegoFile(name),
        // `.io` `.mpd` `.ldr` `.lxf` are other formats' too: LDraw is text of line types 0-5, Studio's and LDD's are zip files
        sniff: { extensions: LEGO_SHARED_EXTENSIONS },
        component: LegoPreview,
    }),
    defineViewer({
        id: 'touchstone',
        extensions: fromKinds('touchstone'),
        test: (name) => utils.isTouchstoneFile(name),
        component: TouchstonePreview,
    }),
    defineViewer({
        id: 'nifti',
        extensions: fromKinds('nifti'),
        test: (name) => utils.isNiftiFile(name),
        component: NiftiPreview,
    }),
    defineViewer({
        id: 'tractography',
        extensions: fromKinds('tractography'),
        test: (name) => utils.isTractographyFile(name),
        // `.trk` is also other track files: TrackVis starts `TRACK` and has a 1000-byte header
        sniff: { extensions: ['trk'] },
        component: TractographyPreview,
    }),
    defineViewer({
        id: 'microscopy',
        extensions: fromKinds('microscopy'),
        test: (name) => utils.isMicroscopyFile(name),
        // `.lif` is also a Life pattern, `.fda` a floppy image, `.fds` a fire simulation input / Famicom disk, `.scn` a Godot scene (TIFF only here), `.oif` any ini: the reader's own mark decides
        sniff: { extensions: ['lif', 'fda', 'fds', 'scn', 'oif', 'bif'] },
        component: MicroscopyPreview,
    }),
    defineViewer({
        id: 'project-timeline',
        extensions: fromKinds('projectTimeline'),
        test: (name) => utils.isProjectTimelineFile(name),
        component: ProjectTimelinePreview,
    }),
    defineViewer({
        id: 'nuke-script',
        extensions: fromKinds('nukeScript'),
        test: (name) => utils.isNukeScriptFile(name),
        component: NukePreview,
    }),
    defineViewer({
        id: 'cdl',
        extensions: fromKinds('colorDecisionList'),
        test: (name) => utils.isColorDecisionListFile(name),
        component: CdlPreview,
    }),
    defineViewer({
        id: 'molecule',
        extensions: fromKinds('molecule'),
        fileNames: fileNamesOfKinds('molecule'),
        test: (name) => utils.isMoleculeFile(name),
        // `.pdb` is also an MSVC program database and a Palm database (binary)
        sniff: { extensions: ['pdb'] },
        component: MoleculePreview,
    }),
    defineViewer({
        id: 'pcap',
        extensions: fromKinds('pcap'),
        test: (name) => utils.isPcapFile(name),
        // `.cap` is also NetMon / Airodump captures: only a pcap or pcapng header is this viewer's
        sniff: { extensions: ['cap'] },
        fromBytes: true,
        component: PcapPreview,
    }),
    defineViewer({
        id: 'sequence',
        extensions: fromKinds('bioSequence'),
        test: (name) => utils.isBioSequenceFile(name),
        // `.gb` is a GenBank file to a biologist and a Game Boy ROM to everyone
        // else: a ROM goes on to the emulator, the overlay's own body for ROMs.
        sniff: { extensions: ['gb'] },
        fromBytes: true,
        component: SequencePreview,
    }),
    defineViewer({
        id: 'kicad',
        extensions: fromKinds('kicad'),
        test: (name) => utils.isKicadFile(name),
        fromBytes: true,
        component: EcadPreview,
        props: (c) => ({ parentIno: c.file?.parent_id }),
    }),
    defineViewer({
        // .sch / .sym / .lib / .net / .brd / .lbr are shared by KiCad, EAGLE,
        // xschem and unrelated formats (a SPICE `.lib`): the head decides, and
        // a file neither EDA viewer takes opens as text. KiCad's and EAGLE's
        // signatures are exact strings, so they are asked before xschem's
        // looser line match. Pre-v6 EAGLE is binary and settled on the bytes.
        id: 'eda-ecad',
        extensions: fromKinds('edaSchematic', 'xschem'),
        test: (name) => utils.isEdaSchematicFile(name) || utils.isXschemFile(name),
        sniff: {},
        fromBytes: true,
        component: EcadPreview,
        props: (c) => ({ parentIno: c.file?.parent_id }),
    }),
    defineViewer({
        id: 'eda-xschem',
        extensions: fromKinds('edaSchematic', 'xschem'),
        test: (name) => utils.isEdaSchematicFile(name) || utils.isXschemFile(name),
        sniff: {},
        fromBytes: true,
        component: XschemPreview,
    }),
    defineViewer({
        id: 'ai-pdf',
        extensions: fromKinds('ai'),
        test: (name) => utils.isAiFile(name),
        component: AiPdfPreview,
    }),
    defineViewer({
        id: 'mhtml',
        extensions: fromKinds('mhtml'),
        test: (name) => utils.isMhtmlFile(name),
        component: MhtmlPreview,
    }),
    defineViewer({
        id: 'msg',
        extensions: fromKinds('msg'),
        test: (name) => utils.isMsgFile(name),
        component: MsgPreview,
    }),
    // before gzip and the binary/JSON rows: `.pb.gz`, `.js.map`, `.cdx.json`, `.pyc` are these viewers' by their longer suffix
    defineViewer({
        id: 'profile',
        extensions: fromKinds('profile'),
        // `perf.data` is a whole name: its suffix `data` is nobody's kind
        fileNames: fileNamesOfKinds('profile'),
        test: (name) => utils.isProfileFile(name),
        component: ProfilePreview,
    }),
    defineViewer({
        id: 'coverage',
        extensions: fromKinds('coverage'),
        test: (name) => utils.isCoverageFile(name),
        // `.info` is a common extension: only a head that starts `TN:` or `SF:` is lcov
        sniff: { extensions: ['info'] },
        component: CoveragePreview,
    }),
    defineViewer({
        id: 'testReport',
        extensions: fromKinds('testReport'),
        test: (name) => utils.isTestReportFile(name),
        // `.tap` is also NC machining data: only a TAP stream is a test report
        sniff: { extensions: ['tap'] },
        component: TestReportPreview,
    }),
    defineViewer({
        id: 'devArtifact',
        extensions: fromKinds('devArtifact'),
        test: (name) => utils.isDevArtifactFile(name),
        // `.evt` is also used by other formats: only the old Windows event log (`LfLe`) is this viewer's
        sniff: { extensions: ['evt'] },
        component: DevArtifactPreview,
    }),
    defineViewer({
        id: 'gzip',
        extensions: fromKinds('gzip'),
        test: (name) => utils.isGzipFile(name),
        component: GzipPreview,
        props: (c) => ({ context: c }),
    }),
    defineViewer({
        id: 'ebook',
        extensions: fromKinds('ebook'),
        test: (name) => utils.isEbookFile(name),
        component: EbookPreview,
    }),
    defineViewer({
        id: 'excalidraw',
        extensions: fromKinds('excalidraw'),
        test: (name) => utils.isExcalidrawFile(name),
        component: ExcalidrawPreview,
    }),
    defineViewer({
        id: 'djvu',
        extensions: fromKinds('djvu'),
        test: (name) => utils.isDjvuFile(name),
        component: DjvuPreview,
    }),
    defineViewer({
        id: 'plist',
        extensions: fromKinds('plist'),
        test: (name) => utils.isPlistFile(name),
        component: PlistPreview,
    }),
    defineViewer({
        id: 'har',
        extensions: fromKinds('har'),
        test: (name) => utils.isHarFile(name),
        component: HarPreview,
    }),
    defineViewer({
        id: 'mpegts',
        extensions: fromKinds('mpegTsVideo'),
        test: (name) => utils.isMpegTsVideoFile(name),
        component: MpegtsPlayer,
    }),
    defineViewer({
        id: 'playlist',
        extensions: fromKinds('playlist'),
        test: (name) => utils.isPlaylistFile(name),
        component: PlaylistPreview,
    }),
    // before geomap: a `.gpx` that starts BCFZ / BCFS is Guitar Pro 6's, an XML one falls through to GPS
    defineViewer({
        id: 'guitar-pro',
        extensions: fromKinds('guitarPro'),
        test: (name) => utils.isGuitarProFile(name),
        sniff: { extensions: ['gpx'] },
        component: GuitarProPreview,
    }),
    defineViewer({
        id: 'geomap',
        extensions: fromKinds('gpx', 'kml', 'kmz', 'geoJson', 'shapefile', 'fit', 'geoExtra', 'geoEarth', 'geoTiles'),
        test: (name) => utils.isGeoMapFile(name) || utils.isGeoTrackExtraFile(name) || utils.isGeoEarthFile(name) || utils.isGeoTilesFile(name),
        fromBytes: true,
        // `.tif` / `.tiff` are an image unless a GeoTIFF's GeoKeys are in the head; `.pbf` / `.mvt` only a vector tile, `.gpkg` / `.pmtiles` only their own header
        sniff: { extensions: ['gml', 'obs', 'nav', 'sim', 'crs', 'apa', 'osm', '000', 'xml', 'mif', 'gpkg', 'pbf', 'mvt', 'pmtiles', 'tif', 'tiff', 'geotiff', 'cog'] },
        component: GeoMapPreview,
    }),
    defineViewer({
        id: 'demgrid',
        extensions: fromKinds('demGrid'),
        test: (name) => utils.isDemGridFile(name),
        // `.dem` is also a game's demo recording: only a USGS ASCII DEM's type A record is this viewer's
        sniff: { extensions: ['asc', 'dem'] },
        component: DemPreview,
    }),
    // after the demgrid row: both sniff `.asc` by its first line (`ncols`, `-----BEGIN PGP`)
    defineViewer({
        id: 'secureData',
        extensions: [...fromKinds('secureData'), 'asc'],
        fileNames: fileNamesOfKinds('secureData'),
        test: (name) => utils.isSecureDataFile(name) || name.toLowerCase().endsWith('.asc'),
        // `.ioc` is also STM32CubeMX's text and `.kdb` anything: only OpenIOC XML and KeePass 1's signature are this viewer's
        sniff: { extensions: ['asc', 'ioc', 'kdb'] },
        component: SecureDataPreview,
    }),
    defineViewer({
        id: 'httpCapture',
        extensions: fromKinds('httpCapture'),
        test: (name) => utils.isHttpCaptureFile(name),
        component: CapturePreview,
    }),
    defineViewer({
        id: 'healthMessage',
        extensions: fromKinds('healthMessage'),
        fileNames: fileNamesOfKinds('healthMessage'),
        test: (name) => utils.isHealthMessageFile(name),
        // `.cda` is also a CD Audio shortcut (RIFF `CDDA`)
        sniff: { extensions: ['cda'] },
        component: MessagePreview,
    }),
    defineViewer({
        id: 'photometric',
        extensions: fromKinds('photometric'),
        test: (name) => utils.isPhotometricFile(name),
        component: PhotometricPreview,
    }),
    defineViewer({
        id: 'url',
        extensions: fromKinds('url'),
        test: (name) => utils.isUrlFile(name),
        component: UrlPreview,
    }),
    defineViewer({
        id: 'x3d',
        extensions: fromKinds('x3d'),
        test: (name) => utils.isX3dFile(name),
        component: X3dPreview,
    }),
    defineViewer({
        id: 'step',
        extensions: fromKinds('cad'),
        test: (name) => utils.isCadFile(name),
        fromBytes: true,
        component: StepPreview,
    }),
    defineViewer({
        id: 'splat',
        extensions: fromKinds('splat'),
        test: (name) => utils.isSplatFile(name),
        component: SplatPreview,
    }),
    // before docMarkup (`.rst`): a file whose head is not ANSYS falls through to it
    defineViewer({
        id: 'cae2d',
        extensions: fromKinds('cae2d'),
        test: (name) => utils.isCae2dFile(name),
        // .rst (reStructuredText) .sfc (SNES ROM) .p21 .dsn (OrCAD): only a file whose head is this format is taken
        sniff: { extensions: [...CAE2D_SHARED_EXTENSIONS] },
        component: Cae2dPreview,
    }),
    // ODB++'s layer file is named `features` and has no extension: a file merely so named is taken only when its head is ODB++ (every file needs the look)
    defineViewer({
        id: 'cae2d-odb',
        extensions: [],
        fileNames: fileNamesOfKinds('cae2d'),
        test: (name) => utils.isCae2dFile(name),
        sniff: {},
        component: Cae2dPreview,
    }),
    defineViewer({
        id: 'docMarkup',
        extensions: fromKinds('docMarkup', 'manSection'),
        test: (name) => utils.isDocMarkupFile(name) || utils.isManSectionFile(name),
        sniff: { extensions: fromKinds('manSection') },
        component: DocMarkupPreview,
    }),
    defineViewer({
        id: 'bibliography',
        extensions: fromKinds('bibliography'),
        test: (name) => utils.isBibliographyFile(name),
        component: BibliographyPreview,
    }),
    defineViewer({
        id: 'jsonCanvas',
        extensions: fromKinds('jsonCanvas'),
        test: (name) => utils.isJsonCanvasFile(name),
        component: JsonCanvasPreview,
    }),
    defineViewer({
        id: 'mindMap',
        extensions: fromKinds('mindMap'),
        test: (name) => utils.isMindMapFile(name),
        // `.mm` is also Objective-C++: only `<map version=...` is FreeMind's
        sniff: { extensions: ['mm'] },
        component: MindMapPreview,
    }),
    defineViewer({
        id: 'xps',
        extensions: fromKinds('xps'),
        test: (name) => utils.isXpsFile(name),
        component: XpsPreview,
    }),
    // before the 3d row: `.3ds` is a Nintendo 3DS cartridge only when `NCSD` stands at 0x100; the sniff refuses 3D Studio files, which go on to 3d
    defineViewer({
        id: 'game-data',
        extensions: fromKinds('gameData'),
        test: (name) => utils.isGameDataFile(name),
        sniff: { extensions: [...GAME_DATA_SNIFF_EXTENSIONS] },
        component: GameDataPreview,
    }),
    defineViewer({
        id: '3d',
        extensions: fromKinds('threeD'),
        test: (name) => utils.is3DFile(name),
        // formats other things use too (`.x`, `.off`, `.smf`, `.msh`) are taken when the head is the 3D format's
        sniff: { extensions: MODEL3D_SHARED_EXTENSIONS.filter((e) => e !== 'amf') },
        component: ThreeDPreview,
        takes: ['view'],
        props: (c) => ({ view: c.openAt?.view, still: c.still }),
    }),
    defineViewer({ id: 'read-alignment', extensions: fromKinds('readAlignment'), test: (name) => utils.isReadAlignmentFile(name), component: ReadAlignmentPreview }),
    defineViewer({ id: 'mass-spec', extensions: fromKinds('massSpec'), test: (name) => utils.isMassSpecFile(name), component: MassSpecPreview }),
    defineViewer({ id: 'nmr-raw', extensions: fromKinds('nmrRaw'), fileNames: fileNamesOfKinds('nmrRaw'), test: (name) => utils.isNmrRawFile(name), component: NmrPreview }),
    defineViewer({
        id: 'plasmid-map',
        extensions: fromKinds('plasmidMap'),
        test: (name) => utils.isPlasmidMapFile(name),
        // `.dna` is also any other DNA-named file: only SnapGene's packet header is this viewer's
        sniff: { extensions: ['dna'] },
        component: PlasmidMapPreview,
    }),
    defineViewer({
        id: 'molecule-sim',
        extensions: fromKinds('moleculeSim'),
        test: (name) => utils.isMoleculeSimFile(name),
        // `.nc` is also G-code and any NetCDF (Amber has Conventions=AMBER), `.xtc` XTrackCAD (text), `.out` any program's output or a binary (Gaussian / ORCA logs only)
        sniff: { extensions: [...SIM_SNIFF_EXTENSIONS] },
        component: MoleculePreview,
    }),
    // after molecule-sim (Amber `.nc` stays there), before gcode / midi / text / ui: the sniff is exclusive, so what it refuses goes on to those rows
    defineViewer({
        id: 'earthSci',
        extensions: fromKinds('earthSci'),
        test: (name) => utils.isEarthSciFile(name),
        // `.nc`/`.cdf` only by the CDF\x01 / \x02 mark (G-code, Amber and NetCDF-4 keep their routes), `.las` only LASF (well-log text keeps its own),
        // `.ptx`/`.pts` only point rows (Pro Tools keeps its own), `.mid` only when it is not MThd, `.tab` only a MapInfo definition, `.qml` only a QGIS style
        sniff: { extensions: ['nc', 'nc4', 'cdf', 'las', 'ptx', 'pts', 'mid', 'tab', 'qml'] },
        component: EarthSciPreview,
    }),
    // D2a-D2d: viewers that read with a bundled library (Lottie's and Vega's `.json` rows follow Netron's)
    defineViewer({ id: 'rive', extensions: fromKinds('rive'), test: (name) => utils.isRiveFile(name), component: RivePreview }),
    defineViewer({ id: 'svga', extensions: fromKinds('svga'), test: (name) => utils.isSvgaFile(name), component: SvgaPreview }),
    defineViewer({
        id: 'data-engine',
        extensions: fromKinds('duckdbDatabase', 'arrowTable', 'accessDatabase'),
        test: (name) => utils.isDuckdbDatabaseFile(name) || utils.isArrowTableFile(name) || utils.isAccessDatabaseFile(name),
        // `.mdb` is also Mono's debug-symbol file: Access's own files start 00 01 00 00 "Standard Jet DB" / "Standard ACE DB".
        // `.ddb` is DuckDB only with `DUCK` at offset 8, `.ipc` Arrow only with `ARROW1` or an IPC stream's head
        sniff: { extensions: ['mdb', 'eap', 'eapx', 'ddb', 'ipc'] },
        component: DataEnginePreview,
        props: fileSize,
    }),
    defineViewer({
        id: 'root',
        extensions: fromKinds('rootFile'),
        test: (name) => utils.isRootFile(name),
        sniff: { extensions: ['root'] },
        component: RootPreview,
    }),
    defineViewer({ id: 'cad3d', extensions: fromKinds('cad3d'), test: (name) => utils.isCad3dFile(name), component: Cad3dPreview }),
    defineViewer({ id: 'typst', extensions: fromKinds('typst'), test: (name) => utils.isTypstFile(name), component: TypstPreview }),
    defineViewer({ id: 'hwp', extensions: fromKinds('hwp'), test: (name) => utils.isHwpFile(name), component: HwpPreview }),
    defineViewer({ id: 'chm', extensions: fromKinds('chm'), test: (name) => utils.isChmFile(name), component: ChmPreview }),
    defineViewer({ id: 'd2', extensions: fromKinds('d2'), test: (name) => utils.isD2File(name), component: D2Preview }),
    defineViewer({ id: 'log-container', extensions: fromKinds('logContainer'), test: (name) => utils.isLogContainerFile(name), component: LogContainerPreview }),
    defineViewer({
        id: 'gcode',
        extensions: fromKinds('gCode'),
        test: (name) => utils.isGCodeFile(name),
        // `.nc` is also NetCDF
        sniff: { extensions: ['nc'] },
        component: GCodeViewer,
    }),
    defineViewer({
        id: 'midi',
        extensions: fromKinds('midi'),
        test: (name) => utils.isMidiFile(name),
        fromBytes: true,
        component: MidiDAWPlayer,
    }),
    defineViewer({
        id: 'musicxml',
        extensions: fromKinds('musicXml'),
        test: (name) => utils.isMusicXmlFile(name),
        // `.xml` is also pom.xml and every config file. Those used to land here,
        // fail to render as a score, and leave a CODE tab that could not save
        // (PA-190). `.musicxml` / `.mxl` are scores whatever their head.
        sniff: { extensions: ['xml'] },
        fromBytes: true,
        component: MusicXmlViewer,
        props: saving,
    }),
    defineViewer({
        // A score in ABC notation, drawn by the server's reader of YuE2's
        // dialect (yue2-music-backends-2026-10-29.md §6). `.abc` is also
        // Alembic, a binary 3D scene: that one opens as binary.
        id: 'abc-score',
        extensions: fromKinds('abcScore'),
        test: (name) => utils.isAbcScoreFile(name),
        sniff: {},
        fromBytes: true,
        component: AbcScoreViewer,
        props: saving,
    }),
    defineViewer({
        id: 'dcc',
        extensions: fromKinds('dcc'),
        test: (name) => utils.isDccFile(name),
        // `.abc` is also a score in ABC notation (Alembic starts `Ogawa`; the abc-score row above sniffs the other way); `.ma` `.mb` `.hip` `.sbs` are used for other things too
        sniff: { extensions: [...DCC_SHARED_EXTENSIONS] },
        component: DccPreview,
    }),
    defineViewer({
        id: 'audio-analysis',
        extensions: [...fromKinds('browserPlayableAudio'), 'webm'],
        // A `.webm` the metadata says is sound alone, without reading its head.
        test: (name, meta) => utils.isBrowserPlayableAudio(name) || utils.isWebmAudioOnly(name, meta),
        component: AudioAnalysisPlayer,
        takes: ['seconds'],
        props: (c) => ({ startSeconds: c.openAt?.seconds, handoff: c.openAt?.handoff }),
    }),
    defineViewer({
        id: 'audio-analysis-webm',
        extensions: ['webm'],
        // Any other `.webm` of sound alone, by its head (webm-audio-only-2026-12-15.md): the metadata
        // that lists its streams is only there once the file is indexed, and a chat's file has none.
        // One the metadata says has a picture is not looked at; one the head does not show is a video.
        test: (name, meta) => name.toLowerCase().endsWith('.webm') && !utils.webmHasVideoStream(meta),
        sniff: {},
        component: AudioAnalysisPlayer,
        takes: ['seconds'],
        props: (c) => ({ startSeconds: c.openAt?.seconds, handoff: c.openAt?.handoff }),
    }),
    defineViewer({
        id: 'sqlite',
        extensions: fromKinds('sqlite'),
        test: (name) => utils.isSqliteFile(name),
        component: DatabasePreview,
        needsServer: true,
    }),
    defineViewer({
        id: 'anki',
        extensions: fromKinds('anki'),
        test: (name) => utils.isAnkiFile(name),
        component: AnkiPreview,
        needsServer: true,
    }),
    defineViewer({
        id: 'mail-archive',
        extensions: fromKinds('mailArchive'),
        test: (name) => utils.isMailArchiveFile(name),
        component: MailArchivePreview,
        needsServer: true,
    }),
    defineViewer({
        // A folder (`x.zarr`), which the explorer opens here instead of going into it.
        id: 'zarr',
        extensions: fromKinds('zarr'),
        test: (name) => utils.isZarrFolderName(name),
        component: ZarrPreview,
        props: folderViewerProps,
        needsServer: true,
        folderOnly: true,
    }),
    // The folders below are read as one file by their name (`folderFormats.ts`); `folderOnly` leaves a file of the same name (`x.d`, `x.gdb`) to the rows after.
    defineViewer({
        // A UFO font folder (`x.ufo`): the glyphs of its default layer.
        id: 'ufo',
        extensions: fromKinds('ufo'),
        test: (name) => utils.isUfoFolderName(name),
        component: GlyphFontPreview,
        props: folderViewerProps,
        needsServer: true,
        folderOnly: true,
    }),
    defineViewer({
        // An EGI / Philips MFF recording folder (`x.mff`), in the biosignal viewer.
        id: 'mff',
        extensions: fromKinds('mff'),
        test: (name) => utils.isMffFolderName(name),
        component: EdfPreview,
        props: folderExitProps,
        needsServer: true,
        folderOnly: true,
    }),
    defineViewer({
        // Folders that are a container to a program: sparse bundle, unified log archive, dSYM.
        id: 'folder-doc',
        extensions: fromKinds('dsym', 'sparsebundle', 'logarchive'),
        test: (name) => utils.isFolderDocName(name),
        component: FolderDocPreview,
        props: folderViewerProps,
        needsServer: true,
        folderOnly: true,
    }),
    defineViewer({
        // A DaVinci Resolve project archive folder (`x.dra`): the `.drp` inside, described as a `.drp` file is.
        id: 'resolve-archive',
        extensions: fromKinds('dra'),
        test: (name) => utils.isDraFolderName(name),
        component: ResolveArchivePreview,
        props: folderViewerProps,
        needsServer: true,
        folderOnly: true,
    }),
    defineViewer({
        // The `.foam` marker of an OpenFOAM case: the case folder around it is read.
        id: 'openfoam',
        extensions: fromKinds('openFoam'),
        test: (name) => utils.isOpenFoamFile(name),
        component: OpenFoamPreview,
        props: siblingViewerProps,
        needsServer: true,
    }),
    defineViewer({
        // An Esri File Geodatabase folder (`x.gdb`): layers on the map, rows, fields.
        id: 'file-gdb',
        extensions: fromKinds('fileGdb'),
        test: (name) => utils.isFileGdbName(name),
        component: GdbPreview,
        props: folderViewerProps,
        needsServer: true,
        folderOnly: true,
    }),
    defineViewer({
        // A LevelDB / RocksDB folder and an Agilent MassHunter `.d` folder: a summary and tables.
        id: 'folder-data',
        extensions: fromKinds('kvStore', 'agilentRun'),
        test: (name) => utils.isFolderDataName(name),
        component: FolderDataPreview,
        props: folderViewerProps,
        needsServer: true,
        folderOnly: true,
    }),
    defineViewer({
        // A MIRAX `.mrxs` (the folder of the same name beside it) and a Hamamatsu `.vms` (the JPEGs named in it), in the microscopy viewer.
        id: 'slide-folder',
        extensions: fromKinds('slideFolder'),
        test: (name) => utils.isSlideFolderFile(name),
        component: SlideFolderPreview,
        props: siblingViewerProps,
        needsServer: true,
    }),
    defineViewer({
        id: 'netron',
        extensions: fromKinds('model'),
        fileNames: fileNamesOfKinds('model'),
        test: (name) => utils.isModelFile(name),
        // `.meta` is a TensorFlow MetaGraph (binary protobuf, or its text form)
        // and also the YAML sidecar Unity writes next to every asset, which
        // Netron cannot read (PA-270): YAML goes on to the text editor and its
        // Unity view.
        sniff: { extensions: ['meta'] },
        component: NetronPreview,
        props: fileSize,
    }),
    // `.json` is Lottie's or Vega's only by the head (the sniffs are exclusive: `v` + `fr` against a vega.github.io `$schema`); after netron and dcc, which own
    // the names they declare (`safetensors.index.json`, `model3.json`), so a scan in registry order and the index agree. `.vl.json` / `.vg.json` are Vega's unseen.
    defineViewer({
        id: 'lottie',
        extensions: [...fromKinds('lottie'), 'json'],
        test: (name) => utils.isLottieFile(name) || (name.toLowerCase().endsWith('.json') && !utils.isVegaSpecFile(name)),
        sniff: { extensions: ['json'] },
        component: LottiePreview,
    }),
    defineViewer({
        id: 'vega',
        extensions: [...fromKinds('vegaSpec'), 'json'],
        test: (name) => utils.isVegaSpecFile(name) || name.toLowerCase().endsWith('.json'),
        // `.vl.json` / `.vg.json` name the format themselves (taken unseen); a plain `.json` only with a vega.github.io `$schema`
        sniff: { extensions: ['json'] },
        component: VegaPreview,
    }),
    // W3b: small formats (their extensions are taken by name, `.sc` by its head)
    defineViewer({ id: 'script', extensions: fromKinds('script'), test: (name) => utils.isScriptFile(name), component: ScriptPreview }),
    defineViewer({ id: 'twine', extensions: fromKinds('twine'), test: (name) => utils.isTwineFile(name), component: TwinePreview }),
    defineViewer({ id: 'ledger', extensions: fromKinds('ledger'), test: (name) => utils.isLedgerFile(name), component: LedgerPreview }),
    defineViewer({ id: 'idl', extensions: fromKinds('idl'), test: (name) => utils.isIdlFile(name), component: IdlPreview }),
    defineViewer({ id: 'protoWire', extensions: fromKinds('protoWire'), test: (name) => utils.isProtoWireFile(name), component: ProtoWirePreview, props: fileSize }),
    defineViewer({ id: 'minecraftPack', extensions: fromKinds('minecraftPack'), test: (name) => utils.isMinecraftPackFile(name), component: MinecraftPackPreview }),
    defineViewer({
        id: 'scSheet',
        extensions: fromKinds('scSheet'),
        test: (name) => utils.isScSheetFile(name),
        // `.sc` is also a Scala worksheet and a SuperCollider file: taken when the head is sc's commands (`let A0 = ...`, `format A 12 2 0`, the generator comment)
        sniff: { extensions: ['sc'] },
        component: ScSheetPreview,
    }),
    defineViewer({ id: 'seamly', extensions: fromKinds('seamly'), test: (name) => utils.isSeamlyFile(name), component: SeamlyPreview }),
    defineViewer({ id: 'jbig2', extensions: fromKinds('jbig2'), test: (name) => utils.isJbig2File(name), component: Jbig2Preview }),
    defineViewer({
        id: 'scratch',
        extensions: fromKinds('scratch'),
        test: (name) => utils.isScratchFile(name),
        component: ScratchPreview,
        props: saving,
    }),
    defineViewer({
        id: 'ipynb',
        extensions: fromKinds('ipynb'),
        test: (name) => utils.isIpynbFile(name),
        component: IpynbPreview,
    }),
    defineViewer({
        id: 'dicom',
        extensions: fromKinds('dicom'),
        test: (name) => utils.isDicomFile(name),
        component: DicomPreview,
        // The slice to open at, counted from 1 as a document's pages are (the chat's `view_file`;
        // chat-view-file-as-image-remaining-2026-12-01.md R1).
        takes: ['page'],
        props: (c) => ({ slice: c.openAt?.page }),
    }),
    // CeVIO's talk, before the song below: a `.ccs` is either, and the head
    // tells (a talk unit and no singing one). `.ccst` is always a talk track.
    defineViewer({
        id: 'cevioTalk',
        extensions: fromKinds('cevioTalk'),
        test: (name) => utils.isCevioTalkFile(name),
        sniff: { extensions: ['ccs'] },
        component: VoiceProjectPreview,
    }),
    defineViewer({
        id: 'vocaloid',
        extensions: fromKinds('vocaloid'),
        test: (name) => utils.isVocaloidFile(name),
        component: VocaloidPreview,
    }),
    defineViewer({
        id: 'voiceProject',
        extensions: fromKinds('voiceProject'),
        test: (name) => utils.isVoiceProjectFile(name),
        component: VoiceProjectPreview,
    }),
    defineViewer({
        id: 'pdf',
        extensions: fromKinds('pdf'),
        test: (name) => utils.isPdfFile(name),
        component: PdfPreview,
        takes: ['page'],
        props: (c) => ({ page: c.openAt?.page }),
    }),
    defineViewer({
        id: 'office',
        extensions: fromKinds('office'),
        test: (name) => utils.isOfficeFile(name),
        component: DocumentPreview,
        needsServer: true,
        // Collabora saves through WOPI itself, and when its frame closes it
        // saves what is left: the preview offers no save of its own. A file of
        // a conversation is read through its own WOPI (`detachedOffice`).
        props: (c) => ({ readOnly: c.readOnly, wopiFrom: c.detachedOffice }),
    }),
    defineViewer({
        id: 'drawio',
        extensions: fromKinds('drawio'),
        test: (name) => utils.isDrawioFile(name),
        component: DrawioPreview,
        // The editor sends each edit as an autosave, which the viewer writes
        // at once: the preview offers no save of its own.
        props: (c) => ({ readOnly: c.readOnly }),
    }),
    defineViewer({
        id: 'mmd',
        extensions: fromKinds('pmx'),
        test: (name) => utils.isPmxFile(name),
        component: MMDPreview,
    }),
    defineViewer({
        id: 'font',
        extensions: fromKinds('font'),
        test: (name) => utils.isFontFile(name),
        component: FontPreview,
    }),
    // Before the emulator: an `.iso` or `.img` that holds an ISO 9660 volume is listed (the page can still start it); the others go on to the rows after.
    defineViewer({
        id: 'archive-listing',
        extensions: fromKinds('sniffedArchive'),
        test: (name) => utils.isSniffedArchiveFile(name),
        sniff: { extensions: [...ARCHIVE_SNIFF_EXTENSIONS] },
        component: ArchiveListingPreview,
        props: fileSize,
        needsServer: true,
    }),
    defineViewer({
        id: 'v86',
        extensions: fromKinds('virtualDisk'),
        test: (name) => utils.isVirtualDiskFile(name),
        component: V86Preview,
        props: fileSize,
    })
];

/** Index, built once: a key (an extension, or a whole name) → the viewers declaring it, in registry order. */
const indexViewers = (keysOf: (viewer: ViewerDefinition) => readonly string[]) => {
    const index = new Map<string, ViewerDefinition[]>();
    for (const viewer of VIEWER_REGISTRY) {
        for (const key of new Set(keysOf(viewer))) index.set(key, [...(index.get(key) ?? []), viewer]);
    }
    return index as ReadonlyMap<string, readonly ViewerDefinition[]>;
};

const VIEWERS_BY_NAME = indexViewers((viewer) => viewer.fileNames ?? []);
const VIEWERS_BY_SUFFIX = indexViewers((viewer) => viewer.extensions);

/**
 * The viewers that claim this file, in the order they are asked
 * (architecture-review-viewer-extensions-2026-10-18.md): those that declare
 * its whole name, then those that declare its suffixes, longest first
 * (`brain.nii.gz`: `nii.gz`, then `gz`), each group in registry order, and
 * only those whose `test` passes. The index used to key on the last
 * extension alone, so `.nii.gz` had to be declared as `gz` by the NIfTI
 * viewer (and excluded by gzip's test), and Netron declared every `.json`,
 * `.bin` and `.data` for a handful of names.
 */
export const viewerCandidates = (
    filename: string,
    richMetadata?: RichMetadata | null,
    isFolder = false,
): ViewerDefinition[] => {
    const groups = [
        VIEWERS_BY_NAME.get(basenameOf(filename)),
        ...suffixesOf(filename).map((suffix) => VIEWERS_BY_SUFFIX.get(suffix)),
    ];
    const candidates: ViewerDefinition[] = [];
    for (const viewer of groups.flatMap((viewers) => viewers ?? [])) {
        if (viewer.folderOnly && !isFolder) continue;
        if (!candidates.includes(viewer) && viewer.test(filename, richMetadata)) candidates.push(viewer);
    }
    return candidates;
};

/** Whether `viewer` has to see the head before it takes `filename`. */
const sniffsHead = (viewer: ViewerDefinition, filename: string): boolean => {
    const only = viewer.sniff?.extensions;
    return Boolean(viewer.sniff) && (!only || suffixesOf(filename).some((suffix) => only.includes(suffix)));
};

export type ViewerChoice =
    | { kind: 'viewer'; viewer: ViewerDefinition }
    /** A candidate has to see the head first. */
    | { kind: 'needs-head' }
    /** No viewer: the built-in bodies (text, hex, an archive's listing, the emulator). */
    | { kind: 'none' };

/**
 * The viewer for this file (architecture-review-viewer-sniff-2026-10-18.md):
 * the first candidate that takes it without looking, or whose sniff passes on
 * `head`. `head` is null until the overlay has read it, and a candidate that
 * has to look then answers `needs-head`, as it does until the sniffs are read
 * (`loadSniffTests`). Two components used to decide this
 * for their extensions by downloading the whole file (the `.gb` and the
 * `.sch`/`.lib` dispatchers), and the overlay read the text for a third rule
 * (`acceptsText`).
 */
export const chooseViewer = (
    filename: string,
    richMetadata: RichMetadata | null | undefined,
    head: Uint8Array | null,
    { bytesOnly = false, served = [], isFolder = false }: { bytesOnly?: boolean; served?: readonly string[]; isFolder?: boolean } = {},
): ViewerChoice => {
    for (const viewer of viewerCandidates(filename, richMetadata, isFolder)) {
        // A file with only its bytes (`needsServer`) goes on to the next candidate, then to text or hex,
        // unless its owner serves it to that viewer (`served`: a conversation's file to Collabora).
        if (bytesOnly && viewer.needsServer && !served.includes(viewer.id)) continue;
        if (!sniffsHead(viewer, filename)) return { kind: 'viewer', viewer };
        const tests = sniffTests();
        if (!head || !tests) return { kind: 'needs-head' };
        if (tests[viewer.id](head, filename)) return { kind: 'viewer', viewer };
    }
    return { kind: 'none' };
};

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
        for (const extension of viewer.extensions) all.add(extension);
    }
    return [...all].sort();
};
