//! One session's document: joining and leaving it, edits and saved states
//! merged in, a save marked, and a change on disk merged in.

use super::*;

impl CollabSession {
    pub(super) fn new(base: EditorText) -> Self {
        let doc = Doc::new();
        {
            let text = doc.get_or_insert_text(COLLAB_TEXT_NAME);
            let mut txn = doc.transact_mut();
            text.insert(&mut txn, 0, &base.text);
        }
        let (event_tx, _) = broadcast::channel(BROADCAST_CAPACITY);
        let text_bytes = base.text.len() as u64;
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            opener: 0,
            ino: 0,
            footprint: Arc::new(std::sync::atomic::AtomicU64::new(text_bytes)),
            event_tx,
            inner: Arc::new(Mutex::new(CollabSessionInner {
                doc,
                saved_text: base.text,
                bom: base.bom,
                awareness_updates: HashMap::new(),
                active_clients: HashMap::new(),
                client_owners: HashMap::new(),
                contributors: Default::default(),
                generation: 0,
                oversized: false,
                state_bytes: text_bytes,
                awareness_clients: HashMap::new(),
            })),
        }
    }

    /// The session as opened by `uid`.
    pub(super) fn opened_by(mut self, uid: u32) -> Self {
        self.opener = uid;
        self
    }

    /// The session as made from the text of inode `ino`.
    pub(super) fn of_inode(mut self, ino: u64) -> Self {
        self.ino = ino;
        self
    }

    pub(super) fn footprint(&self) -> u64 {
        self.footprint.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn build_snapshot(&self, inner: &CollabSessionInner, client_id: &str) -> CollabSnapshot {
        let dirty = inner.is_dirty();
        let txn = inner.doc.transact();
        let update = txn.encode_state_as_update_v1(&StateVector::default());
        let state_vector = txn.state_vector().encode_v1();

        let awareness = inner
            .awareness_updates
            .iter()
            .filter(|(peer_id, _)| peer_id.as_str() != client_id)
            .map(|(_, stored)| stored.update.clone())
            .collect();

        CollabSnapshot {
            session_id: self.id.clone(),
            update: base64::engine::general_purpose::STANDARD.encode(update),
            state_vector: base64::engine::general_purpose::STANDARD.encode(state_vector),
            awareness,
            dirty,
        }
    }

    /// Whether `client_id` is connected as someone other than `uid` (SR-89).
    pub(super) async fn client_id_held_by_another(&self, client_id: &str, uid: u32) -> bool {
        let inner = self.inner.lock().await;
        inner.client_owners.get(client_id).is_some_and(|owner| *owner != uid)
    }

    /// Counts the connection in and binds `client_id` to `uid`; `None` when
    /// another uid holds that id (SR-89), and then nothing is counted.
    pub(super) async fn connect_and_snapshot(
        &self,
        client_id: &str,
        uid: u32,
    ) -> Option<(CollabSnapshot, broadcast::Receiver<CollabBroadcastEvent>)> {
        let mut inner = self.inner.lock().await;
        if *inner.client_owners.entry(client_id.to_string()).or_insert(uid) != uid {
            return None;
        }
        prune_stale_awareness(&mut inner);
        *inner
            .active_clients
            .entry(client_id.to_string())
            .or_insert(0) += 1;
        inner.generation = inner.generation.wrapping_add(1);
        let receiver = self.event_tx.subscribe();
        let snapshot = self.build_snapshot(&inner, client_id);
        Some((snapshot, receiver))
    }

    /// Fresh snapshot for an already-connected client (used to recover from
    /// broadcast lag without tearing the connection down).
    pub(super) async fn resnapshot(&self, client_id: &str) -> CollabSnapshot {
        let mut inner = self.inner.lock().await;
        prune_stale_awareness(&mut inner);
        self.build_snapshot(&inner, client_id)
    }

    /// Returns `Some(generation)` when this was the last active client.
    pub(super) async fn disconnect_client(&self, client_id: &str) -> Option<u64> {
        let mut inner = self.inner.lock().await;
        inner.generation = inner.generation.wrapping_add(1);

        if let Some(count) = inner.active_clients.get_mut(client_id) {
            if *count > 1 {
                *count -= 1;
                return None;
            }
        }

        inner.active_clients.remove(client_id);
        inner.client_owners.remove(client_id);
        inner.awareness_clients.remove(client_id);
        let removed_awareness = inner.awareness_updates.remove(client_id);
        let now_empty = inner.active_clients.is_empty();
        let generation = inner.generation;
        drop(inner);

        // Tell remaining peers the cursor of this client is gone instead of
        // waiting for the 30s awareness TTL to expire.
        if let Some(stored) = removed_awareness {
            if let Some(removal) = craft_awareness_removal(&stored.update) {
                let _ = self.event_tx.send(CollabBroadcastEvent::AwarenessUpdate {
                    client_id: client_id.to_string(),
                    update: removal,
                });
            }
        }

        now_empty.then_some(generation)
    }

    pub(super) async fn apply_doc_updates(
        &self,
        client_id: &str,
        uid: u32,
        updates: Vec<String>,
    ) -> Result<(), String> {
        if updates.is_empty() {
            return Ok(());
        }

        let mut decoded_bytes = Vec::with_capacity(updates.len());
        for encoded in &updates {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded.trim())
                .map_err(|err| format!("Invalid doc update: {}", err))?;
            if bytes.is_empty() {
                return Err("Doc update is empty".to_string());
            }
            decoded_bytes.push(bytes);
        }

        let applied_bytes: u64 = decoded_bytes.iter().map(|bytes| bytes.len() as u64).sum();
        let changed = {
            let mut inner = self.inner.clone().lock_owned().await;
            if inner.oversized {
                return Err(DOCUMENT_TOO_LARGE.to_string());
            }
            inner.contributors.insert(uid);
            let footprint = self.footprint.clone();
            integrate_blocking(inner, move |inner| {
                let changed = integrate_updates(inner, &decoded_bytes);
                let checked = changed.and_then(|changed| check_document_size(inner, applied_bytes).map(|()| changed));
                footprint.store(inner.state_bytes, std::sync::atomic::Ordering::Relaxed);
                checked
            })
            .await??
        };

        // An empty v1 update is 2 bytes (no structs, no deletes).
        if changed.len() > 2 {
            let _ = self.event_tx.send(CollabBroadcastEvent::DocUpdate {
                client_id: client_id.to_string(),
                updates: vec![base64::engine::general_purpose::STANDARD.encode(changed)],
            });
        }
        Ok(())
    }

    /// Merges a client's whole state and tells the other participants only
    /// what the server did not have yet.
    pub(super) async fn merge_client_state(&self, client_id: &str, uid: u32, update_b64: &str) -> Result<(), String> {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(update_b64.trim())
            .map_err(|err| format!("Invalid doc update: {}", err))?;
        let missing = {
            let mut inner = self.inner.clone().lock_owned().await;
            // Relayed under the id, which its owner's client takes for its
            // own echo and skips (SR-89).
            if inner.client_owners.get(client_id).is_some_and(|owner| *owner != uid) {
                return Err(CLIENT_ID_IN_USE.to_string());
            }
            if inner.oversized {
                return Err(DOCUMENT_TOO_LARGE.to_string());
            }
            inner.contributors.insert(uid);
            let footprint = self.footprint.clone();
            integrate_blocking(inner, move |inner| {
                let applied_bytes = bytes.len() as u64;
                let missing = integrate_updates(inner, &[bytes]);
                let checked = missing.and_then(|missing| check_document_size(inner, applied_bytes).map(|()| missing));
                footprint.store(inner.state_bytes, std::sync::atomic::Ordering::Relaxed);
                checked
            })
            .await??
        };
        // An empty v1 update is 2 bytes (no structs, no deletes).
        if missing.len() > 2 {
            let _ = self.event_tx.send(CollabBroadcastEvent::DocUpdate {
                client_id: client_id.to_string(),
                updates: vec![base64::engine::general_purpose::STANDARD.encode(missing)],
            });
        }
        Ok(())
    }

    /// Stores and relays a client's awareness, with the user in it replaced
    /// by who the connection is ([`stamp_awareness`]).
    pub(super) async fn record_awareness_update(
        &self,
        client_id: &str,
        update: String,
        identity: &CollabIdentity,
    ) -> Result<(), String> {
        let update = stamp_awareness(&update, identity)?;
        let speaks_for = awareness_client_ids(&update).ok_or_else(|| "Invalid awareness update".to_string())?;

        let now = now_ms();
        let mut inner = self.inner.lock().await;
        // One Yjs client per connection's client id, the one its first update
        // named, and not one another connection already speaks for (SC-36).
        let [yjs_client] = speaks_for.as_slice() else {
            return Err("An awareness update speaks for one client".to_string());
        };
        let refused = || Err("Awareness for another client is not accepted".to_string());
        match inner.awareness_clients.get(client_id) {
            Some(bound) if bound != yjs_client => return refused(),
            Some(_) => {}
            None => {
                if inner.awareness_clients.values().any(|bound| bound == yjs_client) {
                    return refused();
                }
                inner.awareness_clients.insert(client_id.to_string(), *yjs_client);
            }
        }
        inner.awareness_updates.insert(
            client_id.to_string(),
            StoredAwareness {
                update: update.clone(),
                last_seen_ms: now,
            },
        );
        drop(inner);

        let _ = self.event_tx.send(CollabBroadcastEvent::AwarenessUpdate {
            client_id: client_id.to_string(),
            update,
        });
        Ok(())
    }

    pub(super) async fn mark_saved(&self, content: String) {
        {
            let mut inner = self.inner.lock().await;
            inner.saved_text = content.clone();
        }
        let _ = self.event_tx.send(CollabBroadcastEvent::Saved { content });
    }

    pub(super) async fn sync_disk_content(&self, disk: EditorText, writer: Option<u32>) {
        let EditorText {
            text: disk_content,
            bom,
        } = disk;
        let update = {
            let mut inner = self.inner.lock().await;
            // Compared normalized: the raw file of a mixed-line-ending or BOM
            // file never equals the session, and treating every save's echo as
            // an external write would splice the whole document.
            if inner.saved_text == disk_content && inner.bom == bom {
                // Echo of a save that originated from this session.
                return;
            }
            inner.bom = bom;
            inner.contributors.extend(writer);

            let current = inner.current_text();
            let base = std::mem::replace(&mut inner.saved_text, disk_content.clone());
            let outcome = if current == disk_content {
                (None, false)
            } else if current == base {
                // Nothing unsaved: the document becomes the file. Spliced as a
                // CRDT edit so that peers keep their cursors and undo history.
                (Some(Self::splice_document(&inner, &current, &disk_content)), false)
            } else {
                // Unsaved edits and an external write (PA-79). Used to be the
                // splice above, which rolled every unsaved edit back. The
                // file's changes go in as edits of their own instead; only
                // where both sides changed the same lines does the file win.
                match text_merge::merge(&base, &current, &disk_content) {
                    Some(merge) => (Self::apply_edits(&inner, &merge.edits), merge.conflicted),
                    None => (Some(Self::splice_document(&inner, &current, &disk_content)), true),
                }
            };
            // What the write took is measured, not guessed: it is rare, and
            // already costs the document's size.
            let measured = inner.doc.transact().encode_state_as_update_v1(&StateVector::default()).len() as u64;
            inner.state_bytes = measured;
            self.footprint.store(inner.state_bytes, std::sync::atomic::Ordering::Relaxed);
            outcome
        };
        let (update, conflicted) = update;

        if let Some(update) = update {
            let _ = self.event_tx.send(CollabBroadcastEvent::DocUpdate {
                client_id: "server".to_string(),
                updates: vec![update],
            });
        }
        if conflicted {
            let _ = self.event_tx.send(CollabBroadcastEvent::Notice {
                code: "external_conflict",
            });
        }
        let _ = self.event_tx.send(CollabBroadcastEvent::Saved {
            content: disk_content,
        });
    }

    /// `edits` (ascending, in UTF-8 bytes of the current text) in one
    /// transaction, back to front so earlier offsets stay valid.
    fn apply_edits(inner: &CollabSessionInner, edits: &[text_merge::Edit]) -> Option<String> {
        if edits.is_empty() {
            return None;
        }
        let text = inner.doc.get_or_insert_text(COLLAB_TEXT_NAME);
        let state_before = inner.doc.transact().state_vector();
        {
            let mut txn = inner.doc.transact_mut();
            for edit in edits.iter().rev() {
                if edit.len > 0 {
                    text.remove_range(&mut txn, edit.start as u32, edit.len as u32);
                }
                if !edit.insert.is_empty() {
                    text.insert(&mut txn, edit.start as u32, &edit.insert);
                }
            }
        }
        let update = inner
            .doc
            .transact()
            .encode_state_as_update_v1(&state_before);
        Some(base64::engine::general_purpose::STANDARD.encode(update))
    }

    fn splice_document(inner: &CollabSessionInner, current: &str, target: &str) -> String {
        let (start, del_len, insert) = diff_splice(current, target);
        let text = inner.doc.get_or_insert_text(COLLAB_TEXT_NAME);
        let state_before = inner.doc.transact().state_vector();
        {
            let mut txn = inner.doc.transact_mut();
            if del_len > 0 {
                text.remove_range(&mut txn, start, del_len);
            }
            if !insert.is_empty() {
                text.insert(&mut txn, start, insert);
            }
        }
        let update = inner
            .doc
            .transact()
            .encode_state_as_update_v1(&state_before);
        base64::engine::general_purpose::STANDARD.encode(update)
    }
}

/// Computes the minimal single-range splice (in UTF-8 bytes, aligned to char
/// boundaries) that turns `current` into `target`.
pub(super) fn diff_splice<'a>(current: &str, target: &'a str) -> (u32, u32, &'a str) {
    let current_bytes = current.as_bytes();
    let target_bytes = target.as_bytes();
    let max_prefix = current_bytes.len().min(target_bytes.len());

    let mut prefix = 0;
    while prefix < max_prefix && current_bytes[prefix] == target_bytes[prefix] {
        prefix += 1;
    }
    while prefix > 0 && !current.is_char_boundary(prefix) {
        prefix -= 1;
    }

    let max_suffix = max_prefix - prefix;
    let mut suffix = 0;
    while suffix < max_suffix
        && current_bytes[current_bytes.len() - 1 - suffix]
            == target_bytes[target_bytes.len() - 1 - suffix]
    {
        suffix += 1;
    }
    while suffix > 0 && !current.is_char_boundary(current_bytes.len() - suffix) {
        suffix -= 1;
    }

    let del_len = current_bytes.len() - prefix - suffix;
    let insert = &target[prefix..target_bytes.len() - suffix];
    (prefix as u32, del_len as u32, insert)
}
