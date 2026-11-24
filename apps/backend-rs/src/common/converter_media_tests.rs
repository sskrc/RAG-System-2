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
}
