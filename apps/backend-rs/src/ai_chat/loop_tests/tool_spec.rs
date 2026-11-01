//! The tests of `ai_harness::tool_spec`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::ai_services::Family;
use rag_core::config::LlmModel;
use rag_core::settings::Settings;
use rag_core::tool_policy::{ToolPolicy, ToolProvider as P};

#[cfg(test)]
mod tests {
    use super::*;

    fn everything_on(state: &ServerChat) -> Vec<ToolDef> {
        let mut settings = (*state.settings.current()).clone();
        settings.photo_explorer_enabled = true;
        settings.media_conversion_enabled = true;
        settings.image_upscale_enabled = true;
        settings.code_sandbox_enabled = true;
        settings.ai_chat_ytdlp_enabled = true;
        settings.ai_chat_http_request_enabled = true;
        let rows = TurnModels::for_test(state);
        let mut two = rows.rows().to_vec();
        two.push(LlmModel { id: "second".to_string(), group: "gpu2".to_string(), ..rows.row().clone() });
        let offer = Offer::new(&settings, &state.liveness, &two);
        all_specs().iter().map(|spec| (spec.definition)(&offer)).collect()
    }

    /// The table is what the chat offers: each row's definition has the
    /// row's name, and no two rows share one.
    #[test]
    fn each_row_defines_the_tool_it_names() {
        let state = crate::api::test_support::test_chat();
        let defs = everything_on(&state);
        let specs = all_specs();
        assert_eq!(defs.len(), specs.len());
        for (spec, def) in specs.iter().zip(&defs) {
            assert_eq!(def.name, spec.name);
            assert!(own_index().spec(&def.name).is_some(), "{}", spec.name);
        }
        let mut names = defs.iter().map(|def| def.name.as_str()).collect::<Vec<_>>();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), Tool::ALL.len() + FileTool::ALL.len() + MediaTool::ALL.len());
        // The table and the apps share no name: a name is one tool.
        assert!(Tool::ALL.iter().all(|tool| FileTool::named(tool.name()).is_none() && MediaTool::named(tool.name()).is_none()));
        assert!(MediaTool::ALL.iter().all(|tool| FileTool::named(tool.name()).is_none()));
    }

    /// Every argument a card shows is one the tool offers; the body
    /// arguments the loop guard leaves out are the edit tools' own and the
    /// generators' (their prompts).
    #[test]
    fn the_shown_arguments_are_in_the_schema() {
        let state = crate::api::test_support::test_chat();
        let defs = everything_on(&state);
        for (spec, def) in all_specs().iter().zip(&defs) {
            let properties = def.parameters["properties"].as_object().unwrap_or_else(|| panic!("{} has no properties", spec.name));
            if let Detail::Args(shown) = spec.detail {
                for arg in shown {
                    assert!(properties.contains_key(*arg), "{}: {arg} is shown but not offered", spec.name);
                }
            }
            if !spec.body.is_empty() {
                assert!(matches!(spec.class, ToolClass::EditText | ToolClass::Outbound), "{}", spec.name);
            }
            assert_eq!(spec.job.is_some(), spec.class == ToolClass::Outbound, "{}: a card that starts a job says which", spec.name);
        }
    }

    /// With every switch on, the chat offers the whole table, in its order;
    /// one row is enough for `task` (chat-features-2026-10-22.md L).
    #[tokio::test]
    async fn the_chat_offers_the_table() {
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.photo_explorer_enabled = Some(true);
        config.media_conversion_enabled = Some(true);
        config.image_upscale_enabled = Some(true);
        config.code_sandbox_enabled = Some(true);
        config.ai_chat_ytdlp_enabled = Some(true);
        config.ai_chat_http_request_enabled = Some(true);
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "a", "id": "a"});
        // The generators are offered where a row serves them.
        let image = json!({"service": "image-gen", "url": "http://127.0.0.1:9", "group": "remote1"});
        let music = json!({"service": "music-gen", "url": "http://127.0.0.1:9", "group": "remote2"});
        let separation = json!({"service": "separator", "url": "http://127.0.0.1:9", "group": "remote3"});
        let turbo = json!({"service": "yue2-turbo", "url": "http://127.0.0.1:9", "group": "remote4"});
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&json!([local, image, music, separation, turbo]).to_string()));
        state.app.settings.save(&config).unwrap();
        let models = TurnModels::resolve(&state, None).unwrap();
        let offered = build_tool_definitions(&state, Some(&models), &own_index()).await;
        let names = offered.iter().map(|def| def.name.as_str()).collect::<Vec<_>>();
        // Upscaling is offered where realesrgan-ncnn-vulkan is installed.
        let installed = crate::common::image_upscale::installed();
        // What the turn's own app (the media) offers, then the harness's table.
        let media_host = MediaHost::for_card(&state, 1000);
        use ai_harness::HostTools;
        let offered_media = media_host.tools().into_iter().map(|spec| spec.name).collect::<Vec<_>>();
        let table = MediaTool::ALL
            .iter()
            .filter(|tool| installed || **tool != MediaTool::ImageUpscale)
            .map(|tool| tool.name())
            .chain(Tool::ALL.iter().map(|tool| tool.name()))
            .collect::<Vec<_>>();
        let names = offered_media.iter().map(String::as_str).chain(names).collect::<Vec<_>>();
        assert_eq!(names, table);
        // Off by default: without the admin's switch the tool is not offered.
        let mut config = state.app.settings.stored();
        config.ai_chat_http_request_enabled = Some(false);
        state.app.settings.save(&config).unwrap();
        let off = build_tool_definitions(&state, Some(&models), &own_index()).await;
        assert!(off.iter().all(|def| def.name != HTTP_REQUEST_TOOL));
    }

    /// Every provider of the policy has tools, the table names no other, and
    /// the rows are where the policy's words say they are: the web is what
    /// reaches a site (yt-dlp too), and the turn's own tools are the agent's
    /// (ai-router-2026-11-01.md B1).
    #[test]
    fn every_tool_has_one_of_the_providers() {
        let of = |provider: P| all_specs().into_iter().filter(|spec| spec.provider == provider).map(|spec| spec.name).collect::<Vec<_>>();
        for provider in P::ALL {
            assert!(!of(provider).is_empty(), "{} has no tool", provider.key());
        }
        let sorted = |mut names: Vec<&'static str>| {
            names.sort_unstable();
            names
        };
        assert_eq!(
            sorted(of(P::Web)),
            sorted(vec![WEB_SEARCH_TOOL, HTTP_REQUEST_TOOL, "yt_dlp_search", "yt_dlp_info", "yt_dlp_download", "yt_dlp_download_search"])
        );
        assert_eq!(of(P::Photos), ["photo_search"]);
        assert_eq!(of(P::Code), ["run_code"]);
        assert_eq!(of(P::Agent), [TODO_TOOL_NAME, ASK_USER_TOOL, TASK_TOOL_NAME, TOOL_SEARCH_TOOL]);
        assert_eq!(sorted(of(P::Media)), sorted(vec!["ffmpeg_convert", "image_upscale", "separate_audio", MEDIA_TRANSCRIPT_TOOL, VIDEO_FRAMES_TOOL]));
        assert_eq!(of(P::Generate), ["generate_image", "generate_music", "generate_music_turbo", "cover_music", SIMULATION_TOOL]);
        // The cards that move or save files, and the reads, are the files'.
        for name in ["read_file", "write_file", "delete_file", "save_chat_files", "search_rag"] {
            assert!(of(P::Files).contains(&name), "{name}");
        }
    }

    fn with_policy(state: &ServerChat, switches: impl Fn(&mut Settings), policy: &str) -> Vec<&'static str> {
        let mut settings = (*state.settings.current()).clone();
        settings.photo_explorer_enabled = true;
        settings.media_conversion_enabled = true;
        settings.code_sandbox_enabled = true;
        settings.ai_chat_ytdlp_enabled = true;
        settings.ai_chat_http_request_enabled = true;
        switches(&mut settings);
        settings.ai_tool_policy = serde_json::from_str(policy).unwrap();
        let rows = TurnModels::for_test(state);
        let mut two = rows.rows().to_vec();
        two.push(LlmModel { id: "second".to_string(), group: "gpu2".to_string(), ..rows.row().clone() });
        offered_names(&Offer::new(&settings, &state.liveness, &two))
    }

    /// A provider that is off takes its tools and only its tools; one tool
    /// off takes that tool; a tool's own word beats its provider's.
    #[test]
    fn the_policy_takes_a_provider_or_a_tool_out_of_the_offer() {
        let state = crate::api::test_support::test_chat();
        let all = with_policy(&state, |_| {}, "{}");
        for name in ["run_code", "photo_search", "http_request", "yt_dlp_info", "ffmpeg_convert", "task", "read_file"] {
            assert!(all.contains(&name), "{name} is offered by default");
        }
        let without = |names: &[&str]| all.iter().copied().filter(|name| !names.contains(name)).collect::<Vec<_>>();
        let web = ["web_search", "http_request", "yt_dlp_search", "yt_dlp_info", "yt_dlp_download", "yt_dlp_download_search"];
        assert_eq!(with_policy(&state, |_| {}, r#"{"providers": {"builtin:web": false}}"#), without(&web));
        assert_eq!(with_policy(&state, |_| {}, r#"{"providers": {"builtin:code": false}}"#), without(&["run_code"]));
        assert_eq!(with_policy(&state, |_| {}, r#"{"providers": {"builtin:photos": false}}"#), without(&["photo_search"]));
        assert_eq!(with_policy(&state, |_| {}, r#"{"tools": {"read_file": false}}"#), without(&["read_file"]));
        let one_kept = with_policy(&state, |_| {}, r#"{"providers": {"builtin:web": false}, "tools": {"http_request": true}}"#);
        assert_eq!(one_kept, without(&web.iter().copied().filter(|name| *name != "http_request").collect::<Vec<_>>()));
        // A provider the policy does not name, and one that is not the table's, change nothing.
        assert_eq!(with_policy(&state, |_| {}, r#"{"providers": {"mcp:mail": false}, "tools": {"nothing": false}}"#), all);
    }

    /// The setting's switch is decided first: the policy only takes tools out,
    /// so a tool the switch has taken out is not offered because the policy
    /// says on, and `tool_search` is the one tool the policy cannot take out.
    #[test]
    fn the_switch_comes_before_the_policy() {
        let state = crate::api::test_support::test_chat();
        let off = with_policy(&state, |settings| settings.code_sandbox_enabled = false, r#"{"providers": {"builtin:code": true}, "tools": {"run_code": true}}"#);
        assert!(!off.contains(&"run_code"));
        let on = with_policy(&state, |_| {}, r#"{"providers": {"builtin:code": true}}"#);
        assert!(on.contains(&"run_code"));
        // `task` is the agent's, and with the agent off the search stays: it loads what was offered.
        let agent = with_policy(&state, |_| {}, r#"{"providers": {"builtin:agent": false}}"#);
        assert_eq!(agent.iter().filter(|name| ["task", TODO_TOOL_NAME, ASK_USER_TOOL].contains(name)).count(), 0);
        assert!(agent.contains(&TOOL_SEARCH_TOOL));
        let named = with_policy(&state, |_| {}, r#"{"tools": {"tool_search": false}}"#);
        assert!(named.contains(&TOOL_SEARCH_TOOL));
    }

    /// The screen's table of the tools is the rows': what each does, and the
    /// job its card starts. Made by this test.
    #[test]
    fn the_frontend_types_are_generated_from_the_tools() {
        let class = |class: ToolClass| match class {
            ToolClass::Read => "read",
            ToolClass::EditText => "edit_text",
            ToolClass::ChangeFiles => "change_files",
            ToolClass::Outbound => "outbound",
            ToolClass::WebSearch => "web_search",
            ToolClass::HttpRequest => "http_request",
            ToolClass::Code => "code",
            ToolClass::Delegate => "delegate",
            ToolClass::Bookkeeping => "bookkeeping",
            ToolClass::Ask => "ask",
        };
        let job = |job: ToolJob| match job {
            ToolJob::YtDlp => "yt_dlp",
            ToolJob::Conversion => "conversion",
            ToolJob::Upscale => "upscale",
            ToolJob::Generation => "generation",
            ToolJob::Separation => "separation",
        };
        let mut out = String::from(
            "// Made from apps/backend-rs/src/ai_chat/tool_spec.rs by its test\n\
             // `the_frontend_types_are_generated_from_the_tools`. Not to be edited:\n\
             // run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.\n\n\
             export type ToolClass = 'read' | 'edit_text' | 'change_files' | 'outbound' | 'web_search' | 'http_request' | 'code' | 'delegate' | 'bookkeeping' | 'ask';\n\n\
             export type ToolJob = 'yt_dlp' | 'conversion' | 'upscale' | 'generation' | 'separation';\n\n\
             /** What a tool is for, as a tool policy names it (`mcp:<server>` is an MCP server's). */\n\
             export type ToolProvider = {PROVIDERS};\n\n\
             export interface ChatToolInfo {\n    class: ToolClass;\n    provider: ToolProvider;\n    job?: ToolJob;\n}\n\n\
             /** The chat's built-in tools: what each does, who provides it, and the job its card starts. */\n\
             export const CHAT_TOOLS: Readonly<Record<string, ChatToolInfo>> = {\n",
        )
        .replace("{PROVIDERS}", &P::ALL.iter().map(|provider| format!("'{}'", provider.key())).collect::<Vec<_>>().join(" | "));
        for spec in all_specs() {
            match spec.job {
                Some(started) => out.push_str(&format!("    {}: {{ class: '{}', provider: '{}', job: '{}' }},\n", spec.name, class(spec.class), spec.provider.key(), job(started))),
                None => out.push_str(&format!("    {}: {{ class: '{}', provider: '{}' }},\n", spec.name, class(spec.class), spec.provider.key())),
            }
        }
        out.push_str("};\n");
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../frontend-web/src/types/chatTools.generated.ts");
        if std::env::var_os("RAG_WRITE_GENERATED").is_some() {
            std::fs::write(&path, &out).unwrap();
        }
        let written = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(written == out, "chatTools.generated.ts is not what the tools make: write it again with RAG_WRITE_GENERATED=1 and commit it");
    }

    /// The prompt tells of the tools offered and of no other: the photo
    /// search's lines come with it, and go when the switch takes it out. A
    /// deferred tool is named in one line, and its lines come when it is
    /// loaded (K).
    #[test]
    fn the_prompt_guides_the_tools_offered() {
        let state = crate::api::test_support::test_chat();
        let defs = everything_on(&state);
        let approval = ApprovalPolicy { full_access: false, auto_kinds: Default::default() };
        let mut tools = ToolSet::from_offered(defs.clone(), own_index());
        tools.app = state.own.prompt();
        let with = system_prompt(&tools, language::Language::Ja, &approval, None);
        assert!(with.contains("photo_search の query/queries には"), "{with}");
        assert!(!with.contains("使える model_id は次の候補だけです") && with.contains("  - image_upscale: "), "{with}");
        let call = ToolCall { id: "c".into(), name: TOOL_SEARCH_TOOL.into(), arguments: json!({"query": "image_upscale"}) };
        let loaded = tools.search(&call, 1);
        assert!(loaded.content.contains("使える model_id は次の候補だけです: ") && !loaded.content.contains("{image_upscale_models}"), "{}", loaded.content);
        let without = defs.into_iter().filter(|def| def.name != "photo_search").collect::<Vec<_>>();
        let prompt = system_prompt(&ToolSet::from_offered(without, own_index()), language::Language::Ja, &approval, None);
        assert!(!prompt.contains("photo_search の query/queries には"), "{prompt}");
        assert!(prompt.contains("edit_file_replace, edit_file_lines, write_file"), "the tools that ask first: {prompt}");
    }

    /// The read list, the tools that ask first and the explore set are read
    /// off the rows.
    #[test]
    fn the_lists_are_read_off_the_rows() {
        let reads = all_specs().into_iter().filter(|spec| spec.class == ToolClass::Read).map(|spec| spec.name).collect::<Vec<_>>();
        assert_eq!(
            reads,
            ["search_rag", "search_files", "list_files", "list_chat_files", "read_file", "open_original_file", "inspect_file", GREP_TOOL_NAME, "photo_search", MEDIA_TRANSCRIPT_TOOL, VIDEO_FRAMES_TOOL]
        );
        assert_eq!(
            own_index().asking_first(),
            ["edit_file_replace", "edit_file_lines", "write_file", "move_file", "delete_file", "create_directory", "save_chat_files", "yt_dlp_search", "yt_dlp_info", "yt_dlp_download", "yt_dlp_download_search", "ffmpeg_convert", "image_upscale", "generate_image", "generate_music", "generate_music_turbo", "cover_music", "separate_audio"]
        );
    }
}
