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
        for name in ["run_code", "photo_search", "http_request", "task", "read_file"] {
            assert!(all.contains(&name), "{name} is offered by default");
        }
        let without = |names: &[&str]| all.iter().copied().filter(|name| !names.contains(name)).collect::<Vec<_>>();
        let web = ["web_search", "http_request"];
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
        // The tools AI-Router runs (its media and generation tools, and yt-dlp)
        // are not rows of this side, but the screen tells them by this table too:
        // the name it shows, how its card is drawn, the job a card follows.
        let routers: [(&str, &str, &str, Option<&str>); 13] = [
            ("yt_dlp_search", "outbound", "builtin:web", Some("yt_dlp")),
            ("yt_dlp_info", "outbound", "builtin:web", Some("yt_dlp")),
            ("yt_dlp_download", "outbound", "builtin:web", Some("yt_dlp")),
            ("yt_dlp_download_search", "outbound", "builtin:web", Some("yt_dlp")),
            ("ffmpeg_convert", "outbound", "builtin:media", Some("conversion")),
            ("image_upscale", "outbound", "builtin:media", Some("upscale")),
            ("generate_image", "outbound", "builtin:generate", Some("generation")),
            ("generate_music", "outbound", "builtin:generate", Some("generation")),
            ("generate_music_turbo", "outbound", "builtin:generate", Some("generation")),
            ("cover_music", "outbound", "builtin:generate", Some("generation")),
            ("separate_audio", "outbound", "builtin:media", Some("separation")),
            ("media_transcript", "read", "builtin:media", None),
            ("video_frames", "read", "builtin:media", None),
        ];
        let line = |name: &str, class: &str, provider: &str, job: Option<&str>| match job {
            Some(job) => format!("    {name}: {{ class: '{class}', provider: '{provider}', job: '{job}' }},\n"),
            None => format!("    {name}: {{ class: '{class}', provider: '{provider}' }},\n"),
        };
        let own = all_specs();
        let files = FileTool::ALL.len();
        for (at, spec) in own.iter().enumerate() {
            if at == files {
                for (name, class, provider, job) in routers {
                    out.push_str(&line(name, class, provider, job));
                }
            }
            match spec.job {
                Some(started) => out.push_str(&format!("    {}: {{ class: '{}', provider: '{}', job: '{}' }},\n", spec.name, class(spec.class), spec.provider.key(), job(started))),
                None => out.push_str(&format!("    {}: {{ class: '{}', provider: '{}' }},\n", spec.name, class(spec.class), spec.provider.key())),
            }
        }
        out.push_str("};\n");
        crate::common::source_scan::settle_generated(crate::common::source_scan::GeneratedHome::AiTypes, "chatTools.generated.ts", &out);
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
        assert!(!with.contains("使える model_id は次の候補だけです"), "{with}");
        let without = defs.into_iter().filter(|def| def.name != "photo_search").collect::<Vec<_>>();
        let prompt = system_prompt(&ToolSet::from_offered(without, own_index()), language::Language::Ja, &approval, None);
        assert!(!prompt.contains("photo_search の query/queries には"), "{prompt}");
        assert!(prompt.contains("edit_file_replace, edit_file_lines, write_file"), "the tools that ask first: {prompt}");
    }

}
