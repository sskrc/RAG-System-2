import { utaformatixInputFormat } from './utaformatixFormats';
import { SERVER_THUMBNAIL_EXTENSIONS, extensionOf, hasAnyKind, hasKind } from './fileExtensions';

export const isTextFile = (name: string) => hasKind(name, 'text');

export const isEpsFile = (name: string) => hasKind(name, 'eps');

export const isTorrentFile = (name: string) => hasKind(name, 'torrent');

export const isEpubFile = (name: string) => hasKind(name, 'epub');

const isGpxFile = (name: string) => hasKind(name, 'gpx');

const isKmlFile = (name: string) => hasKind(name, 'kml');

const isKmzFile = (name: string) => hasKind(name, 'kmz');

const isGeoJsonFile = (name: string) => hasKind(name, 'geoJson');

const isShapefile = (name: string) => hasKind(name, 'shapefile');

const isFitFile = (name: string) => hasKind(name, 'fit');

export const isGeoMapFile = (name: string) => {
    if (!name) return false;
    return isGpxFile(name) || isKmlFile(name) || isKmzFile(name)
        || isGeoJsonFile(name) || isShapefile(name) || isFitFile(name);
};

export const isImageFile = (name: string) => hasKind(name, 'image');

export const isExifRotatableImage = (name: string) => hasKind(name, 'exifRotatableImage');

export const isXbmFile = (name: string) => hasKind(name, 'xbm');

export const isXpmFile = (name: string) => hasKind(name, 'xpm');


export const isTgaFile = (name: string) => hasKind(name, 'tga');


export const isAniFile = (name: string) => hasKind(name, 'ani');

export const isBrowserViewableImage = (name: string) => hasKind(name, 'browserViewableImage');

export const isAudioFile = (name: string) => hasKind(name, 'audio');

export const isBrowserPlayableAudio = (name: string) => hasKind(name, 'browserPlayableAudio');

export const isVideoFile = (name: string) => hasKind(name, 'video');

type WebmAudioMetadata = {
    streams?: Array<{
        codec_type?: string | null;
    } | null> | null;
};

export const isWebmAudioOnly = (name: string, metadata?: WebmAudioMetadata | null) => {
    if (!name || !name.toLowerCase().endsWith('.webm')) return false;
    if (!metadata || !metadata.streams) return false;
    return !metadata.streams.some((s) => s?.codec_type === 'video');
};

/** Whether the metadata (once the file is indexed) lists a picture among a WebM's streams. */
export const webmHasVideoStream = (metadata?: WebmAudioMetadata | null) =>
    Boolean(metadata?.streams?.some((s) => s?.codec_type === 'video'));

export const isMidiFile = (name: string) => hasKind(name, 'midi');

export const isMusicXmlFile = (name: string) => hasKind(name, 'musicXml');

export const isAbcScoreFile = (name: string) => hasKind(name, 'abcScore');

export const isUtaformatixSupported = (name: string) => utaformatixInputFormat(name) !== null;

export const isVocaloidFile = (name: string) => hasKind(name, 'vocaloid');

export const isVoiceProjectFile = (name: string) => hasKind(name, 'voiceProject');

export const isCevioTalkFile = (name: string) => hasKind(name, 'cevioTalk');

export const formatSize = (bytes: number) => {
    if (bytes === 0 || !bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

export const formatMediaTime = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
};

// emulator.html starts only the cores public/emulator-params.js lists
// (security-review-2026-10-06.md SR-1); emulatorParams.test.ts holds every
// value here to that list.
export const ROM_SYSTEMS: Readonly<Record<string, string>> = {
    'nes': 'fceumm',
    'sfc': 'snes9x',
    'smc': 'snes9x',
    'gb': 'gambatte',
    'gbc': 'gambatte',
    'gba': 'mgba',
    'z64': 'mupen64plus_next',
    'n64': 'mupen64plus_next',
    'gen': 'genesis_plus_gx',
    'smd': 'genesis_plus_gx',
    'sms': 'smsplus',
    'gg': 'smsplus',
    'wsc': 'mednafen_wswan',
    'ws': 'mednafen_wswan',
    'ngp': 'mednafen_ngp',
    'ngpc': 'mednafen_ngp',
    'pbp': 'pcsx_rearmed',
};

export const isRomFile = (name: string) => {
    if (!name) return false;
    const ext = extensionOf(name);
    if (ext === 'bin') return false; // Explicitly ignore .bin
    return !!ROM_SYSTEMS[ext];
};

export const getRomSystem = (name: string) => {
    if (!name) return null;
    const ext = extensionOf(name);
    return ROM_SYSTEMS[ext] || null;
};

export const isPotentiallyRom = (name: string) => hasKind(name, 'potentiallyRom');

export const isArchiveFile = (name: string) => hasKind(name, 'archive');

export const isPsdFile = (name: string) => hasKind(name, 'psd');

export const isXcfFile = (name: string) => hasKind(name, 'xcf');

export const is3DFile = (name: string) => hasKind(name, 'threeD');

export const isPhotometricFile = (name: string) => hasKind(name, 'photometric');

export const isSecureDataFile = (name: string) => hasKind(name, 'secureData');

export const isHttpCaptureFile = (name: string) => hasKind(name, 'httpCapture');

export const isHealthMessageFile = (name: string) => hasKind(name, 'healthMessage');

export const isIpynbFile = (name: string) => hasKind(name, 'ipynb');

export const isUrlFile = (name: string) => hasKind(name, 'url');

/**
 * What "Publish to Web" is offered for: what the published page renders. A
 * page serves the file's bytes with the type its name gives, so a `.tsx` went
 * out as application/octet-stream - a download, not a page (PA-320).
 */
export const isWebPublishable = (file: { name: string, kind?: string }) => {
    if (!file?.name) return false;
    if (file.kind === 'Directory') return true;
    const ext = extensionOf(file.name);
    return ['html', 'htm'].includes(ext);
};

export const isX3dFile = (name: string) => hasKind(name, 'x3d');

export const isGCodeFile = (name: string) => hasKind(name, 'gCode');

export const isSqliteFile = (name: string) => hasKind(name, 'sqlite');

export const isAnkiFile = (name: string) => hasKind(name, 'anki');
export const isSniffedArchiveFile = (name: string) => hasKind(name, 'sniffedArchive');
export const isMailArchiveFile = (name: string) => hasKind(name, 'mailArchive');

/** A folder that is a Zarr store (`x.zarr`), by its name. */
export const isZarrFolderName = (name: string) => hasKind(name, 'zarr');
export const isUfoFolderName = (name: string) => hasKind(name, 'ufo');
export const isMffFolderName = (name: string) => hasKind(name, 'mff');
export const isFolderDocName = (name: string) => hasAnyKind(name, ['dsym', 'sparsebundle', 'logarchive']);
export const isDraFolderName = (name: string) => hasKind(name, 'dra');
export const isOpenFoamFile = (name: string) => hasKind(name, 'openFoam');
export const isFileGdbName = (name: string) => hasKind(name, 'fileGdb');
export const isFolderDataName = (name: string) => hasAnyKind(name, ['kvStore', 'agilentRun']);
export const isSlideFolderFile = (name: string) => hasKind(name, 'slideFolder');

export const isVirtualDiskFile = (name: string) => hasKind(name, 'virtualDisk');

export const isExecutableIconFile = (name: string) => hasKind(name, 'executableIcon');
/** Whether the server makes a thumbnail for this name (SERVER_THUMBNAIL_EXTENSIONS). */
export const hasServerThumbnail = (name: string) => SERVER_THUMBNAIL_EXTENSIONS.has(extensionOf(name));

export const isBinaryFile = (name: string) => hasKind(name, 'binary');

export const isModelFile = (name: string) => hasKind(name, 'model');

export const isDicomFile = (name: string) => hasKind(name, 'dicom');

export const isNetpbmFile = (name: string) => hasKind(name, 'netpbm');

export const isUnityFile = (name: string) => hasKind(name, 'unity');

export const isShaderFile = (name: string) => hasKind(name, 'shader');

export const isDrawioFile = (name: string) => hasKind(name, 'drawio');

export const isFontFile = (name: string) => hasKind(name, 'font');

export const isVectorFile = (name: string) => hasKind(name, 'vector');

export const isVolumeFile = (name: string) => hasKind(name, 'volume');

export const isCadFile = (name: string) => hasKind(name, 'cad');
export const isMotionCaptureFile = (name: string) => hasKind(name, 'motionCapture');
export const isSplatFile = (name: string) => hasKind(name, 'splat');
export const isDocMarkupFile = (name: string) => hasKind(name, 'docMarkup');
export const isManSectionFile = (name: string) => hasKind(name, 'manSection');
export const isBibliographyFile = (name: string) => hasKind(name, 'bibliography');
export const isJsonCanvasFile = (name: string) => hasKind(name, 'jsonCanvas');
export const isMindMapFile = (name: string) => hasKind(name, 'mindMap');
export const isXpsFile = (name: string) => hasKind(name, 'xps');

export const isUIFile = (name: string) => hasKind(name, 'ui');

export const isTraceFile = (name: string) => hasKind(name, 'trace');

export const isDwiFile = (name: string) => hasKind(name, 'dwi');

export const isOsuFile = (name: string) => hasKind(name, 'osu');

export const isPmxFile = (name: string) => hasKind(name, 'pmx');

export const isVmdFile = (name: string) => hasKind(name, 'vmd');

export const isVpdFile = (name: string) => hasKind(name, 'vpd');

export const isScratchFile = (name: string) => hasKind(name, 'scratch');

export const isOfficeFile = (name: string) => hasKind(name, 'office');

// PDFs are handed to the browser's built-in PDF viewer (see PdfPreview) rather
// than to Collabora, so they are deliberately not part of isOfficeFile().
export const isPdfFile = (name: string) => hasKind(name, 'pdf');

export const isComicArchiveFile = (name: string) => hasKind(name, 'comicArchive');

export const isEmbeddedPreviewFile = (name: string) => hasKind(name, 'embeddedPreview');

export const isSwfFile = (name: string) => hasKind(name, 'swf');

export const isTrackerAudioFile = (name: string) => hasKind(name, 'trackerAudio');

/**
 * An extension of FM-synthesis music, by name alone: the shared ones (`.m`,
 * `.mdx`, `.syx`) are here too, so a viewer's `sniff` has to look at the head
 * for those (fm-music-viewer-2026-11-14.md §4).
 */
export const isFmMusicFile = (name: string) => hasAnyKind(name, ['fmMusic', 'fmMusicShared']);

export const isEmailFile = (name: string) => hasKind(name, 'email');

export const isCalendarFile = (name: string) => hasKind(name, 'calendar');

export const isVCardFile = (name: string) => hasKind(name, 'vCard');

export const isCertificateFile = (name: string) => hasKind(name, 'certificate');

export const isParquetFile = (name: string) => hasKind(name, 'parquet');

export const isVoxFile = (name: string) => hasKind(name, 'vox');

export const isDxfFile = (name: string) => hasKind(name, 'dxf');

export const isAiFile = (name: string) => hasKind(name, 'ai');

export const isPlaylistFile = (name: string) => hasKind(name, 'playlist');

export const isMhtmlFile = (name: string) => hasKind(name, 'mhtml');

export const isMsgFile = (name: string) => hasKind(name, 'msg');

// Single-file gzip payloads: a `.tar.gz` is an archive and a `.nii.gz` a
// NIfTI volume (their compound suffixes are kinds of their own).
export const isDataModelFile = (name: string) => hasKind(name, 'dataModel');

export const isDevForensicFile = (name: string) => hasKind(name, 'devForensic');

export const isPerfettoFile = (name: string) => hasKind(name, 'perfetto');

export const isGameDataFile = (name: string) => hasKind(name, 'gameData');

export const isGzipFile = (name: string) => hasKind(name, 'gzip');

// E-book formats handled by foliate-js (EPUB has its own viewer)
export const isEbookFile = (name: string) => hasKind(name, 'ebook');

export const isExcalidrawFile = (name: string) => hasKind(name, 'excalidraw');

export const isPlistFile = (name: string) => hasKind(name, 'plist');

export const isHarFile = (name: string) => hasKind(name, 'har');

export const isDjvuFile = (name: string) => hasKind(name, 'djvu');

export const isMpegTsVideoFile = (name: string) => hasKind(name, 'mpegTsVideo');

export const isLikelyBinary = (content: string) => {
    if (!content) return false;
    // Check for null bytes or a high concentration of non-printable characters in the first 1024 bytes
    const sample = content.slice(0, 1024);
    for (let i = 0; i < sample.length; i++) {
        const code = sample.charCodeAt(i);
        if (code === 0) return true; // Null byte is a strong indicator of binary
    }

    // Heuristic: if more than 10% of characters are non-printable/non-whitespace
    let nonPrintable = 0;
    for (let i = 0; i < sample.length; i++) {
        const code = sample.charCodeAt(i);
        if (code < 32 && ![9, 10, 13].includes(code)) {
            nonPrintable++;
        }
    }
    return nonPrintable / sample.length > 0.1;
};

export const isVensimModelFile = (name: string) => hasKind(name, 'vensimModel');

export const isGdsFile = (name: string) => hasKind(name, 'gds');
export const isCae2dFile = (name: string) => hasKind(name, 'cae2d');
export const isDccFile = (name: string) => hasKind(name, 'dcc');
export const isEmbeddedThumbFile = (name: string) => hasKind(name, 'embeddedThumb');

export const isXschemFile = (name: string) => hasKind(name, 'xschem');

export const isKicadFile = (name: string) => hasKind(name, 'kicad');

export const isEdaSchematicFile = (name: string) => hasKind(name, 'edaSchematic');

export const isVcdFile = (name: string) => hasKind(name, 'vcd');

export const isMoleculeFile = (name: string) => hasKind(name, 'molecule');

export const isReadAlignmentFile = (name: string) => hasKind(name, 'readAlignment');
export const isMassSpecFile = (name: string) => hasKind(name, 'massSpec');
export const isNmrRawFile = (name: string) => hasKind(name, 'nmrRaw');
export const isPlasmidMapFile = (name: string) => hasKind(name, 'plasmidMap');
export const isMoleculeSimFile = (name: string) => hasKind(name, 'moleculeSim');

export const isBioSequenceFile = (name: string) => hasKind(name, 'bioSequence');

export const isFitsFile = (name: string) => hasKind(name, 'fits');
export const isSerVideoFile = (name: string) => hasKind(name, 'serVideo');
export const isLegoFile = (name: string) => hasKind(name, 'lego');

export const isNiftiFile = (name: string) => hasKind(name, 'nifti');
export const isTractographyFile = (name: string) => hasKind(name, 'tractography');
export const isProjectTimelineFile = (name: string) => hasKind(name, 'projectTimeline');
export const isNukeScriptFile = (name: string) => hasKind(name, 'nukeScript');
export const isColorDecisionListFile = (name: string) => hasKind(name, 'colorDecisionList');
export const isGerberLayerFile = (name: string) => hasKind(name, 'gerberLayer');
export const isCircuitDocFile = (name: string) => hasKind(name, 'circuitDoc');
export const isLogicCaptureFile = (name: string) => hasKind(name, 'logicCapture');
export const isChemDrawingFile = (name: string) => hasKind(name, 'chemDrawing');
export const isSciDataFile = (name: string) => hasKind(name, 'sciData');
export const isFirmwareImageFile = (name: string) => hasKind(name, 'firmwareImage');
export const isFpgaConfigFile = (name: string) => hasKind(name, 'fpgaConfig');
export const isHwDescriptionFile = (name: string) => hasKind(name, 'hwDescription');
export const isAutomotiveFile = (name: string) => hasKind(name, 'automotive');
export const isRobotModelFile = (name: string) => hasKind(name, 'robotModel');
export const isFlightLogFile = (name: string) => hasKind(name, 'flightLog');

export const isTouchstoneFile = (name: string) => hasKind(name, 'touchstone');

export const isPcapFile = (name: string) => hasKind(name, 'pcap');

export const isEdfFile = (name: string) => hasKind(name, 'edf');

export const isRetroImageFile = (name: string) => hasKind(name, 'retroImage');
export const isGenealogyFile = (name: string) => hasKind(name, 'genealogy');
export const isTimetableFile = (name: string) => hasKind(name, 'timetable');
export const isEmbroideryFile = (name: string) => hasKind(name, 'embroidery');
export const isHobbyDataFile = (name: string) => hasKind(name, 'hobbyData');
export const isSoundBankFile = (name: string) => hasKind(name, 'soundBank');
export const isGameAudioFile = (name: string) => hasKind(name, 'gameAudio');
export const isImpulseResponseFile = (name: string) => hasKind(name, 'impulseResponse');
export const isPhoneticAnnotationFile = (name: string) => hasKind(name, 'phoneticAnnotation');
export const isGameReportFile = (name: string) => hasKind(name, 'gameReport');
export const isTileMapFile = (name: string) => hasKind(name, 'tileMap');
export const isRetroArchiveFile = (name: string) => hasKind(name, 'retroArchive');
export const isVoxelModelFile = (name: string) => hasKind(name, 'voxelModel');
export const isSourceAssetFile = (name: string) => hasKind(name, 'sourceAsset');
export const isFantasyConsoleFile = (name: string) => hasKind(name, 'fantasyConsole');
export const isMetafileFile = (name: string) => hasKind(name, 'metafile');
export const isPaletteFile = (name: string) => hasKind(name, 'palette');
export const isIccProfileFile = (name: string) => hasKind(name, 'iccProfile');
export const isStereoPhotoFile = (name: string) => hasKind(name, 'stereoPhoto');
export const isLivePhotoFile = (name: string) => hasKind(name, 'livePhoto');
export const isTileGraphicsFile = (name: string) => hasKind(name, 'tileGraphics');
export const isLutFile = (name: string) => hasKind(name, 'lut');
export const isSliceFile = (name: string) => hasKind(name, 'sliceFile');

export const isGenomicsVariantFile = (name: string) => hasKind(name, 'genomicsVariant');
export const isGenomicsTrackFile = (name: string) => hasKind(name, 'genomicsTrack');
export const isPhylogenyFile = (name: string) => hasKind(name, 'phylogeny');
export const isMsaAlignmentFile = (name: string) => hasKind(name, 'msaAlignment');
// `.spc` and `.las` are shared with other formats: the registry row's sniff decides those.
export const isSignalPlotFile = (name: string) =>
    hasKind(name, 'signalSanger') || hasKind(name, 'signalFcs') || hasKind(name, 'signalJcamp') || hasKind(name, 'signalSeismic')
    || hasKind(name, 'signalSpc') || hasKind(name, 'signalWellLog') || hasKind(name, 'signalInstrument');
export const isGeoTrackExtraFile = (name: string) => hasKind(name, 'geoExtra');
export const isGeoEarthFile = (name: string) => hasKind(name, 'geoEarth');
export const isEarthSciFile = (name: string) => hasKind(name, 'earthSci');
export const isMicroscopyFile = (name: string) => hasKind(name, 'microscopy');
export const isDemGridFile = (name: string) => hasKind(name, 'demGrid');
export const isProfileFile = (name: string) => hasKind(name, 'profile');
export const isCoverageFile = (name: string) => hasKind(name, 'coverage');
export const isTestReportFile = (name: string) => hasKind(name, 'testReport');
export const isDevArtifactFile = (name: string) => hasKind(name, 'devArtifact');

export const isDataTableFile = (name: string) => hasKind(name, 'dataTable');

export const isBinaryJsonFile = (name: string) => hasKind(name, 'binaryJson');
export const isScriptFile = (name: string) => hasKind(name, 'script');
export const isTwineFile = (name: string) => hasKind(name, 'twine');
export const isLedgerFile = (name: string) => hasKind(name, 'ledger');
export const isIdlFile = (name: string) => hasKind(name, 'idl');
export const isProtoWireFile = (name: string) => hasKind(name, 'protoWire');
export const isMinecraftPackFile = (name: string) => hasKind(name, 'minecraftPack');
export const isScSheetFile = (name: string) => hasKind(name, 'scSheet');
export const isSeamlyFile = (name: string) => hasKind(name, 'seamly');
export const isJbig2File = (name: string) => hasKind(name, 'jbig2');

export const isTableauFile = (name: string) => hasKind(name, 'tableau');

export const isBoardGameFile = (name: string) => hasKind(name, 'boardGame');

export const isChordProFile = (name: string) => hasKind(name, 'chordPro');

export const isRhythmChartFile = (name: string) => hasAnyKind(name, ['rhythmChart', 'rhythmChartShared']);

export const isScoreTableFile = (name: string) => hasKind(name, 'scoreTable');

export const isCdgFile = (name: string) => hasKind(name, 'cdg');

export const isCaptionFile = (name: string) => hasAnyKind(name, ['caption', 'captionShared']);

export const isNetworkGraphFile = (name: string) => hasKind(name, 'networkGraph');

export const isTextDiagramFile = (name: string) => hasKind(name, 'textDiagram');

// Q8 industrial documents; Q9 images, brushes, layouts and project trees; Q10 audio projects and Recomposer; Q11 documents and glyph fonts.
export const isIndustrialFile = (name: string) => hasKind(name, 'industrial');
export const isMediaImage2File = (name: string) => hasKind(name, 'mediaImage2');
export const isBrushTipFile = (name: string) => hasKind(name, 'brushTip');
export const isLayoutDocFile = (name: string) => hasKind(name, 'layoutDoc');
export const isProjectTreeFile = (name: string) => hasKind(name, 'projectTree');
export const isAudioProjectFile = (name: string) => hasKind(name, 'audioProject') || hasKind(name, 'audioProjectShared');
export const isRecomposerFile = (name: string) => hasKind(name, 'recomposer');
export const isDocFormatFile = (name: string) => hasKind(name, 'docFormat') || hasKind(name, 'docFormatShared');
export const isGlyphFontFile = (name: string) => hasKind(name, 'glyphFont');

// D2: animation / tablature, data engines, map tiles and 3D CAD, HDF5, documents and containers.
export const isLottieFile = (name: string) => hasKind(name, 'lottie');
export const isRiveFile = (name: string) => hasKind(name, 'rive');
export const isSvgaFile = (name: string) => hasKind(name, 'svga');
export const isGuitarProFile = (name: string) => hasKind(name, 'guitarPro');
export const isDuckdbDatabaseFile = (name: string) => hasKind(name, 'duckdbDatabase');
export const isArrowTableFile = (name: string) => hasKind(name, 'arrowTable');
export const isAccessDatabaseFile = (name: string) => hasKind(name, 'accessDatabase');
export const isRootFile = (name: string) => hasKind(name, 'rootFile');
export const isVegaSpecFile = (name: string) => hasKind(name, 'vegaSpec');
export const isGeoTilesFile = (name: string) => hasKind(name, 'geoTiles');
export const isCad3dFile = (name: string) => hasKind(name, 'cad3d');
export const isHdf5File = (name: string) => hasKind(name, 'hdf5');
export const isTypstFile = (name: string) => hasKind(name, 'typst');
export const isHwpFile = (name: string) => hasKind(name, 'hwp');
export const isChmFile = (name: string) => hasKind(name, 'chm');
export const isD2File = (name: string) => hasKind(name, 'd2');
export const isLogContainerFile = (name: string) => hasKind(name, 'logContainer');
