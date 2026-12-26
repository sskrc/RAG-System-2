/**
 * The extensions whose files a viewer's sniff (`sniffTests.ts`) decides, for the families that share many. They are
 * read with the viewers' table, which has to know that a file is to be looked at before the sniffs, and the parsers
 * they are made of, are loaded.
 */

export const CAE_MESH_SHARED_EXTENSIONS = ['cas', 'unv', 'inp', 'bdf'] as const;

/** The extensions of this family that other formats use too: the sniff below is asked of these only. */
export const RETRO_IMAGE_SNIFF_EXTENSIONS = ['bw', 'rgb', 'rgba', 'ase', 'pic', 'pi', 'ff'] as const;

export const ARCHIVE_SNIFF_EXTENSIONS = ['arc', 'pak', 'mdf', 'img', 'iso'] as const;

/** Game and research audio: taken when the head has the format's own mark. */
export const GAME_AUDIO_SHARED_EXTENSIONS = ['bnk', 'acb', 'awb', 'sph', 'avr', 'paf', 'adx'];

/** Impulse responses: only those that hold a WAVE or AIFF. */
export const IMPULSE_SHARED_EXTENSIONS = ['ir', 'ki', 'sdir'];

/** `.lab` is taken when the head is `start end label` lines. */
export const ANNOTATION_SHARED_EXTENSIONS = ['lab'];

/** Extensions another format uses as well. */
export const CAE2D_SHARED_EXTENSIONS = ['rst', 'sfc', 'p21', 'dsn'] as const;

/** The extensions `sniffDataModel` decides. */
export const DATA_MODEL_SHARED_EXTENSIONS = ['mat', 'uml', 'lmdb', 'mdb'];

/** The extensions `sniffDcc` decides. */
export const DCC_SHARED_EXTENSIONS = ['abc', 'ma', 'mb', 'hip', 'sbs', 'usd', 'usdc'];

/** The extensions `sniffDevForensic` decides. */
export const DEV_FORENSIC_SHARED_EXTENSIONS = ['dmp', 'pdb', 'class', 'map', 'core', 'reg', 'pf', 'asl'];

/** The extensions `sniffDocFormat` decides. */
export const DOC_FORMAT_SHARED_EXTENSIONS = ['pdb', 'prc', 'hlp', 'one', 'lit', 'dvi'];

/** The extensions `sniffGlyphFont` decides. */
export const GLYPH_FONT_SHARED_EXTENSIONS = ['bdf', 'fnt', 'pfa', 'pfb', 'afm', 'sfd', 'glyphs', 'pcf'];

/** Extensions the registry's sniff applies to; the rest of the family is taken unseen. */
export const BIOSIGNAL_SHARED_EXTENSIONS = ['gdf', 'xdf', 'atr', 'nex', 'win', 'win32', 'bdf'];

/** Extensions of the retro-archive row that need the look. The rest (`.pk3`, `.d64`, `.t64`, `.adf`, `.msa`, `.d88`, `.hdm`) are taken unseen. */
export const RETRO_ARCHIVE_SNIFF_EXTENSIONS = ['wad', 'pck', 'vpk', 'st', 'xdf', 'atr', 'dim', 'fdi'] as const;

/** `.bsp` `.mdl` `.vtf`: each by its signature. `.mdl` must be asked before the Vensim row. */
export const SOURCE_ASSET_SNIFF_EXTENSIONS = ['bsp', 'mdl', 'vtf'] as const;

/** The report viewer's extensions that any text or binary could carry: `.scn`, the patches, the binary movies, `.lmp`. */
export const GAME_REPORT_SNIFF_EXTENSIONS = ['scn', 'ips', 'bps', 'ups', 'ppf', 'xdelta', 'vcdiff', 'm64', 'smv', 'vbm', 'lmp'] as const;

/** `.tic` is TIC-80 only when its chunks add up. */
export const FANTASY_SNIFF_EXTENSIONS = ['tic'] as const;

export const GAME_DATA_SNIFF_EXTENSIONS = [
    'uasset', 'umap', 'unitypackage', 'unity3d', 'assets', 'bundle', 'ab', 'rpgmvp', 'png_', 'rvdata2', 'rvdata', 'rxdata', 'lmu', 'ldb', 'lmt', 'xp3', 'rpa', 'nsa', 'sar',
    'nds', '3ds', 'cci', 'cia', 'nsp', 'xci', 'gcm', 'wbfs', 'rvz', 'vb', 'mcr', 'mcd', 'gci', 'vmp', 'ps2', 'srm', 'sram', 'sav', 'xtc',
    'a78', 'lnx', 'col', 'vec', 'rom',
] as const;

/** The extensions the registry's sniff applies to; the others (`nwb`, `snirf`, `h5ad`, ...) are taken unseen. */
export const HDF5_SHARED_EXTENSIONS = ['nc', 'nc4', 'mat', 'set', 'h5', 'hdf5', 'hd5'];

/** The extensions `sniffIndustrial` decides. */
export const INDUSTRIAL_SHARED_EXTENSIONS = ['bag', 'src', 'mod', 'ls', 'mdl', 'mo', 'ccsds'];

export const LEGO_SHARED_EXTENSIONS = ['ldr', 'mpd', 'io', 'lxf', 'lxfml'];

/**
 * Extensions another format uses as well: `.amf` is also a tracker module,
 * `.smf` a Standard MIDI file, `.msh` and `.off` and `.x` are in use for
 * other things, `.annot` is also a text table of annotations. The viewer takes the file only when the head is this format's.
 */
export const MODEL3D_SHARED_EXTENSIONS = ['amf', 'msh', 'x', 'off', 'smf', 'annot', 'curv', ...CAE_MESH_SHARED_EXTENSIONS];

export const SIM_SNIFF_EXTENSIONS = ['nc', 'xtc', 'out'] as const;

/**
 * `.ser` is also a Java serialized object (and other things): SER video begins
 * with the 14 characters `LUCAM-RECORDER`.
 */
export const SER_SHARED_EXTENSIONS = ['ser'];

/** The tile row's shared extensions: `.pal` by its size, `.chr` by not being a Borland BGI font. */
export const TILE_SNIFF_EXTENSIONS = ['pal', 'chr'] as const;
