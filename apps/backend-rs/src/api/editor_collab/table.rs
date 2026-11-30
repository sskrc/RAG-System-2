//! The table of sessions: opening one for a file, the limits on how many
//! there are, letting idle and spoiled ones go, and what the rest of the
//! backend asks of a file's session.

use super::*;

impl CollabManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// The text of the file `file_uuid` names now, and its inode.
    async fn load_text_content(state: &Arc<ApiState>, file_uuid: &str) -> Result<(EditorText, u64), String> {
        let inode = match state.metadata.get_inode_by_uuid(file_uuid) {
            Ok(Some(inode)) => inode,
            Ok(None) => return Err("File not found".to_string()),
            Err(err) => return Err(err.to_string()),
        };

        // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
        let Some(readable) = state.files.read(&inode).ok() else {
            return Err("File not found in any storage pool".to_string());
        };
        let read_path = readable.path();

        let max_bytes = collab_max_bytes();
        if inode.size > max_bytes {
            return Err(format!(
                "File is too large for collaborative editing ({} bytes, limit {max_bytes})",
                inode.size
            ));
        }

        let bytes = tokio::fs::read(&read_path)
            .await
            .map_err(|err| format!("Failed to read file contents: {}", err))?;

        editor_text_from_bytes(&bytes).map(|text| (text, inode.id))
    }

    /// The file's session, made from the file when there is none. Nobody is
    /// counted in it yet: a client joins with `connect_and_snapshot` once its
    /// socket is up (PA-133).
    pub async fn open_session(
        self: &Arc<Self>,
        state: &Arc<ApiState>,
        file_uuid: &str,
        uid: u32,
    ) -> Result<Arc<CollabSession>, String> {
        if let Some(existing) = self.sessions.read().await.get(file_uuid).cloned() {
            return Ok(existing);
        }

        let (base_content, ino) = Self::load_text_content(state, file_uuid).await?;
        let session = Arc::new(CollabSession::new(base_content).opened_by(uid).of_inode(ino));

        let mut sessions = self.sessions.write().await;
        if let Some(existing) = sessions.get(file_uuid).cloned() {
            return Ok(existing);
        }
        Self::make_room(&mut sessions, uid, session.footprint()).await?;
        sessions.insert(file_uuid.to_string(), session.clone());
        drop(sessions);
        // A session nobody ends up joining (the upgrade failed, the tab was
        // closed mid-handshake, a request made only to make it) goes soon,
        // not after the grace an abandoned one gets (SD-11).
        self.schedule_idle_cleanup(file_uuid.to_string(), session.clone(), 0, self.unjoined_grace);
        Ok(session)
    }

    /// Makes room for one more session of `incoming` bytes opened by `uid`,
    /// or says why there is none (SD-11): the sessions are held to a count
    /// and a size, in all and for each opener, as each file is held to its
    /// own ([`collab_max_bytes`]). An upgrade request is enough to make one,
    /// and it lives the grace out with nobody in it. Past a limit, sessions
    /// with nobody in them and nothing unsaved are let go first (the user's
    /// own for the user's limit), as they cost only a reload.
    pub(super) async fn make_room(
        sessions: &mut HashMap<String, Arc<CollabSession>>,
        uid: u32,
        incoming: u64,
    ) -> Result<(), String> {
        enum Full {
            User,
            Everyone,
        }
        let verdict = |sessions: &HashMap<String, Arc<CollabSession>>| {
            let mine = sessions.values().filter(|session| session.opener == uid);
            let (my_count, my_bytes) = mine.fold((0usize, 0u64), |(n, b), s| (n + 1, b + s.footprint()));
            let all_bytes: u64 = sessions.values().map(|session| session.footprint()).sum();
            if my_count >= MAX_SESSIONS_PER_USER || my_bytes + incoming > collab_max_bytes().saturating_mul(8) {
                Some(Full::User)
            } else if sessions.len() >= MAX_SESSIONS || all_bytes + incoming > collab_max_bytes().saturating_mul(32) {
                Some(Full::Everyone)
            } else {
                None
            }
        };
        while let Some(full) = verdict(sessions) {
            let mut idle = None;
            for (file_uuid, session) in sessions.iter() {
                if matches!(full, Full::User) && session.opener != uid {
                    continue;
                }
                // Busy is not idle.
                let Ok(inner) = session.inner.try_lock() else {
                    continue;
                };
                if inner.active_clients.is_empty() && !inner.is_dirty() {
                    idle = Some(file_uuid.clone());
                    break;
                }
            }
            match idle {
                Some(file_uuid) => {
                    sessions.remove(&file_uuid);
                }
                None => return Err(TOO_MANY_SESSIONS.to_string()),
            }
        }
        Ok(())
    }

    /// Drops `session` after the grace period if it is still the file's
    /// session, still empty, and nobody came or went since `generation`.
    pub(super) fn schedule_idle_cleanup(
        self: &Arc<Self>,
        file_uuid: String,
        session: Arc<CollabSession>,
        generation: u64,
        grace: Duration,
    ) {
        let manager = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(grace).await;
            // The session's lock is waited for with the table not held: a
            // session whose lock is busy (an update being integrated) kept
            // every other file's join and lookup waiting behind this one
            // (SE-64).
            for _ in 0..IDLE_CLEANUP_TRIES {
                {
                    let inner = session.inner.lock().await;
                    if !(inner.active_clients.is_empty() && inner.generation == generation) {
                        return;
                    }
                }
                let mut sessions = manager.sessions.write().await;
                let Some(current) = sessions.get(&file_uuid) else {
                    return;
                };
                if !Arc::ptr_eq(current, &session) {
                    return;
                }
                // Looked at again, but not waited for: busy is not idle, and
                // is asked again in a moment.
                if let Ok(inner) = session.inner.try_lock() {
                    if inner.active_clients.is_empty() && inner.generation == generation {
                        drop(inner);
                        sessions.remove(&file_uuid);
                    }
                    return;
                }
                drop(sessions);
                tokio::time::sleep(IDLE_CLEANUP_RETRY).await;
            }
        });
    }

    /// Takes `session` out of the table, when it is still the file's session,
    /// after an update spoiled its document ([`is_document_spoiled`]). Left in,
    /// it stayed closed to edits for everyone, and was reopened to the same
    /// refusal until nobody was in it for the grace period: one writer with
    /// a file open could keep the file's collaboration down. Taken out, the
    /// next one to open the file gets a session made from the file as saved,
    /// and the connections of this one are closed with the refusal (their
    /// clients edit without a session, and save what they hold). 46c,
    /// security-leftovers-fixes-2026-10-30.md.
    pub(crate) async fn evict(&self, file_uuid: &str, session: &Arc<CollabSession>) {
        let mut sessions = self.sessions.write().await;
        if sessions.get(file_uuid).is_some_and(|current| Arc::ptr_eq(current, session)) {
            sessions.remove(file_uuid);
        }
    }

    pub async fn existing_session(&self, file_uuid: &str) -> Option<Arc<CollabSession>> {
        self.sessions.read().await.get(file_uuid).cloned()
    }

    /// The live collaborative content, as the editor holds it and as it goes
    /// back to disk, when a session exists.
    /// With it, who the file is to be recorded as written by when `saver`
    /// saves it ([`CollabSessionInner::author`]), read under the same lock.
    pub(super) async fn live_document(&self, file_uuid: &str, saver: u32, owner: u32) -> Option<(EditorText, u32)> {
        let session = self.existing_session(file_uuid).await?;
        let inner = session.inner.lock().await;
        Some((
            EditorText {
                text: inner.current_text(),
                bom: inner.bom,
            },
            inner.author(saver, owner),
        ))
    }

    /// Marks the current session content as persisted to disk.
    pub async fn mark_saved(&self, file_uuid: &str, content: String) {
        if let Some(session) = self.existing_session(file_uuid).await {
            session.mark_saved(content).await;
        }
    }

    /// Reconciles the in-memory document with the on-disk content after a
    /// file-modified event. A no-op when the change originated from the
    /// collaborative session itself.
    pub async fn sync_from_disk(
        self: &Arc<Self>,
        state: &Arc<ApiState>,
        file_uuid: &str,
        _reason: &str,
    ) -> Result<(), String> {
        let Some(session) = self.existing_session(file_uuid).await else {
            return Ok(());
        };
        let (disk_content, ino) = Self::load_text_content(state, file_uuid).await?;
        // What the uuid names now is not the file this session was made
        // from: its text is not the session's to take (SE-22).
        if ino != session.ino {
            return Ok(());
        }
        // Whoever wrote the file outside the session: its text joins the
        // document, so its author joins the contributors (SR-12).
        let writer = state.metadata.get_inode_by_uuid(file_uuid).ok().flatten().map(|inode| {
            state
                .metadata
                .get_content_writer(inode.id)
                .ok()
                .flatten()
                .unwrap_or(inode.owner_uid)
        });
        session.sync_disk_content(disk_content, writer).await;
        Ok(())
    }

    /// Tells the file's connections to ask again whether their users may
    /// still write it (SR-52).
    /// The files of the live sessions.
    pub(super) async fn live_files(&self) -> Vec<String> {
        self.sessions.read().await.keys().cloned().collect()
    }

    pub async fn access_changed(&self, file_uuid: &str) {
        if let Some(session) = self.existing_session(file_uuid).await {
            let _ = session.event_tx.send(CollabBroadcastEvent::AccessChanged);
        }
    }

    pub async fn disconnect_client(self: &Arc<Self>, file_uuid: &str, client_id: &str) {
        let Some(session) = self.existing_session(file_uuid).await else {
            return;
        };

        let Some(generation) = session.disconnect_client(client_id).await else {
            return;
        };

        // Last client left: keep the session around for a grace period so a
        // reload or brief disconnect does not lose unsaved edits.
        self.schedule_idle_cleanup(file_uuid.to_string(), session, generation, self.grace);
    }
}
