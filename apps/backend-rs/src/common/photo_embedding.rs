//! The image/text embedding model, seen from the backend: which model is
//! configured, and how long a vector from it can be. The vectors themselves
//! are made by the `clip` AI worker; asking it to encode a text query is
//! `services::clip`.

use crate::common::env::env_string;

/// The longest vector taken from the AI worker (an image, a face, a text).
/// The models in use have 512 to 1024 dimensions; a reply with more than this
/// is not an embedding (SD-28).
pub const MAX_EMBEDDING_DIM: usize = 4096;

/// The model id every photo vector in the collection was produced with.
///
/// Read from the environment rather than the config store because the AI
/// worker reads the same variable from its own environment and the two must
/// agree; an AI-only node never sees the backend's config store at all.
pub fn model_id() -> String {
    env_string("PHOTO_IMAGE_EMBEDDING_MODEL", "google/siglip2-base-patch16-256")
}
