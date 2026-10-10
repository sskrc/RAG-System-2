//! Single-user no-auth mode (`auth_enabled = false` / `FS_AUTH_ENABLED=false`).
//!
//! The API middleware cannot attribute a request to anyone when no credentials
//! are presented, so it attributes every request to one uid
//! (`FS_NO_AUTH_UID`). That uid is, by construction, the deployment's only
//! operator — and it has to be treated as one, because the permission model
//! assumes an admin exists somewhere:
//!
//! * the root directory is owned by uid 0 and grants `*` only read+execute, so
//!   a plain user has nothing writable and every upload / mkdir at the top
//!   level is `403 Write access denied`;
//! * admin is otherwise derived only from OIDC role claims at login
//!   (`api::auth`) or NSS group membership ([`crate::common::admin_groups`]),
//!   and no-auth mode has no login and no IdP-backed groups, so the set stays
//!   empty forever;
//! * `GET`/`PATCH /config`, the task queue admin views and the log stream are
//!   admin-gated, so the settings UI is unreachable too.
//!
//! Hence [`is_operator`], consulted by `ApiState::is_admin_uid` and by
//! `VirtualFS::is_admin_uid` so the Web API and the FUSE/SMB layer agree.
//!
//! `auth_enabled` is live-patchable through `PATCH /config`, so the flag is not
//! read once at startup: `main` seeds it (the mount comes up before the first
//! request) and the API middleware refreshes it from the config store on every
//! request, before any handler runs. A config-load failure there means auth is
//! treated as *enabled*, which clears the flag — the same fail-closed direction
//! the middleware itself takes.

use std::sync::atomic::{AtomicBool, Ordering};

static AUTH_DISABLED: AtomicBool = AtomicBool::new(false);

/// The uid every request is attributed to while authentication is disabled.
///
/// `FS_NO_AUTH_UID`, default 1000. `0` is rejected rather than honoured: uid 0
/// is already unconditionally admin everywhere, and the mode is meant to name
/// the real local user whose files these are, so `0` would silently hide a
/// typo behind a working-looking deployment.
pub fn uid() -> u32 {
    crate::common::env::env_optional_string("FS_NO_AUTH_UID")
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|uid| *uid != 0)
        .unwrap_or(1000)
}

/// Record whether authentication is currently disabled.
pub fn set_auth_disabled(disabled: bool) {
    AUTH_DISABLED.store(disabled, Ordering::Relaxed);
}

/// Whether authentication is currently disabled.
pub fn auth_disabled() -> bool {
    AUTH_DISABLED.load(Ordering::Relaxed)
}

/// Whether the setup let this deployment run without a sign-in: the address
/// it is served on is the loopback, or the operator wrote
/// `ALLOW_NO_AUTH_REMOTE` (`FS_NO_AUTH_ALLOWED`, derived by async-setup.sh).
/// Unset means not allowed: a backend that was not started by the setup has not
/// had the address checked.
pub fn switching_off_is_allowed() -> bool {
    crate::common::env::env_opt_in("FS_NO_AUTH_ALLOWED", false)
}

/// Whether a change of the authentication switch is refused. Turning it off
/// from the settings screen must not do what the setup refuses to
/// (security-review-2026-10-10.md SD-49): authentication that is on goes off
/// only where the setup allows it. Leaving it as it is (the form sends the
/// whole page back) and turning it on are always accepted.
pub fn switch_off_refused(currently_enabled: bool, requested: Option<bool>, allowed: bool) -> bool {
    currently_enabled && requested == Some(false) && !allowed
}

/// Whether `candidate` is the operator of a running no-auth deployment.
///
/// False whenever auth is enabled, so an `FS_NO_AUTH_UID` left in the
/// environment of an authenticated deployment grants nothing.
pub fn is_operator(candidate: u32) -> bool {
    auth_disabled() && candidate == uid()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::env::set_for_test;
    use std::sync::Mutex;

    /// `set_for_test` mutates process-wide environment, so these two cannot
    /// run at the same time as each other.
    static GUARD: Mutex<()> = Mutex::new(());

    /// SD-49: only an enabled authentication, asked to go off where the setup
    /// has not allowed that, is refused.
    #[test]
    fn authentication_goes_off_only_where_the_setup_allows_it() {
        assert!(switch_off_refused(true, Some(false), false));
        assert!(!switch_off_refused(true, Some(false), true));
        // Sent back as it is, turned on, or not mentioned: nothing to refuse.
        assert!(!switch_off_refused(false, Some(false), false));
        assert!(!switch_off_refused(true, Some(true), false));
        assert!(!switch_off_refused(true, None, false));
        assert!(!switch_off_refused(false, Some(true), false));
        let _lock = GUARD.lock().unwrap_or_else(|error| error.into_inner());
        set_for_test("FS_NO_AUTH_ALLOWED", None);
        assert!(!switching_off_is_allowed(), "unset is not allowed");
        set_for_test("FS_NO_AUTH_ALLOWED", Some("true"));
        assert!(switching_off_is_allowed());
        set_for_test("FS_NO_AUTH_ALLOWED", Some("ture"));
        assert!(!switching_off_is_allowed(), "a typo is not allowed either");
        set_for_test("FS_NO_AUTH_ALLOWED", None);
    }

    /// The whole point of the module: with auth off the no-auth uid is an
    /// operator, and with auth on the very same uid is nobody special.
    #[test]
    fn operator_only_while_auth_is_disabled() {
        let _lock = GUARD.lock().unwrap_or_else(|error| error.into_inner());
        set_for_test("FS_NO_AUTH_UID", Some("1000"));

        set_auth_disabled(true);
        assert!(is_operator(1000));
        assert!(!is_operator(1001));

        set_auth_disabled(false);
        assert!(!is_operator(1000));

        set_for_test("FS_NO_AUTH_UID", None);
    }

    /// `FS_NO_AUTH_UID=0` must not be honoured: it falls back to the default
    /// rather than quietly naming the uid that is already admin everywhere.
    #[test]
    fn uid_zero_falls_back_to_the_default() {
        let _lock = GUARD.lock().unwrap_or_else(|error| error.into_inner());
        set_for_test("FS_NO_AUTH_UID", Some("0"));
        assert_eq!(uid(), 1000);
        set_for_test("FS_NO_AUTH_UID", None);
    }
}
