//! An upscale: the source as a PNG in AI-Router's store, the router's
//! `upscale` job, and the PNG it made taken to the job's output
//! (file-jobs-on-ai-router-2026-11-01.md, step C4).
//!
//! The model (realesrgan-ncnn-vulkan), its tiles and its alpha handling are
//! AI-Router's (`router/src/upscale.rs`). What stays here is what is the
//! app's: the source is decoded (the parser helper, ImageMagick for what it
//! cannot read, the EXIF orientation applied) and written as a PNG, so
//! the router is given the same kinds of picture whatever the source's
//! format (HEIC and AVIF, which it does not read, among them).
//!
//! Below the job is the start-up benchmark's own run of the model
//! (`benchmark_image_upscale`), which times the machine's program and goes
//! with the benchmarks when they leave this app (ai-router-2026-11-01.md C5).

use super::router_job::{Expect, Remote};
use super::JobRun;
use ai_contract::engine::OutputShape;
use super::StartError;
use ai_router_client::engines::UpscaleModel;
use ai_router_client::jobs::{JobKind, JobRequest};
use ai_router_client::RouterClient;
use image::{DynamicImage, ImageFormat};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub struct Upscale {
    /// Held until the work is over: for a file its backend opened, the path
    /// names the open descriptor (SR-93).
    pub source: Arc<crate::storage::local_read::LocalRead>,
    /// The file's own name: what its bytes are said to be.
    pub source_name: String,
    pub model_id: String,
    router: RouterClient,
}

impl Upscale {
    pub fn new(source: Arc<crate::storage::local_read::LocalRead>, source_name: String, model_id: String, router: RouterClient) -> Self {
        Self { source, source_name, model_id, router }
    }
}

/// The model of a request among what the router's upscaler lists: the one
/// named, or the first (the router's own default). A named model is looked for
/// only in a list the router gave: with none (it has not said, or it is
/// away), the name goes to the router, whose job refuses what it does not have
/// (`unknown_upscale_model`).
pub fn choose_model(listed: &[UpscaleModel], model: Option<&str>) -> Result<String, StartError> {
    match (model.map(str::trim).filter(|model| !model.is_empty()), listed.first()) {
        (Some(wanted), Some(_)) if !listed.iter().any(|model| model.id == wanted) => Err(StartError::BadRequest(format!("Unsupported image upscale model: {wanted}"))),
        (Some(wanted), _) => Ok(wanted.to_string()),
        (None, Some(first)) => Ok(first.id.clone()),
        (None, None) => Err(StartError::Failed("No upscaler offers a model".to_string())),
    }
}

fn decode_with_image_crate(source_path: &Path) -> Option<DynamicImage> {
    // Decoded in the parser helper (the `image` crate reads a stranger's
    // bytes there); a picture past its pixel limit comes reduced.
    let image = crate::common::parse_helper::image(source_path, 0).ok()?.image;
    let orientation = crate::common::exif_orientation::read_orientation_numeric(source_path);
    Some(crate::common::exif_orientation::apply_orientation(image, orientation))
}

/// The fallback decoder, at the media-job gate and with a time limit
/// (PA-263). Called from a blocking thread. The input names its coder from
/// the file's name, so the file is read as what it says it is or not at all
/// (PA-154).
fn decode_with_imagemagick(source_path: &Path, extension: &str) -> Option<DynamicImage> {
    let source = crate::common::imagemagick::Source::File { path: source_path, extension, first_frame: false, kept: None };
    let output = crate::common::imagemagick::run(
        &source,
        &["-auto-orient".to_string()],
        &crate::common::imagemagick::Sink::Stdout("png"),
        Duration::from_secs(120),
        Some(crate::common::arbiter::media::MediaJobClass::ConvertImage),
    )
    .ok()?;
    image::load_from_memory(&output.stdout).ok()
}

/// The largest output the model's workspace hands back: a 4x upscale of a
/// large picture, as PNG.
const MODEL_OUTPUT_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;

/// `source_name` is the file's own name: `source_path` is where its bytes
/// are, which need not say what they are.
fn load_input_image(source_path: &Path, source_name: &str) -> Result<DynamicImage, String> {
    let extension = crate::common::media_types::extension_lower(source_name).unwrap_or_default();
    // A picture the image crate and ImageMagick do not read (HEIF, JPEG XR and
    // its HDR, JPEG XL, a float DDS) by the decoder its previews are made with.
    if let Some(decoder) = crate::common::thumbnail::OwnDecoder::of(&extension) {
        let png = decoder.decode_png(source_path, None)?;
        return crate::common::thumbnail::decode_image(&png).map_err(|error| format!("The decoded {} picture is invalid: {error}", decoder.name()));
    }
    decode_with_image_crate(source_path)
        .or_else(|| decode_with_imagemagick(source_path, &extension))
        .ok_or_else(|| "The source image could not be decoded".to_string())
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|error| error.to_string())
}

/// What an attempt answers when the job was cancelled: its model is killed
/// and waited for.
const CANCELLED: &str = "cancelled";

super::router_job::runs_on_router!(Upscale, ai_router_client::LeaseClass::UserJob);

impl Upscale {
    async fn on_router(&self, run: &JobRun, remote: &Remote<'_>) -> Result<(), String> {
        run.running("loading input");
        run.progress(2.0);
        let input = run.dir().join("input.png");
        {
            let (source, name, to) = (self.source.path().to_path_buf(), self.source_name.clone(), input.clone());
            blocking(move || write_png_for_router(&source, &name, &to)).await??;
        }
        if run.cancel().is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        run.stage("sending");
        run.progress(8.0);
        let mut request = JobRequest::new(JobKind::Upscale);
        request.params = serde_json::json!({"upscale_model": self.model_id});
        let made = remote
            .job(request, Some((&input, "input.png", "image/png")), 8.0, 86.0, |head| (head.index == 0).then(|| (run.output().to_path_buf(), Expect::new(OutputShape::Png, MODEL_OUTPUT_MAX_BYTES))))
            .await;
        let _ = std::fs::remove_file(&input);
        if made?.outputs.is_empty() {
            return Err("AI-Router made no output".to_string());
        }
        run.progress(96.0);
        Ok(())
    }
}

/// The source decoded and written to `to` as a PNG: with its alpha when it
/// has one, otherwise as RGB. Blocking, like [`prepare_upscale_input`].
pub(crate) fn write_png_for_router(source_path: &Path, source_name: &str, to: &Path) -> Result<(), String> {
    let image = load_input_image(source_path, source_name)?;
    let image = if image.color().has_alpha() { DynamicImage::ImageRgba8(image.to_rgba8()) } else { DynamicImage::ImageRgb8(image.to_rgb8()) };
    image.save_with_format(to, ImageFormat::Png).map_err(|error| format!("Failed to write the input image: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Instant;

    use super::super::fake_router::{Behavior, FakeRouter};
    use super::super::{JobState, Output, UserJobManager, Work, USER_JOBS_WORK_KIND};

    async fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !done() {
            assert!(Instant::now() < deadline, "{what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    const MODEL: &str = "caidas/swin2SR-lightweight-x2-64";

    /// The model is one the router lists, the first when none is named; a name it does not
    /// list is refused here; with no list (the router has not said, or is away) the name is
    /// the router's to refuse, and with neither there is nothing to send.
    #[test]
    fn the_model_is_one_the_router_lists() {
        let listed = crate::services::ai_router::test_engines().upscale.unwrap().models;
        assert_eq!(choose_model(&listed, None).unwrap(), MODEL);
        assert_eq!(choose_model(&listed, Some("  ")).unwrap(), MODEL);
        assert_eq!(choose_model(&listed, Some(" caidas/swin2SR-classical-sr-x4-64 ")).unwrap(), "caidas/swin2SR-classical-sr-x4-64");
        assert!(matches!(choose_model(&listed, Some("xinntao/RealESRGAN_x4plus_anime_6B")), Err(StartError::BadRequest(_))), "the router does not list it");
        assert_eq!(choose_model(&[], Some("x")).unwrap(), "x", "no list: the router's to refuse");
        assert!(matches!(choose_model(&[], None), Err(StartError::Failed(_))));
    }

    /// A picture of `name` with a transparent half, in a directory of its own.
    fn a_picture_with_alpha(name: &str) -> (crate::common::scratch::ScratchPath, PathBuf) {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-upscale-router").unwrap();
        let source = dir.path().join(name);
        image::RgbaImage::from_fn(8, 6, |x, _| image::Rgba([200, 10, 10, if x < 4 { 0 } else { 255 }])).save(&source).unwrap();
        (dir, source)
    }

    fn start(manager: &Arc<UserJobManager>, source: &Path, name: &str, router: &FakeRouter) -> super::super::UserJob {
        let work = Upscale::new(Arc::new(crate::storage::local_read::LocalRead::at(source.to_path_buf())), name.to_string(), MODEL.to_string(), router.client());
        manager.start(7, Some(name.to_string()), Work::Upscale(work), Output::one("up.png".to_string(), crate::common::metadata::ROOT_INODE, false)).unwrap()
    }

    /// The picture goes to the router as a PNG that keeps its alpha, the router
    /// is asked for an `upscale` job of the model, and the PNG it made is the
    /// job's output; the router's job and its files are taken out.
    #[tokio::test]
    async fn an_upscale_is_a_png_sent_a_job_asked_and_a_png_taken_back() {
        let router = FakeRouter::start().await;
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let (_dir, source) = a_picture_with_alpha("sprite.png");
        let job = start(&manager, &source, "sprite.png", &router);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let done = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(done.state, JobState::Completed, "{:?}", done.error);
        let sent = image::load_from_memory(&router.uploads()[0]).unwrap();
        assert_eq!((sent.width(), sent.height(), sent.color().has_alpha()), (8, 6, true), "the alpha is the router's to carry through");
        let asked = router.last("jobs").unwrap();
        assert_eq!((asked.body["kind"].as_str(), asked.class.as_deref()), (Some("upscale"), Some("user_job")));
        assert_eq!(asked.body["params"], serde_json::json!({"upscale_model": MODEL}));
        let (made, name) = manager.download(&job.id, 0).unwrap();
        assert_eq!(name, "up.png");
        assert!(std::fs::read(made).unwrap().starts_with(b"\x89PNG"));
        assert_eq!(router.jobs_cut(), 0, "the job ran to its end");
        let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id));
    }

    /// A cancel ends the request, which ends the router's job, and leaves no file;
    /// a refusal and a failure are told in words.
    #[tokio::test]
    async fn a_cancel_ends_the_routers_job_and_a_refusal_is_told() {
        let router = FakeRouter::start().await;
        router.set(Behavior { polls_to_finish: 1_000, ..Behavior::default() });
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let (_dir, source) = a_picture_with_alpha("sprite.png");
        let job = start(&manager, &source, "sprite.png", &router);
        until("the router never got the job", || !router.calls("jobs").is_empty()).await;
        manager.cancel(&job.id);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        assert_eq!(manager.get(&job.id, 7, false).unwrap().state, JobState::Cancelled);
        until("the router's job was never ended", || router.jobs_cut() == 1).await;
        assert!(!crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id).exists());

        router.set(Behavior { refuse_jobs: Some((400, "image_too_large")), ..Behavior::default() });
        let job = start(&manager, &source, "sprite.png", &router);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let refused = manager.get(&job.id, 7, false).unwrap();
        assert_eq!((refused.state, refused.error.as_deref()), (JobState::Failed, Some("The image is too large")));
    }

    /// The router's PNG is what it said and nothing else: a body that is not
    /// one fails the job and leaves no output.
    #[tokio::test]
    async fn an_output_that_is_not_a_png_fails_the_job() {
        let router = FakeRouter::start().await;
        router.set(Behavior { outputs: Some(vec![("x.png".to_string(), "image/png".to_string(), b"not a png at all, only text".to_vec())]), ..Behavior::default() });
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let (_dir, source) = a_picture_with_alpha("sprite.png");
        let job = start(&manager, &source, "sprite.png", &router);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let failed = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(failed.state, JobState::Failed);
        assert!(failed.error.unwrap_or_default().contains("not what it says"));
        assert!(!crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id).exists());
    }

}
