//! What a pool keeps, by kind, and the names it keeps them under
//! (architecture-review-pools-2026-10-17.md, AR-18). The kinds and their
//! names were spelled out at each place that wrote, read or removed them,
//! and removing a file forgot the ones a list did not name.

use std::path::PathBuf;

/// The extensions a photo's preview is kept in: a picture's, a video's, and
/// the older video previews.
pub const PREVIEW_EXTENSIONS: [&str; 3] = ["webp", "webm", "mp4"];

/// A kind of thing kept in a pool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PoolArea {
    /// A file's content, at the pool's root under its uuid.
    Blob,
    /// The file grid's thumbnails (`<uuid>.webp`).
    Thumbnail,
    /// The photo viewer's previews (`<uuid>.<webp|webm|mp4>`).
    PhotoPreview,
    /// HEIC photos as full-resolution PNGs (`<uuid>.png`).
    HeicHq,
    /// The crops of a photo's faces (`<uuid>/<face>.webp`).
    FaceCrops,
    /// The AI chat's attachments, by session.
    ChatAttachments,
    /// Files sent to the AI chat before they were sent with a message.
    ChatUploads,
}

impl PoolArea {
    /// What is made of a file and goes with it: its blob and its
    /// derivatives, all named by its uuid.
    pub const OF_A_FILE: [PoolArea; 5] =
        [PoolArea::Blob, PoolArea::Thumbnail, PoolArea::PhotoPreview, PoolArea::HeicHq, PoolArea::FaceCrops];

    /// The directory of the area in a pool (the pool itself for the blobs).
    pub const fn dir(self) -> &'static str {
        match self {
            PoolArea::Blob => "",
            PoolArea::Thumbnail => "thumbnails",
            PoolArea::PhotoPreview => "photo-previews",
            PoolArea::HeicHq => "photo-heic-high-quality",
            PoolArea::FaceCrops => "photo-face-thumbnails",
            PoolArea::ChatAttachments => "ai-chat-attachments",
            PoolArea::ChatUploads => "ai-chat-uploads",
        }
    }

    /// Everything of the file `uuid` this area holds in one pool, relative to
    /// the pool: every name it can have (a preview's every extension), and a
    /// face crops' directory as one. Nothing for the areas kept by session.
    pub fn names_of(self, uuid: &str) -> Vec<PathBuf> {
        let dir = PathBuf::from(self.dir());
        match self {
            PoolArea::Blob => vec![PathBuf::from(uuid)],
            PoolArea::Thumbnail => vec![dir.join(format!("{uuid}.webp"))],
            PoolArea::PhotoPreview => PREVIEW_EXTENSIONS.iter().map(|extension| dir.join(format!("{uuid}.{extension}"))).collect(),
            PoolArea::HeicHq => vec![dir.join(format!("{uuid}.png"))],
            PoolArea::FaceCrops => vec![dir.join(uuid)],
            PoolArea::ChatAttachments | PoolArea::ChatUploads => Vec::new(),
        }
    }
}
