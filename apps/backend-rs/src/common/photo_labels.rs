//! The fixed vocabulary a photo is scored against, and the scoring itself.
//!
//! This is the cheap half of "what is in this picture": the image vector
//! already exists for search, the label vectors are computed once per process
//! from this table, and a label is then one dot product. No vision model runs,
//! so labels are available on installs that have no captioning model at all.
//!
//! The vocabulary is deliberately small and blunt. A zero-shot classifier is
//! reliable at "is this a document or a landscape" and unreliable at fine
//! distinctions, so the entries are the coarse buckets people actually filter
//! by when hunting for a photo.

pub struct PhotoLabel {
    /// Stable identifier stored in `photo_asset_labels.label_key` and sent to
    /// the API. Never translated, never renumbered.
    pub key: &'static str,
    /// Short words for the lexical index, so "レシート" finds the same photos
    /// through the text box as the label chip does. The UI takes its own
    /// wording from `photos.labels.<key>` and never shows these.
    pub ja: &'static str,
    pub en: &'static str,
    /// The prompt handed to the text encoder. A multilingual encoder gets the
    /// Japanese one because the UI and the captions are Japanese; an
    /// English-only encoder (the old CLIP default) gets the English one.
    pub prompt_ja: &'static str,
    pub prompt_en: &'static str,
}

macro_rules! label {
    ($key:expr, $ja:expr, $en:expr, $prompt_ja:expr, $prompt_en:expr) => {
        PhotoLabel {
            key: $key,
            ja: $ja,
            en: $en,
            prompt_ja: $prompt_ja,
            prompt_en: $prompt_en,
        }
    };
}

pub const LABELS: &[PhotoLabel] = &[
    label!("screenshot", "スクリーンショット", "screenshot", "スクリーンショット", "a screenshot of a screen"),
    label!("document", "書類", "document", "書類やプリントの写真", "a photo of a document"),
    label!("receipt", "レシート 領収書", "receipt", "レシートの写真", "a photo of a receipt"),
    label!("business_card", "名刺", "business card", "名刺の写真", "a photo of a business card"),
    label!("handwriting", "手書き メモ", "handwriting", "手書きのメモの写真", "a photo of handwritten notes"),
    label!("whiteboard", "ホワイトボード", "whiteboard", "ホワイトボードの写真", "a photo of a whiteboard"),
    label!("slide", "スライド 資料", "slide", "スライドや発表資料の写真", "a photo of a presentation slide"),
    label!("chart", "図 グラフ", "chart", "図やグラフの画像", "a chart or diagram"),
    label!("map", "地図", "map", "地図の画像", "a map"),
    label!("food", "料理 食べ物", "food", "料理の写真", "a photo of food"),
    label!("drink", "飲み物", "drink", "飲み物の写真", "a photo of a drink"),
    label!("cake", "ケーキ お菓子", "cake", "ケーキやお菓子の写真", "a photo of cake or sweets"),
    label!("dog", "犬", "dog", "犬の写真", "a photo of a dog"),
    label!("cat", "猫", "cat", "猫の写真", "a photo of a cat"),
    label!("animal", "動物", "animal", "動物の写真", "a photo of an animal"),
    label!("flower", "花", "flower", "花の写真", "a photo of flowers"),
    label!("plant", "植物 庭", "plant", "植物や庭の写真", "a photo of plants or a garden"),
    label!("landscape", "風景", "landscape", "風景の写真", "a landscape photo"),
    label!("mountain", "山", "mountain", "山の風景の写真", "a photo of mountains"),
    label!("sea", "海", "sea", "海の写真", "a photo of the sea"),
    label!("river_lake", "川 湖", "river lake", "川や湖の写真", "a photo of a river or lake"),
    label!("sky", "空 雲", "sky", "空や雲の写真", "a photo of the sky"),
    label!("snow", "雪", "snow", "雪景色の写真", "a photo of snow"),
    label!("night_view", "夜景", "night view", "夜景の写真", "a night view of a city"),
    label!("fireworks", "花火", "fireworks", "花火の写真", "a photo of fireworks"),
    label!("sunset", "夕焼け 夕日", "sunset", "夕焼けの写真", "a photo of a sunset"),
    label!("building", "建物", "building", "建物の写真", "a photo of a building"),
    label!("interior", "室内 部屋", "interior", "室内の写真", "a photo of a room interior"),
    label!("street", "街並み 通り", "street", "街並みの写真", "a photo of a street"),
    label!("shrine_temple", "神社 寺", "shrine temple", "神社や寺の写真", "a photo of a shrine or temple"),
    label!("vehicle", "車 バイク", "car", "車やバイクの写真", "a photo of a car or motorcycle"),
    label!("train", "電車 列車", "train", "電車の写真", "a photo of a train"),
    label!("aircraft", "飛行機", "airplane", "飛行機の写真", "a photo of an airplane"),
    label!("portrait", "ポートレート 人物", "portrait", "人物のポートレート写真", "a portrait photo of a person"),
    label!("group_photo", "集合写真", "group photo", "集合写真", "a group photo of several people"),
    label!("selfie", "自撮り", "selfie", "自撮り写真", "a selfie"),
    label!("child", "子ども", "child", "子どもの写真", "a photo of a child"),
    label!("baby", "赤ちゃん", "baby", "赤ちゃんの写真", "a photo of a baby"),
    label!("sports", "スポーツ", "sports", "スポーツをしている写真", "a photo of people playing sports"),
    label!("stage_event", "ステージ イベント", "event", "ステージやイベントの写真", "a photo of a concert or stage event"),
    label!("product", "商品 物", "product", "商品や物を写した写真", "a product photo of an object"),
    label!("book", "本 ノート", "book", "本やノートの写真", "a photo of a book or notebook"),
];

/// The short words for one label key, for the lexical index.
pub fn label_terms(key: &str) -> Option<&'static str> {
    LABELS.iter().find(|label| label.key == key).map(|label| label.ja)
}

/// The prompts to encode, in the same order as [`LABELS`].
pub fn prompts(multilingual: bool) -> Vec<String> {
    LABELS
        .iter()
        .map(|label| {
            if multilingual {
                label.prompt_ja.to_string()
            } else {
                label.prompt_en.to_string()
            }
        })
        .collect()
}

/// Whether this model id understands Japanese prompts.
///
/// The English-only CLIP that shipped as the first default would score a
/// Japanese prompt as noise, so the prompt language follows the model rather
/// than the UI. A model not on this list is assumed multilingual, because
/// every candidate we would deliberately configure after the first default
/// is — the conservative direction here is the one that keeps Japanese.
pub fn model_is_multilingual(model_id: &str) -> bool {
    let model = model_id.to_ascii_lowercase();
    !(model.starts_with("openai/clip-") || model.contains("clip-vit-"))
}

/// Softmax over the cosine similarities, keeping the best `top_n` labels that
/// clear `min_prob`.
///
/// The vectors are already L2-normalised by the encoder, so the dot product
/// *is* the cosine. `logit_scale` is the model's own temperature (100 for the
/// CLIP family); without it the similarities sit in a narrow band and the
/// softmax is nearly uniform.
pub fn score_labels(
    image: &[f32],
    label_vectors: &[Vec<f32>],
    logit_scale: f32,
    min_prob: f32,
    top_n: usize,
) -> Vec<(&'static str, f32)> {
    if image.is_empty() || label_vectors.len() != LABELS.len() {
        return Vec::new();
    }
    let mut logits = Vec::with_capacity(label_vectors.len());
    for vector in label_vectors {
        if vector.len() != image.len() {
            return Vec::new();
        }
        let dot: f32 = image.iter().zip(vector).map(|(a, b)| a * b).sum();
        logits.push(dot * logit_scale);
    }
    let max = logits.iter().copied().fold(f32::MIN, f32::max);
    let exponentials: Vec<f32> = logits.iter().map(|value| (value - max).exp()).collect();
    let total: f32 = exponentials.iter().sum();
    if total <= 0.0 || !total.is_finite() {
        return Vec::new();
    }
    let mut scored: Vec<(&'static str, f32)> = LABELS
        .iter()
        .zip(&exponentials)
        .map(|(label, value)| (label.key, value / total))
        .collect();
    scored.sort_by(|left, right| {
        right
            .1
            .partial_cmp(&left.1)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored.truncate(top_n);
    scored.retain(|(_, probability)| *probability >= min_prob);
    scored
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(values: &[f32]) -> Vec<f32> {
        let norm: f32 = values.iter().map(|value| value * value).sum::<f32>().sqrt();
        values.iter().map(|value| value / norm).collect()
    }

    #[test]
    fn label_keys_are_unique() {
        let mut keys: Vec<&str> = LABELS.iter().map(|label| label.key).collect();
        let total = keys.len();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), total);
    }

    #[test]
    fn every_label_has_both_prompts() {
        for label in LABELS {
            assert!(!label.prompt_ja.is_empty(), "{}", label.key);
            assert!(!label.prompt_en.is_empty(), "{}", label.key);
            assert!(!label.ja.is_empty(), "{}", label.key);
            assert!(!label.en.is_empty(), "{}", label.key);
        }
        assert_eq!(prompts(true).len(), LABELS.len());
        assert_eq!(prompts(false).len(), LABELS.len());
    }

    #[test]
    fn the_english_only_default_does_not_get_japanese_prompts() {
        assert!(!model_is_multilingual("openai/clip-vit-base-patch32"));
        assert!(model_is_multilingual("google/siglip2-base-patch16-256"));
        assert!(model_is_multilingual("line-corporation/clip-japanese-base"));
    }

    #[test]
    fn the_closest_label_wins_and_the_rest_fall_below_the_threshold() {
        let dimensions = LABELS.len();
        let mut vectors = Vec::new();
        for index in 0..dimensions {
            let mut axis = vec![0.0_f32; dimensions];
            axis[index] = 1.0;
            vectors.push(axis);
        }
        let mut image = vec![0.01_f32; dimensions];
        image[3] = 1.0;
        let image = unit(&image);
        let scored = score_labels(&image, &vectors, 100.0, 0.15, 3);
        assert_eq!(scored.len(), 1, "{scored:?}");
        assert_eq!(scored[0].0, LABELS[3].key);
        assert!(scored[0].1 > 0.9, "{scored:?}");
    }

    #[test]
    fn a_dimension_mismatch_scores_nothing_instead_of_guessing() {
        let vectors: Vec<Vec<f32>> = LABELS.iter().map(|_| vec![1.0_f32, 0.0]).collect();
        assert!(score_labels(&[1.0, 0.0, 0.0], &vectors, 100.0, 0.15, 3).is_empty());
        assert!(score_labels(&[], &vectors, 100.0, 0.15, 3).is_empty());
    }

    #[test]
    fn a_flat_distribution_produces_no_labels() {
        let dimensions = LABELS.len();
        let vectors: Vec<Vec<f32>> = (0..dimensions)
            .map(|_| unit(&vec![1.0_f32; dimensions]))
            .collect();
        let image = unit(&vec![1.0_f32; dimensions]);
        assert!(score_labels(&image, &vectors, 100.0, 0.15, 3).is_empty());
    }
}
