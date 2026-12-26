//! Documents the chat's spreadsheet tools open on the office server that are
//! no file of the user's tree: a file of a conversation (`chat:<id>`), read as
//! it is, or a working copy of one that an edit types into
//! (sheet-tools-chat-files-2026-12-11.md).
//!
//! A file of a conversation is never written (its id is its version), so the
//! office server is given a document of its own for it, under a WOPI id of its
//! own (`ai_<uuid>`). A read opens the file itself, read only. An edit opens a
//! copy in the staging area, which the office server's PutFile replaces; what
//! it holds after the save becomes a new file of the conversation, and the
//! copy goes when the edit lets it go.
//!
//! Only the server opens these: the id is made here, and the WOPI token for it
//! is one the server signs for its own view (`wopi::OfficeViews`). A document
//! is there while the tool holds it ([`OwnDocumentHandle`]).

use crate::fsops::staging::{Cap, ReceiveError, Staged};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

/// The WOPI ids of these documents: `ai_<uuid>`.
pub const OWN_DOCUMENT_PREFIX: &str = "ai_";

/// Where a document's bytes are.
enum Bytes {
    /// A file the office server only reads.
    Read(PathBuf),
    /// A copy of the document's own, which a save replaces.
    Work(Staged),
}

/// One document of the chat's.
pub struct OwnDocument {
    /// The user the view is opened for: the only one the WOPI token may name.
    pub owner: u32,
    /// The name the office server shows and reads the format from.
    pub name: String,
    bytes: parking_lot::Mutex<Bytes>,
    /// How many saves have landed.
    saves: AtomicU64,
}

impl OwnDocument {
    /// Whether the office server may save into it.
    pub fn writable(&self) -> bool {
        matches!(&*self.bytes.lock(), Bytes::Work(_))
    }

    /// Where its bytes are now.
    pub fn path(&self) -> PathBuf {
        match &*self.bytes.lock() {
            Bytes::Read(path) => path.clone(),
            Bytes::Work(staged) => staged.path().to_path_buf(),
        }
    }

    /// How many saves have landed: the document's version.
    pub fn saves(&self) -> u64 {
        self.saves.load(Ordering::SeqCst)
    }

    /// A save: `staged` becomes the document's bytes, and the copy it held
    /// goes. A document that is only read takes none (`Err` gives it back).
    pub fn replace(&self, staged: Staged) -> Result<(), Staged> {
        let mut bytes = self.bytes.lock();
        if !matches!(&*bytes, Bytes::Work(_)) {
            return Err(staged);
        }
        *bytes = Bytes::Work(staged);
        self.saves.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
}

/// The documents open now, by id.
#[derive(Default, Clone)]
pub struct OwnDocuments(Arc<parking_lot::Mutex<HashMap<String, Arc<OwnDocument>>>>);

impl OwnDocuments {
    /// The file at `path` opened as it is, read only.
    pub fn reading(&self, owner: u32, name: &str, path: &Path) -> OwnDocumentHandle {
        self.put(OwnDocument { owner, name: name.to_string(), bytes: parking_lot::Mutex::new(Bytes::Read(path.to_path_buf())), saves: AtomicU64::new(0) })
    }

    /// A copy of the file at `source` to edit, in the staging area (under the
    /// disk's floor, as every copy of a user's bytes is).
    pub async fn working_copy(&self, owner: u32, name: &str, source: &Path) -> Result<OwnDocumentHandle, ReceiveError> {
        let file = tokio::fs::File::open(source).await.map_err(|error| ReceiveError::Io(error.to_string()))?;
        let staged = Staged::receive(crate::services::zip::file_chunks(file, None), Cap::default()).await?;
        Ok(self.put(OwnDocument { owner, name: name.to_string(), bytes: parking_lot::Mutex::new(Bytes::Work(staged)), saves: AtomicU64::new(0) }))
    }

    fn put(&self, document: OwnDocument) -> OwnDocumentHandle {
        let id = format!("{OWN_DOCUMENT_PREFIX}{}", uuid::Uuid::new_v4().simple());
        let document = Arc::new(document);
        self.0.lock().insert(id.clone(), document.clone());
        OwnDocumentHandle { id, document, documents: self.clone() }
    }

    /// The document `id`, while it is open.
    pub fn get(&self, id: &str) -> Option<Arc<OwnDocument>> {
        self.0.lock().get(id).cloned()
    }
}

/// A document held open by a tool. Dropped, the document is no longer there:
/// the office server's later calls for it are refused, and a working copy is
/// removed with the last hold of it.
pub struct OwnDocumentHandle {
    pub id: String,
    pub document: Arc<OwnDocument>,
    documents: OwnDocuments,
}

impl Drop for OwnDocumentHandle {
    fn drop(&mut self) {
        self.documents.0.lock().remove(&self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_read_is_never_written_and_a_working_copy_takes_each_save() {
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let dir = std::env::temp_dir().join(format!("office-documents-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("売上.xlsx");
        std::fs::write(&source, b"before").unwrap();
        let documents = OwnDocuments::default();

        let read = documents.reading(1000, "売上.xlsx", &source);
        assert!(read.id.starts_with(OWN_DOCUMENT_PREFIX));
        assert!(!read.document.writable());
        let save = Staged::receive(futures::stream::iter([Ok::<_, std::io::Error>(bytes::Bytes::from_static(b"after"))]), Cap::default()).await.unwrap();
        assert!(read.document.replace(save).is_err(), "a read takes no save");

        let work = documents.working_copy(1000, "売上.xlsx", &source).await.unwrap();
        assert!(work.document.writable());
        assert_ne!(work.document.path(), source, "a copy, not the file");
        assert_eq!(std::fs::read(work.document.path()).unwrap(), b"before");
        let save = Staged::receive(futures::stream::iter([Ok::<_, std::io::Error>(bytes::Bytes::from_static(b"after"))]), Cap::default()).await.unwrap();
        assert!(work.document.replace(save).is_ok());
        assert_eq!(work.document.saves(), 1);
        assert_eq!(std::fs::read(work.document.path()).unwrap(), b"after");
        assert_eq!(std::fs::read(&source).unwrap(), b"before", "the conversation's file is untouched");

        let id = work.id.clone();
        assert!(documents.get(&id).is_some());
        drop(work);
        assert!(documents.get(&id).is_none(), "let go, it is gone");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
