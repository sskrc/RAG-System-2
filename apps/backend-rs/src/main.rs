use fs::common::settings::{Environment, SettingsLayer};
use fs::stores::settings_store::SettingsStore;
use fs::vfs::FuseDispatcher;
use fuser::MountOption;
use std::path::Path;
use std::sync::Arc;

/// Whether `layer` says enough to start on: where to mount (or the command
/// line says), on which port, onto which storage, and nothing its checks
/// refuse. Otherwise the setup wizard asks.
fn is_complete(layer: &SettingsLayer, mountpoint_given: bool) -> bool {
    (mountpoint_given || layer.mount_point.is_some())
        && layer.api_port.is_some()
        && layer.backends.is_some()
        && layer.resolve().validate().is_empty()
}

fn main() {
    // Before anything is started: a child of the same user (an MCP server
    // run by hand, a tool) cannot read the backend's keys through /proc
    // (security-review-2026-10-07.md SC-60).
    let undumpable = fs::common::process::forbid_inspection();
    fs::common::logging::init();
    if let Err(error) = undumpable {
        tracing::error!(%error, "the backend could not make itself undumpable");
    }

    let config_db_path = fs::common::data_dir::system_config_db_path();
    if let Some(parent) = config_db_path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            tracing::error!(dir = ?parent, error = %e, "failed to create the system config DB directory");
            std::process::exit(1);
        }
    }
    let config_dir = config_db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .to_path_buf();
    // An environment that cannot be read stops the start: the fallback was
    // an empty config, i.e. no-auth mode with every request an admin (PA-15).
    let environment = Environment::read().unwrap_or_else(|error| {
        tracing::error!(%error, "failed to read the settings from the environment; not starting");
        std::process::exit(1);
    });
    let settings_store = Arc::new(
        SettingsStore::new(config_db_path.clone(), environment.clone()).expect("Failed to initialize system config store"),
    );

    // An environment that says where to mount, on which port and onto which
    // storage is the setup's: it adds to the saved settings rather than
    // replacing them, so what the admin saved and the environment does not
    // mention (model rows, keys, the endpoint table) survives a restart
    // (W-25). Of what it does say, only what the operator set wins; the
    // setup's defaults fill what was not saved (PA-16).
    let stored = settings_store.stored();
    let mut layer = if environment.is_complete() {
        for key in stored.replaced_by(&environment.explicit) {
            tracing::warn!(
                setting = key,
                "the environment overrides the value saved in the settings; the saved value is replaced"
            );
        }
        environment.defaulted.clone().overlay(stored).overlay(environment.explicit.clone())
    } else if !stored.is_empty() {
        stored
    } else {
        environment.all()
    };

    let mountpoint_arg = std::env::args().nth(1);
    if !is_complete(&layer, mountpoint_arg.is_some()) {
        tracing::info!("configuration is incomplete; starting the first-time setup UI");
        let rt = tokio::runtime::Runtime::new().unwrap();
        match rt.block_on(fs::bootstrap::setup::start_setup_server(config_dir, layer.clone())) {
            Some(set) => {
                tracing::info!("setup finished; applying the configuration and booting");
                layer = set;
            }
            None => {
                tracing::error!("setup failed or was aborted");
                std::process::exit(1);
            }
        }
    }
    let mountpoint = mountpoint_arg.unwrap_or_else(|| layer.resolve().mount_point);


    // Ensure mount point exists
    if let Err(e) = fs::storage::create_mount_point(Path::new(&mountpoint)) {
        match e.kind() {
            std::io::ErrorKind::PermissionDenied => {
                tracing::error!(
                    mountpoint,
                    "permission denied when creating the mount point; create it manually: \
                     sudo mkdir -p <mountpoint> && sudo chown $(whoami) <mountpoint>"
                );
            }
            _ => {
                tracing::error!(
                    mountpoint,
                    error = %e,
                    "failed to create or verify the mount point directory"
                );
            }
        }
    }

    if !std::path::Path::new(&mountpoint).exists() {
        tracing::error!(
            mountpoint,
            "fatal: the mount point does not exist and could not be created"
        );
        std::process::exit(1);
    }

    // Persist configuration to DB for next boot. Fatal: the API reads its
    // auth switch from this table on every request, and starting with the
    // table unsaved served whatever an empty one meant
    // (security-review-fixes-2026-10-06.md SR-47).
    if let Err(e) = settings_store.save(&layer) {
        tracing::error!(error = %e, "failed to persist the system configuration; not starting");
        std::process::exit(1);
    }

    let fs = match fs::app::start(&settings_store.current(), settings_store.clone(), &mountpoint) {
        Ok(fs) => fs,
        Err(error) => {
            tracing::error!(%error, "not starting");
            std::process::exit(1);
        }
    };

    fs::common::embedding_profile::warn_about_unprofiled_models();
    tracing::info!(mountpoint, "mounting filesystem");
    fuser::mount2(
        FuseDispatcher::new(fs),
        mountpoint,
        // No DefaultPermissions: the kernel would enforce the raw 9-bit modes
        // from getattr, which denies ACL-granted access (e.g. a non-owner with
        // ACL Write on a 0644 file). Permissions are enforced exclusively in
        // the FUSE callbacks (lookup/open/access/create/...) via check_acl /
        // is_visible — the same logic the Web API uses.
        &[
            MountOption::FSName("virtualfs".into()),
            MountOption::AllowOther,
        ],
    )
    .unwrap();
}
