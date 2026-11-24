//! Whose chat browser has its network shut now: the switch the chat's
//! `browser_preview_html` turns and the WISP door (`api/browser_wisp.rs`) obeys.
//! Here, below both, so the chat and the door name one switch
//! (github-issues-2-13-2026-11-24.md A3).

use std::collections::HashSet;

/// Whose browser has its network shut now.
///
/// `browser_preview_html` opens HTML a tool of the conversation wrote (or a
/// file in it) in the page. The tool shuts the user's network before the page
/// opens it, so a preview reads nothing from outside, as the design canvas does,
/// and only `browser_navigate` opens it again (the page first leaves the
/// preview). What keeps what the conversation read in is the card both tools
/// show once something was read: the door has no conversation, so this is per
/// user (a preview in one conversation shuts the browser of another one of the
/// same user's too, until it navigates), and the old page lives a moment while
/// the network opens (github-issues-2-13-2026-11-24.md A3).
pub struct BrowserNetwork {
    shut: tokio::sync::watch::Sender<HashSet<u32>>,
}

impl Default for BrowserNetwork {
    fn default() -> Self {
        BrowserNetwork { shut: tokio::sync::watch::channel(HashSet::new()).0 }
    }
}

impl BrowserNetwork {
    /// Shuts the user's network: no new stream, and the open ones close.
    pub fn shut(&self, uid: u32) {
        self.shut.send_modify(|shut| {
            shut.insert(uid);
        });
    }

    /// Opens it again.
    pub fn open(&self, uid: u32) {
        self.shut.send_if_modified(|shut| shut.remove(&uid));
    }

    pub fn is_shut(&self, uid: u32) -> bool {
        self.shut.borrow().contains(&uid)
    }

    pub fn watch(&self) -> tokio::sync::watch::Receiver<HashSet<u32>> {
        self.shut.subscribe()
    }
}

