import { SERVER_THUMBNAIL_EXTENSIONS, extensionOf, hasKind } from './fileExtensions';

export const isTextFile = (name: string) => hasKind(name, 'text');

export const isEpsFile = (name: string) => hasKind(name, 'eps');

export const isTorrentFile = (name: string) => hasKind(name, 'torrent');

export const isEpubFile = (name: string) => hasKind(name, 'epub');

export const isGpxFile = (name: string) => hasKind(name, 'gpx');

export const isKmlFile = (name: string) => hasKind(name, 'kml');

export const isKmzFile = (name: string) => hasKind(name, 'kmz');

export const isGeoJsonFile = (name: string) => hasKind(name, 'geoJson');

export const isShapefile = (name: string) => hasKind(name, 'shapefile');

export const isFitFile = (name: string) => hasKind(name, 'fit');

export const isGeoMapFile = (name: string) => {
    if (!name) return false;
    return isGpxFile(name) || isKmlFile(name) || isKmzFile(name)
        || isGeoJsonFile(name) || isShapefile(name) || isFitFile(name);
};

export const isImageFile = (name: string) => hasKind(name, 'image');

export const isUpscaleableImageFile = (name: string) => hasKind(name, 'upscaleableImage');

export const isExifRotatableImage = (name: string) => hasKind(name, 'exifRotatableImage');

export const isXbmFile = (name: string) => hasKind(name, 'xbm');

export const isXpmFile = (name: string) => hasKind(name, 'xpm');

export const isDdsFile = (name: string) => hasKind(name, 'dds');

export const isTgaFile = (name: string) => hasKind(name, 'tga');

export const isSpecializedImageFile = (name: string) => {
    if (!name) return false;
    return isPsdFile(name) || isXcfFile(name) || isXbmFile(name) || isXpmFile(name) || isNetpbmFile(name) || isDdsFile(name) || isTgaFile(name);
};

export const isBrowserViewableImage = (name: string) => hasKind(name, 'browserViewableImage');

export const isAudioFile = (name: string) => hasKind(name, 'audio');

export const isBrowserPlayableAudio = (name: string) => hasKind(name, 'browserPlayableAudio');

export const isVideoFile = (name: string) => hasKind(name, 'video');

export const isBrowserPlayableVideo = (name: string) => {
    if (!name) return false;
    const ext = extensionOf(name);
    if (!ext) return false;

    const mimeByExt: Record<string, string> = {
        mp4: 'video/mp4',
        webm: 'video/webm',
        ogg: 'video/ogg',
        mov: 'video/quicktime',
        mkv: 'video/x-matroska',
        m4v: 'video/mp4',
        ogv: 'video/ogg',
    };

    const mime = mimeByExt[ext];
    if (!mime) return false;

    // Browser runtime check for real codec/container support.
    if (typeof document !== 'undefined') {
        const video = document.createElement('video');
        const support = video.canPlayType(mime);
        return support === 'probably' || support === 'maybe';
    }

    // Non-browser fallback (e.g. tests/SSR)
    return ['mp4', 'webm', 'ogg'].includes(ext);
};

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

export const isMidiFile = (name: string) => hasKind(name, 'midi');

export const isMusicXmlFile = (name: string) => hasKind(name, 'musicXml');

export const isUtaformatixSupported = (name: string) => {
    if (!name) return false;
    const ext = extensionOf(name);
    // Supported import formats from Utaformatix README
    return ['vsqx', 'vpr', 'vsq', 'mid', 'midi', 'ust', 'ustx', 'ccs', 'xml', 'musicxml', 'svp', 's5p', 'dv', 'ppsf', 'tssln', 'ufdata'].includes(ext);
};

export const isVocaloidFile = (name: string) => hasKind(name, 'vocaloid');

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

export const isArchiveFile = (name: string) => {
    const lower = name.toLowerCase();
    // Compound suffixes first; the rest is the `archive` row of the table.
    if (lower.endsWith('.tar.gz') || lower.endsWith('.tar.bz2')) return true;
    return hasKind(name, 'archive');
};

export const isPsdFile = (name: string) => hasKind(name, 'psd');

export const isXcfFile = (name: string) => hasKind(name, 'xcf');

export const is3DFile = (name: string) => hasKind(name, 'threeD');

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

export const isVirtualDiskFile = (name: string) => hasKind(name, 'virtualDisk');

export const isExecutableIconFile = (name: string) => hasKind(name, 'executableIcon');
/** Whether the server makes a thumbnail for this name (SERVER_THUMBNAIL_EXTENSIONS). */
export const hasServerThumbnail = (name: string) => SERVER_THUMBNAIL_EXTENSIONS.has(extensionOf(name));

export const isBinaryFile = (name: string) => hasKind(name, 'binary');

export const isModelFile = (name: string) => {
    const lower = name.toLowerCase();
    const basename = lower.split('/').pop() || lower;
    // Compound suffixes and exact basenames, which a single extension cannot
    // express; the plain extensions live in the `model` row of the table.
    if (
        lower.endsWith('.onnx.data') ||
        lower.endsWith('.ort.onnx') ||
        lower.endsWith('.safetensors.index.json') ||
        lower.endsWith('.bin.index.json') ||
        basename === 'pytorch_model.bin' ||
        basename === 'serialized_exported_program.json'
    ) {
        return true;
    }

    return hasKind(name, 'model');
};

export const isDicomFile = (name: string) => hasKind(name, 'dicom');

export const isNetpbmFile = (name: string) => hasKind(name, 'netpbm');

export const isUnityFile = (name: string) => hasKind(name, 'unity');

export const isShaderFile = (name: string) => hasKind(name, 'shader');

export const isWasmFile = (name: string) => hasKind(name, 'wasm');

export const isDrawioFile = (name: string) => hasKind(name, 'drawio');

export const isFontFile = (name: string) => hasKind(name, 'font');

export const isVectorFile = (name: string) => hasKind(name, 'vector');

export const isVolumeFile = (name: string) => hasKind(name, 'volume');

export const isCadFile = (name: string) => hasKind(name, 'cad');

export const isUIFile = (name: string) => hasKind(name, 'ui');

export const isTraceFile = (name: string) => hasKind(name, 'trace');

export const isDwiFile = (name: string) => hasKind(name, 'dwi');

export const isOsuFile = (name: string) => hasKind(name, 'osu');

export const isPmxFile = (name: string) => hasKind(name, 'pmx');

export const isVmdFile = (name: string) => hasKind(name, 'vmd');

export const isVpdFile = (name: string) => hasKind(name, 'vpd');

export const isMmdFile = (name: string) => {
    return isPmxFile(name) || isVmdFile(name) || isVpdFile(name);
};

export const isScratchFile = (name: string) => hasKind(name, 'scratch');

export const isOfficeFile = (name: string) => hasKind(name, 'office');

// PDFs are handed to the browser's built-in PDF viewer (see PdfPreview) rather
// than to Collabora, so they are deliberately not part of isOfficeFile().
export const isPdfFile = (name: string) => hasKind(name, 'pdf');

export const isSidebarPreviewSupported = (name: string) => {
    return isImageFile(name) || is3DFile(name) || isGCodeFile(name) ||
        isAudioFile(name) || isVideoFile(name) || isMidiFile(name) ||
        isTextFile(name) || isGeoMapFile(name) || isDicomFile(name) || isWasmFile(name) || isOfficeFile(name) || isPdfFile(name) || isDrawioFile(name) || isXcfFile(name) || isFontFile(name) || isPmxFile(name) || isScratchFile(name) || isIpynbFile(name) || isBinaryFile(name) || isUrlFile(name) || isXbmFile(name) || isXpmFile(name) || isModelFile(name) || isNetpbmFile(name) || isUnityFile(name) || isEpsFile(name) || isTorrentFile(name) || isEpubFile(name) || isVirtualDiskFile(name) || isComicArchiveFile(name) || isEmbeddedPreviewFile(name)
        || isMhtmlFile(name) || isMsgFile(name) || isGzipFile(name) || isEbookFile(name) || isExcalidrawFile(name) || isPlistFile(name) || isHarFile(name) || isDjvuFile(name);
};

export const isComicArchiveFile = (name: string) => hasKind(name, 'comicArchive');

export const isSubtitleFile = (name: string) => hasKind(name, 'subtitle');

export const isEmbeddedPreviewFile = (name: string) => hasKind(name, 'embeddedPreview');

export const isSwfFile = (name: string) => hasKind(name, 'swf');

export const isTrackerAudioFile = (name: string) => hasKind(name, 'trackerAudio');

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

// Single-file gzip payloads (tarballs stay with the archive viewer)
export const isGzipFile = (name: string) => {
    // `.tar.gz` is an archive, not a single gzipped file — isArchiveFile has
    // it. Everything else in the `gzip` row (`.gz`, `.svgz`) belongs here.
    // `.nii.gz` is a NIfTI volume the NIfTI viewer inflates itself.
    const lower = name.toLowerCase();
    if (lower.endsWith('.tar.gz') || lower.endsWith('.nii.gz')) return false;
    return hasKind(name, 'gzip');
};

// E-book formats handled by foliate-js (EPUB has its own viewer)
export const isEbookFile = (name: string) => {
    // `.fb2.zip` is a compound suffix, which the extension table cannot hold.
    if (name.toLowerCase().endsWith('.fb2.zip')) return true;
    return hasKind(name, 'ebook');
};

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

export const isXschemFile = (name: string) => hasKind(name, 'xschem');

export const isKicadFile = (name: string) => hasKind(name, 'kicad');

export const isEdaSchematicFile = (name: string) => hasKind(name, 'edaSchematic');

export const isVcdFile = (name: string) => hasKind(name, 'vcd');

export const isMoleculeFile = (name: string) => hasKind(name, 'molecule');

export const isBioSequenceFile = (name: string) => hasKind(name, 'bioSequence');

export const isFitsFile = (name: string) => hasKind(name, 'fits');

// `.nii.gz` is a compound suffix the table cannot hold; isGzipFile gives it up.
export const isNiftiFile = (name: string) =>
    name.toLowerCase().endsWith('.nii.gz') || hasKind(name, 'nifti');

export const isTouchstoneFile = (name: string) => hasKind(name, 'touchstone');

export const isPcapFile = (name: string) => hasKind(name, 'pcap');

export const isEdfFile = (name: string) => hasKind(name, 'edf');
