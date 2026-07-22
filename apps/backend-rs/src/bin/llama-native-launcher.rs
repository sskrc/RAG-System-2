use fs::common::native_binaries;
use std::process::Command;

#[cfg(unix)]
use std::os::unix::process::CommandExt;

fn main() {
    let selection = match native_binaries::resolve_llama_binary() {
        Some(selection) => selection,
        None => {
            eprintln!(
                "llama-native-launcher: no suitable llama-server binary was found under {}",
                native_binaries::default_binary_root().display()
            );
            std::process::exit(127);
        }
    };

    eprintln!(
        "llama-native-launcher: using {} [{}]",
        selection.display_label(),
        selection.backend
    );

    let mut command = Command::new(&selection.executable_path);
    command.args(std::env::args_os().skip(1));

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
