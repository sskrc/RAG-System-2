//! What a photo or a video costs when it arrives: each picture made of it,
//! timed. Run by hand (performance-2026-12-26.md), over the files of
//! `MEDIA_BENCH_DIR`:
//!
//! `MEDIA_BENCH_DIR=… cargo test --release -p fs --lib media_bench -- --ignored --nocapture`

use crate::common::arbiter::media::MediaJobClass;
use futures::StreamExt;
use std::path::PathBuf;
use std::time::Instant;

const RUNS: usize = 5;

async fn timed<F: std::future::Future<Output = usize>>(what: String, mut run: impl FnMut() -> F) {
    let mut took = Vec::new();
    let mut size = 0;
    for _ in 0..RUNS {
        let started = Instant::now();
        size = run().await;
        took.push(started.elapsed().as_secs_f64() * 1e3);
    }
    took.sort_by(f64::total_cmp);
    println!("{what:<42} {:>8.0} ms {:>9} bytes", took[RUNS / 2], size);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "a measurement"]
async fn what_a_photo_costs() {
    let dir = PathBuf::from(std::env::var("MEDIA_BENCH_DIR").expect("MEDIA_BENCH_DIR"));
    let out = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-media-bench").unwrap();
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir).unwrap().map(|entry| entry.unwrap().path()).collect();
    files.sort();
    for path in files {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let ext = name.rsplit('.').next().unwrap().to_lowercase();
        let video = matches!(ext.as_str(), "mp4" | "mov" | "webm" | "mkv");
        timed(format!("{name}: thumbnails"), || async {
            let made = crate::common::thumbnail_maker::generate_thumbnails(&path, &ext, Vec::new()).await.expect("thumbnails");
            made.square.len() + made.whole.len()
        })
        .await;
        let kind = if video { "video" } else { "image" };
        let preview = out.path().join(format!("{name}.preview"));
        let settings = crate::services::photo_derivatives::PhotoPreviewSettings::of(1280, 80, 63);
        timed(format!("{name}: preview"), || async {
            crate::services::photo_derivatives::generate_photo_preview_file(
                path.clone(), preview.clone(), ext.clone(), kind.to_string(), None, None, settings, MediaJobClass::Preview,
            )
            .await
            .expect("preview");
            std::fs::metadata(&preview).unwrap().len() as usize
        })
        .await;
        if video {
            timed(format!("{name}: storyboard"), || async {
                crate::common::video_extract::storyboard(&path, MediaJobClass::Storyboard).await.unwrap().unwrap().jpeg.len()
            })
            .await;
            timed(format!("{name}: keyframes for the index"), || async {
                crate::common::video_extract::keyframes(&path, 0.5, 512).await.unwrap().len()
            })
            .await;
        } else if matches!(ext.as_str(), "jpg" | "png") {
            timed(format!("{name}: copy for the analysis"), || async {
                crate::workers::photo_index_worker::downscale_for_analysis(path.clone()).await.unwrap().len()
            })
            .await;
            for at_once in [1, 4] {
                timed(format!("{name}: 12 copies, {at_once} at once"), || async {
                    futures::stream::iter(0..12)
                        .map(|_| tokio::spawn(crate::workers::photo_index_worker::downscale_for_analysis(path.clone())))
                        .buffered(at_once)
                        .map(|made| made.unwrap().unwrap().len())
                        .fold(0, |sum, size| async move { sum + size })
                        .await
                })
                .await;
            }
        }
    }
}
