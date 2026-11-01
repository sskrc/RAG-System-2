//! The tests of `ai_harness::todo_tool`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_ids_statuses_and_rejects_bad_input() {
        let todos = normalize_todos(&json!({"todos": [
            {"content": " read the file ", "status": "In-Progress"},
            {"id": "x", "content": "edit", "status": "pending", "priority": "HIGH"},
        ]}))
        .unwrap();
        assert_eq!(todos[0]["id"], "t1");
        assert_eq!(todos[0]["content"], "read the file");
        assert_eq!(todos[0]["status"], "in_progress");
        assert_eq!(todos[1]["id"], "x");
        assert_eq!(todos[1]["priority"], "high");
        assert!(normalize_todos(&json!({"todos": [{"content": "", "status": "pending"}]})).is_err());
        assert!(normalize_todos(&json!({"todos": [{"content": "a", "status": "done"}]})).is_err());
        assert!(normalize_todos(&json!({})).is_err());
        assert!(todo_summary(&todos).contains("2 件"));
    }
}
