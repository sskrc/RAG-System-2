//! A user's session cookies, kept over the browser's restart (K2).
//!
//! Chromium writes a cookie with an expiry to the profile and drops one without
//! (a "session cookie", which many sites log in with) when it ends. The browser
//! is stopped when it is idle, so a login of that kind would last ten minutes.
//! So the session cookies are read from the running browser now and then and
//! when it stops (`Storage.getCookies`), kept in a file of root's for the user
//! (`<BROWSER_STATE>/<uid>.json`, 0600, in a directory of root's 0700: not in the
//! browser's home, where its uid could write what it is handed back), and given
//! to the next browser of the user (`Storage.setCookies`).

use serde_json::{Map, Value};
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

/// The most session cookies kept for a user, and the biggest file read back.
const MAX_COOKIES: usize = 3000;
const MAX_FILE: u64 = 8 * 1024 * 1024;

fn file_of(uid: u32, state: &Path) -> PathBuf {
    state.join(format!("{uid}.json"))
}

/// A cookie as `Storage.setCookies` takes it (`Network.CookieParam`), from one
/// `Storage.getCookies` gave (`Network.Cookie`): the fields the one has of the other.
fn as_param(cookie: &Value) -> Option<Value> {
    let cookie = cookie.as_object()?;
    let mut param = Map::new();
    for key in ["name", "value", "domain", "path", "secure", "httpOnly", "sameSite", "priority", "sourceScheme", "sourcePort", "partitionKey"] {
        if let Some(value) = cookie.get(key) {
            param.insert(key.to_string(), value.clone());
        }
    }
    (param.contains_key("name") && param.contains_key("domain")).then_some(Value::Object(param))
}

/// Keeps the session cookies among `all` (what the browser has) for `uid`.
pub fn keep(uid: u32, state: &Path, all: &[Value]) -> std::io::Result<()> {
    let session: Vec<Value> = all.iter().filter(|cookie| cookie.get("session").and_then(Value::as_bool) == Some(true)).filter_map(as_param).take(MAX_COOKIES).collect();
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(state)?;
    let path = file_of(uid, state);
    let part = path.with_extension(format!("part{}", std::process::id()));
    let _ = std::fs::remove_file(&part);
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&part)?;
    file.write_all(&serde_json::to_vec(&session).unwrap_or_default())?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&part, &path)
}

/// The session cookies kept for `uid`, as `Storage.setCookies` takes them, or
/// `None` when there are none.
pub fn kept(uid: u32, state: &Path) -> Option<Vec<Value>> {
    let path = file_of(uid, state);
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return None;
    }
    let cookies: Vec<Value> = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
    let cookies: Vec<Value> = cookies.iter().filter_map(as_param).take(MAX_COOKIES).collect();
    (!cookies.is_empty()).then_some(cookies)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn only_the_session_cookies_are_kept_and_given_back_as_the_browser_takes_them() {
        let dir = std::env::temp_dir().join(format!("rag-browser-cookies-{}", uuid::Uuid::new_v4()));
        let state = dir.join("state");
        let all = vec![
            json!({"name": "sid", "value": "s", "domain": ".example.com", "path": "/", "expires": -1, "size": 4, "httpOnly": true, "secure": true, "session": true, "sameSite": "Lax", "priority": "Medium", "sourceScheme": "Secure", "sourcePort": 443}),
            json!({"name": "pref", "value": "p", "domain": "example.com", "path": "/", "expires": 2_000_000_000.0, "session": false}),
        ];
        keep(1000, &state, &all).unwrap();
        let meta = std::fs::metadata(state.join("1000.json")).unwrap();
        assert_eq!(meta.permissions().mode() & 0o777, 0o600, "root's alone");
        assert_eq!(std::fs::metadata(&state).unwrap().permissions().mode() & 0o777, 0o700);
        let back = kept(1000, &state).unwrap();
        assert_eq!(back.len(), 1, "the one with an expiry is the profile's: {back:?}");
        assert_eq!(back[0]["name"], "sid");
        assert!(back[0].get("session").is_none() && back[0].get("size").is_none() && back[0].get("expires").is_none(), "only what CookieParam has: {back:?}");
        assert_eq!(kept(1001, &state), None, "another user's are not given");
        keep(1000, &state, &[]).unwrap();
        assert_eq!(kept(1000, &state), None);
        let _ = std::fs::remove_dir_all(dir);
    }
}
