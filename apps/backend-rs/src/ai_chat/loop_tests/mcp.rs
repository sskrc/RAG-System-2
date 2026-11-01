//! What of an MCP server's result is filed in the conversation, which is the
//! backend's: the pictures and the sounds go through the server's converter and
//! its pools (the MCP host itself is the harness's, `mcp::server_free_tests`).

#![allow(unused_imports)]
use crate::ai_chat::*;
use ai_harness::testing::probe::{call, Probe};
use rag_core::tool_policy::ToolPolicy;

#[cfg(test)]
mod filing_tests {
    use super::*;

    /// Tests that start servers run one at a time: they share a process's
    /// environment.
    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn imagemagick_installed() -> bool {
        let found = crate::common::imagemagick::PROGRAMS.iter().any(|program| crate::common::converter::installed(program));
        if !found {
            crate::common::converter::skipped("ImageMagick is not installed");
        }
        found
    }

    /// A tool's picture and sound are filed in the conversation, the picture
    /// as the converter's copy and not the server's bytes, and the sound under
    /// the type its bytes say; the raw result carries no base64, the model is
    /// told where they are, and a picture that does not convert is left out.
    #[tokio::test]
    async fn a_pictures_and_sounds_of_a_result_are_filed_in_the_conversation() {
        if !imagemagick_installed() {
            return;
        }
        let _alone = ONE_AT_A_TIME.lock().await;
        const OWNER: u32 = 2000;
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let (turn, _, _) =
            crate::ai_chat::chat_files::test_conversation(&state, OWNER, ("memo.txt", "text/plain", b"hi"), ("chart.png", "image/png", b"png")).await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        let file_to = FileTo::of_turn(&turn);
        let sink = McpSink { state: &state, file_to: Some(&file_to), models: None };

        let result = host.call_tool(&ToolPolicy::default(), Some(&sink), "mcp__probe__snap", json!({})).await.unwrap();
        let files = generated_of(&result);
        assert_eq!(files.len(), 2, "{files:?} {}", result.content);
        let (image, sound) = (&files[0], &files[1]);
        assert_eq!((image["kind"].as_str(), image["mime"].as_str(), image["name"].as_str()), (Some("image"), Some("image/jpeg"), Some("mcp-image-1.jpg")));
        assert_eq!((sound["kind"].as_str(), sound["mime"].as_str(), sound["name"].as_str()), (Some("document"), Some("audio/wav"), Some("mcp-audio-1.wav")));
        // What is on disk is the converter's JPEG, and the sound's own bytes.
        let session = Some(turn.session_id.as_str());
        let stored = |file: &Value| std::fs::read(ai_harness::chat_lookup::resolve(&state, OWNER, session, file["id"].as_str().unwrap()).unwrap().path).unwrap();
        assert!(stored(image).starts_with(&[0xFF, 0xD8, 0xFF]), "not a JPEG the converter wrote");
        assert!(stored(sound).starts_with(b"RIFF"));
        // The model reads where they are, the text first; and not the bytes.
        assert!(result.content.starts_with("snap"), "{}", result.content);
        for file in &files {
            assert!(result.content.contains(&format!("chat:{}", file["id"].as_str().unwrap())), "{}", result.content);
        }
        assert!(result.llm_images.is_empty(), "no row was asked: nothing is shown");
        let raw = result.raw.as_ref().unwrap().to_string();
        assert!(!raw.contains("iVBOR") && !raw.contains("UklGR"), "base64 in the raw result: {raw}");
        assert!(!result.operation_result.as_ref().unwrap().to_string().contains("iVBOR"));
        assert!(matches!(&result.payload, ToolPayload::Generated(_)), "the call's card lists the files");

        // A picture that does not convert is told, and nothing is filed for it.
        let broken = host.call_tool(&ToolPolicy::default(), Some(&sink), "mcp__probe__broken", json!({})).await.unwrap();
        assert!(generated_of(&broken).is_empty());
        assert!(broken.content.contains("変換できなかった"), "{}", broken.content);

        // With no message to put them under, there is nothing to file.
        let loose = McpSink { state: &state, file_to: None, models: None };
        let none = host.call_tool(&ToolPolicy::default(), Some(&loose), "mcp__probe__snap", json!({})).await.unwrap();
        assert!(generated_of(&none).is_empty());
        // And with no sink at all, they are told as left out, not dropped silently.
        let bare = host.call_tool(&ToolPolicy::default(), None, "mcp__probe__snap", json!({})).await.unwrap();
        assert!(bare.content.contains("取り込めません"), "{}", bare.content);
        host.close_all().await;
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The types of a sound are the bytes' own, whatever the server said.
    #[test]
    fn a_sound_is_known_by_its_bytes() {
        assert_eq!(sniff_audio(b"RIFF\x00\x00\x00\x00WAVEfmt "), Some(("audio/wav", "wav")));
        assert_eq!(sniff_audio(b"OggS\x00"), Some(("audio/ogg", "ogg")));
        assert_eq!(sniff_audio(b"ID3\x04"), Some(("audio/mpeg", "mp3")));
        assert_eq!(sniff_audio(&[0xFF, 0xFB, 0x90]), Some(("audio/mpeg", "mp3")));
        assert_eq!(sniff_audio(&[0xFF, 0xF1, 0x50]), Some(("audio/aac", "aac")));
        assert_eq!(sniff_audio(b"\x00\x00\x00\x20ftypM4A "), Some(("audio/mp4", "m4a")));
        // A page, a script and a picture are not sounds, whatever they are called.
        for other in [&b"<html>"[..], b"<svg xmlns", b"#!/bin/sh", b"\x89PNG\r\n\x1a\n", b""] {
            assert_eq!(sniff_audio(other), None, "{other:?}");
        }
    }
    /// A card that is clicked runs on the open connection too, and what its
    /// result carries goes under the card's message: the outcome lists the
    /// files, and tells the model where they are.
    #[tokio::test]
    async fn a_card_that_is_run_files_the_result_under_its_message() {
        if !imagemagick_installed() {
            return;
        }
        let _alone = ONE_AT_A_TIME.lock().await;
        const OWNER: u32 = 2000;
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let (turn, _, _) =
            crate::ai_chat::chat_files::test_conversation(&state, OWNER, ("memo.txt", "text/plain", b"hi"), ("chart.png", "image/png", b"png")).await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(true), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        let asked = call(&host, "snap").await.unwrap();
        let card = asked.pending_operation.clone().expect("a card");
        assert_eq!(probe.count("call:"), 0, "nothing runs before the click");
        let file_to = FileTo::of_turn(&turn);
        let sink = McpSink { state: &state, file_to: Some(&file_to), models: None };
        let outcome = host.execute_operation(&ToolPolicy::default(), card, Some(&sink)).await.unwrap();
        let generated = outcome["generated"].as_array().unwrap();
        assert_eq!(generated.len(), 2, "{outcome}");
        let context = outcome["context"].as_str().unwrap();
        assert!(context.contains(&format!("chat:{}", generated[0]["id"].as_str().unwrap())), "{context}");
        assert!(context.contains("open_original_file"), "{context}");
        assert_eq!(probe.count("start"), 1, "the click used the connection the list opened");
        host.close_all().await;
        let _ = std::fs::remove_dir_all(pool);
    }
    /// A picture is shown to the model when the turn's row takes images (the
    /// converter's copy, as `open_original_file` shows it), and only then;
    /// the sound is never given to it.
    #[tokio::test]
    async fn a_picture_is_shown_to_a_row_that_takes_images() {
        if !imagemagick_installed() {
            return;
        }
        let _alone = ONE_AT_A_TIME.lock().await;
        const OWNER: u32 = 2000;
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let row = |id: &str, images: bool| json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu1", "model": "m", "id": id, "images": images});
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&json!([row("sees", true), row("blind", false)]).to_string()));
        state.app.settings.save(&config).unwrap();
        let (turn, _, _) =
            crate::ai_chat::chat_files::test_conversation(&state, OWNER, ("memo.txt", "text/plain", b"hi"), ("chart.png", "image/png", b"png")).await;
        let probe = Probe::new();
        let host = Arc::new(McpHost::with_config(probe.config(false), Duration::from_secs(60)));
        host.tool_definitions(&ToolPolicy::default()).await;
        let file_to = FileTo::of_turn(&turn);

        let sees = TurnModels::resolve(&state, Some("sees")).unwrap();
        let sink = McpSink { state: &state, file_to: Some(&file_to), models: Some(&sees) };
        let result = host.call_tool(&ToolPolicy::default(), Some(&sink), "mcp__probe__snap", json!({})).await.unwrap();
        assert_eq!(result.llm_images.len(), 1, "{}", result.content);
        let shown = BASE64_STANDARD.decode(&result.llm_images[0]).unwrap();
        assert!(shown.starts_with(&[0xFF, 0xD8, 0xFF]), "the model is given the converter's copy");
        assert!(result.content.contains("直接添付"), "{}", result.content);
        assert_eq!(generated_of(&result).len(), 2, "and it is on the screen too");

        let blind = TurnModels::resolve(&state, Some("blind")).unwrap();
        let sink = McpSink { state: &state, file_to: Some(&file_to), models: Some(&blind) };
        let result = host.call_tool(&ToolPolicy::default(), Some(&sink), "mcp__probe__snap", json!({})).await.unwrap();
        assert!(result.llm_images.is_empty());
        assert!(result.content.contains("open_original_file"), "{}", result.content);
        host.close_all().await;
        let _ = std::fs::remove_dir_all(pool);
    }
}
