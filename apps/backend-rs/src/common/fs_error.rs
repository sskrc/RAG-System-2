//! What a change to the file tree fails with, as a type.
//!
//! The FUSE layer answers it with an errno and the API with a status. Both
//! used to read the message: FUSE took "already exists" in the text for
//! EEXIST, so rewording a message would have turned a taken name into EIO
//! (architecture-review-2026-10-10.md AR-8).

use crate::common::names::MAX_PATH_BYTES;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsError {
    /// The name is taken in that folder.
    AlreadyExists { name: String },
    /// The folders a move would make are longer than [`MAX_PATH_BYTES`].
    /// Nothing was changed.
    PathTooLong,
}

impl FsError {
    pub fn already_exists(name: &str) -> Self {
        Self::AlreadyExists { name: name.to_string() }
    }

    pub fn errno(&self) -> libc::c_int {
        match self {
            Self::AlreadyExists { .. } => libc::EEXIST,
            Self::PathTooLong => libc::ENAMETOOLONG,
        }
    }

    /// The errno for an error a store or a backend returned: an [`FsError`]'s
    /// own, an I/O error's OS code, and EIO for anything else.
    pub fn errno_of(error: &(dyn std::error::Error + 'static)) -> libc::c_int {
        if let Some(error) = error.downcast_ref::<FsError>() {
            return error.errno();
        }
        error
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::raw_os_error)
            .unwrap_or(libc::EIO)
    }
}

impl std::fmt::Display for FsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::AlreadyExists { name } => write!(f, "'{name}' already exists"),
            Self::PathTooLong => write!(f, "Path too long: more than {MAX_PATH_BYTES} bytes"),
        }
    }
}

impl std::error::Error for FsError {}

#[cfg(test)]
mod tests {
    use super::FsError;

    type BoxError = Box<dyn std::error::Error + Send + Sync>;

    #[test]
    fn the_errno_comes_from_the_type_not_the_words() {
        let taken: BoxError = FsError::already_exists("a.txt").into();
        assert_eq!(FsError::errno_of(&*taken), libc::EEXIST);
        let worded: BoxError = "'a.txt' already exists".into();
        assert_eq!(FsError::errno_of(&*worded), libc::EIO);
        let io: BoxError = std::io::Error::from_raw_os_error(libc::ENOSPC).into();
        assert_eq!(FsError::errno_of(&*io), libc::ENOSPC);
        let long: BoxError = FsError::PathTooLong.into();
        assert_eq!(FsError::errno_of(&*long), libc::ENAMETOOLONG);
    }
}
