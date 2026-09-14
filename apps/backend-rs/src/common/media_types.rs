use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

pub const PHOTO_IMAGE_EXTENSIONS: &[&str] = &[
    "apng", "arw", "avif", "bmp", "cr2", "cr3", "cur", "dds", "dng", "eps", "exr", "gif", "hdr",
    "heic", "heif", "icns", "ico", "j2c", "j2k", "jfif", "jp2", "jpc", "jpeg", "jpg", "jxr", "jxl",
    "ktx", "ktx2", "nef", "orf", "pam", "pbm", "pgm", "png", "pnm", "ppm", "psb", "psd", "raf",
    "rw2", "svg", "tga", "tif", "tiff", "webp", "xbm", "xcf", "xpm",
];

pub const PHOTO_VIDEO_EXTENSIONS: &[&str] = &[
    "3g2", "3gp", "3gpp", "avi", "m2ts", "m4v", "mkv", "mov", "mp4", "mts", "ogv", "webm", "wmv",
];

pub const CONVERSION_AUDIO_INPUT_EXTENSIONS: &[&str] = &[
    "aa", "aac", "aax", "ac3", "aif", "aifc", "aiff", "alac", "amr", "ape", "au", "caf", "dff",
    "dsd", "dsf", "dts", "dtshd", "eac3", "f32", "f64", "flac", "gsm", "it", "m4a", "m4b", "m4p",
    "mka", "mlp", "mod", "mp1", "mp2", "mp3", "mpa", "mpc", "oga", "ogg", "oma", "opus", "ra",
    "ram", "raw", "rmi", "s3m", "shn", "snd", "spx", "tak", "tta", "voc", "vqf", "w64", "wav",
    "weba", "wma", "wv", "xm",
];

pub const CONVERSION_VIDEO_INPUT_EXTENSIONS: &[&str] = &[
    "264", "265", "3g2", "3gp", "3gpp", "amv", "asf", "av1", "avchd", "avi", "bik", "dav", "divx",
    "dv", "dvr-ms", "evo", "f4v", "flc", "fli", "flv", "gifv", "h264", "h265", "hevc", "m1v",
    "m2t", "m2ts", "m2v", "m4v", "mjpeg", "mjpg", "mkv", "mk3d", "mov", "mp4", "mpe", "mpeg",
    "mpg", "mpv", "mts", "mxf", "nut", "nsv", "ogm", "ogv", "qt", "rm", "rmvb", "roq", "smk",
    "swf", "tod", "trp", "ts", "vob", "vro", "webm", "wm", "wmv", "wtv", "xvid", "y4m", "yuv",
];

pub const CONVERSION_IMAGE_INPUT_EXTENSIONS: &[&str] = &[
    "apng", "avif", "bmp", "cin", "cr2", "cr3", "cur", "dds", "dib", "dng", "dpx", "eps", "exr",
    "farbfeld", "ff", "gif", "hdr", "heic", "heif", "icns", "ico", "j2c", "j2k", "jfif", "jp2",
    "jpc", "jpeg", "jpg", "jxr", "jxl", "ktx", "ktx2", "mng", "nef", "pam", "pbm", "pcx", "pfm",
    "pgm", "pic", "pict", "png", "pnm", "ppm", "psb", "psd", "qoi", "ras", "rgb", "rgba", "sgi",
    "sr", "svg", "tga", "tif", "tiff", "webp", "xbm", "xcf", "xpm",
];

pub const CONVERSION_AUDIO_TARGET_FORMATS: &[&str] = &["mp3", "wav", "flac"];
pub const CONVERSION_VIDEO_TARGET_FORMATS: &[&str] = &["mp4", "webm", "gif", "mp3", "wav"];
pub const CONVERSION_IMAGE_TARGET_FORMATS: &[&str] = &["jpg", "png", "webp", "gif"];

pub const THUMBNAIL_3D_EXTENSIONS: &[&str] = &[
    "glb", "gltf", "obj", "fbx", "stl", "ply", "3ds", "3mf", "usdz", "dae", "x3d",
];

/// Windows PE images whose embedded icon group (icon index 0) is rendered as
/// the thumbnail. See `common::pe_icon`.
pub const THUMBNAIL_EXECUTABLE_EXTENSIONS: &[&str] = &["exe"];

pub const THUMBNAIL_IMAGEMAGICK_EXTENSIONS: &[&str] = &[
    "apng", "arw", "avif", "cr2", "cr3", "cur", "dng", "eps", "exr", "heic", "heif", "j2c", "j2k",
    "jp2", "jpc", "jxl", "ktx", "ktx2", "nef", "orf", "pam", "pbm", "pgm", "pnm", "ppm", "psb",
    "psd", "raf", "rw2", "svg", "xbm", "xcf", "xpm",
];

pub const BROWSER_IMAGE_EXTENSIONS: &[&str] =
    &["jpg", "jpeg", "jfif", "png", "gif", "webp", "bmp", "svg"];
pub const BROWSER_VIDEO_EXTENSIONS: &[&str] = &["mp4", "webm", "ogg", "mov", "mkv"];

/// Formats whose EXIF Orientation tag can be rewritten via exiftool, and for which
/// the full-preview rotate gesture/buttons are shown.
pub const EXIF_ROTATABLE_EXTENSIONS: &[&str] =
    &["jpg", "jpeg", "tif", "tiff", "webp", "png", "heic", "heif"];

pub fn is_exif_rotatable_extension(extension: &str) -> bool {
    contains_extension(EXIF_ROTATABLE_EXTENSIONS, extension)
}

#[derive(Debug, Serialize)]
pub struct MediaCapabilities {
    pub photo: PhotoMediaCapabilities,
    pub thumbnail: ThumbnailCapabilities,
    pub conversion: ConversionCapabilities,
    pub browser: BrowserCapabilities,
}

#[derive(Debug, Serialize)]
pub struct PhotoMediaCapabilities {
    pub image_extensions: Vec<&'static str>,
    pub video_extensions: Vec<&'static str>,
}

#[derive(Debug, Serialize)]
pub struct ThumbnailCapabilities {
    pub image_extensions: Vec<&'static str>,
    pub video_extensions: Vec<&'static str>,
    pub audio_extensions: Vec<&'static str>,
    pub three_d_extensions: Vec<&'static str>,
    pub executable_extensions: Vec<&'static str>,
    pub generated_format: &'static str,
}

#[derive(Debug, Serialize)]
pub struct ConversionCapabilities {
    pub extensions: HashMap<String, String>,
    pub formats: HashMap<String, Vec<&'static str>>,
}

#[derive(Debug, Serialize)]
pub struct BrowserCapabilities {
    pub image_extensions: Vec<&'static str>,
    pub video_extensions: Vec<&'static str>,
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
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "heic" => "image/heic",
        "heif" => "image/heif",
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
/// one route and `application/octet-stream` through another
/// (remaining.md W-7).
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

fn contains_extension(values: &[&str], extension: &str) -> bool {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    values.contains(&extension.as_str())
}

fn push_unique(out: &mut Vec<&'static str>, values: &[&'static str]) {
    for value in values {
        if !out.contains(value) {
            out.push(value);
        }
    }
}

pub fn media_kind_for_extension(extension: &str) -> Option<&'static str> {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    if contains_extension(PHOTO_IMAGE_EXTENSIONS, &extension) {
        return Some("image");
    }
    if contains_extension(PHOTO_VIDEO_EXTENSIONS, &extension) {
        return Some("video");
    }
    None
}

pub fn media_kind_for_name(name: &str) -> Option<&'static str> {
    extension_lower(name).and_then(|extension| media_kind_for_extension(&extension))
}

pub fn conversion_media_type_for_extension(extension: &str) -> Option<&'static str> {
    if contains_extension(CONVERSION_AUDIO_INPUT_EXTENSIONS, extension) {
        return Some("audio");
    }
    if contains_extension(CONVERSION_VIDEO_INPUT_EXTENSIONS, extension) {
        return Some("video");
    }
    if contains_extension(CONVERSION_IMAGE_INPUT_EXTENSIONS, extension) {
        return Some("image");
    }
    None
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

pub fn is_thumbnail_supported_extension(extension: &str) -> bool {
    conversion_media_type_for_extension(extension).is_some()
        || contains_extension(PHOTO_IMAGE_EXTENSIONS, extension)
        || contains_extension(PHOTO_VIDEO_EXTENSIONS, extension)
        || contains_extension(THUMBNAIL_3D_EXTENSIONS, extension)
        || contains_extension(THUMBNAIL_EXECUTABLE_EXTENSIONS, extension)
}

pub fn is_thumbnail_executable_extension(extension: &str) -> bool {
    contains_extension(THUMBNAIL_EXECUTABLE_EXTENSIONS, extension)
}

pub fn is_thumbnail_video_extension(extension: &str) -> bool {
    contains_extension(CONVERSION_VIDEO_INPUT_EXTENSIONS, extension)
        || contains_extension(PHOTO_VIDEO_EXTENSIONS, extension)
}

pub fn is_thumbnail_audio_extension(extension: &str) -> bool {
    contains_extension(CONVERSION_AUDIO_INPUT_EXTENSIONS, extension)
}

pub fn is_thumbnail_3d_extension(extension: &str) -> bool {
    contains_extension(THUMBNAIL_3D_EXTENSIONS, extension)
}

pub fn is_imagemagick_thumbnail_extension(extension: &str) -> bool {
    contains_extension(THUMBNAIL_IMAGEMAGICK_EXTENSIONS, extension)
}

pub fn thumbnail_image_extensions() -> Vec<&'static str> {
    let mut values = Vec::new();
    push_unique(&mut values, PHOTO_IMAGE_EXTENSIONS);
    push_unique(&mut values, CONVERSION_IMAGE_INPUT_EXTENSIONS);
    values
}

pub fn thumbnail_video_extensions() -> Vec<&'static str> {
    let mut values = Vec::new();
    push_unique(&mut values, PHOTO_VIDEO_EXTENSIONS);
    push_unique(&mut values, CONVERSION_VIDEO_INPUT_EXTENSIONS);
    values
}

pub fn conversion_extensions_map() -> HashMap<String, String> {
    let mut extensions = HashMap::new();
    for ext in CONVERSION_AUDIO_INPUT_EXTENSIONS {
        extensions.insert((*ext).to_string(), "audio".to_string());
    }
    for ext in CONVERSION_VIDEO_INPUT_EXTENSIONS {
        extensions.insert((*ext).to_string(), "video".to_string());
    }
    for ext in CONVERSION_IMAGE_INPUT_EXTENSIONS {
        extensions.insert((*ext).to_string(), "image".to_string());
    }
    extensions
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

pub fn media_capabilities() -> MediaCapabilities {
    MediaCapabilities {
        photo: PhotoMediaCapabilities {
            image_extensions: PHOTO_IMAGE_EXTENSIONS.to_vec(),
            video_extensions: PHOTO_VIDEO_EXTENSIONS.to_vec(),
        },
        thumbnail: ThumbnailCapabilities {
            image_extensions: thumbnail_image_extensions(),
            video_extensions: thumbnail_video_extensions(),
            audio_extensions: CONVERSION_AUDIO_INPUT_EXTENSIONS.to_vec(),
            three_d_extensions: THUMBNAIL_3D_EXTENSIONS.to_vec(),
            executable_extensions: THUMBNAIL_EXECUTABLE_EXTENSIONS.to_vec(),
            generated_format: "webp",
        },
        conversion: ConversionCapabilities {
            extensions: conversion_extensions_map(),
            formats: conversion_formats_map(),
        },
        browser: BrowserCapabilities {
            image_extensions: BROWSER_IMAGE_EXTENSIONS.to_vec(),
            video_extensions: BROWSER_VIDEO_EXTENSIONS.to_vec(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The app's own answer must win over `mime_guess` wherever the two
    /// disagree; before the two tables were merged, which one applied depended
    /// on the route the file was fetched through (remaining.md W-7).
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
            "mlmodel", "mlpackage", "mid", "midi", "png", "jpg", "jpeg", "jfif", "webp", "gif",
            "bmp", "svg", "heic", "heif", "xbm", "xpm", "pdf", "txt", "log", "php", "json", "ico",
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
