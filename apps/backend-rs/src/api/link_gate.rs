//! The lock of a public link, a share or a published page
//! (architecture-review-links-2026-10-17.md, AR-30): the password check with
//! its budgets, and the unlock cookie that spares the visitor the next one.
//! The two kinds of link had each their own copy of the steps (the check,
//! the cookie's name and signature, its attributes, the answers), and a
//! change to one had to be made to the other.

use crate::api::error::AppError;
use crate::api::password_limits::PasswordLimits;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};

/// Which kind of link.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LinkScope {
    Share,
    Page,
}

impl LinkScope {
    /// The prefix of the unlock cookie's name and of the password budgets'
    /// keys.
    fn name(self) -> &'static str {
        match self {
            LinkScope::Share => "share",
            LinkScope::Page => "page",
        }
    }
}

/// One link's lock: its kind, its id (the share's token, the page's slug)
/// and the hash of its password, if it has one.
pub(crate) struct LinkGate<'a> {
    scope: LinkScope,
    id: &'a str,
    password_hash: Option<&'a str>,
}

impl<'a> LinkGate<'a> {
    pub(crate) fn new(scope: LinkScope, id: &'a str, password_hash: Option<&'a str>) -> Self {
        Self { scope, id, password_hash }
    }

    fn cookie_name(&self) -> String {
        format!("{}_{}", self.scope.name(), self.id)
    }

    /// Whether the request may in: the link has no password, or the request
    /// carries the unlock cookie. The cookie's value is an HMAC bound to the
    /// id and the password, so knowing the (public) id does not forge one,
    /// and a new password locks the old cookies out.
    pub(crate) fn unlocked(&self, headers: &HeaderMap) -> bool {
        let Some(password_hash) = self.password_hash else {
            return true;
        };
        let cookies = headers.get(axum::http::header::COOKIE).and_then(|h| h.to_str().ok()).unwrap_or("");
        crate::common::util::extract_cookie_value(cookies, &self.cookie_name())
            .is_some_and(|value| crate::common::util::verify_access_token(self.id, password_hash, value))
    }

    /// [`Self::unlocked`], as the answer to a request that is not: 401.
    pub(crate) fn require_unlocked(&self, headers: &HeaderMap) -> Result<(), AppError> {
        if self.unlocked(headers) {
            Ok(())
        } else {
            Err(AppError::new(StatusCode::UNAUTHORIZED, "Password verification required"))
        }
    }

    /// The unlock: the password checked against the link's budgets in
    /// `limits` (unless the request already holds the cookie: it is not asked
    /// again, and not counted, SD-13), then 200 with the unlock cookie; 401
    /// for a wrong password, 429 for a visitor past its budget.
    pub(crate) async fn unlock(
        &self,
        limits: &PasswordLimits,
        headers: &HeaderMap,
        provided: Option<String>,
    ) -> Result<Response, AppError> {
        if let Some(hash) = self.password_hash {
            if !self.unlocked(headers) {
                match check_link_password(limits, self.scope.name(), self.id, headers, hash, provided).await {
                    LinkPasswordCheck::Right => {}
                    LinkPasswordCheck::Wrong => return Err(AppError::new(StatusCode::UNAUTHORIZED, "Invalid password")),
                    LinkPasswordCheck::Throttled(retry) => {
                        return Err(AppError::new(StatusCode::TOO_MANY_REQUESTS, format!("Too many attempts. Retry in {retry}s.")))
                    }
                }
            }
        }
        use axum_extra::extract::cookie::{Cookie, SameSite};
        let value = crate::common::util::sign_access_token(self.id, self.password_hash.unwrap_or(""));
        let cookie = Cookie::build((self.cookie_name(), value))
            .path("/")
            .http_only(true)
            .secure(crate::api::auth::cookie_secure())
            .same_site(SameSite::Lax)
            .build();
        let mut response = StatusCode::OK.into_response();
        let header = axum::http::HeaderValue::from_str(&cookie.to_string()).map_err(|e| AppError::internal(e.to_string()))?;
        response.headers_mut().insert(axum::http::header::SET_COOKIE, header);
        Ok(response)
    }
}

/// The two keys a public password check counts failures against: the link's
/// and the visitor's. The visitor is the client address with an IPv6 one cut
/// to its /64 (a visitor owns the whole range, so a fresh address in it is
/// not a fresh visitor: security-review-fixes-2026-10-10.md SD-13).
fn password_attempt_keys(
    scope: &str,
    link_id: &str,
    headers: &axum::http::HeaderMap,
) -> (String, String) {
    let link_key = format!("{scope}:{link_id}");
    let client_key = format!(
        "{scope}:{link_id}:{}",
        crate::common::heavy_read::source_key(&crate::api::util::client_ip(headers))
    );
    (link_key, client_key)
}

/// How a public link's password check ended.
enum LinkPasswordCheck {
    Right,
    Wrong,
    /// Turned away before checking; retry after this many seconds.
    Throttled(u64),
}

/// Check the password of a public share or page link, with the budgets of
/// SD-13: each visitor gets a few failures per window, and a link that is
/// being guessed at makes its checks take turns (never a lock-out for
/// everyone). Whoever holds a valid unlock cookie must not come here: they
/// are not counted.
async fn check_link_password(
    limits: &PasswordLimits,
    scope: &str,
    link_id: &str,
    headers: &axum::http::HeaderMap,
    stored_hash: &str,
    provided: Option<String>,
) -> LinkPasswordCheck {
    use crate::api::password_limits::{PasswordGate, PASSWORD_MAX_ATTEMPTS};
    use crate::common::util::verify_password_blocking;
    let (link_key, client_key) = password_attempt_keys(scope, link_id, headers);
    // Counted before it is checked (SE-74): the budget of this visitor, and
    // the link's failures for the pacing, include the checks still running.
    let mut attempt = match limits.reserve(&[
        (&client_key, Some(PASSWORD_MAX_ATTEMPTS)),
        (&link_key, None),
    ]) {
        Ok(attempt) => attempt,
        Err(retry) => return LinkPasswordCheck::Throttled(retry),
    };
    match limits.pace(&link_key, &client_key, attempt.count_before(&link_key)) {
        PasswordGate::Open => {}
        PasswordGate::Wait(wait) => tokio::time::sleep(wait).await,
        PasswordGate::Refused { retry_after_secs } => {
            attempt.give_back_all();
            return LinkPasswordCheck::Throttled(retry_after_secs);
        }
    }
    attempt.start_check();
    if verify_password_blocking(provided.unwrap_or_default(), stored_hash.to_string()).await {
        // The right password is not a failure of the link; the visitor's own
        // count is cleared as a whole.
        attempt.give_back(&[&link_key]);
        limits.clear(&client_key);
        limits.trust_source(&client_key);
        LinkPasswordCheck::Right
    } else {
        attempt.keep();
        LinkPasswordCheck::Wrong
    }
}


#[cfg(test)]
mod link_password_tests {
    use super::*;

    fn from(address: &str) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(crate::api::util::CLIENT_ADDRESS_HEADER, address.parse().unwrap());
        headers
    }

    #[test]
    fn an_ipv6_visitor_is_one_key_for_its_whole_64() {
        let (_, a) = password_attempt_keys("share", "tok", &from("2001:db8:1:2:aaaa::1"));
        let (_, b) = password_attempt_keys("share", "tok", &from("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
        let (_, other) = password_attempt_keys("share", "tok", &from("2001:db8:1:3::1"));
        assert_eq!(a, b);
        assert_ne!(a, other);
        let (_, v4) = password_attempt_keys("share", "tok", &from("198.51.100.7"));
        assert_eq!(v4, "share:tok:198.51.100.7");
    }

    /// SD-13: addresses that fail again and again make the link slow, not
    /// closed. A new visitor with the right password still gets in, and the
    /// failed ones are turned into waits rather than a refusal for all.
    #[tokio::test]
    async fn a_guessed_link_still_opens_for_the_right_password() {
        let limits = PasswordLimits::default();
        let hash = crate::common::util::hash_password("right");
        let link = "guessed-link";
        for i in 0..4 {
            let from_here = from(&format!("203.0.113.{i}"));
            // Each guesser stays within its own budget of 10. The link has
            // the 20 free failures by the end; the checks were not paced.
            for _ in 0..5 {
                let _ = check_link_password(&limits, "share", link, &from_here, &hash, Some("wrong".into())).await;
            }
        }
        let reader = from("198.51.100.200");
        match check_link_password(&limits, "share", link, &reader, &hash, Some("right".into())).await {
            LinkPasswordCheck::Right => {}
            LinkPasswordCheck::Wrong => panic!("the right password was refused"),
            LinkPasswordCheck::Throttled(_) => panic!("a new visitor was locked out"),
        }
        // Having got in once, the same visitor is no longer held back.
        match check_link_password(&limits, "share", link, &reader, &hash, Some("right".into())).await {
            LinkPasswordCheck::Right => {}
            _ => panic!("a trusted visitor was held back"),
        }
    }

    /// One visitor still has its own small budget, and is turned away past it.
    #[tokio::test]
    async fn one_visitor_is_limited_to_its_own_budget() {
        let limits = PasswordLimits::default();
        let hash = crate::common::util::hash_password("right");
        let guesser = from("2001:db8:9:9::5");
        for _ in 0..10 {
            assert!(matches!(
                check_link_password(&limits, "share", "own-budget", &guesser, &hash, Some("x".into())).await,
                LinkPasswordCheck::Wrong
            ));
        }
        // An address elsewhere in the /64 shares the count.
        let neighbour = from("2001:db8:9:9::77");
        assert!(matches!(
            check_link_password(&limits, "share", "own-budget", &neighbour, &hash, Some("right".into())).await,
            LinkPasswordCheck::Throttled(_)
        ));
    }

    /// SE-74: attempts that arrive together are counted before any of them
    /// is checked. One source's budget is 10 failures; the guesses that were
    /// in flight when the 10th was recorded used to be checked as well.
    #[tokio::test]
    async fn concurrent_guesses_from_one_source_stay_within_its_budget() {
        use crate::api::password_limits::PASSWORD_MAX_ATTEMPTS;
        let limits = PasswordLimits::default();
        let hash = crate::common::util::hash_password("right");
        let guesser = from("203.0.113.77");
        let tries = (0..24).map(|_| {
            check_link_password(&limits, "share", "race-link-one-source", &guesser, &hash, Some("wrong".into()))
        });
        let results = futures::future::join_all(tries).await;
        let checked = results.iter().filter(|r| matches!(r, LinkPasswordCheck::Wrong)).count();
        let turned_away = results.iter().filter(|r| matches!(r, LinkPasswordCheck::Throttled(_))).count();
        assert!(checked <= PASSWORD_MAX_ATTEMPTS as usize, "{checked} guesses were checked");
        assert_eq!(checked + turned_away, 24);
    }

    /// A caller that goes away while its check runs still spent the guess:
    /// the check goes on in the blocking thread, so the budget does not get
    /// it back.
    #[tokio::test]
    async fn a_guess_that_is_dropped_while_it_is_checked_still_counts() {
        use crate::api::password_limits::PASSWORD_MAX_ATTEMPTS;
        let limits = PasswordLimits::default();
        let hash = crate::common::util::hash_password("right");
        let guesser = from("203.0.113.78");
        let (_, client_key) = password_attempt_keys("share", "race-link-dropped", &guesser);
        for _ in 0..PASSWORD_MAX_ATTEMPTS {
            let attempt = check_link_password(&limits, "share", "race-link-dropped", &guesser, &hash, Some("x".into()));
            // Polled once (so the check has started), then dropped.
            let _ = tokio::time::timeout(std::time::Duration::from_millis(1), attempt).await;
        }
        assert_eq!(limits.failed_count(&client_key), PASSWORD_MAX_ATTEMPTS);
        assert!(matches!(
            check_link_password(&limits, "share", "race-link-dropped", &guesser, &hash, Some("right".into())).await,
            LinkPasswordCheck::Throttled(_)
        ));
    }
}

#[cfg(test)]
mod guard_tests {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// AR-30: one HTML escape (`common::encoding::escape_html`) and one
    /// percent-encoding (`common::encoding::percent_encode_component`). XML
    /// has its own escape (`common::xml_text`, WebDAV's and the scores'): it
    /// also replaces the characters XML 1.0 cannot hold.
    #[test]
    fn markup_is_escaped_and_urls_encoded_in_one_place() {
        let escape = regex::Regex::new(r#"push_str\("&amp;"\)|replace\('&', "&amp;"\)"#).unwrap();
        let hex_table = regex::Regex::new(r#"b"0123456789ABCDEF""#).unwrap();
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                let escape_here = escape.is_match(line) && rel != "src/common/encoding.rs" && rel != "core/src/xml_text.rs";
                let encode_here = hex_table.is_match(line) && rel != "src/common/encoding.rs";
                if escape_here || encode_here {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "use common::encoding's escape and encoding:\n{}", found.join("\n"));
    }
}
