export const isTextFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['txt', 'md', 'rs', 'py', 'js', 'ts', 'tsx', 'jsx', 'json', 'yml', 'yaml', 'toml', 'sh', 'css', 'html', 'htm', 'mhtml', 'go', 'rs', 'rb', 'c', 'cpp', 'cc', 'h', 'hpp', 'sql', 'xml', 'csv', 'ino', 'log', 'php', 'tlh', 'vbs', 'bat', 'vsh', 'cmd', 'ini', 'htaccess', 'ps1', 'config', 'ahk', 'kt', 'user', 'list', 'cs', 'asm', 'dat', 'java', 'vb', 'xsd', 'diff', 'patch', 'tex', 'json5', 'cfg', 'unity', 'prefab', 'anim', 'controller', 'spriteatlas', 'physicMaterial', 'renderTexture', 'mat', 'asset', 'meta', 'shader', 'frag', 'fx', 'fxh', 'cginc', 'hdrpterraintoolshader', 'urpterraintoolshader', 'compute', 'bval', 'bvec', 'cube', 'qml', 'xib', 'storyboard', 'ui', 'dialog', 'traceevents', 'dwi', 'osu', 'prototxt', 'pbtxt', 'param', 'params', 'tnnproto', 'jsonl', 'ndjson', 'dot', 'gv', 'adoc', 'asciidoc', 'srt', 'vtt', 'ass', 'ssa', 'lrc', 'mmd', 'puml', 'plantuml', 'pu'].includes(ext || '');
};

export const isEpsFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.eps');
};

export const isTorrentFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.torrent');
};

export const isEpubFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.epub');
};

export const isGpxFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.gpx');
};

export const isKmlFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.kml');
};

export const isKmzFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.kmz');
};

export const isGeoJsonFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['geojson', 'topojson'].includes(ext || '');
};

export const isShapefile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.shp');
};

export const isFitFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.fit');
};

export const isGeoMapFile = (name: string) => {
    if (!name) return false;
    return isGpxFile(name) || isKmlFile(name) || isKmzFile(name)
        || isGeoJsonFile(name) || isShapefile(name) || isFitFile(name);
};

export const isImageFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return [
        'apng', 'arw', 'avif', 'bmp', 'cr2', 'cr3', 'cur', 'dds', 'dng', 'eps', 'exr', 'gif',
        'hdr', 'heic', 'heif', 'icns', 'ico', 'j2c', 'j2k', 'jfif', 'jp2', 'jpc', 'jpeg', 'jpg',
        'jxr', 'jxl', 'ktx', 'ktx2', 'nef', 'orf', 'pam', 'pbm', 'pgm', 'png', 'pnm', 'ppm',
        'psb', 'psd', 'raf', 'rw2', 'svg', 'tga', 'tif', 'tiff', 'webp', 'xbm', 'xcf', 'xpm',
    ].includes(ext || '');
};

export const isUpscaleableImageFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['avif', 'bmp', 'heic', 'heif', 'jfif', 'jpeg', 'jpg', 'png', 'tif', 'tiff', 'webp'].includes(ext || '');
};

// Formats whose EXIF Orientation tag can be rewritten via exiftool — keep in sync
// with EXIF_ROTATABLE_EXTENSIONS in apps/backend-rs/src/common/media_types.rs.
export const isExifRotatableImage = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['jpg', 'jpeg', 'tif', 'tiff', 'webp', 'png', 'heic', 'heif'].includes(ext || '');
};

export const isXbmFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ext === 'xbm';
};

export const isXpmFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ext === 'xpm';
};

export const isDdsFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ext === 'dds';
};

export const isTgaFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ext === 'tga';
};

export const isSpecializedImageFile = (name: string) => {
    if (!name) return false;
    return isPsdFile(name) || isXcfFile(name) || isXbmFile(name) || isXpmFile(name) || isNetpbmFile(name) || isDdsFile(name) || isTgaFile(name);
};

export const isBrowserViewableImage = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'bmp', 'svg'].includes(ext || '');
};

export const isAudioFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return [
        'aa', 'aac', 'aax', 'ac3', 'aif', 'aifc', 'aiff', 'alac', 'amr', 'ape', 'au', 'caf',
        'dff', 'dsd', 'dsf', 'dts', 'dtshd', 'eac3', 'f32', 'f64', 'flac', 'gsm', 'it', 'm4a',
        'm4b', 'm4p', 'mka', 'mlp', 'mod', 'mp1', 'mp2', 'mp3', 'mpa', 'mpc', 'oga', 'ogg',
        'oma', 'opus', 'ra', 'ram', 'raw', 'rmi', 's3m', 'shn', 'snd', 'spx', 'tak', 'tta',
        'voc', 'vqf', 'w64', 'wav', 'weba', 'wma', 'wv', 'xm',
    ].includes(ext || '');
};

export const isBrowserPlayableAudio = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext || '');
};

export const isVideoFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return [
        '264', '265', '3g2', '3gp', '3gpp', 'amv', 'asf', 'av1', 'avchd', 'avi', 'bik', 'dav',
        'divx', 'dv', 'dvr-ms', 'evo', 'f4v', 'flc', 'fli', 'flv', 'gifv', 'h264', 'h265',
        'hevc', 'm1v', 'm2t', 'm2ts', 'm2v', 'm4v', 'mjpeg', 'mjpg', 'mkv', 'mk3d', 'mov',
        'mp4', 'mpe', 'mpeg', 'mpg', 'mpv', 'mts', 'mxf', 'nut', 'nsv', 'ogm', 'ogv', 'qt',
        'rm', 'rmvb', 'roq', 'smk', 'swf', 'tod', 'trp', 'ts', 'vob', 'vro', 'webm', 'wm',
        'wmv', 'wtv', 'xvid', 'y4m', 'yuv',
    ].includes(ext || '');
};

export const isBrowserPlayableVideo = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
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

export const isMidiFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['mid', 'midi'].includes(ext || '');
};

export const isMusicXmlFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['xml', 'musicxml', 'mxl'].includes(ext || '');
};

export const isUtaformatixSupported = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    // Supported import formats from Utaformatix README
    return ['vsqx', 'vpr', 'vsq', 'mid', 'midi', 'ust', 'ustx', 'ccs', 'xml', 'musicxml', 'svp', 's5p', 'dv', 'ppsf', 'tssln', 'ufdata'].includes(ext);
};

export const isVocaloidFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['vsqx', 'vpr', 'vsq', 'ust', 'ustx', 'ccs', 'svp', 's5p', 'dv', 'ppsf', 'tssln', 'ufdata'].includes(ext);
};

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

const ROM_SYSTEMS: Record<string, string> = {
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
    const ext = name.split('.').pop()?.toLowerCase() || '';
    if (ext === 'bin') return false; // Explicitly ignore .bin
    return !!ROM_SYSTEMS[ext];
};

export const getRomSystem = (name: string) => {
    if (!name) return null;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ROM_SYSTEMS[ext] || null;
};

export const isPotentiallyRom = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['bin', 'iso', 'img'].includes(ext);
};

export const isArchiveFile = (name: string) => {
    if (!name) return false;
    const lower = name.toLowerCase();
    return lower.endsWith('.zip') || lower.endsWith('.tar') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || lower.endsWith('.ace') || lower.endsWith('.lzh') || lower.endsWith('.lha') || lower.endsWith('.rar') || lower.endsWith('.7z') || lower.endsWith('.cab') || lower.endsWith('.tar.bz2') || lower.endsWith('.tbz2') || lower.endsWith('.bz2') || lower.endsWith('.osz');
};

export const isPsdFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'psd' || ext === 'psb';
};

export const isXcfFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'xcf';
};

export const is3DFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['glb', 'gltf', 'obj', 'fbx', 'stl', 'ply', '3ds', '3mf', 'usdz', 'x3d', 'dae', 'pcd', 'xyz', 'vtk', 'wrl', 'vrm'].includes(ext || '');
};

export const isIpynbFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'ipynb';
};

export const isUrlFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'url';
};

export const isWebPublishable = (file: { name: string, kind?: string }) => {
    if (!file?.name) return false;
    if (file.kind === 'Directory') return true;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    return ['html', 'htm', 'tsx'].includes(ext);
};

export const isX3dFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'x3d';
};

export const isGCodeFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['gcode', 'gc', 'nc', 'ngc'].includes(ext || '');
};

export const isSqliteFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase();
    return ['db', 'sqlite', 'sqlite3'].includes(ext || '');
};

export const isVirtualDiskFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['img', 'iso', 'vhd', 'vmdk', 'vdi', 'qcow2'].includes(ext);
};

// Windows executables whose embedded icon is rendered by the thumbnail API
// (see backend common/pe_icon.rs). Kept in sync with THUMBNAIL_EXECUTABLE_EXTENSIONS.
export const isExecutableIconFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['exe'].includes(ext);
};

export const isBinaryFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['bin', 'out', 'exe', 'so', 'dll', 'pyc', 'o', 'obj', 'elf', 'dat', 'class', 'hex'].includes(ext);
};

export const isModelFile = (name: string) => {
    if (!name) return false;
    const lower = name.toLowerCase();
    const basename = lower.split('/').pop() || lower;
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

    const ext = name.split('.').pop()?.toLowerCase() || '';
    return [
        'onnx', // ONNX
        'onn', 'onnxtxt', 'ort', // ONNX / ONNX Runtime
        'tflite', 'lite', 'tfl', // TensorFlow Lite
        'caffemodel', 'prototxt', // Caffe
        'h5', 'hd5', 'hdf5', 'keras', // Keras
        'weights', // Darknet
        'pdmodel', 'pdiparams', 'pdparams', 'pdopt', 'paddle', // PaddlePaddle
        'param', // ncnn (removed generic 'bin')
        'mnn', // MNN
        'mlmodel', 'mlpackage', // Core ML
        'rknn', // RKNN
        'params', // MXNet
        'mindir', 'ms', // MindSpore Lite
        'tnnproto', 'tnnmodel', // TNN
        'nn', // Barracuda
        'tmfile', // Tengine
        'pb', 'pbtxt', 'meta', 'graphdef', 'pbmm', // TensorFlow
        'trt', 'trtmodel', 'engine', 'plan', // TensorRT
        'uff', // UFF
        'safetensors', // Safetensors
        'gguf', // GGUF
        'pt', 'pth', 'ptl', 'pt2', 'pte', 'ckpt', 'chkpt', 'tckpt', // PyTorch
        'pkl', 'pickle', 'joblib', // Pickle / scikit-learn
        'npy', 'npz', // NumPy
        'dlc', 'om', 'xmodel', 'kmodel', 'armnn',
        'mar' // MXNet Model Archive
    ].includes(ext);
};

export const isDicomFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'dcm';
};

export const isNetpbmFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['pbm', 'pgm', 'ppm', 'pnm'].includes(ext);
};

export const isUnityFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['unity', 'prefab', 'anim', 'controller', 'spriteatlas', 'physicMaterial', 'renderTexture', 'mat', 'asset', 'meta', 'shader', 'frag', 'fx', 'fxh', 'cginc', 'hdrpterraintoolshader', 'urpterraintoolshader', 'compute'].includes(ext);
};

export const isShaderFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['shader', 'frag', 'fx', 'fxh', 'cginc', 'hdrpterraintoolshader', 'urpterraintoolshader', 'compute'].includes(ext);
};

export const isWasmFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'wasm';
};

export const isDrawioFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'drawio';
};

export const isFontFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['woff', 'woff2', 'otf', 'ttf', 'ttc', 'fon'].includes(ext);
};

export const isVectorFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['bval', 'bvec'].includes(ext);
};

export const isVolumeFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'cube';
};

export const isCadFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'stp' || ext === 'step';
};

export const isUIFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['qml', 'xib', 'storyboard', 'ui', 'dialog'].includes(ext);
};

export const isTraceFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'traceevents';
};

export const isDwiFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'dwi';
};

export const isOsuFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'osu';
};

export const isPmxFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'pmx' || ext === 'pmd';
};

export const isVmdFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'vmd';
};

export const isVpdFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'vpd';
};

export const isMmdFile = (name: string) => {
    return isPmxFile(name) || isVmdFile(name) || isVpdFile(name);
};

export const isScratchFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['sb3', 'sb2', 'sb'].includes(ext);
};

export const isOfficeFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    const officeExts = [
        'doc', 'docx', 'docm', 'dotx', 'dotm',
        'xls', 'xlsx', 'xlsm', 'xltx', 'xltm', 'xlsb',
        'ppt', 'pptx', 'pptm', 'potx', 'potm', 'ppsx',
        'odt', 'ods', 'odp', 'odf', 'odg', 'ott', 'ots', 'otp',
        'fodt', 'fods', 'fodp', 'pps',
        'vsd', 'vsdx', 'wpd',
        'rtf', 'csv'
    ];
    return officeExts.includes(ext);
};

// PDFs are handed to the browser's built-in PDF viewer (see PdfPreview) rather
// than to Collabora, so they are deliberately not part of isOfficeFile().
export const isPdfFile = (name: string) => {
    if (!name) return false;
    return (name.split('.').pop()?.toLowerCase() || '') === 'pdf';
};

export const isSidebarPreviewSupported = (name: string) => {
    return isImageFile(name) || is3DFile(name) || isGCodeFile(name) ||
        isAudioFile(name) || isVideoFile(name) || isMidiFile(name) ||
        isTextFile(name) || isGeoMapFile(name) || isDicomFile(name) || isWasmFile(name) || isOfficeFile(name) || isPdfFile(name) || isDrawioFile(name) || isXcfFile(name) || isFontFile(name) || isPmxFile(name) || isScratchFile(name) || isIpynbFile(name) || isBinaryFile(name) || isUrlFile(name) || isXbmFile(name) || isXpmFile(name) || isModelFile(name) || isNetpbmFile(name) || isUnityFile(name) || isEpsFile(name) || isTorrentFile(name) || isEpubFile(name) || isVirtualDiskFile(name) || isComicArchiveFile(name) || isEmbeddedPreviewFile(name)
        || isMhtmlFile(name) || isMsgFile(name) || isGzipFile(name) || isEbookFile(name) || isExcalidrawFile(name) || isPlistFile(name) || isHarFile(name) || isDjvuFile(name);
};

export const isComicArchiveFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['cbz', 'cbr', 'cb7'].includes(ext);
};

export const isSubtitleFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['srt', 'vtt', 'ass', 'ssa', 'lrc'].includes(ext);
};

// Formats that are ZIP containers with an embedded flattened preview image
// (Krita, OpenRaster, iWork, Sketch, Adobe XD, Procreate), plus Clip Studio
// (.clip embeds a PNG thumbnail in its binary body).
export const isEmbeddedPreviewFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['kra', 'ora', 'clip', 'pages', 'numbers', 'key', 'sketch', 'xd', 'procreate'].includes(ext);
};

export const isSwfFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.swf');
};

// Module / tracker formats decodable by libopenmpt (chiptune3)
export const isTrackerAudioFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return [
        'mod', 'xm', 's3m', 'it', 'mptm', 'mtm', 'med', 'okt', 'ult', '669',
        'far', 'stm', 'dsm', 'gdm', 'imf', 'mt2', 'psm', 'ptm', 'umx',
        'dbm', 'digi', 'nst', 'wow', 'amf', 'ams', 'dmf', 'j2b',
    ].includes(ext);
};

export const isEmailFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['eml', 'mbox'].includes(ext);
};

export const isCalendarFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.ics');
};

export const isVCardFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['vcf', 'vcard'].includes(ext);
};

export const isCertificateFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['pem', 'crt', 'cer', 'der', 'csr'].includes(ext);
};

export const isParquetFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.parquet');
};

export const isVoxFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.vox');
};

export const isDxfFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.dxf');
};

// Adobe Illustrator files are PDF-compatible in most modern versions
export const isAiFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.ai');
};

export const isPlaylistFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['m3u', 'm3u8', 'pls', 'cue'].includes(ext);
};

// MHTML web archives (multipart/related MIME)
export const isMhtmlFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['mht', 'mhtml'].includes(ext);
};

// Outlook messages (CFB container)
export const isMsgFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.msg');
};

// Single-file gzip payloads (tarballs stay with the archive viewer)
export const isGzipFile = (name: string) => {
    if (!name) return false;
    const lower = name.toLowerCase();
    if (lower.endsWith('.svgz')) return true;
    return lower.endsWith('.gz') && !lower.endsWith('.tar.gz');
};

// E-book formats handled by foliate-js (EPUB has its own viewer)
export const isEbookFile = (name: string) => {
    if (!name) return false;
    const lower = name.toLowerCase();
    if (lower.endsWith('.fb2.zip')) return true;
    const ext = lower.split('.').pop() || '';
    return ['mobi', 'azw', 'azw3', 'fb2', 'fbz'].includes(ext);
};

export const isExcalidrawFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.excalidraw');
};

export const isPlistFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.plist');
};

export const isHarFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.har');
};

export const isDjvuFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['djvu', 'djv'].includes(ext);
};

// MPEG-TS / FLV containers playable through mpegts.js (MSE remux).
// Plain .ts stays TypeScript.
export const isMpegTsVideoFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['m2ts', 'mts', 'flv'].includes(ext);
};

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

// Vensim system dynamics model (text). Note: .mdl is also used by some binary
// game model formats; the viewer sniffs the content and falls back to raw text.
export const isVensimModelFile = (name: string) => {
    if (!name) return false;
    return name.toLowerCase().endsWith('.mdl');
};

// GDSII IC layout stream
export const isGdsFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['gds', 'gds2', 'gdsii'].includes(ext);
};

// xschem schematic / symbol (text)
export const isXschemFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ext === 'sch' || ext === 'sym';
};

// KiCad files whose extension belongs to KiCad alone.
export const isKicadFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['kicad_pcb', 'kicad_sch', 'kicad_sym', 'kicad_mod', 'kicad_pro', 'kicad_prl'].includes(ext);
};

// Extensions several EDA tools share (xschem / KiCad new + legacy / other
// netlists). EdaSchematicPreview sniffs the content and picks the viewer, or
// falls back to plain text — see isXschemFile / isKicadFile for the
// unambiguous cases.
export const isEdaSchematicFile = (name: string) => {
    if (!name) return false;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    return ['sch', 'sym', 'lib', 'net'].includes(ext);
};
