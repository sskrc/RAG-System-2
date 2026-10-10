//! People and person groups, including the multi-parent group graph.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

impl PhotoStore {
    pub fn list_people(
        &self,
    ) -> Result<Vec<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt =
            conn.prepare("SELECT id FROM photo_people ORDER BY display_name COLLATE NOCASE ASC")?;
        let ids = stmt
            .query_map([], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut people = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(person) = load_person(&conn, id)? {
                people.push(person);
            }
        }
        Ok(people)
    }

    pub fn get_person(
        &self,
        person_id: i64,
    ) -> Result<Option<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(load_person(&self.reader(), person_id)?)
    }

    /// Who created the person through the API, if anyone recorded it. A
    /// person with no cluster has no photo to answer "may you change it",
    /// so its creator does (security-review-2026-10-06.md SR-22).
    pub fn person_creator(
        &self,
        person_id: i64,
    ) -> Result<Option<u32>, Box<dyn std::error::Error + Send + Sync>> {
        let creator = self
            .reader()
            .query_row(
                "SELECT created_by FROM photo_people WHERE id = ?1",
                params![person_id],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()?
            .flatten();
        Ok(creator.and_then(|uid| u32::try_from(uid).ok()))
    }

    pub fn set_person_creator(
        &self,
        person_id: i64,
        uid: u32,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.writer().execute(
            "UPDATE photo_people SET created_by = ?1 WHERE id = ?2",
            params![uid as i64, person_id],
        )?;
        Ok(())
    }

    /// Who made person group `group_id` through the API, if anyone did
    /// (SC-61).
    pub fn person_group_creator(
        &self,
        group_id: i64,
    ) -> Result<Option<u32>, Box<dyn std::error::Error + Send + Sync>> {
        let creator = self
            .reader()
            .query_row(
                "SELECT created_by FROM photo_person_groups WHERE id = ?1",
                params![group_id],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()?
            .flatten();
        Ok(creator.and_then(|uid| u32::try_from(uid).ok()))
    }

    pub fn get_person_group(
        &self,
        group_id: i64,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(load_person_group(&self.reader(), group_id)?)
    }

    pub fn list_person_groups(
        &self,
    ) -> Result<Vec<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt =
            conn.prepare("SELECT id FROM photo_person_groups ORDER BY updated_at DESC, id ASC")?;
        let ids = stmt
            .query_map([], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut groups = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(group) = load_person_group(&conn, id)? {
                groups.push(group);
            }
        }
        Ok(groups)
    }

    pub fn create_person_group(
        &self,
        name: String,
        description: Option<String>,
        parent_group_ids: Vec<i64>,
        members: Vec<i64>,
    ) -> Result<PhotoPersonGroup, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_group_with_membership_mode(
            None,
            name,
            description,
            parent_group_ids,
            members,
            None,
        )
    }

    pub fn create_person_group_with_exclusive_members(
        &self,
        name: String,
        description: Option<String>,
        parent_group_ids: Vec<i64>,
        members: Vec<i64>,
        leaving: GroupsToLeave<'_>,
    ) -> Result<PhotoPersonGroup, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_group_with_membership_mode(
            None,
            name,
            description,
            parent_group_ids,
            members,
            Some(leaving),
        )
    }

    /// A group `uid` makes through the API, which it may change afterwards
    /// whoever its members are (SC-61). `exclusive`: the members leave their
    /// other groups (those it names).
    pub fn create_person_group_by(
        &self,
        uid: u32,
        name: String,
        description: Option<String>,
        parent_group_ids: Vec<i64>,
        members: Vec<i64>,
        exclusive: Option<GroupsToLeave<'_>>,
    ) -> Result<PhotoPersonGroup, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_group_with_membership_mode(
            Some(uid),
            name,
            description,
            parent_group_ids,
            members,
            exclusive,
        )
    }

    /// `exclusive`: the members leave their other groups (those it names).
    pub(super) fn create_person_group_with_membership_mode(
        &self,
        created_by: Option<u32>,
        name: String,
        description: Option<String>,
        parent_group_ids: Vec<i64>,
        members: Vec<i64>,
        exclusive: Option<GroupsToLeave<'_>>,
    ) -> Result<PhotoPersonGroup, Box<dyn std::error::Error + Send + Sync>> {
        let name = clean_group_name(name)?;
        let description = clean_optional(description);
        let now = unix_now();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.execute(
            r#"
            INSERT INTO photo_person_groups (
                name, description, created_at, updated_at, created_by
            ) VALUES (?1, ?2, ?3, ?3, ?4)
            "#,
            params![name, description, now, created_by.map(i64::from)],
        )?;
        let group_id = tx.last_insert_rowid();
        replace_person_group_parents(&tx, group_id, &parent_group_ids, now)?;
        if let Some(leaving) = exclusive {
            move_people_to_person_group(&tx, group_id, &members, leaving, now)?;
        } else {
            replace_person_group_members(&tx, group_id, &members, now)?;
        }
        let group = load_person_group(&tx, group_id)?
            .ok_or_else(|| "created person group not found".to_string())?;
        tx.commit()?;
        Ok(group)
    }

    pub fn update_person_group(
        &self,
        group_id: i64,
        name: Option<String>,
        description: Option<String>,
        parent_group_ids: Option<Vec<i64>>,
        members: Option<Vec<i64>>,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        self.update_person_group_with_membership_mode(
            group_id,
            name,
            description,
            parent_group_ids,
            members,
            None,
        )
    }

    pub fn update_person_group_with_exclusive_members(
        &self,
        group_id: i64,
        name: Option<String>,
        description: Option<String>,
        parent_group_ids: Option<Vec<i64>>,
        members: Option<Vec<i64>>,
        leaving: GroupsToLeave<'_>,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        self.update_person_group_with_membership_mode(
            group_id,
            name,
            description,
            parent_group_ids,
            members,
            Some(leaving),
        )
    }

    pub(super) fn update_person_group_with_membership_mode(
        &self,
        group_id: i64,
        name: Option<String>,
        description: Option<String>,
        parent_group_ids: Option<Vec<i64>>,
        members: Option<Vec<i64>>,
        exclusive: Option<GroupsToLeave<'_>>,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some(current) = load_person_group(&tx, group_id)? else {
            return Ok(None);
        };
        let next_name = match name {
            Some(value) => clean_group_name(value)?,
            None => current.name,
        };
        let next_description = description
            .map(|value| clean_optional(Some(value)))
            .unwrap_or(current.description);
        let now = unix_now();
        tx.execute(
            r#"
            UPDATE photo_person_groups
            SET name = ?1, description = ?2, updated_at = ?3
            WHERE id = ?4
            "#,
            params![next_name, next_description, now, group_id],
        )?;
        if let Some(parent_group_ids) = parent_group_ids {
            replace_person_group_parents(&tx, group_id, &parent_group_ids, now)?;
        }
        if let Some(members) = members {
            if let Some(leaving) = exclusive {
                replace_person_group_members(&tx, group_id, &members, now)?;
                move_people_to_person_group(&tx, group_id, &members, leaving, now)?;
            } else {
                replace_person_group_members(&tx, group_id, &members, now)?;
            }
        }
        let group = load_person_group(&tx, group_id)?;
        tx.commit()?;
        Ok(group)
    }

    pub fn move_people_to_person_group(
        &self,
        group_id: i64,
        person_ids: Vec<i64>,
        leaving: GroupsToLeave<'_>,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if load_person_group(&tx, group_id)?.is_none() {
            return Ok(None);
        }
        let now = unix_now();
        move_people_to_person_group(&tx, group_id, &person_ids, leaving, now)?;
        let group = load_person_group(&tx, group_id)?;
        tx.commit()?;
        Ok(group)
    }

    pub fn unassign_people_from_person_groups(
        &self,
        person_ids: Vec<i64>,
        leaving: GroupsToLeave<'_>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        unassign_people_from_person_groups(&tx, &person_ids, leaving, unix_now())?;
        tx.commit()?;
        Ok(())
    }

    pub fn delete_person_group(
        &self,
        group_id: i64,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        Ok(conn.execute(
            "DELETE FROM photo_person_groups WHERE id = ?1",
            params![group_id],
        )? > 0)
    }

    pub fn create_person(
        &self,
        display_name: String,
        aliases: Vec<String>,
        cluster_ids: Vec<i64>,
    ) -> Result<PhotoPerson, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_as(None, display_name, aliases, cluster_ids)
    }

    /// [`Self::create_person`] recording who created it, whose people its
    /// name has to differ from (0009).
    pub fn create_person_as(
        &self,
        creator: Option<u32>,
        display_name: String,
        aliases: Vec<String>,
        cluster_ids: Vec<i64>,
    ) -> Result<PhotoPerson, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_with_unnamed_state(creator, display_name, aliases, cluster_ids, false)
    }

    pub fn create_unnamed_person(
        &self,
        display_name: String,
        aliases: Vec<String>,
        cluster_ids: Vec<i64>,
    ) -> Result<PhotoPerson, Box<dyn std::error::Error + Send + Sync>> {
        self.create_unnamed_person_as(None, display_name, aliases, cluster_ids)
    }

    pub fn create_unnamed_person_as(
        &self,
        creator: Option<u32>,
        display_name: String,
        aliases: Vec<String>,
        cluster_ids: Vec<i64>,
    ) -> Result<PhotoPerson, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_with_unnamed_state(creator, display_name, aliases, cluster_ids, true)
    }

    /// The people `creator` made that are named `display_name` (the same
    /// name once case and spacing are set aside), other than `except`. The
    /// caller decides which of them the user it answers may know of (SD-26).
    pub fn people_named_by(
        &self,
        creator: Option<u32>,
        display_name: &str,
        except: Option<i64>,
    ) -> Result<Vec<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT id FROM photo_people
             WHERE COALESCE(created_by, -1) = COALESCE(?1, -1) AND normalized_name = ?2 AND id IS NOT ?3",
        )?;
        let ids = stmt
            .query_map(
                params![creator.map(i64::from), normalize_person_name(display_name), except],
                |row| row.get::<_, i64>(0),
            )?
            .collect::<Result<Vec<_>, _>>()?;
        let mut people = Vec::new();
        for id in ids {
            if let Some(person) = load_person(&conn, id)? {
                people.push(person);
            }
        }
        Ok(people)
    }

    pub(super) fn create_person_with_unnamed_state(
        &self,
        creator: Option<u32>,
        display_name: String,
        aliases: Vec<String>,
        cluster_ids: Vec<i64>,
        is_unnamed: bool,
    ) -> Result<PhotoPerson, Box<dyn std::error::Error + Send + Sync>> {
        let display_name = display_name.trim().to_string();
        if display_name.is_empty() {
            return Err("display_name is required".into());
        }
        let normalized_name = normalize_person_name(&display_name);
        let aliases = clean_aliases(aliases);
        let aliases_json = serde_json::to_string(&aliases)?;
        let primary_cluster_id = cluster_ids.first().copied();
        let now = unix_now();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.execute(
            r#"
            INSERT INTO photo_people (
                display_name, normalized_name, aliases, primary_cluster_id, created_at, updated_at,
                created_by
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)
            "#,
            params![
                display_name,
                normalized_name,
                aliases_json,
                primary_cluster_id,
                now,
                creator.map(i64::from)
            ],
        )
        .map_err(name_conflict)?;
        let person_id = tx.last_insert_rowid();
        if is_unnamed {
            tx.execute(
                "INSERT INTO photo_unnamed_people (person_id) VALUES (?1)",
                params![person_id],
            )?;
        }
        replace_person_clusters(&tx, person_id, primary_cluster_id, &cluster_ids, now)?;
        let person =
            load_person(&tx, person_id)?.ok_or_else(|| "created person not found".to_string())?;
        tx.commit()?;
        Ok(person)
    }

    pub fn update_person(
        &self,
        person_id: i64,
        display_name: Option<String>,
        aliases: Option<Vec<String>>,
        primary_cluster_id: Option<i64>,
        cluster_ids: Option<Vec<i64>>,
    ) -> Result<Option<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let Some(current) = load_person(&conn, person_id)? else {
            return Ok(None);
        };
        let has_explicit_name = display_name
            .as_ref()
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false);
        let next_display = display_name
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or(current.display_name);
        let next_aliases = aliases.map(clean_aliases).unwrap_or(current.aliases);
        let next_primary = primary_cluster_id.or(current.primary_cluster_id);
        let aliases_json = serde_json::to_string(&next_aliases)?;
        let now = unix_now();
        conn.execute(
            r#"
            UPDATE photo_people
            SET display_name = ?1,
                normalized_name = ?2,
                aliases = ?3,
                primary_cluster_id = ?4,
                updated_at = ?5
            WHERE id = ?6
            "#,
            params![
                next_display,
                normalize_person_name(&next_display),
                aliases_json,
                next_primary,
                now,
                person_id
            ],
        )
        .map_err(name_conflict)?;
        if has_explicit_name {
            conn.execute(
                "DELETE FROM photo_unnamed_people WHERE person_id = ?1",
                params![person_id],
            )?;
        }
        if let Some(cluster_ids) = cluster_ids {
            replace_person_clusters(&conn, person_id, next_primary, &cluster_ids, now)?;
        }
        Ok(load_person(&conn, person_id)?)
    }

    /// The people `query` names among `allowed`, the ones the caller may see:
    /// the 20 are cut from those. Cut from everyone's and filtered
    /// afterwards, a person of the caller's own (named as they pleased) was a
    /// marker for whether 20 or more names of other people's came before it
    /// (SD-78).
    pub fn resolve_people(
        &self,
        query: &str,
        allowed: &HashSet<i64>,
    ) -> Result<Vec<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let needle = normalize_person_name(query);
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.reader();
        let pattern = like_pattern(&needle);
        let mut stmt = conn.prepare(
            r#"
            SELECT id
            FROM photo_people
            WHERE (normalized_name = ?1
                   OR normalized_name LIKE ?2 ESCAPE '\'
                   OR aliases LIKE ?2 ESCAPE '\')
              AND id IN (SELECT value FROM json_each(?3))
            ORDER BY CASE WHEN normalized_name = ?1 THEN 0 ELSE 1 END, display_name COLLATE NOCASE
            LIMIT 20
            "#,
        )?;
        let mut allowed_ids = allowed.iter().copied().collect::<Vec<_>>();
        allowed_ids.sort_unstable();
        let ids = stmt
            .query_map(params![needle, pattern, serde_json::to_string(&allowed_ids)?], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut people = Vec::new();
        for id in ids {
            if let Some(person) = load_person(&conn, id)? {
                people.push(person);
            }
        }
        Ok(people)
    }

    pub fn assign_cluster_to_person(
        &self,
        person_id: i64,
        cluster_id: i64,
        relation: &str,
    ) -> Result<Option<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if load_person(&tx, person_id)?.is_none() {
            return Ok(None);
        }
        ensure_cluster_exists(&tx, cluster_id)?;
        let now = unix_now();
        let mut owner_stmt = tx.prepare(
            "SELECT person_id FROM photo_person_clusters WHERE cluster_id = ?1 AND person_id != ?2",
        )?;
        let previous_owner_ids = owner_stmt
            .query_map(params![cluster_id, person_id], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(owner_stmt);
        tx.execute(
            "DELETE FROM photo_person_clusters WHERE cluster_id = ?1 AND person_id != ?2",
            params![cluster_id, person_id],
        )?;
        tx.execute(
            r#"
            INSERT INTO photo_person_clusters (person_id, cluster_id, relation, created_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(person_id, cluster_id) DO UPDATE SET relation = excluded.relation
            "#,
            params![person_id, cluster_id, clean_relation(relation), now],
        )?;
        tx.execute(
            "UPDATE photo_people SET primary_cluster_id = COALESCE(primary_cluster_id, ?1), updated_at = ?2 WHERE id = ?3",
            params![cluster_id, now, person_id],
        )?;
        repair_people_primary_clusters(&tx, &previous_owner_ids, now)?;
        let person = load_person(&tx, person_id)?;
        tx.commit()?;
        Ok(person)
    }

    pub fn merge_people(
        &self,
        source_person_id: i64,
        target_person_id: i64,
    ) -> Result<Option<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        self.merge_people_moving(source_person_id, target_person_id, None)
    }

    /// [`Self::merge_people`], moving only `moving` of the source's clusters
    /// when given (the ones the caller can see: SR-22). A source left with
    /// clusters stays, under its own name; one left with none goes, as in a
    /// whole merge.
    pub fn merge_people_moving(
        &self,
        source_person_id: i64,
        target_person_id: i64,
        moving: Option<&[i64]>,
    ) -> Result<Option<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        if source_person_id == target_person_id {
            let conn = self.writer();
            return load_person(&conn, target_person_id).map_err(|e| e.into());
        }

        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some(source) = load_person(&tx, source_person_id)? else {
            return Ok(None);
        };
        let Some(target) = load_person(&tx, target_person_id)? else {
            return Ok(None);
        };

        let mut merged_aliases = target.aliases.clone();
        merged_aliases.push(source.display_name.clone());
        merged_aliases.extend(source.aliases.clone());
        let merged_aliases = clean_aliases(merged_aliases);

        let (moved, kept): (Vec<i64>, Vec<i64>) = source
            .cluster_ids
            .iter()
            .copied()
            .partition(|id| moving.is_none_or(|moving| moving.contains(id)));
        let mut merged_cluster_ids = target.cluster_ids.clone();
        merged_cluster_ids.extend(moved.iter().copied());
        merged_cluster_ids.sort_unstable();
        merged_cluster_ids.dedup();

        let next_primary = target
            .primary_cluster_id
            .or(source.primary_cluster_id.filter(|id| moved.contains(id)))
            .or(merged_cluster_ids.first().copied());
        let aliases_json = serde_json::to_string(&merged_aliases)?;
        let now = unix_now();

        tx.execute(
            r#"
            UPDATE photo_people
            SET aliases = ?1,
                primary_cluster_id = ?2,
                updated_at = ?3
            WHERE id = ?4
            "#,
            params![aliases_json, next_primary, now, target_person_id],
        )?;
        replace_person_clusters(
            &tx,
            target_person_id,
            next_primary,
            &merged_cluster_ids,
            now,
        )?;
        tx.execute(
            r#"
            INSERT INTO photo_person_group_memberships (group_id, person_id, created_at)
            SELECT group_id, ?1, ?2
            FROM photo_person_group_memberships
            WHERE person_id = ?3
            ON CONFLICT(group_id, person_id) DO NOTHING
            "#,
            params![target_person_id, now, source_person_id],
        )?;
        if kept.is_empty() {
            tx.execute(
                "DELETE FROM photo_people WHERE id = ?1",
                params![source_person_id],
            )?;
        } else {
            let kept_primary = source
                .primary_cluster_id
                .filter(|id| kept.contains(id))
                .or(kept.first().copied());
            tx.execute(
                "UPDATE photo_people SET primary_cluster_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![kept_primary, now, source_person_id],
            )?;
            replace_person_clusters(&tx, source_person_id, kept_primary, &kept, now)?;
        }

        let merged = load_person(&tx, target_person_id)?;
        tx.commit()?;
        Ok(merged)
    }
}

pub(super) fn clean_aliases(values: Vec<String>) -> Vec<String> {
    dedupe_strings(
        values
            .into_iter()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .collect(),
    )
}

/// A name another person of the same creator has taken, as [`PersonNameTaken`]
/// rather than SQLite's own text (SD-26).
fn name_conflict(error: rusqlite::Error) -> Box<dyn std::error::Error + Send + Sync> {
    match &error {
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE =>
        {
            Box::new(PersonNameTaken)
        }
        _ => Box::new(error),
    }
}

pub(super) fn normalize_person_name(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn aliases_from_db(value: Option<String>) -> Vec<String> {
    value
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .unwrap_or_default()
}

pub(super) fn clean_group_name(value: String) -> Result<String, &'static str> {
    let value = value.trim().to_string();
    if value.is_empty() || value.chars().count() > 100 {
        return Err("group name must contain between 1 and 100 characters");
    }
    Ok(value)
}

pub(super) fn clean_relation(value: &str) -> &str {
    match value {
        "primary" | "alias" | "confirmed" => value,
        _ => "confirmed",
    }
}

pub(super) fn load_person_group(
    conn: &Connection,
    group_id: i64,
) -> rusqlite::Result<Option<PhotoPersonGroup>> {
    let base = conn
        .query_row(
            r#"
            SELECT id, name, description, created_at, updated_at
            FROM photo_person_groups
            WHERE id = ?1
            "#,
            params![group_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((id, name, description, created_at, updated_at)) = base else {
        return Ok(None);
    };
    let mut parent_stmt = conn.prepare(
        "SELECT parent_group_id FROM photo_person_group_edges WHERE child_group_id = ?1 ORDER BY parent_group_id",
    )?;
    let parent_group_ids = parent_stmt
        .query_map(params![id], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut child_stmt = conn.prepare(
        "SELECT child_group_id FROM photo_person_group_edges WHERE parent_group_id = ?1 ORDER BY child_group_id",
    )?;
    let child_group_ids = child_stmt
        .query_map(params![id], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut member_stmt = conn.prepare(
        r#"
        SELECT person_id
        FROM photo_person_group_memberships
        WHERE group_id = ?1
        ORDER BY person_id
        "#,
    )?;
    let members = member_stmt
        .query_map(params![id], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Some(PhotoPersonGroup {
        id,
        name,
        description,
        parent_group_ids,
        child_group_ids,
        members,
        created_at,
        updated_at,
    }))
}

pub(super) fn ensure_person_group_exists(
    conn: &Connection,
    group_id: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let exists = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM photo_person_groups WHERE id = ?1)",
        params![group_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !exists {
        return Err(format!("person group {group_id} not found").into());
    }
    Ok(())
}

pub(super) fn replace_person_group_parents(
    conn: &Connection,
    group_id: i64,
    parent_group_ids: &[i64],
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    conn.execute(
        "DELETE FROM photo_person_group_edges WHERE child_group_id = ?1",
        params![group_id],
    )?;
    let mut parents = parent_group_ids.to_vec();
    parents.sort_unstable();
    parents.dedup();
    for parent_id in parents {
        ensure_person_group_exists(conn, parent_id)?;
        if parent_id == group_id {
            return Err("a group cannot be its own parent".into());
        }
        let creates_cycle = conn.query_row(
            r#"
            WITH RECURSIVE descendants(id) AS (
                SELECT child_group_id
                FROM photo_person_group_edges
                WHERE parent_group_id = ?1
                UNION
                SELECT edge.child_group_id
                FROM photo_person_group_edges edge
                JOIN descendants ON edge.parent_group_id = descendants.id
            )
            SELECT EXISTS(SELECT 1 FROM descendants WHERE id = ?2)
            "#,
            params![group_id, parent_id],
            |row| row.get::<_, bool>(0),
        )?;
        if creates_cycle {
            return Err("group hierarchy cannot contain a cycle".into());
        }
        conn.execute(
            r#"
            INSERT INTO photo_person_group_edges (parent_group_id, child_group_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
            params![parent_id, group_id, now],
        )?;
    }
    Ok(())
}

pub(super) fn replace_person_group_members(
    conn: &Connection,
    group_id: i64,
    members: &[i64],
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    conn.execute(
        "DELETE FROM photo_person_group_memberships WHERE group_id = ?1",
        params![group_id],
    )?;
    let mut seen = HashSet::new();
    for person_id in members {
        if !seen.insert(*person_id) {
            continue;
        }
        let person_exists = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM photo_people WHERE id = ?1)",
            params![person_id],
            |row| row.get::<_, bool>(0),
        )?;
        if !person_exists {
            return Err(format!("person {person_id} not found").into());
        }
        conn.execute(
            r#"
            INSERT INTO photo_person_group_memberships (group_id, person_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
            params![group_id, person_id, now],
        )?;
    }
    Ok(())
}

/// Which groups a move or an unassign takes people out of. A person is in
/// groups other users made, and taking them out of every one changed groups
/// the caller could not (security-review-2026-10-07.md SC-61).
#[derive(Debug, Clone, Copy)]
pub enum GroupsToLeave<'a> {
    /// Every group the people are in.
    All,
    /// These groups only; the people stay in the rest.
    Only(&'a HashSet<i64>),
}

impl GroupsToLeave<'_> {
    fn includes(self, group_id: i64) -> bool {
        match self {
            GroupsToLeave::All => true,
            GroupsToLeave::Only(groups) => groups.contains(&group_id),
        }
    }
}

/// Takes each of `person_id`'s memberships `leaving` includes away, and
/// returns the groups it took them from.
fn leave_person_groups(
    conn: &Connection,
    person_id: i64,
    leaving: GroupsToLeave<'_>,
) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
    let mut stmt =
        conn.prepare("SELECT group_id FROM photo_person_group_memberships WHERE person_id = ?1")?;
    let left = stmt
        .query_map(params![person_id], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .filter(|group_id| leaving.includes(*group_id))
        .collect::<Vec<_>>();
    for group_id in &left {
        conn.execute(
            "DELETE FROM photo_person_group_memberships WHERE person_id = ?1 AND group_id = ?2",
            params![person_id, group_id],
        )?;
    }
    Ok(left)
}

pub(super) fn move_people_to_person_group(
    conn: &Connection,
    group_id: i64,
    person_ids: &[i64],
    leaving: GroupsToLeave<'_>,
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let target_exists = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM photo_person_groups WHERE id = ?1)",
        params![group_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !target_exists {
        return Err(format!("person group {group_id} not found").into());
    }

    let mut seen = HashSet::new();
    let mut people = Vec::new();
    let mut affected_group_ids = HashSet::from([group_id]);
    for person_id in person_ids {
        if !seen.insert(*person_id) {
            continue;
        }
        let person_exists = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM photo_people WHERE id = ?1)",
            params![person_id],
            |row| row.get::<_, bool>(0),
        )?;
        if !person_exists {
            return Err(format!("person {person_id} not found").into());
        }
        people.push(*person_id);
    }

    for person_id in people {
        affected_group_ids.extend(leave_person_groups(conn, person_id, leaving)?);
        conn.execute(
            r#"
            INSERT OR IGNORE INTO photo_person_group_memberships (group_id, person_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
            params![group_id, person_id, now],
        )?;
    }
    for affected_group_id in &affected_group_ids {
        conn.execute(
            "UPDATE photo_person_groups SET updated_at = ?1 WHERE id = ?2",
            params![now, affected_group_id],
        )?;
    }
    delete_emptied_person_groups(conn, affected_group_ids, Some(group_id))?;
    Ok(())
}

pub(super) fn unassign_people_from_person_groups(
    conn: &Connection,
    person_ids: &[i64],
    leaving: GroupsToLeave<'_>,
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut seen = HashSet::new();
    let mut people = Vec::new();
    let mut affected_group_ids = HashSet::new();
    for person_id in person_ids {
        if !seen.insert(*person_id) {
            continue;
        }
        let person_exists = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM photo_people WHERE id = ?1)",
            params![person_id],
            |row| row.get::<_, bool>(0),
        )?;
        if !person_exists {
            return Err(format!("person {person_id} not found").into());
        }
        people.push(*person_id);
    }

    for person_id in people {
        affected_group_ids.extend(leave_person_groups(conn, person_id, leaving)?);
    }
    for group_id in &affected_group_ids {
        conn.execute(
            "UPDATE photo_person_groups SET updated_at = ?1 WHERE id = ?2",
            params![now, group_id],
        )?;
    }
    delete_emptied_person_groups(conn, affected_group_ids, None)?;
    Ok(())
}

/// Delete the groups among `candidates` (the ones this operation took people
/// out of) that it left with no member and no child group, then the parents
/// that deletion leaves the same way. `protected` (the group the people went
/// into) stays. This used to delete every empty group in the library on
/// each exclusive move or unassign, also ones created empty on purpose and
/// groups the caller could not see (PA-122).
pub(super) fn delete_emptied_person_groups(
    conn: &Connection,
    candidates: impl IntoIterator<Item = i64>,
    protected: Option<i64>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut queue = candidates.into_iter().collect::<Vec<_>>();
    let mut seen = HashSet::new();
    while let Some(group_id) = queue.pop() {
        if Some(group_id) == protected || !seen.insert(group_id) {
            continue;
        }
        // Read before the delete: the edges go with the group.
        let mut stmt = conn
            .prepare("SELECT parent_group_id FROM photo_person_group_edges WHERE child_group_id = ?1")?;
        let parents = stmt
            .query_map(params![group_id], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let deleted = conn.execute(
            r#"
            DELETE FROM photo_person_groups
            WHERE id = ?1
              AND NOT EXISTS (
                  SELECT 1
                  FROM photo_person_group_memberships membership
                  WHERE membership.group_id = photo_person_groups.id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM photo_person_group_edges edge
                  WHERE edge.parent_group_id = photo_person_groups.id
              )
            "#,
            params![group_id],
        )?;
        if deleted > 0 {
            queue.extend(parents);
        }
    }
    Ok(())
}

pub(super) fn replace_person_clusters(
    conn: &Connection,
    person_id: i64,
    primary_cluster_id: Option<i64>,
    cluster_ids: &[i64],
    now: i64,
) -> rusqlite::Result<()> {
    let mut affected_people = HashSet::new();
    affected_people.insert(person_id);
    conn.execute(
        "DELETE FROM photo_person_clusters WHERE person_id = ?1",
        params![person_id],
    )?;
    let mut all = cluster_ids.to_vec();
    if let Some(primary) = primary_cluster_id {
        all.push(primary);
    }
    all.sort_unstable();
    all.dedup();
    for cluster_id in all {
        let mut owner_stmt = conn.prepare(
            "SELECT person_id FROM photo_person_clusters WHERE cluster_id = ?1 AND person_id != ?2",
        )?;
        let previous_owner_ids = owner_stmt
            .query_map(params![cluster_id, person_id], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(owner_stmt);
        affected_people.extend(previous_owner_ids);
        conn.execute(
            "DELETE FROM photo_person_clusters WHERE cluster_id = ?1 AND person_id != ?2",
            params![cluster_id, person_id],
        )?;
        let relation = if Some(cluster_id) == primary_cluster_id {
            "primary"
        } else {
            "confirmed"
        };
        conn.execute(
            r#"
            INSERT OR IGNORE INTO photo_person_clusters (person_id, cluster_id, relation, created_at)
            VALUES (?1, ?2, ?3, ?4)
            "#,
            params![person_id, cluster_id, relation, now],
        )?;
    }
    repair_people_primary_clusters(conn, &affected_people.into_iter().collect::<Vec<_>>(), now)?;
    Ok(())
}

pub(super) fn repair_people_primary_clusters(
    conn: &Connection,
    person_ids: &[i64],
    now: i64,
) -> rusqlite::Result<()> {
    for person_id in person_ids {
        conn.execute(
            r#"
            UPDATE photo_people
            SET primary_cluster_id = (
                    SELECT cluster_id
                    FROM photo_person_clusters
                    WHERE person_id = ?1
                    ORDER BY CASE relation WHEN 'primary' THEN 0 ELSE 1 END, created_at, cluster_id
                    LIMIT 1
                ),
                updated_at = ?2
            WHERE id = ?1
              AND (
                    primary_cluster_id IS NULL
                    OR NOT EXISTS (
                        SELECT 1
                        FROM photo_person_clusters
                        WHERE person_id = ?1 AND cluster_id = photo_people.primary_cluster_id
                    )
              )
            "#,
            params![person_id, now],
        )?;
    }
    Ok(())
}

pub(super) fn load_person(conn: &Connection, person_id: i64) -> rusqlite::Result<Option<PhotoPerson>> {
    let base = conn
        .query_row(
            r#"
            SELECT
                p.id,
                p.display_name,
                EXISTS(SELECT 1 FROM photo_unnamed_people unnamed WHERE unnamed.person_id = p.id),
                p.normalized_name,
                p.aliases,
                p.primary_cluster_id,
                p.created_at,
                p.updated_at
            FROM photo_people p
            WHERE p.id = ?1
            "#,
            params![person_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            },
        )
        .optional()?;
    let Some((
        id,
        display_name,
        is_unnamed,
        normalized_name,
        aliases,
        primary_cluster_id,
        created_at,
        updated_at,
    )) = base
    else {
        return Ok(None);
    };

    let mut stmt = conn.prepare(
        r#"
        SELECT c.id, c.cluster_key, c.representative_face_id
        FROM photo_person_clusters pc
        JOIN photo_face_clusters c ON c.id = pc.cluster_id
        WHERE pc.person_id = ?1
        ORDER BY CASE pc.relation WHEN 'primary' THEN 0 ELSE 1 END, c.face_count DESC, c.id ASC
        "#,
    )?;
    let clusters = stmt
        .query_map(params![id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<i64>>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let cluster_ids = clusters
        .iter()
        .map(|(cluster_id, _, _)| *cluster_id)
        .collect::<Vec<_>>();
    let representative_face_id = clusters
        .iter()
        .find_map(|(_, _, representative_face_id)| *representative_face_id);
    let cluster_keys = clusters
        .into_iter()
        .map(|(_, cluster_key, _)| cluster_key)
        .collect::<Vec<_>>();
    let face_count = conn.query_row(
        r#"
        SELECT COUNT(*)
        FROM photo_asset_faces f
        JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
        WHERE pc.person_id = ?1
          AND f.manual_status NOT IN ('not_a_face', 'ignored')
        "#,
        params![id],
        |row| row.get::<_, i64>(0),
    )?;
    let asset_count = conn.query_row(
        r#"
        SELECT COUNT(DISTINCT f.asset_id)
        FROM photo_asset_faces f
        JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
        WHERE pc.person_id = ?1
          AND f.manual_status NOT IN ('not_a_face', 'ignored')
        "#,
        params![id],
        |row| row.get::<_, i64>(0),
    )?;
    Ok(Some(PhotoPerson {
        id,
        display_name,
        is_unnamed,
        normalized_name,
        aliases: aliases_from_db(aliases),
        primary_cluster_id,
        representative_face_id,
        cluster_ids,
        cluster_keys,
        asset_count,
        face_count,
        created_at,
        updated_at,
    }))
}
