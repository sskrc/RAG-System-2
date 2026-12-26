//! Where a user's browser saves what it downloads, and how the backend takes it from there.
//!
//! The browser writes the files itself, each under its own name for the download (the guid), so the
//! place is the browser's, and the browser runs code of the pages it opens. What this process, which is
//! root, does there is done as if the browser were against it: a guid is only ever a UUID, the folder
//! is held open from before the browser runs, a file is opened in it by name and never through a link,
//! read only when it is a regular file of the browser's own uid, and removed by name in that folder.
//! What the files hold together, and the disk they lie on, are held to a limit.

use super::held;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::fs::File;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// The biggest download taken: one past it is cancelled on its way.
pub const MAX_DOWNLOAD_BYTES: u64 = 256 * 1024 * 1024;
/// How many downloads one user's browser holds at once, under way or not taken yet.
pub const MAX_DOWNLOADS: usize = 32;
/// What they hold together.
pub const MAX_DOWNLOADS_BYTES: u64 = 1024 * 1024 * 1024;

const NAME: &str = "downloads";
const MIB: u64 = 1024 * 1024;

/// A download the place holds.
struct Held {
    bytes: u64,
    /// Saved whole: what is left is to take it.
    saved: bool,
}

/// The place, made and held open.
pub struct Downloads {
    home: File,
    dir: File,
    path: PathBuf,
    /// The uid the browser runs as, whose the files are.
    owner: u32,
    held: Mutex<HashMap<String, Held>>,
}

/// Whether `guid` is what Chromium names a download by: a UUID as it is written, and so a plain name.
fn is_guid(guid: &str) -> bool {
    guid.len() == 36 && uuid::Uuid::try_parse(guid).is_ok()
}

impl Downloads {
    /// Makes the place in `home` anew (what a browser that ended left is nobody's now), for the
    /// browser that runs as `owner` (its uid and gid; none in a test, where it runs as this process).
    /// Before the browser runs.
    pub fn make(home: &Path, owner: Option<(u32, u32)>) -> io::Result<Arc<Downloads>> {
        let path = home.join(NAME);
        let home = held::hold(home)?;
        held::remove_tree_at(&home, NAME)?;
        let dir = held::make_dir_at(&home, NAME, 0o700)?;
        if let Some((uid, gid)) = owner {
            std::os::unix::fs::fchown(&dir, Some(uid), Some(gid))?;
        }
        // SAFETY: no arguments.
        let owner = owner.map_or_else(|| unsafe { libc::geteuid() }, |(uid, _)| uid);
        Ok(Arc::new(Downloads { home, dir, path, owner, held: Mutex::default() }))
    }

    /// Where the browser is told to save.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// A download begins: taken, or why it is not (it is to be cancelled then). Looks at the disk:
    /// off the async runtime's threads.
    pub fn begin(&self, guid: &str) -> Result<(), String> {
        if !is_guid(guid) {
            return Err("ダウンロードの番号が読めません".to_string());
        }
        self.room_on_disk()?;
        let mut held = self.held.lock();
        if held.len() >= MAX_DOWNLOADS {
            return Err(format!("一度に持てるダウンロードは {MAX_DOWNLOADS} 件までなので止めました"));
        }
        if held.values().map(|held| held.bytes).sum::<u64>() >= MAX_DOWNLOADS_BYTES {
            return Err(Self::too_much());
        }
        held.entry(guid.to_string()).or_insert(Held { bytes: 0, saved: false });
        Ok(())
    }

    /// The download holds (or says it will hold) `bytes`: why it is to be stopped, when it is. Looks
    /// at the disk: off the async runtime's threads.
    pub fn grew(&self, guid: &str, bytes: u64) -> Result<(), String> {
        {
            let mut held = self.held.lock();
            let Some(this) = held.get_mut(guid) else { return Ok(()) };
            this.bytes = this.bytes.max(bytes);
            if this.bytes > MAX_DOWNLOAD_BYTES {
                return Err(format!("{} MiB を超えるので止めました", MAX_DOWNLOAD_BYTES / MIB));
            }
            if this.saved {
                return Ok(());
            }
            if held.values().map(|held| held.bytes).sum::<u64>() > MAX_DOWNLOADS_BYTES {
                return Err(Self::too_much());
            }
        }
        self.room_on_disk()
    }

    fn too_much() -> String {
        format!("ダウンロードの合計が {} MiB を超えるので止めました", MAX_DOWNLOADS_BYTES / MIB)
    }

    fn room_on_disk(&self) -> Result<(), String> {
        if crate::common::disk_floor::is_under_floor(&self.path) {
            return Err("サーバーのディスクの空きが足りないので止めました".to_string());
        }
        Ok(())
    }

    /// The download is saved whole: its file, to be taken. None for one that is not under way here.
    pub fn saved(self: &Arc<Self>, guid: &str) -> Option<Saved> {
        let mut held = self.held.lock();
        let this = held.get_mut(guid).filter(|this| !this.saved)?;
        this.saved = true;
        Some(Saved { downloads: self.clone(), guid: guid.to_string() })
    }

    /// The download is over with nothing to take: what it left is removed. One saved whole is left
    /// to whoever holds it ([`Saved`]).
    pub fn gave_up(&self, guid: &str) {
        let mut held = self.held.lock();
        if held.get(guid).is_some_and(|this| this.saved) || !is_guid(guid) {
            return;
        }
        held.remove(guid);
        drop(held);
        self.remove(guid);
    }

    fn remove(&self, guid: &str) {
        match held::unlink_at(&self.dir, guid, 0) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => tracing::warn!(%error, "a browser's download could not be removed"),
            _ => {}
        }
    }

    /// Everything in the place removed, and the place. The browser has ended.
    pub fn clear(&self) {
        let cleared = held::empty(&self.dir).and_then(|()| {
            // Only this place: another browser of the user's may have made its own by the same name.
            let (ours, now) = (self.dir.metadata()?, held::hold_in(&self.home, NAME)?.metadata()?);
            if (ours.dev(), ours.ino()) == (now.dev(), now.ino()) {
                held::unlink_at(&self.home, NAME, libc::AT_REMOVEDIR)?;
            }
            Ok(())
        });
        match cleared {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                tracing::warn!(%error, path = %self.path.display(), "a browser's downloads could not be removed; the next start of the browser removes them");
            }
            _ => {}
        }
    }
}

/// A download saved whole: its file goes, and its share of the limits, when this is dropped.
pub struct Saved {
    downloads: Arc<Downloads>,
    guid: String,
}

impl std::fmt::Debug for Saved {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("Saved").field(&self.guid).finish()
    }
}

impl Saved {
    /// The file, opened to be read: a regular file of the browser's own, not past the limit. What is
    /// read of it is to be held to [`MAX_DOWNLOAD_BYTES`] all the same (the browser may still write it).
    pub fn open(&self) -> io::Result<File> {
        let file = held::open_at(Some(&self.downloads.dir), &self.guid, libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY, 0)?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "not a regular file"));
        }
        if meta.uid() != self.downloads.owner {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not the browser's own file"));
        }
        if meta.len() > MAX_DOWNLOAD_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "past the limit of a download"));
        }
        Ok(file)
    }
}

impl Drop for Saved {
    fn drop(&mut self) {
        self.downloads.remove(&self.guid);
        self.downloads.held.lock().remove(&self.guid);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn guid() -> String {
        uuid::Uuid::new_v4().to_string()
    }

    fn place() -> (PathBuf, Arc<Downloads>) {
        let home = held::temp("downloads");
        let downloads = Downloads::make(&home, None).unwrap();
        (home, downloads)
    }

    /// A download is read out of the place and gone with its handle, and nothing but a UUID names one.
    #[test]
    fn a_download_is_taken_once_and_its_file_goes_with_it() {
        let (home, downloads) = place();
        let id = guid();
        downloads.begin(&id).unwrap();
        std::fs::write(downloads.path().join(&id), "a,b\n").unwrap();
        downloads.grew(&id, 4).unwrap();
        let saved = downloads.saved(&id).unwrap();
        assert!(downloads.saved(&id).is_none(), "once");
        let mut read = String::new();
        saved.open().unwrap().read_to_string(&mut read).unwrap();
        assert_eq!(read, "a,b\n");
        downloads.gave_up(&id);
        assert!(downloads.path().join(&id).exists(), "one that is held is left to its holder");
        drop(saved);
        assert!(!downloads.path().join(&id).exists());

        let kept = home.join("kept");
        std::fs::write(&kept, "x").unwrap();
        for bad in ["", "../kept", kept.to_str().unwrap(), "a/../../kept", "00000000000000000000000000000000"] {
            assert!(downloads.begin(bad).is_err(), "{bad:?}");
            assert!(downloads.saved(bad).is_none(), "{bad:?}");
            downloads.gave_up(bad);
        }
        assert!(kept.exists());
        let _ = std::fs::remove_dir_all(home);
    }

    /// What is no regular file of the browser's in the place (a link to elsewhere, a folder, a FIFO) is
    /// not read, and what a link leads to is left when the link is removed.
    #[test]
    fn a_link_a_folder_or_a_pipe_is_not_read() {
        let (home, downloads) = place();
        let elsewhere = home.join("elsewhere");
        std::fs::write(&elsewhere, "secret").unwrap();
        let make = |put: &dyn Fn(&Path)| {
            let id = guid();
            downloads.begin(&id).unwrap();
            put(&downloads.path().join(&id));
            downloads.saved(&id).unwrap()
        };
        let link = make(&|at| std::os::unix::fs::symlink(&elsewhere, at).unwrap());
        assert!(link.open().is_err());
        drop(link);
        let folder = make(&|at| std::fs::create_dir(at).unwrap());
        assert!(folder.open().is_err());
        let pipe = make(&|at| {
            let name = std::ffi::CString::new(at.to_str().unwrap()).unwrap();
            // SAFETY: a NUL-terminated path.
            assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        });
        assert!(pipe.open().is_err(), "and the open does not wait for a writer");
        assert_eq!(std::fs::read_to_string(&elsewhere).unwrap(), "secret");
        // A place swapped for a link: the files are still the ones of the folder held open.
        let id = guid();
        downloads.begin(&id).unwrap();
        std::fs::write(downloads.path().join(&id), "mine").unwrap();
        std::fs::rename(downloads.path(), home.join("moved")).unwrap();
        std::os::unix::fs::symlink(&home, downloads.path()).unwrap();
        std::fs::write(home.join(&id), "theirs").unwrap();
        let mut read = String::new();
        downloads.saved(&id).unwrap().open().unwrap().read_to_string(&mut read).unwrap();
        assert_eq!(read, "mine");
        assert!(home.join(&id).exists() && !home.join("moved").join(&id).exists());
        drop((folder, pipe));
        let _ = std::fs::remove_dir_all(home);
    }

    /// The browser holds so many downloads, so much in all, and none that leaves the disk too full.
    #[test]
    fn the_downloads_are_held_to_their_limits() {
        let (home, downloads) = place();
        let ids: Vec<String> = (0..MAX_DOWNLOADS).map(|_| guid()).collect();
        for id in &ids {
            downloads.begin(id).unwrap();
        }
        assert!(downloads.begin(&guid()).unwrap_err().contains("件まで"));
        downloads.gave_up(&ids[0]);
        downloads.begin(&guid()).unwrap();
        assert!(downloads.grew(&ids[1], MAX_DOWNLOAD_BYTES + 1).unwrap_err().contains("256 MiB"));
        downloads.gave_up(&ids[1]);
        let whole = usize::try_from(MAX_DOWNLOADS_BYTES / MAX_DOWNLOAD_BYTES).unwrap();
        for id in &ids[2..2 + whole] {
            downloads.grew(id, MAX_DOWNLOAD_BYTES).unwrap();
        }
        assert!(downloads.grew(&ids[2 + whole], 1).unwrap_err().contains("合計"));
        downloads.gave_up(&ids[2]);
        downloads.grew(&ids[2 + whole], 1).unwrap();
        let _full = crate::common::disk_floor::FloorUnderForTest::set(&home, u64::MAX);
        assert!(downloads.grew(&ids[3], 1).unwrap_err().contains("空き"));
        assert!(downloads.begin(&guid()).unwrap_err().contains("空き"));
        let _ = std::fs::remove_dir_all(home);
    }

    /// The place is made empty, and goes with what is in it; not another's made since by its name.
    #[test]
    fn the_place_is_made_anew_and_cleared() {
        let home = held::temp("downloads-anew");
        std::fs::create_dir_all(home.join("downloads/left/over")).unwrap();
        let first = Downloads::make(&home, None).unwrap();
        assert_eq!(std::fs::read_dir(first.path()).unwrap().count(), 0);
        let second = Downloads::make(&home, None).unwrap();
        std::fs::write(second.path().join("x"), "x").unwrap();
        first.clear();
        assert!(second.path().join("x").exists());
        second.clear();
        assert!(!second.path().exists());
        let _ = std::fs::remove_dir_all(home);
    }
}
