//! A picture with its background taken away, beside the original
//! (`background-removal`, Issue #30, github-issues-19-30-2026-12-04.md).
//!
//! It is the upscale's sibling: the source is decoded here (the parser helper,
//! ImageMagick, the previews' own decoders, the EXIF orientation applied) and
//! written as a PNG, so AI-Router is given the same kind of picture whatever the
//! source's format. The removal itself is one request to AI-Router (`POST
//! /v1/images/background-removal`, BiRefNet), not a job of its: a picture takes
//! a second or two on a GPU, and the PNG comes back in the answer. The output is
//! the picture with the foreground's transparency, `<stem>-nobg.png`.

use super::upscale::write_png_for_router;
use super::JobRun;
use ai_router_client::services::{CutOutput, Upload};
use ai_router_client::{CallOptions, LeaseClass, RouterClient};
use std::sync::Arc;

/// The largest picture AI-Router takes (its `image_too_large` past it).
const INPUT_MAX_BYTES: u64 = 64 << 20;
/// The largest PNG taken back: the picture at its size with an alpha channel.
const OUTPUT_MAX_BYTES: u64 = 512 << 20;

pub struct BackgroundRemoval {
    /// Held until the work is over (SR-93).
    pub source: Arc<crate::storage::local_read::LocalRead>,
    /// The file's own name: what its bytes are said to be.
    pub source_name: String,
    router: RouterClient,
}

impl BackgroundRemoval {
    pub fn new(source: Arc<crate::storage::local_read::LocalRead>, source_name: String, router: RouterClient) -> Self {
        Self { source, source_name, router }
    }

    pub(super) async fn run(self, run: &JobRun) -> Result<(), String> {
        run.running("preparing");
        run.progress(5.0);
        let input = run.dir().join("input.png");
        {
            let (source, name, to) = (self.source.path().to_path_buf(), self.source_name.clone(), input.clone());
            tokio::task::spawn_blocking(move || write_png_for_router(&source, &name, &to)).await.map_err(|error| error.to_string())??;
        }
        let png = tokio::fs::read(&input).await.map_err(|error| format!("Failed to read the decoded picture: {error}"))?;
        let _ = tokio::fs::remove_file(&input).await;
        if png.len() as u64 > INPUT_MAX_BYTES {
            return Err("The image is too large".to_string());
        }
        run.stage("removing the background");
        run.progress(30.0);
        let options = CallOptions::class(LeaseClass::UserJob);
        let asked = self.router.remove_background(Upload::bytes("input.png", png), None, CutOutput::Rgba, None, &options);
        let cut = tokio::select! {
            cut = asked => cut.map_err(|error| told(&error))?,
            _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
        };
        if cut.len() as u64 > OUTPUT_MAX_BYTES || !cut.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("AI-Router's answer is not what it says".to_string());
        }
        tokio::fs::write(run.output(), &cut).await.map_err(|error| format!("Failed to write the output: {error}"))?;
        run.progress(96.0);
        Ok(())
    }
}

/// What a refusal of AI-Router's says, for the user: never the router's own words.
fn told(error: &ai_router_client::Error) -> String {
    match error.code() {
        Some("image_too_large") => "The image is too large".to_string(),
        Some("unreadable_image") => "The image could not be read".to_string(),
        Some("service_not_allowed") => "AI-Router does not let this app remove backgrounds".to_string(),
        Some("model_down" | "model_unavailable" | "model_not_found") => "No background removal engine answers".to_string(),
        Some("model_busy") => "The AI engine stayed busy; try again in a moment".to_string(),
        Some(code) => format!("AI-Router refused the picture ({code})"),
        None if matches!(error, ai_router_client::Error::Unreachable(_)) => "AI-Router could not be reached".to_string(),
        None => "AI-Router failed to remove the background".to_string(),
    }
}
