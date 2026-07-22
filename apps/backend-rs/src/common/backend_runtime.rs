use std::fs;
use std::path::{Path, PathBuf};

const BACKEND_PRIORITY: [&str; 4] = ["cuda", "hip", "vulkan", "cpu"];

pub fn state_dir_from_env(primary: &str, fallback: Option<&str>) -> Option<PathBuf> {
    for name in [Some(primary), fallback].into_iter().flatten() {
        if let Ok(value) = std::env::var(name) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed));
            }
        }
    }
    None
}

pub fn selected_backend_label_from_env(primary: &str, fallback: Option<&str>) -> Option<String> {
    let state_dir = state_dir_from_env(primary, fallback)?;
    selected_backend_label_from_state_dir(&state_dir)
}

pub fn selected_backend_label_from_state_dir(state_dir: &Path) -> Option<String> {
    for backend in BACKEND_PRIORITY {
        let state_file = state_dir.join(format!("{backend}.selected"));
        let Ok(raw) = fs::read_to_string(&state_file) else {
            continue;
        };
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }

        return Some(
            backend_label_from_path(Path::new(raw)).unwrap_or_else(|| backend.to_string()),
        );
    }

    None
}

pub fn backend_label_from_path(path: &Path) -> Option<String> {
    let filename = path.file_name()?.to_string_lossy().to_ascii_lowercase();

    if filename.contains("cuda-legacy") {
        return Some("cuda-legacy".to_string());
    }
    if filename.contains("cuda") {
        return Some("cuda-modern".to_string());
    }
    if filename.contains("hip") {
        return Some("hip".to_string());
    }
    if filename.contains("vulkan") {
        return Some("vulkan".to_string());
    }
    if filename.contains("cpu") {
        return Some("cpu".to_string());
    }

    let trimmed = filename
        .trim_start_matches("libggml-")
        .trim_start_matches("ggml-")
        .trim_end_matches(".so")
        .trim_end_matches(".dll")
        .to_string();

    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}
