//! The tests of `ai_harness::run_code`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use ai_harness::code_sandbox::{
    preflight, queue_wait, run_python, safe_file_name, sandbox_gate,
    SandboxInput, SandboxLimits, SandboxRun,
};

#[cfg(test)]
mod figure_tests {
    use super::*;
    use crate::common::code_sandbox::SandboxOutput;

    fn output(name: &str, mime: &str, bytes: Vec<u8>) -> SandboxOutput {
        SandboxOutput { name: name.to_string(), mime: mime.to_string(), bytes }
    }

    /// SD-22: a figure the model's own code wrote is not handed on as it
    /// is. What is not an image, whatever its name and type say, is left
    /// on the screen; what is one goes as the converter's JPEG, not as the
    /// bytes the sandbox wrote. An SVG is not a figure for the model.
    #[tokio::test]
    async fn the_model_is_shown_a_converted_copy_of_a_figure() {
        let fake = output("chart.png", "image/png", b"\x89PNG\r\n\x1a\nnot really a picture".to_vec());
        let svg = output("chart.svg", "image/svg+xml", b"<svg/>".to_vec());
        let text = output("note.txt", "text/plain", b"hello".to_vec());
        let (images, skipped) = figure_copies_for_model(&crate::api::test_support::test_chat(), &[fake, svg, text]).await;
        assert!(images.is_empty(), "{images:?}");
        assert_eq!(skipped, 1);

        if !crate::common::imagemagick::PROGRAMS.iter().any(|program| crate::common::converter::installed(program)) {
            crate::common::converter::skipped("ImageMagick is not installed");
            return;
        }
        let image = image::RgbImage::from_fn(64, 48, |x, y| image::Rgb([x as u8, y as u8, 7]));
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let png = png.into_inner();
        let (images, skipped) = figure_copies_for_model(&crate::api::test_support::test_chat(), &[output("chart.png", "image/png", png.clone())]).await;
        assert_eq!(skipped, 0);
        let copy = BASE64_STANDARD.decode(&images[0]).unwrap();
        assert!(copy.starts_with(&[0xff, 0xd8]), "a JPEG the converter wrote");
        assert_ne!(copy, png);
    }
}

#[cfg(test)]
mod chat_file_tests {
    use super::*;
    use crate::ai_chat::chat_files::{reference, test_conversation};

    const USER: u32 = 2000;

    /// A file of the conversation is an input to the code as a path of the
    /// storage is: copied into the sandbox's directory under its name. Only
    /// the conversation's own: another conversation's, another user's and a
    /// call outside any conversation are refused.
    #[tokio::test]
    async fn a_file_of_the_conversation_is_an_input_of_the_code() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let (turn, sent, made) = test_conversation(&state, USER, ("売上.csv", "text/csv", b"a,b\n1,2\n"), ("chart.png", "image/png", b"png")).await;
        let (_, other, _) = test_conversation(&state, USER, ("other.csv", "text/csv", b"x"), ("y.png", "image/png", b"y")).await;
        let limits = ai_harness::Deployment::sandbox(&crate::ai_chat::deployment_env::ENV_DEPLOYMENT).limits;
        let session = Some(turn.session_id.as_str());
        let (inputs, notes) = collect_inputs(&state, USER, session, &[reference(&sent), reference(&made)], &limits).await.unwrap();
        assert_eq!(inputs.iter().map(|input| input.name.as_str()).collect::<Vec<_>>(), ["売上.csv", "chart.png"]);
        assert_eq!(inputs[0].bytes, b"a,b\n1,2\n");
        assert_eq!(notes.len(), 2);
        let error = collect_inputs(&state, USER, session, &[reference(&other)], &limits).await.err().expect("refused");
        assert!(error.contains("この会話のファイルではありません"), "{error}");
        assert!(collect_inputs(&state, 3000, session, &[reference(&sent)], &limits).await.is_err(), "another user's");
        assert!(collect_inputs(&state, USER, None, &[reference(&sent)], &limits).await.is_err(), "no conversation");
        let _ = std::fs::remove_dir_all(pool);
    }
}
