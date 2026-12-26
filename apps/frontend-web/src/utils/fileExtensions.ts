/**
 * Extension → file-kind table. The single source of truth for "what is this
 * file", replacing 80-odd hand-written predicates that each re-implemented
 * `name.split('.').pop()?.toLowerCase()`.
 *
 * `utils/fileUtils.ts` still exports the `isXxxFile` names every caller uses;
 * they are one-liners over this table now. Keeping the table separate buys
 * three things the copies could not:
 *
 * - one definition of what "the extension" means (see `extensionOf`),
 * - O(1) lookup through a reverse index instead of a scan per predicate,
 * - the ability to ask which kinds claim an extension, which is what makes
 *   viewer-registry conflicts detectable at all.
 *
 * A row may hold a compound suffix (`nii.gz`, `tar.gz`): a name belongs to
 * the kinds of its longest suffix the table knows, so `brain.nii.gz` is a
 * NIfTI volume and not a gzipped file, and `notes.txt.gz` is gzip
 * (architecture-review-viewer-extensions-2026-10-18.md). A compound suffix
 * therefore names every kind it has (the checkpoint indexes are text too).
 * Kinds a file name decides whole (`pytorch_model.bin`) are in
 * `FILE_NAME_KINDS`. These used to be explicit checks and exclusions in
 * fileUtils.ts, repeated in the viewer registry (`.nii.gz` alone was handled
 * in four places).
 */

/** The last path segment of `name`, lowercased. */
export const basenameOf = (name: string): string => (name.split('/').pop() ?? '').toLowerCase();

/**
 * Every dot-suffix of the name, longest first: `brain.nii.gz` gives `nii.gz`
 * and `gz`. Empty when the name has no dot (`.htaccess` gives `htaccess`).
 */
export const suffixesOf = (name: string): string[] => {
    const parts = basenameOf(name).split('.');
    const suffixes: string[] = [];
    for (let index = 1; index < parts.length; index++) suffixes.push(parts.slice(index).join('.'));
    return suffixes;
};

/**
 * The extension, lowercased, or `''` when the name has no dot at all.
 *
 * A name with no dot has no extension: a file called `png` is not an image.
 * A *leading* dot still counts, because `.htaccess` genuinely is one of the
 * text extensions in the table below.
 */
export const extensionOf = (name: string): string => {
    if (!name || !name.includes('.')) return '';
    return name.split('.').pop()?.toLowerCase() ?? '';
};

export const FILE_KIND_EXTENSIONS = {
    text: [
        'txt', 'md', 'rs', 'py', 'js', 'ts', 'tsx', 'jsx', 'json', 'yml', 'yaml', 'toml', 'sh',
        'css', 'html', 'htm', 'mhtml', 'go', 'rb', 'c', 'cpp', 'cc', 'h', 'hpp', 'sql',
        'xml', 'csv', 'ino', 'log', 'php', 'tlh', 'vbs', 'bat', 'vsh', 'cmd', 'ini', 'htaccess',
        'ps1', 'config', 'ahk', 'kt', 'user', 'list', 'cs', 'asm', 'dat', 'java', 'vb', 'xsd',
        'diff', 'patch', 'tex', 'json5', 'cfg', 'unity', 'prefab', 'anim', 'controller',
        'spriteatlas', 'physicmaterial', 'rendertexture', 'mat', 'asset', 'meta', 'shader',
        'frag', 'fx', 'fxh', 'cginc', 'hdrpterraintoolshader', 'urpterraintoolshader',
        'compute', 'bval', 'bvec', 'cube', 'qml', 'xib', 'storyboard', 'ui', 'dialog',
        'traceevents', 'dwi', 'osu', 'prototxt', 'pbtxt', 'param', 'params', 'tnnproto',
        'jsonl', 'ndjson', 'dot', 'gv', 'adoc', 'asciidoc', 'srt', 'vtt', 'ass', 'ssa', 'lrc',
        'mmd', 'puml', 'plantuml', 'pu',
        // Markdown's other suffixes and Toon: text the editor already highlighted.
        'markdown', 'mdown', 'mkd', 'mkdn', 'toon',
        // Model checkpoints' indexes: JSON, which their longer suffix would
        // otherwise hide (a name has only its longest suffix's kinds).
        'safetensors.index.json', 'bin.index.json',
    ],
    eps: ['eps'],
    torrent: ['torrent'],
    epub: ['epub'],
    gpx: ['gpx'],
    kml: ['kml'],
    kmz: ['kmz'],
    geoJson: ['geojson', 'topojson'],
    shapefile: ['shp'],
    fit: ['fit'],
    image: [
        'ani', 'apng', 'arw', 'avif', 'bmp', 'cr2', 'cr3', 'cur', 'dds', 'dng', 'eps', 'exr', 'gif',
        'hdr', 'heic', 'heif', 'hif', 'icns', 'ico', 'j2c', 'j2k', 'jfif', 'jp2', 'jpc', 'jpe', 'jpeg', 'jpg',
        'jxr', 'jxl', 'ktx', 'ktx2', 'nef', 'orf', 'pam', 'pbm', 'pgm', 'png', 'pnm', 'ppm',
        'psb', 'psd', 'raf', 'rw2', 'svg', 'tga', 'tif', 'tiff', 'wdp', 'webp', 'xbm', 'xcf', 'xpm',
        // A PICO-8 cartridge is a PNG: `fantasyConsole` owns the suffix, so the name must also stay an image.
        'p8.png',
        // S1b: camera RAW the server decodes with ImageMagick (LibRaw). `.dcr` is also a Director file (`projectTree`, sniffed first).
        '3fr', 'dcr', 'erf', 'fff', 'iiq', 'kdc', 'mef', 'mos', 'mrw', 'nrw', 'pef', 'rwl', 'sr2', 'srf', 'srw',
    ],
    // Formats whose EXIF Orientation tag can be rewritten via exiftool — keep in sync
    // with the rows marked `rotate()` in apps/backend-rs/core/src/media_types.rs.
    exifRotatableImage: ['jpg', 'jpeg', 'jpe', 'tif', 'tiff', 'webp', 'png', 'p8.png', 'heic', 'heif', 'hif'],
    xbm: ['xbm'],
    xpm: ['xpm'],
    tga: ['tga'],
    // HEIF (`.hif` is Fujifilm's name for it).
    heic: ['heic', 'heif', 'hif'],
    ani: ['ani'],
    browserViewableImage: ['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'p8.png', 'gif', 'webp', 'bmp', 'svg'],
    audio: [
        'aa', 'aac', 'aax', 'ac3', 'aif', 'aifc', 'aiff', 'alac', 'amr', 'ape', 'au', 'caf',
        'dff', 'dsd', 'dsf', 'dts', 'dtshd', 'eac3', 'f32', 'f64', 'flac', 'gsm', 'it', 'm4a',
        'm4b', 'm4p', 'mka', 'mlp', 'mod', 'mp1', 'mp2', 'mp3', 'mpa', 'mpc', 'oga', 'ogg',
        'oma', 'opus', 'ra', 'ram', 'raw', 'rmi', 's3m', 'shn', 'snd', 'spx', 'tak', 'tta',
        'voc', 'vqf', 'w64', 'wav', 'weba', 'wma', 'wv', 'xm',
    ],
    browserPlayableAudio: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'],
    video: [
        '264', '265', '3g2', '3gp', '3gpp', 'amv', 'asf', 'av1', 'avchd', 'avi', 'bik', 'dav',
        'divx', 'dv', 'dvr-ms', 'evo', 'f4v', 'flc', 'fli', 'flv', 'gifv', 'h264', 'h265',
        'hevc', 'm1v', 'm2t', 'm2ts', 'm2v', 'm4v', 'mjpeg', 'mjpg', 'mkv', 'mk3d', 'mov',
        'mp4', 'mpe', 'mpeg', 'mpg', 'mpv', 'mts', 'mxf', 'nut', 'nsv', 'ogm', 'ogv', 'qt',
        'rm', 'rmvb', 'roq', 'smk', 'swf', 'tod', 'trp', 'ts', 'vob', 'vro', 'webm', 'wm',
        'wmv', 'wtv', 'xvid', 'y4m', 'yuv',
    ],
    midi: ['mid', 'midi'],
    musicXml: ['xml', 'musicxml', 'mxl'],
    // A score in ABC notation (the music engines' scores). `.abc` is also
    // Alembic, a binary 3D scene format nothing here reads: the content tells
    // (Registry `sniff`, `abcScore/abcSniff.ts`).
    abcScore: ['abc'],
    vocaloid: [
        'vsqx', 'vpr', 'vsq', 'ust', 'ustx', 'ccs', 'svp', 's5p', 'dv', 'ppsf', 'tssln',
        'ufdata',
    ],
    // Voice-synthesis projects: A.I.VOICE, A.I.VOICE 2, VOICEVOX, AivisSpeech.
    // None of these is shared with another format.
    voiceProject: ['aieproj', 'aieprojx', 'vvproj', 'aisp'],
    // CeVIO's talk: `.ccs` is also a CeVIO song (`vocaloid`), which the
    // content tells (Registry `sniff`); `.ccst` is a talk track.
    cevioTalk: ['ccs', 'ccst'],
    potentiallyRom: ['bin', 'iso', 'img'],
    psd: ['psd', 'psb'],
    xcf: ['xcf'],
    threeD: [
        'glb', 'gltf', 'obj', 'fbx', 'stl', 'ply', '3ds', '3mf', 'usdz', 'x3d', 'dae', 'pcd',
        'xyz', 'vtk', 'wrl', 'vrm',
        // FreeSurfer surfaces; `.annot` and `.curv` are shared, the 3D sniff takes them by their head.
        'pial', 'inflated', 'smoothwm', 'sphere', 'annot', 'curv',
        // P7a: `.amf` is a tracker module too (`trackerAudio`), so its 3D row is `amf3d` in the Registry; `.x`, `.off`, `.smf` and `.msh` are sniffed there.
        'mqo', 'mqoz', 'x', 'md2', 'md3', 'md5mesh', 'iqm', 'b3d', 'ms3d', 'off', 'smf', 'msh',
        'vtu', 'vtp', 'vti', 'vtr', 'vts', 'vtm', 'pvd', 'gii', 'md5anim',
        // Q5: finite-element meshes; shared with other tools, the 3D sniff takes them by their head.
        'cas', 'unv', 'inp', 'bdf',
    ],
    // P7a: photometric (luminous intensity) data.
    photometric: ['ies', 'ldt'],
    ipynb: ['ipynb'],
    url: ['url'],
    x3d: ['x3d'],
    gCode: ['gcode', 'gc', 'nc', 'ngc'],
    // `.db3` is ROS 2's bag, `.aup3` an Audacity project, `.sut` a Clip Studio brush, `.anki2` an Anki collection: all SQLite.
    sqlite: ['db', 'sqlite', 'sqlite3', 'db3', 'aup3', 'sut', 'anki2'],
    // An Anki deck package (a zip of a SQLite collection); the server reads the cards.
    anki: ['apkg', 'colpkg'],
    // A Zarr store is a folder named `x.zarr`: it opens in the preview from the explorer's folder row, not as a file.
    zarr: ['zarr'],
    // Folders that open as one file (`folderFormats.ts`): a UFO font, an EGI recording, a macOS sparse bundle, a unified log archive, a dSYM, a DaVinci Resolve archive.
    ufo: ['ufo'],
    mff: ['mff'],
    dsym: ['dsym'],
    sparsebundle: ['sparsebundle'],
    logarchive: ['logarchive'],
    dra: ['dra'],
    // The empty `.foam` file that marks an OpenFOAM case (ParaView's).
    openFoam: ['foam'],
    // More folders (`folderFormats.ts`): an Esri File Geodatabase, a LevelDB / RocksDB store, an Agilent MassHunter run.
    fileGdb: ['gdb'],
    kvStore: ['leveldb', 'rocksdb'],
    agilentRun: ['d'],
    // Slide-scanner files whose pictures sit in neighbouring files (MIRAX folder, Hamamatsu JPEGs).
    slideFolder: ['mrxs', 'vms'],
    virtualDisk: ['img', 'iso', 'vhd', 'vmdk', 'vdi', 'qcow2'],
    // Windows executables whose embedded icon is rendered by the thumbnail API
    // (see backend src/common/pe_icon.rs). Kept in sync with THUMBNAIL_EXECUTABLE_EXTENSIONS.
    executableIcon: ['exe'],
    binary: ['bin', 'out', 'exe', 'so', 'dll', 'o', 'obj', 'elf', 'dat', 'class', 'hex'],
    dicom: ['dcm'],
    netpbm: ['pbm', 'pgm', 'ppm', 'pnm'],
    unity: [
        'unity', 'prefab', 'anim', 'controller', 'spriteatlas', 'physicmaterial',
        'rendertexture', 'mat', 'asset', 'meta', 'shader', 'frag', 'fx', 'fxh', 'cginc',
        'hdrpterraintoolshader', 'urpterraintoolshader', 'compute',
    ],
    shader: [
        'shader', 'frag', 'fx', 'fxh', 'cginc', 'hdrpterraintoolshader', 'urpterraintoolshader',
        'compute',
    ],
    wasm: ['wasm'],
    drawio: ['drawio'],
    font: ['woff', 'woff2', 'otf', 'ttf', 'ttc', 'fon', 'eot'],
    vector: ['bval', 'bvec'],
    volume: ['cube'],
    cad: ['stp', 'step', 'iges', 'igs', 'brep', 'brp', 'fcstd'],
    // `.trc` is also a Vector CAN trace and `.sto` a Stockholm alignment: the viewer's sniff (OpenSim's headers) takes them first.
    motionCapture: ['bvh', 'amc', 'c3d', 'trc', 'mot', 'sto', 'osim'],
    splat: ['splat', 'ksplat', 'spz'],
    docMarkup: ['rst', 'rest', 'org', 'wiki', 'mediawiki', 'textile', 'creole', 'pod', 'man', 'texi', 'texinfo', 'docbook', 'dbk', 'abw', 'zabw', 'hwpx', 'enex'],
    manSection: ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'mdoc'],
    bibliography: ['bib', 'ris', 'enw', 'nbib', 'csl'],
    jsonCanvas: ['canvas'],
    mindMap: ['opml', 'mm', 'xmind', 'smmx', 'mmap'],
    xps: ['xps', 'oxps'],
    ui: ['qml', 'xib', 'storyboard', 'ui', 'dialog'],
    trace: ['traceevents'],
    dwi: ['dwi'],
    osu: ['osu'],
    pmx: ['pmx', 'pmd'],
    vmd: ['vmd'],
    vpd: ['vpd'],
    scratch: ['sb3', 'sb2', 'sb'],
    comicArchive: ['cbz', 'cbr', 'cb7', 'cbt'],
    subtitle: ['srt', 'vtt', 'ass', 'ssa', 'lrc'],
    // Formats that are ZIP containers with an embedded flattened preview image
    // (Krita, OpenRaster, iWork, Sketch, Adobe XD, Procreate), plus Clip Studio
    // (.clip embeds a PNG thumbnail in its binary body).
    embeddedPreview: ['kra', 'ora', 'clip', 'pages', 'numbers', 'key', 'sketch', 'xd', 'procreate'],
    swf: ['swf'],
    // Module / tracker formats decodable by libopenmpt (chiptune3)
    trackerAudio: [
        'mod', 'xm', 's3m', 'it', 'mptm', 'mtm', 'med', 'okt', 'ult', '669', 'far', 'stm',
        'dsm', 'gdm', 'imf', 'mt2', 'psm', 'ptm', 'umx', 'dbm', 'digi', 'nst', 'wow', 'amf',
        'ams', 'dmf', 'j2b',
    ],
    // FM-synthesis music: sound-chip drivers and register logs (PMD, FMP, S98,
    // VGM and the game-music families around them, Furnace, voice banks).
    // Every extension here belongs to no other kind, so the viewer can take it
    // by name (fm-music-viewer-2026-11-14.md §4). Left out on purpose: `.pmd`
    // (MikuMikuDance's model, `pmx`), `.pps` (Office, `office`), `.imf` and
    // `.dmf` (trackers, `trackerAudio`; `.dmf` waits for F10 and a sniff on
    // both rows), the banks a song names (`.ppc .p86 .pzi .pvi .pdx .mwi .owi
    // .pwi`), the voice banks other formats use too (`.ins .bnk`), MUCOM88's
    // compiled songs (`.mub`; its MML `.muc` is shared, below).
    fmMusic: [
        // PMD's FMP-family files (`.m`, `.m2` and `.mz` of PMD are shared, below).
        'm26', 'm86',
        // FMP.
        'opi', 'ovi', 'ozi',
        // Register logs.
        'vgm', 'vgz', 's98', 'gym', 'dro', 'xgm',
        // MSX.
        'kss', 'mgs', 'mpk', 'mbm', 'opx',
        // Game consoles and computers.
        'nsf', 'nsfe', 'hes', 'gbs', 'spc', 'ay', 'sap',
        // MNDRV and NRTDRV (F9).
        'mnd', 'nrd',
    ],
    // FM-synthesis music whose extension another format uses too: `.m` is
    // MATLAB and Objective-C, `.m2` is Macaulay2's source, `.mz` is not PMD's
    // alone, `.mdx` is Markdown + JSX, `.syx` is any MIDI system-exclusive
    // dump, `.bgm` is a name games gave to music of every format (MuSICA's, F7: a sniff of the BSAVE file). The viewer takes one only when the head is a PMD song (`.m`, `.m2`,
    // `.mz`: F2d), an MXDRV song or a DX7 bank (F6 and F11 write those
    // sniffs); until then nothing claims `.mdx` and `.syx`, and they open as before.
    // The voice files (F11) have no mark inside and share their names: `.dmp` is a memory dump of Windows too, `.opm` `.tfi` `.y12` have no mark either; the viewer
    // takes one when its length and every field are the format's (voiceFileSniff.ts; the server's sniffs agree: song_text.rs).
    // Furnace's `.fur` and DefleMask's `.dmf` are zlib streams: told by the mark of the unpacked head (furnaceSniff.ts). `.dmf` is X-Tracker's module too (the tracker kind).
    // `.muc` is MUCOM88's MML, and the name of other texts too: the viewer takes one
    // only when its head is MML (mucText.ts, F14c).
    fmMusicShared: ['m', 'm2', 'mz', 'mdx', 'syx', 'bgm', 'muc', 'opm', 'tfi', 'dmp', 'y12', 'fur', 'dmf'],
    email: ['eml', 'mbox'],
    calendar: ['ics'],
    vCard: ['vcf', 'vcard'],
    certificate: ['pem', 'crt', 'cer', 'der', 'csr'],
    parquet: ['parquet'],
    vox: ['vox'],
    dxf: ['dxf'],
    // Adobe Illustrator files are PDF-compatible in most modern versions
    ai: ['ai'],
    playlist: ['m3u', 'm3u8', 'pls', 'cue'],
    // MHTML web archives (multipart/related MIME)
    mhtml: ['mht', 'mhtml'],
    // Outlook messages (CFB container)
    msg: ['msg'],
    excalidraw: ['excalidraw'],
    plist: ['plist'],
    har: ['har'],
    djvu: ['djvu', 'djv'],
    // MPEG-TS / FLV containers playable through mpegts.js (MSE remux).
    // Plain .ts stays TypeScript.
    mpegTsVideo: ['m2ts', 'mts', 'flv'],
    // Vensim system dynamics model (text). Note: .mdl is also used by some binary
    // game model formats; the viewer sniffs the content and falls back to raw text.
    vensimModel: ['mdl'],
    // GDSII IC layout stream
    gds: ['gds', 'gds2', 'gdsii', 'oas', 'oasis'],
    // Q5: 2D CAD, board and CAE files drawn by Cae2dPreview. `rst` (reStructuredText), `sfc` (SNES ROM), `p21` and `dsn` (OrCAD)
    // are shared: the registry sniff takes them by their head. ODB++'s bare `features` is in FILE_NAME_KINDS.
    cae2d: ['jww', 'jwc', 'sfc', 'p21', 'fcm', 'dsn', 'ipc2581', 'cvg', 'rst', 'op2', 'sat', 'sab'],
    // Q6: DCC scenes (DccPreview). `abc` is also an ABC-notation score (`abcScore`): Alembic starts `Ogawa`.
    // `model3.json` and `motion3.json` are compound suffixes, longer than the `json` of text.
    dcc: ['blend', 'usda', 'abc', 'ma', 'mb', 'hip', 'hiplc', 'hipnc', 'bgeo', 'lwo', 'lws', 'mtlx', 'sbs', 'model3.json', 'motion3.json', 'usd', 'usdc'],
    // Q7: the preview image a CAD / design file carries itself (EmbeddedThumbPreview). `pub`, `max`, `fig` and `mxd` are shared and sniffed.
    embeddedThumb: ['max', 'sldprt', 'sldasm', 'slddrw', 'ipt', 'iam', 'idw', 'f3d', 'f3z', 'skp', 'rvt', 'rfa', 'dwg', 'mxd', 'afdesign', 'afphoto', 'afpub', 'fig', 'cdr', 'cmx', 'indd', 'pub', 'graffle', 'fla'],
    // xschem schematic / symbol (text)
    xschem: ['sch', 'sym'],
    // KiCad files whose extension belongs to KiCad alone.
    kicad: ['kicad_pcb', 'kicad_sch', 'kicad_sym', 'kicad_mod', 'kicad_pro', 'kicad_prl'],
    // Extensions several EDA tools share (xschem / KiCad new + legacy / other
    // netlists). The viewer registry's sniffs read the head and pick the viewer;
    // a file none of them takes opens as text.
    edaSchematic: ['sch', 'sym', 'lib', 'net', 'brd', 'lbr'],
    // Value Change Dump: the waveform every Verilog / VHDL simulator writes.
    vcd: ['vcd', 'fst', 'ghw'],
    // Atomic coordinates. `.pdb` is also a Microsoft debug-symbol file and the
    // viewer sniffs for that; `.xyz` stays with the point clouds in `threeD`.
    molecule: ['pdb', 'ent', 'cif', 'mmcif', 'sdf', 'mol', 'mol2', 'pqr', 'gro', 'vasp', 'poscar', 'contcar', 'xdatcar', 'xsf', 'axsf', 'pw'],
    // Life-science files: aligned reads, mass spectra, Bruker NMR raw data, SnapGene / Xdna maps, MD trajectories and quantum-chemistry output.
    // `.nc` is also G-code and NetCDF, `.out` a binary, `.xtc` XTrackCAD: the viewer sniffs for them.
    readAlignment: ['sam', 'bam', 'bai'],
    massSpec: ['mzml', 'mzxml', 'mgf'],
    nmrRaw: ['fid', '1r', '2rr'],
    plasmidMap: ['dna', 'xdna'],
    moleculeSim: ['dcd', 'xtc', 'trr', 'nc', 'lammpstrj', 'fchk', 'wfn', 'wfx', 'molden', 'out'],
    // Nucleotide / protein sequences and GenBank flat files.
    bioSequence: [
        'fasta', 'fa', 'fna', 'faa', 'ffn', 'frn', 'fas', 'fastq', 'fq', 'gb', 'gbk', 'genbank',
    ],
    // Astronomy images and tables. Not `.fit`, which is Garmin FIT above.
    fits: ['fits', 'fts'],
    // SER planetary-imaging video (FireCapture, SharpCap). `.ser` is also a Java serialized object: the viewer sniffs `LUCAM-RECORDER`.
    serVideo: ['ser'],
    // LEGO models: LDraw text, LEGO Digital Designer, BrickLink Studio. `.io` `.mpd` `.ldr` `.lxf` are used for other things too: the viewer sniffs.
    lego: ['ldr', 'mpd', 'io', 'lxf', 'lxfml'],
    // NIfTI brain volumes, also gzipped (the viewer inflates them itself), and
    // NRRD / MetaImage volumes, which the same three-plane viewer reads.
    nifti: ['nii', 'nii.gz', 'nrrd', 'nhdr', 'mha', 'mhd', 'mgh', 'mgz'],
    // Diffusion-MRI streamlines (TrackVis / MRtrix).
    tractography: ['trk', 'tck'],
    // Microscopy images and ophthalmic OCT. `.lif` is also a Life pattern, `.fda` a floppy image and `.fds` a fire simulation input or Famicom disk: the viewer sniffs.
    microscopy: ['czi', 'lif', 'nd2', 'oib', 'oif', 'e2e', 'fda', 'fds', 'xisf', 'svs', 'ndpi', 'scn', 'lsm', 'bif'],
    // Video / audio editing and compositing projects, as a timeline.
    projectTimeline: [
        'prproj', 'fcpxml', 'fcpxmld', 'edl', 'ale', 'otio', 'otioz', 'ymmp', 'kdenlive', 'mlt', 'osp',
        'als', 'alc', 'adg', 'rpp', 'dawproject', 'flp', 'exo',
    ],
    nukeScript: ['nk'],
    colorDecisionList: ['cdl', 'ccc'],
    // Single Gerber / Excellon layers. `.gbr` (GIMP brush) and `.gbs` (Game Boy
    // sound) are shared: the viewer's sniff takes only Gerber text.
    gerberLayer: ['gbr', 'gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gtp', 'gbp', 'gm1', 'gko', 'drl', 'xln'],
    // Circuit and chip-design documents. `asc`, `raw`, `def`, `sdf`, `tap`, `plt`,
    // `epro`, `eprj` are shared with other formats: the sniff decides.
    circuitDoc: [
        'hpgl', 'plt', 'hpg', 'apt', 'cnc', 'tap', 'asc', 'asy', 'raw',
        'cir', 'sp', 'spice', 'spi', 'lef', 'def', 'liberty', 'spef', 'sdf',
        'fzz', 'fzpz', 'fzp', 'epro', 'eprj',
    ],
    // Logic-analyzer captures (sigrok, Saleae). `.sr` is shared with the media table.
    logicCapture: ['sr', 'sal'],
    chemDrawing: ['cdxml', 'cdx', 'mrv', 'rxn', 'smiles', 'smi', 'inchi'],
    sciData: ['sbml', 'cellml', 'sedml', 'omex', 'vot', 'votable', 'hepmc', 'lhe', 'slha'],
    firmwareImage: ['ihex', 'hex', 'srec', 's19', 's28', 's37', 'titxt', 'uf2'],
    fpgaConfig: ['bit', 'sof', 'pof', 'rbf', 'jed', 'svf', 'xsvf'],
    hwDescription: ['svd', 'dts', 'dtsi', 'dtb'],
    automotive: ['dbc', 'arxml', 'a2l', 'blf', 'trc', 'asc', 'fmu'],
    robotModel: ['urdf', 'xacro', 'sdf', 'mjcf'],
    flightLog: ['ulg', 'tlog'],
    // Touchstone S-parameters: `.sNp` for N ports. Not `.s5p`, which is a
    // Synthesizer V project in `vocaloid` above.
    touchstone: ['s1p', 's2p', 's3p', 's4p', 's6p', 's7p', 's8p', 'snp'],
    // Packet captures (libpcap / pcapng).
    pcap: ['pcap', 'pcapng', 'cap'],
    // European Data Format biosignals. `.bdf` is also a bitmap font; the
    // viewer sniffs for that.
    edf: [
        'edf', 'bdf', 'vhdr', 'vmrk', 'eeg', 'gdf', 'xdf', 'hea', 'atr', 'ishne',
        // `.nex` is also a NEXUS tree (phylogeny); `.win` / `.win32` are WIN seismic: the viewer sniffs for them.
        'fif', 'cnt', 'abf', 'smr', 'acq', 'plx', 'nex', 'nex5', 'scp', 'mfer', 'mwf', 'nirs', 'set', 'fdt', 'win', 'win32',
    ],
    // Raster formats the browser cannot decode, read in the page (Image/retro).
    // `.bw` (bigWig) and `.ase` (Adobe ASEF) are shared; the viewer sniffs.
    retroImage: [
        'qoi', 'pcx', 'sgi', 'rgb', 'rgba', 'bw', 'ras', 'sun', 'pict', 'pct', 'iff', 'pi', 'mag', 'mki',
        'pic', 'farbfeld', 'ff', 'pfm', 'cin', 'dpx', 'ase', 'aseprite', 'pyxel', 'piskel', 'ilbm', 'lbm',
    ],
    // P19b: hobby data. `.mmf` (also Yamaha SMAF), `.cp` and `.recipe` are shared; the viewer sniffs.
    genealogy: ['ged', 'gedcom', 'gedx'],
    timetable: ['oud', 'oud2'],
    embroidery: ['dst', 'exp', 'jef', 'sew', 'xxx', 'pes', 'pec', 'vp3', 'hus', 'vip', 'shv'],
    hobbyData: [
        'cook', 'mmf', 'mx2', 'recipe', 'ofx', 'qfx', 'qif', 'mt940', 'camt', 'beancount', 'gnucash',
        'vcs', 'vnt', 'ldif', 'fold', 'cp', 'oxs', 'cal',
    ],
    // P11: sound banks, game / research audio, impulse responses, phonetic annotations.
    // `.bnk` `.acb` `.awb` `.sph` `.avr` `.paf` `.adx` `.ir` `.ki` `.sdir` `.lab` are shared with other formats; the viewers sniff.
    soundBank: ['sf2', 'sf3', 'sfz', 'dls', 'gig', 'nki', 'nkm', 'exs'],
    gameAudio: ['brstm', 'bfstm', 'bcstm', 'adx', 'hca', 'acb', 'awb', 'wem', 'bnk', 'sph', 'nist', 'ircam', 'paf', 'pvf', 'htk', 'avr', 'sd2', 'fsb'],
    impulseResponse: ['ir', 'sdir', 'ki'],
    phoneticAnnotation: ['textgrid', 'eaf', 'lab'],
    // P18: game assets, retro disks, virtual machines. `.mdl` is shared with vensimModel (source-asset sniffs `IDPO`),
    // `.xdf` and `.atr` with edf (retro-archive sniffs a boot sector); `p8.png` is also listed under image.
    gameReport: ['tscn', 'tres', 'godot', 'scn', 'vmt', 'ips', 'bps', 'ups', 'xdelta', 'vcdiff', 'ppf', 'fm2', 'bk2', 'smv', 'vbm', 'm64', 'lmp', 'ovf', 'ova', 'vmx', 'vbox', 'vhdx'],
    tileMap: ['tmx', 'ldtk'],
    retroArchive: ['wad', 'pk3', 'vpk', 'pck', 'd64', 't64', 'adf', 'st', 'msa', 'd88', 'fdi', 'hdm', 'dim', 'xdf', 'atr'],
    voxelModel: ['nbt', 'schem', 'schematic', 'litematic', 'mca'],
    sourceAsset: ['bsp', 'mdl', 'vtf'],
    fantasyConsole: ['p8', 'p8.png', 'tic'],
    // P8b: pictures' neighbours. `.ase` and `.pal` (palette / NES tiles) and `.cube` (LUT / Gaussian cube) are shared; the viewers sniff.
    metafile: ['wmf', 'emf', 'emz', 'cgm'],
    // Q8: EDA, PLC, robot, Simulink, Modelica, ROS bag and XTCE documents. `.mod` (tracker), `.mdl` (Vensim, Half-Life), `.mo` (gettext), `.src`, `.ls`, `.bag`, `.ccsds` are shared: the registry's sniff takes them when the head is this family's.
    industrial: ['schdoc', 'pcbdoc', 'prjpcb', 'intlib', 'bag', 'l5x', 'l5k', 'plcopen', 'jbi', 'src', 'mod', 'ls', 'slx', 'mdl', 'mo', 'xtce', 'ccsds'],
    // Q8: oscilloscope captures and ASAM MDF logs, drawn by the SignalPlot viewer. `.mdf` `.dat` `.trc` `.bin` are shared (an archive, a binary, a CAN or OpenSim trace, a ROM): the sniff decides.
    signalInstrument: ['isf', 'mf4', 'mdf', 'dat', 'trc', 'bin', 'wfm'],
    // Q9: still-image formats of fax, JBIG, MNG/JNG, MediBang and IVF (`.mng` is also in the media list: this viewer takes it first).
    mediaImage2: ['mdp', 'jbg', 'jbig', 'bie', 'g3', 'g4', 'fax', 'mng', 'jng', 'ivf'],
    // Q9: brush tips. `.gbr` is also a Gerber layer: the head decides.
    brushTip: ['abr', 'gih', 'gbr'],
    // Q9: InDesign IDML and Scribus. `.sla` is also an ASCII STL.
    layoutDoc: ['idml', 'sla'],
    // Q9: After Effects, Resolve, Animate and Director project trees. `.dcr` (Kodak RAW) and `.dir` are shared: only a RIFX / XFIR head is this viewer's.
    projectTree: ['aep', 'aepx', 'drp', 'xfl', 'dir', 'dcr'],
    // Q10: DAW sessions, plug-in presets, PSF-family game music and the like, taken unseen.
    audioProject: ['vstpreset', 'aupreset', 'aaf', 'mub', 'bwf', 'amb',
        'psf', 'minipsf', 'psf2', 'minipsf2', 'ssf', 'minissf', 'minidsf', 'gsf', 'minigsf', 'usf', 'miniusf',
        '2sf', 'mini2sf', 'qsf', 'miniqsf', 'snsf', 'minisnsf'],
    // Q10: shared with other formats (`.ptx` / `.pts` point clouds, `.dsf` DSD audio, `.wav`, `.fxp` FoxPro, ...): the head decides, and what is not this family's goes on to the others.
    audioProjectShared: ['song', 'ptx', 'ptf', 'pts', 'dsf', 'fxp', 'fxb', 'vital', 'h2p', 'omf', 'wav', 'wave'],
    recomposer: ['rcp', 'r36', 'g36'],
    // Q11: Ichitaro, XDV, OneNote packages, LRF and PML (taken unseen).
    docFormat: ['jtd', 'jtdc', 'jtt', 'xdv', 'onepkg', 'lrf', 'pml'],
    // Q11: shared with molecules / MSVC (`.pdb`), the text help and others: the head decides.
    docFormatShared: ['pdb', 'prc', 'hlp', 'one', 'lit', 'dvi'],
    // Q11: font files. `.bdf` is also EDF / Nastran, `.fnt` `.afm` `.sfd` `.glyphs` have other uses: the head decides.
    glyphFont: ['bdf', 'pcf', 'fnt', 'pfa', 'pfb', 'afm', 'sfd', 'glyphs'],
    palette: ['aco', 'gpl', 'act', 'ase', 'pal'],
    iccProfile: ['icc', 'icm'],
    stereoPhoto: ['mpo', 'jps', 'pns'],
    livePhoto: ['livp', 'mvimg'],
    tileGraphics: ['chr', 'nam', 'pal'],
    lut: ['cube', '3dl', 'csp', 'look'],
    sliceFile: ['sl1', 'sl1s', 'ctb', 'cbddlp', 'bgcode', 'goo', 'pwmo', 'pwmx', 'pwms', 'pwma', 'pwmb'],
    // P3: genomics. `.vcf` alone is a vCard, so only the gzipped form and BCF are here. `.bw` (bigWig, shared
    // with SGI images), `.bb`, `.maf` and `.sto` are shared; the viewer sniffs.
    genomicsVariant: ['vcf.gz', 'bcf'],
    genomicsTrack: ['bed', 'bedgraph', 'wig', 'bigwig', 'bigbed', 'bb', 'bw', 'gff', 'gff3', 'gtf'],
    phylogeny: ['nwk', 'newick', 'nhx', 'phyloxml', 'nex', 'nexus'],
    msaAlignment: ['aln', 'clustal', 'sto', 'stockholm', 'maf', 'msf'],
    // P4: instrument signals and waveforms. `.spc` (SNES music) and `.las` (LiDAR) are shared; the viewer sniffs.
    signalSanger: ['ab1', 'abi', 'scf'],
    signalFcs: ['fcs', 'lmd'],
    signalJcamp: ['jdx', 'dx', 'jcamp'],
    signalSpc: ['spc'],
    signalSeismic: ['mseed', 'mseed3', 'miniseed', 'seed', 'sac', 'segy', 'sgy'],
    signalWellLog: ['las', 'dlis'],
    // P6: maps and tracks beyond GPX/KML. `.gml`, `.obs`, `.nav`, `.sim`, `.crs`, `.apa` and `.asc` are shared; the viewer sniffs.
    geoExtra: [
        'igc', 'tcx', 'crs', 'pwx', 'hrm', 'nmea', 'nmea0183', 'ubx', 'ais', 'wkt', 'wkb', 'ewkb', 'city.json', 'citygml',
        'gml', 'sim', 'sima', 'apa', 'fgb', 'tle', '3le', 'omm', 'oem', 'rinex', 'rnx', 'obs', 'nav', 'sp3',
    ],
    // Earth science and GIS. `.nc` / `.cdf` (NetCDF-3), `.las`, `.pts` / `.ptx`, `.mid`, `.tab` and `.qml` are shared: the viewer sniffs.
    earthSci: [
        'nc', 'cdf', 'grib', 'grib2', 'grb', 'grb2', 'bufr', 'las', 'e57', 'pts', 'ptx', 'tab', 'mid',
        'lyrx', 'aprx', 'qgz', 'qgs', 'qml', 'qlr', 'bsb', 'kap', 'laz', 'nc4',
    ],
    // Drawn on the map (GeoMap's extra path). `.osm`, `.000`, `.xml` (LandXML only) and `.mif` are shared: the viewer sniffs.
    geoEarth: ['osm', 'osm.pbf', 'o5m', 'mif', 's57', 's101', '000', 'landxml', 'xml'],
    // D2c: map tiles, GeoPackage and GeoTIFF (`.tif` / `.tiff` are also images: the sniff takes only a GeoTIFF with GeoKeys; `.pbf` is also OSM data: only a vector tile).
    geoTiles: ['pmtiles', 'mbtiles', 'mvt', 'pbf', 'gpkg', 'tif', 'tiff', 'geotiff', 'cog'],
    // D2c: building models (IFC) and Rhino (3DM).
    cad3d: ['ifc', '3dm', 'ifczip'],
    demGrid: ['hgt', 'bil', 'flt', 'asc', 'dem'],
    // P17: keys, certificates, configs and rules; `.asc` is shared with demGrid (the viewer sniffs for a PGP armor), `.pub` is not taken.
    secureData: [
        'pfx', 'p12', 'jks', 'keystore', 'bks',
        'crl', 'p7b', 'p7c', 'p7s', 'p7m', 'ocsp',
        'gpg', 'pgp', 'kbx',
        'ppk', 'jwt', 'kdbx', 'kdb', '1pux',
        'ovpn', 'wg', 'lnk', 'desktop', 'webloc',
        'yar', 'yara', 'sigma', 'stix', 'ioc', 'zone',
    ],
    httpCapture: ['saz', 'chls', 'chlsj', 'warc', 'warc.gz'],
    healthMessage: ['hl7', 'cda', 'tnef'],
    // P16: development, build and profile artifacts. `.info` and `.tap` are shared; the viewer sniffs.
    // Q13/V2b: `.jfr` is a flame graph when it carries stacks (a recording without any falls back to the forensic summary in ProfilePreview); `perf.data` is a whole name (FILE_NAME_KINDS).
    profile: ['cpuprofile', 'heapprofile', 'pprof', 'pb.gz', 'folded', 'speedscope.json', 'perf.data', 'jfr'],
    coverage: ['lcov', 'gcov', 'jacoco', 'info'],
    testReport: ['junit', 'trx', 'tap'],
    devArtifact: [
        'spdx', 'cdx.json', 'sbom', 'js.map', 'css.map', 'sourcemap', 'openapi', 'swagger', 'asyncapi', 'graphql', 'gql',
        'tfstate', 'evtx', 'pyc', 'pyo', 'luac', 'beam', 'heapsnapshot', 'tfplan', 'gcda', 'evt', 'gcno',
    ],
    // Statistical / columnar data tables. `.sav` is also a game's save file; the viewer sniffs.
    dataTable: ['avro', 'orc', 'dbf', 'sav', 'zsav', 'por', 'sas7bdat', 'xpt', 'dta', 'arff', 'tsv', 'psv', 'ssv', 'fwf', 'fpt', 'dbt'],
    binaryJson: ['msgpack', 'cbor', 'bson', 'ubjson', 'ubj', 'ion', 'smile', 'flexbuffers'],
    tableau: ['twb', 'twbx'],
    // Board games and puzzles: chess, go, shogi, mahjong, crosswords.
    boardGame: [
        'pgn', 'fen', 'epd', 'sgf', 'ngf', 'gib', 'ugf', 'kif', 'ki2', 'csa', 'jkf', 'sfen', 'usi',
        'mjlog', 'tenhou', 'mjson', 'puz', 'ipuz', 'jpz',
    ],
    pdf: ['pdf'],
    office: [
        'doc', 'docx', 'docm', 'dotx', 'dotm',
        'xls', 'xlsx', 'xlsm', 'xltx', 'xltm', 'xlsb',
        'ppt', 'pptx', 'pptm', 'potx', 'potm', 'ppsx',
        'odt', 'ods', 'odp', 'odf', 'odg', 'ott', 'ots', 'otp',
        'fodt', 'fods', 'fodp', 'pps',
        'vsd', 'vsdx', 'wpd',
        'rtf', 'csv',
        // S1b: WPS Office and Microsoft Works (Collabora reads both by content).
        'wps', 'wpt', 'et', 'ett', 'dps', 'dpt',
    ],
    ebook: ['mobi', 'azw', 'azw3', 'fb2', 'fbz', 'fb2.zip'],
    // Machine-learning model formats Netron can open. The exact file names
    // (`pytorch_model.bin`) are in FILE_NAME_KINDS.
    model: [
        'onnx.data', 'ort.onnx',                       // ONNX external data / ONNX Runtime
        'safetensors.index.json', 'bin.index.json',    // sharded checkpoints' indexes
        'onnx',                                        // ONNX
        'onn', 'onnxtxt', 'ort',                       // ONNX / ONNX Runtime
        'tflite', 'lite', 'tfl',                       // TensorFlow Lite
        'caffemodel', 'prototxt',                      // Caffe
        'h5', 'hd5', 'hdf5', 'keras',                  // Keras
        'weights',                                     // Darknet
        'pdmodel', 'pdiparams', 'pdparams', 'pdopt', 'paddle',  // PaddlePaddle
        'param',                                       // ncnn (generic 'bin' deliberately absent)
        'mnn',                                         // MNN
        'mlmodel', 'mlpackage',                        // Core ML
        'rknn',                                        // RKNN
        'params',                                      // MXNet
        'mindir', 'ms',                                // MindSpore Lite
        'tnnproto', 'tnnmodel',                        // TNN
        'nn',                                          // Barracuda
        'tmfile',                                      // Tengine
        'pb', 'pbtxt', 'meta', 'graphdef', 'pbmm',     // TensorFlow
        'trt', 'trtmodel', 'engine', 'plan',           // TensorRT
        'uff',                                         // UFF
        'safetensors',                                 // Safetensors
        'gguf',                                        // GGUF
        'pt', 'pth', 'ptl', 'pt2', 'pte', 'ckpt', 'chkpt', 'tckpt',  // PyTorch
        'pkl', 'pickle', 'joblib',                     // Pickle / scikit-learn
        'npy', 'npz',                                  // NumPy
        'dlc', 'om', 'xmodel', 'kmodel', 'armnn',
        'mar',                                         // MXNet Model Archive
    ],
    // P12: chord sheets, rhythm-game charts, score tables, CD+G and captions. `.sm .sus .usc .chart` and `.smi .sub .idx .sup` are shared (the viewer sniffs).
    chordPro: ['chordpro', 'cho', 'crd', 'pro'],
    rhythmChart: ['bms', 'bme', 'bml', 'pms', 'bmson', 'ssc', 'tja'],
    rhythmChartShared: ['sm', 'sus', 'usc', 'chart'],
    scoreTable: ['krn', 'mml'],
    cdg: ['cdg'],
    caption: ['scc', 'mcc', 'ttml', 'dfxp', 'sbv', 'kar'],
    captionShared: ['smi', 'sub', 'idx', 'sup'],
    // P14: network graphs and text diagrams. `.gml` and `.gdf` are shared (the viewer sniffs).
    networkGraph: ['graphml', 'gexf', 'gml', 'gdf', 'paj', 'pajek', 'cys', 'cyjs', 'yed'],
    textDiagram: ['dia', 'wavedrom', 'wd', 'ditaa'],
    // `.tar.gz` is an archive, not a single gzipped file.
    archive: [
        'zip', 'tar', 'tgz', 'tar.gz', 'ace', 'lzh', 'lha', 'rar', '7z', 'cab', 'tbz2', 'bz2', 'osz',
        // One compressed file, and a tar compressed with the same (read on the server).
        'zst', 'xz', 'lz4', 'lzma', 'br', 'z', 'tar.zst', 'tzst', 'tar.xz', 'txz', 'tar.lz4', 'tar.lzma', 'tar.br', 'tar.z', 'taz',
        // Packages that are a zip (a CRX has its header in front of it), and a gem and a crate (tars).
        'jar', 'war', 'ear', 'nupkg', 'whl', 'egg', 'vsix', 'xpi', 'crx', 'apk', 'aab', 'ipa', 'msix', 'appx', 'gem', 'crate',
        // Older archives and packages.
        'cpio', 'ar', 'deb', 'rpm', 'pax',
        // W3c: one compressed file (Snappy framed, lzop), an OCI image, optical image catalogues, floppy images (Apple II / CPC / MSX), a self-extracting StuffIt, a compressed ISO (CISO).
        'snappy', 'lzo', 'oci', 'mds', 'ccd', 'dsk', 'woz', 'sea', 'cso',
        // Q15: shell and BinHex archives, ZOO, ARJ, StuffIt, installer packages (a Windows Installer, a macOS xar), and the optical images nobody else claims.
        'shar', 'hqx', 'zoo', 'arj', 'sit', 'msi', 'pkg', 'xar', 'nrg', 'cdi',
        // S1a: file-system images the server lists (`common/archive_stream/fsimage`). `.appimage` is an ELF with a SquashFS behind it, `.snap` a SquashFS.
        'squashfs', 'sqsh', 'snap', 'appimage', 'cramfs', 'romfs', 'ext2', 'ext3', 'ext4', 'fat', 'fat12', 'fat16', 'fat32', 'exfat', 'udf', 'jffs2', 'chd',
        // S1d: disk images (partition tables, then HFS+, APFS, NTFS, WIM; `common/archive_stream/diskimage`).
        'hfs', 'dmg', 'sparseimage', 'apfs', 'ntfs', 'wim', 'esd', 'swm',
    ],
    // Q15: extensions an archive shares with other formats (`.arc` and `.pak` are also game or tool files, `.mdf` is a measurement file, `.iso` and `.img` boot in the emulator): the registry's sniff tells an archive by its head, and the listing reads it on the server.
    sniffedArchive: ['arc', 'pak', 'mdf', 'img', 'iso'],
    // Q12: diagrams, UML, key-value stores, R / MATLAB data, Power BI and Qlik. `.mat` is also Unity's material and plain text, `.uml` PlantUML source and `.lmdb` often a text list: the registry sniff takes them by their head. `data.mdb` (LMDB's file) is a registry file name, not a kind, because `.mdb` is Access.
    dataModel: ['tldr', 'xmi', 'uml', 'mdj', 'lmdb', 'rdata', 'rds', 'rda', 'mat', 'pbix', 'pbit', 'qvd'],
    // Q13: developer / forensic files. `.dmp` `.pdb` `.class` `.map` `.core` `.reg` `.pf` `.asl` are shared; the viewer sniffs. (`.jfr` is in `profile`.)
    devForensic: [
        'dmp', 'mdmp', 'core',
        'pdb', 'map',
        'class', 'dex', 'odex', 'vdex',
        'journal', 'asl',
        'pf', 'reg', 'hive', 'hve', 'mft', 'usn', 'e01',
    ],
    perfetto: ['pftrace', 'perfetto-trace', 'perfetto'],
    // D2a: animation and tablature. `.json` is Lottie only by its head (the sniff); `.gpx` is also GPS Exchange: only Guitar Pro 6's BCFZ / BCFS.
    lottie: ['lottie', 'tgs'],
    rive: ['riv'],
    svga: ['svga'],
    guitarPro: ['gp3', 'gp4', 'gp5', 'gpx', 'gp', 'gp7', 'gp8'],
    // D2b: data engines. `.mdb` / `.eap` only by Jet's mark (`.mdb` is also Mono's debug symbols); `.json` is Vega only by its `$schema`.
    duckdbDatabase: ['duckdb', 'ddb'],
    arrowTable: ['arrow', 'feather', 'arrows', 'ipc'],
    accessDatabase: ['mdb', 'accdb', 'eap', 'eapx'],
    rootFile: ['root'],
    vegaSpec: ['vg.json', 'vl.json', 'vega', 'vegalite'],
    // D2d: HDF5 and its dialects (`.h5` `.hdf5` `.hd5` are also Keras models, `.nc` NetCDF-3 / G-code / Amber, `.mat` Unity / MATLAB v5, `.set` EEGLAB v5: the sniff reads the HDF5 signature), Typst, HWP, CHM, D2 and robot / nanopore containers.
    hdf5: ['h5', 'hd5', 'hdf5', 'nwb', 'snirf', 'h5ad', 'loom', 'fast5', 'cgns', 'ims', 'nc', 'mat', 'set', 'nc4'],
    typst: ['typ'],
    hwp: ['hwp'],
    chm: ['chm'],
    d2: ['d2'],
    logContainer: ['mcap', 'pod5'],
    // Q14: game data. `.3ds` is also 3D Studio, `.sav` SPSS, `.xtc` GROMACS, `.vb` Visual Basic: the registry sniff takes them by their head.
    gameData: [
        'uasset', 'umap', 'uproject', 'uplugin', 'unitypackage', 'unity3d', 'assets', 'bundle', 'ab',
        'rpgmvp', 'png_', 'rvdata2', 'rvdata', 'rxdata', 'lmu', 'ldb', 'lmt',
        'xp3', 'ks', 'tjs', 'rpa', 'rpy', 'nsa', 'sar',
        'nds', '3ds', 'cci', 'cia', 'nsp', 'xci', 'gcm', 'wbfs', 'rvz', 'vb',
        'mcr', 'mcd', 'gci', 'vmp', 'ps2', 'srm', 'sram', 'sav', 'xtc',
        'a26', 'a78', 'lnx', 'pce', 'col', 'vec', 'rom',
    ],
    // Q15: Outlook data files and Outlook for Mac's export; the server reads the folders and messages.
    mailArchive: ['pst', 'ost', 'olm'],
    // W3b: small formats. `.sc` (also Scala / SuperCollider) and `.ion` (also the Ion shell) are shared: the registry sniff takes them by their head.
    script: ['fountain', 'fdx', 'celtx'],
    twine: ['tw', 'twee'],
    ledger: ['ledger', 'hledger'],
    idl: ['proto', 'thrift', 'avsc', 'fbs'],
    protoWire: ['binpb'],
    minecraftPack: ['mcworld', 'mcpack', 'mcaddon'],
    scSheet: ['sc'],
    seamly: ['val', 'vit'],
    jbig2: ['jb2', 'jbig2'],
    // A single gzipped file (`.svgz` too); a compound suffix with a kind of its
    // own (`.tar.gz`, `.nii.gz`) is that kind instead.
    gzip: ['gz', 'svgz'],
} as const satisfies Record<string, readonly string[]>;

export type FileKind = keyof typeof FILE_KIND_EXTENSIONS;

export const FILE_KINDS = Object.keys(FILE_KIND_EXTENSIONS) as FileKind[];

/**
 * Extensions the server may make a thumbnail for: `may_have_thumbnail` in the
 * backend's `core/src/media_types.rs`, the rows of its format table that are
 * images, videos, audio, 3D models or Windows executables (and `.ts`, which
 * its first bytes can make a video). For anything else the thumbnail API
 * answers 415, so asking is a wasted request and a console error every time.
 *
 * A copy rather than a request, so the list and grid need not wait before
 * drawing, and shared pages behave the same. `serverThumbnailExtensions.test.ts`
 * reads the Rust source and fails when the two drift apart.
 */
export const SERVER_THUMBNAIL_EXTENSIONS: ReadonlySet<string> = new Set([
    '264', '265', '3ds', '3g2', '3gp', '3gpp', '3mf', 'aa', 'aac', 'aax', 'ac3', 'aif', 'aifc',
    'aiff', 'alac', 'amr', 'amv', 'ani', 'ape', 'apng', 'arw', 'asf', 'au', 'av1', 'avchd', 'avi', 'avif',
    'bik', 'bmp', 'caf', 'cin', 'cr2', 'cr3', 'cur', 'dae', 'dav', 'dds', 'dff', 'dib', 'divx',
    'dng', 'dpx', 'dsd', 'dsf', 'dts', 'dtshd', 'dv', 'dvr-ms', 'eac3', 'evo', 'exe', 'exr', 'f32',
    'f4v', 'f64', 'farbfeld', 'fbx', 'ff', 'flac', 'flc', 'fli', 'flv', 'gif', 'gifv', 'glb',
    'gltf', 'gsm', 'h264', 'h265', 'hdr', 'heic', 'heif', 'hevc', 'hif', 'icns', 'ico', 'it', 'j2c',
    'j2k', 'jfif', 'jp2', 'jpc', 'jpe', 'jpeg', 'jpg', 'jxl', 'jxr', 'ktx', 'ktx2', 'm1v', 'm2t', 'm2ts',
    'm2v', 'm4a', 'm4b', 'm4p', 'm4v', 'mjpeg', 'mjpg', 'mk3d', 'mka', 'mkv', 'mlp', 'mng', 'mod',
    'mov', 'mp1', 'mp2', 'mp3', 'mp4', 'mpa', 'mpc', 'mpe', 'mpeg', 'mpg', 'mpv', 'mts', 'mxf',
    'nef', 'nsv', 'nut', 'obj', 'oga', 'ogg', 'ogm', 'ogv', 'oma', 'opus', 'orf', 'pam', 'pbm',
    'pcx', 'pfm', 'pgm', 'pic', 'pict', 'ply', 'png', 'pnm', 'ppm', 'psb', 'psd', 'qoi', 'qt',
    'ra', 'raf', 'ram', 'ras', 'raw', 'rgb', 'rgba', 'rm', 'rmi', 'rmvb', 'roq', 'rw2', 's3m',
    'sgi', 'shn', 'smk', 'snd', 'spx', 'sr', 'stl', 'svg', 'swf', 'tak', 'tga', 'tif', 'tiff',
    'tod', 'trp', 'ts', 'tta', 'usdz', 'vob', 'voc', 'vqf', 'vro', 'w64', 'wav', 'wdp', 'weba', 'webm',
    'webp', 'wm', 'wma', 'wmv', 'wtv', 'wv', 'x3d', 'xbm', 'xcf', 'xm', 'xpm', 'xvid', 'y4m',
    'yuv',
    // S1b: camera RAW (`.dcr` only when its head is TIFF, which the server checks).
    '3fr', 'dcr', 'erf', 'fff', 'iiq', 'kdc', 'mef', 'mos', 'mrw', 'nrw', 'pef', 'rwl', 'sr2', 'srf', 'srw',
]);

/** Kinds a file's whole name decides, whatever its suffix. */
export const FILE_NAME_KINDS: Readonly<Record<string, readonly FileKind[]>> = {
    'pytorch_model.bin': ['model', 'binary'],
    'serialized_exported_program.json': ['model', 'text'],
    // P17: no extension (`known_hosts`), and `.dat` belongs to text/binary.
    'known_hosts': ['secureData'],
    // P5: VASP's extension-less structure files are plain text, so `molecule` alone
    'poscar': ['molecule'],
    'contcar': ['molecule'],
    'xdatcar': ['molecule'],
    // Bruker NMR raw data has no extension
    'fid': ['nmrRaw'],
    '1r': ['nmrRaw'],
    '2rr': ['nmrRaw'],
    'winmail.dat': ['healthMessage'],
    // ODB++ layer file (the registry sniffs it: a file merely named `features` is taken only when its head is ODB++)
    'features': ['cae2d'],
    // Q13: Windows forensics files named whole; `perf.data` is Linux perf's recording (its suffix `data` is not a kind)
    'ntuser.dat': ['devForensic'],
    'usrclass.dat': ['devForensic'],
    '$mft': ['devForensic'],
    '$j': ['devForensic'],
    '$usnjrnl': ['devForensic'],
    'perf.data': ['profile'],
};

/** Reverse index, built once: extension → every kind that claims it. */
const KINDS_BY_EXTENSION: ReadonlyMap<string, ReadonlySet<FileKind>> = (() => {
    const index = new Map<string, Set<FileKind>>();
    for (const kind of FILE_KINDS) {
        for (const extension of FILE_KIND_EXTENSIONS[kind]) {
            const existing = index.get(extension);
            if (existing) existing.add(kind);
            else index.set(extension, new Set([kind]));
        }
    }
    return index;
})();

const NO_KINDS: ReadonlySet<FileKind> = new Set();

const KINDS_BY_NAME: ReadonlyMap<string, ReadonlySet<FileKind>> = new Map(
    Object.entries(FILE_NAME_KINDS).map(([name, kinds]) => [name, new Set(kinds)]),
);

/**
 * Every kind of this name: its whole name's (`FILE_NAME_KINDS`), else its
 * longest suffix's that the table knows.
 */
export const kindsOf = (name: string): ReadonlySet<FileKind> => {
    const named = KINDS_BY_NAME.get(basenameOf(name));
    if (named) return named;
    for (const suffix of suffixesOf(name)) {
        const kinds = KINDS_BY_EXTENSION.get(suffix);
        if (kinds) return kinds;
    }
    return NO_KINDS;
};

/** Whether this name belongs to `kind` (`kindsOf`). */
export const hasKind = (name: string, kind: FileKind): boolean => kindsOf(name).has(kind);

/** Whether this name belongs to any of `kinds` (`kindsOf`). */
export const hasAnyKind = (name: string, kinds: readonly FileKind[]): boolean => {
    const claimed = kindsOf(name);
    return kinds.some((kind) => claimed.has(kind));
};

/** What a file is, in the word people use for it: "フォルダ", "PDF", "MP4". */
export const kindLabelOf = (file: { name: string; kind: string }, t: (key: string) => string): string => {
    if (file.kind === 'Directory') return t('explorer.folder');
    const extension = extensionOf(file.name);
    return /^[a-z0-9]{1,8}$/.test(extension) ? extension.toUpperCase() : t('explorer.file');
};
