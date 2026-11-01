//! The image/text embedding model, seen from the backend: how long a vector
//! from it can be. Which model it is, is AI-Router's answer
//! (`SettingsStore::clip_model`). The vectors themselves
//! are made by the `clip` AI worker; asking it to encode a text query is
//! `services::clip`.

/// The longest vector taken from the AI worker (an image, a face, a text).
/// The models in use have 512 to 1024 dimensions; a reply with more than this
/// is not an embedding (SD-28).
pub const MAX_EMBEDDING_DIM: usize = 4096;

/// The model the tests' photo vectors are of (the one the router's picture
/// embedding says in the tests: `SettingsStore` starts with it).
#[cfg(test)]
pub const TEST_MODEL: &str = "google/siglip2-base-patch16-256";
