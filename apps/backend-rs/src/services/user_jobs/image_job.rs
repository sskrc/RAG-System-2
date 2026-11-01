//! Images from a prompt, on AI-Router (`POST /v1/images/generations`,
//! file-jobs-on-ai-router-2026-11-01.md): one call that lasts as long as the
//! engine takes, which stops the router's engine job when the call is dropped
//! (the job's cancel). The router keeps the pictures in its store and this
//! takes each into the job's output, within its limit, of its kind and
//! decoded again before it is kept (docs/ai-service-protocols.md, "形の確かめ").
//!
//! What was asked is cut to the limits of the row before the job is made
//! (`generation::fit_image`); the router checks them again.

use super::generation::ImageAsk;
use super::router_job::{error_text, Expect, OutputCheck, Remote};
use super::JobRun;
use crate::common::ai_service_client::OutputShape;
use ai_router_client::services::{GeneratedImage, ImageRequest};
use ai_router_client::RouterClient;

pub struct ImageWork {
    router: RouterClient,
    /// The router's row of the image engine, when the router said it has one.
    row: Option<String>,
    ask: ImageAsk,
    /// The longest side a picture may have (the row's) and the most bytes
    /// one may be (what its pixels could take).
    max_side: u32,
    max_bytes: u64,
    beside_turn: bool,
}

impl ImageWork {
    pub fn new(router: RouterClient, row: Option<String>, ask: ImageAsk, max_side: u32, max_bytes: u64) -> Self {
        Self { router, row, ask, max_side, max_bytes, beside_turn: false }
    }

    /// Ask the router in the chat's class: a turn waits for this job.
    pub fn beside_turn(mut self) -> Self {
        self.beside_turn = true;
        self
    }

    /// What its outputs may take on the data disk at the most: each picture's
    /// limit.
    pub(super) fn expected_bytes(&self) -> u64 {
        self.max_bytes.saturating_mul(u64::from(self.ask.count))
    }

    /// What its start row says of it (not the prompt, which is the user's).
    pub(super) fn describe(&self) -> String {
        format!("{} image(s) of {}x{}", self.ask.count, self.ask.width, self.ask.height)
    }

    async fn on_router(&self, run: &JobRun, remote: &Remote<'_>) -> Result<(), String> {
        run.running("generating");
        let ask = &self.ask;
        let mut request = ImageRequest::new(ask.prompt.as_str());
        request.model = self.row.as_deref();
        request.count = ask.count;
        request.size = Some((ask.width, ask.height));
        request.negative_prompt = ask.negative.as_deref();
        request.seed = ask.seed;
        request.steps = ask.steps;
        request.keep = true;
        // Dropped on a cancel: the router stops the engine's job when the
        // call is cut.
        let options = remote.options();
        let made = tokio::select! {
            made = self.router.generate_images(&request, &options) => made.map_err(|error| error_text(&error))?,
            _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
        };
        run.stage("receiving");
        let places = run.outputs().to_vec();
        if made.len() < places.len() {
            return Err(format!("the engine did not make the output {}", made.len() + 1));
        }
        // What the router kept is taken out with the work's end, whether each
        // is fetched or not.
        let files: Vec<&str> = made.iter().filter_map(|image| if let GeneratedImage::Stored(id) = image { Some(id.as_str()) } else { None }).collect();
        for id in &files {
            remote.adopt_file(id);
        }
        let expect = Expect { shape: OutputShape::Png, max_bytes: self.max_bytes, check: OutputCheck::Picture { max_side: self.max_side } };
        for (at, (image, place)) in made.iter().zip(&places).enumerate() {
            let GeneratedImage::Stored(id) = image else {
                return Err("AI-Router sent a picture without a file".to_string());
            };
            let file = self.router.file(id).await.map_err(|error| error_text(&error))?;
            remote.fetch_file(id, &file.filename, file.bytes, expect, place).await?;
            run.progress(100.0 * (at + 1) as f32 / places.len() as f32);
        }
        Ok(())
    }
}

super::router_job::runs_on_router!(ImageWork);
