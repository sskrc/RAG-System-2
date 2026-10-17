//! The process: the handles made once (`build`), what the last run left
//! cleared (`startup`), and the API and the workers started from one table
//! and watched (`supervisor`, `workers`). `main` reads the configuration,
//! calls [`start`] and serves the mount it returns
//! (architecture-review-2026-10-10.md AR-6).

pub mod build;
pub mod startup;
pub mod supervisor;
mod workers;

use crate::common::config::Config;
use crate::stores::config_store::ConfigStore;
use std::sync::Arc;

/// Start everything the mount does not: build the handles, clear what the
/// last run left, and run the API and the workers on their own runtime.
/// Returns the mount's file system, for `main` to serve. An error is a
/// reason not to start.
pub fn start(config: &Config, config_store: Arc<ConfigStore>, mountpoint: &str) -> Result<crate::vfs::VirtualFS, String> {
    // Seed the no-auth verdict before the mount comes up: the API middleware
    // refreshes it per request, but FUSE/SMB start serving first and the
    // single-user operator needs to be an admin there too (common::no_auth).
    crate::common::no_auth::set_auth_disabled(!config.auth_enabled.unwrap_or(false));
    // What the converters this process starts do not see: the FUSE mount,
    // the data directory and the storage (security-review-2026-10-10.md
    // SD-15). The admin screen sets it again when the configuration is saved.
    let applied = Config { mount_point: mountpoint.to_string(), ..config.clone() };
    crate::common::converter_sandbox::hide_from_converters(&applied);
    // The same for the AI units, whose drop-ins hold what the setup knew: the
    // storage the admin added since is written in, and the units restarted
    // (SD-54).
    crate::common::ai_unit_storage::hide_storage_from_ai_units(&applied);

    let built = build::build(config, config_store, mountpoint)?;
    startup::before_serving(&built.app);
    let fs = crate::vfs::VirtualFS::new(built.app.files.clone(), built.app.admins.clone(), built.app.audit_level.clone());

    std::thread::Builder::new()
        .name("api-runtime".into())
        .spawn(move || {
            // The API server and every worker run on this thread's runtime.
            // If the API ends (the port is taken, a panic) the process used
            // to live on as a bare FUSE mount, which systemd's Restart=always
            // never notices. Exit so it restarts us (PA-253); the unit's
            // ExecStartPre clears the mount this leaves behind.
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let rt = tokio::runtime::Runtime::new().expect("a tokio runtime");
                rt.block_on(async {
                    startup::on_runtime(&built.app).await;
                    supervisor::run(workers::specs(&built)).await;
                });
                // Dropping the runtime would wait for blocking tasks still running.
                rt.shutdown_background();
            }));
            if outcome.is_err() {
                tracing::error!("the API runtime panicked; exiting so systemd restarts the service");
            }
            std::process::exit(1);
        })
        .map_err(|e| format!("could not start the API runtime: {e}"))?;
    Ok(fs)
}
