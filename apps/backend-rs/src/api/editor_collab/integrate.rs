//! Integrating a client's updates into a session's document: off the
//! runtime, held to a work limit, and the document held to its size after.

use super::*;

/// What a session's whole Yjs state may take, encoded: the visible text is
/// held to [`collab_max_bytes`], but a document is also what is not visible -
/// deleted runs, formats, embeds, other roots, updates waiting for what they
/// depend on. Four times the text, as [`collab_save_body_limit`].
pub(super) fn collab_state_max_bytes() -> u64 {
    collab_max_bytes().saturating_mul(4)
}

/// The size was checked only when a session opened; an edit could grow the
/// document without end, and a few large updates filled the backend's memory
/// (security-review-2026-10-07.md SC-8). Past the limit the session takes no
/// more edits.
///
/// Three things are looked at after an update is applied (SD-7: the visible
/// text alone let everything else in): the text a client sees; that the
/// document has no other root type than that text, which no editor makes and
/// which counted for nothing; and the whole state's size. The last is not
/// measured at every edit: `applied_bytes` (what the update carried, whether
/// or not it changed anything) is added to an estimate, and only past the
/// limit is the state encoded to see what it really takes.
pub(super) fn check_document_size(inner: &mut CollabSessionInner, applied_bytes: u64) -> Result<(), String> {
    let text = inner.doc.get_or_insert_text(COLLAB_TEXT_NAME);
    let length = u64::from(text.len(&inner.doc.transact()));
    if length > collab_max_bytes() {
        inner.oversized = true;
        return Err(DOCUMENT_TOO_LARGE.to_string());
    }
    if inner.doc.transact().root_refs().any(|(name, _)| name != COLLAB_TEXT_NAME) {
        inner.oversized = true;
        return Err(DOCUMENT_NOT_TEXT.to_string());
    }
    inner.state_bytes = inner.state_bytes.saturating_add(applied_bytes);
    if inner.state_bytes > collab_state_max_bytes() {
        let whole = inner.doc.transact().encode_state_as_update_v1(&StateVector::default()).len() as u64;
        inner.state_bytes = whole;
        if whole > collab_state_max_bytes() {
            inner.oversized = true;
            return Err(DOCUMENT_TOO_LARGE.to_string());
        }
    }
    Ok(())
}

/// Runs `work` on a blocking thread with the session's lock, held since
/// `inner` was taken, and gives it back when the work is done (SE-64).
/// Integrating an update took a worker of the runtime that serves everything
/// else, for as long as it ran; now it takes a thread of its own, one of
/// [`MAX_INTEGRATIONS_AT_ONCE`]. The lock goes with the work, so a connection
/// that is dropped in the meantime does not free the document to a second
/// update while the first is still being made.
pub(super) async fn integrate_blocking<R: Send + 'static>(
    mut inner: tokio::sync::OwnedMutexGuard<CollabSessionInner>,
    work: impl FnOnce(&mut CollabSessionInner) -> R + Send + 'static,
) -> Result<R, String> {
    // After the lock, not before: one that waits for a slot while another
    // waits for this lock is a wait with no end.
    let slot = INTEGRATION_SLOTS
        .acquire()
        .await
        .map_err(|_| "Failed to apply doc update".to_string())?;
    // The limit a test set is its thread's; the work runs on another.
    #[cfg(test)]
    let lowered = test_limit::get();
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        #[cfg(test)]
        let _lowered = lowered.map(test_limit::lower);
        work(&mut inner)
    })
    .await
    .map_err(|err| format!("Failed to apply doc update: {err}"))
}

/// Decodes and integrates `updates` into the session's document, and returns
/// what they changed, as one update. Runs on a blocking thread
/// ([`CollabSession::integrate`]); a decoded `Update` is !Send, so it is made
/// and used in here (SE-64).
pub(super) fn integrate_updates(inner: &mut CollabSessionInner, updates: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    let limit = WorkLimit {
        max_blocks: MAX_UPDATE_BLOCKS,
        max_scan_steps: MAX_SCAN_STEPS,
    };
    let (applied, cut_short) = yrs::work_limit::with(limit, || {
        let mut txn = inner.doc.transact_mut();
        for bytes in updates {
            let update = Update::decode_v1(bytes).map_err(|err| format!("Invalid doc update: {}", err))?;
            // Before it is integrated, not after (check_document_size): a block of
            // another kind (a move, a map key's entry, a shared type) costs work
            // that grows with the square of their number, and what an editor
            // makes has none of them (SE-64).
            if !update.holds_only_text_edits(COLLAB_TEXT_NAME) {
                return Err(DOCUMENT_NOT_TEXT.to_string());
            }
            txn.apply_update(update)
                .map_err(|err| format!("Failed to apply doc update: {}", err))?;
        }
        if txn.has_missing_updates() {
            txn.prune_pending();
            return Err(UPDATE_NEEDS_MISSING_CONTENT.to_string());
        }
        // What the updates changed, and nothing else: an update the document
        // already had changes nothing, and is not sent on to the participants
        // (SD-7: a resent update was relayed, whole, every time).
        Ok(txn.encode_update_v1())
    });
    if cut_short {
        // A scan stopped before the end, so the block may stand where the
        // other participants would not put it: no more edits on this.
        inner.oversized = true;
        return Err(DOCUMENT_TOO_COMPLEX.to_string());
    }
    if applied.as_ref().is_err_and(|error| error == DOCUMENT_NOT_TEXT) {
        inner.oversized = true;
    }
    applied
}
