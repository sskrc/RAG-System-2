//! Attachments: added to a message, listed as the conversation's files,
//! found for the one who may read them, and how many bytes a user's hold.

use super::*;

impl AiChatStore {
    // ---------------------------------------------------------------
    // Attachments
    // ---------------------------------------------------------------

    pub fn add_attachment(
        &self,
        message_id: &str,
        position: i64,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
        truncated: bool,
        preview: Option<&str>,
    ) -> StoreResult<String> {
        self.add_attachment_as(&new_id(), message_id, position, kind, name, mime, size, truncated, preview)
    }

    /// [`Self::add_attachment`] under an id the caller made: the id the
    /// model was told in the turn's prompt, before the row existed
    /// (chat-files-2026-10-30.md).
    pub fn add_attachment_as(
        &self,
        id: &str,
        message_id: &str,
        position: i64,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
        truncated: bool,
        preview: Option<&str>,
    ) -> StoreResult<String> {
        self.insert_attachment(
            id,
            message_id,
            Some(position),
            kind,
            name,
            mime,
            size,
            truncated,
            preview,
        )
    }

    /// An attachment after whatever the message already has.
    ///
    /// For what a tool leaves on the assistant message (`run_code`'s charts,
    /// `video_frames`' stills): one turn can call such a tool several times,
    /// and numbering each call's files from 0 hit `UNIQUE(message_id,
    /// position)` on the second call.
    pub fn append_attachment(
        &self,
        message_id: &str,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
    ) -> StoreResult<String> {
        self.insert_attachment(&new_id(), message_id, None, kind, name, mime, size, false, None)
    }

    /// [`Self::append_attachment`] under an id the caller made, for bytes
    /// written before the row: a row whose bytes did not land would be drawn
    /// as a broken picture.
    pub fn append_attachment_with_id(
        &self,
        id: &str,
        message_id: &str,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
    ) -> StoreResult<String> {
        self.insert_attachment(id, message_id, None, kind, name, mime, size, false, None)
    }

    /// An attachment under an id the caller already handed out: a media
    /// file uploaded ahead of its message keeps the id the model was told
    /// about (chat-media-input-2026-09-25.md 3-A).
    pub fn add_attachment_with_id(
        &self,
        id: &str,
        message_id: &str,
        position: i64,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
    ) -> StoreResult<String> {
        self.insert_attachment(id, message_id, Some(position), kind, name, mime, size, false, None)
    }

    fn insert_attachment(
        &self,
        id: &str,
        message_id: &str,
        position: Option<i64>,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
        truncated: bool,
        preview: Option<&str>,
    ) -> StoreResult<String> {
        let conn = self.writer();
        conn.execute(
            "INSERT INTO ai_chat_attachments \
             (id, message_id, position, kind, name, mime, size, truncated, preview, created_at) \
             VALUES (?1, ?2, COALESCE(?3, (SELECT COALESCE(MAX(position) + 1, 0) \
                 FROM ai_chat_attachments WHERE message_id = ?2)), ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                message_id,
                position,
                kind,
                clamp_chars(name, 512),
                clamp_chars(mime, 128),
                size,
                i64::from(truncated),
                preview.map(|text| clamp_chars(text, MAX_ATTACHMENT_PREVIEW_CHARS)),
                crate::common::util::unix_now_secs_i64(),
            ],
        )?;
        Ok(id.to_string())
    }

    /// The files of one conversation (what its messages carry), newest
    /// first, for the caller that owns it. Empty for another user's session.
    pub fn list_session_files(&self, session_id: &str, owner_uid: u32) -> StoreResult<Vec<SessionFile>> {
        let conn = self.reader();
        let mut statement = conn.prepare(
            "SELECT a.id, a.position, a.kind, a.name, a.mime, a.size, a.truncated, a.preview, m.role, a.server_file \
             FROM ai_chat_attachments a \
             JOIN ai_chat_messages m ON m.id = a.message_id \
             JOIN ai_chat_sessions s ON s.id = m.session_id \
             WHERE m.session_id = ?1 AND s.owner_uid = ?2 AND m.stashed_in IS NULL \
             ORDER BY m.seq DESC, a.position DESC",
        )?;
        let rows = statement
            .query_map(params![session_id, owner_uid as i64], |row| {
                Ok(SessionFile {
                    row: StoredAttachment {
                        row: ChatAttachmentRow {
                            id: row.get(0)?,
                            position: row.get(1)?,
                            kind: row.get(2)?,
                            name: row.get(3)?,
                            mime: row.get(4)?,
                            size: row.get(5)?,
                            truncated: row.get::<_, i64>(6)? != 0,
                            preview: row.get(7)?,
                        },
                        server_file: row.get(9)?,
                    },
                    made_by: MessageRole::from_name(&row.get::<_, String>(8)?),
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// The files of every conversation `owner_uid` owns, newest first
    /// (chat-files-view-2026-12-15.md): what `list_session_files` lists, for all
    /// of them at once. Not the rows that are no file (`is_file`: a search's
    /// thumbnail, a shared camera frame's marker), nor those of a branch set
    /// aside (`stashed_in`). `before` is the last row of the page before
    /// (`created_at`, `id`); `limit` rows at most.
    pub fn list_user_files(
        &self,
        owner_uid: u32,
        origin: Option<ChatFileOrigin>,
        before: Option<(i64, &str)>,
        limit: i64,
    ) -> StoreResult<Vec<UserChatFile>> {
        let conn = self.reader();
        let origin_clause = match origin {
            None => "",
            Some(ChatFileOrigin::Uploaded) => " AND m.role = 'user'",
            Some(ChatFileOrigin::Generated) => " AND m.role <> 'user'",
        };
        let sql = format!(
            "SELECT a.id, m.session_id, s.title, a.name, a.mime, a.kind, a.size, a.created_at, m.role \
             FROM ai_chat_attachments a \
             JOIN ai_chat_messages m ON m.id = a.message_id \
             JOIN ai_chat_sessions s ON s.id = m.session_id \
             WHERE s.owner_uid = ?1 AND m.stashed_in IS NULL \
               AND a.mime <> ?2 AND substr(a.name, 1, length(?3)) <> ?3{origin_clause} \
               AND (?4 IS NULL OR a.created_at < ?4 OR (a.created_at = ?4 AND a.id < ?5)) \
             ORDER BY a.created_at DESC, a.id DESC \
             LIMIT ?6"
        );
        let (before_at, before_id) = match before {
            Some((at, id)) => (Some(at), id.to_string()),
            None => (None, String::new()),
        };
        let mut statement = conn.prepare(&sql)?;
        let rows = statement
            .query_map(
                params![
                    owner_uid as i64,
                    ai_host_contract::wire::CAMERA_FRAME_MIME,
                    ai_host_contract::chat_files::SEARCH_THUMBNAIL_PREFIX,
                    before_at,
                    before_id,
                    limit.max(0),
                ],
                |row| {
                    Ok(UserChatFile {
                        id: row.get(0)?,
                        session_id: row.get(1)?,
                        session_title: row.get(2)?,
                        name: row.get(3)?,
                        mime: row.get(4)?,
                        kind: row.get(5)?,
                        size: row.get(6)?,
                        created_at: row.get(7)?,
                        origin: if row.get::<_, String>(8)? == "user" { "uploaded" } else { "generated" },
                    })
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Delete the words a camera frame left (chat-camera-text-2026-10-30.md):
    /// the marker row's preview, and `strip` applied to its message's
    /// `model_content`, so the words are gone from what the next turn sends.
    ///
    /// Only between turns: a message of the conversation is still being
    /// written, and an earlier message must not change under it (a thinking
    /// signature binds to the messages before it). `marker_mime` is what the
    /// marker row's MIME type is. The frame is looked for in the conversation
    /// `session` of its owner only: another conversation's id is not found.
    pub fn remove_camera_words(
        &self,
        session: &str,
        attachment_id: &str,
        owner_uid: u32,
        marker_mime: &str,
        strip: &dyn Fn(&str) -> String,
    ) -> StoreResult<CameraWordsRemoval> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let found: Option<(String, String)> = tx
            .query_row(
                "SELECT m.id, m.session_id \
                 FROM ai_chat_attachments a \
                 JOIN ai_chat_messages m ON m.id = a.message_id \
                 JOIN ai_chat_sessions s ON s.id = m.session_id \
                 WHERE a.id = ?1 AND a.mime = ?2 AND s.owner_uid = ?3 AND s.id = ?4",
                params![attachment_id, marker_mime, owner_uid as i64, session],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((message_id, session_id)) = found else {
            return Ok(CameraWordsRemoval::NotFound);
        };
        let running: i64 = tx.query_row(
            "SELECT COUNT(*) FROM ai_chat_messages WHERE session_id = ?1 AND status = 'streaming'",
            params![session_id],
            |row| row.get(0),
        )?;
        if running > 0 {
            return Ok(CameraWordsRemoval::TurnRunning);
        }
        let model_content: Option<String> =
            tx.query_row("SELECT model_content FROM ai_chat_messages WHERE id = ?1", params![message_id], |row| row.get(0))?;
        if let Some(text) = model_content {
            tx.execute(
                "UPDATE ai_chat_messages SET model_content = ?2 WHERE id = ?1",
                params![message_id, strip(&text)],
            )?;
        }
        tx.execute("UPDATE ai_chat_attachments SET preview = NULL WHERE id = ?1", params![attachment_id])?;
        tx.commit()?;
        self.news.chat(owner_uid, &session_id, ChatChange::Messages);
        Ok(CameraWordsRemoval::Removed)
    }

    /// An attachment row of the conversation `session`, checked against its
    /// owner: another user's, another conversation's and an id that never was
    /// are all `None` (chat-file-isolation-2026-11-20.md). Returns the session id
    /// too, because the bytes are filed under it. `attachment_id` is the id of
    /// ours or the id the engine knows the file by (the model names it by the
    /// engine's); the row is always read back with ours.
    pub fn get_attachment(&self, attachment_id: &str, owner_uid: u32, session: &str) -> StoreResult<Option<(String, StoredAttachment)>> {
        self.find_attachment(attachment_id, owner_uid, session)
    }

    /// [`Self::get_attachment`]: the engine keeps one file per upload, so the id
    /// it gave may be on a file of several conversations; this one's is the one.
    pub fn find_attachment(&self, attachment_id: &str, owner_uid: u32, session: &str) -> StoreResult<Option<(String, StoredAttachment)>> {
        let conn = self.reader();
        let row = conn
            .query_row(
                "SELECT m.session_id, a.id, a.position, a.kind, a.name, a.mime, a.size, \
                        a.truncated, a.preview, a.server_file \
                 FROM ai_chat_attachments a \
                 JOIN ai_chat_messages m ON m.id = a.message_id \
                 JOIN ai_chat_sessions s ON s.id = m.session_id \
                 WHERE (a.id = ?1 OR a.server_file = ?1) AND s.owner_uid = ?2 AND m.session_id = ?3 \
                 ORDER BY (a.id = ?1) DESC, a.created_at DESC LIMIT 1",
                params![attachment_id, owner_uid as i64, session],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        StoredAttachment {
                            row: ChatAttachmentRow {
                                id: row.get(1)?,
                                position: row.get(2)?,
                                kind: row.get(3)?,
                                name: row.get(4)?,
                                mime: row.get(5)?,
                                size: row.get(6)?,
                                truncated: row.get::<_, i64>(7)? != 0,
                                preview: row.get(8)?,
                            },
                            server_file: row.get(9)?,
                        },
                    ))
                },
            )
            .optional()?;
        Ok(row)
    }

    /// The id of ours of the file of `session` that `id` names (ours or the
    /// router's): `id` itself when the conversation has no such file.
    pub fn attachment_id_in_session(&self, session_id: &str, id: &str) -> StoreResult<String> {
        let conn = self.reader();
        let found: Option<String> = conn
            .query_row(
                "SELECT a.id FROM ai_chat_attachments a JOIN ai_chat_messages m ON m.id = a.message_id \
                 WHERE m.session_id = ?1 AND (a.id = ?2 OR a.server_file = ?2) ORDER BY (a.id = ?2) DESC LIMIT 1",
                params![session_id, id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.unwrap_or_else(|| id.to_string()))
    }

    /// Records the id the chat server knows the file by.
    pub fn set_server_file(&self, attachment_id: &str, server_file: &str) -> StoreResult<()> {
        self.writer().execute("UPDATE ai_chat_attachments SET server_file = ?2 WHERE id = ?1", params![attachment_id, server_file])?;
        Ok(())
    }
}

impl AiChatStore {
    /// The bytes of the files `owner_uid`'s conversations hold: what they
    /// attached and what the tools made (the rows of `ai_chat_attachments`;
    /// the marker of a shared camera frame is a row of size 0). One of the
    /// two parts of what a user's chat files are held to
    /// (security-leftovers-fixes-2026-10-30.md 46b); the other is the
    /// recordings waiting to be sent.
    pub fn attachment_bytes_of(&self, owner_uid: u32) -> StoreResult<u64> {
        let conn = self.reader();
        let bytes: i64 = conn.query_row(
            "SELECT COALESCE(SUM(a.size), 0) \
             FROM ai_chat_attachments a \
             JOIN ai_chat_messages m ON m.id = a.message_id \
             JOIN ai_chat_sessions s ON s.id = m.session_id \
             WHERE s.owner_uid = ?1",
            params![owner_uid as i64],
            |row| row.get(0),
        )?;
        Ok(bytes.max(0) as u64)
    }
}
