use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

const PREBUILT_ROOT_ENV: &str = "RAG_NATIVE_BINARY_ROOT";
const STACK_ROOT_ENV: &str = "RAG_NATIVE_STACK_ROOT";
const SOURCE_ROOT_ENV: &str = "RAG_NATIVE_SOURCE_ROOT";
const BUILD_ROOT_ENV: &str = "RAG_NATIVE_BUILD_ROOT";
const WORK_ROOT_ENV: &str = "RAG_NATIVE_WORK_ROOT";
const RAG_BACKEND_ENV: &str = "RAG_NATIVE_BACKEND";
const WHISPER_BIN_ENV: &str = "WHISPER_CPP_BIN";
const WHISPER_BACKEND_ENV: &str = "WHISPER_CPP_BACKEND";
const LLAMA_BIN_ENV: &str = "LLAMA_CPP_BIN";
const LLAMA_BACKEND_ENV: &str = "LLAMA_CPP_BACKEND";
const EMBEDDING_BIN_ENV: &str = "AI_EMBEDDING_NATIVE_BIN";
const LLAMA_EMBEDDING_SERVER_URL_ENV: &str = "LLAMA_CPP_EMBEDDING_SERVER_URL";

const WHISPER_CUDA_DIR: &str = "whisper.cpp/cuda13.2";
const WHISPER_ROCM_GFX110X_DIR: &str = "whisper.cpp-rocm/v1.8.4/rocm-gfx110X";
const WHISPER_ROCM_GFX1150_DIR: &str = "whisper.cpp-rocm/v1.8.4/rocm-gfx1150";
const WHISPER_ROCM_GFX1151_DIR: &str = "whisper.cpp-rocm/v1.8.4/rocm-gfx1151";
const WHISPER_ROCM_GFX120X_DIR: &str = "whisper.cpp-rocm/v1.8.4/rocm-gfx120X";
const WHISPER_VULKAN_DIR: &str = "whisper.cpp-rocm/v1.8.4/vulkan";
const WHISPER_CPU_DIR: &str = "whisper.cpp/v1.9.1/cpu";

const LLAMA_CUDA_DIR: &str = "llama.cpp/b10087/cuda13.2";
const LLAMA_VULKAN_DIR: &str = "llama.cpp/b10087/vulkan";
const LLAMA_CPU_DIR: &str = "llama.cpp/b10087/cpu";
const LLAMA_OPENVINO_DIR: &str = "llama.cpp/b10087/openvino";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeBinaryKind {
    WhisperCli,
    LlamaServer,
    LlamaEmbedding,
}

#[derive(Debug, Clone, Serialize)]
pub struct NativeBinarySelection {
    pub component: String,
    pub backend: String,
    pub bundle: String,
    pub executable_path: PathBuf,
    pub source: String,
}

impl NativeBinarySelection {
    pub fn display_label(&self) -> String {
        let binary_name = self
            .executable_path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| self.executable_path.display().to_string());
        if self.bundle.trim().is_empty() {
            binary_name
        } else {
            format!("{}/{}", self.bundle, binary_name)
        }
    }
}

fn env_string(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn env_path(name: &str) -> Option<PathBuf> {
    env_string(name).map(PathBuf::from)
}

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn native_stack_root() -> PathBuf {
    env_path(STACK_ROOT_ENV).unwrap_or_else(|| workspace_root().join("native-stack"))
}

pub fn native_source_root() -> PathBuf {
    env_path(SOURCE_ROOT_ENV).unwrap_or_else(|| native_stack_root().join("native"))
}

pub fn native_build_root() -> PathBuf {
    env_path(BUILD_ROOT_ENV).unwrap_or_else(|| native_stack_root().join("build"))
}

pub fn native_work_root() -> PathBuf {
    env_path(WORK_ROOT_ENV).unwrap_or_else(|| native_stack_root().join("work"))
}

pub fn default_binary_root() -> PathBuf {
    env_path(PREBUILT_ROOT_ENV).unwrap_or_else(|| native_stack_root().join("prebuilt-binaries"))
}

pub fn whisper_model_path() -> PathBuf {
    native_source_root().join("whisper.cpp/models/ggml-large-v3-turbo.bin")
}

pub fn llama_model_path() -> PathBuf {
    native_source_root().join("llama.cpp/models/bge-m3-q8_0.gguf")
}

pub fn whisper_local_binary_path() -> PathBuf {
    native_source_root().join("whisper.cpp/build/bin/whisper-cli")
}

pub fn whisper_legacy_binary_path() -> PathBuf {
    native_source_root().join("whisper.cpp-runtime/build/bin/whisper-cli")
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn command_succeeds(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn ldconfig_has_library(library_name: &str) -> bool {
    let Ok(output) = Command::new("ldconfig").arg("-p").output() else {
        return false;
    };
    if !output.status.success() {
        return false;
    }

    String::from_utf8_lossy(&output.stdout)
        .to_ascii_lowercase()
        .contains(&library_name.to_ascii_lowercase())
}

fn ldconfig_has_any_library(library_names: &[&str]) -> bool {
    library_names.iter().any(|library_name| ldconfig_has_library(library_name))
}

fn nvidia_available() -> bool {
    let device_nodes = [
        "/dev/nvidiactl",
        "/dev/nvidia0",
        "/dev/nvidia-modeset",
        "/dev/nvidia-uvm",
    ]
    .iter()
    .any(|path| Path::new(path).exists());
    let libraries_present =
        ldconfig_has_library("libcuda.so.1") && ldconfig_has_library("libnvidia-ml.so.1");

    (device_nodes && libraries_present) || command_succeeds("nvidia-smi", &["-L"])
}

fn vulkan_available() -> bool {
    command_succeeds("vulkaninfo", &["--summary"])
        || (ldconfig_has_library("libvulkan.so.1")
            && ldconfig_has_any_library(&[
                "libvulkan_lvp.so",
                "libvulkan_intel.so",
                "libvulkan_intel_hasvk.so",
                "libvulkan_radeon.so",
                "libvulkan_nouveau.so",
                "libvulkan_virtio.so",
                "libvulkan_gfxstream.so",
                "libvulkan_asahi.so",
            ]))
}

fn rocm_arch_hint() -> Option<&'static str> {
    let output = Command::new("rocminfo").output().ok()?;
    if !output.status.success() {
        return None;
    }

    let stdout = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
    if stdout.contains("gfx120") {
        return Some(WHISPER_ROCM_GFX120X_DIR);
    }
    if stdout.contains("gfx1151") {
        return Some(WHISPER_ROCM_GFX1151_DIR);
    }
    if stdout.contains("gfx1150") {
        return Some(WHISPER_ROCM_GFX1150_DIR);
    }
    if stdout.contains("gfx110") {
        return Some(WHISPER_ROCM_GFX110X_DIR);
    }

    None
}

fn normalize_backend(raw: &str) -> Option<String> {
    let value = raw.trim().to_ascii_lowercase();
    if value.is_empty() || value == "auto" {
        return None;
    }

    let normalized = match value.as_str() {
        "cuda" | "cuda12" | "cuda13" | "cuda13.2" => "cuda",
        "hip" | "rocm" => "hip",
        "vulkan" => "vulkan",
        "cpu" => "cpu",
        "openvino" => "openvino",
        other if other.starts_with("rocm-gfx") => "hip",
        _ => return Some(value),
    };
    Some(normalized.to_string())
}

fn backend_from_path(path: &Path) -> String {
    let lowered = path.to_string_lossy().to_ascii_lowercase();
    if lowered.contains("cuda") {
        "cuda".to_string()
    } else if lowered.contains("openvino") {
        "openvino".to_string()
    } else if lowered.contains("vulkan") {
        "vulkan".to_string()
    } else if lowered.contains("hip") || lowered.contains("rocm") {
        "hip".to_string()
    } else if lowered.contains("cpu") {
        "cpu".to_string()
    } else {
        "unknown".to_string()
    }
}

fn bundle_label(root: &Path, executable_path: &Path) -> String {
    if let Ok(relative) = executable_path.strip_prefix(root) {
        if let Some(parent) = relative.parent() {
            return parent.display().to_string();
        }
    }

    executable_path
        .parent()
        .map(|parent| parent.display().to_string())
        .unwrap_or_else(|| executable_path.display().to_string())
}

fn selection_from_executable(
    kind: NativeBinaryKind,
    root: &Path,
    executable_path: PathBuf,
    source: String,
) -> NativeBinarySelection {
    NativeBinarySelection {
        component: kind.component_name().to_string(),
        backend: backend_from_path(&executable_path),
        bundle: bundle_label(root, &executable_path),
        executable_path,
        source,
    }
}

fn candidate_exists(root: &Path, relative_dir: &str, binary_name: &str) -> Option<PathBuf> {
    let direct = root.join(relative_dir).join(binary_name);
    if is_executable_file(&direct) {
        return Some(direct);
    }

    let nested_bin = root.join(relative_dir).join("bin").join(binary_name);
    if is_executable_file(&nested_bin) {
        return Some(nested_bin);
    }

    None
}

impl NativeBinaryKind {
    fn component_name(self) -> &'static str {
        match self {
            NativeBinaryKind::WhisperCli => "whisper.cpp",
            NativeBinaryKind::LlamaServer => "llama.cpp",
            NativeBinaryKind::LlamaEmbedding => "llama.cpp",
        }
    }

    fn binary_name(self) -> &'static str {
        match self {
            NativeBinaryKind::WhisperCli => "whisper-cli",
            NativeBinaryKind::LlamaServer => "llama-server",
            NativeBinaryKind::LlamaEmbedding => "llama-embedding",
        }
    }

    fn default_search_roots(self) -> Vec<PathBuf> {
        let mut roots = Vec::new();

        if let Some(root) = env_path(match self {
            NativeBinaryKind::WhisperCli => WHISPER_BIN_ENV,
            NativeBinaryKind::LlamaServer => LLAMA_BIN_ENV,
            NativeBinaryKind::LlamaEmbedding => EMBEDDING_BIN_ENV,
        }) {
            roots.push(root);
        }

        if matches!(self, NativeBinaryKind::LlamaEmbedding) {
            if let Some(root) = env_path(LLAMA_BIN_ENV) {
                if !roots.iter().any(|existing| existing == &root) {
                    roots.push(root);
                }
            }
        }

        let generic_root = default_binary_root();
        if !roots.iter().any(|existing| existing == &generic_root) {
            roots.push(generic_root);
        }

        roots
    }

    fn explicit_backend(self) -> Option<String> {
        let primary = match self {
            NativeBinaryKind::WhisperCli => WHISPER_BACKEND_ENV,
            NativeBinaryKind::LlamaServer => LLAMA_BACKEND_ENV,
            NativeBinaryKind::LlamaEmbedding => LLAMA_BACKEND_ENV,
        };
        env_string(primary)
            .and_then(|value| normalize_backend(&value))
            .or_else(|| env_string(RAG_BACKEND_ENV).and_then(|value| normalize_backend(&value)))
    }

    fn candidate_dirs(self, explicit_backend: Option<&str>, force_cpu: bool) -> Vec<&'static str> {
        let mut dirs: Vec<&'static str> = Vec::new();
        let mut push = |candidate: &'static str| {
            if !dirs.contains(&candidate) {
                dirs.push(candidate);
            }
        };

        if force_cpu {
            match self {
                NativeBinaryKind::WhisperCli => push(WHISPER_CPU_DIR),
                NativeBinaryKind::LlamaServer => push(LLAMA_CPU_DIR),
                NativeBinaryKind::LlamaEmbedding => push(LLAMA_CPU_DIR),
            }
        }

        if let Some(backend) = explicit_backend {
            self.push_backend_candidates(backend, &mut push);
        } else {
            self.push_auto_candidates(&mut push);
        }

        match self {
            NativeBinaryKind::WhisperCli => {
                push(WHISPER_VULKAN_DIR);
                push(WHISPER_CPU_DIR);
            }
            NativeBinaryKind::LlamaServer => {
                push(LLAMA_VULKAN_DIR);
                push(LLAMA_CPU_DIR);
            }
            NativeBinaryKind::LlamaEmbedding => {
                push(LLAMA_VULKAN_DIR);
                push(LLAMA_CPU_DIR);
            }
        }

        dirs
    }

    fn push_backend_candidates(self, backend: &str, push: &mut impl FnMut(&'static str)) {
        match self {
            NativeBinaryKind::WhisperCli => match backend {
                "cuda" => push(WHISPER_CUDA_DIR),
                "hip" => {
                    if let Some(arch) = rocm_arch_hint() {
                        push(arch);
                    } else {
                        push(WHISPER_ROCM_GFX110X_DIR);
                        push(WHISPER_ROCM_GFX1150_DIR);
                        push(WHISPER_ROCM_GFX1151_DIR);
                        push(WHISPER_ROCM_GFX120X_DIR);
                    }
                }
                "vulkan" => push(WHISPER_VULKAN_DIR),
                "cpu" => push(WHISPER_CPU_DIR),
                _ => {}
            },
            NativeBinaryKind::LlamaServer => match backend {
                "cuda" => push(LLAMA_CUDA_DIR),
                "vulkan" => push(LLAMA_VULKAN_DIR),
                "openvino" => push(LLAMA_OPENVINO_DIR),
                "cpu" => push(LLAMA_CPU_DIR),
                "hip" => {
                    push(LLAMA_VULKAN_DIR);
                    push(LLAMA_CPU_DIR);
                }
                _ => {}
            },
            NativeBinaryKind::LlamaEmbedding => match backend {
                "cuda" => push(LLAMA_CUDA_DIR),
                "vulkan" => push(LLAMA_VULKAN_DIR),
                "openvino" => push(LLAMA_OPENVINO_DIR),
                "cpu" => push(LLAMA_CPU_DIR),
                "hip" => {
                    push(LLAMA_VULKAN_DIR);
                    push(LLAMA_CPU_DIR);
                }
                _ => {}
            },
        }
    }

    fn push_auto_candidates(self, push: &mut impl FnMut(&'static str)) {
        match self {
            NativeBinaryKind::WhisperCli => {
                if nvidia_available() {
                    push(WHISPER_CUDA_DIR);
                } else if let Some(arch) = rocm_arch_hint() {
                    push(arch);
                }
                if vulkan_available() {
                    push(WHISPER_VULKAN_DIR);
                } else {
                    push(WHISPER_CPU_DIR);
                }
            }
            NativeBinaryKind::LlamaServer => {
                if nvidia_available() {
                    push(LLAMA_CUDA_DIR);
                }
                push(LLAMA_OPENVINO_DIR);
                if vulkan_available() {
                    push(LLAMA_VULKAN_DIR);
                } else {
                    push(LLAMA_CPU_DIR);
                }
            }
            NativeBinaryKind::LlamaEmbedding => {
                if nvidia_available() {
                    push(LLAMA_CUDA_DIR);
                }
                push(LLAMA_OPENVINO_DIR);
                if vulkan_available() {
                    push(LLAMA_VULKAN_DIR);
                } else {
                    push(LLAMA_CPU_DIR);
                }
            }
        }
    }
}

fn resolve_component_binary(
    kind: NativeBinaryKind,
    force_cpu: bool,
) -> Option<NativeBinarySelection> {
    let explicit_backend = kind.explicit_backend();
    let candidate_dirs = kind.candidate_dirs(explicit_backend.as_deref(), force_cpu);
    let binary_name = kind.binary_name();
    let search_roots = kind.default_search_roots();

    for root in search_roots {
        let root_binary = root.join(binary_name);
        if is_executable_file(&root_binary) {
            let source = if let Some(backend) = explicit_backend.as_deref() {
                format!(
                    "env:{}={}",
                    match kind {
                        NativeBinaryKind::WhisperCli => WHISPER_BACKEND_ENV,
                        NativeBinaryKind::LlamaServer => LLAMA_BACKEND_ENV,
                        NativeBinaryKind::LlamaEmbedding => LLAMA_BACKEND_ENV,
                    },
                    backend
                )
            } else {
                "auto".to_string()
            };
            return Some(selection_from_executable(kind, &root, root_binary, source));
        }

        if let Some(direct_path) = env_path(match kind {
            NativeBinaryKind::WhisperCli => WHISPER_BIN_ENV,
            NativeBinaryKind::LlamaServer => LLAMA_BIN_ENV,
            NativeBinaryKind::LlamaEmbedding => EMBEDDING_BIN_ENV,
        })
        .and_then(|path| {
            if path.is_file() {
                match kind {
                    NativeBinaryKind::LlamaEmbedding => {
                        let filename = path
                            .file_name()
                            .map(|value| value.to_string_lossy().to_ascii_lowercase())
                            .unwrap_or_default();
                        if filename.contains("llama-embedding") {
                            Some(path)
                        } else {
                            None
                        }
                    }
                    _ => Some(path),
                }
            } else {
                None
            }
        }) {
            return Some(selection_from_executable(
                kind,
                &root,
                direct_path,
                format!(
                    "env:{}",
                    match kind {
                        NativeBinaryKind::WhisperCli => WHISPER_BIN_ENV,
                        NativeBinaryKind::LlamaServer => LLAMA_BIN_ENV,
                        NativeBinaryKind::LlamaEmbedding => EMBEDDING_BIN_ENV,
                    }
                ),
            ));
        }

        if let Some(executable) = candidate_exists(&root, "", binary_name) {
            let source = if let Some(backend) = explicit_backend.as_deref() {
                format!(
                    "env:{}={}",
                    match kind {
                        NativeBinaryKind::WhisperCli => WHISPER_BACKEND_ENV,
                        NativeBinaryKind::LlamaServer => LLAMA_BACKEND_ENV,
                        NativeBinaryKind::LlamaEmbedding => LLAMA_BACKEND_ENV,
                    },
                    backend
                )
            } else {
                "auto".to_string()
            };
            return Some(selection_from_executable(kind, &root, executable, source));
        }

        if let Some(path) = env_path(match kind {
            NativeBinaryKind::WhisperCli => WHISPER_BIN_ENV,
            NativeBinaryKind::LlamaServer => LLAMA_BIN_ENV,
            NativeBinaryKind::LlamaEmbedding => EMBEDDING_BIN_ENV,
        }) {
            if path.is_dir() && !path.as_os_str().is_empty() {
                if let Some(executable) = candidate_exists(&path, "", binary_name) {
                    let source = if let Some(backend) = explicit_backend.as_deref() {
                        format!(
                            "env:{}={}",
                            match kind {
                                NativeBinaryKind::WhisperCli => WHISPER_BACKEND_ENV,
                                NativeBinaryKind::LlamaServer => LLAMA_BACKEND_ENV,
                                NativeBinaryKind::LlamaEmbedding => LLAMA_BACKEND_ENV,
                            },
                            backend
                        )
                    } else {
                        format!("dir:{}", path.display())
                    };
                    return Some(selection_from_executable(kind, &path, executable, source));
                }

                let inner_roots = vec![path.clone(), root.clone()];
                for inner_root in inner_roots {
                    for relative_dir in &candidate_dirs {
                        if let Some(executable) =
                            candidate_exists(&inner_root, relative_dir, binary_name)
                        {
                            return Some(selection_from_executable(
                                kind,
                                &inner_root,
                                executable,
                                format!("dir:{}", inner_root.display()),
                            ));
                        }
                    }
                }
                continue;
            }
        }

        for relative_dir in &candidate_dirs {
            if let Some(executable) = candidate_exists(&root, relative_dir, binary_name) {
                let source = if let Some(backend) = explicit_backend.as_deref() {
                    format!(
                        "env:{}={}",
                        match kind {
                            NativeBinaryKind::WhisperCli => WHISPER_BACKEND_ENV,
                            NativeBinaryKind::LlamaServer => LLAMA_BACKEND_ENV,
                            NativeBinaryKind::LlamaEmbedding => LLAMA_BACKEND_ENV,
                        },
                        backend
                    )
                } else {
                    "auto".to_string()
                };
                return Some(selection_from_executable(kind, &root, executable, source));
            }
        }
    }

    None
}

pub fn resolve_whisper_binary() -> Option<NativeBinarySelection> {
    let force_cpu = std::env::var("WHISPER_CPP_NO_GPU")
        .ok()
        .map(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false);
    resolve_component_binary(NativeBinaryKind::WhisperCli, force_cpu)
}

pub fn resolve_llama_binary() -> Option<NativeBinarySelection> {
    resolve_component_binary(NativeBinaryKind::LlamaServer, false)
}

pub fn resolve_llama_embedding_binary() -> Option<NativeBinarySelection> {
    resolve_component_binary(NativeBinaryKind::LlamaEmbedding, false)
}

pub fn llama_embedding_server_url() -> Option<String> {
    env_string(LLAMA_EMBEDDING_SERVER_URL_ENV)
}

pub fn llama_runtime_library_path(selection: &NativeBinarySelection) -> Option<String> {
    if let Some(path) = env_path("LLAMA_CPP_LIBRARY_PATH").filter(|path| path.is_dir()) {
        return Some(path.display().to_string());
    }

    let runtime_dir_name = selection.executable_path.parent().and_then(|directory| {
        let runtime_dir = if directory.file_name().and_then(|value| value.to_str()) == Some("bin") {
            directory.parent()?
        } else {
            directory
        };

        runtime_dir
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
    });

    if let Some(runtime_dir_name) = runtime_dir_name {
        let llama_root = default_binary_root().join("llama.cpp");
        if let Ok(version_dirs) = std::fs::read_dir(&llama_root) {
            for version_dir in version_dirs.flatten() {
                let candidate = version_dir.path().join(&runtime_dir_name);
                if candidate.is_dir() {
                    return Some(candidate.display().to_string());
                }
            }
        }
    }

    let executable_dir = selection.executable_path.parent()?;
    let inferred_dir = if executable_dir.file_name().and_then(|value| value.to_str()) == Some("bin")
    {
        executable_dir.parent().unwrap_or(executable_dir)
    } else {
        executable_dir
    };

    Some(inferred_dir.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Mutex;
    use uuid::Uuid;

    static TEST_GUARD: Mutex<()> = Mutex::new(());

    fn with_env<F, T>(vars: &[(&str, Option<&str>)], f: F) -> T
    where
        F: FnOnce() -> T,
    {
        let _guard = TEST_GUARD.lock().expect("test mutex poisoned");
        let mut previous = Vec::with_capacity(vars.len());

        for (key, value) in vars {
            previous.push(((*key).to_string(), std::env::var(key).ok()));
            match value {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }

        let result = f();

        for (key, old_value) in previous.into_iter().rev() {
            match old_value {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }

        result
    }

    fn make_executable(path: &std::path::Path) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create parent directories");
        }
        fs::write(path, b"#!/bin/sh\nexit 0\n").expect("write executable");
        let mut permissions = fs::metadata(path).expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(path, permissions).expect("set executable bit");
    }

    #[test]
    fn resolve_llama_embedding_binary_finds_direct_bin_directory() {
        let temp_root = std::env::temp_dir().join(format!("rag-native-{}", Uuid::new_v4()));
        let llama_root = temp_root.join("llama.cpp/cuda13.2");
        let executable = llama_root.join("bin/llama-embedding");
        make_executable(&executable);

        let empty_root = temp_root.join("empty-root");
        fs::create_dir_all(&empty_root).expect("create empty root");

        let llama_root_string = llama_root.to_string_lossy().to_string();
        let empty_root_string = empty_root.to_string_lossy().to_string();

        with_env(
            &[
                ("LLAMA_CPP_BIN", Some(llama_root_string.as_str())),
                ("RAG_NATIVE_BINARY_ROOT", Some(empty_root_string.as_str())),
                ("LLAMA_CPP_BACKEND", None),
                ("RAG_NATIVE_BACKEND", None),
                ("AI_EMBEDDING_NATIVE_BIN", None),
            ],
            || {
                let selection = resolve_llama_embedding_binary().expect("expected llama selection");
                assert_eq!(selection.executable_path, executable);
            },
        );

        let _ = fs::remove_dir_all(temp_root);
    }

    #[test]
    fn resolve_llama_embedding_binary_prefers_openvino_candidate() {
        let temp_root = std::env::temp_dir().join(format!("rag-native-{}", Uuid::new_v4()));
        let llama_root = temp_root.join("llama-root");
        let executable = llama_root.join("llama.cpp/b10087/openvino/bin/llama-embedding");
        make_executable(&executable);

        let empty_root = temp_root.join("empty-root");
        fs::create_dir_all(&empty_root).expect("create empty root");

        let llama_root_string = llama_root.to_string_lossy().to_string();
        let empty_root_string = empty_root.to_string_lossy().to_string();

        with_env(
            &[
                ("LLAMA_CPP_BIN", Some(llama_root_string.as_str())),
                ("RAG_NATIVE_BINARY_ROOT", Some(empty_root_string.as_str())),
                ("LLAMA_CPP_BACKEND", None),
                ("RAG_NATIVE_BACKEND", None),
                ("AI_EMBEDDING_NATIVE_BIN", None),
            ],
            || {
                let selection = resolve_llama_embedding_binary().expect("expected llama selection");
                assert_eq!(selection.executable_path, executable);
            },
        );

        let _ = fs::remove_dir_all(temp_root);
    }

    #[test]
    fn llama_runtime_library_path_prefers_env_dir() {
        let temp_root = std::env::temp_dir().join(format!("rag-native-{}", Uuid::new_v4()));
        let env_root = temp_root.join("llama-libs");
        fs::create_dir_all(&env_root).expect("create env root");
        let llama_root = temp_root.join("llama.cpp/cuda13.2");
        let binary = llama_root.join("bin/llama-embedding");
        make_executable(&binary);
        let empty_root = temp_root.join("empty-root");
        fs::create_dir_all(&empty_root).expect("create empty root");

        let env_root_string = env_root.to_string_lossy().to_string();
        let llama_root_string = llama_root.to_string_lossy().to_string();
        let empty_root_string = empty_root.to_string_lossy().to_string();

        with_env(
            &[
                ("LLAMA_CPP_LIBRARY_PATH", Some(env_root_string.as_str())),
                ("LLAMA_CPP_BIN", Some(llama_root_string.as_str())),
                ("RAG_NATIVE_BINARY_ROOT", Some(empty_root_string.as_str())),
            ],
            || {
                let selection = resolve_llama_embedding_binary().expect("selection");
                assert_eq!(
                    llama_runtime_library_path(&selection),
                    Some(env_root.display().to_string())
                );
            },
        );

        let _ = fs::remove_dir_all(temp_root);
    }

    #[test]
    fn llama_runtime_library_path_prefers_prebuilt_runtime_directory() {
        let temp_root = std::env::temp_dir().join(format!("rag-native-{}", Uuid::new_v4()));
        let build_root = temp_root.join("build/native/llama.cpp/cuda13.2");
        let executable = build_root.join("bin/llama-embedding");
        make_executable(&executable);

        let runtime_root = temp_root.join("prebuilt-binaries/llama.cpp/b10087/cuda13.2");
        fs::create_dir_all(&runtime_root).expect("create runtime root");
        let prebuilt_root = temp_root.join("prebuilt-binaries");
        fs::create_dir_all(prebuilt_root.join("llama.cpp/b10087")).expect("create llama root");

        with_env(
            &[
                ("LLAMA_CPP_LIBRARY_PATH", None),
                ("LLAMA_CPP_BIN", Some(build_root.to_string_lossy().as_ref())),
                (
                    "RAG_NATIVE_BINARY_ROOT",
                    Some(prebuilt_root.to_string_lossy().as_ref()),
                ),
            ],
            || {
                let selection = resolve_llama_embedding_binary().expect("selection");
                assert_eq!(
                    llama_runtime_library_path(&selection),
                    Some(runtime_root.display().to_string())
                );
            },
        );

        let _ = fs::remove_dir_all(temp_root);
    }

    #[test]
    fn llama_runtime_library_path_infers_parent_of_bin_directory() {
        let temp_root = std::env::temp_dir().join(format!("rag-native-{}", Uuid::new_v4()));
        let llama_root = temp_root.join("llama.cpp/cuda13.2");
        let executable = llama_root.join("bin/llama-embedding");
        make_executable(&executable);

        let empty_root = temp_root.join("empty-root");
        fs::create_dir_all(&empty_root).expect("create empty root");

        with_env(
            &[
                ("LLAMA_CPP_LIBRARY_PATH", None),
                ("LLAMA_CPP_BIN", Some(llama_root.to_string_lossy().as_ref())),
                (
                    "RAG_NATIVE_BINARY_ROOT",
                    Some(empty_root.to_string_lossy().as_ref()),
                ),
            ],
            || {
                let selection = resolve_llama_embedding_binary().expect("selection");
                assert_eq!(
                    llama_runtime_library_path(&selection),
                    Some(llama_root.display().to_string())
                );
            },
        );

        let _ = fs::remove_dir_all(temp_root);
    }

    #[test]
    fn backend_from_path_prefers_vulkan_over_rocm_hint() {
        let path = Path::new(
            "/opt/rag-system/native-stack/prebuilt-binaries/whisper.cpp-rocm/v1.8.4/vulkan/whisper-cli",
        );
        assert_eq!(backend_from_path(path), "vulkan");
    }

    #[test]
    fn backend_from_path_recognizes_rocm_hip_bundle() {
        let path = Path::new(
            "/opt/rag-system/native-stack/prebuilt-binaries/whisper.cpp-rocm/v1.8.4/rocm-gfx120X/whisper-cli",
        );
        assert_eq!(backend_from_path(path), "hip");
    }
}
