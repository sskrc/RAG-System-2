//! The converters' tests that run the backend's media modules: a video's
//! thumbnail, probe and audio cut, a picture's thumbnail through
//! ImageMagick, a photo's rotation, the subtitles. The converters are
//! rag-core's (`common::converter`), the media modules the backend's, so the
//! tests that hold both live here (architecture-review-workspace-2026-10-19.md).

#[cfg(test)]
mod tests {
    use crate::common::arbiter::media::MediaJobClass;
    use crate::common::converter::{installed, skipped};
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::path::PathBuf;
    use std::process::Output;
    use std::time::Duration;

    const LIMIT: Duration = Duration::from_secs(30);

    /// Whether this process is root, so that the converter really becomes
    /// another user. The tests that need it say so and pass without.
    fn root() -> bool {
        // SAFETY: no arguments.
        let root = unsafe { libc::geteuid() } == 0;
        if !root {
            skipped("not root, so the converter runs as this process does");
        }
        root
    }

    fn text(output: &Output) -> String {
        format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr))
    }

    /// A directory like the data directory after the setup (SR-16): root's
    /// and 0700, with a file in it that only root may read.
    fn closed_directory() -> (crate::common::scratch::ScratchPath, PathBuf) {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-sr44-data").unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let file = dir.path().join("blob");
        std::fs::write(&file, b"another user's words").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        (dir, file)
    }

    /// The converters do their work on files they cannot open themselves,
    /// handed to them by this process: a video's thumbnail, probe and audio
    /// cut, a picture's thumbnail through ImageMagick, and a photo's
    /// rotation through exiftool, all from a directory only root may enter
    /// (as root, the converter user is shut out of it; see
    /// `the_data_directory_is_out_of_the_converters_reach`).
    #[tokio::test]
    async fn the_converters_work_on_files_they_cannot_open() {
        let (dir, _) = closed_directory();
        let make = |name: &str, args: &[&str]| -> PathBuf {
            let path = dir.path().join(name);
            let made = std::process::Command::new("ffmpeg")
                .args(["-hide_banner", "-loglevel", "error", "-y"])
                .args(args)
                .arg(&path)
                .status()
                .unwrap();
            assert!(made.success(), "{name}");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
            path
        };
        let video = make(
            "video",
            &[
                "-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=3", "-f", "lavfi", "-i", "sine=duration=3",
                "-c:v", "mpeg4", "-c:a", "aac", "-f", "mp4",
            ],
        );
        assert!(crate::common::thumbnail_maker::generate_whole_thumbnail_data(&video, "mp4").await.is_some());
        let probe = crate::common::media_probe::probe_media(&video).await.expect("a probe");
        assert!(probe.duration.is_some_and(|seconds| seconds > 2.0), "{probe:?}");
        let flac = dir.path().join("cut.flac");
        crate::common::transcription::extract_audio_for_transcription(
            &video,
            &flac,
            Some((0.5, 1.0)),
            MediaJobClass::Index,
        )
        .await
        .unwrap();
        assert!(std::fs::read(&flac).unwrap().starts_with(b"fLaC"));

        if installed("magick") || installed("convert") {
            let ppm = make("picture", &["-f", "lavfi", "-i", "testsrc=size=64x48", "-frames:v", "1", "-c:v", "ppm", "-f", "image2pipe"]);
            let thumbnail = crate::common::thumbnail_maker::generate_whole_thumbnail_data(&ppm, "ppm").await.expect("a thumbnail");
            assert!(thumbnail.starts_with(b"RIFF"), "a WebP thumbnail");
        } else {
            skipped("ImageMagick is not installed");
        }

        let jpeg = make("photo", &["-f", "lavfi", "-i", "testsrc=size=64x48", "-frames:v", "1", "-f", "mjpeg"]);
        let before = std::fs::metadata(&jpeg).unwrap();
        crate::common::exif_orientation::write_orientation(&jpeg, 6).unwrap();
        assert_eq!(crate::common::exif_orientation::read_orientation_numeric(&jpeg), 6);
        let after = std::fs::metadata(&jpeg).unwrap();
        assert_eq!(after.modified().unwrap(), before.modified().unwrap(), "the rotation keeps the time");
        assert_eq!((after.uid(), after.mode() & 0o7777), (before.uid(), before.mode() & 0o7777));
        let names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert!(!names.iter().any(|name| name.contains(".rotate-")), "no temp file left: {names:?}");
    }

    /// The mounts a converter is given are enough for the tools to work in:
    /// ffprobe and ffmpeg on a descriptor, ImageMagick through a pipe, each
    /// with `/tmp` as its workspace and the host's data covered.
    #[test]
    fn the_converters_work_in_the_mounts_they_are_given() {
        use crate::common::converter_sandbox::{scratch_places, with_test_view, Hidden};
        if !root() || !installed("ffmpeg") || !installed("ffprobe") {
            skipped("not root, or no ffmpeg");
            return;
        }
        let (dir, _) = closed_directory();
        let video = dir.path().join("clip.mkv");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=2"])
            .args(["-c:v", "mpeg4", "-f", "matroska"])
            .arg(&video)
            .status()
            .unwrap();
        assert!(made.success());
        let hidden = Hidden { dirs: vec![PathBuf::from("/srv")], ..Hidden::default() };
        with_test_view(hidden, scratch_places(), || {
            let mut probe = crate::common::ffmpeg::ffprobe(&video);
            probe.args(["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1"]);
            let output = probe.run_blocking(LIMIT).unwrap();
            let seconds: f64 = String::from_utf8_lossy(&output.stdout).trim().parse().unwrap_or_else(|_| panic!("{}", text(&output)));
            assert!((seconds - 2.0).abs() < 0.3, "{seconds}");

            let mut frame = crate::common::ffmpeg::ffmpeg();
            frame.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", "1"]);
            frame.ffmpeg_input(&video).args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
            let output = frame.run_blocking(LIMIT).unwrap();
            assert!(output.stdout.starts_with(b"\x89PNG"), "{}", text(&output));

            let Some(program) = ["magick", "convert"].into_iter().find(|program| installed(program)) else {
                skipped("ImageMagick is not installed");
                return;
            };
            let mut shrink = crate::common::imagemagick::command(program);
            shrink.args(["png:-", "-resize", "32x24", "png:-"]);
            let output = shrink.run_blocking_with_input(output.stdout, LIMIT).unwrap();
            assert!(output.stdout.starts_with(b"\x89PNG"), "{}", text(&output));
        });
    }

    /// A storyboard is one ffmpeg pass: a 25-second video with a keyframe a
    /// second has a frame a second, laid out ten to a row, never enlarged.
    #[tokio::test]
    async fn a_storyboard_lays_out_a_frame_per_grid_moment() {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-storyboard").unwrap();
        let video = dir.path().join("clip.mp4");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=25"])
            .args(["-c:v", "mpeg4", "-g", "5", "-f", "mp4"])
            .arg(&video)
            .status()
            .unwrap();
        assert!(made.success());
        let board = crate::common::video_extract::storyboard(&video, MediaJobClass::Storyboard)
            .await
            .expect("a storyboard")
            .expect("a known length");
        assert_eq!((board.interval_ms, board.columns), (1_000, 10));
        assert!((24..=25).contains(&board.count), "{}", board.count);
        assert_eq!((board.frame_width, board.frame_height), (64, 48));
        let sprite = image::load_from_memory_with_format(&board.jpeg, image::ImageFormat::Jpeg).unwrap();
        assert_eq!((sprite.width(), sprite.height()), (640, 144), "three rows of ten");
    }

    /// The chat's probe and audio cut, the subtitle transcript and the
    /// thumbnail, run on the concat list: none of them reads the blob it
    /// names (the conversion's test is in services::user_jobs::conversion).
    #[tokio::test]
    async fn the_media_helpers_refuse_a_concat_list() {
        use crate::common::arbiter::media::MediaJobClass;
        let (pool, victim, list) = crate::common::ffmpeg::concat_list_beside_a_blob();
        assert!(crate::common::media_probe::probe_media(&victim).await.is_some());
        assert!(crate::common::media_probe::probe_media(&list).await.is_none());
        let target = pool.join("out.flac");
        assert!(crate::common::transcription::extract_audio_for_transcription(
            &list,
            &target,
            None,
            MediaJobClass::Index,
        )
        .await
        .is_err());
        let subtitles = |path: PathBuf| async move {
            crate::common::subtitles::transcription_from_subtitles(&path, "a.mkv", MediaJobClass::Index)
                .await
                .map(|transcript| transcript.text)
        };
        assert_eq!(subtitles(victim.clone()).await.as_deref(), Some("the other user's words"));
        assert_eq!(subtitles(list.clone()).await, None);
        assert!(crate::common::thumbnail_maker::generate_whole_thumbnail_data(&victim, "mkv").await.is_some());
        assert!(crate::common::thumbnail_maker::generate_whole_thumbnail_data(&list, "mkv").await.is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The six pictures the browser cannot draw (and HEIF's other name) get
    /// a thumbnail and the full-resolution PNG the viewer opens as the
    /// original, each by its decoder: JPEG XR by JxrDecApp (`.wdp` too),
    /// HEIF by heif-thumbnailer (`.hif` too), JPEG XL by ffmpeg's libjxl,
    /// OpenEXR by ImageMagick, DDS by the parser helper (browser-unreadable-images-2026-12-01.md).
    /// So do an HDR JPEG XR (float, linear light) and a half-float DDS
    /// (browser-unreadable-images-hdr-2026-12-01.md). Each is converted by the
    /// conversion job (to JPEG) and given to the upscaler as a PNG of the same
    /// picture (a router of the test's). A sample whose encoder is missing here
    /// is skipped and says so.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_pictures_the_browser_cannot_draw_have_a_thumbnail_and_a_full_png() {
        let (dir, _) = closed_directory();
        // A 64x48 picture, red to blue left to right.
        let source = dir.path().join("source.png");
        let mut rgb = image::RgbImage::new(64, 48);
        for (x, _, pixel) in rgb.enumerate_pixels_mut() {
            let t = (x * 255 / 63) as u8;
            *pixel = image::Rgb([255 - t, 40, t]);
        }
        rgb.save(&source).unwrap();
        let tif = dir.path().join("source.tif");
        rgb.save(&tif).unwrap();
        let run = |program: &str, args: &[&std::ffi::OsStr]| -> bool {
            installed(program)
                && std::process::Command::new(program)
                    .args(args)
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .is_ok_and(|status| status.success())
        };
        let magick = if installed("magick") { "magick" } else { "convert" };
        // The source in linear light, for the float samples.
        let linear = |byte: u8| {
            let c = f32::from(byte) / 255.0;
            if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
        };
        let float = image::Rgb32FImage::from_fn(64, 48, |x, y| {
            let [r, g, b] = rgb.get_pixel(x, y).0;
            image::Rgb([linear(r), linear(g), linear(b)])
        });
        let float_tif = dir.path().join("float.tif");
        image::DynamicImage::ImageRgb32F(float.clone()).save_with_format(&float_tif, image::ImageFormat::Tiff).unwrap();
        let router = crate::services::user_jobs::fake_router::FakeRouter::start().await;
        let jobs = crate::api::test_support::test_state();
        let manager = std::sync::Arc::new(crate::services::user_jobs::UserJobManager::new(jobs.files.clone(), jobs.settings.clone()));
        for (extension, decoder, label) in [
            ("jxr", "JxrDecApp", "jxr"),
            ("wdp", "JxrDecApp", "wdp"),
            ("jxr", "JxrDecApp", "hdr-jxr"),
            ("hif", "heif-thumbnailer", "hif"),
            ("jxl", "ffmpeg", "jxl"),
            ("exr", magick, "exr"),
            ("dds", magick, "dds"),
            ("dds", "true", "float-dds"),
        ] {
            let sample = dir.path().join(format!("sample-{label}.{extension}"));
            let ffmpeg = |options: &[&str]| -> bool {
                let mut args: Vec<&std::ffi::OsStr> =
                    ["-hide_banner", "-loglevel", "error", "-y", "-i"].iter().map(std::ffi::OsStr::new).collect();
                args.push(source.as_os_str());
                args.extend(options.iter().map(std::ffi::OsStr::new));
                args.push(sample.as_os_str());
                run("ffmpeg", &args)
            };
            let made = (decoder == "true" || installed(decoder))
                && match label {
                    "hdr-jxr" => {
                        let jxr = dir.path().join("hdr.jxr");
                        run("JxrEncApp", &["-i".as_ref(), float_tif.as_os_str(), "-o".as_ref(), jxr.as_os_str()])
                            && std::fs::rename(&jxr, &sample).is_ok()
                    }
                    "float-dds" => {
                        // D3DFMT_A32B32G32R32F, linear light.
                        let pixels: Vec<u8> = float.pixels().flat_map(|pixel| [pixel[0], pixel[1], pixel[2], 1.0]).flat_map(f32::to_le_bytes).collect();
                        std::fs::write(&sample, crate::common::dds_float::tests::dds(64, 48, 116, None, &pixels)).is_ok()
                    }
                    "jxr" | "wdp" => {
                        let jxr = dir.path().join(format!("{extension}.jxr"));
                        run("JxrEncApp", &["-i".as_ref(), tif.as_os_str(), "-o".as_ref(), jxr.as_os_str()])
                            && std::fs::rename(&jxr, &sample).is_ok()
                    }
                    "hif" => ffmpeg(&["-frames:v", "1", "-c:v", "libaom-av1", "-still-picture", "1", "-f", "avif"]),
                    "jxl" => ffmpeg(&["-c:v", "libjxl", "-distance", "0", "-f", "image2"]),
                    _ => run(magick, &[source.as_os_str(), sample.as_os_str()]),
                };
            if !made {
                skipped(&format!("{decoder}, or an encoder for the .{extension} sample, is not installed"));
                continue;
            }
            std::fs::set_permissions(&sample, std::fs::Permissions::from_mode(0o600)).unwrap();

            let thumbnail = crate::common::thumbnail_maker::generate_whole_thumbnail_data(&sample, extension)
                .await
                .unwrap_or_else(|| panic!("a thumbnail of the .{extension}"));
            let thumbnail = crate::common::thumbnail::decode_image(&thumbnail).unwrap();
            assert_eq!(thumbnail.width() * 3, thumbnail.height() * 4, "the whole .{extension}");

            let png = dir.path().join(format!("full-{extension}.png"));
            crate::services::photo_derivatives::write_full_png(&sample, extension, &png)
                .unwrap_or_else(|error| panic!("the full PNG of the .{extension}: {error}"));
            let full = image::open(&png).unwrap().to_rgb8();
            assert_eq!(full.dimensions(), (64, 48), ".{extension}");
            // As bright as the source (OpenEXR is linear light, the PNG sRGB),
            // within what the lossy encoders and DDS's blocks move.
            let like_the_source = |picture: &image::RgbImage, what: &str| {
                assert_eq!(picture.dimensions(), (64, 48), "{label}: {what}");
                for x in [0, 32, 63] {
                    let (got, want) = (picture.get_pixel(x, 24), rgb.get_pixel(x, 24));
                    for channel in 0..3 {
                        let diff = (i32::from(got[channel]) - i32::from(want[channel])).abs();
                        assert!(diff <= 24, "{label} ({what}) at x={x}: {got:?} for {want:?}");
                    }
                }
            };
            like_the_source(&full, "the full PNG");

            // The conversion job: decoded first, then ffmpeg makes a JPEG of it.
            use crate::services::user_jobs::{conversion, upscale, JobState, Output, Work};
            let work = Work::Conversion(conversion::Conversion {
                source: crate::storage::local_read::LocalRead::at(sample.clone()),
                media_type: "image",
                source_extension: extension.to_string(),
                target: conversion::Target::Preset { format: "jpg".to_string(), options: None },
            });
            let job = manager.start(7, Some(format!("sample.{extension}")), work, Output::one("out.jpg".to_string(), crate::common::metadata::ROOT_INODE, false)).unwrap();
            let done = until_over(&manager, &job.id).await;
            assert_eq!(done.state, JobState::Completed, "{label}: the conversion: {:?}", done.error);
            let (served, _) = manager.download(&job.id, 0).unwrap();
            like_the_source(&image::open(&served).unwrap().to_rgb8(), "converted to JPEG");

            // The upscale: the router is given a PNG of the picture.
            let before = router.uploads().len();
            let work = upscale::Upscale::new(std::sync::Arc::new(crate::storage::local_read::LocalRead::at(sample.clone())), format!("sample.{extension}"), "x2".to_string(), router.client());
            let job = manager.start(7, Some(format!("sample.{extension}")), Work::Upscale(work), Output::one("up.png".to_string(), crate::common::metadata::ROOT_INODE, false)).unwrap();
            let done = until_over(&manager, &job.id).await;
            assert_eq!(done.state, JobState::Completed, "{label}: the upscale: {:?}", done.error);
            let sent = router.uploads();
            assert_eq!(sent.len(), before + 1, "{label}: one input sent");
            like_the_source(&image::load_from_memory(&sent[before]).unwrap().to_rgb8(), "the upscaler's input");
        }
    }

    async fn until_over(manager: &std::sync::Arc<crate::services::user_jobs::UserJobManager>, id: &str) -> crate::services::user_jobs::UserJob {
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        loop {
            let job = manager.get(id, 7, false).unwrap();
            if job.state.is_over() {
                return job;
            }
            assert!(std::time::Instant::now() < deadline, "the job never ended");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}
