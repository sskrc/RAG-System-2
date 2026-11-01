//! The tests of `ai_harness::subagent`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::config::{find_llm_model, LlmModel, RowReach};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::config::LlmProvider;
    use crate::services::liveness::{Liveness, Reach};

    fn row(id: &str, group: &str) -> LlmModel {
        LlmModel {
            id: id.to_string(),
            provider: LlmProvider::Ollama,
            url: "http://127.0.0.1:11434".to_string(),
            group: group.to_string(),
            api_key: None,
            model: format!("{id}-model"),
            label: format!("{id} label"),
            caption: false,
            chat_default: id == "a",
            temperature: None,
            context_length: None,
            images: None,
            confirm_reads: false,
            thinking: None,
            thinking_level: None,
            thinking_levels: Vec::new(),
            thinking_wire: None,
            max_parallel: 1,
            benchmark: true,
        }
    }

    /// SC-59: a task with a child on a row that confirms reads is a card
    /// that shows each prompt and pins the row; one on rows that do not, or
    /// with "always allow" or full access, runs.
    #[test]
    fn a_task_to_a_row_that_confirms_reads_is_a_card() {
        let spec = |prompt: &str| SubagentSpec {
            description: "調べる".to_string(),
            prompt: prompt.to_string(),
            agent: "explore".to_string(),
            model_id: None,
        };
        let mut remote = row("remote", "node2");
        remote.confirm_reads = true;
        let call = ToolCall { id: "c1".into(), name: TASK_TOOL_NAME.into(), arguments: json!({}) };
        let ask = ApprovalPolicy { full_access: false, auto_kinds: HashSet::new() };
        let assignments = vec![(spec("社外秘の本文: ..."), remote.clone()), (spec("other"), row("b", "gpu2"))];
        let card = delegation_card(&call, 2, &assignments, "/", Some("a"), language::Language::Ja, true, &ask).unwrap();
        let pending = card.pending_operation.unwrap();
        assert_eq!(pending["kind"], TASK_DELEGATE_KIND);
        assert!(pending["preview"]["arguments"].as_str().unwrap().contains("社外秘の本文"));
        assert_eq!(pending["arguments"]["arguments"]["tasks"][0]["model_id"], "remote");
        assert_eq!(pending["arguments"]["arguments"]["tasks"][1]["model_id"], "b");

        let local_only = vec![(spec("x"), row("b", "gpu2"))];
        assert!(delegation_card(&call, 2, &local_only, "/", Some("a"), language::Language::Ja, true, &ask).is_none());
        let always = ApprovalPolicy { full_access: false, auto_kinds: HashSet::from(["task_delegate:a+remote".to_string()]) };
        assert_eq!(pending["approval_key"], "task_delegate:a+remote");
        assert!(delegation_card(&call, 2, &assignments, "/", Some("a"), language::Language::Ja, true, &always).is_none());
        // SD-73: not for another parent row, another child row, or the bare kind.
        assert!(delegation_card(&call, 2, &assignments, "/", Some("z"), language::Language::Ja, true, &always).is_some());
        let mut other = row("remote2", "node3");
        other.confirm_reads = true;
        let moved = vec![(spec("x"), other)];
        assert!(delegation_card(&call, 2, &moved, "/", Some("a"), language::Language::Ja, true, &always).is_some());
        let bare = ApprovalPolicy { full_access: false, auto_kinds: HashSet::from([TASK_DELEGATE_KIND.to_string()]) };
        assert!(delegation_card(&call, 2, &assignments, "/", Some("a"), language::Language::Ja, true, &bare).is_some());
        // The approved card's own run makes no card.
        let approved = ApprovalPolicy { full_access: false, auto_kinds: HashSet::from([TASK_DELEGATE_APPROVED.to_string()]) };
        assert!(delegation_card(&call, 2, &assignments, "/", Some("a"), language::Language::Ja, true, &approved).is_none());
        let full = ApprovalPolicy { full_access: true, auto_kinds: HashSet::new() };
        assert!(delegation_card(&call, 2, &assignments, "/", Some("a"), language::Language::Ja, true, &full).is_none());
    }

    #[test]
    fn specs_come_from_tasks_or_top_level_and_default_to_explore() {
        let specs = specs_from_args(&json!({"prompt": "look around", "agent": "build"}), 4).unwrap();
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].agent, "general");
        assert_eq!(specs[0].description, "look around");

        let specs = specs_from_args(&json!({"tasks": [
            {"description": "one", "prompt": "p1"},
            {"description": "two", "prompt": "p2", "agent": "general", "model_id": "b"},
        ]}), 4)
        .unwrap();
        assert_eq!(specs[0].agent, "explore");
        assert_eq!(specs[1].model_id.as_deref(), Some("b"));
        assert!(specs_from_args(&json!({"tasks": []}), 4).is_err());
        assert!(specs_from_args(&json!({"description": "no prompt"}), 4).is_err());
    }

    /// ai-feature-availability-2026-10-27.md: a row whose server was found
    /// down is not offered to the model for a task, nor picked for one, and
    /// asking for it by name says why.
    #[test]
    fn a_row_found_down_is_not_delegated_to() {
        let up = LlmModel { url: "http://127.0.0.1:7".to_string(), ..row("b", "gpu2") };
        let down = LlmModel { url: "http://127.0.0.1:8".to_string(), ..row("c", "gpu3") };
        let models = vec![row("a", "gpu1"), up, down];
        let liveness = Liveness::default();
        liveness.found("ollama", "http://127.0.0.1:8", Reach::Down);
        let ids = |rows: Vec<LlmModel>| rows.into_iter().map(|row| row.id).collect::<Vec<_>>();
        assert_eq!(ids(delegable_rows(&models, Some(&models[0]), &liveness)), ["a", "b"]);
        for index in 0..3 {
            assert_eq!(pick_subagent_row(&models, Some(&models[0]), None, index, &liveness).unwrap().id, "b");
        }
        let error = pick_subagent_row(&models, Some(&models[0]), Some("c"), 0, &liveness).unwrap_err();
        assert!(error.contains("応答していません"), "{error}");
        liveness.found("ollama", "http://127.0.0.1:8", Reach::Up);
        assert_eq!(pick_subagent_row(&models, Some(&models[0]), Some("c"), 0, &liveness).unwrap().id, "c");
    }

    #[test]
    fn row_selection_prefers_another_group_then_another_row() {
        let models = vec![row("a", "gpu1"), row("b", "gpu1"), row("c", "cloud")];
        let parent = &models[0];
        assert_eq!(pick_subagent_row(&models, Some(parent), None, 0, &Liveness::default()).unwrap().id, "c");
        assert_eq!(pick_subagent_row(&models, Some(parent), None, 1, &Liveness::default()).unwrap().id, "b");
        assert_eq!(pick_subagent_row(&models, Some(parent), None, 2, &Liveness::default()).unwrap().id, "c");
        assert_eq!(pick_subagent_row(&models, Some(parent), Some("b"), 0, &Liveness::default()).unwrap().id, "b");
        assert!(pick_subagent_row(&models, Some(parent), Some("zz"), 0, &Liveness::default()).is_err());
        // Only one row: the parent itself, which is offered too.
        let single = vec![row("a", "gpu1")];
        assert_eq!(pick_subagent_row(&single, Some(&single[0]), None, 0, &Liveness::default()).unwrap().id, "a");
        assert!(subagents_available(&single));
        assert!(subagents_available(&models));
        assert!(!subagents_available(&[]));
    }

    fn row_at(id: &str, group: &str, url: &str) -> LlmModel {
        LlmModel {
            provider: LlmProvider::OpenAi,
            url: url.to_string(),
            chat_default: false,
            ..row(id, group)
        }
    }

    /// security-review-2026-10-06.md SR-45: with a local parent, a child
    /// never runs on a hosted API's row, by default or when the model names
    /// it. With the hosted API as the conversation's model, its rows are
    /// usable; another provider's still are not.
    #[test]
    fn a_task_stays_on_rows_the_user_already_sends_to() {
        let models = vec![
            row("local", "gpu1"),
            row_at("node", "remote1", "http://100.119.12.1:8080/v1"),
            row_at("cloud", "cloud", "https://api.openai.com/v1"),
            row_at("cloud-mini", "cloud", "https://api.openai.com/v1"),
            row_at("other-cloud", "cloud2", "https://api.example-llm.com/v1"),
        ];
        let local = &models[0];
        for index in 0..6 {
            let picked = pick_subagent_row(&models, Some(local), None, index, &Liveness::default()).unwrap();
            assert!(matches!(picked.id.as_str(), "local" | "node"), "{index}: {}", picked.id);
        }
        let error = pick_subagent_row(&models, Some(local), Some("cloud"), 0, &Liveness::default()).unwrap_err();
        assert!(error.contains("外部の API"), "{error}");
        assert_eq!(pick_subagent_row(&models, Some(local), Some("node"), 0, &Liveness::default()).unwrap().id, "node");
        let ids = |rows: Vec<LlmModel>| rows.into_iter().map(|row| row.id).collect::<Vec<_>>();
        assert_eq!(ids(delegable_rows(&models, Some(local), &Liveness::default())), ["local", "node"]);

        let cloud = &models[2];
        assert_eq!(
            pick_subagent_row(&models, Some(cloud), Some("cloud-mini"), 0, &Liveness::default()).unwrap().id,
            "cloud-mini"
        );
        assert!(pick_subagent_row(&models, Some(cloud), Some("other-cloud"), 0, &Liveness::default()).is_err());
        assert_eq!(ids(delegable_rows(&models, Some(cloud), &Liveness::default())), ["local", "node", "cloud", "cloud-mini"]);

        // A local row and a hosted API's row: a child of the local row runs
        // on the local row, never on the API.
        let pair = vec![row("local", "gpu1"), row_at("cloud", "cloud", "https://api.openai.com/v1")];
        assert_eq!(ids(delegable_rows(&pair, Some(&pair[0]), &Liveness::default())), ["local"]);
        assert!(subagents_available(&delegable_rows(&pair, Some(&pair[0]), &Liveness::default())));
        assert!(subagents_available(&delegable_rows(&pair, Some(&pair[1]), &Liveness::default())));
    }

    #[test]
    fn task_definition_lists_the_rows() {
        let def = task_tool_definition(&[row("a", "gpu1"), row("b", "cloud")], 4);
        assert_eq!(def.name, TASK_TOOL_NAME);
        assert!(def.description.contains("a = a label [gpu1]"));
        assert!(def.description.contains("b = b label [cloud]"));
    }

    /// ai-router-2026-11-01.md A4: how many tasks a call may name is the
    /// setting, in the definition the model reads and in the check of the
    /// call alike.
    #[test]
    fn the_number_of_tasks_is_the_setting() {
        let tasks = |count: usize| json!({"tasks": (0..count).map(|index| json!({"prompt": format!("p{index}")})).collect::<Vec<_>>()});
        assert_eq!(specs_from_args(&tasks(2), 2).unwrap().len(), 2);
        assert!(specs_from_args(&tasks(3), 2).unwrap_err().contains("2 件まで"));
        assert_eq!(specs_from_args(&tasks(8), 8).unwrap().len(), 8);

        let def = task_tool_definition(&[row("a", "gpu1"), row("b", "cloud")], 6);
        assert!(def.description.contains("最大 6 件"), "{}", def.description);
        assert_eq!(def.parameters["properties"]["tasks"]["maxItems"], 6, "{}", def.parameters);

        let settings = crate::common::settings::Settings::default();
        assert_eq!(settings.ai_chat_max_parallel_subagents, 4);
    }
}
