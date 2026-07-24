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

fn nvidia_available() -> bool {
    if Path::new("/dev/nvidiactl").exists()
        || Path::new("/dev/nvidia0").exists()
        || Path::new("/proc/driver/nvidia/version").exists()
    {
        return true;
    }
    command_succeeds("nvidia-smi", &["-L"])
}

fn vulkan_available() -> bool {
    command_succeeds("vulkaninfo", &["--summary"])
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
    } else if lowered.contains("hip") || lowered.contains("rocm") {
        "hip".to_string()
    } else if lowered.contains("vulkan") {
        "vulkan".to_string()
    } else if lowered.contains("openvino") {
        "openvino".to_string()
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
                } else if vulkan_available() {
                    push(WHISPER_VULKAN_DIR);
                } else {
                    push(WHISPER_CPU_DIR);
                }
            }
            NativeBinaryKind::LlamaServer => {
                if nvidia_available() {
                    push(LLAMA_CUDA_DIR);
                } else if vulkan_available() {
                    push(LLAMA_VULKAN_DIR);
                } else {
                    push(LLAMA_CPU_DIR);
                }
            }
            NativeBinaryKind::LlamaEmbedding => {
                if nvidia_available() {
                    push(LLAMA_CUDA_DIR);
                } else if vulkan_available() {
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
