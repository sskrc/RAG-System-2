import {
    Activity, Atom, BookOpen, Binary, Blocks, Box, Calendar, Captions, CircuitBoard, Contact, Database, Dna,
    FileArchive, FileAudio, FileCode, FileImage, FileJson, FileSpreadsheet, FileText, FileVideo, Gamepad2,
    HardDrive, Link, ListMusic, Magnet, Mail, Map as MapIcon, Music, Network, Presentation, Printer, ShieldCheck,
    Stethoscope, Telescope, Terminal, Type, Brain, Workflow, type LucideIcon,
} from 'lucide-react';
import { extensionOf, kindsOf, type FileKind } from '../../../utils/fileExtensions';
import { isRomFile } from '../../../utils/fileUtils';

export type IconTint =
    | 'eps'
    | 'rust'
    | 'python'
    | 'go'
    | 'javascript'
    | 'typescript'
    | 'notebook'
    | 'html'
    | 'csharp'
    | 'cpp'
    | 'script'
    | 'assembly'
    | 'otherCode'
    | 'config'
    | 'database'
    | 'word'
    | 'spreadsheet'
    | 'presentation'
    | 'pdf'
    | 'svgImage'
    | 'pngImage'
    | 'netpbmImage'
    | 'image'
    | 'mkvVideo'
    | 'aviVideo'
    | 'video'
    | 'music'
    | 'playlist'
    | 'audio'
    | 'rom'
    | 'cad'
    | 'mmd'
    | 'model3d'
    | 'gcode'
    | 'scratch'
    | 'drawio'
    | 'dicom'
    | 'circuit'
    | 'signal'
    | 'molecule'
    | 'sequence'
    | 'astronomy'
    | 'network'
    | 'geo'
    | 'mlModel'
    | 'font'
    | 'mail'
    | 'calendar'
    | 'contact'
    | 'certificate'
    | 'link'
    | 'torrent'
    | 'epub'
    | 'archive'
    | 'disk'
    | 'executable'
    | 'subtitle'
    | 'plainText';

/**
 * One row of the icon table: which files it is for (extensions, kinds, or a
 * test for what the kind table does not hold) and how they are drawn.
 */
export interface IconRule {
    icon: LucideIcon;
    /** Its colour: a class of FileIcon.module.css (`FileIcon` maps each). */
    tint: IconTint;
    extensions?: readonly string[];
    kinds?: readonly FileKind[];
    test?: (name: string) => boolean;
}

/**
 * The file icons, first match wins (architecture-review-file-icons-2026-10-18.md).
 * The icon used to be a chain of `if`s with lists of its own: archives were
 * `zip rar tar gz 7z xz ace lzh lha`, which missed half the `archive` kind
 * and named an extension no kind has, and every kind added since fell
 * through to the plain file icon. `fileIconRules.test.ts` requires a rule
 * for every extension of every kind.
 *
 * Specific extensions come first (a language's colour, the Office brands),
 * then the kinds, and plain text last.
 */
const ICON_RULES: readonly IconRule[] = [
    // Code, by language.
    { icon: FileCode, tint: 'rust', extensions: ['rs'] },
    { icon: FileCode, tint: 'python', extensions: ['py'] },
    { icon: FileCode, tint: 'go', extensions: ['go'] },
    { icon: FileCode, tint: 'javascript', extensions: ['js', 'jsx', 'mjs', 'cjs'] },
    { icon: FileCode, tint: 'typescript', extensions: ['ts', 'tsx'] },
    { icon: FileCode, tint: 'notebook', kinds: ['ipynb'] },
    { icon: FileCode, tint: 'html', extensions: ['html', 'htm'], kinds: ['mhtml'] },
    { icon: FileCode, tint: 'csharp', extensions: ['cs'] },
    { icon: FileCode, tint: 'cpp', extensions: ['c', 'cpp', 'cc', 'h', 'hpp', 'ino'] },
    { icon: Terminal, tint: 'script', extensions: ['sh', 'bash', 'zsh', 'bat', 'cmd', 'vbs', 'vsh', 'ps1', 'ahk'] },
    { icon: FileCode, tint: 'assembly', extensions: ['asm'] },
    { icon: FileCode, tint: 'otherCode', extensions: ['sql', 'rb', 'php', 'swift', 'kt', 'tlh', 'java', 'vb', 'qml', 'tex', 'diff', 'patch'] },
    // Configuration and structured data.
    { icon: FileJson, tint: 'config', extensions: ['json', 'json5', 'jsonl', 'ndjson', 'toml', 'yaml', 'yml', 'xml', 'xsd', 'conf', 'ini', 'cfg', 'htaccess', 'config', 'user', 'list'] },
    { icon: Database, tint: 'database', extensions: ['db'], kinds: ['sqlite', 'anki', 'parquet', 'zarr', 'kvStore'] },
    // Office documents, by application.
    { icon: FileText, tint: 'word', extensions: ['doc', 'docx', 'docm', 'dotx', 'dotm', 'odt', 'ott', 'fodt', 'rtf', 'wpd'] },
    { icon: FileSpreadsheet, tint: 'spreadsheet', extensions: ['xls', 'xlsx', 'xlsm', 'xltx', 'xltm', 'xlsb', 'ods', 'ots', 'fods', 'csv'] },
    { icon: Presentation, tint: 'presentation', extensions: ['ppt', 'pptx', 'pptm', 'potx', 'potm', 'ppsx', 'pps', 'odp', 'otp', 'fodp'] },
    { icon: FileText, tint: 'word', kinds: ['office'] },
    { icon: FileText, tint: 'pdf', kinds: ['pdf'] },
    // Pictures.
    { icon: FileImage, tint: 'svgImage', extensions: ['svg'] },
    { icon: FileImage, tint: 'pngImage', extensions: ['png'] },
    { icon: FileImage, tint: 'netpbmImage', kinds: ['netpbm'] },
    // EPS had a colour of its own that the image rule always reached first.
    { icon: FileImage, tint: 'eps', kinds: ['eps'] },
    { icon: FileImage, tint: 'image', kinds: ['image', 'psd', 'xcf', 'xbm', 'xpm', 'tga', 'heic', 'ani', 'vector', 'ai', 'embeddedPreview'] },
    // Video and sound.
    { icon: FileVideo, tint: 'mkvVideo', extensions: ['mkv'] },
    { icon: FileVideo, tint: 'aviVideo', extensions: ['avi'] },
    { icon: FileVideo, tint: 'video', kinds: ['video', 'mpegTsVideo', 'swf'] },
    { icon: Music, tint: 'music', kinds: ['musicXml', 'abcScore', 'vocaloid', 'voiceProject', 'cevioTalk', 'midi', 'osu'] },
    { icon: ListMusic, tint: 'playlist', kinds: ['playlist'] },
    // `fmMusic` only: an extension the FM kinds share with other formats (`.m`, `.m2`, `.mdx`, `.syx`) is not known to be sound by its name.
    { icon: FileAudio, tint: 'audio', kinds: ['audio', 'trackerAudio', 'fmMusic'] },
    // Games and emulators: the ROM table is outside the kind table.
    { icon: Gamepad2, tint: 'rom', test: isRomFile },
    // 3D, CAD and printing.
    { icon: Box, tint: 'cad', kinds: ['cad', 'dxf'] },
    { icon: Box, tint: 'mmd', kinds: ['pmx', 'vmd', 'vpd'] },
    // `.bdf` is BioSemi EEG and Nastran: it keeps the signal icon it had before the CAE meshes came.
    { icon: Activity, tint: 'signal', kinds: ['edf', 'vcd', 'touchstone', 'trace', 'mff', 'agilentRun'] },
    { icon: Box, tint: 'model3d', kinds: ['threeD', 'x3d', 'vox'] },
    { icon: Printer, tint: 'gcode', kinds: ['gCode'] },
    { icon: Blocks, tint: 'scratch', kinds: ['scratch', 'lego'] },
    // Diagrams.
    { icon: Workflow, tint: 'drawio', kinds: ['drawio', 'excalidraw', 'vensimModel'] },
    // Science and engineering.
    { icon: Stethoscope, tint: 'dicom', kinds: ['dicom', 'nifti', 'volume', 'dwi'] },
    { icon: CircuitBoard, tint: 'circuit', kinds: ['kicad', 'edaSchematic', 'xschem', 'gds'] },
    { icon: Atom, tint: 'molecule', kinds: ['molecule', 'moleculeSim'] },
    { icon: Dna, tint: 'sequence', kinds: ['bioSequence'] },
    { icon: Telescope, tint: 'astronomy', kinds: ['fits', 'serVideo'] },
    { icon: Network, tint: 'network', kinds: ['pcap'] },
    { icon: MapIcon, tint: 'geo', kinds: ['gpx', 'kml', 'kmz', 'geoJson', 'shapefile', 'fit'] },
    // Models, fonts.
    { icon: Brain, tint: 'mlModel', kinds: ['model'] },
    { icon: Type, tint: 'font', kinds: ['font', 'ufo'] },
    // Mail, calendars, keys, links.
    { icon: Mail, tint: 'mail', kinds: ['email', 'msg', 'mailArchive'] },
    { icon: Calendar, tint: 'calendar', kinds: ['calendar'] },
    { icon: Contact, tint: 'contact', kinds: ['vCard'] },
    { icon: ShieldCheck, tint: 'certificate', kinds: ['certificate'] },
    { icon: Link, tint: 'link', kinds: ['url'] },
    // Books, archives, torrents, disks, programs.
    { icon: Magnet, tint: 'torrent', kinds: ['torrent'] },
    { icon: BookOpen, tint: 'epub', kinds: ['epub', 'ebook', 'comicArchive', 'djvu'] },
    { icon: FileArchive, tint: 'archive', kinds: ['archive', 'gzip', 'sniffedArchive', 'dsym', 'sparsebundle', 'logarchive', 'dra'] },
    { icon: HardDrive, tint: 'disk', kinds: ['virtualDisk'] },
    { icon: Binary, tint: 'executable', extensions: ['exe', 'bin', 'app', 'so', 'dll'], kinds: ['binary', 'wasm', 'executableIcon'] },
    // Kinds added by the preview families (P1-P19b): each takes the icon and tint of the nearest older kind.
    { icon: FileAudio, tint: 'audio', kinds: ['gameAudio', 'soundBank', 'impulseResponse', 'phoneticAnnotation'] },
    { icon: Music, tint: 'music', kinds: ['rhythmChart', 'scoreTable', 'chordPro', 'cdg'] },
    { icon: Activity, tint: 'signal', kinds: ['automotive', 'signalFcs', 'signalJcamp', 'signalSanger', 'signalSeismic', 'signalWellLog', 'sciData', 'logicCapture', 'flightLog', 'tractography', 'massSpec', 'nmrRaw'] },
    { icon: Dna, tint: 'sequence', kinds: ['genomicsTrack', 'genomicsVariant', 'msaAlignment', 'phylogeny', 'readAlignment', 'plasmidMap'] },
    { icon: CircuitBoard, tint: 'circuit', kinds: ['circuitDoc', 'gerberLayer', 'fpgaConfig', 'firmwareImage', 'hwDescription'] },
    { icon: Box, tint: 'cad', kinds: ['robotModel'] },
    { icon: Box, tint: 'model3d', kinds: ['voxelModel', 'sourceAsset', 'splat', 'motionCapture', 'photometric'] },
    { icon: MapIcon, tint: 'geo', kinds: ['geoExtra', 'demGrid', 'geoEarth', 'earthSci'] },
    { icon: Network, tint: 'network', kinds: ['networkGraph', 'httpCapture'] },
    { icon: Gamepad2, tint: 'rom', kinds: ['gameReport', 'retroArchive', 'fantasyConsole', 'tileMap', 'boardGame'] },
    { icon: FileImage, tint: 'image', kinds: ['retroImage', 'palette', 'lut', 'iccProfile', 'tileGraphics', 'sliceFile', 'metafile', 'stereoPhoto', 'livePhoto', 'colorDecisionList', 'xps', 'microscopy', 'slideFolder'] },
    { icon: Captions, tint: 'subtitle', kinds: ['caption'] },
    { icon: Workflow, tint: 'drawio', kinds: ['textDiagram', 'mindMap', 'jsonCanvas'] },
    { icon: FileSpreadsheet, tint: 'spreadsheet', kinds: ['dataTable', 'tableau'] },
    { icon: FileJson, tint: 'config', kinds: ['binaryJson', 'devArtifact', 'coverage', 'profile', 'testReport'] },
    // Q12-Q14: after the rows that own the extensions they share (`.mat` `.sav` `.3ds` `.pdb` `.class` keep theirs).
    { icon: Database, tint: 'database', kinds: ['dataModel'] },
    { icon: FileJson, tint: 'config', kinds: ['devForensic', 'perfetto'] },
    { icon: Gamepad2, tint: 'rom', kinds: ['gameData'] },
    { icon: Atom, tint: 'molecule', kinds: ['chemDrawing'] },
    { icon: Stethoscope, tint: 'dicom', kinds: ['healthMessage'] },
    { icon: ShieldCheck, tint: 'certificate', kinds: ['secureData'] },
    { icon: FileVideo, tint: 'video', kinds: ['projectTimeline', 'nukeScript'] },
    { icon: FileText, tint: 'plainText', kinds: ['docMarkup', 'bibliography', 'manSection', 'timetable', 'genealogy', 'embroidery', 'hobbyData'] },
    // Q5-Q7: after the rows that own the extensions they share (`.abc` is music, `.sfc` a ROM, `.rst` markup).
    { icon: Box, tint: 'cad', kinds: ['cae2d'] },
    { icon: Box, tint: 'model3d', kinds: ['dcc'] },
    { icon: FileImage, tint: 'image', kinds: ['embeddedThumb'] },
    // Q8-Q11: after the rows that own the extensions they share (`.wav` and `.dsf` stay audio, `.bdf` keeps the signal icon, `.pdb` stays a molecule, `.trc` `.dat` `.mdf` keep theirs).
    { icon: CircuitBoard, tint: 'circuit', kinds: ['industrial'] },
    { icon: Activity, tint: 'signal', kinds: ['signalInstrument'] },
    { icon: FileImage, tint: 'image', kinds: ['mediaImage2', 'brushTip', 'layoutDoc'] },
    { icon: FileVideo, tint: 'video', kinds: ['projectTree'] },
    { icon: FileAudio, tint: 'audio', kinds: ['audioProject', 'audioProjectShared', 'recomposer'] },
    { icon: FileText, tint: 'plainText', kinds: ['docFormat', 'docFormatShared'] },
    { icon: Type, tint: 'font', kinds: ['glyphFont'] },
    // D2: after the rows that own the extensions they share (`.tif` stays an image, `.h5` a model, `.nc` and `.mat` and `.set` keep theirs, `.gpx` is GPS).
    { icon: FileVideo, tint: 'video', kinds: ['lottie', 'rive', 'svga'] },
    { icon: Music, tint: 'music', kinds: ['guitarPro'] },
    { icon: Database, tint: 'database', kinds: ['duckdbDatabase', 'arrowTable', 'accessDatabase', 'rootFile', 'hdf5', 'logContainer'] },
    { icon: MapIcon, tint: 'geo', kinds: ['geoTiles', 'fileGdb'] },
    { icon: Box, tint: 'cad', kinds: ['cad3d', 'openFoam'] },
    { icon: FileJson, tint: 'config', kinds: ['vegaSpec'] },
    { icon: FileText, tint: 'plainText', kinds: ['typst', 'hwp', 'chm', 'd2'] },
    // W3b: small formats.
    { icon: FileText, tint: 'plainText', kinds: ['script'] },
    { icon: Workflow, tint: 'drawio', kinds: ['twine'] },
    { icon: FileSpreadsheet, tint: 'spreadsheet', kinds: ['ledger', 'scSheet'] },
    { icon: FileCode, tint: 'otherCode', kinds: ['idl'] },
    { icon: FileJson, tint: 'config', kinds: ['protoWire'] },
    { icon: Gamepad2, tint: 'rom', kinds: ['minecraftPack'] },
    { icon: FileImage, tint: 'image', kinds: ['seamly', 'jbig2'] },
    // Text that is more than prose, then prose.
    { icon: Captions, tint: 'subtitle', kinds: ['subtitle'] },
    { icon: FileJson, tint: 'config', kinds: ['plist', 'har', 'unity', 'ui'] },
    { icon: FileCode, tint: 'otherCode', kinds: ['shader'] },
    { icon: FileText, tint: 'plainText', kinds: ['text'] },
];

const matches = (rule: IconRule, name: string, extension: string, kinds: ReadonlySet<FileKind>): boolean =>
    (rule.extensions?.includes(extension) ?? false)
    || (rule.kinds?.some((kind) => kinds.has(kind)) ?? false)
    || (rule.test?.(name) ?? false);

/** The icon for a file named `name`, or null for the plain file icon. */
export const iconRuleFor = (name: string): IconRule | null => {
    const extension = extensionOf(name);
    const kinds = kindsOf(name);
    return ICON_RULES.find((rule) => matches(rule, name, extension, kinds)) ?? null;
};
