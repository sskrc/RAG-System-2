-- The system settings database (FS_SYSTEM_CONFIG_DB): one row per setting
-- that has been saved (setup, the settings screen). A setting with no row
-- takes its value from the environment or its default.
--
-- One schema, like metadata.sql: `Database::open` builds it into a new file
-- and refuses a file made with another.

CREATE TABLE config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
