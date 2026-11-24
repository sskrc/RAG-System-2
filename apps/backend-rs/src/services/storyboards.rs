//! A video's storyboard: the frames the seek bar shows under the pointer
//! (chat-features-2026-10-22.md P). One picture of the frames on a fixed
//! grid (`common::video_extract::storyboard`, one ffmpeg pass) and its
//! layout, kept in the derivative pools beside the file's other derivatives
//! (`PoolArea::Storyboard`).
//!
//! Made after the file is written, by the storyboard worker (FsEvent), never
//! by the request that asks for it (media-job-queue-2026-09-16.md): the
//! handler serves what is there or answers 404, and the player shows the
//! time alone meanwhile. The layout records the content version it was made
//! from, so a storyboard of content since replaced is neither served nor
//! kept (the same check as the transcripts' `ContentFingerprint`).

use crate::common::arbiter::media::MediaJobClass;
use crate::common::inode::Inode;
use crate::storage::area::replace_derivative;
use crate::storage::Storage;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Where a storyboard's frames are in its picture, as the player reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct StoryboardLayout {
    /// The `content_version` of the file it was made from.
    pub content_version: u64,
    /// The frame `k` is the moment `k × interval_ms`.
    pub interval_ms: i64,
    /// Frames in the picture; 0 records that the video has none to make
    /// (an unknown length, a type that turned out not to be video, a
    /// failure), so it is not tried again until the content changes.
    pub count: usize,
    /// Frames per row; the frame `k` is at column `k % columns`, row `k / columns`.
    pub columns: usize,
    pub frame_width: u32,
    pub frame_height: u32,
}

impl StoryboardLayout {
    /// The record that `inode`'s content has no storyboard.
    fn none_for(inode: &Inode) -> Self {
        Self { content_version: inode.content_version, interval_ms: 0, count: 0, columns: 0, frame_width: 0, frame_height: 0 }
    }
}

/// The largest layout file read back: a few numbers.
const MAX_LAYOUT_BYTES: u64 = 4 * 1024;

fn read_layout(path: &std::path::Path) -> Option<StoryboardLayout> {
    use std::io::Read;
    let mut text = String::new();
    std::fs::File::open(path).ok()?.take(MAX_LAYOUT_BYTES).read_to_string(&mut text).ok()?;
    serde_json::from_str(&text).ok()
}

/// The layout recorded for `inode`'s current content, frames or none.
/// Blocking (a small read).
pub fn current_layout(storage: &Storage, inode: &Inode) -> Option<StoryboardLayout> {
    storage
        .get_storyboard_paths(&inode.file_uuid, "json")
        .iter()
        .filter_map(|path| read_layout(path))
        .find(|layout| layout.content_version == inode.content_version)
}

/// The storyboard to serve for `inode`: its layout and its picture, when
/// one of its current content has frames.
pub fn servable(storage: &Storage, inode: &Inode) -> Option<(StoryboardLayout, PathBuf)> {
    let layout = current_layout(storage, inode).filter(|layout| layout.count > 0)?;
    let image = storage.get_storyboard_paths(&inode.file_uuid, "jpg").into_iter().find(|path| path.exists())?;
    Some((layout, image))
}

/// Whether a file of this name may be a video (a `.ts` is decided by its
/// bytes when the storyboard is made).
pub fn may_be_video(name: &str) -> bool {
    let Some(extension) = crate::common::media_types::extension_lower(name) else {
        return false;
    };
    crate::common::media_types::ext_rows(&extension).any(|row| row.kind == crate::common::media_types::Kind::Video)
}

/// Whether `inode` should get a storyboard it does not have for its content.
/// Blocking.
pub fn needs_storyboard(storage: &Storage, inode: &Inode) -> bool {
    inode.kind == crate::common::inode::FileKind::File
        && may_be_video(&inode.name)
        && current_layout(storage, inode).is_none()
}

/// Make the storyboard of `inode` (or record that it has none). Nothing
/// when one of its current content is there already.
pub async fn make(
    storage: &Storage,
    files: &crate::fsops::FileOps,
    inode: &Inode,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let check = (storage.clone(), inode.clone());
    if !tokio::task::spawn_blocking(move || needs_storyboard(&check.0, &check.1)).await? {
        return Ok(());
    }
    let readable = files.read(inode)?;
    let extension = crate::common::media_types::extension_lower(&inode.name).unwrap_or_default();
    let is_video = crate::common::media_types::ext_info_at_async(&extension, readable.path())
        .await
        .is_some_and(|row| row.kind == crate::common::media_types::Kind::Video);
    let made = if is_video {
        crate::common::video_extract::storyboard(readable.path(), MediaJobClass::Storyboard).await
    } else {
        Ok(None)
    };
    let (layout, picture) = match made {
        Ok(Some(board)) => (
            StoryboardLayout {
                content_version: inode.content_version,
                interval_ms: board.interval_ms,
                count: board.count,
                columns: board.columns,
                frame_width: board.frame_width,
                frame_height: board.frame_height,
            },
            Some(board.jpeg),
        ),
        Ok(None) => (StoryboardLayout::none_for(inode), None),
        Err(error) => {
            // Recorded as none, so the walk does not try this content again
            // at every start; a new version of the file tries again.
            tracing::warn!(name = inode.name, uuid = inode.file_uuid, %error, "storyboard: not made");
            (StoryboardLayout::none_for(inode), None)
        }
    };
    let layout_json = serde_json::to_vec(&layout)?;
    let pictures = storage.get_storyboard_paths(&inode.file_uuid, "jpg");
    let layouts = storage.get_storyboard_paths(&inode.file_uuid, "json");
    for (picture_path, layout_path) in pictures.iter().zip(&layouts) {
        if let Some(parent) = picture_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        // The floor's room for what is about to be written, as for a thumbnail:
        // out of it, the storyboard is left for a later pass (nothing recorded).
        let bytes = picture.as_ref().map_or(0, Vec::len) + layout_json.len();
        let _room = match picture_path.parent().map(|parent| crate::services::photo_derivatives::derivative_room(parent, bytes as u64)) {
            Some(Err(error)) => {
                tracing::warn!(uuid = inode.file_uuid, %error, "storyboard: no room for it");
                return Ok(());
            }
            Some(Ok(room)) => Some(room),
            None => None,
        };
        // The picture first: a layout is never read with an older picture
        // than the one it describes.
        match &picture {
            Some(jpeg) => replace_derivative(picture_path, jpeg).await?,
            None => {
                let _ = tokio::fs::remove_file(picture_path).await;
            }
        }
        replace_derivative(layout_path, &layout_json).await?;
    }
    if layout.count > 0 {
        tracing::info!(name = inode.name, frames = layout.count, interval_ms = layout.interval_ms, "storyboard made");
    }
    Ok(())
}

/// Remove the storyboard of the content `uuid`, everywhere.
pub async fn forget(storage: &Storage, uuid: &str) {
    for path in storage.paths_everywhere(crate::storage::PoolArea::Storyboard, uuid) {
        let _ = tokio::fs::remove_file(path).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_names_may_have_a_storyboard_and_others_not() {
        assert!(may_be_video("clip.MP4"));
        assert!(may_be_video("talk.webm"));
        assert!(may_be_video("broadcast.ts"), "a .ts may be an MPEG transport stream");
        assert!(!may_be_video("song.mp3"));
        assert!(!may_be_video("photo.jpg"));
        assert!(!may_be_video("README"));
    }

    /// A layout of another content version is not the file's: neither
    /// served nor counted as made.
    #[test]
    fn a_layout_counts_only_for_the_content_it_was_made_from() {
        let root = std::env::temp_dir().join(format!("rag-storyboard-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let storage = Storage::new_with_pools(vec![crate::common::config::StoragePool {
            path: root.to_string_lossy().into_owned(),
            group: "a".to_string(),
        }]);
        let mut inode =
            crate::api::test_support::make_inode(7, 1, "clip.mp4", crate::common::inode::FileKind::File, 1000);
        inode.content_version = 3;
        assert!(needs_storyboard(&storage, &inode));

        let layout = StoryboardLayout {
            content_version: 3,
            interval_ms: 10_000,
            count: 60,
            columns: 10,
            frame_width: 160,
            frame_height: 90,
        };
        let layout_path = storage.get_storyboard_paths(&inode.file_uuid, "json").remove(0);
        std::fs::create_dir_all(layout_path.parent().unwrap()).unwrap();
        std::fs::write(&layout_path, serde_json::to_vec(&layout).unwrap()).unwrap();
        assert!(!needs_storyboard(&storage, &inode));
        assert!(servable(&storage, &inode).is_none(), "no picture yet");
        let picture = storage.get_storyboard_paths(&inode.file_uuid, "jpg").remove(0);
        std::fs::write(&picture, b"jpeg").unwrap();
        assert_eq!(servable(&storage, &inode).map(|(found, _)| found), Some(layout));

        inode.content_version = 4;
        assert!(needs_storyboard(&storage, &inode), "the content changed");
        assert!(servable(&storage, &inode).is_none());

        std::fs::write(&layout_path, serde_json::to_vec(&StoryboardLayout::none_for(&inode)).unwrap()).unwrap();
        assert!(!needs_storyboard(&storage, &inode), "none is recorded");
        assert!(servable(&storage, &inode).is_none(), "and nothing is served");
        let _ = std::fs::remove_dir_all(&root);
    }
}
