//! Where the conversation's files given to a page's file input lie (`browser_file_upload`,
//! browser-tools-vs-playwright-mcp-2026-12-11.md S9).
//!
//! The place is a folder in the browser's home, and the home is the browser's own: a browser
//! (confined, but a page's code runs in it) can rename or swap anything in it. So the folder is made
//! by this process before the browser runs, is this process's (the browser reads it, and cannot put,
//! remove or swap anything in it), and is held open: what is put there later is put through the
//! folder itself (`mkdirat`, `openat` with `O_NOFOLLOW`), never through a path the browser could have
//! turned into a link to elsewhere.

use super::held;
use std::fs::File;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const NAME: &str = "uploads";

/// The place, made and held open.
pub struct Uploads {
    dir: File,
    path: PathBuf,
}

impl Uploads {
    /// Makes the place in `home` anew (what was there is removed: `held`, as a browser that ran may
    /// have put a tree of its own by the name). Before the browser runs: nothing of the browser's can
    /// be in the way while it is made.
    pub fn make(home: &Path) -> io::Result<Arc<Uploads>> {
        let held = held::hold(home)?;
        held::remove_tree_at(&held, NAME)?;
        // The browser is another uid, which reads what is put here.
        let dir = held::make_dir_at(&held, NAME, 0o755)?;
        Ok(Arc::new(Uploads { dir, path: home.join(NAME) }))
    }

    /// Copies `files` (each its name and where its bytes lie) into a new folder of the place, under
    /// their names made safe (`tab::download_name`, a name given twice numbered), for the browser to
    /// read: where it put each, and the folder (removed when it is dropped).
    pub fn put(self: &Arc<Self>, files: &[(String, PathBuf)]) -> io::Result<(Upload, Vec<PathBuf>)> {
        let place = uuid::Uuid::new_v4().simple().to_string();
        let folder = held::make_dir_at(&self.dir, &place, 0o755)?;
        let mut upload = Upload { uploads: self.clone(), place: place.clone(), names: Vec::new() };
        let mut paths = Vec::new();
        for (name, source) in files {
            let base = super::tab::download_name(name);
            let mut name = base.clone();
            let mut again = 1;
            while upload.names.contains(&name) {
                again += 1;
                name = format!("{again}-{base}");
            }
            let mut to = held::open_at(Some(&folder), &name, libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW, 0o644)?;
            // Whatever the umask (the backend's is 0077, which would shut the browser out).
            to.set_permissions(std::fs::Permissions::from_mode(0o644))?;
            upload.names.push(name.clone());
            io::copy(&mut File::open(source)?, &mut to)?;
            paths.push(self.path.join(&place).join(&name));
        }
        Ok((upload, paths))
    }
}

/// One call's folder of copies: removed, through the place, when dropped.
pub struct Upload {
    uploads: Arc<Uploads>,
    place: String,
    names: Vec<String>,
}

impl Drop for Upload {
    fn drop(&mut self) {
        if let Ok(folder) = held::hold_in(&self.uploads.dir, &self.place) {
            for name in &self.names {
                let _ = held::unlink_at(&folder, name, 0);
            }
        }
        let _ = held::unlink_at(&self.uploads.dir, &self.place, libc::AT_REMOVEDIR);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A browser that swaps the place for a link to elsewhere has the files put in the place all the
    /// same (the folder held open), and nothing written where the link points; they go when dropped.
    #[test]
    fn the_files_go_into_the_place_held_open_and_never_through_a_link() {
        let root = held::temp("uploads");
        let source = root.join("source");
        std::fs::write(&source, "hello").unwrap();
        let uploads = Uploads::make(&root).unwrap();
        let (moved, elsewhere) = (root.join("moved"), root.join("elsewhere"));
        std::fs::create_dir(&elsewhere).unwrap();
        std::fs::rename(root.join("uploads"), &moved).unwrap();
        std::os::unix::fs::symlink(&elsewhere, root.join("uploads")).unwrap();
        let (upload, paths) = uploads.put(&[("../a.txt".into(), source.clone()), ("a.txt".into(), source.clone())]).unwrap();
        let names: Vec<String> = paths.iter().map(|path| path.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["a.txt", "2-a.txt"], "names made safe, and each its own");
        let place = paths[0].parent().unwrap().file_name().unwrap().to_owned();
        let kept = moved.join(&place).join("a.txt");
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), "hello");
        assert_eq!(std::fs::metadata(&kept).unwrap().permissions().mode() & 0o777, 0o644, "the browser reads it");
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0, "nothing through the link");
        drop(upload);
        assert!(!moved.join(&place).exists(), "gone with its call");
        let _ = std::fs::remove_dir_all(root);
    }
}
