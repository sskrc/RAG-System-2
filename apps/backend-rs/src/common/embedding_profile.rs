//! What a cosine between two vectors means, per model, and the one cosine
//! (architecture-review-embedding-profile-2026-10-18.md).
//!
//! A score is only a number on its model's scale: SigLIP 2 puts a text query
//! and its photo at 0.1, bge-m3 puts a sentence and its paraphrase at 0.6,
//! and ArcFace puts two photos of one person at 0.5. Every cut made on a
//! cosine is therefore the model's, and lives in its row here: the photo
//! search, a video's frames in the chat, the same picture twice, one person's
//! faces, the RAG floor. A model is changed by a setting; its row comes with
//! it, so no cut stays behind on the old model's scale.
//!
//! A model with no row is read with the first row of its kind (the default
//! model's), and the backend says so when it starts
//! ([`warn_about_unprofiled_models`]). The photo search's and the RAG's cuts
//! can also be set by hand (`PHOTO_SEARCH_*`, `RAG_SEARCH_MIN_DENSE_SCORE`),
//! which is how a new model's values are found before it gets a row.

use crate::common::env::env_optional_f64;

/// The cosine of `a` and `b`, summed in f64; `None` when they cannot be
/// compared: different lengths, empty, or one of them zero.
pub fn cosine<T: Copy + Into<f64>>(a: &[T], b: &[T]) -> Option<f64> {
    if a.is_empty() || a.len() != b.len() {
        return None;
    }
    let (mut dot, mut norm_a, mut norm_b) = (0.0f64, 0.0f64, 0.0f64);
    for (&x, &y) in a.iter().zip(b) {
        let (x, y): (f64, f64) = (x.into(), y.into());
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }
    if norm_a <= f64::EPSILON || norm_b <= f64::EPSILON {
        return None;
    }
    Some(dot / (norm_a.sqrt() * norm_b.sqrt()))
}

/// How an image model's cosines are read.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageProfile {
    /// The photo search keeps a photo whose cosine with the query reaches
    /// `search_floor` and `search_median_ratio` times the query's own median
    /// (`search::photos`): the absolute score does not separate a query with
    /// answers from one without, the shape of its distribution does.
    pub search_floor: f64,
    pub search_median_ratio: f64,
    /// The chat keeps a frame of one video that reaches `frame_floor` and
    /// `frame_median_ratio` times the video's median, or `frame_clear`
    /// whatever the median (`ai_chat::media`): a video's frames resemble each
    /// other, so the photo search's ratio is too loose inside one.
    pub frame_floor: f64,
    pub frame_median_ratio: f64,
    pub frame_clear: f64,
    /// Two photos are the same picture from this cosine of their image
    /// vectors (the similar groups confirm a perceptual hash with it).
    pub same_picture: f64,
}

/// How a text model's cosines are read.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextProfile {
    /// The photo search keeps a photo whose caption or OCR text reaches this
    /// cosine with the query. Absolute: this space keeps its scale from query
    /// to query, but its distribution is flat either way.
    pub photo_text_floor: f64,
    /// The RAG search drops a hit only the vector found below this (0 is
    /// off); a hit that shares words with the query is kept whatever it
    /// scores.
    pub rag_dense_floor: f64,
    /// Two rewrites of a query are one query from this cosine: a rewrite
    /// that only changes punctuation scores well above it, a path's tail
    /// ("report.pdf") against the whole path does not.
    pub same_query: f64,
}

/// How a face model's cosines are read.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaceProfile {
    /// A new face joins the cluster whose exemplar it reaches this cosine
    /// with (and is the most similar to).
    pub same_person: f64,
    /// A face of a photo analysed again is the face a person corrected
    /// before from this cosine (above `same_person`: the same face, not only
    /// the same person).
    pub same_face: f64,
}

/// A model's row: `model` is a part of its id, in lowercase, so the
/// quantisations and the paths of one model share it.
struct Row<P: 'static> {
    model: &'static str,
    profile: P,
}

/// Measured on dev: the photo search 2026-09-21
/// (photo-search-cut-and-feature-removal-2026-09-21.md), the frames of a
/// 13-minute video 2026-09-25 (chat-media-input-2026-09-25.md).
const IMAGE: &[Row<ImageProfile>] = &[Row {
    model: "siglip2-base-patch16-256",
    profile: ImageProfile {
        search_floor: 0.06,
        search_median_ratio: 1.5,
        frame_floor: 0.06,
        frame_median_ratio: 2.0,
        frame_clear: 0.12,
        same_picture: 0.96,
    },
}];

/// Measured on dev: the photo text cut 2026-09-21, the RAG floor 2026-10-13
/// (rag-dense-floor-2026-10-13.md).
const TEXT: &[Row<TextProfile>] = &[Row {
    model: "bge-m3",
    profile: TextProfile {
        photo_text_floor: 0.52,
        rag_dense_floor: 0.50,
        same_query: 0.97,
    },
}];

const FACE: &[Row<FaceProfile>] = &[Row {
    model: "insightface/buffalo_l",
    profile: FaceProfile {
        same_person: 0.55,
        same_face: 0.6,
    },
}];

fn row_of<P: Copy>(rows: &'static [Row<P>], model: &str) -> Option<P> {
    let model = model.to_lowercase();
    rows.iter().find(|row| model.contains(row.model)).map(|row| row.profile)
}

/// The profile of image model `model`; the default model's when it has no row.
pub fn image(model: &str) -> ImageProfile {
    row_of(IMAGE, model).unwrap_or(IMAGE[0].profile)
}

/// The profile of text model `model`; the default model's when it has no row.
pub fn text(model: &str) -> TextProfile {
    row_of(TEXT, model).unwrap_or(TEXT[0].profile)
}

/// The profile of face model `model` (as the face rows record it); the
/// default model's when it has no row or none was recorded.
pub fn face(model: Option<&str>) -> FaceProfile {
    model.and_then(|model| row_of(FACE, model)).unwrap_or(FACE[0].profile)
}

/// The configured image model's profile (`PHOTO_IMAGE_EMBEDDING_MODEL`), with
/// the photo search's cuts set by hand when they are.
pub fn configured_image() -> ImageProfile {
    let mut profile = image(&crate::common::photo_embedding::model_id());
    if let Some(floor) = env_optional_f64("PHOTO_SEARCH_CLIP_MIN_SCORE") {
        profile.search_floor = floor;
    }
    if let Some(ratio) = env_optional_f64("PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO") {
        profile.search_median_ratio = ratio;
    }
    profile
}

/// The profile of the text model whose vectors the index holds (the one
/// AI-Router's embedding answered with, `services::index_router`), with the
/// photo search's and the RAG's cuts set by hand when they are.
pub fn configured_text(model: &str) -> TextProfile {
    let mut profile = text(model);
    if let Some(floor) = env_optional_f64("PHOTO_SEARCH_TEXT_MIN_SCORE") {
        profile.photo_text_floor = floor;
    }
    if let Some(floor) = env_optional_f64("RAG_SEARCH_MIN_DENSE_SCORE") {
        profile.rag_dense_floor = floor;
    }
    profile
}

/// Say, once at start, whether the configured image model has no row and is
/// read on the default model's scale. The text model is AI-Router's to name:
/// it is not known until the router answers, so [`warn_if_text_model_unprofiled`]
/// says it then.
pub fn warn_about_unprofiled_models() {
    let image_model = crate::common::photo_embedding::model_id();
    if row_of(IMAGE, &image_model).is_none() {
        tracing::warn!(
            model = image_model,
            "the image model has no embedding profile; its cosines are cut on the default model's scale"
        );
    }
}

/// Say that the text model AI-Router's embedding answers with has no row and
/// is read on the default model's scale.
pub fn warn_if_text_model_unprofiled(model: &str) {
    if row_of(TEXT, model).is_none() {
        tracing::warn!(model, "the text model has no embedding profile; its cosines are cut on the default model's scale");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cosine_compares_only_what_can_be_compared() {
        assert_eq!(cosine::<f32>(&[], &[]), None);
        assert_eq!(cosine(&[1.0f32, 0.0], &[1.0, 0.0, 0.0]), None, "different lengths");
        assert_eq!(cosine(&[0.0f32, 0.0], &[1.0, 0.0]), None, "a zero vector");
        assert!((cosine(&[1.0f64, 0.0], &[1.0, 1.0]).unwrap() - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-12);
        assert!((cosine(&[3.0f32, 4.0], &[6.0, 8.0]).unwrap() - 1.0).abs() < 1e-12);
    }

    /// The cosine is written once: three copies (the chat's frames, the
    /// similar groups and faces, the RAG's variants) differed on what a zero
    /// vector scored.
    #[test]
    fn the_cosine_is_written_once() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            if rel.ends_with("common/embedding_profile.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                if line.contains("fn cosine") || line.contains(".sqrt() * ") {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "use common::embedding_profile::cosine:\n{}", found.join("\n"));
    }

    /// A row is found by a part of the id, whatever the case, the path or the
    /// quantisation; a model with none is read on the default's scale.
    #[test]
    fn a_model_finds_its_row_by_a_part_of_its_id() {
        assert_eq!(text("ggml-org/bge-m3-Q8_0-GGUF:Q8_0"), TEXT[0].profile);
        assert_eq!(text("/opt/models/BGE-M3-f16.gguf"), TEXT[0].profile);
        assert!(row_of(TEXT, "nomic-embed-text").is_none());
        assert_eq!(text("nomic-embed-text"), TEXT[0].profile, "the default's");
        assert!(row_of(IMAGE, "google/siglip2-base-patch16-256").is_some());
        assert!(row_of(IMAGE, "openai/clip-vit-base-patch32").is_none());
        assert_eq!(face(Some("insightface/buffalo_l")).same_person, 0.55);
        assert_eq!(face(None), FACE[0].profile);
    }

    /// Every row's values are cosines, and the ones that order do: a frame
    /// is kept by its floor before it is by the clear score, the same face
    /// is more than the same person.
    #[test]
    fn every_row_is_on_a_cosine_scale() {
        let unit = |value: f64| (0.0..=1.0).contains(&value);
        for row in IMAGE {
            let p = row.profile;
            assert!([p.search_floor, p.frame_floor, p.frame_clear, p.same_picture].into_iter().all(unit), "{}", row.model);
            assert!(p.frame_floor <= p.frame_clear && p.search_median_ratio >= 1.0 && p.frame_median_ratio >= 1.0);
        }
        for row in TEXT {
            let p = row.profile;
            assert!([p.photo_text_floor, p.rag_dense_floor, p.same_query].into_iter().all(unit), "{}", row.model);
        }
        for row in FACE {
            let p = row.profile;
            assert!(unit(p.same_person) && unit(p.same_face) && p.same_person < p.same_face, "{}", row.model);
        }
    }
}
