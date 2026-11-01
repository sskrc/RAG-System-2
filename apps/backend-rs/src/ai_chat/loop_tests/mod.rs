//! The tests of what moved to `ai_harness` that need the server around them (the
//! stores, the pools, the tree): they run here, through the harness's public
//! items (`use crate::ai_chat::*`).

pub mod agent_step;
pub mod approval;
pub mod ask_user;
pub mod followup;
pub mod host_tools;
pub mod http_request;
pub mod llm_calls;
pub mod loop_guard;
pub mod mcp;
pub mod prompt;
pub mod run_code;
pub mod schema;
pub mod searxng;
pub mod simulation;
pub mod subagent;
pub mod todo_tool;
pub mod tool_set;
pub mod tool_spec;
pub mod trace;
pub mod turn_loop;
