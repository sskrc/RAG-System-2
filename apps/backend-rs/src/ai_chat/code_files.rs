//! The user's storage as `run_code` is given it (`ports` `CodeFiles`): a file
//! read as `read_file` reads it, and the save of what a run made, after the
//! user's click.

use super::*;

/// The storage of the server, for the sandbox of the chat.
pub(super) struct ServerCodeFiles {
    pub(super) app: AppContext,
    pub(super) chat: Arc<ServerState>,
}

impl ServerCodeFiles {
    /// The server's side of the chat, over the loop's handles.
    fn server(&self, state: &ChatContext) -> ServerChat {
        ServerChat::over(state, &self.app, &self.chat)
    }
}

#[async_trait::async_trait]
impl CodeFiles for ServerCodeFiles {
    async fn open_input(&self, state: &ChatContext, uid: u32, target: &str) -> Result<CodeInput, String> {
        let state = self.server(state);
        let inode = resolve_inode_by_path(&state, target, uid).await?;
        if inode.kind == FileKind::Directory {
            return Err(format!("{target} はディレクトリです。ファイルを指定してください"));
        }
        // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
        let held = state.app.files.read(&inode).ok().ok_or_else(|| format!("{target} の実体が見つかりません"))?;
        let path = held.path().to_path_buf();
        Ok(CodeInput { name: inode.name.clone(), size: inode.size, path, held: Some(Box::new(held)) })
    }

    async fn check_save(&self, state: &ChatContext, uid: u32, parent_path: &str, names: &[String]) -> Result<(), String> {
        let state = self.server(state);
        let parent = resolve_inode_by_path(&state, parent_path, uid).await?;
        if parent.kind != FileKind::Directory {
            return Err(format!("{parent_path} はディレクトリではありません"));
        }
        if !check_writable(&state.app, &parent, uid) {
            return Err("Write access denied".to_string());
        }
        for name in names {
            if matches!(state.app.metadata.lookup(parent.id, name), Ok(Some(_))) {
                return Err(format!(
                    "保存先に同名ファイルが既にあります: {}/{name}。コード側で別の名前にしてください",
                    parent_path.trim_end_matches('/')
                ));
            }
        }
        Ok(())
    }

    async fn save(&self, state: &ChatContext, uid: u32, parent_path: &str, files: &[Value]) -> Result<Vec<Value>, String> {
        let state = self.server(state);
        let parent = resolve_inode_by_path(&state, parent_path, uid).await?;
        if parent.kind != FileKind::Directory {
            return Err(format!("{parent_path} はディレクトリではありません"));
        }
        let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Chat);

        let mut uploaded = Vec::new();
        for file in files {
            let attachment_id = field_str(file, "id").unwrap_or("");
            let Some((session_id, row)) = state.app.ai_chat_store.get_attachment(attachment_id, uid).map_err(|error| error.to_string())? else {
                return Err("成果物が見つかりません (会話が消えたか、期限切れです)".to_string());
            };
            let source = state
                .app
                .storage
                .ai_chat_attachment_paths(&session_id, &row.id)
                .into_iter()
                .find(|path| path.exists())
                .ok_or_else(|| "成果物の実体が見つかりません".to_string())?;
            let plan = state.app.files.plan_create(&ctx, parent.id, &row.name, false).map_err(|error| match error {
                crate::common::fs_error::FsError::AlreadyExists { .. } => {
                    format!("保存先に同名ファイルが既にあります: {}/{}", parent_path.trim_end_matches('/'), row.name)
                }
                other => other.to_string(),
            })?;
            // The attachment stays with the conversation: copied, not moved.
            let imported = state
                .app
                .files
                .commit_create(&ctx, &plan, crate::fsops::Origin::Kept(&source))
                .await
                .map_err(|error| error.to_string())?
                .inode;
            let path_str = state
                .app
                .metadata
                .full_path(imported.id)
                .unwrap_or_else(|_| format!("{}/{}", parent_path.trim_end_matches('/'), row.name));
            uploaded.push(json!({
                "path": path_str,
                "filename": row.name,
                "uuid": imported.file_uuid,
                "size": imported.size,
                "is_dir": false,
            }));
        }
        Ok(uploaded)
    }
}
