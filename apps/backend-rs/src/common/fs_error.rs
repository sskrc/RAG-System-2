//! What a change to the file tree fails with, as a type.
//!
//! The FUSE layer answers it with an errno and the API with a status. Both
//! used to read the message: FUSE took "already exists" in the text for
//! EEXIST, so rewording a message would have turned a taken name into EIO
//! (architecture-review-foundation-2026-10-17.md AR-8).

use crate::common::names::MAX_PATH_BYTES;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsError {
    /// The name is taken in that folder.
    AlreadyExists { name: String },
    /// The folders a move would make are longer than [`MAX_PATH_BYTES`].
    /// Nothing was changed.
    PathTooLong,
    /// Not there, or there but not visible to the actor: the two get the same
    /// answer, so the answer does not tell what exists
    /// (security-review-fixes-2026-10-06.md SR-54).
    NotFound,
    /// Visible, but the actor may not do this; the text says what is missing.
    Denied(String),
    /// What only the owner may do, as the sticky bit keeps it (EPERM where
    /// [`Self::Denied`] is EACCES); the text says why.
    NotPermitted(String),
    NotADirectory,
    IsADirectory,
    /// A folder that still has entries.
    NotEmpty,
    /// A name a file may not have; the text says why.
    InvalidName(String),
    /// The name now points at something other than what was authorized, so
    /// nothing was done (SE-19).
    Changed,
    /// A folder would go into itself or a folder below it.
    IntoItself,
    /// The two folders are on different storage, and a name cannot move
    /// between them.
    CrossDevice,
    /// The disk would be left below its floor (or is full).
    NoSpace,
    /// A mount's root: it stays where the settings put it, and goes when
    /// they no longer name it.
    Busy,
    /// The mount's source takes this only through FileOps: a file of a
    /// Google Drive mount is written whole, not in place through the mount.
    ReadOnly,
    /// The mount's source did not answer, or refused the credentials (a
    /// Google Drive that cannot be reached); the text is for the log.
    Unavailable(String),
    /// The store or the disk failed; the text is for the log.
    Io(String),
}

impl FsError {
    pub fn already_exists(name: &str) -> Self {
        Self::AlreadyExists { name: name.to_string() }
    }

    pub fn io(error: impl std::fmt::Display) -> Self {
        Self::Io(error.to_string())
    }

    pub fn errno(&self) -> libc::c_int {
        match self {
            Self::AlreadyExists { .. } => libc::EEXIST,
            Self::PathTooLong => libc::ENAMETOOLONG,
            Self::NotFound => libc::ENOENT,
            Self::Denied(_) => libc::EACCES,
            Self::NotPermitted(_) => libc::EPERM,
            Self::NotADirectory => libc::ENOTDIR,
            Self::IsADirectory => libc::EISDIR,
            Self::NotEmpty => libc::ENOTEMPTY,
            Self::InvalidName(_) => libc::EINVAL,
            // As if the change had come before the name moved.
            Self::Changed => libc::ENOENT,
            Self::IntoItself => libc::EINVAL,
            Self::CrossDevice => libc::EXDEV,
            Self::NoSpace => libc::ENOSPC,
            Self::Busy => libc::EBUSY,
            Self::ReadOnly => libc::EROFS,
            Self::Unavailable(_) => libc::EIO,
            Self::Io(_) => libc::EIO,
        }
    }

    /// The error of a call to the host's file system, typed by its kind.
    /// A name in use is [`FsError::AlreadyExists`] with `name`.
    pub fn from_host(error: std::io::Error, name: &str) -> Self {
        use std::io::ErrorKind;
        match error.raw_os_error() {
            Some(libc::ENOTEMPTY) => return Self::NotEmpty,
            Some(libc::EISDIR) => return Self::IsADirectory,
            Some(libc::ENOTDIR) => return Self::NotADirectory,
            Some(libc::EXDEV) => return Self::CrossDevice,
            Some(libc::ENOSPC) => return Self::NoSpace,
            Some(libc::ELOOP) => return Self::Denied("A symbolic link is not followed".to_string()),
            Some(libc::ENXIO) => return Self::Denied("Not a regular file".to_string()),
            _ => {}
        }
        match error.kind() {
            ErrorKind::NotFound => Self::NotFound,
            ErrorKind::AlreadyExists => Self::already_exists(name),
            ErrorKind::StorageFull => Self::NoSpace,
            ErrorKind::PermissionDenied => Self::Denied(error.to_string()),
            _ => Self::Io(error.to_string()),
        }
    }

    /// The errno for an error a store or a backend returned: an [`FsError`]'s
    /// own, an I/O error's OS code, and EIO for anything else.
    #[cfg(test)]
    pub fn errno_of(error: &(dyn std::error::Error + 'static)) -> libc::c_int {
        if let Some(error) = error.downcast_ref::<FsError>() {
            return error.errno();
        }
        error
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::raw_os_error)
            .unwrap_or(libc::EIO)
    }

    /// The error a store returned, typed: its own [`FsError`] when it is one,
    /// [`FsError::NoSpace`] for the disk's floor, [`FsError::Io`] otherwise.
    pub fn from_store(error: Box<dyn std::error::Error + Send + Sync>) -> Self {
        if crate::common::disk_floor::is_storage_full(&*error) {
            return Self::NoSpace;
        }
        match error.downcast::<FsError>() {
            Ok(typed) => *typed,
            Err(other) => Self::Io(other.to_string()),
        }
    }
}

impl std::fmt::Display for FsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::AlreadyExists { name } => write!(f, "'{name}' already exists"),
            Self::PathTooLong => write!(f, "Path too long: more than {MAX_PATH_BYTES} bytes"),
            Self::NotFound => write!(f, "Not found"),
            Self::Denied(why) | Self::NotPermitted(why) => write!(f, "{why}"),
            Self::NotADirectory => write!(f, "Not a directory"),
            Self::IsADirectory => write!(f, "Is a directory"),
            Self::NotEmpty => write!(f, "The folder is not empty"),
            Self::InvalidName(why) => write!(f, "{why}"),
            Self::Changed => write!(f, "The name now refers to something else; nothing was changed"),
            Self::IntoItself => write!(f, "A folder cannot go into itself"),
            Self::CrossDevice => write!(f, "Moving between storage backends is not supported"),
            Self::NoSpace => write!(f, "Not enough free disk space"),
            Self::Busy => write!(f, "A mount's root stays where the settings put it"),
            Self::ReadOnly => write!(f, "This mount's files are written through the web, not in place"),
            Self::Unavailable(why) => write!(f, "The mount's storage did not answer: {why}"),
            Self::Io(error) => write!(f, "{error}"),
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

    #[test]
    fn a_store_error_comes_back_typed() {
        let taken: BoxError = FsError::already_exists("a").into();
        assert_eq!(FsError::from_store(taken), FsError::already_exists("a"));
        let other: BoxError = "disk on fire".into();
        assert_eq!(FsError::from_store(other), FsError::Io("disk on fire".to_string()));
    }
}
