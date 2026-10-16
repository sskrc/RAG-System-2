use crate::common::inode::Permission;

use crate::common::audit::Attribution;
use axum::body::Body;
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    Json,
};
use futures::stream::{self, StreamExt};
use std::convert::Infallible;
use std::io::Read;
use std::io::Write;
use std::sync::Arc;
use tokio::fs::File;

use super::util::{check_visible, check_writable, extract_uid};
use crate::common::inode::{Acl, FileKind, Inode};
use crate::common::metadata::{RemoveDirOutcome, RenameOutcome, UnlinkOutcome};
use serde::{Deserialize, Serialize};
use tokio_util::io::ReaderStream;
use zip::write::SimpleFileOptions;

#[derive(serde::Serialize)]
pub struct ArchiveEntry {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub last_modified: Option<String>,
    /// The entry's content needs a password. Only ZIP sets it: its name, size
    /// and date are still listed from the central directory, but extracting
    /// it is refused.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub encrypted: bool,
}

#[derive(serde::Serialize)]
pub struct RomDetectionResponse {
    pub is_mame_rom: bool,
    pub system: Option<String>,
    pub confidence: f32,
    pub reason: String,
}

#[derive(Serialize)]
pub struct LinkStatusResponse {
    pub direct_shared: bool,
    pub inherited_shared: bool,
    pub direct_published: bool,
    pub inherited_published: bool,
}

#[derive(Serialize)]
pub struct InodeMetadataResponse {
    #[serde(flatten)]
    pub inode: Inode,
    pub virtual_path: String,
    /// The inode's mtime in nanoseconds. `Inode` serializes times in
    /// milliseconds, which is too coarse to echo back into `rag_index_state`
    /// (the reconcile pass compares nanoseconds); the RAG worker reads this
    /// and returns it with its ack.
    pub mtime_ns: i64,
    /// How this blob was last indexed, when known. Lets the RAG worker skip a
    /// task whose file is unchanged since the last successful run
    /// (efficiency-fixes-2026-09-19.md 段 1).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rag_index_state: Option<crate::common::metadata::RagIndexState>,
}

/// Shape an inode for an API response.
///
/// This used to mint a directory's URL UUID here when it had none, which made
/// every read-only handler take `Database::writer()` — the same single mutex
/// FUSE writes through — and open a `BEGIN IMMEDIATE` transaction per listed
/// subdirectory. Directories are given their UUID where
/// they are created instead: FUSE `mkdir` was the only path that skipped it,
/// and migration 4 backfilled the ones created before that. The synthetic
/// mount-point directories of a multi-backend routing store still have none,
/// exactly as before — they are not persisted anywhere to mint one into.
///
/// `uid` is who the response is for: a folder's size counts the files that
/// uid can see, not the whole subtree (security-review-2026-10-12.md SE-4).
pub(crate) fn inode_for_response(
    state: &super::ApiState,
    inode_arc: &Arc<Inode>,
    uid: u32,
) -> Inode {
    let mut inode = inode_arc.as_ref().clone();
    if needs_recursive_size(state, &inode) {
        inode.size = recursive_sizes(state, &[inode.id], uid)
            .get(&inode.id)
            .copied()
            .unwrap_or(0);
    }
    inode
}

/// [`inode_for_response`] for one caller, who has passed `check_visible`. A
/// directory it sees only because something below it is visible comes
/// without its ACL (who else has rights there), its xattrs (WebDAV
/// properties, SMB attributes) and its subtree size, all of which describe
/// what the caller cannot read (security-review-2026-10-06.md SR-53).
pub(crate) fn inode_for_viewer(state: &super::ApiState, inode_arc: &Arc<Inode>, uid: u32) -> Inode {
    if !super::util::seen_only_through_descendants(state, inode_arc, uid) {
        return inode_for_response(state, inode_arc, uid);
    }
    let mut inode = inode_arc.as_ref().clone();
    inode.acl = Acl::default();
    inode.xattrs.clear();
    inode
}

/// Whether this inode's reported size is the sum of its subtree.
fn needs_recursive_size(state: &super::ApiState, inode: &Inode) -> bool {
    inode.kind == FileKind::Directory
        && state.metadata.get_storage_mode_ino(inode.id)
            == crate::common::inode::StorageMode::Object
}

/// Recursive directory sizes, cached briefly.
///
/// A listing asks for one per subdirectory, and each answer used to be its own
/// subtree walk: 20 top-level directories of 100k files each meant 2 million
/// rows scanned per listing, with nothing cached.
///
/// Two changes, neither of which touches the write path. The store answers all
/// the directories in one query now, and this caches the result for
/// `DIR_SIZE_TTL`. A maintained aggregate table would make the numbers exact
/// and instant, but it would have to be updated in every transaction that
/// changes a size or the tree — including the FUSE write path, which already
/// contends on the single writer mutex (item 4). A displayed folder size being
/// a few seconds stale is the cheaper trade; the size a write is flushed with
/// is itself only refreshed once a second.
///
/// The size is the caller's: an admin's counts every file, anyone else's only
/// the files `check_visible` lets that uid see (SE-4). The cache is keyed by
/// that viewer as well as the directory, so one user's total is never served
/// to another.
fn recursive_sizes(
    state: &super::ApiState,
    inos: &[u64],
    uid: u32,
) -> std::collections::HashMap<u64, u64> {
    use std::collections::HashMap;
    let viewer = (!state.is_admin_uid(uid)).then_some(uid);
    let cache = dir_size_cache();
    let mut out = HashMap::with_capacity(inos.len());
    let mut missing = Vec::new();
    {
        let entries = cache.lock();
        for ino in inos {
            match entries.get(&(viewer, *ino)) {
                Some((computed_at, size)) if computed_at.elapsed() < DIR_SIZE_TTL => {
                    out.insert(*ino, *size);
                }
                _ => missing.push(*ino),
            }
        }
    }
    if missing.is_empty() {
        return out;
    }
    let fresh = match viewer {
        None => state.metadata.get_recursive_sizes(&missing),
        Some(uid) => state.metadata.get_recursive_sizes_visible_to(
            &missing,
            uid,
            super::util::physical_storage_acl_bypass_enabled(),
        ),
    }
    .unwrap_or_default();
    let now = std::time::Instant::now();
    let mut entries = cache.lock();
    if entries.len() > DIR_SIZE_CACHE_MAX {
        entries.retain(|_, (computed_at, _)| computed_at.elapsed() < DIR_SIZE_TTL);
    }
    for ino in missing {
        // Absent from the query means no descendants, which is a size of 0 and
        // worth caching too — an empty directory is the cheap case to repeat.
        let size = fresh.get(&ino).copied().unwrap_or(0);
        entries.insert((viewer, ino), (now, size));
        out.insert(ino, size);
    }
    out
}

/// Short enough that a folder size follows an upload within a refresh, long
/// enough that scrolling a directory does not recompute it.
const DIR_SIZE_TTL: std::time::Duration = std::time::Duration::from_secs(5);
/// Bounded so a walk of a huge tree cannot pin memory; pruned on insert.
const DIR_SIZE_CACHE_MAX: usize = 50_000;

#[allow(clippy::type_complexity)]
fn dir_size_cache() -> &'static parking_lot::Mutex<
    std::collections::HashMap<(Option<u32>, u64), (std::time::Instant, u64)>,
> {
    static CACHE: std::sync::OnceLock<
        parking_lot::Mutex<
            std::collections::HashMap<(Option<u32>, u64), (std::time::Instant, u64)>,
        >,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| parking_lot::Mutex::new(std::collections::HashMap::new()))
}

fn metadata_response(
    state: &super::ApiState,
    inode_arc: &Arc<Inode>,
    uid: u32,
) -> InodeMetadataResponse {
    let inode = inode_for_viewer(state, inode_arc, uid);
    let virtual_path = crate::util::get_full_path(state.metadata.as_ref(), inode.id)
        .unwrap_or_else(|_| {
            if inode.name.is_empty() {
                "/".to_string()
            } else {
                format!("/{}", inode.name)
            }
        });
    let mtime_ns = inode
        .mtime
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0);
    let rag_index_state = inode
        .file_uuid
        .as_deref()
        .and_then(|uuid| state.metadata.get_rag_index_state(uuid).ok().flatten());
    InodeMetadataResponse {
        inode,
        virtual_path,
        mtime_ns,
        rag_index_state,
    }
}

/// Content types that can carry executable script when opened as a top-level
/// document: HTML, and every XML MIME type (WHATWG: `text/xml`,
/// `application/xml`, or any subtype ending in `+xml` -- SVG, XHTML, RSS,
/// Atom, RDF, X3D...), because an XML document can declare the XHTML namespace
/// and run `<script>`. Raw user files of these types must not run with the
/// app's origin, otherwise a shared file becomes stored XSS against everyone
/// who can view it.
pub(crate) fn is_active_content_type(content_type: &str) -> bool {
    let base = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if matches!(base.as_str(), "text/html" | "text/xml" | "application/xml") {
        return true;
    }
    base.split_once('/')
        .is_some_and(|(_, subtype)| subtype.ends_with("+xml"))
}

/// The guard for raw user bytes served inline on the app origin. Every route
/// that answers with a user file's own bytes and a Content-Type derived from
/// its name goes through this (published pages through
/// [`guard_user_content_with`]); a route that builds its own response and
/// skips it serves stored XSS. `nosniff` stops browsers from upgrading e.g.
/// text/plain to HTML; for active content a `sandbox` CSP puts the document
/// in an opaque origin so its scripts cannot use the viewer's session cookie.
/// Has no effect on <img>/<video>/fetch uses.
pub(crate) fn guard_user_content(
    builder: axum::http::response::Builder,
    content_type: &str,
) -> axum::http::response::Builder {
    guard_user_content_with(builder, content_type, "sandbox")
}

/// [`guard_user_content`] with a caller-chosen sandbox policy. Published pages
/// pass one that still allows scripts and forms, just never `allow-same-origin`.
pub(crate) fn guard_user_content_with(
    builder: axum::http::response::Builder,
    content_type: &str,
    sandbox_csp: &str,
) -> axum::http::response::Builder {
    let builder = builder.header("X-Content-Type-Options", "nosniff");
    if is_active_content_type(content_type) {
        builder.header("Content-Security-Policy", sandbox_csp)
    } else {
        builder
    }
}

/// The type a user's file is served as on the app's own origin. Scripts go
/// out as text: with `nosniff` a browser then refuses to run them, so no page
/// of this origin can load a user's `.js` as a script — which is also what a
/// `script-src 'self'` policy would otherwise let through (PA-193). Published
/// pages, on their own sandboxed policy, still serve scripts as scripts.
pub(crate) fn served_content_type(mime_type: &str) -> String {
    let base = mime_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let script = matches!(
        base.as_str(),
        "text/javascript"
            | "application/javascript"
            | "application/x-javascript"
            | "text/ecmascript"
            | "application/ecmascript"
    );
    if script {
        "text/plain; charset=utf-8".to_string()
    } else {
        utf8_content_type(mime_type)
    }
}

fn utf8_content_type(mime_type: &str) -> String {
    if mime_type.starts_with("text/")
        || mime_type == "application/json"
        || mime_type == "application/xml"
        || mime_type == "application/javascript"
    {
        format!("{mime_type}; charset=utf-8")
    } else {
        mime_type.to_string()
    }
}

pub fn is_thumbnail_supported_ext(ext: &str) -> bool {
    crate::common::media_types::is_thumbnail_supported_extension(ext)
}

fn configured_thumbnail_ffmpeg_hwaccel() -> Option<String> {
    let raw = crate::common::env::env_string("FS_THUMBNAIL_FFMPEG_HWACCEL", "auto");
    let value = raw.as_str();
    if value.is_empty()
        || value.eq_ignore_ascii_case("none")
        || value.eq_ignore_ascii_case("false")
        || value.eq_ignore_ascii_case("off")
    {
        None
    } else if value.eq_ignore_ascii_case("auto") {
        // Software decode by default: a thumbnail decodes a single frame, and
        // the per-process GPU context setup costs more than it saves (measured
        // 0.25s software vs 0.87s via NVDEC for a 1080p frame). Set the env to
        // an explicit accelerator name to opt in anyway.
        None
    } else {
        Some(value.to_string())
    }
}

/// One tool run for a thumbnail. These run inside a media-job slot, so a
/// wedged one is killed rather than holding it (PA-159).
const THUMBNAIL_TOOL_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

/// The ffmpeg for one thumbnail run: with the GPU's nodes when a hardware
/// accelerator is asked for (FS_THUMBNAIL_FFMPEG_HWACCEL), which would
/// otherwise find none in a converter's private `/dev` and fall back to
/// software without saying so (security-review-2026-10-12.md SE-40).
fn thumbnail_ffmpeg(hwaccel: Option<&str>) -> crate::common::converter::Converter {
    let mut command = crate::common::ffmpeg::ffmpeg();
    if hwaccel.is_some() {
        command.with_gpu();
    }
    command
}

/// ffmpeg on `input`, with `before` as its input options (`-ss`) and
/// `after` as the output's.
fn run_thumbnail_ffmpeg(before: &[&str], input: &std::path::Path, after: &[&str]) -> Option<std::process::Output> {
    let run = |hwaccel: Option<&str>| -> Option<std::process::Output> {
        let mut command = thumbnail_ffmpeg(hwaccel);
        command.args(["-hide_banner", "-loglevel", "error", "-threads", "0"]);
        if let Some(hwaccel) = hwaccel {
            command.args(["-hwaccel", hwaccel]);
        }
        command.args(before).ffmpeg_input(input).args(after);
        command.run_blocking(THUMBNAIL_TOOL_LIMIT).ok()
    };

    if let Some(hwaccel) = configured_thumbnail_ffmpeg_hwaccel() {
        if let Some(output) = run(Some(hwaccel.as_str())) {
            if output.status.success() && !output.stdout.is_empty() {
                return Some(output);
            }
        }
    }

    run(None)
}

/// Where a video's poster frame is looked for, in seconds, in order.
///
/// One second in, as it always was. A fade from black or a title card on
/// black makes that frame black (a 224-byte thumbnail on dev), so a tenth
/// and then half of the way in come next.
fn video_poster_seek_points(duration_seconds: Option<f64>) -> Vec<f64> {
    let Some(duration) = duration_seconds.filter(|value| value.is_finite() && *value > 0.0) else {
        return vec![1.0];
    };
    if duration <= 1.0 {
        return vec![duration / 2.0];
    }
    let mut points = vec![1.0];
    for later in [duration * 0.1, duration * 0.5] {
        if later > points[points.len() - 1] + 0.5 {
            points.push(later);
        }
    }
    points
}

/// A frame too flat to stand for the video: black from a fade-in, white from
/// a flash or a blank title card. A night scene is dark, but its lights keep
/// the spread up. On dev the three flat one-second frames spread 6..12 and
/// the frames later in the same videos 31..56.
fn frame_is_blank(image: &image::DynamicImage) -> bool {
    let luma = image.thumbnail(64, 64).to_luma8();
    let count = luma.pixels().len().max(1) as f64;
    let mean = luma.pixels().map(|pixel| pixel.0[0] as f64).sum::<f64>() / count;
    let variance = luma
        .pixels()
        .map(|pixel| (pixel.0[0] as f64 - mean).powi(2))
        .sum::<f64>()
        / count;
    variance.sqrt() < 14.0
}

fn probe_duration_seconds(path: &std::path::Path) -> Option<f64> {
    let mut command = crate::common::ffmpeg::ffprobe(path);
    command.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
    ]);
    let output = command.run_blocking(THUMBNAIL_TOOL_LIMIT).ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout).trim().parse().ok()
}

/// The first frame at [`video_poster_seek_points`] that is not blank; if all
/// of them are, the first one found, which is what the thumbnail always was.
fn video_poster_frame(path: &std::path::Path) -> Option<Vec<u8>> {
    let mut blank = None;
    for seek in video_poster_seek_points(probe_duration_seconds(path)) {
        let seek = format!("{seek:.3}");
        let Some(output) = run_thumbnail_ffmpeg(
            &["-ss", seek.as_str()],
            path,
            &["-vframes", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
        ) else {
            continue;
        };
        if !output.status.success() || output.stdout.is_empty() {
            continue;
        }
        match crate::common::thumbnail::decode_image(&output.stdout) {
            Ok(frame) if frame_is_blank(&frame) => {
                blank.get_or_insert(output.stdout);
            }
            // Undecodable here is no reason to drop it: the thumbnail step
            // after this decodes on its own terms, as it always did.
            _ => return Some(output.stdout),
        }
    }
    blank
}

#[cfg(test)]
mod video_poster_tests {
    use super::{frame_is_blank, thumbnail_ffmpeg, video_poster_seek_points};

    /// SE-40: a thumbnail run with a hardware accelerator named has the
    /// GPU's nodes, and the software run does not.
    #[test]
    fn a_named_hardware_accelerator_gets_the_gpu() {
        assert!(thumbnail_ffmpeg(Some("cuda")).uses_gpu());
        assert!(!thumbnail_ffmpeg(None).uses_gpu());
    }

    #[test]
    fn a_long_video_is_tried_later_in_when_the_first_frame_is_black() {
        assert_eq!(video_poster_seek_points(Some(60.0)), vec![1.0, 6.0, 30.0]);
        assert_eq!(video_poster_seek_points(Some(5.0)), vec![1.0, 2.5]);
        assert_eq!(video_poster_seek_points(Some(0.8)), vec![0.4]);
        assert_eq!(video_poster_seek_points(None), vec![1.0]);
    }

    #[test]
    fn flat_frames_are_blank_and_a_dark_scene_with_lights_is_not() {
        let flat = |value| image::DynamicImage::ImageLuma8(image::GrayImage::from_pixel(64, 36, image::Luma([value])));
        assert!(frame_is_blank(&flat(4)), "black from a fade-in");
        assert!(frame_is_blank(&flat(250)), "white from a flash");
        let mut night = image::GrayImage::from_pixel(64, 36, image::Luma([10]));
        for x in (0..64).step_by(6) {
            for y in 10..20 {
                night.put_pixel(x, y, image::Luma([230]));
            }
        }
        assert!(!frame_is_blank(&image::DynamicImage::ImageLuma8(night)));
        let day = image::GrayImage::from_fn(64, 36, |x, y| image::Luma([(x * 3 + y * 2) as u8]));
        assert!(!frame_is_blank(&image::DynamicImage::ImageLuma8(day)));
    }
}

/// ImageMagick reading `path` as its extension names (PA-154), then `args`,
/// to a PNG on stdout.
fn run_thumbnail_imagemagick(
    path: &std::path::Path,
    extension: &str,
    first_frame: bool,
    args: &[String],
) -> Option<std::process::Output> {
    let source = crate::common::imagemagick::Source::File { path, extension, first_frame };
    crate::common::imagemagick::run(
        &source,
        args,
        &crate::common::imagemagick::Sink::Stdout("png"),
        THUMBNAIL_TOOL_LIMIT,
        None,
    )
    .ok()
}

const HEIF_FAMILY_BRANDS: [&[u8; 4]; 10] = [
    b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1", b"avif", b"avis",
];

fn heif_family_brand_matches(brand: &[u8]) -> bool {
    HEIF_FAMILY_BRANDS
        .iter()
        .any(|supported| brand == supported.as_slice())
}

fn looks_like_heif_family_container(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }

    heif_family_brand_matches(&bytes[8..12])
        || bytes[16..].as_chunks::<4>().0.iter().any(|brand| heif_family_brand_matches(brand))
}

fn decode_thumbnail_image(
    read_path: &std::path::Path,
    extension: &str,
    raw_data: &[u8],
    needs_imagemagick: bool,
) -> Option<(image::DynamicImage, bool)> {
    if let Ok(image) = crate::common::thumbnail::decode_image(raw_data) {
        return Some((image, false));
    }

    if looks_like_heif_family_container(raw_data) {
        let png = crate::common::thumbnail::decode_heic_primary_png(read_path, Some(512)).ok()?;
        let image = crate::common::thumbnail::decode_image(&png).ok()?;
        return Some((image, false));
    }

    if needs_imagemagick {
        return None;
    }

    // Read as what its name says, never as whatever its bytes look like: a
    // `.jpg` of PostScript went to Ghostscript (PA-154).
    crate::common::imagemagick::coder_for_extension(extension)?;
    let args = vec!["-auto-orient".to_string(), "-thumbnail".to_string(), "512x512>".to_string()];
    let output = run_thumbnail_imagemagick(read_path, extension, false, &args)?;
    let image = crate::common::thumbnail::decode_image(&output.stdout).ok()?;
    Some((image, true))
}

pub async fn get_link_status(
    headers: axum::http::HeaderMap,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    // 404 like a missing inode: the number is sequential (SR-54).
    if !check_visible(&state, &inode, uid) {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    }

    let allow_sharing = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|c| c.allow_sharing)
        .unwrap_or(true);
    let allow_publishing = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|c| c.allow_publishing)
        .unwrap_or(true);

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    // The inode and its ancestors, each with whether the caller sees it
    // for real (not only as a folder on the way to something visible below
    // it). A link on a folder the caller cannot read is not told of unless
    // the caller made it (SD-52).
    let admin = state.is_admin_uid(uid);
    let mut chain: Vec<(u64, bool)> = Vec::new();
    let mut cur = Some((*inode).clone());
    while let Some(node) = cur {
        let sees = check_visible(&state, &node, uid)
            && !super::util::seen_only_through_descendants(&state, &node, uid);
        chain.push((node.id, sees));
        if node.parent_id == 0 || node.parent_id == node.id {
            break;
        }
        cur = match state.metadata.get_inode(node.parent_id) {
            Ok(Some(p)) => Some((*p).clone()),
            _ => None,
        };
    }

    let mut direct_shared = false;
    let mut inherited_shared = false;
    if allow_sharing {
        for (ancestor, sees) in &chain {
            let shares = state
                .metadata
                .list_shares_for_inode(*ancestor)
                .unwrap_or_default();
            let active = shares.iter().any(|s| {
                s.expires_at.map(|exp| exp > now).unwrap_or(true)
                    && (*sees || admin || s.created_by == uid)
            });
            if active {
                if *ancestor == ino {
                    direct_shared = true;
                } else {
                    inherited_shared = true;
                }
            }
        }
    }

    let mut direct_published = false;
    let mut inherited_published = false;
    if allow_publishing {
        let pages = state.metadata.list_pages().unwrap_or_default();
        for page in pages {
            let Some((_, sees)) = chain.iter().find(|(id, _)| *id == page.inode_id) else {
                continue;
            };
            if !(*sees || admin || page.owner_uid == uid) {
                continue;
            }
            if page.expires_at.map(|exp| exp > now).unwrap_or(true) {
                if page.inode_id == ino {
                    direct_published = true;
                } else {
                    inherited_published = true;
                }
            }
        }
    }

    Json(LinkStatusResponse {
        direct_shared,
        inherited_shared,
        direct_published,
        inherited_published,
    })
    .into_response()
}

fn file_extension_lower(name: &str) -> Option<String> {
    std::path::Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
}

fn emulator_system_for_rom_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "nes" => Some("fceumm"),
        "sfc" | "smc" => Some("snes9x"),
        "gb" | "gbc" => Some("gambatte"),
        "gba" => Some("mgba"),
        "z64" | "n64" => Some("mupen64plus_next"),
        "gen" | "smd" => Some("genesis_plus_gx"),
        "sms" | "gg" => Some("smsplus"),
        "wsc" | "ws" => Some("mednafen_wswan"),
        "ngp" | "ngpc" => Some("mednafen_ngp"),
        "pbp" => Some("pcsx_rearmed"),
        _ => None,
    }
}

/// The most entries an archive listing returns, and the most name bytes in
/// them; past either the listing stops and says so (`X-Archive-Truncated`).
const ARCHIVE_LIST_MAX_ENTRIES: usize = 10_000;
const ARCHIVE_LIST_MAX_NAME_BYTES: usize = 8 * 1024 * 1024;
/// The longest name listed; a longer one is cut (a tar's GNU long name can be
/// as long as the archive).
const ARCHIVE_LIST_MAX_NAME: usize = 4096;
/// The most a listing reads through a tar after decompression. A tar lists
/// only by reading past every entry, and compression lets a small file stand
/// for far more: the whole stream was decompressed for one listing, with no
/// end even after the request went away (security-review-2026-10-06.md SR-28).
const ARCHIVE_LIST_MAX_READ: u64 = 256 * 1024 * 1024;

/// The entries of an archive, and whether a limit cut the list short.
#[derive(Default)]
struct ArchiveListing {
    entries: Vec<ArchiveEntry>,
    name_bytes: usize,
    truncated: bool,
    /// Set when the request went away: the listing stops (SD-1).
    cancel: crate::common::heavy_read::Cancel,
}

impl ArchiveListing {
    /// Add an entry named `name` (raw bytes, cut at [`ARCHIVE_LIST_MAX_NAME`]);
    /// `false` once the listing is full, which marks it truncated.
    fn push(&mut self, name: &[u8], size: u64, is_dir: bool, last_modified: Option<String>, encrypted: bool) -> bool {
        let name = &name[..name.len().min(ARCHIVE_LIST_MAX_NAME)];
        if self.cancel.is_cancelled()
            || self.entries.len() >= ARCHIVE_LIST_MAX_ENTRIES
            || self.name_bytes + name.len() > ARCHIVE_LIST_MAX_NAME_BYTES
        {
            self.truncated = true;
            return false;
        }
        self.name_bytes += name.len();
        self.entries.push(ArchiveEntry {
            name: String::from_utf8_lossy(name).into_owned(),
            size,
            is_dir,
            last_modified,
            encrypted,
        });
        true
    }
}

/// Reads at most `left` bytes of `inner`, then reports the end, setting `cut`
/// if there was more. Seeks pass through uncounted: a seek skips the bytes it
/// would otherwise read. Once `cancel` is set (the request is gone) a read
/// fails, so the decompression under it stops instead of running to the limit
/// for nobody (SD-1).
struct CappedReader<'a, R> {
    inner: R,
    left: u64,
    cut: &'a std::cell::Cell<bool>,
    cancel: crate::common::heavy_read::Cancel,
}

impl<'a, R> CappedReader<'a, R> {
    fn new(inner: R, left: u64, cut: &'a std::cell::Cell<bool>, cancel: &crate::common::heavy_read::Cancel) -> Self {
        Self { inner, left, cut, cancel: cancel.clone() }
    }
}

impl<R: std::io::Read> std::io::Read for CappedReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.cancel.is_cancelled() {
            return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "the request went away"));
        }
        if self.left == 0 {
            let mut probe = [0u8; 1];
            if self.inner.read(&mut probe)? > 0 {
                self.cut.set(true);
            }
            return Ok(0);
        }
        let room = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let read = self.inner.read(&mut buf[..room])?;
        self.left -= read as u64;
        Ok(read)
    }
}

impl<R: std::io::Seek> std::io::Seek for CappedReader<'_, R> {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        self.inner.seek(pos)
    }
}

/// Lists a ZIP from its central directory without decrypting anything:
/// `by_index` refuses an encrypted entry, which used to fail the whole listing.
/// `by_index_raw` reads the same name, size and date.
fn list_zip_entries<R: std::io::Read + std::io::Seek>(
    reader: R,
    listing: &mut ArchiveListing,
) -> Result<(), String> {
    let mut archive = crate::common::zip_open::open(reader)?;
    for i in 0..archive.len() {
        let file = archive.by_index_raw(i).map_err(|e| e.to_string())?;
        let last_modified = file.last_modified().map(|d| d.to_string());
        if !listing.push(file.name().as_bytes(), file.size(), file.is_dir(), last_modified, file.encrypted()) {
            break;
        }
    }
    Ok(())
}

/// The entries of a tar, until the end, a listing limit, or the read limit
/// (`cut`, set by the [`CappedReader`] under `entries`).
fn list_tar_entries<R: std::io::Read>(
    entries: tar::Entries<'_, R>,
    cut: &std::cell::Cell<bool>,
    listing: &mut ArchiveListing,
) -> Result<(), String> {
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            // The read limit ends the stream mid-entry.
            Err(_) if cut.get() => break,
            Err(e) => return Err(e.to_string()),
        };
        let header = entry.header();
        let last_modified = header.mtime().ok().map(|t| t.to_string());
        let is_dir = header.entry_type().is_dir();
        if !listing.push(&entry.path_bytes(), entry.size(), is_dir, last_modified, false) {
            break;
        }
    }
    if cut.get() {
        listing.truncated = true;
    }
    Ok(())
}

/// The listing of the archive at `path`, by the format its `filename`
/// (lowercased) names, reading at most `max_read` bytes through a tar, and
/// stopping early once `cancel` is set.
fn list_archive(
    path: &std::path::Path,
    filename: &str,
    max_read: u64,
    cancel: &crate::common::heavy_read::Cancel,
) -> Result<ArchiveListing, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut listing = ArchiveListing { cancel: cancel.clone(), ..ArchiveListing::default() };
    let cut = std::cell::Cell::new(false);

    if is_zip_container(filename) {
        list_zip_entries(file, &mut listing)?;
    } else if filename.ends_with(".tar.gz") || filename.ends_with(".tgz") {
        let mut archive = tar::Archive::new(CappedReader::new(flate2::read::GzDecoder::new(file), max_read, &cut, cancel));
        list_tar_entries(archive.entries().map_err(|e| e.to_string())?, &cut, &mut listing)?;
    } else if filename.ends_with(".tar") {
        // Seeks past each entry's data instead of reading it.
        let mut archive = tar::Archive::new(CappedReader::new(file, max_read, &cut, cancel));
        list_tar_entries(archive.entries_with_seek().map_err(|e| e.to_string())?, &cut, &mut listing)?;
    } else if filename.ends_with(".lzh") || filename.ends_with(".lha") {
        let mut reader = std::io::BufReader::new(file);
        // delharc::LhaError is generic, use std::io::Error as the generic argument
        while let Some(header) = delharc::LhaHeader::read(&mut reader)
            .map_err(|e: delharc::LhaError<std::io::Error>| e.to_string())?
        {
            let name = header.parse_pathname_to_str();
            let last_modified = Some(header.last_modified.to_string());
            if !listing.push(name.as_bytes(), header.original_size, header.is_directory(), last_modified, false) {
                break;
            }
        }
    } else if filename.ends_with(".rar") || filename.ends_with(".cbr") {
        // unrar::Archive::new expects a reference
        let archive = unrar::Archive::new(path)
            .open_for_listing()
            .map_err(|e: unrar::error::UnrarError| e.to_string())?;
        for entry in archive {
            let entry = entry.map_err(|e: unrar::error::UnrarError| e.to_string())?;
            let name = entry.filename.to_string_lossy();
            if !listing.push(name.as_bytes(), entry.unpacked_size, entry.is_directory(), None, false) {
                break;
            }
        }
    } else if filename.ends_with(".7z") || filename.ends_with(".cb7") {
        // The header is read (never decoded past its limits) by one function
        // for every 7z (SD-2).
        let mut file = file;
        let archive = crate::common::sevenz_open::read(&mut file)?;
        for entry in &archive.files {
            if !listing.push(entry.name().as_bytes(), entry.size(), entry.is_directory(), None, false) {
                break;
            }
        }
    } else if filename.ends_with(".tar.bz2")
        || filename.ends_with(".tbz2")
        || filename.ends_with(".bz2")
    {
        let mut archive = tar::Archive::new(CappedReader::new(bzip2::read::BzDecoder::new(file), max_read, &cut, cancel));
        list_tar_entries(archive.entries().map_err(|e| e.to_string())?, &cut, &mut listing)?;
    } else if filename.ends_with(".cab") {
        let cabinet = cab::Cabinet::new(file).map_err(|e| e.to_string())?;
        'folders: for folder in cabinet.folder_entries() {
            for file in folder.file_entries() {
                if !listing.push(file.name().as_bytes(), file.uncompressed_size() as u64, false, None, false) {
                    break 'folders;
                }
            }
        }
    } else {
        return Err("Unsupported archive format".to_string());
    }
    Ok(listing)
}

fn detect_rom_from_zip_path(path: &std::path::Path) -> Result<RomDetectionResponse, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = crate::common::zip_open::open(file)?;

    let mut file_count: u64 = 0;
    let mut standard_rom_candidates: Vec<(String, &'static str, u64)> = Vec::new();

    for i in 0..archive.len() {
        // Raw: an encrypted entry must not fail the detection.
        let entry = archive.by_index_raw(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }

        let name = entry.name().to_string();
        let size = entry.size();

        file_count += 1;
        // The emulator unpacks the ZIP itself and has no password to give it.
        if entry.encrypted() {
            continue;
        }
        if let Some(ext) = file_extension_lower(&name) {
            if let Some(system) = emulator_system_for_rom_ext(&ext) {
                standard_rom_candidates.push((name.clone(), system, size));
            }
        }
    }

    if file_count == 0 {
        return Ok(RomDetectionResponse {
            is_mame_rom: false,
            system: None,
            confidence: 0.0,
            reason: "ZIP is empty".to_string(),
        });
    }

    if standard_rom_candidates.len() == 1 {
        let (name, system, size) = &standard_rom_candidates[0];
        return Ok(RomDetectionResponse {
            is_mame_rom: false,
            system: Some((*system).to_string()),
            confidence: if file_count <= 3 { 0.95 } else { 0.80 },
            reason: format!(
                "standard ROM inside ZIP: entry={}, files={}, size={}",
                name, file_count, size
            ),
        });
    }

    if standard_rom_candidates.len() > 1 {
        return Ok(RomDetectionResponse {
            is_mame_rom: false,
            system: None,
            confidence: 0.0,
            reason: format!(
                "ZIP contains multiple ROM candidates; unable to choose one: count={}",
                standard_rom_candidates.len()
            ),
        });
    }

    Ok(RomDetectionResponse {
        is_mame_rom: false,
        system: None,
        confidence: 0.0,
        reason: format!(
            "ZIP contains no single explicit ROM candidate: files={}",
            file_count
        ),
    })
}

#[cfg(test)]
mod rom_detection_tests {
    use super::*;

    fn write_zip(entries: &[(&str, &[u8])]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "rag-rom-detect-{}-{}.zip",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let file = std::fs::File::create(&path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        for (name, bytes) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    #[test]
    fn does_not_guess_mame_from_plain_zip_names() {
        let path = write_zip(&[("pacman.6e", &[1, 2, 3])]);
        let detection = detect_rom_from_zip_path(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(!detection.is_mame_rom, "{}", detection.reason);
        assert_eq!(detection.system.as_deref(), None);
    }

    #[test]
    fn detects_single_standard_rom_inside_zip() {
        let path = write_zip(&[("game.gba", &[1, 2, 3])]);
        let detection = detect_rom_from_zip_path(&path).unwrap();
        let _ = std::fs::remove_file(&path);

        assert!(!detection.is_mame_rom);
        assert_eq!(detection.system.as_deref(), Some("mgba"));
    }

    /// A ZIP with one ZipCrypto entry next to a plain one.
    fn zip_with_encrypted_entry(encrypted_name: &str) -> Vec<u8> {
        use zip::unstable::write::FileOptionsExt;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("readme.txt", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"plain").unwrap();
        let locked = SimpleFileOptions::default()
            .with_deprecated_encryption(b"secret")
            .unwrap();
        zip.start_file(encrypted_name, locked).unwrap();
        zip.write_all(b"locked content").unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn an_encrypted_entry_is_listed_and_marked() {
        let bytes = zip_with_encrypted_entry("secret.txt");
        let mut listing = ArchiveListing::default();
        list_zip_entries(std::io::Cursor::new(bytes), &mut listing).unwrap();
        let entries = listing.entries;
        let summary: Vec<(&str, u64, bool)> = entries
            .iter()
            .map(|e| (e.name.as_str(), e.size, e.encrypted))
            .collect();
        assert_eq!(
            summary,
            vec![("readme.txt", 5, false), ("secret.txt", 14, true)]
        );
        // Only the encrypted entry carries the flag on the wire.
        let json = serde_json::to_value(&entries).unwrap();
        assert!(json[0].get("encrypted").is_none());
        assert_eq!(json[1]["encrypted"], true);
    }

    #[test]
    fn extracting_an_encrypted_entry_reports_the_password() {
        // The extract handler maps exactly this error to 422.
        let bytes = zip_with_encrypted_entry("secret.txt");
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        match archive.by_name("secret.txt") {
            Err(zip::result::ZipError::UnsupportedArchive(reason)) => {
                assert_eq!(reason, zip::result::ZipError::PASSWORD_REQUIRED)
            }
            Err(other) => panic!("unexpected error: {other}"),
            Ok(_) => panic!("an encrypted entry opened without a password"),
        };
    }

    /// SD-8: the endpoint goes through the heavy-read gate and still answers.
    #[tokio::test]
    async fn the_endpoint_reads_the_zip_inside_a_heavy_read_slot() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        let zipped = write_zip(&[("game.gba", b"rom")]);
        std::fs::copy(&zipped, &source).unwrap();
        let _ = std::fs::remove_file(&zipped);
        let inode = state
            .metadata
            .import_file(
                crate::common::metadata::ROOT_INODE,
                "game.zip",
                &source,
                1000,
                1000,
                0o644,
                crate::common::inode::Acl::default(),
                None,
            )
            .unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", "1000".parse().unwrap());
        let response = detect_rom_type(headers, Path(inode.file_uuid.clone().unwrap()), State(state))
            .await
            .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap();
        let detection: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(detection["system"], "mgba");
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn an_encrypted_rom_is_not_offered_to_the_emulator() {
        let path = std::env::temp_dir().join(format!(
            "rag-rom-detect-locked-{}-{}.zip",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::write(&path, zip_with_encrypted_entry("game.gba")).unwrap();
        let detection = detect_rom_from_zip_path(&path);
        let _ = std::fs::remove_file(&path);

        let detection = detection.unwrap();
        assert_eq!(detection.system.as_deref(), None, "{}", detection.reason);
    }
}

/// security-review-2026-10-06.md SR-28: a listing stops at its limits and
/// says it did.
#[cfg(test)]
mod archive_listing_limit_tests {
    use super::*;
    use crate::common::heavy_read::Cancel;
    use std::io::Read;

    fn tar_gz(path: &std::path::Path, entries: &[(&str, usize)]) {
        let file = std::fs::File::create(path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        let mut builder = tar::Builder::new(encoder);
        for (name, size) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(*size as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, name, std::io::repeat(0).take(*size as u64)).unwrap();
        }
        builder.into_inner().unwrap().finish().unwrap();
    }

    fn scratch() -> crate::common::scratch::ScratchPath {
        crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-archive-limits").unwrap()
    }

    #[test]
    fn a_listing_stops_at_the_entry_limit() {
        let dir = scratch();
        let path = dir.path().join("many.tar.gz");
        let names: Vec<String> = (0..=ARCHIVE_LIST_MAX_ENTRIES).map(|n| format!("f{n}")).collect();
        let entries: Vec<(&str, usize)> = names.iter().map(|name| (name.as_str(), 0)).collect();
        tar_gz(&path, &entries);
        let listing = list_archive(&path, "many.tar.gz", ARCHIVE_LIST_MAX_READ, &Cancel::default()).unwrap();
        assert_eq!(listing.entries.len(), ARCHIVE_LIST_MAX_ENTRIES);
        assert!(listing.truncated);
    }

    /// A megabyte of zeros compresses to almost nothing; the listing reads
    /// no further than its limit through it, and lists what came before.
    #[test]
    fn a_listing_stops_at_the_read_limit() {
        let dir = scratch();
        let path = dir.path().join("bomb.tar.gz");
        tar_gz(&path, &[("first", 10), ("zeros", 1024 * 1024), ("after", 10)]);
        let listing = list_archive(&path, "bomb.tar.gz", 64 * 1024, &Cancel::default()).unwrap();
        let names: Vec<&str> = listing.entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, vec!["first", "zeros"]);
        assert!(listing.truncated);

        let whole = list_archive(&path, "bomb.tar.gz", ARCHIVE_LIST_MAX_READ, &Cancel::default()).unwrap();
        assert_eq!(whole.entries.len(), 3);
        assert!(!whole.truncated);
    }

    /// An uncompressed tar is listed by seeking past each entry's data, so a
    /// large entry does not count against the read limit.
    #[test]
    fn a_plain_tar_seeks_past_its_data() {
        let dir = scratch();
        let path = dir.path().join("plain.tar");
        let mut builder = tar::Builder::new(std::fs::File::create(&path).unwrap());
        for (name, size) in [("big", 1024 * 1024u64), ("next", 1)] {
            let mut header = tar::Header::new_gnu();
            header.set_size(size);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, name, std::io::repeat(0).take(size)).unwrap();
        }
        builder.into_inner().unwrap();
        let listing = list_archive(&path, "plain.tar", 64 * 1024, &Cancel::default()).unwrap();
        assert_eq!(listing.entries.len(), 2);
        assert!(!listing.truncated);
    }

    /// SD-1: a listing told to stop reads no further, even through a stream
    /// that has no end, and one told before it starts lists nothing.
    #[test]
    fn a_cancelled_listing_stops_reading() {
        let cancel = Cancel::default();
        let cut = std::cell::Cell::new(false);
        let mut reader = CappedReader::new(std::io::repeat(1), u64::MAX, &cut, &cancel);
        let mut buf = [0u8; 16];
        assert_eq!(reader.read(&mut buf).unwrap(), 16);
        let guard = cancel.on_drop();
        drop(guard);
        assert_eq!(reader.read(&mut buf).unwrap_err().kind(), std::io::ErrorKind::Interrupted);

        let dir = scratch();
        let path = dir.path().join("many.tar.gz");
        tar_gz(&path, &[("a", 1), ("b", 1)]);
        let listing = list_archive(&path, "many.tar.gz", ARCHIVE_LIST_MAX_READ, &cancel);
        // Told before it began: no entries come out (an error or a cut list).
        assert!(listing.map(|listing| listing.entries.is_empty()).unwrap_or(true));
    }

    /// SD-1: the thread that lists goes on holding the slot and stops itself
    /// when the handler's future is dropped (the client hung up); the slot
    /// came back only when the thread ended.
    #[tokio::test]
    async fn a_dropped_request_stops_the_listing_thread() {
        let cancel = Cancel::default();
        let (ended_tx, ended_rx) = std::sync::mpsc::channel();
        let job_cancel = cancel.clone();
        let handler = async move {
            let _stop_when_dropped = job_cancel.on_drop();
            let job_cancel = job_cancel.clone();
            tokio::task::spawn_blocking(move || {
                let cut = std::cell::Cell::new(false);
                let mut reader = CappedReader::new(std::io::repeat(1), u64::MAX, &cut, &job_cancel);
                let mut buf = vec![0u8; 64 * 1024];
                while reader.read(&mut buf).is_ok() {}
                let _ = ended_tx.send(());
            })
            .await
            .unwrap();
        };
        // The client goes away while the thread is reading.
        assert!(tokio::time::timeout(std::time::Duration::from_millis(100), handler).await.is_err());
        ended_rx.recv_timeout(std::time::Duration::from_secs(10)).expect("the thread stopped");
        assert!(cancel.is_cancelled());
    }

    #[test]
    fn a_long_name_is_cut() {
        let mut listing = ArchiveListing::default();
        assert!(listing.push(&vec![b'a'; ARCHIVE_LIST_MAX_NAME * 4], 0, false, None, false));
        assert_eq!(listing.entries[0].name.len(), ARCHIVE_LIST_MAX_NAME);
    }
}

#[cfg(test)]
mod acl_update_tests {
    use super::*;
    use crate::common::inode::{Acl, FileKind, Inode, Permission, StorageMode};
    use crate::common::metadata::{MetadataStore, ROOT_INODE};
    use crate::stores::metadata_store_sqlite::SqliteMetadataStore;
    use crate::stores::db::Database;
    use std::sync::Arc;
    use std::time::SystemTime;

    fn make_inode(id: u64, kind: FileKind, owner_uid: u32) -> Inode {
        let is_dir = matches!(kind, FileKind::Directory);
        Inode {
            id,
            parent_id: 0,
            name: String::new(),
            kind,
            owner_uid,
            owner_gid: owner_uid,
            mode: if is_dir { 0o755 } else { 0o644 },
            acl: Acl::default(),
            file_uuid: None,
            size: 0,
            atime: SystemTime::now(),
            mtime: SystemTime::now(),
            ctime: SystemTime::now(),
            crtime: SystemTime::now(),
            nlink: 1,
            rdev: 0,
            xattrs: Default::default(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(StorageMode::Object),
        }
    }

    #[test]
    fn recursive_acl_update_propagates_to_descendants() {
        let store = SqliteMetadataStore::new(Arc::new(Database::open_temp().unwrap())).unwrap();
        // root(1) -> child(2, dir) -> grandchild(3, file), all owned by 1000.
        store
            .save_inode(Arc::new(make_inode(2, FileKind::Directory, 1000)))
            .unwrap();
        store.link_child(ROOT_INODE, "child", 2).unwrap();
        store
            .save_inode(Arc::new(make_inode(3, FileKind::File, 1000)))
            .unwrap();
        store.link_child(2, "grandchild", 3).unwrap();

        let mut new_acl = Acl::default();
        new_acl
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);

        let outcome =
            apply_acl_update(&store, 2, &new_acl, OwnerChange::default(), true, &|_| true, &|_| true).unwrap();

        let child = store.get_inode(2).unwrap().unwrap();
        let grandchild = store.get_inode(3).unwrap().unwrap();

        assert_eq!(child.acl.entries.get("1001"), Some(&vec![Permission::Read]));
        assert_eq!(
            grandchild.acl.entries.get("1001"),
            Some(&vec![Permission::Read])
        );
        // 1001 can now traverse the root because something below is visible.
        assert!(store.is_visible_via_descendants(ROOT_INODE, 1001).unwrap());
        assert!(outcome.modified.iter().any(|(ino, _)| *ino == 2));
        assert!(outcome.modified.iter().any(|(ino, _)| *ino == 3));
    }

    /// SD-55: a file named in two folders loses a grantee through the Web
    /// ACL edit. Both folders and their ancestors stop showing the folder
    /// ghost to that grantee, not only the first name's.
    #[test]
    fn an_acl_edit_refreshes_the_folders_of_every_name_of_a_hard_link() {
        let store = SqliteMetadataStore::new(Arc::new(Database::open_temp().unwrap())).unwrap();
        for (id, parent, name) in [(2, ROOT_INODE, "a"), (3, 2, "b"), (4, ROOT_INODE, "c"), (5, 4, "d")] {
            store
                .save_inode(Arc::new(make_inode(id, FileKind::Directory, 1000)))
                .unwrap();
            store.link_child(parent, name, id).unwrap();
        }
        let mut file = make_inode(6, FileKind::File, 1000);
        file.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        store.save_inode(Arc::new(file)).unwrap();
        store.link_child(3, "f", 6).unwrap();
        store.link_child(5, "g", 6).unwrap();
        store.refresh_visibility_above(6).unwrap();
        assert!(store.is_visible_via_descendants(4, 1001).unwrap());

        let outcome =
            apply_acl_update(&store, 6, &Acl::default(), OwnerChange::default(), false, &|_| true, &|_| true)
                .unwrap();

        for dir in [2, 3, 4, 5, ROOT_INODE] {
            assert!(!store.is_visible_via_descendants(dir, 1001).unwrap(), "folder {dir}");
        }
        for dir in [3, 5] {
            assert!(outcome.visibility.iter().any(|(ino, _)| *ino == dir), "folder {dir} is announced");
        }
    }

    /// An fs backend shared through its settings (SR-17): owned by 20001,
    /// readable by `*`, holding `a.txt`.
    fn fixed_access_backend() -> (Arc<crate::storage::local_fs_backend::LocalFSBackend>, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!("rag-acl-fixed-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.txt"), b"a").unwrap();
        let backend = crate::storage::local_fs_backend::LocalFSBackend::new(
            root.clone(),
            crate::storage::backend_access::BackendAccess {
                owner_uid: 20_001,
                owner_gid: 20_001,
                acl: Acl {
                    entries: [("*".to_string(), vec![Permission::Read])].into(),
                    ..Acl::default()
                },
            },
        );
        (Arc::new(backend), root)
    }

    /// The ACL editor on an entry of a backend whose settings fix the owner
    /// and ACL: 409 with a code the screen turns into the reason, not 500.
    #[tokio::test]
    async fn an_acl_the_backends_settings_fix_is_refused_with_the_reason() {
        let (backend, root) = fixed_access_backend();
        let ino = backend.lookup(ROOT_INODE, "a.txt").unwrap().unwrap();
        let state = crate::api::test_support::state_over(
            Arc::new(Database::open_temp().unwrap()),
            backend.clone(),
        );
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", "20001".parse().unwrap());
        let request: UpdateAclRequest = serde_json::from_value(serde_json::json!({
            "entries": {"20002": ["Read"]},
            "inherit": true,
        }))
        .unwrap();
        let response = update_acl(headers, axum::extract::State(state), axum::extract::Path(ino), Json(request))
            .await
            .into_response();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["error"], "backend_access_fixed");
        assert!(body["detail"].as_str().unwrap().contains("settings"), "{body}");
        assert_eq!(backend.get_inode(ino).unwrap().unwrap().acl.entries.len(), 1, "unchanged");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Below the target, such a backend is skipped with what is under it,
    /// and the update goes on; the target itself stops it.
    #[test]
    fn a_recursive_acl_update_skips_a_backend_whose_settings_fix_it() {
        let (backend, root) = fixed_access_backend();
        let ino = backend.lookup(ROOT_INODE, "a.txt").unwrap().unwrap();
        let acl = Acl {
            entries: [("1001".to_string(), vec![Permission::Read])].into(),
            ..Acl::default()
        };
        assert!(matches!(
            apply_acl_update(backend.as_ref(), ino, &acl, OwnerChange::default(), false, &|_| true, &|_| true),
            Err(AclUpdateFailure::FixedBySettings)
        ));
        let outcome =
            apply_acl_update(backend.as_ref(), ROOT_INODE, &acl, OwnerChange::default(), true, &|_| true, &|_| true);
        assert!(matches!(outcome, Err(AclUpdateFailure::FixedBySettings)), "the target is on it too");

        // Mounted below a folder of the routing layer, beside an object
        // backend: an update of that folder goes on past the mount, which is
        // skipped with everything below it, instead of stopping half done.
        let sqlite = Arc::new(SqliteMetadataStore::new(Arc::new(Database::open_temp().unwrap())).unwrap());
        let object: Arc<dyn crate::storage::backend::StorageBackend> = Arc::new(
            crate::storage::object_storage_backend::ObjectStorageBackend::new(
                sqlite,
                crate::storage::Storage::empty(),
            ),
        );
        let routed = crate::storage::routing_metadata_store::RoutingMetadataStore::new(vec![
            ("/".to_string(), object),
            ("/mnt/fs".to_string(), backend.clone() as Arc<dyn crate::storage::backend::StorageBackend>),
        ]);
        let folder = routed.lookup(ROOT_INODE, "mnt").unwrap().unwrap();
        let outcome =
            apply_acl_update(&routed, folder, &acl, OwnerChange::default(), true, &|_| true, &|_| true)
                .unwrap();
        assert_eq!(outcome.skipped, 1, "the mount, once");
        assert_eq!(backend.get_inode(ino).unwrap().unwrap().acl.entries.len(), 1, "unchanged");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The JSON and SSE children handlers share one resolve now,
    /// and the JSON one pages. Paging has to happen
    /// *after* the visibility filter: slicing the raw children first would
    /// hand back short pages and skip entries at the boundaries, which is what
    /// `GET /photos/assets` was deleted for (W-5).
    #[test]
    fn children_paging_slices_after_the_visibility_filter() {
        // The slice arithmetic of `get_children`, over a list that has already
        // been filtered. Pulled out so the invariant is checked without an
        // ApiState and a live directory.
        fn page(total: usize, offset: Option<usize>, limit: Option<usize>) -> (usize, usize, bool) {
            let offset = offset.unwrap_or(0).min(total);
            let limit = limit.unwrap_or(DEFAULT_CHILDREN_LIMIT).max(1);
            let end = offset.saturating_add(limit).min(total);
            (offset, end, end < total)
        }

        // Whole list by default, and nothing claims there is more.
        assert_eq!(page(5, None, None), (0, 5, false));
        // Every page is full until the last one, so a client can page by
        // next_offset without losing or repeating an entry.
        assert_eq!(page(5, Some(0), Some(2)), (0, 2, true));
        assert_eq!(page(5, Some(2), Some(2)), (2, 4, true));
        assert_eq!(page(5, Some(4), Some(2)), (4, 5, false));
        // Past the end is empty, not a panic and not a wrap-around.
        assert_eq!(page(5, Some(9), Some(2)), (5, 5, false));
        // A zero or absurd limit must not produce an empty or out-of-range slice.
        assert_eq!(page(5, Some(0), Some(0)), (0, 1, true));
        assert_eq!(page(5, Some(0), Some(usize::MAX)), (0, 5, false));
        // An empty directory pages cleanly.
        assert_eq!(page(0, None, None), (0, 0, false));
        assert_eq!(page(0, Some(3), Some(10)), (0, 0, false));
    }

    /// `inode_for_response` sits on every read handler that returns an inode.
    /// It used to mint a directory's URL UUID here, so `GET` took
    /// `Database::writer()` — the same single mutex FUSE writes through — once
    /// per listed subdirectory. Directories are given their
    /// UUID where they are created instead, and nothing on this path may write.
    #[test]
    fn shaping_an_inode_for_a_response_does_not_write() {
        let source = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/api/files.rs"),
        )
        .unwrap();
        let start = source
            .find("pub(crate) fn inode_for_response")
            .expect("inode_for_response moved");
        let body = &source[start..start + source[start..].find("\n}\n").unwrap()];
        assert!(
            body.contains("inode_arc"),
            "the function body was not sliced out correctly: {body}"
        );
        // Built at runtime so this test's own source does not match.
        for writer in [format!("save_{}(", "inode"), format!("{}()", "writer")] {
            assert!(
                !body.contains(&writer),
                "inode_for_response must not call {writer}: read handlers would take the write mutex"
            );
        }
    }
}

/// SE-4: a folder's size is the caller's, not the whole subtree's.
#[cfg(test)]
mod folder_size_viewer_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::{FileKind, Permission};
    use crate::common::metadata::ROOT_INODE;

    fn put(state: &Arc<super::super::ApiState>, inode: Inode) -> Arc<Inode> {
        let inode = Arc::new(inode);
        state.metadata.save_inode(inode.clone()).unwrap();
        state
            .metadata
            .link_child(inode.parent_id, &inode.name, inode.id)
            .unwrap();
        inode
    }

    fn file(id: u64, parent: u64, owner: u32, size: u64) -> Inode {
        let mut inode = make_inode(id, parent, &format!("f{id}"), FileKind::File, owner);
        inode.size = size;
        inode
    }

    /// /F (owner 1001) is shared with 1002 by an ACL Read. A file below it
    /// that 1002 cannot see stays out of the size 1002 is shown, however the
    /// size was reached first: the cache is not shared between callers.
    #[test]
    fn a_shared_folder_does_not_report_the_size_of_files_the_reader_cannot_see() {
        // Inos high enough not to meet another test's rows in the process-wide
        // size cache.
        let state = test_state();
        let mut dir = make_inode(910_001, ROOT_INODE, "F", FileKind::Directory, 1001);
        dir.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        let dir = put(&state, dir);
        let sub = put(
            &state,
            make_inode(910_002, dir.id, "sub", FileKind::Directory, 1001),
        );
        put(&state, file(910_003, dir.id, 1001, 1000));
        put(&state, file(910_004, sub.id, 1001, 7000));
        let mut shared = file(910_005, sub.id, 1001, 20);
        shared.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        put(&state, shared);
        put(&state, file(910_006, dir.id, 1002, 3));

        // The owner asks first, so a cache keyed by the folder alone would
        // hand the owner's total to the reader.
        assert_eq!(inode_for_viewer(&state, &dir, 1001).size, 1000 + 7000 + 20);
        assert_eq!(inode_for_viewer(&state, &dir, 1002).size, 20 + 3);
        // A folder seen only through what is below it keeps its own size.
        assert_eq!(inode_for_viewer(&state, &sub, 1002).size, 0);
        // An admin still sees everything, and asking again changes nothing.
        assert_eq!(inode_for_viewer(&state, &dir, 0).size, 1000 + 7000 + 20 + 3);
        assert_eq!(inode_for_viewer(&state, &dir, 1002).size, 20 + 3);
        // A stranger with no Read on the folder sees none of it.
        assert_eq!(recursive_sizes(&state, &[dir.id], 1003).get(&dir.id), Some(&0));
        // The listing's prefetch warms the same viewer's entry.
        let dirs = [dir.id, sub.id];
        let warmed = recursive_sizes(&state, &dirs, 1002);
        assert_eq!(warmed[&dir.id], 20 + 3);
        assert_eq!(warmed[&sub.id], 20);
    }
}

#[cfg(test)]
mod thumbnail_decode_tests {
    use super::looks_like_heif_family_container;

    #[test]
    fn detects_heif_family_ftyp_boxes() {
        let heif_bytes = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00";
        assert!(looks_like_heif_family_container(heif_bytes));
    }

    #[test]
    fn ignores_png_magic_bytes() {
        let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x00IHDR";
        assert!(!looks_like_heif_family_container(png_bytes));
    }
}

pub async fn get_metadata(
    headers: axum::http::HeaderMap,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    match state.metadata.get_inode(ino) {
        Ok(Some(inode_arc)) => {
            if check_visible(&state, &inode_arc, uid) {
                (StatusCode::OK, Json(metadata_response(&state, &inode_arc, uid))).into_response()
            } else {
                (StatusCode::NOT_FOUND, "Inode not found").into_response()
            }
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Inode not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn get_file_content(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    get_file_content_impl(headers, uuid, state).await
}

pub async fn get_file_content_with_filename(
    headers: axum::http::HeaderMap,
    Path((uuid, _filename)): Path<(String, String)>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    get_file_content_impl(headers, uuid, state).await
}

/// How deep a single reference may reach. A texture path is a handful of
/// segments; anything longer is a malformed reference, not a deep folder.
const RELATIVE_PATH_MAX_STEPS: usize = 32;

#[derive(Deserialize)]
pub struct RelativeAssetQuery {
    pub path: String,
}

/// The steps of a reference, checked for the shape alone: empty, root-absolute
/// and too-long references are refused here, before any walk, so the answer
/// does not depend on what the walk would have found. `.` and empty segments
/// are dropped; `..` stays for the caller to apply.
pub(crate) fn relative_steps(relative: &str) -> Result<Vec<&str>, (StatusCode, String)> {
    if relative.trim().is_empty() {
        return Err((StatusCode::BAD_REQUEST, "Empty path".to_string()));
    }
    // A root-absolute reference has no meaning here: only the caller knows what
    // its root is, so it sends a path relative to the base file.
    if relative.starts_with('/') {
        return Err((StatusCode::BAD_REQUEST, "Path must be relative".to_string()));
    }

    // Counted before walking, so "this reference is malformed" does not depend
    // on where in the tree it would have run out of directories.
    let steps: Vec<&str> = relative
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect();
    if steps.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "Empty path".to_string()));
    }
    if steps.len() > RELATIVE_PATH_MAX_STEPS {
        return Err((StatusCode::BAD_REQUEST, "Path too deep".to_string()));
    }
    Ok(steps)
}

/// Walk `relative` from the directory `start_ino`, checking visibility at every
/// step. `lookup` resolves one name inside one directory.
///
/// A public share does not use this walk: `..` here goes by the folder's
/// `parent_id` with no floor, which is right for a reader of their own tree and
/// wrong for a share. It walks with the share root as the floor
/// (`resolve_shared_relative` in shares.rs, SE-36).
///
/// `..` is allowed on purpose: OBJ/MTL and PMX really do write `..\tex\body.png`.
/// What keeps the walk inside the caller's world is the `check_visible` on every
/// step.
/// Every uid in `viewers` has to see every step: the reader, and for a file the
/// reader did not write, whoever did (see `get_file_relative_content`).
/// Segments are split on `/` only; a backslash is a legal filename byte here, so
/// normalizing `tex\body.png` is the client's job.
pub(crate) fn resolve_relative_inode<F>(
    state: &Arc<super::ApiState>,
    start_ino: u64,
    relative: &str,
    viewers: &[u32],
    mut lookup: F,
) -> Result<Arc<Inode>, (StatusCode, String)>
where
    F: FnMut(&Inode, &str) -> Result<Option<u64>, (StatusCode, String)>,
{
    let missing = || (StatusCode::NOT_FOUND, "File not found".to_string());
    let visible = |inode: &Inode| viewers.iter().all(|uid| check_visible(state, inode, *uid));
    let load = |ino: u64| -> Result<Arc<Inode>, (StatusCode, String)> {
        state
            .metadata
            .get_inode(ino)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or_else(missing)
    };

    let steps = relative_steps(relative)?;

    let mut current = load(start_ino)?;
    if !visible(&current) {
        return Err(missing());
    }

    for part in steps {
        if part == ".." {
            if current.parent_id == 0 || current.parent_id == current.id {
                return Err(missing());
            }
            current = load(current.parent_id)?;
            if !visible(&current) {
                return Err(missing());
            }
            continue;
        }

        if current.kind != FileKind::Directory {
            return Err((
                StatusCode::BAD_REQUEST,
                "Cannot navigate into a file".to_string(),
            ));
        }
        let child_ino = lookup(&current, part)?.ok_or_else(missing)?;
        let child = load(child_ino)?;
        if !visible(&child) {
            return Err(missing());
        }
        current = child;
    }

    Ok(current)
}

/// A reference written inside a document - `tex/body.png` in a PMX, `map_Kd
/// textures/body.png` in an MTL, `images/a.png` in a markdown file - resolved
/// against the directory holding the file `uuid`, and served like any other
/// content (same ETag, Range and Content-Type path).
///
/// Viewers used to do this with `metadata/:ino/children`: list the parent,
/// index it by name, rewrite the reference to `files/:uuid`. A listing API
/// standing in for a path lookup cost the whole folder's metadata plus a
/// recursive size per subdirectory *per texture*, capped the depth at 3, and
/// matched by basename, so `tex/body.png` and `spa/body.png` collided
/// (viewer-external-asset-api-2026-09-21.md).
pub async fn get_file_relative_content(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    Query(query): Query<RelativeAssetQuery>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    let base = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode)) => inode,
        _ => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };
    if !check_visible(&state, &base, uid) {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    }

    // References are relative to the directory *holding* the base file.
    let start = if base.kind == FileKind::Directory {
        base.id
    } else {
        base.parent_id
    };
    if start == 0 {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    }

    // The reference was written by whoever last wrote the base file, and the
    // reader fetches it with their own session. Checked against the reader
    // alone, a `report.html` someone else put in a shared folder could name
    // `../../private/secret.txt`, and the HTML preview would embed the reader's
    // file into a frame where the author's script runs (PA-38). Asking the
    // author too keeps a reference to what its author could have read anyway.
    // The author is the last writer, not the owner: someone given Write on the
    // reader's own file, or uploading into an `inherit_owner` folder, writes
    // a file the reader owns (SR-12). Where no writer was recorded, the owner
    // stands in.
    let author = state
        .metadata
        .get_content_writer(base.id)
        .ok()
        .flatten()
        .unwrap_or(base.owner_uid);
    let viewers = if author == uid {
        vec![uid]
    } else {
        vec![uid, author]
    };
    let target = match resolve_relative_inode(&state, start, &query.path, &viewers, |parent, name| {
        state
            .metadata
            .lookup(parent.id, name)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
    }) {
        Ok(inode) => inode,
        Err((status, message)) => return (status, message).into_response(),
    };

    let Some(target_uuid) = target.file_uuid.clone() else {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    };

    get_file_content_impl(headers, target_uuid, state)
        .await
        .into_response()
}

pub async fn get_file_content_impl(
    headers: axum::http::HeaderMap,
    uuid: String,
    state: Arc<super::ApiState>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode)) => inode,
        _ => {
            return (StatusCode::NOT_FOUND, "File not found").into_response();
        }
    };

    if !check_visible(&state, &inode, uid) {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    }

    let filename = inode.name.clone();

    let mime_type = crate::common::media_types::content_type_for_name(&filename);

    // The file its backend opened, not a path to open again (SR-91): this
    // serves the downloads, the previews and the index worker's reads.
    let readable = crate::storage::local_read::local_read(
        &state.storage,
        state.metadata.as_ref(),
        Some(&uuid),
        inode.id,
    );

    if let Some(readable) = readable {
        let path = readable.path();
        // Get file size for Range support
        let file_size = match tokio::fs::metadata(&path).await {
            Ok(m) => m.len(),
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };

        // The shared parser: this one read `bytes=-N` as the first N+1 bytes
        // and a reversed range as far as the end (PA-110).
        let range_header = headers.get("range").and_then(|v| v.to_str().ok());
        match crate::common::http::parse_byte_range(range_header, file_size) {
            crate::common::http::ByteRange::NotSatisfiable => {
                return axum::response::Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header("Content-Range", format!("bytes */{}", file_size))
                    .body(Body::empty())
                    .unwrap()
                    .into_response();
            }
            crate::common::http::ByteRange::Full => {}
            crate::common::http::ByteRange::Partial { start, end } => {
                let content_length = end - start + 1;

                match File::open(&path).await {
                    Ok(mut file) => {
                        use tokio::io::{AsyncReadExt, AsyncSeekExt};
                        if let Err(e) = file.seek(std::io::SeekFrom::Start(start)).await {
                            return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
                                .into_response();
                        }
                        let limited = file.take(content_length);
                        let stream = ReaderStream::new(limited);
                        let content_type = served_content_type(&mime_type);
                        let builder = axum::response::Response::builder()
                            .status(StatusCode::PARTIAL_CONTENT)
                            .header(
                                "Content-Range",
                                format!("bytes {}-{}/{}", start, end, file_size),
                            )
                            .header("Content-Length", content_length.to_string())
                            .header("Accept-Ranges", "bytes")
                            .header("Content-Type", &content_type);
                        return guard_user_content(builder, &content_type)
                            .body(Body::from_stream(stream))
                            .unwrap()
                            .into_response();
                    }
                    Err(e) => {
                        return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response()
                    }
                }
            }
        }

        // No Range header: serve full file with Accept-Ranges
        match File::open(&path).await {
            Ok(file) => {
                let stream = ReaderStream::new(file);
                let content_type = served_content_type(&mime_type);
                let builder = axum::response::Response::builder()
                    .status(StatusCode::OK)
                    .header("Content-Length", file_size.to_string())
                    .header("Accept-Ranges", "bytes")
                    .header("Content-Type", &content_type);
                guard_user_content(builder, &content_type)
                    .body(Body::from_stream(stream))
                    .unwrap()
                    .into_response()
            }
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        }
    } else {
        (StatusCode::NOT_FOUND, "File not found in any storage pool").into_response()
    }
}

/// Formats whose container is a plain ZIP (comics, painting apps, design apps, iWork).
fn is_zip_container(filename: &str) -> bool {
    [
        ".zip",
        ".osz",
        ".cbz",
        ".kra",
        ".ora",
        ".sketch",
        ".xd",
        ".procreate",
        ".pages",
        ".numbers",
        ".key",
    ]
    .iter()
    .any(|ext| filename.ends_with(ext))
}

pub async fn list_archive_contents(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    // 1. Get inode by UUID to check permission
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };

    if !check_visible(&state, &inode, uid) {
        return StatusCode::NOT_FOUND.into_response();
    }

    // 2. Open physical file (as its backend opened it: SR-91)
    let Some(readable) =
        crate::storage::local_read::local_read(&state.storage, state.metadata.as_ref(), Some(&uuid), inode.id)
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let path = readable.path().to_path_buf();

    let filename = inode.name.to_lowercase();

    // 3. Read entries based on extension, one of a few heavy reads at a time.
    // The slot goes into the thread that reads, not this future: a client
    // that hangs up drops the future, and the thread - up to 256 MiB of
    // decompression - used to run on with the slot already given back
    // (SD-1). It is told to stop instead.
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return crate::common::heavy_read::busy();
    };
    let cancel = crate::common::heavy_read::Cancel::default();
    let _stop_when_dropped = cancel.on_drop();
    let res = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        list_archive(&path, &filename, ARCHIVE_LIST_MAX_READ, &cancel)
    })
    .await;

    match res {
        Ok(Ok(listing)) if listing.truncated => (
            StatusCode::OK,
            [("X-Archive-Truncated", "true")],
            Json(listing.entries),
        )
            .into_response(),
        Ok(Ok(listing)) => (StatusCode::OK, Json(listing.entries)).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn detect_rom_type(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        _ => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };

    if !check_visible(&state, &inode, uid) {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    }

    let filename = inode.name.to_ascii_lowercase();
    if !filename.ends_with(".zip") {
        return (
            StatusCode::OK,
            Json(RomDetectionResponse {
                is_mame_rom: false,
                system: None,
                confidence: 0.0,
                reason: "Only .zip detection is supported".to_string(),
            }),
        )
            .into_response();
    }

    // As its backend opened it (security-review-2026-10-06.md SR-91).
    let Some(readable) =
        crate::storage::local_read::local_read(&state.storage, state.metadata.as_ref(), Some(&uuid), inode.id)
    else {
        return (StatusCode::NOT_FOUND, "File not found in any storage pool").into_response();
    };
    let path = readable.path().to_path_buf();

    // Reads a ZIP's whole central directory, for whoever asks (a share link
    // reaches this without an account): one of a few heavy reads at a time,
    // the slot held by the thread that reads (SD-8).
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return crate::common::heavy_read::busy();
    };
    let result = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        detect_rom_from_zip_path(&path)
    })
    .await;
    match result {
        Ok(Ok(detection)) => (StatusCode::OK, Json(detection)).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// The children of `ino` that `uid` may see.
///
/// The JSON and SSE handlers below used to carry a copy of this each —
/// directory lookup, visibility check on the directory, child load, visibility
/// filter — so fixing one left the other behind.
///
/// Returns the inodes unshaped: `inode_for_response` is applied per item by the
/// caller, so the SSE version can shape lazily as it streams instead of
/// building the whole list first.
fn resolve_visible_children(
    state: &Arc<super::ApiState>,
    ino: u64,
    uid: u32,
) -> Result<Vec<Arc<Inode>>, axum::response::Response> {
    let not_found = || (StatusCode::NOT_FOUND, "Directory not found").into_response();
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        Ok(None) => return Err(not_found()),
        Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response()),
    };
    if !check_visible(state, &inode, uid) {
        return Err(not_found());
    }
    match state.metadata.get_children_metadata(ino) {
        Ok(children) => Ok(children
            .into_iter()
            .filter(|child| check_visible(state, child, uid))
            .collect()),
        Err(e) => Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response()),
    }
}

#[derive(Deserialize)]
pub struct ListChildrenQuery {
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

/// Children returned in one JSON response. A directory with 100k entries used
/// to serialize all of them — and `inode_for_response` runs a recursive size
/// query per subdirectory, so the cost was per entry, not per byte.
/// The cap is generous because this endpoint is only the
/// fallback for the SSE stream and the client virtualizes the list anyway.
const DEFAULT_CHILDREN_LIMIT: usize = 10_000;

pub async fn get_children(
    headers: axum::http::HeaderMap,
    Path(ino): Path<u64>,
    Query(query): Query<ListChildrenQuery>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let visible = match resolve_visible_children(&state, ino, uid) {
        Ok(visible) => visible,
        Err(response) => return response,
    };

    // Paged after the visibility filter, never before: slicing first would
    // hand back short pages and skip entries at the boundaries, which is the
    // mistake `GET /photos/assets` was deleted for.
    let total = visible.len();
    let offset = query.offset.unwrap_or(0).min(total);
    let limit = query.limit.unwrap_or(DEFAULT_CHILDREN_LIMIT).max(1);
    let end = offset.saturating_add(limit).min(total);
    // One query for the whole page's subdirectories, so `inode_for_response`
    // below finds every size already cached.
    let page = &visible[offset..end];
    let dirs: Vec<u64> = page
        .iter()
        .filter(|child| needs_recursive_size(&state, child))
        .map(|child| child.id)
        .collect();
    recursive_sizes(&state, &dirs, uid);
    let children: Vec<_> = page
        .iter()
        .map(|child| inode_for_viewer(&state, child, uid))
        .collect();

    (
        StatusCode::OK,
        [
            ("X-Total-Count", total.to_string()),
            ("X-Has-More", (end < total).to_string()),
            ("X-Next-Offset", end.to_string()),
        ],
        Json(children),
    )
        .into_response()
}

pub async fn get_children_stream(
    headers: axum::http::HeaderMap,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let visible = match resolve_visible_children(&state, ino, uid) {
        Ok(visible) => visible,
        Err(response) => return response,
    };
    // Same prefetch as the JSON version: one query for every subdirectory,
    // then the stream shapes lazily.
    let dirs: Vec<u64> = visible
        .iter()
        .filter(|child| needs_recursive_size(&state, child))
        .map(|child| child.id)
        .collect();
    recursive_sizes(&state, &dirs, uid);
    // Unpaged on purpose: the point of the stream is that the client starts
    // rendering before the last entry is shaped.
    let stream = stream::iter(visible)
        .map(move |child_arc| {
            let child = inode_for_viewer(&state, &child_arc, uid);
            Ok::<Event, Infallible>(Event::default().json_data(child).unwrap())
        })
        .chain(stream::once(async {
            Ok::<Event, Infallible>(Event::default().event("end").data("done"))
        }));
    Sse::new(stream).into_response()
}

pub async fn get_metadata_by_uuid(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode_arc)) => {
            if check_visible(&state, &inode_arc, uid) {
                (StatusCode::OK, Json(metadata_response(&state, &inode_arc, uid))).into_response()
            } else {
                (StatusCode::NOT_FOUND, "Inode not found").into_response()
            }
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Inode not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(serde::Deserialize)]
pub struct UpdateFileRequest {
    pub content: String,
}

/// How many JSON saves of `PUT /files/:uuid` are parsed at once (SD-9): each
/// holds the text it makes, up to the JSON limit.
fn json_content_slots() -> &'static tokio::sync::Semaphore {
    static SLOTS: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
    SLOTS.get_or_init(|| tokio::sync::Semaphore::new(4))
}

/// `PUT /files/:uuid` — replace a file's contents.
///
/// Accepts either the legacy JSON body `{"content": "<text>"}` (text editors,
/// draw.io) or, for any non-JSON `Content-Type` such as
/// `application/octet-stream`, the raw request body as the new file bytes
/// (binary editors such as the Scratch viewer saving an `.sb3`).
///
/// The body is read last, streamed to a temp file with a cap: a `Bytes`
/// argument collected up to 1 GiB in memory before the file or the caller's
/// Write was looked at, for any uuid, existing or not
/// (security-review-2026-10-06.md SR-88, the shape of SR-2).
pub async fn update_file_content(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
    request: axum::extract::Request,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    let is_json = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| {
            ct.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
        .unwrap_or(false);

    // Look up inode to check permissions
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    match super::util::write_denial(&state, &inode, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return (StatusCode::FORBIDDEN, "Write access denied").into_response()
        }
        Some(status) => return (status, "File not found").into_response(),
    }

    // The JSON form is a text editor's save: the same size the editor opens
    // for (SD-9). It is parsed into a String, so a 1 GiB body of it held
    // about 2 GiB per request; the raw form is only copied from the file.
    let limit = if is_json {
        super::editor_collab::collab_save_body_limit()
    } else {
        super::BODY_LIMIT_FILE as u64
    };
    let declared = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response();
    }
    let staged = match super::upload::StagedBody::receive(request.into_body(), Some(limit)).await {
        Ok(staged) => staged,
        Err(response) => return response,
    };

    // Off the async threads: the JSON form is parsed from the staged file,
    // the raw form is copied from it into the blob in place. Only a few
    // parses run at once, each holding the text it makes.
    let _parse_slot = if is_json {
        match json_content_slots().acquire().await {
            Ok(permit) => Some(permit),
            Err(_) => {
                staged.discard().await;
                return (StatusCode::SERVICE_UNAVAILABLE, "Try again").into_response();
            }
        }
    } else {
        None
    };
    let metadata = state.metadata.clone();
    let (ino, payload) = (inode.id, staged.payload.clone());
    let replaced = tokio::task::spawn_blocking(move || {
        if is_json {
            // Read from the file as it is parsed: reading it whole first
            // held the body twice.
            let file = std::fs::File::open(&payload)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let parsed = serde_json::from_reader::<_, UpdateFileRequest>(std::io::BufReader::new(file))
                .map_err(|e| (StatusCode::BAD_REQUEST, format!("Invalid JSON payload: {}", e)))?;
            metadata.replace_file_contents(ino, parsed.content.as_bytes())
        } else {
            metadata.replace_file_contents_from_file(ino, &payload)
        }
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to replace file contents: {}", e),
            )
        })
    })
    .await
    .unwrap_or_else(|e| Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string())));
    staged.discard().await;
    let updated_inode = match replaced {
        Ok(updated) => updated,
        Err(refusal) => return refusal.into_response(),
    };

    super::util::note_content_writer(&state, updated_inode.id, uid);

    // Broadcast Event (the collab watcher pulls the new content into any
    // open editor session)
    let _ = state
        .event_tx
        .send(crate::common::event::FsEvent::FileModified {
            ino: updated_inode.id,
            parent_ino: updated_inode.parent_id,
        });

    (StatusCode::OK, "File updated successfully").into_response()
}
pub async fn generate_thumbnail_data(read_path: &std::path::Path, ext: &str) -> Option<Vec<u8>> {
    let read_path_buf = read_path.to_path_buf();
    let ext_string = ext.to_string();

    tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        use image::ImageFormat;
        use image::{Rgba, RgbaImage};

        let make_3d_placeholder = || -> Option<Vec<u8>> {
            let size = 256u32;
            let mut img = RgbaImage::new(size, size);

            // Background gradient
            for y in 0..size {
                for x in 0..size {
                    let t = y as f32 / (size - 1) as f32;
                    let r = (16.0 + 24.0 * t) as u8;
                    let g = (20.0 + 36.0 * t) as u8;
                    let b = (34.0 + 72.0 * t) as u8;
                    img.put_pixel(x, y, Rgba([r, g, b, 255]));
                }
            }

            // Draw a simple "cube-like" wireframe icon
            let line =
                |img: &mut RgbaImage, mut x0: i32, mut y0: i32, x1: i32, y1: i32, c: Rgba<u8>| {
                    let dx = (x1 - x0).abs();
                    let sx = if x0 < x1 { 1 } else { -1 };
                    let dy = -(y1 - y0).abs();
                    let sy = if y0 < y1 { 1 } else { -1 };
                    let mut err = dx + dy;
                    loop {
                        if x0 >= 0 && y0 >= 0 && (x0 as u32) < size && (y0 as u32) < size {
                            img.put_pixel(x0 as u32, y0 as u32, c);
                        }
                        if x0 == x1 && y0 == y1 {
                            break;
                        }
                        let e2 = 2 * err;
                        if e2 >= dy {
                            err += dy;
                            x0 += sx;
                        }
                        if e2 <= dx {
                            err += dx;
                            y0 += sy;
                        }
                    }
                };

            let c1 = Rgba([156, 163, 175, 255]);
            let c2 = Rgba([99, 102, 241, 255]);
            let (x, y, w, h) = (72i32, 84i32, 88i32, 72i32);
            let ox = 24i32;
            let oy = -20i32;

            // front
            line(&mut img, x, y, x + w, y, c1);
            line(&mut img, x + w, y, x + w, y + h, c1);
            line(&mut img, x + w, y + h, x, y + h, c1);
            line(&mut img, x, y + h, x, y, c1);
            // back
            line(&mut img, x + ox, y + oy, x + w + ox, y + oy, c2);
            line(&mut img, x + w + ox, y + oy, x + w + ox, y + h + oy, c2);
            line(&mut img, x + w + ox, y + h + oy, x + ox, y + h + oy, c2);
            line(&mut img, x + ox, y + h + oy, x + ox, y + oy, c2);
            // connectors
            line(&mut img, x, y, x + ox, y + oy, c2);
            line(&mut img, x + w, y, x + w + ox, y + oy, c2);
            line(&mut img, x + w, y + h, x + w + ox, y + h + oy, c2);
            line(&mut img, x, y + h, x + ox, y + h + oy, c2);

            let mut buf = std::io::Cursor::new(Vec::new());
            image::DynamicImage::ImageRgba8(img)
                .write_to(&mut buf, ImageFormat::Png)
                .ok()?;
            Some(buf.into_inner())
        };

        if crate::common::media_types::is_thumbnail_executable_extension(&ext_string) {
            // Windows executables: render the embedded application icon
            // (icon index 0) with its transparency preserved. No icon group
            // means no thumbnail, and the client falls back to the generic icon.
            let icon = crate::common::pe_icon::extract_primary_icon(&read_path_buf)?;
            let icon = if icon.width() > 256 || icon.height() > 256 {
                icon.thumbnail(256, 256)
            } else {
                icon
            };
            return crate::common::thumbnail::encode_webp_lossless_rgba(&icon);
        }

        let is_video = crate::common::media_types::is_thumbnail_video_extension(&ext_string);
        let is_audio = crate::common::media_types::is_thumbnail_audio_extension(&ext_string);
        let is_3d = crate::common::media_types::is_thumbnail_3d_extension(&ext_string);
        let needs_imagemagick =
            crate::common::media_types::is_imagemagick_thumbnail_extension(&ext_string);
        let needs_ffmpeg_image_fallback = matches!(ext_string.as_str(), "apng" | "avif");
        let is_heic = matches!(ext_string.as_str(), "heic" | "heif");
        let is_jxr = ext_string == "jxr";
        let needs_first_frame = matches!(
            ext_string.as_str(),
            "apng"
                | "arw"
                | "avif"
                | "cr2"
                | "cr3"
                | "dng"
                | "j2c"
                | "j2k"
                | "jp2"
                | "jpc"
                | "jxl"
                | "nef"
                | "orf"
                | "psb"
                | "psd"
                | "raf"
                | "rw2"
        );
        let is_xbm = ext_string == "xbm";
        let is_xpm = ext_string == "xpm";
        let is_xcf = ext_string == "xcf";
        let is_svg = ext_string == "svg";
        let is_icns = ext_string == "icns";

        let raw_data = if is_video {
            if let Some(frame) = video_poster_frame(&read_path_buf) {
                frame
            } else {
                // FALLBACK: Try to extract cover art (for audio-only containers)
                run_thumbnail_ffmpeg(
                    &[],
                    &read_path_buf,
                    &["-an", "-vframes", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
                )
                .filter(|o| o.status.success() && !o.stdout.is_empty())
                .map(|o| o.stdout)?
            }
        } else if is_audio {
            // Extract cover art using ffmpeg
            let output = run_thumbnail_ffmpeg(
                &[],
                &read_path_buf,
                &["-an", "-vframes", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
            )?;

            if !output.status.success() || output.stdout.is_empty() {
                return None; // No cover art
            }
            output.stdout
        } else if is_icns {
            // Use icns crate to extract the largest icon
            let file = std::fs::File::open(&read_path_buf).ok()?;
            let icon_family = icns::IconFamily::read(file).ok()?;
            // Try to get the highest resolution icon
            for icon_type in [
                icns::IconType::RGBA32_512x512,
                icns::IconType::RGBA32_256x256,
                icns::IconType::RGB24_128x128,
                icns::IconType::RGB24_48x48,
                icns::IconType::RGB24_32x32,
                icns::IconType::RGB24_16x16,
            ] {
                if let Ok(image) = icon_family.get_icon_with_type(icon_type) {
                    let mut buf = Vec::new();
                    if image.write_png(&mut buf).is_ok() {
                        return Some(buf); // Already PNG, image::load_from_memory will handle it
                    }
                }
            }
            return None;
        } else if is_heic {
            match crate::common::thumbnail::decode_heic_primary_png(&read_path_buf, Some(512)) {
                Ok(bytes) => bytes,
                Err(error) => {
                    tracing::warn!(
                        path = %read_path_buf.display(),
                        %error,
                        "thumbnail: failed to decode the HEIC primary image"
                    );
                    return None;
                }
            }
        } else if is_jxr {
            match crate::common::thumbnail::decode_jxr_primary_png(&read_path_buf, Some(512)) {
                Ok(bytes) => bytes,
                Err(error) => {
                    tracing::warn!(
                        path = %read_path_buf.display(),
                        %error,
                        "thumbnail: failed to decode the JXR primary image"
                    );
                    return None;
                }
            }
        } else if is_svg {
            // Not ImageMagick, which draws SVG through MVG (PA-154).
            match crate::common::thumbnail::render_svg_png(&read_path_buf, 512) {
                Ok(png) => png,
                Err(error) => {
                    tracing::debug!(%error, "thumbnail: SVG could not be drawn");
                    return None;
                }
            }
        } else if needs_imagemagick {
            // Convert layered, RAW, vector, and browser-unfriendly image formats to PNG.
            // The input names its coder: the file is read as what its name
            // says, or not at all (PA-154).
            if crate::common::imagemagick::coder_for_extension(&ext_string).is_none() {
                tracing::debug!(ext = ext_string, "thumbnail: no ImageMagick coder reads this extension");
                return None;
            }
            let mut args = Vec::new();
            if is_xbm {
                // XBM is 1-bit; flatten to white background for predictable thumbnails.
                args.push("-background".to_string());
                args.push("white".to_string());
                args.push("-alpha".to_string());
                args.push("remove".to_string());
            } else if is_xcf || is_xpm {
                // For XCF/XPM, flatten to ensure alpha/layers are merged deterministically.
                args.push("-flatten".to_string());
            }
            args.push("-auto-orient".to_string());
            args.push("-thumbnail".to_string());
            args.push("512x512>".to_string());

            let output = run_thumbnail_imagemagick(&read_path_buf, &ext_string, needs_first_frame, &args);
            if let Some(output) =
                output.filter(|output| output.status.success() && !output.stdout.is_empty())
            {
                output.stdout
            } else if needs_ffmpeg_image_fallback {
                let fallback = run_thumbnail_ffmpeg(
                    &[],
                    &read_path_buf,
                    &["-map", "0:v:0", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
                )?;

                if !fallback.status.success() || fallback.stdout.is_empty() {
                    tracing::debug!(ext = ext_string, "ImageMagick conversion failed");
                    return None;
                }
                fallback.stdout
            } else {
                tracing::debug!(ext = ext_string, "ImageMagick conversion failed");
                return None;
            }
        } else if is_3d {
            // 3D formats do not have a generic decoder here; provide a deterministic placeholder.
            return make_3d_placeholder();
        } else {
            // Read image normally, if it is small enough to hold (SR-31)
            crate::common::thumbnail::read_for_decode(&read_path_buf)?
        };

        let (mut img, baked_orientation) =
            decode_thumbnail_image(&read_path_buf, &ext_string, &raw_data, needs_imagemagick)?;
        if !baked_orientation {
            // Direct decodes keep the source orientation metadata, so normalize it here.
            // The bytes are already in memory: read the tag from them and only
            // fall back to exiftool for formats this reader does not parse.
            let orientation = crate::common::exif_orientation::read_orientation_from_bytes(&raw_data)
                .unwrap_or_else(|| {
                    if crate::common::media_types::is_exif_rotatable_extension(&ext_string) {
                        crate::common::exif_orientation::read_orientation_numeric(&read_path_buf)
                    } else {
                        1
                    }
                });
            img = crate::common::exif_orientation::apply_orientation(img, orientation);
        }
        let thumb = img.thumbnail(256, 256);
        crate::common::thumbnail::encode_thumbnail_webp_lossy(&thumb)
    })
    .await
    .unwrap_or(None)
}

#[derive(serde::Deserialize)]
pub struct RotateFileRequest {
    pub delta_degrees: i32,
}

#[derive(serde::Serialize)]
pub struct RotateFileResponse {
    pub orientation_degrees: u16,
    pub rotated_at: i64,
}

pub async fn rotate_image_file(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<RotateFileRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    match super::util::write_denial(&state, &inode, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return (StatusCode::FORBIDDEN, "Write access denied").into_response()
        }
        Some(status) => return (status, "File not found").into_response(),
    }

    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    if !crate::common::media_types::is_exif_rotatable_extension(&ext) {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "This file format does not support EXIF rotation",
        )
            .into_response();
    }

    let Some(read_path) = state.storage.get_read_path(&uuid) else {
        return (StatusCode::NOT_FOUND, "Original file not found").into_response();
    };

    // Read the tag, add, write it back: two rotations of one file at once both
    // read the old orientation and one of them is lost. They take turns per
    // file, held until the tag and the stored orientation are written. The web
    // client sends one at a time, but two tabs, or a pinch right after a
    // button, need not (PA-149).
    let _rotation_turn = {
        type Turns = parking_lot::Mutex<std::collections::HashMap<String, Arc<tokio::sync::Mutex<()>>>>;
        static TURNS: std::sync::OnceLock<Turns> = std::sync::OnceLock::new();
        let turn = {
            let mut turns = TURNS.get_or_init(Default::default).lock();
            // Forget the files nobody is rotating, so the map stays small.
            turns.retain(|_, turn| Arc::strong_count(turn) > 1);
            turns
                .entry(uuid.clone())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        turn.lock_owned().await
    };
    let delta_degrees = payload.delta_degrees;
    let task_read_path = read_path.clone();
    // Every pool in the group holds the same bytes, and `rebuild_worker`
    // decides which copy to mirror from by comparing their mtimes. This write
    // deliberately keeps the mtime where it was, so there is no "this one is
    // newer" for it to follow: the tag goes to each copy instead
    // (rotate-touches-mtime-2026-09-21.md).
    let task_mirrors = state.storage.get_mirrors_for_uuid(&uuid);
    let write_result = tokio::task::spawn_blocking(move || {
        let current = crate::common::exif_orientation::read_orientation_numeric(&task_read_path);
        let current_degrees = crate::common::exif_orientation::orientation_to_degrees(current);
        let new_degrees = crate::common::exif_orientation::normalize_degrees(
            current_degrees as i32 + delta_degrees,
        );
        let new_orientation = crate::common::exif_orientation::degrees_to_orientation(new_degrees);
        crate::common::exif_orientation::write_orientation(&task_read_path, new_orientation)?;
        let mut mirrors_written = true;
        for mirror in task_mirrors.iter().filter(|path| **path != task_read_path) {
            if let Err(error) =
                crate::common::exif_orientation::write_orientation(mirror, new_orientation)
            {
                tracing::warn!(mirror = %mirror.display(), %error, "failed to rotate a mirror");
                mirrors_written = false;
            }
        }
        Ok::<_, String>((new_orientation, mirrors_written))
    })
    .await;

    let (new_orientation, mirrors_written) = match write_result {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(e)) => return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let orientation_string =
        crate::common::exif_orientation::numeric_to_orientation_string(new_orientation);

    let _ = state
        .media_metadata_store
        .update_orientation(&uuid, orientation_string);

    // The EXIF tag is written; respond right away so the client stays snappy.
    // Derivative regeneration (preview/thumbnail) and change propagation run in
    // the background — the open viewer renders the rotation client-side anyway
    // and other consumers are notified via SSE/fs events once files are fresh.
    let bg_state = state.clone();
    let bg_uuid = uuid.clone();
    let bg_inode = inode.clone();
    let bg_read_path = read_path.clone();
    let bg_orientation_string = orientation_string;
    let bg_mirrors_written = mirrors_written;
    tokio::spawn(async move {
        if let Ok(assets) = bg_state.photo_store.list_assets_by_file_uuid(&bg_uuid) {
            for asset in assets {
                let _ = bg_state
                    .photo_store
                    .update_asset_orientation(asset.id, bg_orientation_string);
                if let Err(error) = bg_state.photo_store.mark_asset_derivative_status(
                    asset.id,
                    crate::stores::photo_store::derivative_status::PENDING,
                    None,
                ) {
                    tracing::warn!(asset_id = asset.id, %error, "failed to mark the derivative pending");
                }
                super::photos::remove_cached_photo_previews(&bg_state.storage, &asset.file_uuid)
                    .await;
                // The preview worker rebuilds it: this reason is the one it
                // acts on, and the FileModified event below does the same for
                // the thumbnail worker.
                if let Ok(Some(updated)) = bg_state.photo_store.get_asset(asset.id) {
                    super::photos::emit_photo_asset_changed(
                        &bg_state,
                        &updated,
                        super::photos::DERIVATIVE_REGENERATE_REASON,
                    );
                }
            }
        }

        // Two pieces of derived state are retired by hand here, because the
        // mtime below stays put on purpose and both of them read "has the
        // content changed?" off the `(size, mtime)` pair, which an EXIF
        // rotation leaves exactly where it was
        // (rotate-touches-mtime-2026-09-21.md):
        //
        //  - the caption, written from the picture as it was lying, and
        //  - `rag_index_state`, whose stored pair makes the re-index this
        //    event is about return "already indexed" without running.
        //
        // Dropping the caption without the second one would leave the photo
        // with no caption at all, so they go together.
        let _ = bg_state.media_metadata_store.delete_image_caption(&bg_uuid);
        let _ = bg_state.metadata.clear_rag_index_state(&bg_uuid);

        // exiftool rewrote the storage file directly, bypassing the VFS, so mirror
        // the new size onto the inode and broadcast the modification. This drives
        // the frontend fs-watchers, the thumbnail worker and the background photo
        // pipeline, like any normal edit.
        //
        // The mtime is left alone: a rotation changes the orientation, not the
        // content, and stamping it would push the file to the top of an
        // mtime-sorted listing and — for a photo with no capture time — to
        // "today" in the timeline, which reads off `modified_at`. Nothing here
        // needs it: the thumbnail and photo workers act on the event itself, the
        // preview is invalidated above, and the thumbnail <img> is refreshed by
        // the `AttributesChanged` the thumbnail worker sends once it has written
        // one. `ctime` still moves, as it would for any attribute write.
        // Size and ctime (and mtime below) only: the inode was read before
        // the rotation, and its other columns may have changed since (PA-86).
        let mut touched = crate::common::metadata::InodeUpdate::default();
        if let Ok(fs_meta) = tokio::fs::metadata(&bg_read_path).await {
            touched.size = Some(fs_meta.len());
        }
        touched.ctime = Some(std::time::SystemTime::now());
        if !bg_mirrors_written {
            // A mirror was left holding the old orientation, and with every
            // copy's mtime equal the rebuild worker has nothing to tell them
            // apart by. Stamping the one we did write makes it the newest, so
            // the group heals from it — the date is worth less than the pools
            // agreeing on what the file is.
            let now = std::time::SystemTime::now();
            touched.mtime = Some(now);
            if let Ok(handle) = std::fs::File::options().write(true).open(&bg_read_path) {
                let _ = handle.set_times(std::fs::FileTimes::new().set_modified(now));
            }
        }
        let _ = bg_state.metadata.update_inode(bg_inode.id, &touched);
        let _ = bg_state
            .event_tx
            .send(crate::common::event::FsEvent::FileModified {
                ino: bg_inode.id,
                parent_ino: bg_inode.parent_id,
            });
    });

    let rotated_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    (
        StatusCode::OK,
        Json(RotateFileResponse {
            orientation_degrees: crate::common::exif_orientation::orientation_to_degrees(
                new_orientation,
            ),
            rotated_at,
        }),
    )
        .into_response()
}

pub async fn get_file_thumbnail(
    State(state): State<Arc<super::ApiState>>,
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    tracing::debug!(uuid, uid, "thumbnail requested");

    // 1. Get inode by UUID to check permission
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        _ => {
            tracing::debug!(uuid, "inode not found");
            return StatusCode::NOT_FOUND.into_response();
        }
    };

    if !check_visible(&state, &inode, uid) {
        tracing::debug!(uuid, "permission denied for thumbnail");
        return StatusCode::NOT_FOUND.into_response();
    }

    // Skip thumbnails for physical storage (numeric UUIDs)
    if uuid.chars().all(|c| c.is_ascii_digit()) {
        return StatusCode::NOT_IMPLEMENTED.into_response();
    }

    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    let is_heic = matches!(ext.as_str(), "heic" | "heif");

    // 2. Try to find an existing thumbnail mirror.
    // Thumbnails can be replaced in place (e.g. after an EXIF rotation), so serve
    // them with a revalidation-based cache: an ETag derived from the cached file's
    // mtime/size, and `no-cache` so browsers ask again (getting a cheap 304 while
    // unchanged and fresh bytes as soon as the thumbnail is regenerated).
    let storage = &state.storage;
    let thumb_paths = storage.get_thumbnail_paths(&uuid);
    let if_none_match = headers
        .get(axum::http::header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);

    for path in &thumb_paths {
        if path.exists() {
            if is_heic && !crate::common::thumbnail::heic_primary_cache_marker_path(path).exists() {
                continue;
            }
            tracing::debug!(uuid, "serving cached thumbnail");
            let etag = tokio::fs::metadata(path).await.ok().map(|meta| {
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                format!("\"{:x}-{:x}\"", mtime, meta.len())
            });
            if let (Some(etag), Some(if_none_match)) = (&etag, &if_none_match) {
                if if_none_match == etag {
                    return axum::response::Response::builder()
                        .status(StatusCode::NOT_MODIFIED)
                        .header("ETag", etag.clone())
                        .header("Cache-Control", "private, no-cache")
                        .body(Body::empty())
                        .unwrap()
                        .into_response();
                }
            }
            if let Ok(file) = File::open(path).await {
                let stream = ReaderStream::new(file);
                let mut builder = axum::response::Response::builder()
                    .header("Content-Type", "image/webp")
                    .header("Cache-Control", "private, no-cache");
                if let Some(etag) = etag {
                    builder = builder.header("ETag", etag);
                }
                return builder
                    .body(Body::from_stream(stream))
                    .unwrap()
                    .into_response();
            }
        }
    }

    if !is_thumbnail_supported_ext(&ext) {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }

    // Nothing cached yet. Thumbnails are produced by `thumbnail_worker` as part
    // of the upload pipeline, never by the request that happens to ask first:
    // generating here turned every client retry into another decode of the same
    // file (media-job-queue-2026-09-16.md).
    tracing::debug!(uuid, "cached thumbnail not ready");
    axum::response::Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header("Cache-Control", "no-store")
        .body(Body::empty())
        .unwrap()
        .into_response()
}

/// Most files one ZIP download may hold, and their total size. The files
/// were collected with no bound, by walking the whole tree below the chosen
/// folders on the async runtime (PA-202).
const ZIP_MAX_FILES: usize = 50_000;
/// Most items (files and folders) one ZIP download may be asked for. Each is
/// resolved with its own lookups before the file count limit is reached, and a
/// request body of 1 MiB holds tens of thousands of them.
pub(crate) const ZIP_MAX_SELECTION: usize = 10_000;
const ZIP_MAX_BYTES: u64 = 64 * 1024 * 1024 * 1024;

/// What a ZIP download collects so far, against its bounds.
struct ZipCollection {
    entries: Vec<(String, String)>,
    bytes: u64,
    max_files: usize,
    max_bytes: u64,
}

impl ZipCollection {
    fn add(&mut self, path: String, inode: &crate::common::inode::Inode) -> Result<(), (StatusCode, String)> {
        let Some(uuid) = &inode.file_uuid else {
            return Ok(());
        };
        self.bytes = self.bytes.saturating_add(inode.size);
        if self.entries.len() >= self.max_files || self.bytes > self.max_bytes {
            return Err(self.too_large());
        }
        self.entries.push((path, uuid.clone()));
        Ok(())
    }

    fn too_large(&self) -> (StatusCode, String) {
        (
            StatusCode::PAYLOAD_TOO_LARGE,
            format!(
                "Too much for one ZIP (at most {} files and {} MiB); download fewer folders at a time",
                self.max_files,
                self.max_bytes >> 20
            ),
        )
    }
}

/// The `(archive path, file uuid)` entries of a ZIP of `roots`: each is an
/// inode and the path it takes in the archive (its name when `None`). A
/// folder brings every file below it that `uid` can see. Synchronous and
/// bounded (`ZIP_MAX_FILES` / `ZIP_MAX_BYTES`): run it on a blocking thread.
pub(crate) fn collect_zip_entries(
    state: &super::ApiState,
    roots: &[(u64, Option<String>)],
    uid: u32,
) -> Result<Vec<(String, String)>, (StatusCode, String)> {
    collect_zip_entries_within(state, roots, uid, ZIP_MAX_FILES, ZIP_MAX_BYTES)
}

fn collect_zip_entries_within(
    state: &super::ApiState,
    roots: &[(u64, Option<String>)],
    uid: u32,
    max_files: usize,
    max_bytes: u64,
) -> Result<Vec<(String, String)>, (StatusCode, String)> {
    let mut collection = ZipCollection { entries: Vec::new(), bytes: 0, max_files, max_bytes };
    for (ino, path) in roots {
        let Ok(Some(inode)) = state.metadata.get_inode(*ino) else {
            continue;
        };
        if !check_visible(state, &inode, uid) {
            continue;
        }
        let path = path.clone().unwrap_or_else(|| inode.name.clone());
        match inode.kind {
            FileKind::Directory => collect_directory(state, &inode, &path, uid, &mut collection)?,
            FileKind::File => collection.add(path, &inode)?,
            _ => {} // Symlinks and the like are not archived.
        }
    }
    Ok(collection.entries)
}

/// Every visible file below `dir`, as `prefix/<path below dir>`: from one
/// query of the files below it and one batch of their inodes, where the
/// backend has that query; otherwise by walking the tree.
fn collect_directory(
    state: &super::ApiState,
    dir: &crate::common::inode::Inode,
    prefix: &str,
    uid: u32,
    collection: &mut ZipCollection,
) -> Result<(), (StatusCode, String)> {
    let internal = |error: Box<dyn std::error::Error + Send + Sync>| {
        (StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
    };
    // Files the user cannot see do not count against the limit, but reading
    // them is work too: bounded at a few times the limit.
    let scan_limit = (collection.max_files - collection.entries.len()).saturating_mul(4);
    let Some(files) = state
        .metadata
        .list_descendant_files(dir.id, scan_limit + 1)
        .map_err(internal)?
    else {
        return walk_directory(state, dir.id, prefix, uid, collection);
    };
    if files.len() > scan_limit {
        return Err(collection.too_large());
    }
    let dir_path = state.metadata.get_path(dir.id).map_err(internal)?.unwrap_or_default();
    let below = format!("{}/", dir_path.trim_end_matches('/'));
    // Inline files have no stored content to archive.
    let files: Vec<_> = files.into_iter().filter(|file| !file.inline).collect();
    let mut inodes = std::collections::HashMap::with_capacity(files.len());
    for chunk in files.chunks(512) {
        let inos: Vec<u64> = chunk.iter().map(|file| file.ino).collect();
        for inode in state.metadata.get_inodes(&inos).map_err(internal)? {
            inodes.insert(inode.id, inode);
        }
    }
    for file in files {
        let Some(inode) = inodes.get(&file.ino) else {
            continue;
        };
        if !check_visible(state, inode, uid) {
            continue;
        }
        let relative = file.path.strip_prefix(&below).unwrap_or(&inode.name);
        collection.add(format!("{prefix}/{relative}"), inode)?;
    }
    Ok(())
}

/// The walk for backends without the descendant query (and the folders
/// that only hold mount points), under the same bounds. A work list, not a
/// call per folder, in the order the calls would have taken (SE-54).
fn walk_directory(
    state: &super::ApiState,
    ino: u64,
    prefix: &str,
    uid: u32,
    collection: &mut ZipCollection,
) -> Result<(), (StatusCode, String)> {
    // Entries to visit, the next one last.
    let mut work: Vec<(u64, String)> = Vec::new();
    let push_entries = |work: &mut Vec<(u64, String)>, folder: u64, prefix: &str| {
        let entries = state.metadata.readdir(folder).unwrap_or_default();
        work.extend(
            entries
                .into_iter()
                .rev()
                .map(|entry| (entry.ino, format!("{prefix}/{}", entry.name))),
        );
    };
    push_entries(&mut work, ino, prefix);
    while let Some((entry_ino, path)) = work.pop() {
        let Ok(Some(child)) = state.metadata.get_inode(entry_ino) else {
            continue;
        };
        if !check_visible(state, &child, uid) {
            continue;
        }
        match child.kind {
            FileKind::Directory => push_entries(&mut work, child.id, &path),
            FileKind::File => collection.add(path, &child)?,
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod zip_collection_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::metadata::ROOT_INODE;

    /// /photos (uid 1000) with a.jpg (5 bytes), sub/b.jpg (7 bytes) and
    /// someone else's secret.txt.
    fn tree() -> Arc<super::super::ApiState> {
        let state = test_state();
        let add = |id: u64, parent: u64, name: &str, kind: FileKind, owner: u32, size: u64| {
            let mut inode = make_inode(id, parent, name, kind, owner);
            inode.size = size;
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        };
        add(10, ROOT_INODE, "photos", FileKind::Directory, 1000, 0);
        add(11, 10, "a.jpg", FileKind::File, 1000, 5);
        add(12, 10, "sub", FileKind::Directory, 1000, 0);
        add(13, 12, "b.jpg", FileKind::File, 1000, 7);
        add(14, 10, "secret.txt", FileKind::File, 2000, 3);
        state
    }

    /// PA-202: a folder brings the files below it that the user can see,
    /// under the folder's name — from the descendant query, and the same
    /// from the walk kept for backends without it.
    #[test]
    fn a_folder_zips_the_visible_files_below_it() {
        let state = tree();
        let mut entries = collect_zip_entries(&state, &[(10, None)], 1000).unwrap();
        entries.sort();
        assert_eq!(
            entries,
            vec![
                ("photos/a.jpg".to_string(), "uuid-11".to_string()),
                ("photos/sub/b.jpg".to_string(), "uuid-13".to_string()),
            ]
        );
        let mut walked = ZipCollection { entries: Vec::new(), bytes: 0, max_files: 10, max_bytes: 100 };
        walk_directory(&state, 10, "photos", 1000, &mut walked).unwrap();
        walked.entries.sort();
        assert_eq!(walked.entries, entries);
    }

    /// PA-202: past the file count or the total size, the download is
    /// refused (413) rather than built.
    #[test]
    fn a_zip_past_its_bounds_is_refused() {
        let state = tree();
        let too_many = collect_zip_entries_within(&state, &[(10, None)], 1000, 1, 1 << 30).unwrap_err();
        assert_eq!(too_many.0, StatusCode::PAYLOAD_TOO_LARGE);
        let too_big = collect_zip_entries_within(&state, &[(10, None)], 1000, 10, 11).unwrap_err();
        assert_eq!(too_big.0, StatusCode::PAYLOAD_TOO_LARGE);
        assert!(collect_zip_entries_within(&state, &[(10, None)], 1000, 2, 12).is_ok());
    }
}

#[cfg(test)]
mod zip_selection_tests {
    use super::*;

    /// A selection past the cap is refused before anything is looked up.
    #[tokio::test]
    async fn a_selection_past_the_cap_is_refused() {
        let state = crate::api::test_support::test_state();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", "1000".parse().unwrap());
        let response = download_batch(
            headers,
            State(state),
            Json(DownloadBatchRequest { ids: vec![1; ZIP_MAX_SELECTION + 1] }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}

#[cfg(test)]
mod zip_entry_name_tests {
    use super::*;

    /// SD-51: a name the tree holds from FUSE or SMB is written to the ZIP
    /// without a backslash or a control character, and two that come to the
    /// same entry stay two.
    #[test]
    fn entry_names_carry_no_backslash_or_control_character() {
        let mut taken = std::collections::HashSet::new();
        let name = |path: &str, taken: &mut std::collections::HashSet<String>| zip_entry_name(path, taken);
        assert_eq!(name("photos/a.jpg", &mut taken), "photos/a.jpg");
        assert_eq!(name("share/..\\..\\x.bat", &mut taken), "share/.._.._x.bat");
        assert_eq!(name("a\nb/c\u{1b}[2J.txt", &mut taken), "a_b/c_[2J.txt");
        assert_eq!(name("share/日本語 名前.txt", &mut taken), "share/日本語 名前.txt");
        // The same entry twice (two selected files of one name, or two names that fold together).
        assert_eq!(name("photos/a.jpg", &mut taken), "photos/a (2).jpg");
        assert_eq!(name("photos/a.jpg", &mut taken), "photos/a (3).jpg");
        assert_eq!(name("x/a\\b", &mut taken), "x/a_b");
        assert_eq!(name("x/a_b", &mut taken), "x/a_b (2)");
        // No extension in a folder name that has a dot.
        assert_eq!(name("v1.2/readme", &mut taken), "v1.2/readme");
        assert_eq!(name("v1.2/readme", &mut taken), "v1.2/readme (2)");
        assert_eq!(name("", &mut taken), "_");
    }

    /// The writer end to end: the entry names of a real stream.
    #[test]
    fn a_zip_of_odd_names_has_plain_entries() {
        use std::io::Write;
        let mut taken = std::collections::HashSet::new();
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for path in ["d/..\\..\\x.bat", "d/a\nb", "d/..\\..\\x.bat"] {
            zip.start_file(zip_entry_name(path, &mut taken), SimpleFileOptions::default()).unwrap();
            zip.write_all(b"x").unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        let archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let names: Vec<_> = archive.file_names().map(str::to_string).collect();
        assert_eq!(names, ["d/.._.._x.bat", "d/a_b", "d/.._.._x (2).bat"]);
    }
}

#[derive(serde::Deserialize)]
pub struct DownloadBatchRequest {
    pub ids: Vec<u64>,
}

pub async fn download_batch(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<DownloadBatchRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    if payload.ids.len() > ZIP_MAX_SELECTION {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Too many items selected for one ZIP").into_response();
    }
    let roots: Vec<(u64, Option<String>)> = payload.ids.into_iter().map(|id| (id, None)).collect();
    // One of a few ZIP streams at a time per requester (SD-3).
    let Some(slot) = crate::common::heavy_read::enter_stream().await else {
        return crate::common::heavy_read::busy();
    };
    let collect_state = state.clone();
    let files_to_zip = match tokio::task::spawn_blocking(move || {
        collect_zip_entries(&collect_state, &roots, uid)
    })
    .await
    {
        Ok(Ok(files)) => files,
        Ok(Err(rejection)) => return rejection.into_response(),
        Err(error) => return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    };

    if files_to_zip.is_empty() {
        return (StatusCode::NOT_FOUND, "No accessible files found").into_response();
    }

    stream_zip_response(
        state,
        files_to_zip,
        "attachment; filename=\"download.zip\"".to_string(),
        slot,
    )
}

/// Chunk size handed from the ZIP writer thread to the HTTP response.
const ZIP_STREAM_CHUNK: usize = 256 * 1024;
/// Chunks the ZIP writer may run ahead of the client.
const ZIP_STREAM_CHUNKS_IN_FLIGHT: usize = 4;

/// `Write` adapter that forwards buffered chunks to the response body channel.
/// Runs on the blocking thread that drives the `ZipWriter`; if the client
/// disconnects the channel closes and the next write fails, which stops the
/// archive early instead of building it for nobody. A client that stays
/// connected but takes nothing for the stall limit ends it the same way
/// (SD-3): the thread used to wait for it for as long as the connection
/// stayed open, and a few hundred such waits filled the blocking pool that
/// every `tokio::fs` call and `spawn_blocking` shares.
struct ChannelWriter {
    out: crate::common::heavy_read::Outlet,
    buf: Vec<u8>,
}

impl ChannelWriter {
    fn send_buf(&mut self) -> std::io::Result<()> {
        use crate::common::heavy_read::Sent;
        if self.buf.is_empty() {
            return Ok(());
        }
        let chunk = bytes::Bytes::from(std::mem::take(&mut self.buf));
        self.buf.reserve(ZIP_STREAM_CHUNK);
        match self.out.send(chunk) {
            Sent::Taken => Ok(()),
            Sent::Gone => Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "client disconnected")),
            Sent::Stalled => Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "the client did not read the download in time",
            )),
        }
    }
}

impl Write for ChannelWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.buf.extend_from_slice(data);
        if self.buf.len() >= ZIP_STREAM_CHUNK {
            self.send_buf()?;
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.send_buf()
    }
}

/// Stream a ZIP of `(archive_path, file_uuid)` entries as the response body.
/// Files are copied through a fixed-size buffer and the archive is emitted
/// incrementally (data-descriptor mode), so memory use is independent of the
/// total download size. Shared by the batch download and the public share
/// download endpoints.
///
/// `slot` (from [`crate::common::heavy_read::enter_stream`]) goes into the
/// thread that builds the archive and is given back when that thread ends,
/// however the client behaves.
pub(crate) fn stream_zip_response(
    state: Arc<super::ApiState>,
    files: Vec<(String, String)>,
    content_disposition: String,
    slot: crate::common::heavy_read::HeavyRead,
) -> axum::response::Response {
    let (out, body_stream) =
        crate::common::heavy_read::outlet(ZIP_STREAM_CHUNKS_IN_FLIGHT, crate::common::heavy_read::stall_limit());
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let error_out = out.clone();
        let result = (|| -> std::io::Result<()> {
            let mut zip = zip::ZipWriter::new_stream(ChannelWriter {
                out,
                buf: Vec::with_capacity(ZIP_STREAM_CHUNK),
            });
            let options = SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated)
                .unix_permissions(0o644);
            let mut taken = std::collections::HashSet::new();
            for (path, uuid) in files {
                let Some(physical_path) = state.storage.get_read_path(&uuid) else {
                    continue;
                };
                let Ok(mut file) = std::fs::File::open(&physical_path) else {
                    continue;
                };
                zip.start_file(zip_entry_name(&path, &mut taken), options)
                    .map_err(std::io::Error::other)?;
                std::io::copy(&mut file, &mut zip)?;
            }
            let mut writer = zip.finish().map_err(std::io::Error::other)?;
            writer.flush()
        })();
        // A stalled body is already broken, and its channel is full.
        if let Err(error) = result {
            if !error_out.is_stalled() && !error_out.is_gone() {
                let _ = error_out.send_error(error);
            }
        }
    });

    let body = Body::from_stream(body_stream);
    axum::response::Response::builder()
        .header("Content-Type", "application/zip")
        .header("Content-Disposition", content_disposition)
        .body(body)
        .unwrap()
}

/// A ZIP entry's name from a path in the tree (security-review-2026-10-10.md
/// SD-51). Names reach the tree from FUSE, SMB and Google Drive that the
/// Web's name check never saw; a backslash is a separator to the tools that
/// unpack on Windows (`..\\..\\x.bat` leaves the folder), and a control
/// character garbles a terminal. Both become `_` in each component. Two paths
/// that come to the same name (`a\\b` and `a_b`, or two selected files of one
/// name) are told apart with ` (2)`, ` (3)`, ... before the extension, as the
/// writer refuses a name it has.
fn zip_entry_name(path: &str, taken: &mut std::collections::HashSet<String>) -> String {
    let name: String = path
        .split('/')
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .map(|part| {
            part.chars()
                .map(|ch| if ch == '\\' || ch.is_control() { '_' } else { ch })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/");
    let name = if name.is_empty() { "_".to_string() } else { name };
    if taken.insert(name.clone()) {
        return name;
    }
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > name.rfind('/').map_or(0, |slash| slash + 1) => name.split_at(dot),
        _ => (name.as_str(), ""),
    };
    (2..)
        .map(|n| format!("{stem} ({n}){extension}"))
        .find(|candidate| taken.insert(candidate.clone()))
        .expect("an unbounded range")
}

/// Largest single archive entry that may be extracted into memory for
/// preview (`FS_ARCHIVE_EXTRACT_MAX_BYTES`, default 256 MiB). Protects
/// against "zip bombs": a few KiB of compressed input expanding to gigabytes.
fn archive_extract_max_bytes() -> u64 {
    crate::common::env::env_positive_u64("FS_ARCHIVE_EXTRACT_MAX_BYTES", 256 * 1024 * 1024)
}

const ARCHIVE_ENTRY_TOO_LARGE: &str = "ENTRY_TOO_LARGE";
const ARCHIVE_ENTRY_ENCRYPTED: &str = "ENTRY_ENCRYPTED";
const ARCHIVE_SKIP_TOO_LARGE: &str = "SKIP_TOO_LARGE";
/// The most a solid archive (RAR, 7z) may decompress to reach the entry asked
/// for.
const ARCHIVE_SOLID_SKIP_MAX_BYTES: u64 = 256 * 1024 * 1024;

/// Bytes per chunk of an archive entry on its way out, and chunks in flight.
/// An entry is never held whole: at most this much waits for a slow client.
const ARCHIVE_STREAM_CHUNK: usize = 64 * 1024;
const ARCHIVE_STREAM_CHUNKS_IN_FLIGHT: usize = 8;

/// Where an archive entry goes as it is decompressed. Entries used to be read
/// whole into memory - up to the limit, 256 MiB by default, per request, with
/// no bound on requests at once, and a share link reaches this without an
/// account (security-review-2026-10-07.md SC-2). Now the first word says
/// whether the entry was found, fits and reads, and its bytes follow in
/// chunks through a small channel: the reader waits while the client is not
/// reading and stops when the client goes away.
struct ArchiveEntrySink {
    head: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    chunks: crate::common::heavy_read::Outlet,
    limit: u64,
}

impl ArchiveEntrySink {
    /// Send `reader` out, refusing an entry declared larger than the limit
    /// before anything is sent and cutting one that turns out larger. The
    /// first chunk is read before the answer starts, so an entry that does
    /// not read at all is still an error status.
    fn send<R: Read>(&mut self, mut reader: R, declared_size: Option<u64>) -> Result<(), String> {
        if declared_size.is_some_and(|size| size > self.limit) {
            return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
        }
        let mut sent = 0u64;
        let mut buf = vec![0u8; ARCHIVE_STREAM_CHUNK];
        loop {
            let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
            sent += n as u64;
            if sent > self.limit {
                return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
            }
            if let Some(head) = self.head.take() {
                if head.send(Ok(())).is_err() {
                    return Ok(());
                }
            }
            if n == 0 {
                return Ok(());
            }
            // Waits for the client to take a chunk, but not for ever: a client
            // that holds the connection and reads nothing used to keep this
            // thread, and its slot, until it left (SD-6). The stream is
            // broken in that case, so the client sees a failed download.
            match self.chunks.send(bytes::Bytes::copy_from_slice(&buf[..n])) {
                crate::common::heavy_read::Sent::Taken => {}
                crate::common::heavy_read::Sent::Gone | crate::common::heavy_read::Sent::Stalled => {
                    return Ok(());
                }
            }
        }
    }

    /// Whether the client has gone away, for work that goes on between
    /// sends (reading past entries to reach the one asked for).
    fn client_is_gone(&self) -> bool {
        self.chunks.is_gone() || self.head.as_ref().is_some_and(|head| head.is_closed())
    }

    /// The end of the extraction: an error before the first byte becomes the
    /// answer's status; one after it breaks the stream, so the client sees a
    /// failed download rather than a short file.
    fn finish(mut self, result: Result<(), String>) {
        match (self.head.take(), result) {
            (Some(head), Err(error)) => {
                let _ = head.send(Err(error));
            }
            (Some(head), Ok(())) => {
                let _ = head.send(Err("FILE_NOT_FOUND: no entry was sent".to_string()));
            }
            (None, Err(error)) => {
                let _ = self.chunks.send_error(std::io::Error::other(error));
            }
            (None, Ok(())) => {}
        }
    }
}

/// Send the entry `target_path` of the 7z in `file` to `sink`.
///
/// The header is read by [`crate::common::sevenz_open::read`] and the block of
/// the entry is checked before it is decoded, so a file that declares a
/// header or a dictionary of gigabytes is refused (SD-2). Only the block the
/// entry is in is decoded, by one thread. The entries in front of it in the
/// block are decoded and dropped, up to `skip_max` bytes: the decoder is one
/// stream through the block, and an entry that was not read left the next one
/// reading from the wrong place (the second file of a solid archive failed its
/// check).
fn extract_sevenz_entry(
    mut file: std::fs::File,
    target_path: &str,
    sink: &mut ArchiveEntrySink,
    skip_max: u64,
) -> Result<(), String> {
    let archive = crate::common::sevenz_open::read(&mut file)?;
    let Some(file_index) = archive.files.iter().position(|entry| entry.name() == target_path) else {
        return Err(format!("FILE_NOT_FOUND: {}", target_path));
    };
    let entry = &archive.files[file_index];
    if entry.size() > sink.limit {
        return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
    }
    let block_index = archive
        .stream_map
        .file_block_index
        .get(file_index)
        .copied()
        .flatten()
        .filter(|_| entry.has_stream && entry.size() > 0);
    let Some(block_index) = block_index else {
        // A directory or an empty file has no data to decode.
        return sink.send(std::io::empty(), Some(0));
    };
    crate::common::sevenz_open::check_block(&archive, block_index)?;

    let password = sevenz_rust2::Password::empty();
    let mut sent: Option<Result<(), String>> = None;
    let mut stopped: Option<String> = None;
    let mut skipped = 0u64;
    sevenz_rust2::BlockDecoder::new(1, block_index, &archive, &password, &mut file)
        .for_each_entries(&mut |current, reader| {
            if std::ptr::eq(current, entry) {
                sent = Some(sink.send(reader, Some(entry.size())));
                return Ok(false);
            }
            let mut buffer = vec![0u8; ARCHIVE_STREAM_CHUNK];
            loop {
                if sink.client_is_gone() {
                    stopped = Some("the client went away".to_string());
                    return Ok(false);
                }
                let read = reader.read(&mut buffer)?;
                if read == 0 {
                    return Ok(true);
                }
                skipped += read as u64;
                if skipped > skip_max {
                    stopped = Some(ARCHIVE_SKIP_TOO_LARGE.to_string());
                    return Ok(false);
                }
            }
        })
        .map_err(|e| e.to_string())?;
    if let Some(reason) = stopped {
        return Err(reason);
    }
    sent.unwrap_or_else(|| Err(format!("FILE_NOT_FOUND: {}", target_path)))
}

/// Find `target_path` in the archive at `physical_path` and send it to `sink`.
fn extract_archive_entry(
    physical_path: &std::path::Path,
    filename: &str,
    target_path: &str,
    sink: &mut ArchiveEntrySink,
) -> Result<(), String> {
    let file = std::fs::File::open(physical_path).map_err(|e| e.to_string())?;

    if is_zip_container(filename) {
        let mut archive = crate::common::zip_open::open(file)?;
        let entry = match archive.by_name(target_path) {
            Ok(e) => e,
            Err(zip::result::ZipError::FileNotFound) => {
                return Err(format!("FILE_NOT_FOUND: {}", target_path))
            }
            Err(zip::result::ZipError::UnsupportedArchive(reason))
                if reason == zip::result::ZipError::PASSWORD_REQUIRED =>
            {
                return Err(ARCHIVE_ENTRY_ENCRYPTED.to_string())
            }
            Err(e) => return Err(e.to_string()),
        };
        let declared = entry.size();
        sink.send(entry, Some(declared))
    } else if filename.ends_with(".7z") || filename.ends_with(".cb7") {
        extract_sevenz_entry(file, target_path, sink, ARCHIVE_SOLID_SKIP_MAX_BYTES)
    } else if filename.ends_with(".rar") || filename.ends_with(".cbr") {
        let mut archive = unrar::Archive::new(physical_path)
            .open_for_processing()
            .map_err(|e: unrar::error::UnrarError| e.to_string())?;
        // In a solid archive unrar does not skip an entry, it decompresses
        // it to go on, so the work to reach the one asked for is the size of
        // everything before it (SD-6).
        let solid = archive.is_solid();
        let mut skipped = 0u64;
        loop {
            let header = match archive
                .read_header()
                .map_err(|e: unrar::error::UnrarError| e.to_string())?
            {
                Some(h) => h,
                None => return Err(format!("FILE_NOT_FOUND: {}", target_path)),
            };
            if header.entry().filename.to_string_lossy() == target_path {
                if header.entry().unpacked_size as u64 > sink.limit {
                    return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
                }
                // unrar hands the entry over whole; it stays within the limit
                // and the caller's heavy-read slot.
                let (data, _rest) = header
                    .read()
                    .map_err(|e: unrar::error::UnrarError| e.to_string())?;
                let declared = data.len() as u64;
                return sink.send(std::io::Cursor::new(data), Some(declared));
            }
            if solid {
                skipped = skipped.saturating_add(header.entry().unpacked_size as u64);
                if skipped > ARCHIVE_SOLID_SKIP_MAX_BYTES {
                    return Err(ARCHIVE_SKIP_TOO_LARGE.to_string());
                }
            }
            if sink.client_is_gone() {
                return Err("the client went away".to_string());
            }
            archive = header
                .skip()
                .map_err(|e: unrar::error::UnrarError| e.to_string())?;
        }
    } else {
        Err("Archive extraction not supported for this format".to_string())
    }
}

#[derive(serde::Deserialize)]
pub struct CreateDirectoryRequest {
    pub parent_id: u64,
    pub name: String,
    pub overwrite: Option<bool>,
}

pub async fn create_directory(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<CreateDirectoryRequest>,
) -> axum::response::Response {
    create_directory_as(&state, extract_uid(&headers), payload, &Attribution::User).await
}

/// [`create_directory`] with `uid`'s rights, recorded as `attribution` (a
/// share's visitor creates folders with the creator's rights).
pub(crate) async fn create_directory_as(
    state: &Arc<super::ApiState>,
    uid: u32,
    payload: CreateDirectoryRequest,
    attribution: &Attribution,
) -> axum::response::Response {
    let state = state.clone();
    let user_default_gid = users::get_user_by_uid(uid)
        .map(|u| u.primary_group_id())
        .unwrap_or(uid);

    if let Err(message) = crate::common::names::validate_component_name(&payload.name) {
        return (StatusCode::BAD_REQUEST, message).into_response();
    }

    // 1. Check parent permission
    let parent_arc = match state.metadata.get_inode(payload.parent_id) {
        Ok(Some(i)) => i,
        Ok(None) => return (StatusCode::NOT_FOUND, "Parent directory not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let parent = (*parent_arc).clone();

    match super::util::write_denial(&state, &parent, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return (StatusCode::FORBIDDEN, "Write access denied").into_response()
        }
        Some(status) => return (status, "Parent directory not found").into_response(),
    }

    if parent.kind != FileKind::Directory {
        return (StatusCode::BAD_REQUEST, "Parent is not a directory").into_response();
    }

    if let Err(message) = super::util::ensure_new_folder_fits(&state, payload.parent_id, &payload.name) {
        return (StatusCode::BAD_REQUEST, message).into_response();
    }

    if let Ok(Some(existing_ino)) = state.metadata.lookup(payload.parent_id, &payload.name) {
        if payload.overwrite.unwrap_or(false) {
            // Overwriting deletes what was there, contents and all (PA-8).
            match state.metadata.get_inode(existing_ino) {
                Ok(Some(existing)) => {
                    if let Err((status, message)) =
                        crate::api::util::authorize_unlink(&state, &parent, &existing, uid, true)
                    {
                        return (status, message).into_response();
                    }
                }
                Ok(None) => {}
                Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
            }
            if let Err(e) =
                delete_name(&state, payload.parent_id, payload.name.clone(), existing_ino, uid).await
            {
                return (delete_failure_status(&e), format!("Failed to overwrite: {e}"))
                    .into_response();
            }
        } else {
            return (StatusCode::CONFLICT, "Directory already exists").into_response();
        }
    }

    // Inherit ACL if parent says so
    let mut acl = crate::common::inode::Acl::default();
    if parent.acl.inherit {
        acl.entries = parent.acl.entries.clone();
        acl.inherit = true;
        acl.inherit_owner = parent.acl.inherit_owner;
    }

    // Match FUSE behavior: inherit parent GID when SGID bit is set on parent dir.
    let inherit_parent_gid = (parent.mode & 0o2000) != 0;
    let (owner_uid, owner_gid) = if parent.acl.inherit_owner {
        (parent.owner_uid, parent.owner_gid)
    } else {
        let owner_gid = if inherit_parent_gid {
            parent.owner_gid
        } else {
            user_default_gid
        };
        (uid, owner_gid)
    };
    let mode = if inherit_parent_gid { 0o2755 } else { 0o755 };

    let new_inode_arc = match state.metadata.create_directory(
        payload.parent_id,
        &payload.name,
        owner_uid,
        owner_gid,
        mode,
        acl,
    ) {
        Ok(inode) => inode,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to create directory: {}", e),
            )
                .into_response()
        }
    };

    // 5. Propagate Visibility
    let direct_users = crate::vfs::def::VirtualFS::get_direct_visible_users(&new_inode_arc);
    if !direct_users.is_empty() {
        crate::vfs::def::propagate_visibility_and_notify(state.metadata.as_ref(), &state.event_tx, payload.parent_id);
    }

    // 5. Broadcast Event
    let _ = state
        .event_tx
        .send(crate::common::event::FsEvent::DirectoryCreated {
            ino: new_inode_arc.id,
            parent_ino: payload.parent_id,
            name: payload.name.clone(),
        });

    let response_inode = inode_for_response(&state, &new_inode_arc, uid);

    // Log Audit
    let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
        id: None,
        timestamp: std::time::SystemTime::now(),
        uid,
        gid: owner_gid,
        action: attribution.action("Mkdir"),
        path: payload.name,
        status: 0,
        detail: Some(attribution.detail(format!("Created directory, ino={}", new_inode_arc.id))),
    });

    (StatusCode::CREATED, Json(response_inode)).into_response()
}

#[derive(serde::Deserialize)]
pub struct UpdateAclRequest {
    pub entries: std::collections::HashMap<String, Vec<Permission>>,
    pub inherit: bool,
    pub inherit_owner: Option<bool>,
    pub recursive: Option<bool>,
    pub owner_uid: Option<u32>,
    pub owner_gid: Option<u32>,
    /// With `recursive`, also give everything below the new owner. Without
    /// it, a new owner is set on the target alone (PA-6).
    #[serde(default)]
    pub recursive_owner: Option<bool>,
}

#[derive(serde::Deserialize)]
pub struct RenameFileRequest {
    pub new_name: String,
}

#[derive(serde::Deserialize)]
pub struct BatchMoveRequest {
    pub inos: Vec<u64>,
    pub destination_parent_ino: u64,
}

#[derive(serde::Deserialize)]
pub struct BatchCopyRequest {
    pub inos: Vec<u64>,
    pub destination_parent_ino: u64,
}

#[derive(Serialize)]
pub struct BatchCopyResponse {
    pub copied_count: usize,
    pub copied: Vec<Inode>,
    pub skipped: Vec<u64>,
}

#[derive(Default)]
struct AclUpdateOutcome {
    modified: Vec<(u64, u64)>,
    visibility: Vec<(u64, u64)>,
    /// Entries below the target the caller may not change, left as they were.
    skipped: usize,
}

/// The owner an ACL update sets, if any, and whether it goes below the target.
#[derive(Clone, Copy, Default)]
struct OwnerChange {
    uid: Option<u32>,
    gid: Option<u32>,
    below: bool,
}

/// Why an ACL update stopped.
#[derive(Debug)]
enum AclUpdateFailure {
    /// The target is on a backend (fs, gdrive) whose settings fix the owner
    /// and ACL of every entry: a refusal to explain, not a failure
    /// (security-review-2026-10-06.md SR-17).
    FixedBySettings,
    Failed(String),
}

impl From<String> for AclUpdateFailure {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

/// Sets `acl` on `root_ino` (already authorized) and, with `recursive`, on
/// everything below that `may_change_acl` allows; the rest is counted as
/// skipped, as `setfacl -R` does (PA-6). The owner goes on the target, and
/// below it only with `owner.below` and where `may_change_owner` allows.
/// A folder below on a backend whose settings fix the ACL (a mount) is
/// skipped with what is under it, which carries the same settings.
fn apply_acl_update(
    metadata: &dyn crate::common::metadata::MetadataStore,
    root_ino: u64,
    acl: &Acl,
    owner: OwnerChange,
    recursive: bool,
    may_change_acl: &dyn Fn(&crate::common::inode::Inode) -> bool,
    may_change_owner: &dyn Fn(&crate::common::inode::Inode) -> bool,
) -> Result<AclUpdateOutcome, AclUpdateFailure> {
    let mut outcome = AclUpdateOutcome::default();
    let mut stack = vec![root_ino];
    let mut visited = std::collections::HashSet::new();

    while let Some(current_ino) = stack.pop() {
        if !visited.insert(current_ino) {
            continue;
        }

        let inode_arc = metadata
            .get_inode(current_ino)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Inode {} not found", current_ino))?;
        let mut inode = (*inode_arc).clone();
        let is_target = current_ino == root_ino;

        let children_of = |inode: &crate::common::inode::Inode| -> Result<Vec<u64>, String> {
            if !recursive || inode.kind != FileKind::Directory {
                return Ok(Vec::new());
            }
            Ok(metadata
                .get_children_metadata(inode.id)
                .map_err(|e| e.to_string())?
                .into_iter()
                .map(|child| child.id)
                .collect())
        };

        if !is_target && !may_change_acl(&inode) {
            // Someone else's entry: left alone, but what is below it may
            // still be the caller's.
            outcome.skipped += 1;
            stack.extend(children_of(&inode)?);
            continue;
        }

        let old_direct_users = crate::vfs::def::VirtualFS::get_direct_visible_users(&inode);

        let mut update = crate::common::metadata::InodeUpdate {
            acl: Some(acl.clone()),
            ctime: Some(std::time::SystemTime::now()),
            ..Default::default()
        };
        if is_target || (owner.below && may_change_owner(&inode)) {
            update.owner_uid = owner.uid;
            update.owner_gid = owner.gid;
        }
        update.apply_to(&mut inode);

        let new_direct_users = crate::vfs::def::VirtualFS::get_direct_visible_users(&inode);
        let parent_ino = inode.parent_id;

        // The ACL and owner columns alone: the rest of this copy was read
        // before, and a write in between would have been undone (PA-86).
        if let Err(error) = metadata.update_inode(inode.id, &update) {
            if crate::storage::backend_access::AccessFixedBySettings::is(error.as_ref()) {
                if is_target {
                    return Err(AclUpdateFailure::FixedBySettings);
                }
                outcome.skipped += 1;
                continue;
            }
            return Err(AclUpdateFailure::Failed(error.to_string()));
        }
        outcome.modified.push((inode.id, parent_ino));

        if new_direct_users != old_direct_users {
            outcome
                .visibility
                .extend(crate::vfs::def::VirtualFS::propagate_visibility_above(metadata, inode.id));
        }

        stack.extend(children_of(&inode)?);
    }

    Ok(outcome)
}

pub async fn update_acl(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Path(ino): Path<u64>,
    Json(payload): Json<UpdateAclRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    let inode_arc = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        Ok(None) => return (StatusCode::NOT_FOUND, "Inode not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let inode = (*inode_arc).clone();

    // Admin, owner or ACL Admin - the rule FUSE's setxattr / removexattr
    // ask too (PA-27).
    let is_admin = state.is_admin_uid(uid);
    if !inode.can_change_acl(uid, is_admin, &state.admin_uids) {
        if !check_visible(&state, &inode, uid) {
            return (StatusCode::NOT_FOUND, "Inode not found").into_response();
        }
        return (StatusCode::FORBIDDEN, "Permission denied").into_response();
    }

    // The owner fields count only when they change: the ACL editor sends the
    // current owner every time, and a recursive update used to write it over
    // everything below - every other user's file became the target owner's
    // (PA-6). The same rule as FUSE's chown decides who may (PA-68).
    let new_owner_uid = payload.owner_uid.filter(|new_uid| *new_uid != inode.owner_uid);
    let new_owner_gid = payload.owner_gid.filter(|new_gid| *new_gid != inode.owner_gid);
    let member_of = |gid: u32| crate::common::admin_groups::uid_is_member_of(uid, gid);
    if !inode.can_change_owner(uid, is_admin, new_owner_uid, new_owner_gid, member_of) {
        return (
            StatusCode::FORBIDDEN,
            "Only system administrators can change ownership",
        )
            .into_response();
    }

    // Resolve usernames to UIDs
    let mut resolved_entries = std::collections::HashMap::new();
    for (key, perms) in payload.entries {
        if key == "*" {
            resolved_entries.insert(key, perms);
        } else {
            // Try parse as UID
            let uid_str = if key.parse::<u32>().is_ok() {
                key
            } else {
                // Try resolve username
                match users::get_user_by_name(&key) {
                    Some(u) => u.uid().to_string(),
                    None => {
                        return (StatusCode::BAD_REQUEST, format!("User '{}' not found", key))
                            .into_response()
                    }
                }
            };
            resolved_entries.insert(uid_str, perms);
        }
    }

    let recursive = payload.recursive.unwrap_or(false) && inode.kind == FileKind::Directory;
    let new_acl = crate::common::inode::Acl {
        entries: resolved_entries,
        inherit: payload.inherit,
        inherit_owner: payload.inherit_owner.unwrap_or(inode.acl.inherit_owner),
    };

    let owner = OwnerChange {
        uid: new_owner_uid,
        gid: new_owner_gid,
        below: recursive && payload.recursive_owner.unwrap_or(false),
    };
    let admin_uids = &state.admin_uids;
    // Below the target, each entry is the caller's to change or not, on its
    // own terms: a directory owner could otherwise rewrite the ACL of every
    // file other users keep in it.
    let may_change_acl = |candidate: &crate::common::inode::Inode| candidate.can_change_acl(uid, is_admin, admin_uids);
    let may_change_owner = |candidate: &crate::common::inode::Inode| {
        candidate.can_change_owner(uid, is_admin, new_owner_uid, new_owner_gid, member_of)
    };
    let outcome = match apply_acl_update(
        state.metadata.as_ref(),
        inode.id,
        &new_acl,
        owner,
        recursive,
        &may_change_acl,
        &may_change_owner,
    ) {
        Ok(outcome) => outcome,
        // The settings decide; a 500 said only that something broke.
        Err(AclUpdateFailure::FixedBySettings) => {
            return (
                StatusCode::CONFLICT,
                Json(serde_json::json!({
                    "error": "backend_access_fixed",
                    "detail": crate::storage::backend_access::AccessFixedBySettings.to_string(),
                })),
            )
                .into_response();
        }
        Err(AclUpdateFailure::Failed(e)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to update ACL: {}", e),
            )
                .into_response();
        }
    };

    let mut sent_events = std::collections::HashSet::new();
    for (a_ino, a_parent_ino) in outcome.modified.into_iter().chain(outcome.visibility) {
        if sent_events.insert((a_ino, a_parent_ino)) {
            let _ = state
                .event_tx
                .send(crate::common::event::FsEvent::AclUpdated {
                    ino: a_ino,
                    parent_ino: a_parent_ino,
                });
        }
    }

    (
        StatusCode::OK,
        Json(serde_json::json!({ "status": "updated", "skipped": outcome.skipped })),
    )
        .into_response()
}

pub async fn delete_file(
    headers: axum::http::HeaderMap,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    // 1. Get Inode to check permissions
    let inode_arc = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        Ok(None) => return (StatusCode::NOT_FOUND, "Inode not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    delete_named_inode(&state, uid, (*inode_arc).clone(), &Attribution::User).await
}

/// [`delete_file`] for `inode` under its `parent_id` and `name`: the name that
/// is taken out. An inode read from the store carries its first name, so a
/// caller that reached the entry by another name (a public share's walk, SE-2)
/// passes a copy with that name set.
pub(crate) async fn delete_named_inode(
    state: &Arc<super::ApiState>,
    uid: u32,
    inode: Inode,
    attribution: &Attribution,
) -> axum::response::Response {
    let ino = inode.id;

    // Check permissions: the parent's Write and sticky bit, and everything
    // below a directory, before anything is removed (PA-8).
    if inode.parent_id != 0 {
        match state.metadata.get_inode(inode.parent_id) {
            Ok(Some(parent)) => {
                if let Err((status, message)) =
                    crate::api::util::authorize_unlink(state, &parent, &inode, uid, true)
                {
                    return (status, message).into_response();
                }
            }
            _ => {
                // Parent not found? Proceed if admin/owner
                if !state.is_admin_uid(uid) && inode.owner_uid != uid {
                    if !check_visible(state, &inode, uid) {
                        return (StatusCode::NOT_FOUND, "Inode not found").into_response();
                    }
                    return (StatusCode::FORBIDDEN, "Access denied").into_response();
                }
            }
        }
    } else {
        if ino == crate::common::metadata::ROOT_INODE {
            return (StatusCode::BAD_REQUEST, "Cannot delete root directory").into_response();
        }
        // No name: a file unlinked while still open (PA-69), kept until its
        // last handle closes, or a leftover. No parent decides who may remove
        // it, and inode numbers are sequential, so anyone could destroy
        // another user's open file by counting. Only an admin may
        // (security-review-2026-10-06.md SR-50).
        if !state.is_admin_uid(uid) {
            if !check_visible(state, &inode, uid) {
                return (StatusCode::NOT_FOUND, "Inode not found").into_response();
            }
            return (StatusCode::FORBIDDEN, "Only an administrator can remove an unnamed file")
                .into_response();
        }
    }

    if let Err(e) = delete_and_announce(state, &inode, uid, "Delete", attribution).await {
        return (delete_failure_status(&e), format!("Failed to delete: {}", e)).into_response();
    }

    (StatusCode::OK, "Deleted").into_response()
}

/// The status a failed `delete_and_announce` / `delete_name` answers with.
pub(crate) fn delete_failure_status(error: &str) -> StatusCode {
    if error == NAME_CHANGED {
        StatusCode::CONFLICT
    } else if error.starts_with(DELETE_REFUSED) {
        StatusCode::FORBIDDEN
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    }
}

/// A delete and everything that follows it, for the Web, WebDAV and the AI
/// chat alike: take the name out ([`delete_name`]; an inode without a parent
/// is removed outright), recompute the ghost visibility of the parent,
/// announce a directory (each file announced itself), and audit it. WebDAV's
/// DELETE had its own copy, which skipped the visibility (PA-112). Recorded
/// with `uid`'s primary group.
pub(crate) async fn delete_and_announce(
    state: &Arc<super::ApiState>,
    inode: &Inode,
    uid: u32,
    action: &str,
    attribution: &Attribution,
) -> Result<(), String> {
    if inode.parent_id != 0 {
        delete_name(state, inode.parent_id, inode.name.clone(), inode.id, uid).await?;
        crate::vfs::def::propagate_visibility_and_notify(state.metadata.as_ref(), &state.event_tx, inode.parent_id);
    } else {
        state.metadata.remove_inode_data(inode.id).map_err(|e| e.to_string())?;
    }
    if inode.kind == crate::common::inode::FileKind::Directory {
        let _ = state
            .event_tx
            .send(crate::common::event::FsEvent::DirectoryDeleted {
                ino: inode.id,
                parent_ino: inode.parent_id,
                name: inode.name.clone(),
            });
    }
    let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
        id: None,
        timestamp: std::time::SystemTime::now(),
        uid,
        gid: super::upload::resolve_user_default_gid(uid),
        action: attribution.action(action),
        path: inode.name.clone(),
        status: 0,
        detail: Some(attribution.detail(format!("Deleted item, ino={}", inode.id))),
    });
    Ok(())
}

/// What `delete_name` answers when the name no longer points at the inode the
/// caller authorized, because a move put another one under it (SE-19). The
/// handlers answer 409 for it; nothing was removed.
pub const NAME_CHANGED: &str = "The name now refers to something else; nothing was removed";

/// What a refusal of `delete_name` starts with: the folder holds an entry the
/// caller may not take out (SE-20). The handlers answer 403 for it.
pub const DELETE_REFUSED: &str = "Not allowed to delete everything in the folder";

/// Take the name `parent/name` out of the tree, and a directory's entries
/// first (depth first): the Web's delete, and what an overwrite does to the
/// name it replaces. The inode and its data go only when this was its last
/// name. This used to remove each inode outright, so a hard link somewhere
/// else (`ln`, or a local `git clone` over FUSE, which links its objects)
/// lost its file too (PA-7). The rule is FUSE's `unlink`.
///
/// `expected` is the inode the caller authorized the delete for. The name is
/// taken out only while it still points at it, and whether that was the last
/// name is counted in the same step as the removal (SE-19): the name used to
/// be read again here, so a move between the authorization and this made the
/// delete empty whatever had been put under the name, and a name added to an
/// inode meanwhile was lost with it. A name that points elsewhere is
/// [`NAME_CHANGED`]; one that is gone already is done.
///
/// `uid` is who the delete is for. The top name is for the caller to have
/// authorized (`authorize_unlink`), but what is below a folder is looked at
/// when the walk reaches it, as FUSE's `rm -rf` does: the authorization read
/// the folder once, and a folder moved into it afterwards (a move does not
/// look inside) brought in entries nobody checked (SE-20). An entry `uid`
/// cannot see, or may not take out of its folder, stops the delete with
/// [`DELETE_REFUSED`]: it stays, and so does every folder above it. What was
/// taken out before it is gone.
///
/// The folders are walked with a work list of their own, not by a call per
/// level: a folder tree can be as deep as the paths that were allowed, and a
/// call per level takes the stack of the thread with it (SE-54).
pub async fn delete_name(
    state: &Arc<super::ApiState>,
    parent: u64,
    name: String,
    expected: u64,
    uid: u32,
) -> Result<(), String> {
    // The folders being emptied, the outermost first.
    let mut stack: Vec<DeleteFrame> = Vec::new();
    // The entry to open next: `(its parent, its name, the inode it must be)`.
    let mut next = Some((parent, name, expected));
    loop {
        if let Some((entry_parent, entry_name, entry_ino)) = next.take() {
            let is_top = stack.is_empty();
            match open_for_delete(state, entry_parent, &entry_name, entry_ino) {
                Ok(Opened::Gone) => {}
                Ok(Opened::Folder(inode, entries)) => {
                    stack.push(DeleteFrame {
                        parent: entry_parent,
                        name: entry_name,
                        inode,
                        entries,
                    });
                    continue;
                }
                Ok(Opened::Leaf(inode)) => {
                    settle_delete(remove_entry(state, entry_parent, entry_name, &inode), is_top)?;
                }
                Err(error) => settle_delete(Err(error), is_top)?,
            }
            if is_top {
                return Ok(());
            }
        }
        let Some(frame) = stack.last_mut() else {
            return Ok(());
        };
        match frame.entries.next() {
            Some(entry) => {
                // What is under the folder now, not what the authorization
                // saw. An entry that is gone since the listing is not ours
                // to refuse.
                if let Some(child) = state.metadata.get_inode(entry.ino).map_err(|e| e.to_string())? {
                    if let Err((_, message)) =
                        crate::api::util::authorize_entry_below(state, &frame.inode, &child, uid)
                    {
                        return Err(format!("{DELETE_REFUSED}: {message}"));
                    }
                }
                next = Some((frame.inode.id, entry.name, entry.ino));
            }
            None => {
                let Some(frame) = stack.pop() else {
                    return Ok(());
                };
                let is_top = stack.is_empty();
                settle_delete(remove_entry(state, frame.parent, frame.name, &frame.inode), is_top)?;
                if is_top {
                    return Ok(());
                }
            }
        }
    }
}

/// A folder `delete_name` is emptying: the name it has, and the entries left
/// to look at.
struct DeleteFrame {
    parent: u64,
    name: String,
    inode: Arc<Inode>,
    entries: std::vec::IntoIter<crate::common::metadata::DirEntry>,
}

enum Opened {
    /// The name is gone already: nothing to do.
    Gone,
    Leaf(Arc<Inode>),
    Folder(Arc<Inode>, std::vec::IntoIter<crate::common::metadata::DirEntry>),
}

/// The name `parent/name` as far as `expected` is concerned: still there and
/// pointing at it ([`NAME_CHANGED`] if not), and for a folder its entries.
fn open_for_delete(
    state: &Arc<super::ApiState>,
    parent: u64,
    name: &str,
    expected: u64,
) -> Result<Opened, String> {
    match state.metadata.lookup(parent, name).map_err(|e| e.to_string())? {
        None => return Ok(Opened::Gone),
        Some(ino) if ino != expected => return Err(NAME_CHANGED.to_string()),
        Some(_) => {}
    }
    let inode = state
        .metadata
        .get_inode(expected)
        .map_err(|e| e.to_string())?
        .ok_or("Inode not found")?;
    if inode.kind == crate::common::inode::FileKind::Directory {
        let entries = state.metadata.readdir(expected).map_err(|e| e.to_string())?;
        Ok(Opened::Folder(inode, entries.into_iter()))
    } else {
        Ok(Opened::Leaf(inode))
    }
}

/// How an entry below the top one ends: one that was moved since the listing
/// is not the one to delete (if it is still here the folder is not empty
/// below, and says so). The top entry's own answer goes to the caller.
fn settle_delete(result: Result<(), String>, is_top: bool) -> Result<(), String> {
    match result {
        Err(error) if !is_top && error == NAME_CHANGED => Ok(()),
        other => other,
    }
}

/// Take `parent/name` (the entry `inode`, its folder already empty) out of
/// the tree, and its data with it when this was the last name.
fn remove_entry(
    state: &Arc<super::ApiState>,
    parent: u64,
    name: String,
    inode: &Inode,
) -> Result<(), String> {
    let ino = inode.id;
    let is_directory = inode.kind == crate::common::inode::FileKind::Directory;
    let last_name = if is_directory {
        match state
            .metadata
            .remove_empty_directory(parent, &name, ino)
            .map_err(|e| e.to_string())?
        {
            RemoveDirOutcome::Removed => true,
            RemoveDirOutcome::NameChanged => return Err(NAME_CHANGED.to_string()),
            RemoveDirOutcome::NotADirectory => return Err("Not a directory".to_string()),
            RemoveDirOutcome::NotEmpty => {
                return Err("The folder gained entries while it was being deleted".to_string())
            }
        }
    } else {
        match state
            .metadata
            .unlink_child_if(parent, &name, ino)
            .map_err(|e| e.to_string())?
        {
            UnlinkOutcome::Removed { last_name } => last_name,
            UnlinkOutcome::NameChanged => return Err(NAME_CHANGED.to_string()),
            UnlinkOutcome::NotEmpty => {
                return Err("The folder gained entries while it was being deleted".to_string())
            }
        }
    };
    if last_name {
        let _ = state.metadata.delete_pages_for_inode(ino);
        // A directory a file system backend took away with its name has no
        // data to remove, and the call would remove a folder made at that
        // path since (SE-21).
        if !(is_directory && state.metadata.removes_directory_with_its_name(ino)) {
            state
                .metadata
                .remove_inode_data(ino)
                .map_err(|e| e.to_string())?;
        }
    }

    // Per-file FileDeleted is the single source of truth for deletions:
    // with the uuid the RAG event worker queues rag_delete. While another
    // name keeps the inode, the content still exists, so no uuid (as
    // FUSE's unlink announces it).
    if inode.kind == crate::common::inode::FileKind::File {
        let _ = state
            .event_tx
            .send(crate::common::event::FsEvent::FileDeleted {
                ino,
                parent_ino: parent,
                name,
                file_uuid: if last_name { inode.file_uuid.clone() } else { None },
                readers: inode.readers_for_event(),
            });
    }
    Ok(())
}

fn copy_name_candidate(name: &str, copy_index: usize) -> String {
    let suffix = if copy_index == 1 {
        " copy".to_string()
    } else {
        format!(" copy {}", copy_index)
    };

    let path = std::path::Path::new(name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let extension = path.extension().and_then(|s| s.to_str());

    match extension {
        Some(ext) if !ext.is_empty() && stem != name => format!("{stem}{suffix}.{ext}"),
        _ => format!("{name}{suffix}"),
    }
}

fn unique_child_name(state: &Arc<super::ApiState>, parent_ino: u64, desired_name: &str) -> String {
    let taken = |name: &str| matches!(state.metadata.lookup(parent_ino, name), Ok(Some(_)));
    if !taken(desired_name) {
        return desired_name.to_string();
    }

    for copy_index in 1..10_000 {
        let candidate = copy_name_candidate(desired_name, copy_index);
        if !taken(&candidate) {
            return candidate;
        }
    }

    format!("{} copy {}", desired_name, uuid::Uuid::new_v4())
}

fn is_descendant_or_same(
    state: &Arc<super::ApiState>,
    ancestor_ino: u64,
    child_ino: u64,
) -> Result<bool, String> {
    let mut cursor = child_ino;
    let mut seen = std::collections::HashSet::new();

    while cursor != 0 && seen.insert(cursor) {
        if cursor == ancestor_ino {
            return Ok(true);
        }

        let Some(inode) = state
            .metadata
            .get_inode(cursor)
            .map_err(|e| e.to_string())?
        else {
            return Ok(false);
        };
        cursor = inode.parent_id;
    }

    Ok(false)
}

fn inherited_child_metadata(parent: &Inode, source: &Inode, uid: u32) -> (u32, u32, u32, Acl) {
    let user_default_gid = users::get_user_by_uid(uid)
        .map(|u| u.primary_group_id())
        .unwrap_or(uid);

    let mut acl = Acl::default();
    if parent.acl.inherit {
        acl.entries = parent.acl.entries.clone();
        acl.inherit = true;
        acl.inherit_owner = parent.acl.inherit_owner;
    }

    let inherit_parent_gid = (parent.mode & 0o2000) != 0;
    let (owner_uid, owner_gid) = if parent.acl.inherit_owner {
        (parent.owner_uid, parent.owner_gid)
    } else {
        let owner_gid = if inherit_parent_gid {
            parent.owner_gid
        } else {
            user_default_gid
        };
        (uid, owner_gid)
    };
    let mode = if source.kind == FileKind::Directory && inherit_parent_gid {
        source.mode | 0o2000
    } else {
        source.mode
    };

    (owner_uid, owner_gid, mode, acl)
}

/// The file's bytes as its backend opened them (SR-91): hold it while its
/// path is read.
fn source_file(state: &Arc<super::ApiState>, inode: &Inode) -> Option<crate::storage::local_read::LocalRead> {
    crate::storage::local_read::local_read(
        &state.storage,
        state.metadata.as_ref(),
        inode.file_uuid.as_deref(),
        inode.id,
    )
}

/// What [`copy_inode_recursive`] answers when a copy would leave the disk
/// under the free-space floor: a batch stops there, and answers 507 if it
/// copied nothing (security-review-2026-10-12.md SE-59).
const STORAGE_FULL: &str = "Not enough free disk space";

/// How many entries one batch copy takes. Every entry is a whole copy of a
/// file's bytes, or of a folder's tree, from one small request.
pub const MAX_BATCH_COPY_INOS: usize = 1000;

/// What copying one entry made.
enum CopyStep {
    File(Box<Inode>),
    /// A folder that is made and still empty; its entries are for the caller
    /// to copy into it.
    Folder(Arc<Inode>),
}

/// Copy `source_ino` into `dest_parent_ino`, and a folder's whole tree with
/// it: a work list of the folders still to fill, not a call per level, as
/// deep as a tree may be (SE-54). `Ok(None)` is an entry that is not copied
/// (not visible, the root, a folder into itself); an error stops the copy.
fn copy_inode_recursive(
    state: &Arc<super::ApiState>,
    source_ino: u64,
    dest_parent_ino: u64,
    uid: u32,
) -> Result<Option<Inode>, String> {
    let top = match copy_one(state, source_ino, dest_parent_ino, uid, true)? {
        None => return Ok(None),
        Some(CopyStep::File(copied)) => return Ok(Some(*copied)),
        Some(CopyStep::Folder(top)) => top,
    };

    // (the folder in the source, its copy)
    let mut work = vec![(source_ino, top.id)];
    while let Some((source_folder, copy_folder)) = work.pop() {
        let children: Vec<u64> = state
            .metadata
            .readdir(source_folder)
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|entry| entry.ino)
            .collect();
        for child_ino in children {
            if let Some(CopyStep::Folder(copied)) = copy_one(state, child_ino, copy_folder, uid, false)? {
                work.push((child_ino, copied.id));
            }
        }
    }

    let refreshed = state
        .metadata
        .get_inode(top.id)
        .map_err(|e| e.to_string())?
        .unwrap_or(top);
    Ok(Some(inode_for_response(state, &refreshed, uid)))
}

/// One entry of [`copy_inode_recursive`]: a file is copied whole, a folder is
/// made (not filled). `top` is the entry the caller asked for, whose whole
/// tree is measured against the path limit before anything is made; the
/// folders below it are each measured as they are made, as every folder is
/// (SD-12, SE-54).
fn copy_one(
    state: &Arc<super::ApiState>,
    source_ino: u64,
    dest_parent_ino: u64,
    uid: u32,
    top: bool,
) -> Result<Option<CopyStep>, String> {
    if source_ino == crate::common::metadata::ROOT_INODE {
        return Ok(None);
    }

    let source_arc = state
        .metadata
        .get_inode(source_ino)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Source inode not found".to_string())?;

    if !check_visible(state, &source_arc, uid) {
        return Ok(None);
    }

    let dest_parent_arc = state
        .metadata
        .get_inode(dest_parent_ino)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Destination directory not found".to_string())?;
    let dest_parent = (*dest_parent_arc).clone();

    if dest_parent.kind != FileKind::Directory {
        return Err("Destination is not a directory".to_string());
    }

    if !check_writable(state, &dest_parent, uid) {
        return Err("Destination forbidden".to_string());
    }

    let source = (*source_arc).clone();
    if source.kind == FileKind::Directory
        && is_descendant_or_same(state, source.id, dest_parent_ino)?
    {
        return Ok(None);
    }

    let copied_name = unique_child_name(state, dest_parent_ino, &source.name);
    if source.kind == FileKind::Directory {
        if top {
            super::util::ensure_copy_fits(state, uid, dest_parent_ino, &copied_name, &source)?;
        } else {
            super::util::ensure_new_folder_fits(state, dest_parent_ino, &copied_name)?;
        }
    }
    let (owner_uid, owner_gid, mode, acl) = inherited_child_metadata(&dest_parent, &source, uid);

    match source.kind {
        FileKind::File => {
            let source_file = match source_file(state, &source) {
                Some(file) => file,
                None => return Ok(None),
            };
            let source_path = source_file.path();

            let copied_arc = state
                .metadata
                .import_file(
                    dest_parent_ino,
                    &copied_name,
                    source_path,
                    owner_uid,
                    owner_gid,
                    mode,
                    acl,
                    state.metadata.get_rich_metadata(source.id).ok().flatten(),
                )
                .map_err(|e| {
                    if crate::common::disk_floor::is_storage_full(&*e) {
                        STORAGE_FULL.to_string()
                    } else {
                        e.to_string()
                    }
                })?;
            // The copy's text is the source's: its author stays the one a
            // reference in it has to be readable by, whoever the copy now
            // belongs to (SR-12).
            let author = state
                .metadata
                .get_content_writer(source.id)
                .ok()
                .flatten()
                .unwrap_or(source.owner_uid);
            super::util::note_content_writer(state, copied_arc.id, author);

            let _ = state
                .event_tx
                .send(crate::common::event::FsEvent::FileCreated {
                    ino: copied_arc.id,
                    parent_ino: dest_parent_ino,
                    name: copied_name,
                });

            Ok(Some(CopyStep::File(Box::new(inode_for_response(state, &copied_arc, uid)))))
        }
        FileKind::Directory => {
            let copied_dir_arc = state
                .metadata
                .create_directory(
                    dest_parent_ino,
                    &copied_name,
                    owner_uid,
                    owner_gid,
                    mode,
                    acl,
                )
                .map_err(|e| e.to_string())?;

            let _ = state
                .event_tx
                .send(crate::common::event::FsEvent::DirectoryCreated {
                    ino: copied_dir_arc.id,
                    parent_ino: dest_parent_ino,
                    name: copied_name,
                });

            Ok(Some(CopyStep::Folder(copied_dir_arc)))
        }
        _ => Ok(None),
    }
}

pub async fn rename_file(
    headers: axum::http::HeaderMap,
    Path(ino): Path<u64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<RenameFileRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);

    let inode_arc = match state.metadata.get_inode(ino) {
        Ok(Some(i)) => i,
        _ => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };
    rename_named_inode(&state, uid, inode_arc, payload.new_name, &Attribution::User).await
}

/// [`rename_file`] for `inode_arc` under its `parent_id` and `name`: the name
/// that is renamed. A caller that reached the entry by a name other than the
/// first one the store keeps (a public share's walk, SE-2) passes a copy with
/// that name set.
pub(crate) async fn rename_named_inode(
    state: &Arc<super::ApiState>,
    uid: u32,
    inode_arc: Arc<Inode>,
    new_name: String,
    attribution: &Attribution,
) -> axum::response::Response {
    let ino = inode_arc.id;

    // A rename takes the old name out of the parent: the parent's Write and
    // sticky bit, as FUSE's rename, not the item's own Write (PA-42).
    let parent = match state.metadata.get_inode(inode_arc.parent_id) {
        Ok(Some(parent)) => parent,
        Ok(None) => return (StatusCode::BAD_REQUEST, "Cannot rename the root").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if let Err((status, message)) = crate::api::util::authorize_unlink(state, &parent, &inode_arc, uid, false) {
        return (status, message).into_response();
    }

    let parent_ino = inode_arc.parent_id;
    if let Err(message) = crate::common::names::validate_component_name(&new_name) {
        return (StatusCode::BAD_REQUEST, message).into_response();
    }

    // Check if target name already exists in parent
    if matches!(state.metadata.lookup(parent_ino, &new_name), Ok(Some(_))) {
        return (StatusCode::CONFLICT, "Target name already exists").into_response();
    }

    let old_name = inode_arc.name.clone();
    // Only if the name still points at the inode that was authorized above
    // (SE-19): a move in between put another one under it.
    match state
        .metadata
        .rename_entry_if(parent_ino, &old_name, ino, parent_ino, &new_name, None)
    {
        Ok(RenameOutcome::Renamed { .. }) => {}
        Ok(RenameOutcome::NameChanged) => {
            return (StatusCode::CONFLICT, NAME_CHANGED).into_response();
        }
        Ok(RenameOutcome::PathTooLong) => {
            return (StatusCode::BAD_REQUEST, crate::common::names::PathTooLong.to_string()).into_response();
        }
        Ok(_) => return (StatusCode::CONFLICT, "Target name already exists").into_response(),
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to rename: {}", e),
            )
                .into_response();
        }
    }

    // Broadcast Event
    let _ = state.event_tx.send(crate::common::event::FsEvent::Renamed {
        ino,
        old_parent_ino: parent_ino,
        new_parent_ino: parent_ino,
        old_name: old_name.clone(),
        new_name: new_name.clone(),
    });

    // Log Audit
    let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
        id: None,
        timestamp: std::time::SystemTime::now(),
        uid,
        gid: super::upload::resolve_user_default_gid(uid),
        action: attribution.action("Rename"),
        path: new_name,
        status: 0,
        detail: Some(attribution.detail(format!("Renamed from {}", old_name))),
    });

    StatusCode::OK.into_response()
}

pub async fn batch_move_files(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<BatchMoveRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let dest_parent_ino = payload.destination_parent_ino;

    let dest_parent_arc = match state.metadata.get_inode(dest_parent_ino) {
        Ok(Some(i)) if i.kind == crate::common::inode::FileKind::Directory => i,
        _ => return (StatusCode::BAD_REQUEST, "Invalid destination").into_response(),
    };
    let dest_parent = (*dest_parent_arc).clone();

    // Check dest parent writable. One the caller cannot see is as invalid as
    // a missing one (SR-54).
    match super::util::write_denial(&state, &dest_parent, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return (StatusCode::FORBIDDEN, "Destination forbidden").into_response()
        }
        Some(_) => return (StatusCode::BAD_REQUEST, "Invalid destination").into_response(),
    }

    let mut moved_count = 0;
    for &ino in &payload.inos {
        if let Ok(Some(inode_arc)) = state.metadata.get_inode(ino) {
            // Moving takes the name out of the old parent: its Write and sticky
            // bit, not the item's own Write (PA-42).
            let Ok(Some(old_parent)) = state.metadata.get_inode(inode_arc.parent_id) else {
                continue;
            };
            if crate::api::util::authorize_unlink(&state, &old_parent, &inode_arc, uid, false).is_err() {
                continue;
            }
            let inode = (*inode_arc).clone();
            let old_parent_ino = inode.parent_id;
            let name = inode.name.clone();

            if old_parent_ino == dest_parent_ino || old_parent_ino == 0 {
                continue;
            }

            // Check if name conflict at destination
            if matches!(state.metadata.lookup(dest_parent_ino, &name), Ok(Some(_))) {
                continue;
            }
            // A directory cannot be moved into itself.
            if inode.kind == crate::common::inode::FileKind::Directory
                && is_descendant_or_same(&state, ino, dest_parent_ino).unwrap_or(true)
            {
                continue;
            }

            // Only if the name still points at the inode authorized above
            // (SE-19).
            if !matches!(
                state
                    .metadata
                    .rename_entry_if(old_parent_ino, &name, ino, dest_parent_ino, &name, None),
                Ok(RenameOutcome::Renamed { .. })
            ) {
                continue;
            }
            crate::vfs::def::propagate_visibility_and_notify(state.metadata.as_ref(), &state.event_tx, old_parent_ino);
            crate::vfs::def::propagate_visibility_and_notify(state.metadata.as_ref(), &state.event_tx, dest_parent_ino);

            // Broadcast Event
            let _ = state.event_tx.send(crate::common::event::FsEvent::Renamed {
                ino,
                old_parent_ino,
                new_parent_ino: dest_parent_ino,
                old_name: name.clone(),
                new_name: name,
            });

            moved_count += 1;
        }
    }

    if moved_count > 0 {
        // Log Audit
        let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
            id: None,
            timestamp: std::time::SystemTime::now(),
            uid,
            gid: super::upload::resolve_user_default_gid(uid),
            action: "Batch Move".to_string(),
            path: format!("{} items moved to parent {}", moved_count, dest_parent_ino),
            status: 0,
            detail: Some(format!("Moved INOs: {:?}", payload.inos)),
        });
    }

    (
        StatusCode::OK,
        Json(serde_json::json!({ "moved_count": moved_count })),
    )
        .into_response()
}

pub async fn batch_copy_files(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<BatchCopyRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let dest_parent_ino = payload.destination_parent_ino;

    let dest_parent_arc = match state.metadata.get_inode(dest_parent_ino) {
        Ok(Some(i)) if i.kind == crate::common::inode::FileKind::Directory => i,
        _ => return (StatusCode::BAD_REQUEST, "Invalid destination").into_response(),
    };

    match super::util::write_denial(&state, &dest_parent_arc, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return (StatusCode::FORBIDDEN, "Destination forbidden").into_response()
        }
        Some(_) => return (StatusCode::BAD_REQUEST, "Invalid destination").into_response(),
    }

    // One copy of each: the same ino named again was copied again under
    // another name, so a request of a few bytes made as many copies as it
    // had room for, and the number of entries is held (SE-59).
    if payload.inos.len() > MAX_BATCH_COPY_INOS {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("At most {MAX_BATCH_COPY_INOS} items can be copied at once"),
        )
            .into_response();
    }
    let inos: Vec<u64> = {
        let mut seen = std::collections::HashSet::new();
        payload.inos.iter().copied().filter(|ino| seen.insert(*ino)).collect()
    };

    // Every file's bytes are copied (and again per mirror): on the async
    // threads that held a tokio worker for as long as the copy took (PA-43).
    let copy_state = state.clone();
    let copied_or_not = tokio::task::spawn_blocking(move || {
        let mut copied = Vec::new();
        let mut skipped = Vec::new();
        let mut full = false;
        let mut inos = inos.into_iter();
        while let Some(ino) = inos.next() {
            match copy_inode_recursive(&copy_state, ino, dest_parent_ino, uid) {
                Ok(Some(inode)) => copied.push(inode),
                Ok(None) => skipped.push(ino),
                // The disk is at its floor: the next file would be refused
                // too, and measuring again for each is no use.
                Err(e) if e == STORAGE_FULL => {
                    full = true;
                    skipped.push(ino);
                    skipped.extend(inos.by_ref());
                }
                Err(e) => {
                    crate::api::util::log_api_error(
                        ino,
                        None,
                        None,
                        &format!("Batch copy skipped inode {}: {}", ino, e),
                    );
                    skipped.push(ino);
                }
            }
        }
        (copied, skipped, full)
    })
    .await;
    let (copied, skipped, full) = match copied_or_not {
        Ok(result) => result,
        Err(e) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, format!("Batch copy failed: {e}")).into_response()
        }
    };
    // Nothing was copied because the disk is at its floor: say so, instead
    // of a 200 that skipped every entry. A batch that copied some answers
    // with what it copied, and the rest is in `skipped`.
    if full && copied.is_empty() {
        return (StatusCode::INSUFFICIENT_STORAGE, "Not enough free disk space to copy").into_response();
    }

    if !copied.is_empty() {
        let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
            id: None,
            timestamp: std::time::SystemTime::now(),
            uid,
            gid: super::upload::resolve_user_default_gid(uid),
            action: "Batch Copy".to_string(),
            path: format!(
                "{} items copied to parent {}",
                copied.len(),
                dest_parent_ino
            ),
            status: 0,
            detail: Some(format!("Requested INOs: {:?}", payload.inos)),
        });
    }

    (
        StatusCode::OK,
        Json(BatchCopyResponse {
            copied_count: copied.len(),
            copied,
            skipped,
        }),
    )
        .into_response()
}
pub async fn get_archive_file_content(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let target_path = match params.get("path") {
        Some(p) => p.clone(),
        None => return (StatusCode::BAD_REQUEST, "Missing path parameter").into_response(),
    };

    // 1. Get inode to check permission
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };

    if !check_visible(&state, &inode, uid) {
        return StatusCode::NOT_FOUND.into_response();
    }

    // 2. Open physical file
    let physical_path = match state.storage.get_read_path(&uuid) {
        Some(p) => p,
        None => return StatusCode::NOT_FOUND.into_response(),
    };

    let filename = inode.name.to_lowercase();

    // 3. Extract content (bounded: see archive_extract_max_bytes), one of a
    // few heavy reads at a time, streamed out as it is decompressed (SC-2).
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return crate::common::heavy_read::busy();
    };
    let target_path_for_mime = target_path.clone();
    let limit = archive_extract_max_bytes();
    let (head_tx, head_rx) = tokio::sync::oneshot::channel();
    let (outlet, chunk_rx) =
        crate::common::heavy_read::outlet(ARCHIVE_STREAM_CHUNKS_IN_FLIGHT, crate::common::heavy_read::stall_limit());
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
        let result = extract_archive_entry(&physical_path, &filename, &target_path, &mut sink);
        sink.finish(result);
    });
    let res = head_rx.await;

    match res {
        Ok(Ok(())) => {
            let mime = served_content_type(&crate::common::media_types::content_type_for_name(
                &target_path_for_mime,
            ));
            // Also reached anonymously through a public share's
            // /archive/extract, so an HTML entry inside a zip is exactly the
            // stored-XSS case the guard exists for.
            guard_user_content(axum::response::Response::builder(), &mime)
                .header("Content-Type", mime)
                .body(Body::from_stream(chunk_rx))
                .unwrap()
                .into_response()
        }
        Ok(Err(e)) => {
            if e == ARCHIVE_SKIP_TOO_LARGE {
                (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!(
                        "This solid archive would have to be decompressed past {} bytes to reach the entry",
                        ARCHIVE_SOLID_SKIP_MAX_BYTES
                    ),
                )
                    .into_response()
            } else if e.starts_with("FILE_NOT_FOUND:") {
                (StatusCode::NOT_FOUND, e).into_response()
            } else if e == ARCHIVE_ENTRY_ENCRYPTED {
                (
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Archive entry is encrypted; opening it needs a password",
                )
                    .into_response()
            } else if e == ARCHIVE_ENTRY_TOO_LARGE {
                (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!(
                        "Archive entry exceeds the preview limit of {} bytes",
                        limit
                    ),
                )
                    .into_response()
            } else {
                (StatusCode::INTERNAL_SERVER_ERROR, e).into_response()
            }
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[cfg(test)]
mod sevenz_reader_tests {
    use super::*;

    const TWO_FILES: &[u8] = include_bytes!("../common/sevenz_fixtures/two_files_with_content_lzma.7z");

    /// What the handler does for a 7z: the entry goes out through a sink, the
    /// reader on this thread.
    fn extract(path: &std::path::Path, entry: &str, limit: u64, skip_max: u64) -> (Result<(), String>, Vec<u8>) {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, mut chunks) = crate::common::heavy_read::outlet(64, std::time::Duration::from_secs(30));
        let (path, entry) = (path.to_path_buf(), entry.to_string());
        let worker = std::thread::spawn(move || {
            let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
            let file = std::fs::File::open(&path).unwrap();
            let result = extract_sevenz_entry(file, &entry, &mut sink, skip_max);
            sink.finish(result);
        });
        let head = head_rx.blocking_recv().unwrap();
        let mut body = Vec::new();
        while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunks)) {
            if let Ok(bytes) = chunk {
                body.extend_from_slice(&bytes);
            }
        }
        worker.join().unwrap();
        (head, body)
    }

    fn fixture() -> crate::common::scratch::ScratchPath {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-7z-fixture").unwrap();
        std::fs::write(dir.path().join("two.7z"), TWO_FILES).unwrap();
        dir
    }

    /// SD-2: the listing and the extraction read the archive through
    /// `sevenz_open`, and the second file of a solid block comes out right
    /// (the first is decoded and dropped on the way).
    #[test]
    fn a_solid_archive_lists_and_extracts_every_entry() {
        let dir = fixture();
        let path = dir.path().join("two.7z");
        let listing =
            list_archive(&path, "two.7z", ARCHIVE_LIST_MAX_READ, &crate::common::heavy_read::Cancel::default())
                .unwrap();
        let names: Vec<&str> = listing.entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, vec!["file1.txt", "file2.txt"]);

        let (head, body) = extract(&path, "file1.txt", 1 << 20, u64::MAX);
        assert_eq!((head, body), (Ok(()), b"file one content\n".to_vec()));
        let (head, body) = extract(&path, "file2.txt", 1 << 20, u64::MAX);
        assert_eq!((head, body), (Ok(()), b"file two content\n".to_vec()));
        let (head, _) = extract(&path, "missing.txt", 1 << 20, u64::MAX);
        assert!(head.unwrap_err().starts_with("FILE_NOT_FOUND:"));
        let (head, body) = extract(&path, "file1.txt", 4, u64::MAX);
        assert_eq!(head, Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
        assert!(body.is_empty());
    }

    /// SD-6/SD-2: what has to be decoded to reach an entry is bounded.
    #[test]
    fn what_a_solid_block_decodes_on_the_way_is_bounded() {
        let dir = fixture();
        let path = dir.path().join("two.7z");
        // file1.txt is 17 bytes, in front of file2.txt.
        let (head, body) = extract(&path, "file2.txt", 1 << 20, 16);
        assert_eq!(head, Err(ARCHIVE_SKIP_TOO_LARGE.to_string()));
        assert!(body.is_empty());
        let (head, _) = extract(&path, "file2.txt", 1 << 20, 17);
        assert_eq!(head, Ok(()));
    }

    /// A 7z whose start header declares a next header of 64 MiB is refused by
    /// the listing, before anything is allocated for it.
    #[test]
    fn a_7z_that_declares_a_huge_header_is_not_listed() {
        let dir = fixture();
        let path = dir.path().join("bomb.7z");
        let mut start = Vec::new();
        start.extend(0u64.to_le_bytes());
        start.extend((64u64 << 20).to_le_bytes());
        start.extend(0u32.to_le_bytes());
        let mut crc = flate2::Crc::new();
        crc.update(&start);
        let mut bytes = vec![0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, 0, 4];
        bytes.extend(crc.sum().to_le_bytes());
        bytes.extend(&start);
        std::fs::write(&path, &bytes).unwrap();
        let error = list_archive(&path, "bomb.7z", ARCHIVE_LIST_MAX_READ, &crate::common::heavy_read::Cancel::default())
            .err()
            .expect("refused");
        assert!(error.contains("header is"), "{error}");
    }

    /// The same flow with an archive built by the real 7z tool, where it is
    /// installed.
    #[test]
    fn lists_and_reads_a_real_archive() {
        let have_7z = std::process::Command::new("7z")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok();
        if !have_7z {
            eprintln!("skipping: 7z is not installed");
            return;
        }
        let dir = std::env::temp_dir().join(format!(
            "rag-7z-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("hello.txt"), b"hello seven zip").unwrap();
        std::fs::write(dir.join("nested.txt"), b"nested entry").unwrap();
        let archive = dir.join("sample.7z");
        let built = std::process::Command::new("7z")
            .args(["a", "-bso0", "-bsp0"])
            .arg(&archive)
            .arg(dir.join("hello.txt"))
            .arg(dir.join("nested.txt"))
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        assert!(built, "7z failed to build the fixture");

        let listing = list_archive(
            &archive,
            "sample.7z",
            ARCHIVE_LIST_MAX_READ,
            &crate::common::heavy_read::Cancel::default(),
        )
        .unwrap();
        let names: Vec<String> = listing.entries.iter().map(|entry| entry.name.clone()).collect();
        assert!(
            names.iter().any(|name| name.ends_with("hello.txt")),
            "listing missed hello.txt: {names:?}"
        );
        let target = names.iter().find(|name| name.ends_with("hello.txt")).cloned().unwrap();
        let (head, body) = extract(&archive, &target, 1 << 20, u64::MAX);
        assert_eq!((head, body), (Ok(()), b"hello seven zip".to_vec()));
        let nested = names.iter().find(|name| name.ends_with("nested.txt")).cloned().unwrap();
        let (head, body) = extract(&archive, &nested, 1 << 20, u64::MAX);
        assert_eq!((head, body), (Ok(()), b"nested entry".to_vec()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod relative_reference_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::metadata::ROOT_INODE;

    /// ```text
    /// root(1) -> project(2, dir) -> model.obj(3)
    ///                            -> textures(4, dir) -> body.png(5)
    ///                            -> nested(6, dir) -> deep(7, dir) -> x.png(8)
    ///                            -> hidden.png(11, owned by 2000)
    ///         -> private(9, dir owned by 2000) -> secret.png(10, owned by 2000)
    /// ```
    fn seed(state: &Arc<super::super::ApiState>) {
        for (id, parent, name, kind, uid) in [
            (2u64, ROOT_INODE, "project", FileKind::Directory, 1000u32),
            (3, 2, "model.obj", FileKind::File, 1000),
            (4, 2, "textures", FileKind::Directory, 1000),
            (5, 4, "body.png", FileKind::File, 1000),
            (6, 2, "nested", FileKind::Directory, 1000),
            (7, 6, "deep", FileKind::Directory, 1000),
            (8, 7, "x.png", FileKind::File, 1000),
            (9, ROOT_INODE, "private", FileKind::Directory, 2000),
            (10, 9, "secret.png", FileKind::File, 2000),
            (11, 2, "hidden.png", FileKind::File, 2000),
        ] {
            state
                .metadata
                .save_inode(Arc::new(make_inode(id, parent, name, kind, uid)))
                .unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
    }

    fn resolve(
        state: &Arc<super::super::ApiState>,
        start: u64,
        relative: &str,
    ) -> Result<Arc<Inode>, (StatusCode, String)> {
        resolve_relative_inode(state, start, relative, &[1000], |parent, name| {
            state
                .metadata
                .lookup(parent.id, name)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
        })
    }

    #[test]
    fn a_reference_into_a_subfolder_resolves_in_one_walk() {
        let state = test_state();
        seed(&state);

        // What the old sibling listing could only do by recursing into every
        // subdirectory, capped at depth 3.
        assert_eq!(resolve(&state, 2, "textures/body.png").unwrap().id, 5);
        assert_eq!(resolve(&state, 2, "nested/deep/x.png").unwrap().id, 8);
        assert_eq!(resolve(&state, 2, "./nested/./deep/x.png").unwrap().id, 8);
        assert_eq!(resolve(&state, 2, "model.obj").unwrap().id, 3);
    }

    /// OBJ/MTL and PMX really do write `..\tex\body.png`, so the walk allows
    /// `..` and leans on `check_visible` at every step instead.
    #[test]
    fn climbing_up_is_allowed_and_still_permission_checked() {
        let state = test_state();
        seed(&state);

        assert_eq!(resolve(&state, 4, "../nested/deep/x.png").unwrap().id, 8);
        assert_eq!(resolve(&state, 7, "../../textures/body.png").unwrap().id, 5);

        // Another user's file is not visible, whether it is reached directly
        // or through their directory.
        for attempt in ["hidden.png", "../private/secret.png"] {
            let err = resolve(&state, 2, attempt)
                .err()
                .unwrap_or_else(|| panic!("{attempt} must not resolve"));
            assert_eq!(err.0, StatusCode::NOT_FOUND, "{attempt}");
        }

        // Past the top there is nowhere to go.
        let err = resolve(&state, 2, "../../../../x.png").expect_err("no such file");
        assert_eq!(err.0, StatusCode::NOT_FOUND);
    }

    /// PA-38: `report.html` written by 2000 and shared with 1000. Resolved for
    /// 1000 alone, `textures/body.png` (1000's own file, which 2000 cannot
    /// read) would come back and be embedded where 2000's script runs. With
    /// the author as a second viewer, only what the author could read resolves.
    #[test]
    fn a_reference_resolves_only_to_what_its_author_can_read_too() {
        let state = test_state();
        seed(&state);
        for (id, name) in [(12u64, "report.html"), (13, "shared.png")] {
            let mut inode = make_inode(id, 2, name, FileKind::File, 2000);
            inode
                .acl
                .entries
                .insert("1000".to_string(), vec![crate::common::inode::Permission::Read]);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(2, name, id).unwrap();
            // What the upload path does: 2000 now sees `project` through them.
            state.metadata.refresh_visibility(id).unwrap();
        }
        let resolve_as = |viewers: &[u32], relative: &str| {
            resolve_relative_inode(&state, 2, relative, viewers, |parent, name| {
                state
                    .metadata
                    .lookup(parent.id, name)
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
            })
        };

        assert_eq!(resolve_as(&[1000], "textures/body.png").unwrap().id, 5);
        let err = resolve_as(&[1000, 2000], "textures/body.png").expect_err("the author cannot read it");
        assert_eq!(err.0, StatusCode::NOT_FOUND);
        assert_eq!(resolve_as(&[1000, 2000], "shared.png").unwrap().id, 13);
    }

    #[test]
    fn malformed_references_are_refused_rather_than_guessed() {
        let state = test_state();
        seed(&state);

        // Root-absolute: only the caller knows what its root is.
        assert_eq!(
            resolve(&state, 2, "/textures/body.png").err().unwrap().0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(resolve(&state, 2, "   ").err().unwrap().0, StatusCode::BAD_REQUEST);
        // A file is not a directory.
        assert_eq!(
            resolve(&state, 2, "model.obj/body.png").err().unwrap().0,
            StatusCode::BAD_REQUEST
        );
        // A handful of segments is a texture path; hundreds is a malformed
        // reference, not a deep folder.
        let deep = vec!["a"; RELATIVE_PATH_MAX_STEPS + 1].join("/");
        assert_eq!(resolve(&state, 2, &deep).err().unwrap().0, StatusCode::BAD_REQUEST);
        // A name that is simply not there.
        assert_eq!(
            resolve(&state, 2, "textures/missing.png").err().unwrap().0,
            StatusCode::NOT_FOUND
        );
    }
}

#[cfg(test)]
mod content_guard_tests {
    use super::*;

    #[test]
    fn every_xml_mime_type_is_active_content() {
        for ct in [
            "text/html",
            "text/html; charset=utf-8",
            "TEXT/HTML",
            "text/xml",
            "application/xml",
            "application/xhtml+xml",
            "image/svg+xml",
            "application/rss+xml",
            "application/atom+xml",
            "application/rdf+xml",
            "model/x3d+xml",
            "model/vnd.collada+xml",
        ] {
            assert!(is_active_content_type(ct), "{ct} should be sandboxed");
        }
        for ct in [
            "text/plain",
            "image/png",
            "application/json",
            "application/pdf",
            "video/mp4",
            "application/octet-stream",
            "application/xml-dtd",
        ] {
            assert!(!is_active_content_type(ct), "{ct} is not a document that runs script");
        }
    }

    #[test]
    fn the_guard_adds_nosniff_always_and_the_sandbox_only_to_active_content() {
        let html = guard_user_content(axum::response::Response::builder(), "application/rss+xml")
            .body(())
            .unwrap();
        assert_eq!(html.headers()["X-Content-Type-Options"], "nosniff");
        assert_eq!(html.headers()["Content-Security-Policy"], "sandbox");

        let png = guard_user_content(axum::response::Response::builder(), "image/png")
            .body(())
            .unwrap();
        assert_eq!(png.headers()["X-Content-Type-Options"], "nosniff");
        assert!(png.headers().get("Content-Security-Policy").is_none());
    }
}


#[cfg(test)]
mod rename_move_authz_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        headers
    }

    /// 1001's folder, which 1002 may read but not write, holding a file 1002
    /// was given Write on. Taking the file out of the folder needs the
    /// folder's Write (PA-42): the file's own Write used to be enough.
    fn seed() -> Arc<super::super::ApiState> {
        let state = test_state();
        let mut folder = make_inode(2, ROOT_INODE, "alice", FileKind::Directory, 1001);
        folder.acl.entries.insert("1002".to_string(), vec![Permission::Read, Permission::Execute]);
        let mut file = make_inode(3, 2, "shared.txt", FileKind::File, 1001);
        file.acl.entries.insert("1002".to_string(), vec![Permission::Read, Permission::Write]);
        let mut drop_box = make_inode(4, ROOT_INODE, "bob", FileKind::Directory, 1002);
        drop_box.mode = 0o755;
        for inode in [folder, file, drop_box] {
            state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
            state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
            state.metadata.refresh_visibility(inode.id).unwrap();
        }
        state
    }

    #[tokio::test]
    async fn renaming_needs_the_folders_write_not_the_files() {
        let state = seed();
        let rename = |uid: u32| {
            let state = state.clone();
            async move {
                rename_file(as_user(uid), Path(3), State(state), Json(RenameFileRequest { new_name: "renamed.txt".to_string() }))
                    .await
                    .into_response()
                    .status()
            }
        };
        assert_eq!(rename(1002).await, StatusCode::FORBIDDEN);
        assert_eq!(rename(1001).await, StatusCode::OK);
    }

    #[tokio::test]
    async fn moving_out_needs_the_old_folders_write() {
        let state = seed();
        let moved = |uid: u32| {
            let state = state.clone();
            async move {
                let response = batch_move_files(
                    as_user(uid),
                    State(state),
                    Json(BatchMoveRequest { inos: vec![3], destination_parent_ino: 4 }),
                )
                .await
                .into_response();
                let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
                serde_json::from_slice::<serde_json::Value>(&body).unwrap()["moved_count"].as_u64()
            }
        };
        assert_eq!(moved(1002).await, Some(0), "1002 cannot take the file out of alice's folder");
        assert_eq!(state.metadata.lookup(2, "shared.txt").unwrap(), Some(3));
    }
}

#[cfg(test)]
mod recursive_acl_owner_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        headers
    }

    /// dir(2, owned by `dir_owner`) -> a.txt(3, 1001), b.txt(4, 1002)
    fn seed(dir_owner: u32) -> Arc<super::super::ApiState> {
        let state = test_state();
        for inode in [
            make_inode(2, ROOT_INODE, "projects", FileKind::Directory, dir_owner),
            make_inode(3, 2, "a.txt", FileKind::File, 1001),
            make_inode(4, 2, "b.txt", FileKind::File, 1002),
        ] {
            state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
            state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
            state.metadata.refresh_visibility(inode.id).unwrap();
        }
        state
    }

    fn request(owner_uid: Option<u32>, recursive_owner: bool) -> UpdateAclRequest {
        let mut entries = std::collections::HashMap::new();
        entries.insert("1005".to_string(), vec![Permission::Read]);
        UpdateAclRequest {
            entries,
            inherit: false,
            inherit_owner: None,
            recursive: Some(true),
            owner_uid,
            owner_gid: None,
            recursive_owner: Some(recursive_owner),
        }
    }

    async fn update(state: &Arc<super::super::ApiState>, uid: u32, req: UpdateAclRequest) -> (StatusCode, serde_json::Value) {
        let response = update_acl(as_user(uid), State(state.clone()), Path(2), Json(req)).await.into_response();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
    }

    fn owner_of(state: &Arc<super::super::ApiState>, ino: u64) -> u32 {
        state.metadata.get_inode(ino).unwrap().unwrap().owner_uid
    }

    /// The audit's first case: the editor sends the current owner (0) with
    /// every save, and a recursive "give 1005 Read" made every file root's.
    #[tokio::test]
    async fn an_admins_recursive_acl_keeps_everyones_ownership() {
        let state = seed(0);
        let (status, body) = update(&state, 0, request(Some(0), false)).await;
        assert_eq!((status, body["skipped"].as_u64()), (StatusCode::OK, Some(0)));
        assert_eq!((owner_of(&state, 3), owner_of(&state, 4)), (1001, 1002));
        let b = state.metadata.get_inode(4).unwrap().unwrap();
        assert_eq!(b.acl.entries.get("1005"), Some(&vec![Permission::Read]), "the ACL itself still goes down");
    }

    /// The audit's second case: 1001 owns the folder; 1002 keeps a file in
    /// it. 1001 could take it over by "changing" the owner to itself.
    #[tokio::test]
    async fn a_folder_owner_cannot_take_over_or_rewrite_other_users_files() {
        let state = seed(1001);
        let before = state.metadata.get_inode(4).unwrap().unwrap().acl.clone();
        let (status, body) = update(&state, 1001, request(Some(1001), true)).await;
        assert_eq!((status, body["skipped"].as_u64()), (StatusCode::OK, Some(1)));
        assert_eq!(owner_of(&state, 4), 1002);
        assert_eq!(state.metadata.get_inode(4).unwrap().unwrap().acl.entries, before.entries);
        // Its own file below did get the ACL.
        let a = state.metadata.get_inode(3).unwrap().unwrap();
        assert_eq!(a.acl.entries.get("1005"), Some(&vec![Permission::Read]));
    }

    /// Giving everything below a new owner is still possible, on purpose.
    #[tokio::test]
    async fn an_admin_can_still_hand_a_whole_tree_over_when_asked() {
        let state = seed(0);
        let (status, _) = update(&state, 0, request(Some(1003), false)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!((owner_of(&state, 2), owner_of(&state, 3), owner_of(&state, 4)), (1003, 1001, 1002));
        let (status, _) = update(&state, 0, request(Some(1004), true)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!((owner_of(&state, 2), owner_of(&state, 3), owner_of(&state, 4)), (1004, 1004, 1004));
    }
}

#[cfg(test)]
mod delete_name_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use crate::common::inode::Acl;
    use crate::common::metadata::ROOT_INODE;

    /// PA-7: the Web delete takes out one name. A file hard-linked into
    /// another folder (`ln`, or `git clone` over FUSE) keeps its bytes and
    /// its other name; the inode and blob go with the last name.
    #[tokio::test]
    async fn a_hard_link_survives_deleting_the_folder_with_its_other_name() {
        let (state, pool) = test_state_with_pool();
        let dir = |name: &str| {
            state
                .metadata
                .create_directory(ROOT_INODE, name, 1000, 1000, 0o755, Acl::default())
                .unwrap()
                .id
        };
        let (repo, clone) = (dir("repo"), dir("clone"));
        let source = pool.join("object");
        std::fs::write(&source, b"git object").unwrap();
        let object = state
            .metadata
            .import_file(repo, "object", &source, 1000, 1000, 0o644, Acl::default(), None)
            .unwrap();
        state.metadata.link_child(clone, "object", object.id).unwrap();
        let blob = pool.join(object.file_uuid.as_deref().unwrap());

        delete_name(&state, ROOT_INODE, "repo".to_string(), repo, 1000).await.unwrap();
        assert_eq!(state.metadata.lookup(ROOT_INODE, "repo").unwrap(), None);
        assert_eq!(state.metadata.lookup(clone, "object").unwrap(), Some(object.id));
        assert_eq!(std::fs::read(&blob).unwrap(), b"git object");

        delete_name(&state, clone, "object".to_string(), object.id, 1000).await.unwrap();
        assert!(state.metadata.get_inode(object.id).unwrap().is_none());
        assert!(!blob.exists(), "the last name took the bytes");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-19: the delete was authorized for the folder `x` named, `a`. A
    /// move that puts another user's folder under that name in between must
    /// not make the delete empty it.
    #[tokio::test]
    async fn a_name_swapped_after_the_check_is_not_deleted() {
        let (state, pool) = test_state_with_pool();
        let dir = |parent: u64, name: &str, owner: u32| {
            state
                .metadata
                .create_directory(parent, name, owner, owner, 0o755, Acl::default())
                .unwrap()
                .id
        };
        let source = pool.join("secret");
        std::fs::write(&source, b"not yours").unwrap();
        let shared = dir(ROOT_INODE, "shared", 1001);
        let a = dir(shared, "x", 1001);
        let theirs = dir(shared, "d", 1002);
        let secret = state
            .metadata
            .import_file(theirs, "secret", &source, 1002, 1002, 0o600, Acl::default(), None)
            .unwrap();
        // The move the delete races with: `a` steps aside, `theirs` takes its name.
        state.metadata.rename_entry(shared, "x", shared, "y").unwrap();
        state.metadata.rename_entry(shared, "d", shared, "x").unwrap();

        let result = delete_name(&state, shared, "x".to_string(), a, 1001).await;

        assert_eq!(result, Err(NAME_CHANGED.to_string()), "the name is not the folder that was authorized");
        assert_eq!(state.metadata.lookup(shared, "x").unwrap(), Some(theirs));
        assert_eq!(state.metadata.lookup(theirs, "secret").unwrap(), Some(secret.id));
        assert!(state.metadata.get_inode(secret.id).unwrap().is_some());
        assert_eq!(state.metadata.lookup(shared, "y").unwrap(), Some(a));
        let _ = std::fs::remove_dir_all(&pool);
    }

    fn put(state: &Arc<crate::api::ApiState>, inode: crate::common::inode::Inode) -> crate::common::inode::Inode {
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
        state.metadata.refresh_visibility(inode.id).unwrap();
        inode
    }

    /// A shared folder everyone may write, and in it the caller's `D` (a file
    /// and an empty subfolder `z`) and the caller's folder `M`: the state a
    /// delete is authorized in (SE-20).
    fn shared_with_two_folders(state: &Arc<crate::api::ApiState>) -> u64 {
        use crate::api::test_support::make_inode;
        use crate::common::inode::{FileKind, Permission};
        let mut shared = make_inode(2, ROOT_INODE, "shared", FileKind::Directory, 0);
        shared.mode = 0o777;
        shared
            .acl
            .entries
            .insert("*".to_string(), vec![Permission::Read, Permission::Write, Permission::Execute]);
        put(state, shared);
        put(state, make_inode(3, 2, "D", FileKind::Directory, 1002));
        put(state, make_inode(4, 3, "a.txt", FileKind::File, 1002));
        put(state, make_inode(5, 3, "z", FileKind::Directory, 1002));
        put(state, make_inode(6, 2, "M", FileKind::Directory, 1002));
        3
    }

    /// SE-20: `authorize_unlink` looked at what was under `D` once. A folder
    /// moved into `D` afterwards (moving a folder does not look inside it)
    /// brought another user's file the caller cannot see, and the walk took it
    /// out unchecked. FUSE's `rm -rf` asks again for each entry; so does this.
    #[tokio::test]
    async fn an_entry_that_arrived_after_the_check_and_is_not_the_callers_to_see_stays() {
        let (state, pool) = test_state_with_pool();
        let d = shared_with_two_folders(&state);
        put(&state, crate::api::test_support::make_inode(7, 6, "theirs.txt", crate::common::inode::FileKind::File, 1001));
        let shared = state.metadata.get_inode(2).unwrap().unwrap();
        let d_inode = state.metadata.get_inode(d).unwrap().unwrap();
        assert!(crate::api::util::authorize_unlink(&state, &shared, &d_inode, 1002, true).is_ok());
        // The move: `M` (with the other user's file) goes into `D/z`.
        state.metadata.rename_entry(2, "M", 5, "M").unwrap();
        assert!(
            crate::api::util::authorize_unlink(&state, &shared, &d_inode, 1002, true).is_err(),
            "asked again, the delete is refused"
        );

        let result = delete_name(&state, 2, "D".to_string(), d, 1002).await;

        let error = result.expect_err("a delete that reaches what it may not see is refused");
        assert_eq!(delete_failure_status(&error), StatusCode::FORBIDDEN, "{error}");
        assert!(state.metadata.get_inode(7).unwrap().is_some(), "the file the caller cannot see");
        assert_eq!(state.metadata.lookup(5, "M").unwrap(), Some(6));
        assert_eq!(state.metadata.lookup(3, "z").unwrap(), Some(5), "its ancestors stay");
        assert_eq!(state.metadata.lookup(2, "D").unwrap(), Some(d));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The other shape: the caller sees the arrived folder and its file but
    /// has no Write on the folder, so FUSE could not take the file out.
    #[tokio::test]
    async fn an_entry_in_a_folder_the_caller_cannot_write_stays() {
        use crate::api::test_support::make_inode;
        use crate::common::inode::{FileKind, Permission};
        let (state, pool) = test_state_with_pool();
        let d = shared_with_two_folders(&state);
        // `M` is another user's, readable by everyone; so is its file.
        let mut theirs_folder = make_inode(6, 2, "M", FileKind::Directory, 1001);
        theirs_folder.acl.entries.insert("*".to_string(), vec![Permission::Read]);
        state.metadata.save_inode(Arc::new(theirs_folder)).unwrap();
        let mut theirs = make_inode(7, 6, "theirs.txt", FileKind::File, 1001);
        theirs.acl.entries.insert("*".to_string(), vec![Permission::Read]);
        put(&state, theirs);
        state.metadata.rename_entry(2, "M", 5, "M").unwrap();

        let result = delete_name(&state, 2, "D".to_string(), d, 1002).await;

        let error = result.expect_err("a delete FUSE would refuse is refused");
        assert_eq!(delete_failure_status(&error), StatusCode::FORBIDDEN, "{error}");
        assert!(state.metadata.get_inode(7).unwrap().is_some());
        assert_eq!(state.metadata.lookup(6, "theirs.txt").unwrap(), Some(7));
        assert_eq!(state.metadata.lookup(2, "D").unwrap(), Some(d));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// What the caller may take is still taken: the check is per entry, not a
    /// refusal of every recursive delete.
    #[tokio::test]
    async fn a_folder_of_the_callers_own_is_deleted_whole() {
        use crate::api::test_support::make_inode;
        let (state, pool) = test_state_with_pool();
        let d = shared_with_two_folders(&state);
        put(&state, make_inode(7, 6, "mine.txt", crate::common::inode::FileKind::File, 1002));
        state.metadata.rename_entry(2, "M", 5, "M").unwrap();

        delete_name(&state, 2, "D".to_string(), d, 1002).await.unwrap();

        for ino in [3, 4, 5, 6, 7] {
            assert!(state.metadata.get_inode(ino).unwrap().is_none(), "ino {ino}");
        }
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod batch_copy_tests {
    use super::*;
    use crate::common::inode::Acl;
    use crate::common::metadata::ROOT_INODE;

    /// PA-43: the copy runs off the async threads and still answers with
    /// what it copied.
    #[tokio::test]
    async fn a_batch_copy_copies_the_bytes() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"copy me").unwrap();
        let file = state
            .metadata
            .import_file(ROOT_INODE, "a.txt", &source, 0, 0, 0o644, Acl::default(), None)
            .unwrap();
        let dest = state
            .metadata
            .create_directory(ROOT_INODE, "dest", 0, 0, 0o755, Acl::default())
            .unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", "0".parse().unwrap());
        let response = batch_copy_files(
            headers,
            State(state.clone()),
            Json(BatchCopyRequest { inos: vec![file.id], destination_parent_ino: dest.id }),
        )
        .await
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let copy = state.metadata.lookup(dest.id, "a.txt").unwrap().unwrap();
        let copy = state.metadata.get_inode(copy).unwrap().unwrap();
        assert_ne!(copy.file_uuid, file.file_uuid);
        let path = state.storage.get_read_path(copy.file_uuid.as_deref().unwrap()).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), b"copy me");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A pool with `a.txt` (4 KiB) in the root and an empty `dest`.
    fn a_file_and_a_destination() -> (Arc<crate::api::ApiState>, std::path::PathBuf, Inode, Inode) {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, vec![b'x'; 4096]).unwrap();
        let file = state
            .metadata
            .import_file(ROOT_INODE, "a.txt", &source, 0, 0, 0o644, Acl::default(), None)
            .unwrap();
        let dest = state
            .metadata
            .create_directory(ROOT_INODE, "dest", 0, 0, 0o755, Acl::default())
            .unwrap();
        (state, pool, (*file).clone(), (*dest).clone())
    }

    async fn batch_copy(
        state: &Arc<crate::api::ApiState>,
        inos: Vec<u64>,
        destination_parent_ino: u64,
    ) -> axum::response::Response {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", "0".parse().unwrap());
        batch_copy_files(
            headers,
            State(state.clone()),
            Json(BatchCopyRequest { inos, destination_parent_ino }),
        )
        .await
        .into_response()
    }

    fn blob_count(pool: &std::path::Path) -> usize {
        std::fs::read_dir(pool)
            .unwrap()
            .flatten()
            .filter(|entry| uuid::Uuid::parse_str(&entry.file_name().to_string_lossy()).is_ok())
            .count()
    }

    /// SE-59: a batch copy is held to the free-space floor: 507, and no
    /// inode and no blob, however many times the same ino is named.
    #[tokio::test]
    async fn a_batch_copy_keeps_the_free_space_floor() {
        let (state, pool, file, dest) = a_file_and_a_destination();
        let blobs = blob_count(&pool);
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&pool, 1 << 60);

        let response = batch_copy(&state, vec![file.id; 3], dest.id).await;

        assert_eq!(response.status(), StatusCode::INSUFFICIENT_STORAGE);
        assert!(state.metadata.readdir(dest.id).unwrap().is_empty(), "no inode was made");
        assert_eq!(blob_count(&pool), blobs, "no blob was written");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-59: the same ino named again is copied once, and a request names
    /// only so many.
    #[tokio::test]
    async fn a_batch_copy_takes_each_ino_once_and_only_so_many() {
        let (state, pool, file, dest) = a_file_and_a_destination();
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&pool, 0);

        let response = batch_copy(&state, vec![file.id; 3], dest.id).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(state.metadata.readdir(dest.id).unwrap().len(), 1, "one copy, not three");

        let response = batch_copy(&state, vec![file.id; MAX_BATCH_COPY_INOS + 1], dest.id).await;
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(state.metadata.readdir(dest.id).unwrap().len(), 1, "a request over the limit copies nothing");
        // The limit is on what is sent, not on what is distinct.
        let response = batch_copy(&state, vec![file.id; MAX_BATCH_COPY_INOS], dest.id).await;
        assert_eq!(response.status(), StatusCode::OK);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod served_type_tests {
    use super::*;

    /// PA-193: a user's script is served as text on the app's origin, with
    /// `nosniff`, so no page of the origin can run it; other types keep
    /// their own.
    #[test]
    fn scripts_are_served_as_text() {
        for mime in ["text/javascript", "application/javascript", "application/x-javascript; charset=utf-8"] {
            assert_eq!(served_content_type(mime), "text/plain; charset=utf-8", "{mime}");
        }
        assert_eq!(served_content_type("text/css"), "text/css; charset=utf-8");
        assert_eq!(served_content_type("image/png"), "image/png");
        let mjs = crate::common::media_types::content_type_for_name("app.mjs");
        assert_eq!(served_content_type(&mjs), "text/plain; charset=utf-8", "{mjs}");
        let response = guard_user_content(axum::response::Response::builder(), &served_content_type("text/javascript"))
            .body(())
            .unwrap();
        assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
    }
}

#[cfg(test)]
mod rotation_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state_with_pool};
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        headers
    }

    /// PA-149: rotations of one file that arrive together each count. They
    /// used to read the same old orientation, so all but one were lost.
    #[tokio::test]
    async fn rotations_sent_together_all_count() {
        let (state, pool) = test_state_with_pool();
        let mut photo = make_inode(2, ROOT_INODE, "photo.jpg", FileKind::File, 1000);
        photo.file_uuid = Some("rotate-me".to_string());
        state.metadata.save_inode(Arc::new(photo.clone())).unwrap();
        state.metadata.link_child(ROOT_INODE, &photo.name, photo.id).unwrap();
        let target = state.storage.allocate_write_paths("rotate-me").remove(0);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        let jpeg = pool.join("source.jpg");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=32x16", "-frames:v", "1"])
            .arg(&jpeg)
            .status()
            .unwrap();
        assert!(made.success());
        std::fs::copy(&jpeg, &target).unwrap();

        let rotate = || {
            let state = state.clone();
            async move {
                rotate_image_file(
                    as_user(1000),
                    Path("rotate-me".to_string()),
                    State(state),
                    Json(RotateFileRequest { delta_degrees: 90 }),
                )
                .await
                .into_response()
                .status()
            }
        };
        let statuses = tokio::join!(rotate(), rotate(), rotate());
        assert_eq!(statuses, (StatusCode::OK, StatusCode::OK, StatusCode::OK));
        // Three quarter turns: 270 degrees, EXIF orientation 8.
        assert_eq!(crate::common::exif_orientation::read_orientation_numeric(&target), 8);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod unseen_inode_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        headers
    }

    /// 1001's tree as 1002 meets it:
    /// - 2 `private/` holding 3 `secret.txt`: nothing 1002 can see;
    /// - 4 `projects/`, shared with 1003 and carrying a WebDAV property,
    ///   holding 5 `plan.txt` that 1002 may read: 1002 sees the folder only
    ///   through the file (ghost traversal);
    /// - 6 `readme.txt`, which 1002 may read but not write;
    /// - 7, a file with no name (unlinked while open).
    fn seed() -> Arc<super::super::ApiState> {
        let state = test_state();
        let mut private = make_inode(2, ROOT_INODE, "private", FileKind::Directory, 1001);
        private.mode = 0o700;
        let secret = make_inode(3, 2, "secret.txt", FileKind::File, 1001);
        let mut projects = make_inode(4, ROOT_INODE, "projects", FileKind::Directory, 1001);
        projects.mode = 0o700;
        projects
            .acl
            .entries
            .insert("1003".to_string(), vec![Permission::Read, Permission::Write]);
        projects
            .xattrs
            .insert("user.webdav.prop.owner-note".to_string(), b"bonus list".to_vec());
        let mut plan = make_inode(5, 4, "plan.txt", FileKind::File, 1001);
        plan.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        let mut readme = make_inode(6, ROOT_INODE, "readme.txt", FileKind::File, 1001);
        readme.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        for inode in [private, secret, projects, plan, readme] {
            state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
            state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
            state.metadata.refresh_visibility(inode.id).unwrap();
        }
        state
            .metadata
            .save_inode(Arc::new(make_inode(7, 0, "", FileKind::File, 1001)))
            .unwrap();
        state
    }

    async fn status(response: impl IntoResponse) -> StatusCode {
        response.into_response().status()
    }

    async fn json(response: impl IntoResponse) -> serde_json::Value {
        let body = axum::body::to_bytes(response.into_response().into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    /// SR-54: what a caller cannot see answers like what does not exist; 403
    /// is left for what it sees but may not change.
    #[tokio::test]
    async fn an_unseen_inode_answers_404_and_a_seen_one_403() {
        let state = seed();
        let link_status = |ino: u64| get_link_status(as_user(1002), Path(ino), State(state.clone()));
        assert_eq!(status(link_status(3).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(link_status(999).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(link_status(6).await).await, StatusCode::OK);

        let put = |uuid: &str| {
            update_file_content(
                as_user(1002),
                Path(uuid.to_string()),
                State(state.clone()),
                axum::http::Request::new(axum::body::Body::from("changed")),
            )
        };
        assert_eq!(status(put("uuid-3").await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(put("uuid-6").await).await, StatusCode::FORBIDDEN);

        let mkdir = |parent_id: u64| {
            create_directory(
                as_user(1002),
                State(state.clone()),
                Json(CreateDirectoryRequest {
                    parent_id,
                    name: "new".to_string(),
                    overwrite: None,
                }),
            )
        };
        assert_eq!(status(mkdir(2).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(mkdir(3).await).await, StatusCode::NOT_FOUND, "a file, unseen");
        assert_eq!(status(mkdir(4).await).await, StatusCode::FORBIDDEN);

        let acl = |ino: u64| {
            update_acl(
                as_user(1002),
                State(state.clone()),
                Path(ino),
                Json(UpdateAclRequest {
                    entries: Default::default(),
                    inherit: false,
                    inherit_owner: None,
                    recursive: None,
                    owner_uid: None,
                    owner_gid: None,
                    recursive_owner: None,
                }),
            )
        };
        assert_eq!(status(acl(3).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(acl(6).await).await, StatusCode::FORBIDDEN);

        let thumbnail =
            get_file_thumbnail(State(state.clone()), as_user(1002), Path("uuid-3".to_string()));
        assert_eq!(status(thumbnail.await).await, StatusCode::NOT_FOUND);
    }

    /// SR-50: an inode with no name has no folder to decide who may remove
    /// it; only an admin may, and anyone else cannot tell it exists.
    #[tokio::test]
    async fn only_an_admin_deletes_an_unnamed_inode() {
        let state = seed();
        let delete = |uid: u32| delete_file(as_user(uid), Path(7), State(state.clone()));
        assert_eq!(status(delete(1002).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status(delete(1001).await).await, StatusCode::FORBIDDEN, "even its owner");
        assert!(state.metadata.get_inode(7).unwrap().is_some());

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        state.set_oidc_admin_uid(20_001, true, now + 600);
        assert_eq!(status(delete(20_001).await).await, StatusCode::OK);
    }

    /// SR-53: a folder seen only through something below it comes without
    /// its ACL and xattrs; its owner still gets them.
    #[tokio::test]
    async fn a_folder_seen_through_its_contents_hides_its_acl_and_xattrs() {
        let state = seed();
        let ghost = json(get_metadata(as_user(1002), Path(4), State(state.clone())).await).await;
        assert_eq!(ghost["name"], "projects");
        assert_eq!(ghost["acl"]["entries"], serde_json::json!({}), "{ghost}");
        assert_eq!(ghost["xattrs"], serde_json::json!({}), "{ghost}");

        let owner = json(get_metadata(as_user(1001), Path(4), State(state.clone())).await).await;
        assert!(owner["acl"]["entries"]["1003"].is_array(), "{owner}");
        assert!(owner["xattrs"]["user.webdav.prop.owner-note"].is_array(), "{owner}");

        let listing = json(
            get_children(
                as_user(1002),
                Path(ROOT_INODE),
                Query(ListChildrenQuery { limit: None, offset: None }),
                State(state.clone()),
            )
            .await,
        )
        .await;
        let projects = listing
            .as_array()
            .unwrap()
            .iter()
            .find(|child| child["name"] == "projects")
            .expect("1002 sees projects through plan.txt");
        assert_eq!(projects["acl"]["entries"], serde_json::json!({}));
        assert_eq!(projects["xattrs"], serde_json::json!({}));
        let readme = listing
            .as_array()
            .unwrap()
            .iter()
            .find(|child| child["name"] == "readme.txt")
            .unwrap();
        assert!(readme["acl"]["entries"]["1002"].is_array(), "a file it reads keeps its ACL");
    }
}

#[cfg(test)]
mod relative_author_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use crate::common::inode::Permission;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        headers
    }

    fn acl(entries: &[(&str, &[Permission])]) -> Acl {
        let mut acl = Acl::default();
        for (who, permissions) in entries {
            acl.entries.insert(who.to_string(), permissions.to_vec());
        }
        acl
    }

    /// SR-12: 1001's `top/shared/report.html`, which 1002 may write, and
    /// 1001's `top/private/secret.txt`, which 1002 cannot see. Once 1002 has
    /// written the page, a reference in it resolves for 1001 only to what
    /// 1002 can read too; once 1001 writes it again, to what 1001 can.
    #[tokio::test]
    async fn a_reference_resolves_only_to_what_its_last_writer_can_read_too() {
        let (state, pool) = test_state_with_pool();
        let read = [Permission::Read, Permission::Execute];
        let write = [Permission::Read, Permission::Write, Permission::Execute];
        let dir = |parent: u64, name: &str, acl: Acl| {
            state
                .metadata
                .create_directory(parent, name, 1001, 1001, 0o750, acl)
                .unwrap()
                .id
        };
        let top = dir(ROOT_INODE, "top", acl(&[("1002", &read)]));
        let shared = dir(top, "shared", acl(&[("1002", &write)]));
        let private = dir(top, "private", Acl::default());
        let file = |parent: u64, name: &str, body: &[u8], acl: Acl| {
            let source = pool.join(format!("src-{name}"));
            std::fs::write(&source, body).unwrap();
            state
                .metadata
                .import_file(parent, name, &source, 1001, 1001, 0o640, acl, None)
                .unwrap()
        };
        let report = file(shared, "report.html", b"<img src=../private/secret.txt>", acl(&[("1002", &write)]));
        file(shared, "logo.png", b"png", acl(&[("1002", &read)]));
        file(private, "secret.txt", b"salary", Acl::default());
        for ino in [top, shared, private] {
            state.metadata.refresh_visibility(ino).unwrap();
        }
        let uuid = report.file_uuid.clone().unwrap();

        let fetch = |path: &str| {
            get_file_relative_content(
                as_user(1001),
                Path(uuid.clone()),
                Query(RelativeAssetQuery { path: path.to_string() }),
                State(state.clone()),
            )
        };
        let put = |uid: u32| {
            update_file_content(
                as_user(uid),
                Path(uuid.clone()),
                State(state.clone()),
                axum::http::Request::new(axum::body::Body::from("<img src=../private/secret.txt>")),
            )
        };
        let status = |response: axum::response::Response| response.status();

        // Nobody recorded yet: the owner stands in, as before.
        assert_eq!(status(fetch("../private/secret.txt").await.into_response()), StatusCode::OK);

        assert_eq!(status(put(1002).await.into_response()), StatusCode::OK);
        assert_eq!(state.metadata.get_content_writer(report.id).unwrap(), Some(1002));
        assert_eq!(
            status(fetch("../private/secret.txt").await.into_response()),
            StatusCode::NOT_FOUND,
            "1002 wrote the page and cannot read the secret"
        );
        assert_eq!(status(fetch("logo.png").await.into_response()), StatusCode::OK);

        assert_eq!(status(put(1001).await.into_response()), StatusCode::OK);
        assert_eq!(status(fetch("../private/secret.txt").await.into_response()), StatusCode::OK);

        // An upload records who sent the bytes, not who the file goes to:
        // here 1002 into a folder that hands its files to 1001.
        let source = pool.join("upload");
        std::fs::write(&source, b"<script></script>").unwrap();
        let uploaded = crate::api::upload::import_uploaded_file(
            &state, shared, "page.html", &source, 1001, 1001, 0o644, Acl::default(), None, 1002,
        )
        .await
        .unwrap();
        assert_eq!(uploaded.owner_uid, 1001);
        assert_eq!(state.metadata.get_content_writer(uploaded.id).unwrap(), Some(1002));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-17: a page a visitor without an account uploaded is written by
    /// `NOBODY_UID`, and no reference in it resolves (shares.rs). The `*` of
    /// an ACL speaks for the app's users, not for nobody: a folder that is
    /// visible through `*` (its own Read, or one below it) must not let the
    /// page's `../..` reach a file outside the share that `*` can read.
    #[tokio::test]
    async fn a_page_written_by_nobody_resolves_nothing_through_a_wildcard() {
        use crate::api::util::NOBODY_UID;
        let (state, pool) = test_state_with_pool();
        let everyone = [Permission::Read, Permission::Execute];
        let dir = |parent: u64, name: &str, owner: u32, acl: Acl| {
            state
                .metadata
                .create_directory(parent, name, owner, owner, 0o750, acl)
                .unwrap()
                .id
        };
        let alice = dir(ROOT_INODE, "alice", 1001, Acl::default());
        let drop_dir = dir(alice, "drop", 1001, acl(&[("*", &everyone)]));
        let private = dir(alice, "private", 1001, Acl::default());
        let team = dir(ROOT_INODE, "team", 2000, Acl::default());
        let file = |parent: u64, name: &str, owner: u32, acl: Acl| {
            let source = pool.join(format!("src-{name}"));
            std::fs::write(&source, b"body").unwrap();
            state
                .metadata
                .import_file(parent, name, &source, owner, owner, 0o644, acl, None)
                .unwrap()
        };
        file(private, "secret.txt", 1001, Acl::default());
        file(drop_dir, "logo.png", 1001, acl(&[("*", &[Permission::Read])]));
        file(team, "roster.csv", 2000, acl(&[("*", &[Permission::Read])]));
        for ino in [alice, drop_dir, private, team] {
            state.metadata.refresh_visibility(ino).unwrap();
        }
        let source = pool.join("upload");
        std::fs::write(&source, b"<img src=../../team/roster.csv>").unwrap();
        let page = crate::api::upload::import_uploaded_file(
            &state, drop_dir, "page.html", &source, 1001, 1001, 0o644, Acl::default(), None, NOBODY_UID,
        )
        .await
        .unwrap();
        assert_eq!(state.metadata.get_content_writer(page.id).unwrap(), Some(NOBODY_UID));
        let uuid = page.file_uuid.clone().unwrap();

        let fetch = |reader: u32, path: &str| {
            get_file_relative_content(
                as_user(reader),
                Path(uuid.clone()),
                Query(RelativeAssetQuery { path: path.to_string() }),
                State(state.clone()),
            )
        };
        for path in ["../../team/roster.csv", "../private/secret.txt", "logo.png", "../.."] {
            assert_eq!(
                fetch(1001, path).await.into_response().status(),
                StatusCode::NOT_FOUND,
                "{path} must not resolve for a page nobody wrote"
            );
        }
        // The same page written by an account does resolve what both can read.
        state.metadata.note_content_writer(page.id, 1001).unwrap();
        assert_eq!(fetch(1001, "logo.png").await.into_response().status(), StatusCode::OK);
        assert_eq!(fetch(1001, "../../team/roster.csv").await.into_response().status(), StatusCode::OK);

        // `nobody` is not a reader of `*` anywhere, ghost traversal included.
        let team_dir = state.metadata.get_inode(team).unwrap().unwrap();
        let roster = state.metadata.lookup(team, "roster.csv").unwrap().unwrap();
        let roster = state.metadata.get_inode(roster).unwrap().unwrap();
        for inode in [&team_dir, &roster, &state.metadata.get_inode(ROOT_INODE).unwrap().unwrap()] {
            assert!(!check_visible(&state, inode, NOBODY_UID), "ino {}", inode.id);
            assert!(check_visible(&state, inode, 1002) || inode.id == team, "ino {}", inode.id);
        }
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod put_body_tests {
    use super::*;
    use crate::common::inode::{Acl, Permission};
    use crate::common::metadata::ROOT_INODE;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        headers
    }

    /// A body that records whether anything read it.
    fn watched(read: &Arc<AtomicBool>, bytes: &'static [u8]) -> axum::extract::Request {
        let read = read.clone();
        let body = axum::body::Body::from_stream(futures::stream::once(async move {
            read.store(true, Ordering::SeqCst);
            Ok::<_, std::io::Error>(axum::body::Bytes::from_static(bytes))
        }));
        axum::http::Request::put("/").body(body).unwrap()
    }

    /// SR-88: PUT files/:uuid answers a missing, unseen or unwritable file
    /// and a body declared past the cap before it reads the body; one that
    /// passes is staged and replaces the file in place, as raw bytes or as
    /// the JSON form.
    #[tokio::test]
    async fn a_put_is_refused_before_its_body_is_read() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"old").unwrap();
        let import = |name: &str, acl: Acl| {
            state
                .metadata
                .import_file(ROOT_INODE, name, &source, 1001, 1001, 0o644, acl, None)
                .unwrap()
        };
        let private = import("private.txt", Acl::default());
        let readable = import(
            "readable.txt",
            Acl {
                entries: [("1002".to_string(), vec![Permission::Read])].into(),
                ..Acl::default()
            },
        );
        let put = |uid: u32, uuid: String, headers: Option<(&'static str, String)>, bytes: &'static [u8]| {
            let state = state.clone();
            async move {
                let read = Arc::new(AtomicBool::new(false));
                let mut header_map = as_user(uid);
                if let Some((name, value)) = headers {
                    header_map.insert(name, value.parse().unwrap());
                }
                let status = update_file_content(header_map, Path(uuid), State(state), watched(&read, bytes))
                    .await
                    .into_response()
                    .status();
                (status, read.load(Ordering::SeqCst))
            }
        };
        let uuid = |inode: &Arc<Inode>| inode.file_uuid.clone().unwrap();

        assert_eq!(put(1002, "no-such-uuid".into(), None, b"x").await, (StatusCode::NOT_FOUND, false));
        assert_eq!(put(1002, uuid(&private), None, b"x").await, (StatusCode::NOT_FOUND, false));
        assert_eq!(put(1002, uuid(&readable), None, b"x").await, (StatusCode::FORBIDDEN, false));
        let too_large = (super::super::BODY_LIMIT_FILE as u64 + 1).to_string();
        assert_eq!(
            put(1001, uuid(&private), Some(("content-length", too_large)), b"x").await,
            (StatusCode::PAYLOAD_TOO_LARGE, false)
        );
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"old");

        // The owner: raw bytes, then the JSON form, then a broken one.
        assert_eq!(put(1001, uuid(&private), None, b"raw bytes").await, (StatusCode::OK, true));
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"raw bytes");
        let json = Some(("content-type", "application/json".to_string()));
        assert_eq!(
            put(1001, uuid(&private), json.clone(), br#"{"content":"from json"}"#).await,
            (StatusCode::OK, true)
        );
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"from json");
        assert_eq!(put(1001, uuid(&private), json, b"{not json").await, (StatusCode::BAD_REQUEST, true));
        assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"from json");
        assert_eq!(state.metadata.get_inode_by_uuid(&uuid(&private)).unwrap().unwrap().id, private.id);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SD-9: the JSON form is held to the size the editor opens for (it was
    /// the 1 GiB of a raw body, parsed into a String); the raw form keeps its
    /// larger cap, and both are checked while the body is read, not only by
    /// the declared length.
    #[tokio::test]
    async fn a_json_save_is_held_to_the_editors_size() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"old").unwrap();
        let file = state
            .metadata
            .import_file(ROOT_INODE, "doc.txt", &source, 1001, 1001, 0o644, Acl::default(), None)
            .unwrap();
        let uuid = file.file_uuid.clone().unwrap();
        let limit = crate::api::editor_collab::collab_save_body_limit();
        assert!(limit < super::super::BODY_LIMIT_FILE as u64);

        let put = |json: bool, declared: Option<u64>, body: Vec<u8>| {
            let (state, uuid) = (state.clone(), uuid.clone());
            async move {
                let mut headers = as_user(1001);
                if json {
                    headers.insert("content-type", "application/json".parse().unwrap());
                }
                if let Some(declared) = declared {
                    headers.insert("content-length", declared.to_string().parse().unwrap());
                }
                let request = axum::http::Request::put("/").body(axum::body::Body::from(body)).unwrap();
                update_file_content(headers, Path(uuid), State(state), request).await.into_response().status()
            }
        };
        // Declared past the JSON limit: refused. The raw form takes the same.
        assert_eq!(put(true, Some(limit + 1), b"{}".to_vec()).await, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(put(false, Some(limit + 1), b"raw".to_vec()).await, StatusCode::OK);
        // Not declared: refused while it is written.
        let mut body = br#"{"content":""#.to_vec();
        body.resize(limit as usize + 1, b'x');
        assert_eq!(put(true, None, body).await, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(std::fs::read(pool.join(&uuid)).unwrap(), b"raw", "a refused save changes nothing");
        // Up to the limit it is parsed and saved.
        let mut body = br#"{"content":""#.to_vec();
        body.resize(limit as usize - 2, b'x');
        body.extend_from_slice(b"\"}");
        assert_eq!(put(true, None, body).await, StatusCode::OK);
        assert_eq!(std::fs::read(pool.join(&uuid)).unwrap().len(), limit as usize - 14);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod archive_extract_tests {
    use super::*;

    fn zip_with(entries: &[(&str, &[u8])]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("rag-extract-{}.zip", uuid::Uuid::new_v4()));
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (name, data) in entries {
            writer.start_file(*name, SimpleFileOptions::default()).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
        path
    }

    struct Extracted {
        head: Result<(), String>,
        body: Vec<u8>,
        broken: Option<String>,
    }

    /// Run the extraction the way the handler does - on its own thread, the
    /// reader on this one.
    fn extract(path: &std::path::Path, entry: &str, limit: u64) -> Extracted {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, mut chunk_rx) =
            crate::common::heavy_read::outlet(ARCHIVE_STREAM_CHUNKS_IN_FLIGHT, std::time::Duration::from_secs(30));
        let (path, entry) = (path.to_path_buf(), entry.to_string());
        let worker = std::thread::spawn(move || {
            let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
            let result = extract_archive_entry(&path, "a.zip", &entry, &mut sink);
            sink.finish(result);
        });
        let head = head_rx.blocking_recv().unwrap();
        let (mut body, mut broken) = (Vec::new(), None);
        while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
            match chunk {
                Ok(bytes) => body.extend_from_slice(&bytes),
                Err(error) => broken = Some(error.to_string()),
            }
        }
        worker.join().unwrap();
        Extracted { head, body, broken }
    }

    /// security-review-2026-10-07.md SC-2: an entry goes out in chunks, and
    /// the refusals that can be known first are statuses.
    #[test]
    fn an_entry_streams_out_and_what_does_not_fit_is_refused_first() {
        let big: Vec<u8> = (0..300 * 1024).map(|i| (i % 251) as u8).collect();
        let path = zip_with(&[("big.bin", &big), ("small.txt", b"hello")]);

        let whole = extract(&path, "big.bin", 1024 * 1024);
        assert_eq!(whole.head, Ok(()));
        assert!(whole.broken.is_none());
        assert_eq!(whole.body, big);

        let refused = extract(&path, "big.bin", 100 * 1024);
        assert_eq!(refused.head, Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
        assert!(refused.body.is_empty());

        let missing = extract(&path, "nope.txt", 1024);
        assert!(missing.head.unwrap_err().starts_with("FILE_NOT_FOUND:"));

        let empty = zip_with(&[("empty.txt", b"")]);
        let nothing = extract(&empty, "empty.txt", 1024);
        assert_eq!(nothing.head, Ok(()));
        assert!(nothing.body.is_empty() && nothing.broken.is_none());
        let _ = std::fs::remove_file(path);
        let _ = std::fs::remove_file(empty);
    }

    /// An entry larger than it says is cut at the limit, and the stream is
    /// broken rather than ended, so the client does not take a short file
    /// for the whole one.
    #[test]
    fn an_entry_larger_than_declared_breaks_the_stream_at_the_limit() {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, mut chunk_rx) = crate::common::heavy_read::outlet(64, std::time::Duration::from_secs(30));
        let limit = 100 * 1024;
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
        let data = vec![7u8; 300 * 1024];
        let result = sink.send(std::io::Cursor::new(data), Some(10));
        assert_eq!(result, Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
        sink.finish(result);
        assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
        let (mut sent, mut broken) = (0usize, false);
        while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
            match chunk {
                Ok(bytes) => sent += bytes.len(),
                Err(_) => broken = true,
            }
        }
        assert!(broken);
        assert!(sent as u64 <= limit, "{sent}");
    }

    /// A client that goes away stops the reading.
    #[test]
    fn a_client_that_goes_away_stops_the_reader() {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, chunk_rx) = crate::common::heavy_read::outlet(1, std::time::Duration::from_secs(30));
        drop(chunk_rx);
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit: u64::MAX };
        let endless = std::io::repeat(1);
        assert_eq!(sink.send(endless, None), Ok(()));
        assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
    }

    /// SD-6: a client that holds the connection and reads nothing frees the
    /// thread (and so the heavy-read slot) after the stall limit, and the
    /// body is broken rather than ended.
    #[test]
    fn a_client_that_reads_nothing_does_not_hold_the_reader_for_ever() {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, mut chunk_rx) = crate::common::heavy_read::outlet(1, std::time::Duration::from_millis(100));
        let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit: u64::MAX };
        let started = std::time::Instant::now();
        assert_eq!(sink.send(std::io::repeat(1), None), Ok(()));
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        assert_eq!(head_rx.blocking_recv().unwrap(), Ok(()));
        drop(sink);
        let mut broken = false;
        while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunk_rx)) {
            broken |= chunk.is_err();
        }
        assert!(broken);
    }
}

/// SD-3: the ZIP stream's thread does not wait for a client that reads
/// nothing.
#[cfg(test)]
mod zip_stream_tests {
    use super::*;

    /// A client that holds the connection and reads nothing ends the write
    /// after the stall limit, with an error the ZipWriter passes on, and
    /// the body is broken rather than finished.
    #[test]
    fn a_client_that_reads_nothing_ends_the_write() {
        let (out, mut body) =
            crate::common::heavy_read::outlet(ZIP_STREAM_CHUNKS_IN_FLIGHT, std::time::Duration::from_millis(100));
        let mut writer = ChannelWriter { out, buf: Vec::new() };
        let chunk = vec![7u8; ZIP_STREAM_CHUNK];
        let started = std::time::Instant::now();
        let mut written = 0;
        let error = loop {
            match writer.write(&chunk) {
                Ok(_) => written += 1,
                Err(error) => break error,
            }
            assert!(written <= 16, "the write never gave up");
        };
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
        assert_eq!(written, ZIP_STREAM_CHUNKS_IN_FLIGHT, "as many chunks as the channel holds were taken");
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        assert!(writer.out.is_stalled());
        drop(writer);
        let mut items = Vec::new();
        while let Some(item) = futures::executor::block_on(futures::StreamExt::next(&mut body)) {
            items.push(item);
        }
        assert_eq!(items.len(), ZIP_STREAM_CHUNKS_IN_FLIGHT + 1);
        assert!(items.last().unwrap().is_err());
    }

    /// The whole path: a file goes out as a ZIP through the stream gate, and
    /// the slot is back once the thread has ended.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_zip_streams_out_and_gives_its_slot_back() {
        use crate::common::heavy_read::enter_stream;
        use crate::common::inode::Acl;
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"zipped bytes").unwrap();
        let file = state
            .metadata
            .import_file(ROOT_INODE, "a.txt", &source, 1000, 1000, 0o644, Acl::default(), None)
            .unwrap();
        let uuid = file.file_uuid.clone().unwrap();

        let slot = enter_stream().await.expect("a free stream slot");
        let response = stream_zip_response(
            state.clone(),
            vec![("dir/a.txt".to_string(), uuid)],
            "attachment; filename=\"x.zip\"".to_string(),
            slot,
        );
        let body = axum::body::to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        let mut archive = crate::common::zip_open::open(std::io::Cursor::new(body.to_vec())).unwrap();
        let mut text = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("dir/a.txt").unwrap(), &mut text).unwrap();
        assert_eq!(text, "zipped bytes");

        // The thread ends just after the body does; its slot, with it.
        let mut again = Vec::new();
        for _ in 0..100 {
            again.clear();
            for _ in 0..4 {
                match tokio::time::timeout(std::time::Duration::from_millis(200), enter_stream()).await {
                    Ok(Some(slot)) => again.push(slot),
                    _ => break,
                }
            }
            if again.len() == 4 {
                break;
            }
            again.clear();
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert_eq!(again.len(), 4, "the requester may hold 4 stream slots again");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A client that went away is a broken pipe, as before.
    #[test]
    fn a_client_that_went_away_ends_the_write() {
        let (out, body) = crate::common::heavy_read::outlet(1, std::time::Duration::from_secs(30));
        drop(body);
        let mut writer = ChannelWriter { out, buf: Vec::new() };
        let error = writer.write(&vec![1u8; ZIP_STREAM_CHUNK]).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::BrokenPipe);
    }

    /// No thread waits on a channel with `blocking_send` but the outlet,
    /// which gives up; a stream built any other way would bring the
    /// unbounded wait back.
    #[test]
    fn nothing_waits_on_a_body_channel_without_a_limit() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            if rel == "src/common/heavy_read.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if line.contains("blocking_send(") {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "send through heavy_read::Outlet (SD-3):\n{}", found.join("\n"));
    }
}

#[cfg(test)]
mod link_status_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::Permission;
    use crate::common::metadata::{PublishedPage, Share, ROOT_INODE};

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-user-id", uid.to_string().parse().unwrap());
        headers
    }

    async fn status(state: &Arc<super::super::ApiState>, uid: u32, ino: u64) -> serde_json::Value {
        let response = get_link_status(as_user(uid), Path(ino), State(state.clone())).await.into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    /// 1000 owns /team and /team/docs/plan.txt, and has a link and a page on
    /// /team. 2000 may read only the file (so sees /team and /team/docs as
    /// folders on the way to it), 3000 may read /team, and 4000 made a link
    /// of their own on the file.
    fn seed(state: &Arc<super::super::ApiState>) {
        let mut team = make_inode(2, ROOT_INODE, "team", FileKind::Directory, 1000);
        team.acl.entries.insert("3000".into(), vec![Permission::Read]);
        let docs = make_inode(3, 2, "docs", FileKind::Directory, 1000);
        let mut plan = make_inode(4, 3, "plan.txt", FileKind::File, 1000);
        plan.acl.entries.insert("2000".into(), vec![Permission::Read]);
        plan.acl.entries.insert("3000".into(), vec![Permission::Read]);
        plan.acl.entries.insert("4000".into(), vec![Permission::Read]);
        for (inode, parent) in [(team, ROOT_INODE), (docs, 2), (plan, 3)] {
            let (id, name) = (inode.id, inode.name.clone());
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
            state.metadata.refresh_visibility(id).unwrap();
        }
        let share = |token: &str, ino: u64, by: u32| Share {
            token: token.into(),
            inode_id: Some(ino),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: by,
            allow_write: false,
            allow_photo_mode: false,
            photo_album_id: None,
        };
        state.metadata.create_share(share("team-link", 2, 1000)).unwrap();
        state.metadata.create_share(share("mine-on-file", 4, 4000)).unwrap();
        state
            .metadata
            .upsert_page(PublishedPage {
                slug: "team-page".into(),
                inode_id: 2,
                is_dir: true,
                owner_uid: 1000,
                password_hash: None,
                expires_at: None,
            })
            .unwrap();
    }

    #[tokio::test]
    async fn a_link_on_a_folder_the_caller_cannot_read_is_not_told_of() {
        let state = test_state();
        seed(&state);
        // The owner sees everything of theirs.
        let owner = status(&state, 1000, 4).await;
        assert_eq!(owner["inherited_shared"], true);
        assert_eq!(owner["inherited_published"], true);
        assert_eq!(owner["direct_shared"], true, "4000's link on the file is a link on the file");
        // 2000 reads the file, and /team only as a way to it: nothing of
        // /team's link or page, nor 4000's link on the file.
        let reader = status(&state, 2000, 4).await;
        assert_eq!(reader["inherited_shared"], false);
        assert_eq!(reader["inherited_published"], false);
        // 3000 reads /team: its link and page are told of.
        let team_reader = status(&state, 3000, 4).await;
        assert_eq!(team_reader["inherited_shared"], true);
        assert_eq!(team_reader["inherited_published"], true);
        // 4000's own link on the file is theirs to know of, and /team's is not.
        let maker = status(&state, 4000, 4).await;
        assert_eq!(maker["direct_shared"], true);
        assert_eq!(maker["inherited_shared"], false);
    }
}

/// SE-54: the folder trees a move leaves are as deep as the paths that were
/// allowed, and what walks them must not take a call per level.
#[cfg(test)]
mod deep_tree_tests {
    use super::*;
    use crate::api::test_support::{folder_chain, make_inode, test_state_with_pool};
    use crate::common::metadata::ROOT_INODE;

    /// Deep enough that a call per level does not fit the 2 MiB of a test
    /// thread (or of a tokio worker).
    const DEEP: usize = 6000;

    fn as_root() -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", "0".parse().unwrap());
        headers
    }

    fn put_file(state: &Arc<super::super::ApiState>, id: u64, parent: u64, name: &str, size: u64) {
        let mut file = make_inode(id, parent, name, FileKind::File, 0);
        file.size = size;
        state.metadata.save_inode(Arc::new(file)).unwrap();
        state.metadata.link_child(parent, name, id).unwrap();
    }

    /// How many folders deep the chain of `name` under `parent` goes.
    fn depth_of(state: &Arc<super::super::ApiState>, parent: u64, name: &str) -> usize {
        let mut depth = 0;
        let mut cursor = parent;
        while let Some(next) = state.metadata.lookup(cursor, name).unwrap() {
            depth += 1;
            cursor = next;
        }
        depth
    }

    #[tokio::test]
    async fn a_very_deep_folder_is_deleted_whole() {
        let (state, pool) = test_state_with_pool();
        let chain = folder_chain(&state, ROOT_INODE, "a", DEEP);
        let deepest = *chain.last().unwrap();
        put_file(&state, 9_000_000, deepest, "f.txt", 3);

        delete_name(&state, ROOT_INODE, "a".to_string(), chain[0], 0).await.unwrap();

        assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), None);
        assert!(state.metadata.get_inode(deepest).unwrap().is_none());
        assert!(state.metadata.get_inode(9_000_000).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The folders are taken out deepest first, as the call per level did,
    /// and a file's name goes before its folder's.
    #[tokio::test]
    async fn a_folder_is_deleted_deepest_first() {
        let (state, pool) = test_state_with_pool();
        let top = folder_chain(&state, ROOT_INODE, "t", 1)[0];
        let inner = folder_chain(&state, top, "i", 1)[0];
        put_file(&state, 9_000_001, inner, "x.txt", 1);
        put_file(&state, 9_000_002, top, "y.txt", 1);
        let mut events = state.event_tx.subscribe();

        delete_name(&state, ROOT_INODE, "t".to_string(), top, 0).await.unwrap();

        let mut order = Vec::new();
        while let Ok(event) = events.try_recv() {
            if let crate::common::event::FsEvent::FileDeleted { name, .. } = event {
                order.push(name);
            }
        }
        assert_eq!(order, vec!["x.txt".to_string(), "y.txt".to_string()]);
        assert!(state.metadata.get_inode(top).unwrap().is_none());
        assert!(state.metadata.get_inode(inner).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_batch_copy_copies_a_deep_folder_whole() {
        let (state, pool) = test_state_with_pool();
        // "/a copy" and 1,199 more "/a" is 2,405 bytes: inside the limit. (Each
        // folder's copy asks whether it lands in its own source, one step per
        // level above it: a deeper tree makes this test slow.)
        let chain = folder_chain(&state, ROOT_INODE, "a", 1200);
        put_file(&state, 9_000_003, *chain.last().unwrap(), "f.txt", 3);

        let response = batch_copy_files(
            as_root(),
            State(state.clone()),
            Json(BatchCopyRequest { inos: vec![chain[0]], destination_parent_ino: ROOT_INODE }),
        )
        .await
        .into_response();

        assert_eq!(response.status(), StatusCode::OK);
        let copy = state.metadata.lookup(ROOT_INODE, "a copy").unwrap().expect("the copy");
        assert_ne!(copy, chain[0]);
        assert_eq!(depth_of(&state, copy, "a") + 1, 1200);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The copy of a tree is measured before anything is made: a copy that
    /// would put a folder past the limit makes nothing at all.
    #[tokio::test]
    async fn a_batch_copy_that_would_pass_the_path_limit_makes_nothing() {
        let (state, pool) = test_state_with_pool();
        let source = folder_chain(&state, ROOT_INODE, "a", 2000);
        let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();

        let response = batch_copy_files(
            as_root(),
            State(state.clone()),
            Json(BatchCopyRequest { inos: vec![source[0]], destination_parent_ino: bottom }),
        )
        .await
        .into_response();

        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["copied_count"], 0);
        assert_eq!(body["skipped"], serde_json::json!([source[0]]));
        assert!(state.metadata.readdir(bottom).unwrap().is_empty(), "not even the top folder");
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_batch_move_that_would_pass_the_path_limit_moves_nothing() {
        let (state, pool) = test_state_with_pool();
        let tall = folder_chain(&state, ROOT_INODE, "a", 2000);
        let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();
        let small = folder_chain(&state, ROOT_INODE, "s", 1)[0];

        let moved = |inos: Vec<u64>| {
            let state = state.clone();
            async move {
                let response = batch_move_files(
                    as_root(),
                    State(state),
                    Json(BatchMoveRequest { inos, destination_parent_ino: bottom }),
                )
                .await
                .into_response();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                serde_json::from_slice::<serde_json::Value>(&body).unwrap()["moved_count"].as_u64()
            }
        };
        assert_eq!(moved(vec![tall[0]]).await, Some(0));
        assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), Some(tall[0]));
        assert!(state.metadata.readdir(bottom).unwrap().is_empty());
        // A folder that fits still moves.
        assert_eq!(moved(vec![small]).await, Some(1));
        assert_eq!(state.metadata.lookup(bottom, "s").unwrap(), Some(small));
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_rename_that_would_pass_the_path_limit_is_refused() {
        let (state, pool) = test_state_with_pool();
        // "/a" and 1,999 more "/a": 4,000 bytes.
        let first = folder_chain(&state, ROOT_INODE, "a", 2000)[0];

        let rename = |new_name: &str| {
            let state = state.clone();
            let new_name = new_name.to_string();
            async move {
                rename_file(as_root(), Path(first), State(state), Json(RenameFileRequest { new_name }))
                    .await
                    .into_response()
                    .status()
            }
        };
        assert_eq!(rename(&"x".repeat(200)).await, StatusCode::BAD_REQUEST);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), Some(first));
        assert_eq!(rename("bb").await, StatusCode::OK, "4,001 bytes");
        assert_eq!(state.metadata.lookup(ROOT_INODE, "bb").unwrap(), Some(first));
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn a_very_deep_folder_is_walked_for_a_zip() {
        let (state, pool) = test_state_with_pool();
        let chain = folder_chain(&state, ROOT_INODE, "a", DEEP);
        put_file(&state, 9_000_004, *chain.last().unwrap(), "f.txt", 3);
        let mut walked = ZipCollection { entries: Vec::new(), bytes: 0, max_files: 10, max_bytes: 100 };

        walk_directory(&state, ROOT_INODE, "top", 0, &mut walked).unwrap();

        assert_eq!(walked.entries.len(), 1);
        assert!(walked.entries[0].0.ends_with("/a/f.txt"), "{}", walked.entries[0].0);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The walk's order is the order of the entries, a folder's whole tree
    /// where the folder is listed.
    #[test]
    fn a_zip_walk_keeps_the_order_of_the_entries() {
        let (state, pool) = test_state_with_pool();
        let z = folder_chain(&state, ROOT_INODE, "z", 1)[0];
        let two = folder_chain(&state, z, "2", 1)[0];
        put_file(&state, 9_000_005, z, "1.jpg", 1);
        put_file(&state, 9_000_006, two, "x.jpg", 1);
        put_file(&state, 9_000_007, z, "3.jpg", 1);
        let mut walked = ZipCollection { entries: Vec::new(), bytes: 0, max_files: 10, max_bytes: 100 };

        walk_directory(&state, z, "z", 0, &mut walked).unwrap();

        let paths: Vec<&str> = walked.entries.iter().map(|(path, _)| path.as_str()).collect();
        assert_eq!(paths, ["z/1.jpg", "z/2/x.jpg", "z/3.jpg"]);
        let _ = std::fs::remove_dir_all(&pool);
    }
}
