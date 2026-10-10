//! Per-user photo-index directory and extension rules.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

impl PhotoStore {
    pub fn get_user_index_settings(
        &self,
        uid: u32,
    ) -> Result<PhotoUserIndexSettings, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let row = conn
            .query_row(
                "SELECT mode, updated_at FROM photo_user_index_settings WHERE uid = ?1",
                params![uid as i64],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()?;
        let (mode, updated_at) = row
            .map(|(mode, updated_at)| (normalize_index_mode(&mode), Some(updated_at)))
            .unwrap_or_else(|| ("blacklist".to_string(), None));

        let mut directory_rules = HashMap::new();
        // Rules are keyed by inode; the path is whatever the tree says today.
        let mut dir_stmt = conn.prepare(
            "SELECT (SELECT MIN(p.path) FROM inode_paths p WHERE p.ino = dr.ino), dr.enabled
             FROM photo_user_index_dir_rules dr WHERE dr.uid = ?1",
        )?;
        for row in dir_stmt.query_map(params![uid as i64], |row| {
            Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)? != 0))
        })? {
            let (path, enabled) = row?;
            if let Some(path) = path {
                directory_rules.insert(path, enabled);
            }
        }

        let mut extension_rules = HashMap::new();
        let mut ext_stmt = conn.prepare(
            "SELECT extension, enabled FROM photo_user_index_extension_rules WHERE uid = ?1 ORDER BY extension ASC",
        )?;
        for row in ext_stmt.query_map(params![uid as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
        })? {
            let (extension, enabled) = row?;
            extension_rules.insert(extension, enabled);
        }

        Ok(PhotoUserIndexSettings {
            uid,
            mode,
            directory_rules,
            extension_rules,
            updated_at,
        })
    }

    pub fn save_user_index_settings(
        &self,
        uid: u32,
        mode: String,
        directory_rules: Vec<(u64, bool)>,
        extension_rules: Vec<(String, bool)>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mode = normalize_index_mode(&mode);
        let now = unix_now();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.execute(
            r#"
            INSERT INTO photo_user_index_settings (uid, mode, updated_at)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(uid) DO UPDATE SET
                mode = excluded.mode,
                updated_at = excluded.updated_at
            "#,
            params![uid as i64, mode, now],
        )?;
        tx.execute(
            "DELETE FROM photo_user_index_dir_rules WHERE uid = ?1",
            params![uid as i64],
        )?;
        tx.execute(
            "DELETE FROM photo_user_index_extension_rules WHERE uid = ?1",
            params![uid as i64],
        )?;

        let mut seen_dirs = HashSet::new();
        for (ino, enabled) in directory_rules {
            if !seen_dirs.insert(ino) {
                continue;
            }
            tx.execute(
                r#"
                INSERT INTO photo_user_index_dir_rules (uid, ino, enabled, updated_at)
                VALUES (?1, ?2, ?3, ?4)
                "#,
                params![uid as i64, ino as i64, bool_to_i64(enabled), now],
            )?;
        }

        let mut seen_exts = HashSet::new();
        for (extension, enabled) in extension_rules {
            let Some(extension) = normalize_index_extension(&extension) else {
                continue;
            };
            if !seen_exts.insert(extension.clone()) {
                continue;
            }
            tx.execute(
                r#"
                INSERT INTO photo_user_index_extension_rules (uid, extension, enabled, updated_at)
                VALUES (?1, ?2, ?3, ?4)
                "#,
                params![uid as i64, extension, bool_to_i64(enabled), now],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn asset_index_visible_for_user(
        &self,
        uid: u32,
        asset: &PhotoAsset,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let settings = self.get_user_index_settings(uid)?;
        Ok(asset_index_visible_with_settings(&settings, asset))
    }

    pub fn effective_index_dir_enabled(
        mode: &str,
        rules: &HashMap<String, bool>,
        path: &str,
    ) -> bool {
        effective_dir_enabled(mode, rules, path)
    }

    pub fn effective_index_extension_enabled(
        mode: &str,
        rules: &HashMap<String, bool>,
        extension: &str,
    ) -> bool {
        let default_enabled = index_default_enabled(mode);
        normalize_index_extension(extension)
            .and_then(|extension| rules.get(&extension).copied())
            .unwrap_or(default_enabled)
    }
}

pub(super) fn normalize_dir_prefixes(values: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for value in values {
        let mut trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        if !trimmed.starts_with('/') {
            trimmed.insert(0, '/');
        }
        while trimmed.len() > 1 && trimmed.ends_with('/') {
            trimmed.pop();
        }
        if !out.contains(&trimmed) {
            out.push(trimmed);
        }
    }
    out
}

pub(super) fn normalize_index_mode(mode: &str) -> String {
    match mode.trim().to_ascii_lowercase().as_str() {
        "whitelist" => "whitelist".to_string(),
        _ => "blacklist".to_string(),
    }
}

pub(super) fn index_default_enabled(mode: &str) -> bool {
    normalize_index_mode(mode) != "whitelist"
}

pub(super) fn append_user_index_filter(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    uid: u32,
    prefix: &str,
) {
    // Always qualified: inside the rule subquery below, a bare `extension`
    // is the rule's own column (`er.extension = LOWER(er.extension)`), so
    // the first rule of the user decided for every photo.
    let prefix = if prefix.is_empty() { "photo_asset_view." } else { prefix };
    let extension_col = format!("{prefix}extension");
    let path_col = format!("{prefix}virtual_path");
    sql.push_str(&format!(
        r#"
        AND COALESCE(
            (
                SELECT er.enabled
                FROM photo_user_index_extension_rules er
                WHERE er.uid = ? AND er.extension = LOWER({extension_col})
                LIMIT 1
            ),
            CASE COALESCE(
                (SELECT s.mode FROM photo_user_index_settings s WHERE s.uid = ?),
                'blacklist'
            ) WHEN 'whitelist' THEN 0 ELSE 1 END
        ) != 0
        "#
    ));
    params.push(Box::new(uid as i64));
    params.push(Box::new(uid as i64));

    sql.push_str(&format!(
        r#"
        AND COALESCE(
            (
                SELECT dr.enabled
                FROM photo_user_index_dir_rules dr
                JOIN inode_paths rp ON rp.ino = dr.ino
                WHERE dr.uid = ?
                  AND (
                    rp.path = '/'
                    OR {path_col} = rp.path
                    OR substr({path_col}, 1, length(rp.path) + 1) = rp.path || '/'
                  )
                ORDER BY length(rp.path) DESC
                LIMIT 1
            ),
            CASE COALESCE(
                (SELECT s.mode FROM photo_user_index_settings s WHERE s.uid = ?),
                'blacklist'
            ) WHEN 'whitelist' THEN 0 ELSE 1 END
        ) != 0
        "#
    ));
    params.push(Box::new(uid as i64));
    params.push(Box::new(uid as i64));
}

pub(super) fn asset_index_visible_with_settings(
    settings: &PhotoUserIndexSettings,
    asset: &PhotoAsset,
) -> bool {
    let extension_enabled = PhotoStore::effective_index_extension_enabled(
        &settings.mode,
        &settings.extension_rules,
        &asset.extension,
    );
    let directory_enabled = effective_dir_enabled(
        &settings.mode,
        &settings.directory_rules,
        &asset_dir_path(&asset.virtual_path),
    );
    extension_enabled && directory_enabled
}

pub(super) fn effective_dir_enabled(mode: &str, rules: &HashMap<String, bool>, path: &str) -> bool {
    let default_enabled = index_default_enabled(mode);
    let Some(mut current) = normalize_index_dir_path(path) else {
        return default_enabled;
    };
    loop {
        if let Some(enabled) = rules.get(&current) {
            return *enabled;
        }
        if current == "/" {
            return default_enabled;
        }
        current = parent_index_dir(&current);
    }
}

pub(super) fn normalize_index_dir_path(path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed == "/" {
        return Some("/".to_string());
    }
    let joined = trimmed
        .trim_matches('/')
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    if joined.is_empty() {
        Some("/".to_string())
    } else {
        Some(format!("/{joined}"))
    }
}

pub(super) fn normalize_index_extension(extension: &str) -> Option<String> {
    let value = extension
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

pub(super) fn parent_index_dir(path: &str) -> String {
    if path == "/" {
        return "/".to_string();
    }
    match path.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(index) => path[..index].to_string(),
    }
}
