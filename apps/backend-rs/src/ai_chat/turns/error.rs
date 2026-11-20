//! What can go wrong inside the turn engine's own stores, in words for a log.
//! A refusal a caller is told of is a code (`refusal::Refusal`).

#[derive(Debug)]
pub enum Error {
    Sqlite(rusqlite::Error),
    Io(std::io::Error),
    /// What was given is not usable.
    Invalid(String),
    /// What was named is not there.
    NotFound(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Sqlite(error) => write!(f, "sqlite error: {error}"),
            Error::Io(error) => write!(f, "io error: {error}"),
            Error::Invalid(message) => write!(f, "{message}"),
            Error::NotFound(what) => write!(f, "{what} was not found"),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Error::Sqlite(error)
    }
}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Error::Io(error)
    }
}

pub type Result<T> = std::result::Result<T, Error>;
