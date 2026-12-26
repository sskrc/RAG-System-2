//! What the app knows of a file type, by its extension: one row per
//! extension in [`FORMATS`] (architecture-review-ext-info-2026-10-18.md
//! AR-46), and the `Content-Type` it is served as.
//!
//! The photo gallery, the conversions, the thumbnails, the RAG index, the
//! chat's media tools and the metadata extraction each kept their own list
//! of extensions, and a type added to one was another type to the others:
//! a `.flv` was a video to the conversions and nothing to the photo index,
//! the metadata's lists missed formats the converter read. Every list they
//! ask is now a question of the row.

use std::collections::HashMap;
use std::path::Path;

/// What a file's bytes are.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Image,
    Video,
    Audio,
    /// Read as text (the RAG index reads it whole; the explorer opens it in
    /// the editor). `.ts` is TypeScript here, not an MPEG transport stream.
    Text,
    /// A document the RAG index reads through its converter (PDF, Office).
    Document,
    /// A 3D model: a placeholder thumbnail.
    Model,
    /// A Windows program: its icon is the thumbnail (`common::pe_icon`).
    Executable,
    /// A song played by its own engine, as data (a PMD or MDX score, a VGM
    /// register log, an NSF): FM and chip music the viewer plays in the
    /// browser. Not audio: ffmpeg cannot play these as the viewer does (its
    /// libgme leaves out FM's details and PMD, MDX and S98 altogether), so
    /// the server never gives one to ffprobe, ffmpeg or the transcription,
    /// draws no cover art and offers no conversion. The server reads only
    /// the song's words (`song_text`). fm-music-viewer-f12-2026-11-15.md.
    Song,
}

impl Kind {
    /// The media type the photo table, the conversions and the chat name.
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Image => "image",
            Kind::Video => "video",
            Kind::Audio => "audio",
            Kind::Text => "text",
            Kind::Document => "document",
            Kind::Model => "model",
            Kind::Executable => "executable",
            Kind::Song => "song",
        }
    }
}

/// How a type's thumbnail is drawn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Thumb {
    /// Decoded in this process (the `image` crate, or the format's own
    /// decoder: JPEG XR, ICNS).
    Decode,
    /// Drawn by ImageMagick: layered, RAW, vector and other images the
    /// decoders here do not read (HEIC and SVG have their own first).
    ImageMagick,
    /// A frame of the video.
    Frame,
    /// The audio's cover art, when it has one.
    CoverArt,
    /// A placeholder (3D models).
    Placeholder,
    /// The program's embedded icon.
    Icon,
}

/// One extension's row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExtInfo {
    /// Lower case, without the dot.
    pub ext: &'static str,
    pub kind: Kind,
    /// A photo of the gallery: the photo index analyses it, its metadata is
    /// a row of the photo table (the other types' is `inode_rich_metadata`).
    pub photo: bool,
    /// A conversion reads it (ffmpeg; ImageMagick for an image).
    pub convert_in: bool,
    /// Its thumbnail is drawn by ImageMagick.
    pub magick: bool,
    /// A browser and the AI worker's decoder read it as it is. A photo that
    /// is not is analysed through the raster the thumbnail pipeline makes:
    /// the worker's PIL could not open an SVG, and an SVG never got a vector.
    pub browser: bool,
    /// exiftool rewrites its Orientation tag (the rotate gesture).
    pub rotate: bool,
    /// The upscaler reads it.
    pub upscale_in: bool,
    /// An image whose bytes are text too (SVG): the chat reads it as text.
    pub textual: bool,
    /// A photo the browser cannot draw whose whole picture the photo
    /// pipeline makes a full-resolution PNG of (HEIC's high-quality PNG,
    /// `photo_heic_high_quality_enabled`), the viewer's "load the original"
    /// (browser-unreadable-images-2026-12-01.md).
    pub full_png: bool,
}

impl ExtInfo {
    const fn of(ext: &'static str, kind: Kind) -> Self {
        Self {
            ext,
            kind,
            photo: false,
            convert_in: false,
            magick: false,
            browser: false,
            rotate: false,
            upscale_in: false,
            textual: false,
            full_png: false,
        }
    }
    const fn photo(mut self) -> Self {
        self.photo = true;
        self
    }
    const fn convert(mut self) -> Self {
        self.convert_in = true;
        self
    }
    const fn magick(mut self) -> Self {
        self.magick = true;
        self
    }
    const fn browser(mut self) -> Self {
        self.browser = true;
        self
    }
    const fn rotate(mut self) -> Self {
        self.rotate = true;
        self
    }
    const fn upscale(mut self) -> Self {
        self.upscale_in = true;
        self
    }
    const fn text(mut self) -> Self {
        self.textual = true;
        self
    }
    const fn full_png(mut self) -> Self {
        self.full_png = true;
        self
    }

    /// Its bytes are text a reader shows as they are.
    pub fn is_text(&self) -> bool {
        self.kind == Kind::Text || self.textual
    }

    /// How its thumbnail is drawn; `None` for a type that has none.
    pub fn thumb(&self) -> Option<Thumb> {
        Some(match self.kind {
            Kind::Image if self.magick => Thumb::ImageMagick,
            Kind::Image => Thumb::Decode,
            Kind::Video => Thumb::Frame,
            Kind::Audio => Thumb::CoverArt,
            Kind::Model => Thumb::Placeholder,
            Kind::Executable => Thumb::Icon,
            Kind::Text | Kind::Document | Kind::Song => return None,
        })
    }

    /// The photo kind: an image or a video of the gallery.
    pub fn photo_kind(&self) -> Option<Kind> {
        self.photo.then_some(self.kind)
    }

    /// Audio or video, as the RAG index's media stages and the chat's
    /// media tools read it.
    pub fn av_kind(&self) -> Option<Kind> {
        matches!(self.kind, Kind::Audio | Kind::Video).then_some(self.kind)
    }
}

const fn image(ext: &'static str) -> ExtInfo {
    ExtInfo::of(ext, Kind::Image)
}
const fn video(ext: &'static str) -> ExtInfo {
    ExtInfo::of(ext, Kind::Video)
}
const fn audio(ext: &'static str) -> ExtInfo {
    ExtInfo::of(ext, Kind::Audio)
}
const fn text(ext: &'static str) -> ExtInfo {
    ExtInfo::of(ext, Kind::Text)
}
const fn document(ext: &'static str) -> ExtInfo {
    ExtInfo::of(ext, Kind::Document)
}
const fn model(ext: &'static str) -> ExtInfo {
    ExtInfo::of(ext, Kind::Model)
}
const fn executable(ext: &'static str) -> ExtInfo {
    ExtInfo::of(ext, Kind::Executable)
}
const fn song(ext: &'static str) -> ExtInfo {
    ExtInfo::of(ext, Kind::Song)
}

/// Every type the app knows, sorted by extension (a test keeps it so, and
/// one row per extension).
pub const FORMATS: &[ExtInfo] = &[
    video("264").convert(),
    video("265").convert(),
    model("3ds"),
    image("3fr").photo().magick(),
    video("3g2").photo().convert(),
    video("3gp").photo().convert(),
    video("3gpp").photo().convert(),
    model("3mf"),
    audio("aa").convert(),
    audio("aac").convert(),
    audio("aax").convert(),
    audio("ac3").convert(),
    audio("aif").convert(),
    audio("aifc").convert(),
    audio("aiff").convert(),
    audio("alac").convert(),
    audio("amr").convert(),
    video("amv").convert(),
    image("ani").photo(),
    audio("ape").convert(),
    image("apng").photo().convert().magick(),
    image("arw").photo().magick(),
    video("asf").convert(),
    audio("au").convert(),
    video("av1").convert(),
    video("avchd").convert(),
    video("avi").photo().convert(),
    image("avif").photo().convert().magick().upscale(),
    song("ay"),
    text("bash"),
    text("bat"),
    video("bik").convert(),
    image("bmp").photo().convert().browser().upscale(),
    text("c"),
    audio("caf").convert(),
    text("cc"),
    text("cfg"),
    image("cin").convert(),
    text("cmd"),
    text("conf"),
    text("cpp"),
    image("cr2").photo().convert().magick(),
    image("cr3").photo().convert().magick(),
    text("cs"),
    text("css"),
    text("csv"),
    image("cur").photo().convert().magick(),
    model("dae"),
    video("dav").convert(),
    image("dds").photo().convert().upscale().full_png(),
    audio("dff").convert(),
    image("dib").convert(),
    text("diff"),
    video("divx").convert(),
    image("dng").photo().convert().magick(),
    document("doc"),
    document("docx"),
    image("dpx").convert(),
    song("dro"),
    audio("dsd").convert(),
    audio("dsf").convert(),
    audio("dts").convert(),
    audio("dtshd").convert(),
    video("dv").convert(),
    video("dvr-ms").convert(),
    audio("eac3").convert(),
    image("erf").photo().magick(),
    video("evo").convert(),
    executable("exe"),
    image("exr").photo().convert().magick().upscale().full_png(),
    audio("f32").convert(),
    video("f4v").convert(),
    audio("f64").convert(),
    image("farbfeld").convert(),
    model("fbx"),
    image("ff").convert(),
    image("fff").photo().magick(),
    text("fish"),
    audio("flac").convert(),
    video("flc").convert(),
    video("fli").convert(),
    video("flv").convert(),
    song("gbs"),
    image("gif").photo().convert().browser(),
    video("gifv").convert(),
    model("glb"),
    model("gltf"),
    text("go"),
    audio("gsm").convert(),
    song("gym"),
    text("h"),
    video("h264").convert(),
    video("h265").convert(),
    image("hdr").photo().convert(),
    image("heic").photo().convert().magick().rotate().upscale().full_png(),
    image("heif").photo().convert().magick().rotate().upscale().full_png(),
    song("hes"),
    video("hevc").convert(),
    // `.hif` is HEIF as Fujifilm's cameras name it.
    image("hif").photo().convert().magick().rotate().upscale().full_png(),
    text("hpp"),
    text("htm"),
    text("html"),
    image("icns").photo().convert(),
    image("ico").photo().convert().browser(),
    image("iiq").photo().magick(),
    text("ini"),
    audio("it").convert(),
    image("j2c").photo().convert().magick(),
    image("j2k").photo().convert().magick(),
    text("java"),
    image("jfif").photo().convert().browser().upscale(),
    image("jp2").photo().convert().magick(),
    image("jpc").photo().convert().magick(),
    // `.jpe` is JPEG's third registered extension (`image/jpeg`): treated as `.jpeg` is.
    image("jpe").photo().convert().browser().rotate().upscale(),
    image("jpeg").photo().convert().browser().rotate().upscale(),
    image("jpg").photo().convert().browser().rotate().upscale(),
    text("js"),
    text("json"),
    text("jsonl"),
    text("jsx"),
    // Read by ffmpeg's libjxl: the distribution's ImageMagick has no JPEG XL coder.
    image("jxl").photo().convert().upscale().full_png(),
    image("jxr").photo().convert().upscale().full_png(),
    image("kdc").photo().magick(),
    song("kss"),
    image("ktx").photo().convert().magick(),
    image("ktx2").photo().convert().magick(),
    text("log"),
    video("m1v").convert(),
    song("m26"),
    video("m2t").convert(),
    video("m2ts").photo().convert(),
    video("m2v").convert(),
    audio("m4a").convert(),
    audio("m4b").convert(),
    audio("m4p").convert(),
    video("m4v").photo().convert(),
    song("m86"),
    text("markdown"),
    song("mbm"),
    text("md"),
    image("mef").photo().magick(),
    song("mgs"),
    video("mjpeg").convert(),
    video("mjpg").convert(),
    video("mk3d").convert(),
    audio("mka").convert(),
    video("mkv").photo().convert(),
    audio("mlp").convert(),
    song("mnd"),
    image("mng").convert(),
    audio("mod").convert(),
    image("mos").photo().magick(),
    video("mov").photo().convert(),
    audio("mp1").convert(),
    audio("mp2").convert(),
    audio("mp3").convert(),
    video("mp4").photo().convert(),
    audio("mpa").convert(),
    audio("mpc").convert(),
    video("mpe").convert(),
    video("mpeg").convert(),
    video("mpg").convert(),
    song("mpk"),
    video("mpv").convert(),
    image("mrw").photo().magick(),
    video("mts").photo().convert(),
    video("mxf").convert(),
    image("nef").photo().convert().magick(),
    song("nrd"),
    image("nrw").photo().magick(),
    song("nsf"),
    song("nsfe"),
    video("nsv").convert(),
    video("nut").convert(),
    model("obj"),
    document("odp"),
    document("ods"),
    document("odt"),
    audio("oga").convert(),
    audio("ogg").convert(),
    video("ogm").convert(),
    video("ogv").photo().convert(),
    audio("oma").convert(),
    song("opi"),
    audio("opus").convert(),
    song("opx"),
    image("orf").photo().magick(),
    song("ovi"),
    song("ozi"),
    image("pam").photo().convert().magick(),
    text("patch"),
    image("pbm").photo().convert().magick(),
    image("pcx").convert(),
    document("pdf"),
    image("pef").photo().magick(),
    image("pfm").convert(),
    image("pgm").photo().convert().magick(),
    text("php"),
    image("pic").convert(),
    image("pict").convert(),
    model("ply"),
    image("png").photo().convert().browser().rotate().upscale(),
    image("pnm").photo().convert().magick(),
    image("ppm").photo().convert().magick(),
    document("ppt"),
    document("pptx"),
    text("ps1"),
    image("psb").photo().convert().magick(),
    image("psd").photo().convert().magick(),
    text("py"),
    image("qoi").convert(),
    video("qt").convert(),
    audio("ra").convert(),
    image("raf").photo().magick(),
    audio("ram").convert(),
    image("ras").convert(),
    audio("raw").convert(),
    text("rb"),
    image("rgb").convert(),
    image("rgba").convert(),
    video("rm").convert(),
    audio("rmi").convert(),
    video("rmvb").convert(),
    video("roq").convert(),
    text("rs"),
    text("rst"),
    document("rtf"),
    image("rw2").photo().magick(),
    image("rwl").photo().magick(),
    audio("s3m").convert(),
    song("s98"),
    song("sap"),
    text("scss"),
    image("sgi").convert(),
    text("sh"),
    audio("shn").convert(),
    video("smk").convert(),
    audio("snd").convert(),
    song("spc"),
    audio("spx").convert(),
    text("sql"),
    image("sr").convert(),
    image("sr2").photo().magick(),
    image("srf").photo().magick(),
    image("srw").photo().magick(),
    model("stl"),
    image("svg").photo().convert().magick().text(),
    video("swf").convert(),
    audio("tak").convert(),
    text("tex"),
    image("tga").photo().convert(),
    image("tif").photo().convert().browser().rotate().upscale(),
    image("tiff").photo().convert().browser().rotate().upscale(),
    video("tod").convert(),
    text("toml"),
    video("trp").convert(),
    text("ts"),
    text("tsv"),
    text("tsx"),
    audio("tta").convert(),
    text("txt"),
    model("usdz"),
    song("vgm"),
    song("vgz"),
    video("vob").convert(),
    audio("voc").convert(),
    audio("vqf").convert(),
    video("vro").convert(),
    audio("w64").convert(),
    audio("wav").convert(),
    // `.wdp` is JPEG XR as Windows Media Photo named it.
    image("wdp").photo().convert().upscale().full_png(),
    audio("weba").convert(),
    video("webm").photo().convert(),
    image("webp").photo().convert().browser().rotate().upscale(),
    video("wm").convert(),
    audio("wma").convert(),
    video("wmv").photo().convert(),
    video("wtv").convert(),
    audio("wv").convert(),
    model("x3d"),
    image("xbm").photo().convert().magick(),
    image("xcf").photo().convert().magick(),
    song("xgm"),
    document("xls"),
    document("xlsx"),
    audio("xm").convert(),
    text("xml"),
    image("xpm").photo().convert().magick(),
    video("xvid").convert(),
    video("y4m").convert(),
    text("yaml"),
    text("yml"),
    video("yuv").convert(),
    text("zsh"),
];

/// An extension two types share, told apart by the file's first bytes:
/// the name alone gets the extension's row in [`FORMATS`] (none when the
/// other type is one the app does not read), a file whose head
/// [`Self::sniff`] matches gets [`Self::row`].
pub struct SharedExt {
    pub ext: &'static str,
    /// How many of the first bytes the sniff reads.
    pub head: usize,
    sniff: fn(&[u8]) -> bool,
    pub row: ExtInfo,
}

/// - `.abc` is a score in ABC notation (text: what the music engines write,
///   yue2-music-backends-2026-10-29.md §6) or Alembic, a 3D scene's binary
///   interchange format the app does not read. By its name alone it is
///   nothing, so an Alembic file is never read as text; a text with a tune
///   is the score. The explorer tells them apart the same way (`abcSniff.ts`).
/// - `.ts` is TypeScript (its row) or an MPEG transport stream: a video the
///   conversions read and the thumbnails draw a frame of. The explorer tells
///   them apart the same way (`mpegTsSniff.ts`, PA-319).
/// - `.m`, `.m2` and `.mz` are a PMD song (PC-98 FM music, a `Song`) or the
///   source text of MATLAB, Objective-C, Macaulay2 and others. By its name
///   alone a file of these is nothing the app reads; one whose first bytes
///   are laid out as a PMD song is the song. The explorer tells them apart
///   the same way (`pmdSniff.ts`, fm-music-viewer-f12-2026-11-15.md).
/// - `.muc` is MUCOM88's MML (a `Song`: a text with tags and part lines) or any
///   other text that has the extension. By its name alone it is nothing; a text
///   that is made of MML (`song_text::looks_like_muc`) is the song. The explorer
///   tells them apart the same way (`mucText.ts`, fm-music-viewer-f14c-2026-11-15.md).
/// - `.syx` is every MIDI System Exclusive file there is: it is a `Song`
///   when its first message is a voice dump of a Yamaha FM synthesizer
///   (`song_text::looks_like_syx`, the page's `syxSniff.ts`,
///   fm-music-viewer-f14a-2026-11-15.md). `.mdx` (Markdown + JSX or an
///   MXDRV song, `song_text::looks_like_mdx`) and `.bgm` (the name of MuSICA's
///   songs and of the music of every game, `song_text::looks_like_musica`) are
///   told by their bytes the same way (`mdxSniff.ts`, `kssSniff.ts`).
/// - `.fur` (Furnace) and `.dmf` (DefleMask; X-Tracker's modules have the extension too, the tracker player's) are a `Song` when the first 16 bytes of
///   the module, unpacked from its zlib stream, are the mark of one of them (`song_text::furnace_kind`, the page's `furnaceSniff.ts`,
///   fm-music-viewer-f10-2026-11-20.md).
/// - `.opm`, `.tfi`, `.dmp` and `.y12` are an FM voice (VOPM's bank, TFM Music
///   Maker's, DefleMask's preset, Gens KMod's dump: a `Song`, shown and not
///   played) or another type's file: `.dmp` is a memory dump of Windows and
///   of others, `.opm` and `.tfi` and `.y12` have no mark of their own. A file
///   is the voice when it has the format's length and every field in the range
///   the format gives it (`song_text::looks_like_dmp` and its three, the page's
///   `voiceFileSniff.ts`, fm-music-viewer-f11-2026-11-20.md).
/// - `.dcr` is a Kodak camera RAW (a TIFF) or a Director protected movie
///   (RIFX/XFIR; the page's viewer reads it, the server has no row for it): a photo
///   when the file begins as a TIFF, nothing by its name.
pub const SHARED: &[SharedExt] = &[
    SharedExt { ext: "abc", head: ABC_SNIFF_BYTES, sniff: is_abc_head, row: text("abc") },
    SharedExt { ext: "m", head: crate::song_text::PMD_HEAD_BYTES, sniff: crate::song_text::looks_like_pmd, row: song("m") },
    SharedExt { ext: "m2", head: crate::song_text::PMD_HEAD_BYTES, sniff: crate::song_text::looks_like_pmd, row: song("m2") },
    SharedExt { ext: "mz", head: crate::song_text::PMD_HEAD_BYTES, sniff: crate::song_text::looks_like_pmd, row: song("mz") },
    SharedExt { ext: "syx", head: crate::song_text::SYX_HEAD_BYTES, sniff: crate::song_text::looks_like_syx, row: song("syx") },
    SharedExt { ext: "muc", head: crate::song_text::MUC_HEAD_BYTES, sniff: crate::song_text::looks_like_muc, row: song("muc") },
    SharedExt { ext: "mdx", head: crate::song_text::MDX_HEAD_BYTES, sniff: crate::song_text::looks_like_mdx, row: song("mdx") },
    SharedExt { ext: "bgm", head: crate::song_text::BGM_HEAD_BYTES, sniff: crate::song_text::looks_like_musica, row: song("bgm") },
    SharedExt { ext: "fur", head: crate::song_text::FURNACE_HEAD_BYTES, sniff: crate::song_text::looks_like_fur, row: song("fur") },
    SharedExt { ext: "dmf", head: crate::song_text::FURNACE_HEAD_BYTES, sniff: crate::song_text::looks_like_dmf, row: song("dmf") },
    SharedExt { ext: "opm", head: crate::song_text::OPM_HEAD_BYTES, sniff: crate::song_text::looks_like_opm, row: song("opm") },
    SharedExt { ext: "tfi", head: crate::song_text::TFI_HEAD_BYTES, sniff: crate::song_text::looks_like_tfi, row: song("tfi") },
    SharedExt { ext: "dmp", head: crate::song_text::DMP_HEAD_BYTES, sniff: crate::song_text::looks_like_dmp, row: song("dmp") },
    SharedExt { ext: "y12", head: crate::song_text::Y12_HEAD_BYTES, sniff: crate::song_text::looks_like_y12, row: song("y12") },
    SharedExt { ext: "ts", head: MPEG_TS_SNIFF_BYTES, sniff: is_mpeg_ts_head, row: video("ts").convert() },
    SharedExt { ext: "dcr", head: 4, sniff: is_tiff_head, row: image("dcr").photo().magick() },
    SharedExt { ext: "webm", head: WEBM_SNIFF_BYTES, sniff: is_audio_only_webm_head, row: audio("webm").convert() },
];

/// As much of a WebM as its tracks are found in: they come after the header, the seek head and the
/// segment's info, a few hundred bytes in, a Vorbis track's setup a few KB more.
pub const WEBM_SNIFF_BYTES: usize = 64 * 1024;

/// A variable-length integer of EBML at `at`: its value (with the length marker kept for an id,
/// taken off for a size) and how many bytes it took. `None` when the head ends inside it.
fn ebml_vint(head: &[u8], at: usize, keep_marker: bool) -> Option<(u64, usize)> {
    let first = *head.get(at)?;
    let length = first.leading_zeros() as usize + 1;
    if length > 8 {
        return None;
    }
    let bytes = head.get(at..at + length)?;
    let mut value = if keep_marker { u64::from(first) } else { u64::from(first) & (0xFF >> length) };
    for byte in &bytes[1..] {
        value = (value << 8) | u64::from(*byte);
    }
    Some((value, length))
}

/// An element at `at`: its id, where its body starts, and its size (`None`: "unknown", all ones).
fn ebml_element(head: &[u8], at: usize) -> Option<(u64, usize, Option<u64>)> {
    let (id, id_length) = ebml_vint(head, at, true)?;
    let (size, size_length) = ebml_vint(head, at + id_length, false)?;
    let unknown = size == (1u64 << (7 * size_length)) - 1;
    Some((id, at + id_length + size_length, (!unknown).then_some(size)))
}

const EBML_HEADER: u64 = 0x1A45_DFA3;
const EBML_SEGMENT: u64 = 0x1853_8067;
const EBML_TRACKS: u64 = 0x1654_AE6B;
const EBML_CLUSTER: u64 = 0x1F43_B675;
const EBML_TRACK_ENTRY: u64 = 0xAE;
const EBML_TRACK_TYPE: u64 = 0x83;

/// A WebM (Matroska) whose tracks are sound and no picture: a song downloaded as `.webm`, a
/// recording a browser made (`audio/webm`). Read element by element (webm-audio-only-2026-12-15.md):
/// the header, the segment, the elements before its first cluster, the `Tracks` among them and each
/// entry's `TrackType` (1 a video, 2 a sound). Only when the whole of `Tracks` is in the head: one cut
/// may have a video track further on, and the file stays the video its name says. The page tells
/// them apart the same way (`webmSniff.ts`).
pub fn is_audio_only_webm_head(head: &[u8]) -> bool {
    let Some((EBML_HEADER, body, Some(size))) = ebml_element(head, 0) else {
        return false;
    };
    let Some((EBML_SEGMENT, mut at, segment_size)) = ebml_element(head, body.saturating_add(size as usize)) else {
        return false;
    };
    let segment_end = segment_size.map_or(head.len(), |size| at.saturating_add(size as usize).min(head.len()));
    while at < segment_end {
        let Some((id, body, Some(size))) = ebml_element(head, at) else {
            return false;
        };
        let end = body.saturating_add(size as usize);
        match id {
            EBML_CLUSTER => return false,
            EBML_TRACKS if end <= head.len() => return tracks_are_sound_only(&head[body..end]),
            EBML_TRACKS => return false,
            _ => at = end,
        }
    }
    false
}

/// Within `Tracks`: some track a sound, none a video.
fn tracks_are_sound_only(tracks: &[u8]) -> bool {
    let (mut sound, mut picture) = (false, false);
    let mut at = 0;
    while at < tracks.len() {
        let Some((id, body, Some(size))) = ebml_element(tracks, at) else {
            return false;
        };
        let end = body.saturating_add(size as usize);
        if end > tracks.len() {
            return false;
        }
        if id == EBML_TRACK_ENTRY {
            let entry = &tracks[body..end];
            let mut inner = 0;
            while inner < entry.len() {
                let Some((id, body, Some(size))) = ebml_element(entry, inner) else {
                    return false;
                };
                let value_end = body.saturating_add(size as usize);
                if value_end > entry.len() {
                    return false;
                }
                if id == EBML_TRACK_TYPE {
                    let kind = entry[body..value_end].iter().fold(0u64, |value, byte| (value << 8) | u64::from(*byte));
                    sound |= kind == 2;
                    picture |= kind == 1;
                }
                inner = value_end;
            }
        }
        at = end;
    }
    sound && !picture
}

/// A TIFF's first four bytes (`II*\0` or `MM\0*`): what a Kodak `.dcr` camera
/// RAW is, which Director's protected movie (`.dcr`, RIFX or XFIR) is not.
fn is_tiff_head(head: &[u8]) -> bool {
    head.starts_with(b"II*\0") || head.starts_with(b"MM\0*")
}

/// As much as the explorer reads to choose a viewer (`PREVIEW_SNIFF_BYTES`).
/// A score made here is headed by the request that made it (`% rag-music`
/// lines, the lyrics among them), so its `X:` line can come late.
const ABC_SNIFF_BYTES: usize = 64 * 1024;

/// A score in ABC: text, with a line that begins `X:` (a tune's first
/// header field). A head cut before any such line is one still while every
/// line of it is a `%` comment or blank: the request a score made here
/// starts with can outrun the head. Alembic's containers (Ogawa, HDF5) are
/// binary, with NUL bytes from their first few.
fn is_abc_head(head: &[u8]) -> bool {
    if head.contains(&0) {
        return false;
    }
    let text = match std::str::from_utf8(head) {
        Ok(text) => text,
        // The head may end inside a character.
        Err(error) if error.error_len().is_none() => std::str::from_utf8(&head[..error.valid_up_to()]).unwrap_or_default(),
        Err(_) => return false,
    };
    let mut lines: Vec<&str> = text.lines().collect();
    if lines.iter().any(|line| line.starts_with("X:")) {
        return true;
    }
    if head.len() < ABC_SNIFF_BYTES {
        return false;
    }
    // The last line may be cut; the whole ones are asked.
    lines.pop();
    lines.iter().any(|line| line.starts_with('%')) && lines.iter().all(|line| line.starts_with('%') || line.trim().is_empty())
}

/// Three packets of the longest kind.
const MPEG_TS_SNIFF_BYTES: usize = 204 * 3;

/// A transport stream is a run of fixed-size packets that each start with
/// the sync byte 0x47: 188 bytes (broadcast), 192 (Blu-ray / AVCHD, a 4-byte
/// timestamp first) or 204 (with Reed-Solomon parity). Text never has 0x47
/// ('G') at that spacing over the whole head, and at least twice.
fn is_mpeg_ts_head(head: &[u8]) -> bool {
    [(188, 0), (192, 4), (204, 0)].into_iter().any(|(size, lead)| {
        let syncs: Vec<u8> = head.iter().skip(lead).step_by(size).copied().collect();
        syncs.len() >= 2 && syncs.iter().all(|byte| *byte == 0x47)
    })
}

fn shared(extension: &str) -> Option<&'static SharedExt> {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    SHARED.iter().find(|shared| shared.ext == extension)
}

/// The row of a file of `extension` whose first bytes are `head`.
pub fn classify(extension: &str, head: &[u8]) -> Option<&'static ExtInfo> {
    match shared(extension) {
        Some(shared) if (shared.sniff)(head) => Some(&shared.row),
        _ => ext_info(extension),
    }
}

/// How many first bytes [`classify`] needs to decide `extension`: none for
/// an extension one type has.
pub fn head_needed(extension: &str) -> usize {
    shared(extension).map_or(0, |shared| shared.head)
}

/// The row of the file at `path`, of `extension`: the head is read only for
/// an extension two types share. Blocking.
pub fn ext_info_at(extension: &str, path: &Path) -> Option<&'static ExtInfo> {
    let needed = head_needed(extension);
    if needed == 0 {
        return ext_info(extension);
    }
    let mut head = Vec::with_capacity(needed);
    if let Ok(file) = std::fs::File::open(path) {
        use std::io::Read;
        let _ = file.take(needed as u64).read_to_end(&mut head);
    }
    classify(extension, &head)
}

/// [`ext_info_at`], off the runtime's threads when it reads.
pub async fn ext_info_at_async(extension: &str, path: &Path) -> Option<&'static ExtInfo> {
    if head_needed(extension) == 0 {
        return ext_info(extension);
    }
    let (extension, path) = (extension.to_string(), path.to_path_buf());
    tokio::task::spawn_blocking(move || ext_info_at(&extension, &path)).await.ok().flatten()
}

/// Every row a file of `extension` may be: the extension's, and the one
/// its first bytes may make it. For a question asked before the bytes are
/// read ("may it be media", "may it have a thumbnail").
pub fn ext_rows(extension: &str) -> impl Iterator<Item = &'static ExtInfo> {
    ext_info(extension).into_iter().chain(shared(extension).map(|shared| &shared.row))
}

/// The row of `extension` (any case, with or without the dot), as the name
/// alone says it: for an extension two types share, the one [`SHARED`]
/// does not sniff.
pub fn ext_info(extension: &str) -> Option<&'static ExtInfo> {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    FORMATS
        .binary_search_by(|row| row.ext.cmp(extension.as_str()))
        .ok()
        .map(|index| &FORMATS[index])
}

/// The row of the file `name`, by its extension.
#[cfg(test)]
pub fn ext_info_for_name(name: &str) -> Option<&'static ExtInfo> {
    ext_info(&extension_lower(name)?)
}

/// The conversion targets, by what the source is.
pub const CONVERSION_AUDIO_TARGET_FORMATS: &[&str] = &["mp3", "wav", "flac"];
pub const CONVERSION_VIDEO_TARGET_FORMATS: &[&str] = &["mp4", "webm", "gif", "mp3", "wav"];
pub const CONVERSION_IMAGE_TARGET_FORMATS: &[&str] = &["jpg", "png", "webp", "gif"];

/// HEIF's extensions: its primary image is read by heif-thumbnailer.
pub fn is_heif_extension(extension: &str) -> bool {
    matches!(extension.trim_start_matches('.').to_ascii_lowercase().as_str(), "heic" | "heif" | "hif")
}

/// JPEG XR's extensions: read by JxrDecApp.
pub fn is_jpeg_xr_extension(extension: &str) -> bool {
    matches!(extension.trim_start_matches('.').to_ascii_lowercase().as_str(), "jxr" | "wdp")
}

/// A photo of `extension` the photo pipeline makes a full-resolution PNG of
/// (the row's `full_png`).
pub fn has_full_png(extension: &str) -> bool {
    ext_info(extension).is_some_and(|row| row.full_png)
}

pub fn is_exif_rotatable_extension(extension: &str) -> bool {
    ext_info(extension).is_some_and(|row| row.rotate)
}

/// Whether a file of `extension` is text: the RAG index reads it whole,
/// the chat reads and greps it.
pub fn is_text_extension(extension: &str) -> bool {
    ext_info(extension).is_some_and(ExtInfo::is_text)
}

/// Whether a file of `extension` is a document the RAG index and the chat
/// read through the document converter (PDF, Office).
pub fn is_document_extension(extension: &str) -> bool {
    ext_info(extension).is_some_and(|row| row.kind == Kind::Document)
}

pub fn extension_lower(name: &str) -> Option<String> {
    Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
}

/// Types `mime_guess` does not know, or answers wrongly for this app's viewers.
/// Everything else is left to `mime_guess`.
///
/// Kept as the authoritative layer, not a fallback: `mime_guess` maps `.obj` to
/// `application/x-tgif`, `.stl` to `application/vnd.ms-pki.stl`, `.php` to
/// `application/x-httpd-php` and `.bat` to `application/x-msdownload`, none of
/// which is what the 3D and code viewers need.
fn content_type_override(extension: &str) -> Option<&'static str> {
    Some(match extension {
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "ogg" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        // Explicitly "do not guess": these are opaque binaries whose types
        // `mime_guess` may start claiming in a future release.
        "dsf" | "dsd" | "onnx" | "tflite" | "pdmodel" | "mlmodel" | "mlpackage" => {
            "application/octet-stream"
        }
        "mid" | "midi" => "audio/midi",
        // A score in ABC notation, by its name: an Alembic file is served as
        // one too, which no reader of it minds (`SHARED` decides what it is).
        "abc" => "text/vnd.abc",
        "png" => "image/png",
        "jpg" | "jpeg" | "jpe" | "jfif" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "heic" => "image/heic",
        "heif" | "hif" => "image/heif",
        "jxr" | "wdp" => "image/vnd.ms-photo",
        "jxl" => "image/jxl",
        "xbm" => "image/x-xbitmap",
        "xpm" => "image/x-xpixmap",
        "pdf" => "application/pdf",
        "txt" | "log" | "php" => "text/plain",
        "json" => "application/json",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "otf" => "font/otf",
        "ttf" => "font/ttf",
        // App-specific types no registry carries.
        "pmx" | "pmd" => "application/x-mmd-model",
        "vmd" => "application/x-mmd-vmd",
        "vpd" => "application/x-mmd-vpd",
        "sb" | "sb2" | "sb3" => "application/x-scratch",
        "tlh" | "vbs" | "bat" | "vsh" | "cmd" | "ini" | "htaccess" | "ps1" | "config" | "ahk"
        | "kt" | "user" | "list" | "cfg" => "text/plain",
        "pbm" => "image/x-portable-bitmap",
        "pgm" => "image/x-portable-graymap",
        "ppm" => "image/x-portable-pixmap",
        "pnm" => "image/x-portable-anymap",
        // Unity text assets. Lower-cased here on purpose: the lookup key is
        // already lower-cased, so the original `physicMaterial` /
        // `renderTexture` arms could never match.
        "unity" | "prefab" | "anim" | "controller" | "spriteatlas" | "physicmaterial"
        | "rendertexture" | "mat" | "asset" | "meta" => "text/plain",
        "mcmeta" => "application/json",
        "ttc" | "fon" => "font/collection",
        "cs" | "asm" => "text/plain",
        "aac" => "audio/aac",
        "wma" => "audio/x-ms-wma",
        "mpg" => "video/mpeg",
        "mts" | "m2ts" => "video/mp2t",
        "wmv" => "video/x-ms-wmv",
        "7z" => "application/x-7z-compressed",
        "tga" => "image/x-tga",
        "icns" => "image/x-icns",
        "dds" => "image/vnd.ms-dds",
        "hdr" => "image/vnd.radiance",
        "ktx" | "ktx2" => "image/ktx2",
        "3ds" => "application/x-3ds",
        "dae" => "model/vnd.collada+xml",
        "ply" => "model/ply",
        "stl" => "model/stl",
        "obj" => "model/obj",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "3mf" => "model/3mf",
        "usdz" => "model/vnd.usdz+zip",
        "x3d" => "model/x3d+xml",
        "x3dz" => "model/x3d+binary",
        "x3dv" => "model/x3d+vrml",
        "pb" => "application/x-protobuf",
        "keras" | "h5" => "application/x-hdf5",
        _ => return None,
    })
}

/// The `Content-Type` this app serves `name` as, or `None` when no extension
/// claims it (so a caller that stores the value can leave it unset).
///
/// One table for every route. `/api/fs/files/{uuid}` used to carry its own
/// 71-arm `match` while WebDAV, share links and published pages went straight
/// to `mime_guess`, so the same file was served as a previewable type through
/// one route and `application/octet-stream` through another.
pub fn content_type_for_name_opt(name: &str) -> Option<String> {
    let extension = extension_lower(name)?;
    if let Some(mime) = content_type_override(&extension) {
        return Some(mime.to_string());
    }
    mime_guess::from_ext(&extension)
        .first_raw()
        .map(str::to_string)
}

/// [`content_type_for_name_opt`] with the HTTP default for an unknown
/// extension.
pub fn content_type_for_name(name: &str) -> String {
    content_type_for_name_opt(name).unwrap_or_else(|| "application/octet-stream".to_string())
}

/// The photo kind of `extension`: `image` or `video` for a type of the
/// gallery.
pub fn media_kind_for_extension(extension: &str) -> Option<&'static str> {
    ext_info(extension)?.photo_kind().map(Kind::as_str)
}

pub fn media_kind_for_name(name: &str) -> Option<&'static str> {
    extension_lower(name).and_then(|extension| media_kind_for_extension(&extension))
}

/// Whether the photo kind its name gives a file is for its bytes to settle:
/// a name two types share, one of them a photo kind (`.webm`: a video, or
/// sound alone; `media_kind_at`).
pub fn media_kind_by_head(name: &str) -> bool {
    extension_lower(name).is_some_and(|extension| media_kind_for_extension(&extension).is_some() && head_needed(&extension) > 0)
}

/// The photo kind of the file at `path` named `name`: [`media_kind_for_name`],
/// with a name two types share decided by the file's head (`ext_info_at`), so
/// a `.webm` of sound alone is no video (webm-audio-only-remaining-2026-12-15.md
/// R3). Blocking when it reads.
pub fn media_kind_at(name: &str, path: &Path) -> Option<&'static str> {
    let extension = extension_lower(name)?;
    ext_info_at(&extension, path)?.photo_kind().map(Kind::as_str)
}

/// What a conversion reads the file at `path` as (its row, `ext_info_at`).
pub async fn conversion_media_type_at(extension: &str, path: &Path) -> Option<&'static str> {
    ext_info_at_async(extension, path).await.filter(|row| row.convert_in).map(|row| row.kind.as_str())
}

pub fn conversion_target_formats(media_type: &str) -> Option<&'static [&'static str]> {
    match media_type {
        "audio" => Some(CONVERSION_AUDIO_TARGET_FORMATS),
        "video" => Some(CONVERSION_VIDEO_TARGET_FORMATS),
        "image" => Some(CONVERSION_IMAGE_TARGET_FORMATS),
        _ => None,
    }
}

pub fn normalize_conversion_target_format(value: &str) -> Option<String> {
    let normalized = value.trim().trim_start_matches('.').to_ascii_lowercase();
    let normalized = match normalized.as_str() {
        "jpeg" => "jpg",
        other => other,
    };
    if CONVERSION_AUDIO_TARGET_FORMATS.contains(&normalized)
        || CONVERSION_VIDEO_TARGET_FORMATS.contains(&normalized)
        || CONVERSION_IMAGE_TARGET_FORMATS.contains(&normalized)
    {
        return Some(normalized.to_string());
    }
    None
}

pub fn conversion_target_allowed(media_type: &str, target_format: &str) -> bool {
    conversion_target_formats(media_type)
        .map(|formats| formats.contains(&target_format))
        .unwrap_or(false)
}

/// Whether a file of `extension` may have a thumbnail ([`ext_rows`]):
/// whether it does is its row's (`ext_info_at`).
pub fn may_have_thumbnail(extension: &str) -> bool {
    ext_rows(extension).any(|row| row.thumb().is_some())
}

/// Every extension a conversion reads, with what it reads it as.
pub fn conversion_extensions_map() -> HashMap<String, String> {
    FORMATS
        .iter()
        .filter(|row| row.convert_in)
        .map(|row| (row.ext.to_string(), row.kind.as_str().to_string()))
        .collect()
}

pub fn conversion_formats_map() -> HashMap<String, Vec<&'static str>> {
    HashMap::from([
        (
            "audio".to_string(),
            CONVERSION_AUDIO_TARGET_FORMATS.to_vec(),
        ),
        (
            "video".to_string(),
            CONVERSION_VIDEO_TARGET_FORMATS.to_vec(),
        ),
        (
            "image".to_string(),
            CONVERSION_IMAGE_TARGET_FORMATS.to_vec(),
        ),
    ])
}

#[cfg(test)]
mod tests {

    /// webm-audio-only-remaining-2026-12-15.md R3: the photo kind of a `.webm` is its head's.
    #[test]
    fn a_webm_of_sound_alone_has_no_photo_kind_by_its_head() {
        let dir = std::env::temp_dir().join(format!("media-kind-at-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (song, clip) = (dir.join("song.webm"), dir.join("clip.webm"));
        std::fs::write(&song, include_bytes!("../tests/fixtures/webm/opus-only.webm")).unwrap();
        std::fs::write(&clip, include_bytes!("../tests/fixtures/webm/vp9-opus.webm")).unwrap();
        assert!(media_kind_by_head("song.webm") && !media_kind_by_head("song.mp4") && !media_kind_by_head("song.mp3"));
        assert_eq!(media_kind_for_name("song.webm"), Some("video"), "its name alone says video");
        assert_eq!(media_kind_at("song.webm", &song), None);
        assert_eq!(media_kind_at("clip.webm", &clip), Some("video"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// webm-audio-only-2026-12-15.md: the same files the page's `webmSniff.ts` is tried with.
    #[test]
    fn a_webm_of_sound_alone_is_audio_and_any_other_stays_the_video_its_name_says() {
        let opus = include_bytes!("../tests/fixtures/webm/opus-only.webm");
        let vorbis = include_bytes!("../tests/fixtures/webm/vorbis-only.webm");
        let both = include_bytes!("../tests/fixtures/webm/vp9-opus.webm");
        let picture = include_bytes!("../tests/fixtures/webm/video-only.webm");
        let cut = include_bytes!("../tests/fixtures/webm/truncated.webm");
        assert!(is_audio_only_webm_head(opus));
        assert!(is_audio_only_webm_head(vorbis));
        assert!(!is_audio_only_webm_head(both));
        assert!(!is_audio_only_webm_head(picture));
        assert!(!is_audio_only_webm_head(cut));
        assert!(!is_audio_only_webm_head(b""));
        assert!(!is_audio_only_webm_head(b"not a webm at all"));
        // Cut inside the tracks: a video track may follow, so it is not known to be sound alone.
        let tracks = vorbis.windows(4).position(|window| window == [0x16, 0x54, 0xAE, 0x6B]).unwrap();
        assert!(!is_audio_only_webm_head(&vorbis[..tracks + 40]));

        assert_eq!(classify("webm", opus).map(|row| row.kind), Some(Kind::Audio));
        assert!(classify("webm", opus).is_some_and(|row| row.photo_kind().is_none()), "a song is no photo");
        assert_eq!(classify("webm", both).map(|row| row.kind), Some(Kind::Video));
        assert_eq!(classify("webm", cut).map(|row| row.kind), Some(Kind::Video));
        assert_eq!(head_needed("webm"), WEBM_SNIFF_BYTES);
        // By name alone it is still the video, and may be either.
        assert_eq!(ext_info("webm").map(|row| row.kind), Some(Kind::Video));
        assert!(ext_rows("webm").any(|row| row.kind == Kind::Audio));
    }

    /// A head made up to lie about sizes ends the reading; it does not panic or run off the end.
    #[test]
    fn a_webm_head_that_lies_about_its_sizes_is_no_sound() {
        let mut head = vec![0x1A, 0x45, 0xDF, 0xA3, 0x80, 0x18, 0x53, 0x80, 0x67, 0xFF];
        head.extend([0x16, 0x54, 0xAE, 0x6B, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE]);
        assert!(!is_audio_only_webm_head(&head));
        let mut entry = vec![0x1A, 0x45, 0xDF, 0xA3, 0x80, 0x18, 0x53, 0x80, 0x67, 0xFF, 0x16, 0x54, 0xAE, 0x6B, 0x85];
        entry.extend([0xAE, 0x85, 0x83, 0x81, 0x02]);
        assert!(!is_audio_only_webm_head(&entry), "an entry longer than its tracks");
    }
    use super::*;

    /// The lookup is a binary search: the rows are sorted, one per
    /// extension, lower case without a dot.
    #[test]
    fn the_table_has_one_sorted_row_per_extension() {
        for pair in FORMATS.windows(2) {
            assert!(pair[0].ext < pair[1].ext, "{} before {}", pair[0].ext, pair[1].ext);
        }
        for row in FORMATS {
            assert_eq!(row.ext, row.ext.to_ascii_lowercase().trim_start_matches('.'), "{row:?}");
            assert_eq!(ext_info(row.ext), Some(row));
        }
        assert_eq!(ext_info(".JPG").map(|row| row.ext), Some("jpg"));
        assert_eq!(ext_info("zzzz"), None);
    }

    /// A type is one answer to every reader (AR-46): the conversions, the
    /// RAG index and the chat, the thumbnails and the photo gallery read
    /// the same row.
    #[test]
    fn every_reader_reads_the_same_row() {
        // A video to all of them, and no photo of the gallery.
        assert_eq!(ext_info("flv").filter(|row| row.convert_in).map(|row| row.kind), Some(Kind::Video));
        assert_eq!(ext_info("flv").and_then(ExtInfo::av_kind), Some(Kind::Video));
        assert_eq!(ext_info("flv").and_then(ExtInfo::thumb), Some(Thumb::Frame));
        assert_eq!(media_kind_for_extension("flv"), None);
        // `.ts`: TypeScript by its name, nothing to convert or to draw; a
        // transport stream by its bytes. The conversions' list read every
        // one as a video, the index's and the chat's as text.
        assert!(is_text_extension("ts"));
        assert!(!ext_info("ts").is_some_and(|row| row.convert_in));
        assert_eq!(ext_info("ts").and_then(ExtInfo::thumb), None);
        assert!(may_have_thumbnail("ts"));
        let mut stream = vec![0u8; head_needed("ts")];
        for packet in stream.chunks_mut(188) {
            packet[0] = 0x47;
        }
        assert_eq!(classify("ts", &stream).map(|row| (row.kind, row.convert_in)), Some((Kind::Video, true)));
        assert_eq!(classify("ts", b"export const G = 1;\n").map(|row| row.kind), Some(Kind::Text));
        assert_eq!(classify("mp4", b"").map(|row| row.kind), Some(Kind::Video));
        // An image of the gallery whose bytes the chat reads as text.
        assert_eq!(media_kind_for_extension("svg"), Some("image"));
        assert!(is_text_extension("svg"));
        assert!(is_document_extension("docx") && !is_text_extension("docx"));
    }

    /// `.abc`: Alembic by its name (nothing the app reads, so never text),
    /// a score by a text with a tune (yue2-music-backends-2026-10-29.md §6).
    #[test]
    fn an_abc_file_is_a_score_only_by_a_text_with_a_tune() {
        assert_eq!(ext_info("abc"), None);
        assert!(!is_text_extension("abc") && !may_have_thumbnail("abc"));
        assert_eq!(head_needed("ABC"), ABC_SNIFF_BYTES);
        let score = "% rag-music engine: music-gen\n% rag-music lyrics: [verse]\nX:1\nT:\nM:4/4\n";
        assert_eq!(classify("abc", score.as_bytes()).map(|row| (row.kind, row.ext)), Some((Kind::Text, "abc")));
        // A head that ends inside a character.
        let cut = "X:1\nT:\n% サビ".as_bytes();
        assert!(classify("abc", &cut[..cut.len() - 1]).is_some());
        // Alembic's Ogawa container, text with no tune, an `X:` that does not begin a line.
        assert_eq!(classify("abc", b"Ogawa\xff\x00\x00\x00\x00\x00\x00\nX:1\n"), None);
        assert_eq!(classify("abc", b"notes\n"), None);
        assert_eq!(classify("abc", b"see X:1\n"), None);
        // A request longer than the head: comments up to where it was cut.
        let long = format!("% rag-music tags: pop\n{}", "% rag-music lyrics: ラララ\n".repeat(4000));
        assert!(classify("abc", &long.as_bytes()[..ABC_SNIFF_BYTES]).is_some());
        let prose = "a line of prose\n".repeat(5000);
        assert_eq!(classify("abc", &prose.as_bytes()[..ABC_SNIFF_BYTES]), None);
        assert_eq!(classify("abc", &" ".repeat(ABC_SNIFF_BYTES).into_bytes()), None);
        assert_eq!(content_type_for_name("song.abc"), "text/vnd.abc");
    }

    /// A song (FM and chip music, played by the viewer's own engines) is data
    /// to every reader the server has: ffprobe, ffmpeg, the transcription, the
    /// cover art, the conversions and the chat's media tools take audio and
    /// video only, and none of them plays PMD or MDX the way the viewer does
    /// (fm-music-viewer-f12-2026-11-15.md).
    #[test]
    fn a_song_is_data_to_every_reader() {
        let songs: Vec<&ExtInfo> = FORMATS.iter().filter(|row| row.kind == Kind::Song).collect();
        // (the voice files `.opm` `.tfi` `.dmp` `.y12` are SHARED rows: told by their layout)
        assert!(songs.len() >= 25, "{}", songs.len());
        for row in &songs {
            assert!(!row.convert_in && !row.photo && !row.is_text(), "{row:?}");
            assert_eq!((row.thumb(), row.av_kind(), media_kind_for_extension(row.ext)), (None, None, None), "{row:?}");
            assert!(!may_have_thumbnail(row.ext) && !conversion_extensions_map().contains_key(row.ext), "{row:?}");
            assert!(!is_text_extension(row.ext) && !is_document_extension(row.ext), "{row:?}");
            // Served as a file, never as media a browser or a mount would play.
            let mime = content_type_for_name(&format!("song.{}", row.ext));
            assert!(!["audio/", "video/", "image/"].iter().any(|kind| mime.starts_with(kind)), "{} is served as {mime}", row.ext);
        }
        assert_eq!(ext_info_for_name("Stage1.VGM").map(|row| row.kind), Some(Kind::Song));
        assert_eq!(Kind::Song.as_str(), "song");
    }

    /// `.m`, `.m2` and `.mz`: a PMD song by its bytes, nothing by its name.
    /// `.mdx` and `.bgm` are songs by their bytes too (their own test below); `.syx` is a song when its first message is a voice dump.
    #[test]
    fn a_pmd_song_is_told_from_the_sources_that_share_its_extension() {
        const LOFI3: &[u8] = include_bytes!("../../../../scripts/fm-audio/pmd-test/fixtures/LOFI3.M2");
        let matlab = b"% plot\nx = linspace(0, 1);\nplot(x, x.^2);\n";
        for extension in crate::song_text::PMD_EXTENSIONS {
            assert!(shared(extension).is_some(), "{extension}");
            assert_eq!(ext_info(extension), None, "{extension} is nothing by its name");
            assert_eq!(head_needed(extension), crate::song_text::PMD_HEAD_BYTES);
            assert_eq!(classify(extension, LOFI3).map(|row| (row.kind, row.ext)), Some((Kind::Song, extension)));
            assert_eq!(classify(extension, matlab), None, "{extension}");
            assert_eq!(classify(extension, b""), None);
            assert!(!may_have_thumbnail(extension) && !is_text_extension(extension));
            assert_eq!(ext_rows(extension).filter_map(ExtInfo::av_kind).count(), 0);
        }
        assert_eq!(classify("M", LOFI3).map(|row| row.kind), Some(Kind::Song), "any case");
        // A song cut after its first 64 KiB is not one (the engine takes none).
        assert_eq!(classify("m", &vec![0u8; crate::song_text::PMD_HEAD_BYTES]), None);
        for extension in ["pmd", "pps", "imf"] {
            assert!(ext_info(extension).is_none_or(|row| row.kind != Kind::Song), "{extension}");
            assert!(ext_rows(extension).all(|row| row.kind != Kind::Song), "{extension}");
        }
        // `.syx`: a song by a voice dump's header, nothing by its name or by any other SysEx message or text.
        let dump = [0xf0, 0x43, 0x05, 0x09, 0x20, 0x00, 0, 0];
        assert!(shared("syx").is_some() && ext_info("syx").is_none());
        assert_eq!(head_needed("syx"), crate::song_text::SYX_HEAD_BYTES);
        assert_eq!(classify("syx", &dump).map(|row| (row.kind, row.ext)), Some((Kind::Song, "syx")));
        assert_eq!(classify("SYX", &[0xf0, 0x43, 0x00, 0x04, 0x10, 0x00]).map(|row| row.kind), Some(Kind::Song));
        for other in [&b"just text"[..], &[0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7], &[0xf0, 0x43, 0x10, 0x09, 0x20, 0x00], &[0xf0, 0x43, 0x00, 0x09], b""] {
            assert_eq!(classify("syx", other), None, "{other:?}");
        }
        assert!(!may_have_thumbnail("syx") && !is_text_extension("syx"));
        assert_eq!(ext_rows("syx").filter_map(ExtInfo::av_kind).count(), 0);
        // The voice files: a song by their layout, nothing by their names (the tests of song_text.rs hold the sniffs).
        for extension in ["opm", "tfi", "dmp", "y12"] {
            assert!(shared(extension).is_some() && ext_info(extension).is_none(), "{extension}");
            assert_eq!(classify(extension, b"some other file"), None, "{extension}");
        }
        assert_eq!(head_needed("dmp"), crate::song_text::DMP_HEAD_BYTES);
        let mut dmp = vec![11, 2, 1, 3, 5, 4, 2];
        for _ in 0..4 {
            dmp.extend_from_slice(&[1, 40, 31, 10, 4, 7, 0, 1, 3, 2, 0]);
        }
        assert_eq!(classify("DMP", &dmp).map(|row| (row.kind, row.ext)), Some((Kind::Song, "dmp")));
        assert_eq!(classify("dmp", b"MDMP\x93\xa7\x00\x00"), None);
        // `.muc`: MUCOM88's MML by its text, nothing by its name (the tests of song_text.rs hold the sniff).
        // Every shared row of a song is an extension the text is read for (a PMD song's, `.syx`, `.muc`, `.mdx`): `.bgm` has no words in it.
        for row in SHARED.iter().map(|shared| &shared.row).filter(|row| row.kind == Kind::Song && row.ext != "bgm" && (row.ext == "opm" || !crate::song_text::VOICE_FILE_EXTENSIONS.contains(&row.ext)) && row.ext != "fur" && row.ext != "dmf") {
            assert!(crate::song_text::reads_text(row.ext), "{row:?}");
        }
    }

    /// `.mdx` and `.bgm`: a song by their bytes, nothing by their names (`song_text` holds the sniffs).
    #[test]
    fn an_mdx_and_a_bgm_are_songs_only_by_their_bytes() {
        let mut mdx = b"title\r\n\x1a\0".to_vec();
        for _ in 0..10 {
            mdx.extend_from_slice(&20u16.to_be_bytes());
        }
        mdx.extend_from_slice(&[0xf1, 0x00]);
        for extension in ["mdx", "bgm"] {
            assert!(shared(extension).is_some() && ext_info(extension).is_none(), "{extension}");
            assert!(!may_have_thumbnail(extension) && !is_text_extension(extension), "{extension}");
        }
        assert_eq!(classify("mdx", &mdx).map(|row| (row.kind, row.ext)), Some((Kind::Song, "mdx")));
        assert_eq!(classify("MDX", &mdx).map(|row| row.kind), Some(Kind::Song));
        assert_eq!(classify("mdx", b"# Title\n\n<Chart />\n"), None);
        assert_eq!(classify("bgm", &mdx), None);
        assert_eq!(head_needed("mdx"), crate::song_text::MDX_HEAD_BYTES);
        assert_eq!(head_needed("bgm"), crate::song_text::BGM_HEAD_BYTES);
    }

    /// `.muc`: MUCOM88's MML by its text, nothing by its name.
    #[test]
    fn a_muc_text_is_told_from_the_other_texts_that_have_its_extension() {
        const SINGLE: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/single.muc");
        assert!(shared("muc").is_some());
        assert_eq!(ext_info("muc"), None, "nothing by its name");
        assert_eq!(head_needed("muc"), crate::song_text::MUC_HEAD_BYTES);
        assert_eq!(classify("muc", SINGLE).map(|row| (row.kind, row.ext)), Some((Kind::Song, "muc")));
        assert_eq!(classify("MUC", SINGLE).map(|row| row.kind), Some(Kind::Song), "any case");
        assert_eq!(classify("muc", b"# a heading\nsome prose\n"), None);
        assert_eq!(classify("muc", b""), None);
        assert!(!may_have_thumbnail("muc") && !is_text_extension("muc"));
        assert_eq!(ext_rows("muc").filter_map(ExtInfo::av_kind).count(), 0);
        // the compiled MUCOM88 song is not claimed
        assert!(ext_info("mub").is_none_or(|row| row.kind != Kind::Song));
    }

    /// What each flag means holds for its rows: a photo is an image or a
    /// video, a conversion reads media, ImageMagick and the browser are
    /// about images, the rotation and the upscaler about photos.
    #[test]
    fn every_row_s_flags_fit_its_kind() {
        for row in FORMATS {
            let media = matches!(row.kind, Kind::Image | Kind::Video | Kind::Audio);
            assert!(!row.photo || matches!(row.kind, Kind::Image | Kind::Video), "{row:?}");
            assert!(!row.convert_in || media, "{row:?}");
            assert!(!row.magick || row.kind == Kind::Image, "{row:?}");
            assert!(!row.browser || (row.photo && row.kind == Kind::Image), "{row:?}");
            assert!(!row.rotate || (row.photo && row.kind == Kind::Image), "{row:?}");
            assert!(!row.upscale_in || (row.photo && row.kind == Kind::Image), "{row:?}");
            assert!(!row.textual || row.kind == Kind::Image, "{row:?}");
            assert!(!row.full_png || (row.photo && row.kind == Kind::Image && !row.browser), "{row:?}");
            assert_eq!(row.thumb().is_some(), !matches!(row.kind, Kind::Text | Kind::Document | Kind::Song), "{row:?}");
        }
    }

    /// The other names of HEIF and JPEG XR are the same photos: read by the
    /// same decoder, and given the same full-resolution PNG
    /// (browser-unreadable-images-2026-12-01.md).
    #[test]
    fn the_other_names_of_heif_and_jpeg_xr_are_the_same_photos() {
        for (other, name) in [("hif", "heif"), ("wdp", "jxr")] {
            let (other_row, row) = (ext_info(other).unwrap(), ext_info(name).unwrap());
            assert_eq!(ExtInfo { ext: name, ..*other_row }, *row, "{other} is {name}");
        }
        for extension in ["heic", "HEIF", ".hif"] {
            assert!(is_heif_extension(extension) && !is_jpeg_xr_extension(extension), "{extension}");
        }
        for extension in ["jxr", "WDP"] {
            assert!(is_jpeg_xr_extension(extension) && !is_heif_extension(extension), "{extension}");
        }
        let full_png: Vec<&str> = FORMATS.iter().filter(|row| row.full_png).map(|row| row.ext).collect();
        assert_eq!(full_png, ["dds", "exr", "heic", "heif", "hif", "jxl", "jxr", "wdp"]);
        assert!(!has_full_png("jpg") && !has_full_png("png") && has_full_png("JXL"));
        assert_eq!(content_type_for_name("a.hif"), "image/heif");
        assert_eq!(content_type_for_name("a.wdp"), "image/vnd.ms-photo");
    }

    /// The app's own answer must win over `mime_guess` wherever the two
    /// disagree; before the two tables were merged, which one applied depended
    /// on the route the file was fetched through.
    #[test]
    fn overrides_win_over_mime_guess() {
        for (name, expected) in [
            ("model.obj", "model/obj"),               // mime_guess: application/x-tgif
            ("part.stl", "model/stl"),                // vnd.ms-pki.stl
            ("index.php", "text/plain"),              // application/x-httpd-php
            ("run.bat", "text/plain"),                // application/x-msdownload
            ("app.config", "text/plain"),             // application/xml
            ("scene.3ds", "application/x-3ds"),       // image/x-3ds
            ("model.pmx", "application/x-mmd-model"), // unknown to mime_guess
            ("game.sb3", "application/x-scratch"),
            ("track.dsf", "application/octet-stream"),
        ] {
            assert_eq!(content_type_for_name(name), expected, "for {name}");
        }
    }

    /// The point of the merge: extensions only `mime_guess` knows now resolve
    /// on the main file route too, instead of falling to octet-stream.
    #[test]
    fn mime_guess_fills_the_gaps() {
        assert_eq!(content_type_for_name("style.css"), "text/css");
        assert_eq!(content_type_for_name("notes.md"), "text/markdown");
        assert_eq!(content_type_for_name("page.html"), "text/html");
    }

    #[test]
    fn unknown_and_extensionless_names_fall_back() {
        assert_eq!(content_type_for_name("blob.zzzz"), "application/octet-stream");
        assert_eq!(content_type_for_name("README"), "application/octet-stream");
        assert_eq!(content_type_for_name_opt("blob.zzzz"), None);
        assert_eq!(content_type_for_name_opt("README"), None);
    }

    /// Lower-cased lookup: the Unity arms used to be spelled in camelCase and
    /// so could never match, and an upper-cased name must resolve like any
    /// other.
    #[test]
    fn lookup_is_case_insensitive() {
        assert_eq!(content_type_for_name("Rock.physicMaterial"), "text/plain");
        assert_eq!(content_type_for_name("Sky.renderTexture"), "text/plain");
        assert_eq!(content_type_for_name("PHOTO.JPG"), "image/jpeg");
    }

    /// `.dds` was spelled `image/vnd-ms.dds`, which is not a valid media type.
    #[test]
    fn every_override_is_a_well_formed_media_type() {
        let extensions = [
            "mp4", "webm", "ogg", "mp3", "wav", "flac", "dsf", "dsd", "onnx", "tflite", "pdmodel",
            "mlmodel", "mlpackage", "mid", "midi", "abc", "png", "jpg", "jpeg", "jpe", "jfif", "webp", "gif",
            "bmp", "svg", "heic", "heif", "hif", "jxr", "wdp", "jxl", "xbm", "xpm", "pdf", "txt", "log", "php", "json", "ico",
            "woff", "woff2", "otf", "ttf", "pmx", "pmd", "vmd", "vpd", "sb", "sb2", "sb3", "tlh",
            "vbs", "bat", "vsh", "cmd", "ini", "htaccess", "ps1", "config", "ahk", "kt", "user",
            "list", "cfg", "pbm", "pgm", "ppm", "pnm", "unity", "prefab", "anim", "controller",
            "spriteatlas", "physicmaterial", "rendertexture", "mat", "asset", "meta", "mcmeta",
            "ttc", "fon", "cs", "asm", "aac", "wma", "mpg", "mts", "m2ts", "wmv", "7z", "tga",
            "icns", "dds", "hdr", "ktx", "ktx2", "3ds", "dae", "ply", "stl", "obj", "glb", "gltf",
            "3mf", "usdz", "x3d", "x3dz", "x3dv", "pb", "keras", "h5",
        ];
        for extension in extensions {
            let mime = content_type_override(extension)
                .unwrap_or_else(|| panic!("{extension} lost its override"));
            assert!(
                mime.parse::<mime_guess::Mime>().is_ok(),
                "{extension} => {mime} is not a valid media type"
            );
        }
    }
}
