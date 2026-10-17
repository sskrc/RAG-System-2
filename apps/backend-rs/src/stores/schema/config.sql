-- The system settings database (FS_SYSTEM_CONFIG_DB): one row per setting
-- that has been saved (setup, the settings screen), its value as JSON. A
-- setting with no row takes its value from the environment or its default
-- (common::settings).
--
-- One schema, like metadata.sql: `Database::open` builds it into a new file
-- and refuses a file made with another.

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
