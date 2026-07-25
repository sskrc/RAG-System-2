use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const BACKEND_PRIORITY: [&str; 5] = ["cuda", "hip", "openvino", "vulkan", "cpu"];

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
    let mut selected: Option<(SystemTime, String)> = None;
    for backend in BACKEND_PRIORITY {
        let state_file = state_dir.join(format!("{backend}.selected"));
        let Ok(raw) = fs::read_to_string(&state_file) else {
            continue;
        };
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }

        let label = backend_label_from_path(Path::new(raw)).unwrap_or_else(|| backend.to_string());
        let modified = fs::metadata(&state_file)
            .and_then(|metadata| metadata.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);

        let should_replace = selected
            .as_ref()
            .map(|(best_modified, _)| modified > *best_modified)
            .unwrap_or(true);
        if should_replace {
            selected = Some((modified, label));
        }
    }

    selected.map(|(_, label)| label)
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn selected_backend_label_recognizes_openvino_backend() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock before unix epoch")
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!("rag-backend-runtime-{unique}"));
        fs::create_dir_all(&temp_dir).expect("create temp dir");
        fs::write(
            temp_dir.join("openvino.selected"),
            "/opt/rag-system/native-stack/prebuilt-binaries/llama.cpp/b10087/openvino/libggml-openvino.so",
        )
            .expect("write openvino backend state");

        assert_eq!(
            selected_backend_label_from_state_dir(&temp_dir),
            Some("openvino".to_string())
        );

        let _ = fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn selected_backend_label_prefers_latest_state_file() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock before unix epoch")
            .as_nanos();
        let temp_dir = std::env::temp_dir().join(format!("rag-backend-runtime-{unique}"));
        fs::create_dir_all(&temp_dir).expect("create temp dir");
        fs::write(
            temp_dir.join("vulkan.selected"),
            "/opt/rag-system/native-stack/prebuilt-binaries/whisper.cpp-rocm/v1.8.4/vulkan/libggml-vulkan.so",
        )
        .expect("write vulkan backend state");
        std::thread::sleep(std::time::Duration::from_secs(1));
        fs::write(
            temp_dir.join("cpu.selected"),
            "/opt/rag-system/native-stack/prebuilt-binaries/whisper.cpp/v1.9.1/cpu/libggml-cpu.so",
        )
        .expect("write cpu backend state");

        assert_eq!(
            selected_backend_label_from_state_dir(&temp_dir),
            Some("cpu".to_string())
        );

        let _ = fs::remove_dir_all(temp_dir);
    }
}
