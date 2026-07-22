use image::{
    imageops::{overlay, FilterType},
    DynamicImage, ImageBuffer, ImageFormat, Rgba, RgbaImage,
};
use std::io::Cursor;
use std::path::{Path, PathBuf};

const DEFAULT_SOURCE_NAME: &str = "favicon-source.bin";
const FAVICON_ICO_NAME: &str = "favicon.ico";
const PNG_ASSETS: &[(&str, u32)] = &[
    ("favicon-16x16.png", 16),
    ("favicon-32x32.png", 32),
    ("favicon-48x48.png", 48),
    ("favicon-64x64.png", 64),
    ("apple-touch-icon.png", 180),
    ("icon-192x192.png", 192),
    ("icon-512x512.png", 512),
];

#[derive(Clone, Debug)]
pub struct BrandingAssets {
    root_dir: PathBuf,
}

impl BrandingAssets {
    pub fn new(root_dir: PathBuf) -> Self {
        Self { root_dir }
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    fn source_path(&self) -> PathBuf {
        self.root_dir.join(DEFAULT_SOURCE_NAME)
    }

    fn asset_path(&self, name: &str) -> PathBuf {
        self.root_dir.join(name)
    }

    fn known_asset_path(&self, name: &str) -> Option<PathBuf> {
        if name == FAVICON_ICO_NAME {
            return Some(self.asset_path(FAVICON_ICO_NAME));
        }

        PNG_ASSETS
            .iter()
            .find(|(asset_name, _)| *asset_name == name)
            .map(|(asset_name, _)| self.asset_path(*asset_name))
    }

    fn asset_mime_type(name: &str) -> Option<&'static str> {
        if name == FAVICON_ICO_NAME {
            return Some("image/x-icon");
        }

        PNG_ASSETS
            .iter()
            .find(|(asset_name, _)| *asset_name == name)
            .map(|_| "image/png")
    }

    async fn ensure_parent_dir(&self) -> Result<(), String> {
        tokio::fs::create_dir_all(&self.root_dir)
            .await
            .map_err(|e| format!("Failed to create branding asset directory: {}", e))
    }

    async fn asset_exists(&self, name: &str) -> Result<bool, String> {
        Ok(tokio::fs::metadata(self.asset_path(name)).await.is_ok())
    }

    async fn has_required_assets(&self) -> Result<bool, String> {
        if !self.asset_exists(FAVICON_ICO_NAME).await? {
            return Ok(false);
        }

        for (name, _) in PNG_ASSETS {
            if !self.asset_exists(name).await? {
                return Ok(false);
            }
        }

        Ok(true)
    }

    async fn load_source_bytes(&self) -> Result<Vec<u8>, String> {
        tokio::fs::read(self.source_path())
            .await
            .map_err(|e| format!("Failed to read branding source image: {}", e))
    }

    async fn write_source_and_assets(
        &self,
        source_bytes: &[u8],
    ) -> Result<BrandingWriteResult, String> {
        let source_image = image::load_from_memory(source_bytes)
            .map_err(|e| format!("Unsupported favicon image: {}", e))?;

        self.ensure_parent_dir().await?;
        tokio::fs::write(self.source_path(), source_bytes)
            .await
            .map_err(|e| format!("Failed to save branding source image: {}", e))?;

        for (name, size) in PNG_ASSETS {
            let resized = resize_to_square(&source_image, *size);
            let encoded = encode_image(DynamicImage::ImageRgba8(resized), ImageFormat::Png)?;
            tokio::fs::write(self.asset_path(*name), encoded)
                .await
                .map_err(|e| format!("Failed to save {}: {}", name, e))?;
        }

        let ico_size = 64;
        let ico_image = resize_to_square(&source_image, ico_size);
        let ico_bytes = encode_image(DynamicImage::ImageRgba8(ico_image), ImageFormat::Ico)?;
        tokio::fs::write(self.asset_path(FAVICON_ICO_NAME), ico_bytes)
            .await
            .map_err(|e| format!("Failed to save {}: {}", FAVICON_ICO_NAME, e))?;

        Ok(BrandingWriteResult {
            updated_at_ms: now_millis(),
        })
    }

    async fn write_default_assets(&self) -> Result<BrandingWriteResult, String> {
        let default_source = default_source_image();
        let default_bytes = encode_image(default_source.clone(), ImageFormat::Png)?;
        self.write_source_and_assets(&default_bytes).await
    }

    pub async fn ensure_assets(&self) -> Result<(), String> {
        self.ensure_parent_dir().await?;
        if self.has_required_assets().await? {
            return Ok(());
        }

        match self.load_source_bytes().await {
            Ok(bytes) => match self.write_source_and_assets(&bytes).await {
                Ok(_) => Ok(()),
                Err(_) => {
                    self.write_default_assets().await?;
                    Ok(())
                }
            },
            Err(_) => {
                self.write_default_assets().await?;
                Ok(())
            }
        }
    }

    pub async fn update_from_source(
        &self,
        source_bytes: Vec<u8>,
    ) -> Result<BrandingWriteResult, String> {
        self.write_source_and_assets(&source_bytes).await
    }

    pub async fn read_asset(&self, name: &str) -> Result<(Vec<u8>, &'static str), String> {
        self.ensure_assets().await?;
        let path = self
            .known_asset_path(name)
            .ok_or_else(|| "Unknown branding asset".to_string())?;
        let mime =
            Self::asset_mime_type(name).ok_or_else(|| "Unknown branding asset".to_string())?;
        let bytes = tokio::fs::read(&path)
            .await
            .map_err(|e| format!("Failed to read branding asset: {}", e))?;
        Ok((bytes, mime))
    }
}

pub async fn read_asset_response(
    branding: &BrandingAssets,
    name: &str,
) -> Result<axum::response::Response, (axum::http::StatusCode, String)> {
    let (bytes, mime) = branding
        .read_asset(name)
        .await
        .map_err(|message| (axum::http::StatusCode::NOT_FOUND, message))?;

    axum::response::Response::builder()
        .status(axum::http::StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, mime)
        .header(
            axum::http::header::CACHE_CONTROL,
            "public, max-age=0, must-revalidate",
        )
        .body(axum::body::Body::from(bytes))
        .map_err(|e| {
            (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to build branding response: {}", e),
            )
        })
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct BrandingWriteResult {
    pub updated_at_ms: u64,
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn resize_to_square(source: &DynamicImage, size: u32) -> RgbaImage {
    let resized = source.resize(size, size, FilterType::Lanczos3).to_rgba8();
    let mut canvas = ImageBuffer::from_pixel(size, size, Rgba([0, 0, 0, 0]));
    let x = ((size.saturating_sub(resized.width())) / 2) as i64;
    let y = ((size.saturating_sub(resized.height())) / 2) as i64;
    overlay(&mut canvas, &resized, x, y);
    canvas
}

fn encode_image(image: DynamicImage, format: ImageFormat) -> Result<Vec<u8>, String> {
    let mut cursor = Cursor::new(Vec::new());
    image
        .write_to(&mut cursor, format)
        .map_err(|e| format!("Failed to encode branding image: {}", e))?;
    Ok(cursor.into_inner())
}

fn default_source_image() -> DynamicImage {
    let size = 512u32;
    let mut canvas = ImageBuffer::from_pixel(size, size, Rgba([13, 18, 32, 255]));

    for y in 0..size {
        for x in 0..size {
            let dx = x as i32 - 256;
            let dy = y as i32 - 256;
            let distance = ((dx * dx + dy * dy) as f32).sqrt();
            if distance <= 248.0 {
                let glow = 1.0 - (distance / 248.0);
                let r = (14.0 + glow * 20.0) as u8;
                let g = (26.0 + glow * 42.0) as u8;
                let b = (48.0 + glow * 54.0) as u8;
                canvas.put_pixel(x, y, Rgba([r, g, b, 255]));
            }
        }
    }

    fill_circle(&mut canvas, 240, 240, 154, Rgba([20, 184, 166, 255]));
    fill_circle(&mut canvas, 240, 240, 104, Rgba([13, 18, 32, 255]));
    fill_circle(&mut canvas, 338, 150, 38, Rgba([168, 85, 247, 255]));
    fill_circle(&mut canvas, 338, 150, 15, Rgba([241, 245, 249, 255]));

    DynamicImage::ImageRgba8(canvas)
}

fn fill_circle(canvas: &mut RgbaImage, cx: i32, cy: i32, radius: i32, color: Rgba<u8>) {
    let width = canvas.width() as i32;
    let height = canvas.height() as i32;
    let radius_sq = radius * radius;

    for y in (cy - radius).max(0)..=(cy + radius).min(height - 1) {
        for x in (cx - radius).max(0)..=(cx + radius).min(width - 1) {
            let dx = x - cx;
            let dy = y - cy;
            if dx * dx + dy * dy <= radius_sq {
                canvas.put_pixel(x as u32, y as u32, color);
            }
        }
    }
}
