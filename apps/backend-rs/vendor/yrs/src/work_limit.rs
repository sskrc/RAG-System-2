//! A limit on the work one call may make, for input that is not trusted.
//!
//! RAG-System patch (yrs-bounded-decode.patch, security-review-2026-10-12.md SE-64): the
//! conflict scan in [`Item::integrate`](crate::block::Item) walks every sibling that was
//! inserted at the same place, so a single update of 80 KB, made of siblings that name different
//! right origins, took thirty seconds to integrate: the work grows with the square of the
//! number of blocks, not with the size of the update. A caller that integrates an update from a
//! user runs it inside [`with`], which caps the number of blocks the decoder reads and the number
//! of siblings the scan steps over. Outside [`with`] nothing is limited.
//!
//! The same steps are counted where the other walks of an integration are: the walk back to the
//! first entry of a map key (each insert under a key walks the key's whole chain, so a flood of
//! entries of one key, each from a client of its own, took the square of their number in steps)
//! and every item of the range of a move. A text editor makes neither, and
//! [`Update::holds_only_text_edits`](crate::Update) lets a caller that edits one text refuse
//! them before they are integrated; the limit is what is left if a caller does not.
//!
//! Past the scan limit a scan stops where it is: the block is put in at the place reached so far
//! (not where every peer would put it), and [`with`] says so, so the caller can give the document
//! up. The state is kept per thread, as an update is decoded and integrated on one thread.

use std::cell::Cell;

/// What one call to [`with`] may spend.
#[derive(Clone, Copy, Debug)]
pub struct WorkLimit {
    /// Blocks the decoders may read in all.
    pub max_blocks: u64,
    /// Siblings the conflict scans may step over in all.
    pub max_scan_steps: u64,
}

#[derive(Clone, Copy)]
struct State {
    blocks_left: Option<u64>,
    steps_left: Option<u64>,
    exhausted: bool,
}

const UNLIMITED: State = State {
    blocks_left: None,
    steps_left: None,
    exhausted: false,
};

thread_local! {
    static STATE: Cell<State> = const { Cell::new(UNLIMITED) };
}

/// Puts back what was set before, also when the closure panics.
struct Restore(State);

impl Drop for Restore {
    fn drop(&mut self) {
        STATE.with(|state| state.set(self.0));
    }
}

/// Runs `work` with `limit`, and returns its result and whether a conflict scan was cut short
/// by the limit on scan steps.
pub fn with<R>(limit: WorkLimit, work: impl FnOnce() -> R) -> (R, bool) {
    let _restore = Restore(STATE.with(|state| {
        state.replace(State {
            blocks_left: Some(limit.max_blocks),
            steps_left: Some(limit.max_scan_steps),
            exhausted: false,
        })
    }));
    let result = work();
    let exhausted = STATE.with(|state| state.get().exhausted);
    (result, exhausted)
}

/// Takes `count` blocks from the decoding limit; `false` when there are not that many left.
pub(crate) fn take_blocks(count: usize) -> bool {
    STATE.with(|cell| {
        let mut state = cell.get();
        let Some(left) = state.blocks_left else {
            return true;
        };
        match left.checked_sub(count as u64) {
            Some(rest) => {
                state.blocks_left = Some(rest);
                cell.set(state);
                true
            }
            None => {
                state.blocks_left = Some(0);
                cell.set(state);
                false
            }
        }
    })
}

/// Takes `units` steps at once, for work that is not a walk over siblings but costs by its size
/// (clearing the set of conflicting items, moving the blocks of a client's list over for a
/// split, copying the text of a block that is split); `false` when there are not that many left.
/// RAG-System patch (security-leftovers-fixes-2026-10-30.md 46c).
pub(crate) fn take_work(units: u64) -> bool {
    STATE.with(|cell| {
        let mut state = cell.get();
        let Some(left) = state.steps_left else {
            return true;
        };
        match left.checked_sub(units) {
            Some(rest) => {
                state.steps_left = Some(rest);
                cell.set(state);
                true
            }
            None => {
                state.steps_left = Some(0);
                state.exhausted = true;
                cell.set(state);
                false
            }
        }
    })
}

/// Whether the steps are spent (`with` is running and a scan or a piece of work was cut short or
/// the steps ran out). An integration loop stops when it is.
pub(crate) fn spent() -> bool {
    STATE.with(|cell| cell.get().exhausted)
}

/// Takes one step of a conflict scan; `false` when the limit is spent (and the scan must stop).
pub(crate) fn take_scan_step() -> bool {
    STATE.with(|cell| {
        let mut state = cell.get();
        let Some(left) = state.steps_left else {
            return true;
        };
        if left == 0 {
            state.exhausted = true;
            cell.set(state);
            return false;
        }
        state.steps_left = Some(left - 1);
        cell.set(state);
        true
    })
}
