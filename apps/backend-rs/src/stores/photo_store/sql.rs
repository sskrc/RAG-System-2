//! Small SQL and string helpers shared by the other modules in here.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

pub(super) fn append_placeholders(sql: &mut String, count: usize) {
    for index in 0..count {
        if index > 0 {
            sql.push_str(", ");
        }
        sql.push('?');
    }
}

pub(super) fn append_text_match_group(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    values: &[String],
    match_all: bool,
    columns: &[&str],
) {
    let columns: Vec<MatchColumn<'_>> = columns.iter().map(|column| MatchColumn::Plain(column)).collect();
    append_text_match_group_over(sql, params, values, match_all, &columns);
}

/// One column a typed word is matched against.
pub(super) enum MatchColumn<'a> {
    Plain(&'a str),
    /// The photo's path, as the viewer is allowed to see it.
    Path(&'a PathMatch),
}

/// [`append_text_match_group`] over columns that may be the viewer's path.
pub(super) fn append_text_match_group_over(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    values: &[String],
    match_all: bool,
    columns: &[MatchColumn<'_>],
) {
    if values.is_empty() || columns.is_empty() {
        return;
    }
    sql.push_str(" AND (");
    for (value_index, value) in values.iter().enumerate() {
        if value_index > 0 {
            sql.push_str(if match_all { " AND " } else { " OR " });
        }
        sql.push('(');
        let pattern = like_pattern(value);
        for (column_index, column) in columns.iter().enumerate() {
            if column_index > 0 {
                sql.push_str(" OR ");
            }
            match column {
                MatchColumn::Plain(name) => sql.push_str(name),
                MatchColumn::Path(path_match) => {
                    let (expression, bound) = path_match.sql_expression();
                    sql.push_str(&expression);
                    params.extend(bound);
                }
            }
            sql.push_str(" LIKE ?");
            sql.push_str(LIKE_ESCAPE);
            params.push(Box::new(pattern.clone()));
        }
        sql.push(')');
    }
    sql.push(')');
}

pub(super) fn dedupe_strings(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for value in values {
        let value = value.trim().to_string();
        if value.is_empty() || !seen.insert(value.clone()) {
            continue;
        }
        out.push(value);
    }
    out
}

pub(super) fn clean_string(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub(super) fn clean_string_ref(value: Option<&str>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub(super) fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub(super) fn bool_to_i64(value: bool) -> i64 {
    if value {
        1
    } else {
        0
    }
}

pub(super) fn clean_optional(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// `%value%` with the value taken literally; goes with [`LIKE_ESCAPE`]
/// after every `LIKE ?` it is bound to (PA-123).
pub(super) fn like_pattern(value: &str) -> String {
    crate::stores::media_metadata::escaped_like_pattern(value)
}

pub(super) use crate::stores::media_metadata::LIKE_ESCAPE;
