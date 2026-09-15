use serde::Serialize;

pub const IMAGE_UPSCALE_INPUT_EXTENSIONS: &[&str] = &[
    "avif", "bmp", "heic", "heif", "jfif", "jpeg", "jpg", "png", "tif", "tiff", "webp",
];

pub const IMAGE_UPSCALE_OUTPUT_FORMAT: &str = "png";

#[derive(Debug, Clone, Copy, Serialize)]
pub struct ImageUpscaleModelSpec {
    pub id: &'static str,
    pub scale: u32,
    pub label: &'static str,
    pub description: &'static str,
    pub native_model_name: &'static str,
}

pub const IMAGE_UPSCALE_MODELS: &[ImageUpscaleModelSpec] = &[
    ImageUpscaleModelSpec {
        id: "caidas/swin2SR-lightweight-x2-64",
        scale: 2,
        label: "Lightweight x2",
        description: "Fast and low-memory 2x super-resolution for everyday images.",
        native_model_name: "realesr-animevideov3",
    },
    ImageUpscaleModelSpec {
        id: "caidas/swin2SR-classical-sr-x2-64",
        scale: 2,
        label: "Classical x2",
        description: "Balanced 2x super-resolution for general still images.",
        native_model_name: "realesrgan-x4plus",
    },
    ImageUpscaleModelSpec {
        id: "caidas/swin2SR-classical-sr-x4-64",
        scale: 4,
        label: "Classical x4",
        description: "Balanced 4x super-resolution for general still images.",
        native_model_name: "realesrgan-x4plus",
    },
    ImageUpscaleModelSpec {
        id: "caidas/swin2SR-compressed-sr-x4-48",
        scale: 4,
        label: "Compressed x4",
        description: "Sharper 4x upscaling for compressed sources.",
        native_model_name: "realesrgan-x4plus",
    },
    ImageUpscaleModelSpec {
        id: "caidas/swin2SR-realworld-sr-x4-64-bsrgan-psnr",
        scale: 4,
        label: "Realworld x4",
        description: "Robust 4x enhancement for mixed real-world photos.",
        native_model_name: "realesrgan-x4plus",
    },
    ImageUpscaleModelSpec {
        id: "xinntao/RealESRGAN_x4plus_anime_6B",
        scale: 4,
        label: "Anime x4",
        description: "Anime-focused 4x super-resolution.",
        native_model_name: "realesrgan-x4plus-anime",
    },
];

pub fn is_image_upscale_supported_extension(ext: &str) -> bool {
    let normalized = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    IMAGE_UPSCALE_INPUT_EXTENSIONS.contains(&normalized.as_str())
}

pub fn image_upscale_model_spec(model_id: &str) -> Option<&'static ImageUpscaleModelSpec> {
    let normalized = model_id.trim();
    if normalized.is_empty() {
        return None;
    }
    IMAGE_UPSCALE_MODELS
        .iter()
        .find(|spec| spec.id == normalized)
}

pub fn image_upscale_model_scale(model_id: &str) -> Option<u32> {
    image_upscale_model_spec(model_id).map(|spec| spec.scale)
}

pub fn image_upscale_native_model_name(model_id: &str) -> Option<&'static str> {
    image_upscale_model_spec(model_id).map(|spec| spec.native_model_name)
}

pub fn default_image_upscale_model_id() -> &'static str {
    if let Some(value) = crate::common::env::env_optional_string("AI_IMAGE_UPSCALE_MODEL_ID") {
        if let Some(spec) = image_upscale_model_spec(&value) {
            return spec.id;
        }
    }

    IMAGE_UPSCALE_MODELS
        .first()
        .map(|spec| spec.id)
        .unwrap_or("caidas/swin2SR-lightweight-x2-64")
}

pub fn supported_image_upscale_model_ids() -> Vec<&'static str> {
    IMAGE_UPSCALE_MODELS.iter().map(|spec| spec.id).collect()
}

pub fn image_upscale_model_catalog() -> String {
    IMAGE_UPSCALE_MODELS
        .iter()
        .map(|spec| format!("{} ({} / {}x)", spec.id, spec.label, spec.scale))
        .collect::<Vec<_>>()
        .join(", ")
}
