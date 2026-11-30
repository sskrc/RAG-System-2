//! Awareness (cursors and presence): the y-protocols encoding read and
//! written, the user in it stamped, a leaving client's removal, and stale
//! states dropped.

use super::*;

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) fn prune_stale_awareness(inner: &mut CollabSessionInner) {
    let now = now_ms();
    inner
        .awareness_updates
        .retain(|_, state| now.saturating_sub(state.last_seen_ms) <= ACTIVE_AWARENESS_TTL_MS);
}

pub(super) fn read_var_u64(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut value: u64 = 0;
    let mut shift = 0u32;
    loop {
        let byte = *buf.get(*pos)?;
        *pos += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
        shift += 7;
        if shift >= 64 {
            return None;
        }
    }
}

pub(super) fn write_var_u64(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            return;
        }
    }
}

pub(super) fn read_var_string<'a>(buf: &'a [u8], pos: &mut usize) -> Option<&'a str> {
    let len = usize::try_from(read_var_u64(buf, pos)?).ok()?;
    let end = pos.checked_add(len)?;
    let text = std::str::from_utf8(buf.get(*pos..end)?).ok()?;
    *pos = end;
    Some(text)
}

/// A y-protocols awareness update with the user in every state set to who
/// the connection is: `user.name` and `user.uid` from the session, the colour
/// and client id the client chose kept, anything else in `user` dropped. The
/// update used to be relayed as sent, so a participant could show its cursor
/// under someone else's name (security-review-fixes-2026-10-06.md SR-56). A removal
/// (`null`) passes as it is.
pub(super) fn stamp_awareness(update_b64: &str, identity: &CollabIdentity) -> Result<String, String> {
    let invalid = || "Invalid awareness update".to_string();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(update_b64.trim())
        .map_err(|err| format!("Invalid awareness update: {}", err))?;
    if bytes.is_empty() {
        return Err("Awareness update is empty".to_string());
    }
    let mut pos = 0;
    let count = read_var_u64(&bytes, &mut pos).ok_or_else(invalid)?;
    if count == 0 || count > 64 {
        return Err(invalid());
    }
    let mut out = Vec::with_capacity(bytes.len() + 64);
    write_var_u64(&mut out, count);
    for _ in 0..count {
        let client = read_var_u64(&bytes, &mut pos).ok_or_else(invalid)?;
        let clock = read_var_u64(&bytes, &mut pos).ok_or_else(invalid)?;
        let state = read_var_string(&bytes, &mut pos).ok_or_else(invalid)?;
        let mut value: serde_json::Value = serde_json::from_str(state).map_err(|_| invalid())?;
        if let Some(fields) = value.as_object_mut() {
            let chosen = fields.remove("user");
            let mut user = serde_json::Map::new();
            for kept in ["color", "clientId"] {
                if let Some(field) = chosen.as_ref().and_then(|user| user.get(kept)) {
                    user.insert(kept.to_string(), field.clone());
                }
            }
            user.insert("name".to_string(), serde_json::Value::String(identity.name.clone()));
            user.insert("uid".to_string(), serde_json::Value::from(identity.uid));
            fields.insert("user".to_string(), serde_json::Value::Object(user));
        } else if !value.is_null() {
            return Err(invalid());
        }
        let state = value.to_string();
        write_var_u64(&mut out, client);
        write_var_u64(&mut out, clock);
        write_var_u64(&mut out, state.len() as u64);
        out.extend_from_slice(state.as_bytes());
    }
    if pos != bytes.len() {
        return Err(invalid());
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(out))
}

/// The Yjs client ids an awareness update speaks for, each once.
pub(super) fn awareness_client_ids(update_b64: &str) -> Option<Vec<u64>> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(update_b64.trim()).ok()?;
    let mut pos = 0;
    let count = read_var_u64(&bytes, &mut pos)?;
    if count == 0 || count > 64 {
        return None;
    }
    let mut ids = Vec::new();
    for _ in 0..count {
        let client = read_var_u64(&bytes, &mut pos)?;
        read_var_u64(&bytes, &mut pos)?;
        read_var_string(&bytes, &mut pos)?;
        if !ids.contains(&client) {
            ids.push(client);
        }
    }
    Some(ids)
}

/// Builds a y-protocols awareness update that removes every client contained
/// in `update_b64` (their last-known awareness state).
pub(super) fn craft_awareness_removal(update_b64: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(update_b64.trim())
        .ok()?;
    let mut pos = 0;
    let count = read_var_u64(&bytes, &mut pos)?;
    if count == 0 || count > 64 {
        return None;
    }

    let mut entries = Vec::new();
    for _ in 0..count {
        let client = read_var_u64(&bytes, &mut pos)?;
        let clock = read_var_u64(&bytes, &mut pos)?;
        let len = read_var_u64(&bytes, &mut pos)? as usize;
        pos = pos.checked_add(len)?;
        if pos > bytes.len() {
            return None;
        }
        entries.push((client, clock));
    }

    let mut out = Vec::new();
    write_var_u64(&mut out, entries.len() as u64);
    for (client, clock) in entries {
        write_var_u64(&mut out, client);
        write_var_u64(&mut out, clock.wrapping_add(1));
        write_var_u64(&mut out, 4);
        out.extend_from_slice(b"null");
    }
    Some(base64::engine::general_purpose::STANDARD.encode(out))
}
