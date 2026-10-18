import React from 'react';
import * as utils from '../../../utils/fileUtils';
import {
    FILE_KIND_EXTENSIONS, FILE_NAME_KINDS, basenameOf, extensionOf, suffixesOf, type FileKind,
} from '../../../utils/fileExtensions';
import type { RichMetadata } from '../richMetadata';
import type { PreviewViewerContext } from '../Preview/previewTypes';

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
     * For a viewer whose extension also names plain text files: given the text
     * the overlay has read (its head, up to the preview cap), whether this file
     * really is its format. `false` hands the file on to the text editor. Only
     * asked when the overlay reads the file as text at all (PA-190).
     */
    acceptsText?: (text: string, filename: string) => boolean;
}

/** A registry row, as the preview uses it (`defineViewer` makes them). */
export interface ViewerDefinition extends ViewerMatch {
    component: React.ComponentType<Record<string, unknown>>;
    /** The viewer's own props, beyond `ViewerFileProps`, from what the preview knows. */
    props: (context: PreviewViewerContext) => object;
}

/** The props of a lazy viewer component. */
type LazyProps<L> = L extends { readonly _result: React.JSXElementConstructor<infer P> } ? P : never;
/** Its props beyond the ones every viewer gets. */
type OwnProps<L> = Omit<LazyProps<L>, keyof ViewerFileProps>;
/** `props` is required when the component has a required prop of its own. */
type RowProps<L> = object extends OwnProps<L>
    ? { props?: (context: PreviewViewerContext) => OwnProps<L> }
    : { props: (context: PreviewViewerContext) => OwnProps<L> };
type SharedKeys<L> = Extract<keyof LazyProps<L>, keyof ViewerFileProps>;
/** The component takes the common props it names as the preview gives them. */
type TakesFileProps<L> = Pick<ViewerFileProps, SharedKeys<L>> extends Pick<LazyProps<L>, SharedKeys<L>>
    ? unknown
    : { component: never };

/**
 * A registry row, typed by its component (architecture-review-viewer-registry-2026-10-18.md):
 * `props` returns exactly the props the component takes beyond
 * `ViewerFileProps`, so renaming a viewer's prop fails to compile here
 * rather than rendering it with `undefined`. The contract used to be
 * `React.FC<any>` and `(common: any) => any`, and 65 of 66 rows wrote out
 * the same `fileUuid: c.actualFileUuid`.
 */
export const defineViewer = <L extends { readonly _result: unknown }>(
    row: ViewerMatch & { component: L } & RowProps<L> & TakesFileProps<L>,
): ViewerDefinition => ({
    id: row.id,
    extensions: row.extensions,
    fileNames: row.fileNames,
    test: row.test,
    acceptsText: row.acceptsText,
    component: row.component as unknown as React.ComponentType<Record<string, unknown>>,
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
/** A viewer that edits and saves the file: read-only through a share link. */
const saving = (c: PreviewViewerContext) => ({
    readOnly: c.isShareMode,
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
const DatabasePreview = React.lazy(() => import('./Code/DatabasePreview'));
const ThreeDPreview = React.lazy(() => import('./Specialized/ThreeDPreview'));
const GCodeViewer = React.lazy(() => import('./Specialized/GCodeViewer'));
const PsdPreview = React.lazy(() => import('./Image/PsdPreview'));
const MidiDAWPlayer = React.lazy(() => import('./Audio/MidiDAWPlayer'));
const AudioAnalysisPlayer = React.lazy(() => import('./Audio/AudioAnalysisPlayer'));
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
        id: 'dds',
        extensions: fromKinds('dds'),
        test: (name) => utils.isDdsFile(name),
        component: DdsPreview,
    }),
    defineViewer({
        id: 'tga',
        extensions: fromKinds('tga'),
        test: (name) => utils.isTgaFile(name),
        component: TgaPreview,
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
    }),
    defineViewer({
        id: 'embedded-image',
        extensions: fromKinds('embeddedPreview'),
        test: (name) => utils.isEmbeddedPreviewFile(name),
        component: EmbeddedImagePreview,
    }),
    defineViewer({
        id: 'swf',
        extensions: fromKinds('swf'),
        test: (name) => utils.isSwfFile(name),
        component: SwfPreview,
    }),
    defineViewer({
        id: 'tracker',
        extensions: fromKinds('trackerAudio'),
        test: (name) => utils.isTrackerAudioFile(name),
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
        extensions: fromKinds('certificate'),
        test: (name) => utils.isCertificateFile(name),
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
        component: VoxPreview,
    }),
    defineViewer({
        id: 'dxf',
        extensions: fromKinds('dxf'),
        test: (name) => utils.isDxfFile(name),
        component: DxfPreview,
    }),
    defineViewer({
        id: 'vensim',
        extensions: fromKinds('vensimModel'),
        test: (name) => utils.isVensimModelFile(name),
        component: VensimPreview,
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
        component: VcdPreview,
    }),
    defineViewer({
        id: 'fits',
        extensions: fromKinds('fits'),
        test: (name) => utils.isFitsFile(name),
        component: FitsPreview,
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
        id: 'edf',
        extensions: fromKinds('edf'),
        test: (name) => utils.isEdfFile(name),
        component: EdfPreview,
    }),
    defineViewer({
        id: 'molecule',
        extensions: fromKinds('molecule'),
        test: (name) => utils.isMoleculeFile(name),
        component: MoleculePreview,
    }),
    defineViewer({
        id: 'pcap',
        extensions: fromKinds('pcap'),
        test: (name) => utils.isPcapFile(name),
        component: PcapPreview,
    }),
    defineViewer({
        // `.gb` is also a Game Boy ROM: gb-dispatch below looks at the bytes
        // and hands GenBank text back to this viewer.
        id: 'sequence',
        extensions: fromKinds('bioSequence').filter((extension) => extension !== 'gb'),
        test: (name) => utils.isBioSequenceFile(name) && extensionOf(name) !== 'gb',
        component: SequencePreview,
    }),
    defineViewer({
        id: 'gb-dispatch',
        extensions: ['gb'],
        test: (name) => extensionOf(name) === 'gb',
        component: GbDispatchPreview,
    }),
    defineViewer({
        id: 'kicad',
        extensions: fromKinds('kicad'),
        test: (name) => utils.isKicadFile(name),
        component: EcadPreview,
        props: (c) => ({ parentIno: c.file?.parent_id }),
    }),
    defineViewer({
        // .sch / .sym / .lib / .net / .brd / .lbr are shared by xschem, KiCad,
        // EAGLE and others: the dispatcher reads the file and picks the viewer
        // from its content, falling back to plain text.
        id: 'eda-schematic',
        extensions: fromKinds('edaSchematic', 'xschem'),
        test: (name) => utils.isEdaSchematicFile(name) || utils.isXschemFile(name),
        component: EdaSchematicPreview,
        props: (c) => ({ parentIno: c.file?.parent_id }),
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
    defineViewer({
        id: 'gzip',
        extensions: fromKinds('gzip'),
        test: (name) => utils.isGzipFile(name),
        component: GzipPreview,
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
    defineViewer({
        id: 'geomap',
        extensions: fromKinds('gpx', 'kml', 'kmz', 'geoJson', 'shapefile', 'fit'),
        test: (name) => utils.isGeoMapFile(name),
        component: GeoMapPreview,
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
        component: StepPreview,
    }),
    defineViewer({
        id: '3d',
        extensions: fromKinds('threeD'),
        test: (name) => utils.is3DFile(name),
        component: ThreeDPreview,
    }),
    defineViewer({
        id: 'gcode',
        extensions: fromKinds('gCode'),
        test: (name) => utils.isGCodeFile(name),
        component: GCodeViewer,
    }),
    defineViewer({
        id: 'midi',
        extensions: fromKinds('midi'),
        test: (name) => utils.isMidiFile(name),
        component: MidiDAWPlayer,
    }),
    defineViewer({
        id: 'musicxml',
        extensions: fromKinds('musicXml'),
        test: (name) => utils.isMusicXmlFile(name),
        // `.xml` is also pom.xml and every config file. Those used to land here,
        // fail to render as a score, and leave a CODE tab that could not save
        // (PA-190). `.musicxml` / `.mxl` are not read as text, so they always come.
        acceptsText: (text) => /<score-(partwise|timewise)\b/.test(text.slice(0, 64 * 1024)),
        component: MusicXmlViewer,
        props: saving,
    }),
    defineViewer({
        id: 'audio-analysis',
        extensions: [...fromKinds('browserPlayableAudio'), 'webm'],
        test: (name, meta) => utils.isBrowserPlayableAudio(name) || utils.isWebmAudioOnly(name, meta),
        component: AudioAnalysisPlayer,
    }),
    defineViewer({
        id: 'sqlite',
        extensions: fromKinds('sqlite'),
        test: (name) => utils.isSqliteFile(name),
        component: DatabasePreview,
    }),
    defineViewer({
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
        props: fileSize,
    }),
    defineViewer({
        id: 'netron',
        extensions: fromKinds('model'),
        fileNames: fileNamesOfKinds('model'),
        test: (name) => utils.isModelFile(name),
        component: NetronPreview,
        props: fileSize,
    }),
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
    }),
    defineViewer({
        id: 'vocaloid',
        extensions: fromKinds('vocaloid'),
        test: (name) => utils.isVocaloidFile(name),
        component: VocaloidPreview,
    }),
    defineViewer({
        id: 'pdf',
        extensions: fromKinds('pdf'),
        test: (name) => utils.isPdfFile(name),
        component: PdfPreview,
    }),
    defineViewer({
        id: 'office',
        extensions: fromKinds('office'),
        test: (name) => utils.isOfficeFile(name),
        component: DocumentPreview,
        // Collabora saves through WOPI itself, and when its frame closes it
        // saves what is left: the preview offers no save of its own.
        props: (c) => ({ readOnly: c.isShareMode }),
    }),
    defineViewer({
        id: 'drawio',
        extensions: fromKinds('drawio'),
        test: (name) => utils.isDrawioFile(name),
        component: DrawioPreview,
        // The editor sends each edit as an autosave, which the viewer writes
        // at once: the preview offers no save of its own.
        props: (c) => ({ readOnly: c.isShareMode }),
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
 * The viewer that handles this file, or null to fall back to the built-ins
 * (architecture-review-viewer-extensions-2026-10-18.md). The viewers that
 * declare the file's whole name are asked first, then those that declare its
 * suffixes, longest first (`brain.nii.gz`: `nii.gz`, then `gz`), each group
 * in registry order; the first whose `test` passes takes it. The index used
 * to key on the last extension alone, so `.nii.gz` had to be declared as
 * `gz` by the NIfTI viewer (and excluded by gzip's test), and Netron
 * declared every `.json`, `.bin` and `.data` for a handful of names.
 */
export const findViewer = (
    filename: string,
    richMetadata?: RichMetadata | null
): ViewerDefinition | null => {
    const groups = [
        VIEWERS_BY_NAME.get(basenameOf(filename)),
        ...suffixesOf(filename).map((suffix) => VIEWERS_BY_SUFFIX.get(suffix)),
    ];
    for (const viewers of groups) {
        const viewer = viewers?.find((candidate) => candidate.test(filename, richMetadata));
        if (viewer) return viewer;
    }
    return null;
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
