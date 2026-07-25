use fs::common::backend_runtime::{self, LauncherSelection};
use fs::common::native_binaries::{self, NativeBinaryKind, NativeBinarySelection, ProbeResult};
use std::process::Command;

#[cfg(unix)]
use std::os::unix::process::CommandExt;

fn record_selection(selection: &NativeBinarySelection, probe: Option<&ProbeResult>) {
    let Some(state_dir) = backend_runtime::state_dir_from_env(
        "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR",
        Some("GGML_BACKEND_STATE_DIR"),
    ) else {
        return;
    };

    let record = LauncherSelection {
        component: selection.component.clone(),
        backend: selection.backend.clone(),
        bundle: selection.bundle.clone(),
        executable_path: selection.executable_path.clone(),
        device: probe
            .and_then(|probe| probe.device.clone())
            .or_else(|| Some(selection.backend.clone())),
        devices: probe.map(|probe| probe.devices.clone()).unwrap_or_default(),
        probe: probe.map(|probe| if probe.ok { "ok" } else { "failed" }.to_string()),
    };
    if let Err(error) = backend_runtime::write_launcher_selection(&state_dir, &record) {
        eprintln!("llama-native-launcher: {error}");
    }
}

fn main() {
    let candidates = native_binaries::resolve_llama_candidates();
    if candidates.is_empty() {
        eprintln!(
            "llama-native-launcher: no suitable llama-server binary was found under {}",
            native_binaries::default_binary_root().display()
        );
        std::process::exit(127);
    }

    // Candidates are ordered CUDA/HIP/OpenVINO -> Vulkan -> CPU with the
    // probe-verified binary first; keep the rest as a fallback chain in case
    // the preferred one still fails to start.
    let mut selected: Option<(NativeBinarySelection, Option<ProbeResult>)> = None;
    for candidate in &candidates {
        let probe = native_binaries::probe_selection(NativeBinaryKind::LlamaServer, candidate);
        if probe.ok {
            selected = Some((candidate.clone(), Some(probe)));
            break;
        }
        eprintln!(
            "llama-native-launcher: skipping {} [{}]: {}",
            candidate.display_label(),
            candidate.backend,
            probe.detail.as_deref().unwrap_or("probe failed")
        );
    }
    let (selection, probe) = selected.unwrap_or_else(|| {
        let first = candidates[0].clone();
        eprintln!(
            "llama-native-launcher: no candidate passed the startup probe; using {} anyway",
            first.display_label()
        );
        (first, None)
    });

    eprintln!(
        "llama-native-launcher: using {} [{}]{}",
        selection.display_label(),
        selection.backend,
        probe
            .as_ref()
            .and_then(|probe| probe.device.as_deref())
            .map(|device| format!(" device={device}"))
            .unwrap_or_default()
    );
    record_selection(&selection, probe.as_ref());

    let mut command = Command::new(&selection.executable_path);
    command.args(std::env::args_os().skip(1));

    if let Some(library_path) = native_binaries::llama_runtime_library_path(&selection) {
        let existing = std::env::var("LD_LIBRARY_PATH")
            .ok()
            .filter(|value| !value.trim().is_empty());
        let ld_library_path = match existing {
            Some(existing) => format!("{library_path}:{existing}"),
            None => library_path,
        };
        command.env("LD_LIBRARY_PATH", ld_library_path);
    }

    #[cfg(unix)]
    {
        let error = command.exec();
        eprintln!(
            "llama-native-launcher: failed to exec {}: {}",
            selection.executable_path.display(),
            error
        );
        std::process::exit(127);
    }

    #[cfg(not(unix))]
    {
        let status = command.status().unwrap_or_else(|error| {
            eprintln!(
                "llama-native-launcher: failed to spawn {}: {}",
                selection.executable_path.display(),
                error
            );
            std::process::exit(127);
        });
        if !status.success() {
            std::process::exit(status.code().unwrap_or(1));
        }
    }
}
