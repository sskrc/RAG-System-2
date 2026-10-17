use crate::common::config::{
    default_ai_endpoints_json, default_external_services_json, Config, DEFAULT_AI_INDEX_BATCH_SIZE,
    DEFAULT_AI_INDEX_IDLE_GRACE_SECONDS, DEFAULT_AI_INDEX_MAX_IMAGE_PIXELS,
    DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS, DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED,
    DEFAULT_PHOTO_PREVIEW_MAX_EDGE, DEFAULT_PHOTO_PREVIEW_VIDEO_CRF,
    DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub auth_enabled: bool,
    pub allow_sharing: bool,
    pub allow_publishing: bool,
    pub photo_explorer_enabled: bool,
    pub photo_face_detection_enabled: bool,
    pub photo_derivative_generation_enabled: bool,
    pub photo_heic_high_quality_enabled: bool,
    pub photo_similarity_detection_enabled: bool,
    pub photo_semantic_search_enabled: bool,
    pub photo_video_analysis_enabled: bool,
    pub media_conversion_enabled: bool,
    pub image_upscale_enabled: bool,
    pub ai_chat_full_access_enabled: bool,
    /// `run_code`: model-written Python in a throwaway container
    /// (chat-code-execution-2026-09-24.md). Off unless an admin turns it on.
    #[serde(default)]
    pub code_sandbox_enabled: bool,
    /// The chat's yt-dlp tools (security-review-2026-10-06.md SR-4). Off
    /// takes them out of the tool list; on, every call still waits for the
    /// user's click.
    pub ai_chat_ytdlp_enabled: bool,
    pub ai_processing_enabled: bool,
    pub image_ai_processing_enabled: bool,
    pub yomitoku_ocr_enabled: bool,
    pub whisper_transcription_enabled: bool,
    /// FUSE audit level (`off` / `write` / `all`).
    pub audit_level: String,
    pub ai_embedding_model: String,
    pub ai_ocr_device: String,
    pub ai_index_require_idle: bool,
    pub ai_index_idle_grace_seconds: u64,
    pub ai_index_max_image_pixels: u64,
    pub ai_index_video_frame_interval_seconds: u64,
    pub ai_index_batch_size: u64,
    pub ai_endpoints: String,
    pub external_services: String,
    pub photo_preview_max_edge: u32,
    pub photo_preview_webp_quality: u8,
    pub photo_preview_video_crf: u8,
    pub default_language: String,
    pub instance_name: String,
    pub oidc_issuer_url: Option<String>,
    pub oidc_client_id: Option<String>,
    pub oidc_client_secret: Option<String>,
    pub oidc_redirect_url: Option<String>,
    pub backends: Vec<crate::common::config::BackendConfig>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            auth_enabled: false,
            allow_sharing: true,
            allow_publishing: true,
            photo_explorer_enabled: true,
            photo_face_detection_enabled: true,
            photo_derivative_generation_enabled: true,
            photo_heic_high_quality_enabled: DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED,
            photo_similarity_detection_enabled: true,
            photo_semantic_search_enabled: true,
            photo_video_analysis_enabled: true,
            media_conversion_enabled: true,
            image_upscale_enabled: true,
            ai_chat_full_access_enabled: true,
            code_sandbox_enabled: false,
            ai_chat_ytdlp_enabled: true,
            ai_processing_enabled: true,
            image_ai_processing_enabled: true,
            yomitoku_ocr_enabled: true,
            whisper_transcription_enabled: true,
            audit_level: crate::common::audit::AuditLevel::default().as_str().to_string(),
            ai_embedding_model: "BAAI/bge-m3".to_string(),
            ai_ocr_device: "auto".to_string(),
            ai_index_require_idle: true,
            ai_index_idle_grace_seconds: DEFAULT_AI_INDEX_IDLE_GRACE_SECONDS,
            ai_index_max_image_pixels: DEFAULT_AI_INDEX_MAX_IMAGE_PIXELS,
            ai_index_video_frame_interval_seconds: DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS,
            ai_index_batch_size: DEFAULT_AI_INDEX_BATCH_SIZE,
            ai_endpoints: default_ai_endpoints_json(),
            external_services: default_external_services_json(),
            // Empty = the chat model captions too, so the default table is one
            // row. Only a different vision model splits off a second row.
            photo_preview_max_edge: DEFAULT_PHOTO_PREVIEW_MAX_EDGE,
            photo_preview_webp_quality: DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY,
            photo_preview_video_crf: DEFAULT_PHOTO_PREVIEW_VIDEO_CRF,
            default_language: "ja".to_string(),
            instance_name: "RAG-System".to_string(),
            oidc_issuer_url: None,
            oidc_client_id: None,
            oidc_client_secret: None,
            oidc_redirect_url: None,
            backends: vec![],
        }
    }
}

/// Whether AI processing is on in the saved settings. A key never saved
/// reads as the default the settings screen shows ([`AppConfig::default`]):
/// the RAG event worker, the reconcile pass and the photo start-up scan used
/// to read a missing key as off while the photo upload path, the photo
/// coordinator and the benchmarks read it as on, so with nothing saved, RAG
/// stood still while every upload was analyzed (AR-37).
pub fn ai_processing_enabled(config: Option<&crate::common::config::Config>) -> bool {
    config
        .and_then(|config| config.ai_processing_enabled)
        .unwrap_or_else(|| AppConfig::default().ai_processing_enabled)
}

impl AppConfig {
    /// The settings the environment gives (`Config::load_from_env`) over the
    /// defaults.
    pub fn from_env() -> Self {
        let mut app = AppConfig::default();
        if let Ok(cfg) = Config::load_from_env() {
            app.overlay(cfg);
        }
        app
    }

    /// `cfg`'s settings over these: each one it sets wins.
    pub fn overlay(&mut self, cfg: Config) {
        self.auth_enabled = cfg.auth_enabled.unwrap_or(self.auth_enabled);
        self.allow_sharing = cfg.allow_sharing.unwrap_or(self.allow_sharing);
        self.allow_publishing = cfg.allow_publishing.unwrap_or(self.allow_publishing);
        self.photo_explorer_enabled = cfg
            .photo_explorer_enabled
            .unwrap_or(self.photo_explorer_enabled);
        self.photo_face_detection_enabled = cfg
            .photo_face_detection_enabled
            .unwrap_or(self.photo_face_detection_enabled);
        self.photo_derivative_generation_enabled = cfg
            .photo_derivative_generation_enabled
            .unwrap_or(self.photo_derivative_generation_enabled);
        self.photo_heic_high_quality_enabled = cfg
            .photo_heic_high_quality_enabled
            .unwrap_or(self.photo_heic_high_quality_enabled);
        self.photo_similarity_detection_enabled = cfg
            .photo_similarity_detection_enabled
            .unwrap_or(self.photo_similarity_detection_enabled);
        self.photo_semantic_search_enabled = cfg
            .photo_semantic_search_enabled
            .unwrap_or(self.photo_semantic_search_enabled);
        self.photo_video_analysis_enabled = cfg
            .photo_video_analysis_enabled
            .unwrap_or(self.photo_video_analysis_enabled);
        self.media_conversion_enabled = cfg
            .media_conversion_enabled
            .unwrap_or(self.media_conversion_enabled);
        self.image_upscale_enabled = cfg
            .image_upscale_enabled
            .unwrap_or(self.image_upscale_enabled);
        self.ai_chat_full_access_enabled = cfg
            .ai_chat_full_access_enabled
            .unwrap_or(self.ai_chat_full_access_enabled);
        self.code_sandbox_enabled = cfg
            .code_sandbox_enabled
            .unwrap_or(self.code_sandbox_enabled);
        self.ai_chat_ytdlp_enabled = cfg
            .ai_chat_ytdlp_enabled
            .unwrap_or(self.ai_chat_ytdlp_enabled);
        self.ai_processing_enabled = cfg
            .ai_processing_enabled
            .unwrap_or(self.ai_processing_enabled);
        self.image_ai_processing_enabled = cfg
            .image_ai_processing_enabled
            .unwrap_or(self.image_ai_processing_enabled);
        self.yomitoku_ocr_enabled = cfg.yomitoku_ocr_enabled.unwrap_or(self.yomitoku_ocr_enabled);
        self.whisper_transcription_enabled = cfg
            .whisper_transcription_enabled
            .unwrap_or(self.whisper_transcription_enabled);
        if let Some(value) = cfg.audit_level {
            self.audit_level = crate::common::audit::AuditLevel::parse(&value)
                .as_str()
                .to_string();
        }
        if let Some(value) = cfg.ai_embedding_model {
            self.ai_embedding_model = value;
        }
        if let Some(value) = cfg.ai_ocr_device {
            self.ai_ocr_device = value;
        }
        self.ai_index_require_idle = cfg
            .ai_index_require_idle
            .unwrap_or(self.ai_index_require_idle);
        self.ai_index_idle_grace_seconds = cfg
            .ai_index_idle_grace_seconds
            .unwrap_or(self.ai_index_idle_grace_seconds);
        self.ai_index_max_image_pixels = cfg
            .ai_index_max_image_pixels
            .unwrap_or(self.ai_index_max_image_pixels);
        self.ai_index_video_frame_interval_seconds = cfg
            .ai_index_video_frame_interval_seconds
            .filter(|value| *value > 0)
            .unwrap_or(self.ai_index_video_frame_interval_seconds);
        self.ai_index_batch_size = cfg
            .ai_index_batch_size
            .filter(|value| *value > 0)
            .unwrap_or(self.ai_index_batch_size);
        if let Some(value) = cfg.ai_endpoints {
            self.ai_endpoints = value;
        }
        if let Some(value) = cfg.external_services {
            self.external_services = value;
        }
        self.photo_preview_max_edge = cfg
            .photo_preview_max_edge
            .unwrap_or(self.photo_preview_max_edge);
        self.photo_preview_webp_quality = cfg
            .photo_preview_webp_quality
            .unwrap_or(self.photo_preview_webp_quality);
        self.photo_preview_video_crf = cfg
            .photo_preview_video_crf
            .unwrap_or(self.photo_preview_video_crf);
        if let Some(value) = cfg.default_language {
            self.default_language = value;
        }
        if let Some(value) = cfg.instance_name {
            self.instance_name = value;
        }
        if let Some(value) = cfg.oidc_issuer_url {
            self.oidc_issuer_url = Some(value);
        }
        if let Some(value) = cfg.oidc_client_id {
            self.oidc_client_id = Some(value);
        }
        if let Some(value) = cfg.oidc_client_secret {
            self.oidc_client_secret = Some(value);
        }
        if let Some(value) = cfg.oidc_redirect_url {
            self.oidc_redirect_url = Some(value);
        }
        if let Some(backends) = cfg.backends {
            self.backends = backends;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::AppConfig;
    use serde_json::Value;
    use std::collections::BTreeMap;

    /// Fields whose default is meant to differ, with the reason.
    const DIFFERS_ON_PURPOSE: &[(&str, &str)] = &[
        // The app's own default is "no OIDC configured yet"; a deployment
        // made by async-setup.sh always has authentik, so its table says true.
        ("auth_enabled", "setup table"),
    ];

    /// `AppConfig::default()` as plain strings, scalar fields only.
    fn rust_defaults() -> BTreeMap<String, String> {
        let Value::Object(fields) = serde_json::to_value(AppConfig::default()).unwrap() else {
            panic!("AppConfig is not an object");
        };
        fields
            .into_iter()
            .filter_map(|(name, value)| {
                let text = match value {
                    Value::Bool(flag) => flag.to_string(),
                    Value::Number(number) => number.to_string(),
                    Value::String(text) => text,
                    _ => return None,
                };
                Some((name, text))
            })
            .collect()
    }

    fn repo_file(relative: &str) -> String {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
        std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
    }

    fn differs_on_purpose(field: &str, place: &str) -> bool {
        DIFFERS_ON_PURPOSE.iter().any(|(name, at)| *name == field && *at == place)
    }

    /// A file the setup writes a secret into (a password, a key, a token) is
    /// made 0600 before the secret goes in: `cat >file <<EOF` under root's
    /// umask makes a new file 0644, readable until a chmod after it
    /// (security-review-2026-10-07.md SC-74; SR-37 and PA-179 for the
    /// others). A quoted heredoc (`<<'EOF'`) expands nothing and is left out.
    #[test]
    fn a_setup_file_holding_a_secret_is_made_private_before_it_is_written() {
        let script = repo_file("../../async-setup.sh");
        let lines: Vec<&str> = script.lines().collect();
        let start = regex::Regex::new(r#"cat >\s*"?([^"<\s]+)"?\s*<<-?\s*(\w+)\s*$"#).unwrap();
        let secret = regex::Regex::new(r"\$\{?[A-Z_]*(PASSWORD|SECRET|TOKEN|_KEY|AUTHTOK)").unwrap();
        let mut checked = 0;
        let mut open = Vec::new();
        for (index, line) in lines.iter().enumerate() {
            let Some(found) = start.captures(line) else { continue };
            let (path, tag) = (&found[1], &found[2]);
            let body = lines[index + 1..].iter().take_while(|body| body.trim() != tag);
            if !body.clone().any(|body| secret.is_match(body)) {
                continue;
            }
            checked += 1;
            let made = lines[index.saturating_sub(8)..index]
                .iter()
                .any(|before| before.contains("install -m 0600") && before.contains(path));
            if !made {
                open.push(format!("async-setup.sh:{}: {}", index + 1, line.trim()));
            }
        }
        assert!(checked >= 3, "found only {checked} files with a secret; did the heredocs change?");
        assert!(open.is_empty(), "made with the umask, then written with a secret:\n{}", open.join("\n"));
    }

    /// The LDAP outpost is made on a network of its own, which publishes on
    /// 127.0.0.1 only, and Authentik's server is on it too (the outpost
    /// reaches it by name). With no address, 389 / 636 were published on
    /// every address of the container (security-review-2026-10-07.md SC-73).
    #[test]
    fn the_ldap_outpost_publishes_on_the_loopback_only() {
        let script = repo_file("../../async-setup.sh");
        let compose = script.split("docker-compose.yml <<EOF\n").nth(1).expect("the compose file");
        let compose = &compose[..compose.find("\nEOF\n").unwrap()];
        let networks = compose.split("\nnetworks:\n").nth(1).expect("the networks");
        assert!(
            networks.contains("  ldap:\n    driver_opts:\n      com.docker.network.bridge.host_binding_ipv4: \"127.0.0.1\""),
            "{networks}"
        );
        let server = compose.split("\n  authentik-server:\n").nth(1).unwrap();
        let server = &server[..server.find("\n  authentik-worker:\n").unwrap()];
        assert!(server.contains("    networks:\n      - identity\n") && server.contains("      - ldap\n"), "{server}");
        let authentik = repo_file("../../scripts/setup/configure_authentik.py");
        assert!(authentik.contains("\"docker_network\": \"ragstack_ldap\","), "the outpost's network");
        // Before configure_authentik.py, whose outpost update has Authentik make it anew.
        let removed = script.find("\n  remove_outpost_off_its_network\n").expect("the stale outpost is removed");
        let configured = script.find("python3 /opt/rag-system/scripts/setup/configure_authentik.py\n").unwrap();
        assert!(removed < configured);
    }

    /// Authentik is not given a bootstrap token (it made akadmin's API token
    /// from it, with no expiry, on every start); the setup makes one for its
    /// run of configure_authentik.py, which deletes it and the old one when it
    /// ends (security-review-2026-10-07.md SC-76).
    #[test]
    fn authentik_keeps_no_api_token_of_the_setup() {
        let script = repo_file("../../async-setup.sh");
        let compose = script.split("docker-compose.yml <<EOF\n").nth(1).expect("the compose file");
        let compose = &compose[..compose.find("\nEOF\n").unwrap()];
        assert!(!compose.contains("AUTHENTIK_BOOTSTRAP_TOKEN"), "the setup still hands Authentik a bootstrap token");
        assert!(!script.contains("\nAUTHENTIK_BOOTSTRAP_TOKEN|"), "the setting is gone");
        assert!(script.contains("expires=now() + timedelta(minutes=30)"), "the run's token expires");
        let authentik = repo_file("../../scripts/setup/configure_authentik.py");
        assert!(authentik.contains("token = os.environ[\"AUTHENTIK_SETUP_TOKEN\"]"));
        assert!(authentik.contains("atexit.register(revoke_tokens)"));
        assert!(authentik.contains("(\"authentik-bootstrap-token\", os.environ[\"AUTHENTIK_SETUP_TOKEN_IDENTIFIER\"])"));
    }

    /// Each compose service is on the networks of what it talks to only, so
    /// Collabora (which parses documents) reaches none of the others; and
    /// Authentik takes X-Forwarded-For only from its network's gateway, where
    /// Caddy's requests come from (security-review-2026-10-07.md SC-80).
    #[test]
    fn the_support_services_are_kept_apart() {
        let script = repo_file("../../async-setup.sh");
        let compose = script.split("docker-compose.yml <<EOF\n").nth(1).expect("the compose file");
        let compose = &compose[..compose.find("\nEOF\n").unwrap()];
        let services = compose.split("\nnetworks:\n").next().unwrap();
        let expected: &[(&str, &[&str])] = &[
            ("qdrant", &["qdrant"]),
            ("core", &["search"]),
            ("valkey", &["search"]),
            ("collabora", &["office"]),
            ("authentik-postgresql", &["identity"]),
            ("authentik-server", &["identity", "ldap"]),
            ("authentik-worker", &["identity"]),
        ];
        // Each service's lines, by the `  name:` that starts it.
        let mut blocks: Vec<(String, Vec<&str>)> = Vec::new();
        for line in services.lines().skip_while(|line| *line != "services:").skip(1) {
            match line.strip_prefix("  ").and_then(|rest| rest.strip_suffix(':')) {
                Some(name) if !name.starts_with(' ') => blocks.push((name.to_string(), Vec::new())),
                _ => {
                    if let Some((_, lines)) = blocks.last_mut() {
                        lines.push(line);
                    }
                }
            }
        }
        let names: Vec<&str> = blocks.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, expected.iter().map(|(name, _)| *name).collect::<Vec<_>>(), "a service without its networks here");
        for ((name, lines), (_, networks)) in blocks.iter().zip(expected) {
            let listed: Vec<&str> = lines
                .iter()
                .skip_while(|line| **line != "    networks:")
                .skip(1)
                .take_while(|line| line.starts_with("      "))
                .filter_map(|line| line.trim().strip_prefix("- "))
                .collect();
            assert_eq!(&listed, networks, "{name}");
        }
        assert!(compose.contains("      AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS: \"${identity_gateway}/32\"\n"));
        assert!(compose.contains("  identity:\n    external: true\n    name: ragstack_identity\n"));
        assert!(script.contains("docker network create --label rag-system.network=identity ragstack_identity"));
    }

    /// dev's Vite runs as a user of its own, and so does the install before it:
    /// the tree is the host's repository, which the container's uid 1000 can
    /// write, and what root does in it follows a link that uid put there. The
    /// one step that is root's (`+`) touches only the state outside the tree
    /// (security-review-2026-10-07.md SC-79, security-review-2026-10-10.md
    /// SD-93).
    #[test]
    fn the_dev_frontend_does_not_run_the_tree_as_root() {
        let script = repo_file("../../async-setup.sh");
        let unit = script.split("cat >/etc/systemd/system/rag-frontend-dev.service <<EOF\n").nth(1).expect("the unit");
        let unit = &unit[..unit.find("\nEOF\n").unwrap()];
        assert!(unit.contains("\nUser=${RAG_FRONTEND_DEV_USER}\nGroup=${RAG_FRONTEND_DEV_USER}\n"), "{unit}");
        assert!(unit.contains("pnpm install --frozen-lockfile --prefer-offline --ignore-scripts --ignore-pnpmfile"));
        let pre: Vec<&str> = unit.lines().filter(|line| line.starts_with("ExecStartPre")).collect();
        let (root, user): (Vec<&str>, Vec<&str>) = pre.iter().partition(|line| line.starts_with("ExecStartPre=+"));
        // The step that is root's does not name the tree; the install, which
        // reads the tree's lock files and .npmrc, is the Vite user's.
        assert_eq!(root.len(), 1, "{pre:?}");
        assert!(!root[0].contains("/opt/rag-system"), "{}", root[0]);
        assert_eq!(user.len(), 1, "{pre:?}");
        assert!(user[0].contains("pnpm install"), "{}", user[0]);
        // Vite does not write a bundled copy of its config into node_modules
        // for root to prepare a directory for, and the preview runtime's cache
        // is in the cache directory the unit already has.
        assert!(unit.contains("pnpm dev --configLoader runner "));
        assert!(!unit.contains("install -d -o ${RAG_FRONTEND_DEV_USER} -g ${RAG_FRONTEND_DEV_USER} node_modules"));
        assert!(!unit.contains(".vite-temp") && !unit.contains(".cache/tsx-preview-runtime"));
        // A missing path in ReadWritePaths= would stop the unit at NAMESPACE
        // before the root step that makes it has run.
        let paths = unit.lines().find_map(|line| line.strip_prefix("ReadWritePaths=")).expect("ReadWritePaths");
        assert!(paths.split(' ').all(|path| path.starts_with('-')), "{paths}");
        // `%s` in a unit is the user's shell.
        assert!(!unit.contains("printf \"%s"), "{unit}");
        assert!(unit.contains("\nNoNewPrivileges=yes\n") && unit.contains("\nProtectSystem=strict\n"));
        assert!(script.contains("\nRAG_FRONTEND_DEV_USER=rag-frontend-dev\n"));
        // Vite reads the same cache directory the unit sets.
        let config = repo_file("../frontend-web/vite.config.ts");
        assert!(config.contains("join(process.env.XDG_CACHE_HOME, 'tsx-preview-runtime')"));
        assert!(unit.contains("\nEnvironment=XDG_CACHE_HOME=/var/lib/rag-system/dev/frontend-cache\n"));
    }

    /// dev's setup does not build what the tree holds as root: the AI workers'
    /// Python environment and the backend (cargo runs the tree's build scripts
    /// and proc-macros) go through a user of their own, with an empty
    /// environment and no new privileges, and root writes in the tree only the
    /// directory that is handed to the Vite user (security-review-2026-10-10.md
    /// SD-93).
    #[test]
    fn the_dev_setup_builds_the_tree_as_a_user_of_its_own() {
        let script = repo_file("../../async-setup.sh");
        let user = script.split("\nensure_dev_build_user() {\n").nth(1).expect("the user");
        let user = &user[..user.find("\n}\n").unwrap()];
        assert!(user.contains("useradd --system --user-group --no-create-home --home-dir \"$RAG_DEV_BUILD_HOME\" --shell /usr/sbin/nologin"));
        // What is inside the user's home is the user's: root does not
        // `install -d` there (it would follow a link the user left), only the
        // user makes the temporary directory.
        assert!(user.contains("install -d -o \"$RAG_DEV_BUILD_USER\" -g \"$RAG_DEV_BUILD_USER\" -m 0700 \"$RAG_DEV_BUILD_HOME\"\n"), "{user}");
        assert!(user.contains("--no-new-privs -- \\\n    mkdir -p -m 0700 \"$RAG_DEV_BUILD_HOME/tmp\""), "{user}");
        // The user exists before configure_dev_runtime and build_dev_backend
        // run: the unit-writing step of the worker phase makes it.
        assert!(script.contains("    ensure_frontend_dev_user\n    ensure_dev_build_user\n"));
        let runtime = script.split("\nconfigure_dev_runtime() {\n").nth(1).expect("configure_dev_runtime");
        let runtime = &runtime[..runtime.find("\nCONTAINER\n").unwrap()];
        let switch = "setpriv --reuid=\"$build_user\" --regid=\"$build_user\" --init-groups --no-new-privs --";
        assert!(runtime.contains(switch), "{runtime}");
        // Every command that reads the tree's Python is the build user's.
        let logical = runtime.replace("\\\n", " ");
        for line in logical.lines().filter(|line| !line.contains("sha256sum") && (line.contains("install_worker_requirements.py") || line.contains("frontend_pnpm_version.py") || line.contains("-m venv"))) {
            assert!(line.contains("as_build_user "), "{line}");
        }
        assert!(!logical.lines().any(|line| line.trim_start().starts_with("python3 ")), "root runs no script of the tree");
        // node_modules is the Vite user's, handed over without following links.
        assert!(runtime.contains("rm -f \"$node_modules\"") && runtime.contains("chown -R -h \"$frontend_user:$frontend_user\" \"$node_modules\""));
        let build = script.split("\nbuild_dev_backend() {\n").nth(1).expect("build_dev_backend");
        let build = &build[..build.find("\nCONTAINER\n").unwrap()];
        assert!(build.contains(switch), "{build}");
        assert!(build.contains("cargo build --release --bins --locked"));
        assert!(build.contains("CARGO_HOME=\"$build_home/cargo\" CARGO_TARGET_DIR=\"$target\""));
        assert!(!build.contains("cargo build --release --bins\n"), "a build that does not stop at a Cargo.lock that is out of date");
    }

    /// Ollama runs in the rag-ai units' sandbox, with its models bound back
    /// over the hidden data directory (security-review-2026-10-07.md SC-25).
    #[test]
    fn ollama_runs_in_the_ai_units_sandbox() {
        let script = repo_file("../../async-setup.sh");
        assert!(script.contains(
            "cat >/etc/systemd/system/ollama.service.d/sandbox.conf <<EOF\n[Service]\n$(ai_unit_sandbox_lines /usr/share/ollama \"$OLLAMA_MODELS\" \"\" keep-pids)\nEOF\n"
        ));
        let install = script.split("\ninstall_ollama() {\n").nth(1).expect("install_ollama");
        let install = &install[..install.find("\n}\n").unwrap()];
        assert!(install.find("sandbox.conf").unwrap() < install.find("systemctl restart ollama").unwrap());
        // What lies outside the data directory is its drop-in too (SD-54).
        assert!(install.find("  apply_storage_hide ollama\n").unwrap() < install.find("systemctl restart ollama").unwrap());
    }

    /// Ollama asks for no key: the gateway passes inference and pull only,
    /// and on the node only the users that talk to it may connect
    /// (security-review-2026-10-07.md SC-24).
    #[test]
    fn ollama_is_reached_for_inference_by_its_own_clients_only() {
        let script = repo_file("../../async-setup.sh");
        let gateway = script.split("\nai_gateway_caddy_block() {\n").nth(1).expect("the gateway");
        let gateway = &gateway[..gateway.find("\n# --- AI gateway").unwrap()];
        let allowed = gateway.split("@not_served not path ").nth(1).expect("the allowed paths");
        let allowed: Vec<&str> = allowed[..allowed.find('\n').unwrap()].split(' ').collect();
        for path in ["/api/chat", "/api/pull", "/api/show", "/api/version", "/v1/chat/completions"] {
            assert!(allowed.contains(&path), "{path}");
        }
        for path in ["/api/create", "/api/copy", "/api/delete", "/api/push"] {
            assert!(!allowed.iter().any(|allowed| allowed.starts_with(path) || path.starts_with(allowed.trim_end_matches('*'))), "{path}");
        }
        assert!(allowed.iter().all(|path| !path.starts_with("/api/blobs")));
        let guard = script.split("\nwrite_loopback_guard() {\n").nth(1).expect("the guard");
        assert!(guard.contains("tcp dport ${port} fib daddr type local meta skuid != { ${uids} } reject with tcp reset"));
        assert!(guard.contains("uids=\"$(guard_uid_list \"$RAG_INDEX_USER\" caddy ollama)\""));
        let services = script.split("\nwrite_systemd_services() {\n").nth(1).unwrap();
        assert!(services.contains("\n  write_loopback_guard require\n  start_loopback_guard\n"));
    }

    /// The guard's tables are read by nft on the host's kernel, which may be
    /// older than the one `destroy table` needs (6.3), and a file that is
    /// refused loads nothing. The setup loads the tables in three statements,
    /// looks at them afterwards and stops if they are not there, and the
    /// services need the unit that loads them (security-review-2026-10-10.md
    /// SD-92).
    #[test]
    fn the_loopback_guard_loads_on_old_kernels_and_is_checked_after() {
        let script = repo_file("../../async-setup.sh");
        assert!(
            script.lines().all(|line| !line.trim_start().starts_with("destroy ")),
            "an nft statement that an older kernel refuses"
        );
        let table = script.split("\nguard_service_table() {").nth(1).expect("the service table");
        assert!(table.contains("add table inet ${table}\ndelete table inet ${table}\ntable inet ${table} {"));
        let guard = script.split("\nwrite_loopback_guard() {\n").nth(1).expect("the guard");
        let guard = &guard[..guard.find("\nstart_loopback_guard() {\n").expect("the loader")];
        assert!(guard.contains("add table inet rag_loopback_guard\ndelete table inet rag_loopback_guard\ntable inet rag_loopback_guard {"));
        assert!(guard.contains("ExecStop=-/usr/sbin/nft delete table inet rag_loopback_guard"));
        // Ollama and Caddy do not start without it, and not before it.
        assert!(guard.contains("ollama.service.d/guard.conf") && guard.contains("caddy.service.d/loopback-guard.conf"));
        assert!(guard.matches("Requires=rag-loopback-guard.service\nAfter=rag-loopback-guard.service").count() >= 2);
        let loader = script.split("\nstart_loopback_guard() {\n").nth(1).expect("the loader");
        let loader = &loader[..loader.find("\n}\n").unwrap()];
        assert!(loader.contains("systemctl reload-or-restart rag-loopback-guard ||\n    die "));
        assert!(loader.contains("guard_table_has rag_loopback_guard 'reject with tcp reset' ||\n    die "));
        assert!(loader.contains("guard_table_has \"$table\" 'socket cgroupv2' ||\n      die "));
        // Not `nft list ... | grep -q`: under pipefail grep leaves at the first
        // match, nft dies of SIGPIPE and the table looks empty (seen on dev).
        let has = script.split("\nguard_table_has() {").nth(1).expect("the check");
        let has = &has[..has.find("\n}\n").unwrap()];
        assert!(has.contains("listing=\"$(nft list table inet \"$1\" 2>/dev/null)\" || return 1"), "{has}");
        assert!(!has.contains("| grep"), "{has}");
        // On a first setup Ollama is started by install_ollama, ahead of
        // write_systemd_services: the guard goes in before that start.
        let install = script.split("\ninstall_ollama() {\n").nth(1).expect("install_ollama");
        let install = &install[..install.find("\n}\n").unwrap()];
        let guarded = install.find("  write_loopback_guard\n  start_loopback_guard\n").expect("the guard in install_ollama");
        assert!(guarded < install.find("systemctl restart ollama").unwrap());
        // ... and Caddy's ports open only after it has been written.
        let workers = script.split("\nworkers_container() {\n").nth(1).unwrap();
        assert!(
            workers.find("write_loopback_guard_early").unwrap() < workers.find("run_timed_step \"Writing Caddy configuration\"").unwrap()
        );
    }

    /// What each guarded service lets through (security-review-2026-10-10.md
    /// SD-91, SD-17, SD-47, SD-90, SD-89): the cgroup of the service is named
    /// for every port of its sockets, the Whisper service's own port is left
    /// out of whisper-server's rule, and the services start with their table
    /// loaded.
    #[test]
    fn the_loopback_guard_covers_every_port_of_the_services_it_guards() {
        let script = repo_file("../../async-setup.sh");
        let rules = script.split("\nguard_cgroup_rules() {").nth(1).expect("the cgroup rules");
        let rules = &rules[..rules.find("\n}\n").unwrap()];
        assert!(rules.contains("socket cgroupv2 level %s \"%s\" reject with tcp reset"));
        assert!(rules.contains("tcp flags & (syn | ack) == syn meta mark & %s != 0"));
        let tables = script.split("\nguard_service_table() {").nth(1).unwrap();
        assert!(tables.contains("tcp flags & (syn | ack) == syn meta skuid != { ${uids} } meta mark set meta mark | ${mark}"));
        let guard = script.split("\nwrite_loopback_guard() {\n").nth(1).unwrap();
        // Ollama: root, the index worker, Caddy, Ollama; every port of its cgroup.
        assert!(guard.contains("rag_guard_ollama \"$LOOPBACK_GUARD_MARK_OLLAMA\" system.slice/ollama.service \"$uids\""));
        assert!(guard.contains("ExecStartPre=+/usr/sbin/nft -f ${dir}/ollama.nft"));
        // whisper-server: rag-ai and root, the service's own port excepted.
        assert!(guard.contains("system.slice/rag-whisper.service \\\n      \"$(guard_uid_list \"$RAG_AI_USER\")\" \"$WHISPER_SERVICE_PORT\""));
        assert!(script.contains("ExecStartPre=+/usr/sbin/nft -f ${LOOPBACK_GUARD_DIR}/whisper.nft"));
        assert!(script.contains("Environment=WHISPER_SERVICE_PORT=${WHISPER_SERVICE_PORT}\n"));
        // The gateway's port: not from rag-ai. Authentik: root and Caddy.
        assert!(guard.contains("tcp dport ${AI_GATEWAY_PORT} fib daddr type local meta skuid ${ai_uid} reject with tcp reset"));
        assert!(guard.contains("tcp dport { 9000, 9443 } meta skuid != { $(guard_uid_list caddy) } reject with tcp reset"));
        assert!(guard.contains("ip daddr { 127.0.0.0/8${subnet:+, $subnet} }"));
        // Caddy's ports for the proxy devices: root only.
        assert!(guard.contains("tcp dport { $(guard_caddy_proxy_ports) } meta skuid != 0 reject with tcp reset"));
    }

    /// Caddy listens on every address of the container. Where the app can run
    /// without a sign-in, the app's ports take connections from the loopback
    /// (the LXD proxy devices) and the Docker bridges (Collabora's call back to
    /// the app) only, not from eth0 on the LXD bridge (security-review-2026-10-10.md
    /// SD-40). Caddy is not bound to 127.0.0.1: that would shut the Docker
    /// bridges out too.
    #[test]
    fn the_apps_ports_do_not_take_connections_from_the_lxd_bridge_where_no_auth_can_be() {
        let script = repo_file("../../async-setup.sh");
        let chain = script.split("\nguard_app_input_chain() {\n").nth(1).expect("the input chain");
        let chain = &chain[..chain.find("\n}\n").unwrap()];
        assert!(chain.contains("[[ \"${RAG_NO_AUTH_ALLOWED:-false}\" == \"true\" && \"${RAG_NODE_ROLE:-full}\" != \"ai\" ]] || return 0"));
        assert!(chain.contains("tcp dport { ${APP_SERVICE_PORT}, ${CADDY_PROXY_PORT_APP} } iifname != { \"lo\", \"docker0\", \"br-*\" } reject with tcp reset"));
        assert!(chain.contains("hook input"));
        // The chain is in the static table, which the guard unit loads.
        let guard = script.split("\nwrite_loopback_guard() {\n").nth(1).unwrap();
        let guard = &guard[..guard.find("\nstart_loopback_guard() {\n").unwrap()];
        assert!(guard.contains("${rules}  }\n$(guard_app_input_chain)\n}\n${office_table}\nEOF\n"));
        // What decides it: a loopback bind or the operator's ALLOW_NO_AUTH_REMOTE,
        // passed into the container.
        assert!(script.contains("\"${ALLOW_NO_AUTH_REMOTE,,}\" == \"true\" ]]; then\n    RAG_NO_AUTH_ALLOWED=true"));
        assert!(script.contains("printf 'RAG_NO_AUTH_ALLOWED=%q\\n' \"${RAG_NO_AUTH_ALLOWED:-false}\""));
        // No site of Caddy's is bound to a single address.
        let sites = script.lines().filter(|line| line.contains("http://:${")).count();
        assert!(sites >= 3);
        assert!(script.lines().filter(|line| line.contains("http://:${")).all(|line| !line.contains("127.0.0.1")));
    }

    /// With no sign-in the administrator is whoever reaches the backend, and
    /// the backend lets in only Caddy's key (api/util.rs ThroughProxy). The
    /// connection is turned away as well for the uids that have no business
    /// there (security-review-2026-10-12.md SE-14): the backend's port for all
    /// but root, Caddy and the two workers, Caddy's app port for all but root.
    /// Only where no-auth can be, and not on an AI node (no app, no backend).
    #[test]
    fn the_backends_and_the_apps_ports_turn_away_other_uids_where_no_auth_can_be() {
        let script = repo_file("../../async-setup.sh");
        let rules = script.split("\nguard_app_output_rules() {\n").nth(1).expect("the output rules");
        let rules = &rules[..rules.find("\n}\n").unwrap()];
        assert!(rules.contains("[[ \"${RAG_NO_AUTH_ALLOWED:-false}\" == \"true\" && \"${RAG_NODE_ROLE:-full}\" != \"ai\" ]] || return 0"));
        assert!(rules.contains("tcp dport %s fib daddr type local meta skuid != { %s } reject with tcp reset"));
        assert!(rules.contains("\"$FS_API_PORT\" \"$(guard_uid_list caddy \"$RAG_INDEX_USER\" \"$RAG_AI_USER\")\""));
        assert!(rules.contains("tcp dport %s fib daddr type local meta skuid != 0 reject with tcp reset\\n' \"$APP_SERVICE_PORT\""));
        // Nothing of the services that a crafted file may have taken over:
        for user in ["ollama", "RAG_MCP_USER", "RAG_FRONTEND_DEV_USER", "RAG_DEV_BUILD_USER"] {
            assert!(!rules.contains(user), "{user} may connect");
        }
        // In the static table the unit loads.
        let guard = script.split("\nwrite_loopback_guard() {\n").nth(1).unwrap();
        let guard = &guard[..guard.find("\nstart_loopback_guard() {\n").unwrap()];
        assert!(guard.contains("app_rules=\"$(guard_app_output_rules)\""));
        assert!(guard.find("app_rules=\"$(guard_app_output_rules)\"").unwrap() < guard.find("cat >\"$dir/static.nft\"").unwrap());
    }

    /// The setup's authentication switch is the operator's even when they wrote
    /// nothing (never listed in FS_ENV_DEFAULTED), and the settings screen may
    /// turn authentication off only where the setup says no-auth can be
    /// (FS_NO_AUTH_ALLOWED), the same condition as the guard above
    /// (security-review-fixes-2026-10-10.md SD-49).
    #[test]
    fn the_settings_screen_cannot_turn_authentication_off_past_the_setups_checks() {
        let script = repo_file("../../async-setup.sh");
        assert!(script.contains("[[ \"$defaulted_name\" == FS_AUTH_ENABLED ]] && continue\n"));
        assert!(script.contains("env_line FS_NO_AUTH_ALLOWED \"${RAG_NO_AUTH_ALLOWED:-false}\"\n"));
        assert!(script.contains("\nFS_NO_AUTH_ALLOWED|x|!code|"));
        let allowed = script.split("  # 無認証に「なれる」構成か").nth(1).expect("the derivation");
        let allowed = &allowed[..allowed.find("\n  fi\n").unwrap()];
        assert!(allowed.contains("localhost|127(") && allowed.contains("ALLOW_NO_AUTH_REMOTE,,}\" == \"true\""), "{allowed}");
    }

    /// An LXD proxy device sends its PROXY header to a port of Caddy's own that
    /// only root reaches, not to the public one, where 127.0.0.1 is any local
    /// user (security-review-2026-10-10.md SD-89). The numbers are in the
    /// script twice (host and container) and must agree.
    #[test]
    fn the_proxy_devices_connect_to_caddy_ports_that_only_root_reaches() {
        let script = repo_file("../../async-setup.sh");
        let numbers: Vec<(String, String)> = script
            .lines()
            .filter_map(|line| line.strip_prefix("CADDY_PROXY_PORT_"))
            .filter_map(|rest| rest.split_once('='))
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        assert_eq!(numbers.len(), 6, "three in the host part and three in the container's: {numbers:?}");
        for (name, value) in &numbers {
            assert_eq!(numbers.iter().filter(|(other, _)| other == name).map(|(_, v)| v.as_str()).collect::<Vec<_>>(), vec![value; 2], "{name}");
        }
        let options = script.split("\ncaddy_global_options() {\n").nth(1).expect("the global options");
        let options = &options[..options.find("\n}\n").unwrap()];
        assert!(options.contains("servers :%s {"), "the wrapper is per port, not global");
        assert!(options.contains("allow 127.0.0.1/32"));
        assert!(!options.contains("    servers {"), "a wrapper on every server would read a header on the public ports");
        for site in [
            "http://:${APP_SERVICE_PORT}, http://:${CADDY_PROXY_PORT_APP} {",
            "http://:${AUTHENTIK_SERVICE_PORT}, http://:${CADDY_PROXY_PORT_AUTH} {",
            "http://:${AI_GATEWAY_PORT}, http://:${CADDY_PROXY_PORT_AI} {",
        ] {
            assert_eq!(script.matches(site).count(), 1, "{site}");
        }
        let devices = script.split("\nconfigure_lxd_proxies() {\n").nth(1).expect("the devices");
        let devices = &devices[..devices.find("\n}\n").unwrap()];
        for connect in ["\"$app_connect\"", "\"$auth_connect\"", "\"$ai_connect\""] {
            assert!(devices.contains(connect), "{connect}");
        }
        assert!(devices.contains("app_connect=\"$CADDY_PROXY_PORT_APP\""));
        // Whether the Caddyfile has them: a port-specific servers block.
        assert!(script.contains("grep -Eqs '^    servers :[0-9]+ \\{' /etc/caddy/Caddyfile"));
    }

    /// The handles the setup writes for the three paths that go to Collabora
    /// (`/browser`, `/hosting`, `/cool`), made by the script's own function from
    /// its own tables.
    fn collabora_handles() -> String {
        let script = repo_file("../../async-setup.sh");
        let block = |start: &str| -> String {
            let from = script.find(start).unwrap_or_else(|| panic!("{start}"));
            let to = from + script[from..].find("\n)\n").expect("the end of the table") + 3;
            script[from..to].to_string()
        };
        let function = {
            let from = script.find("\ncaddy_proxy_handle() {\n").expect("caddy_proxy_handle");
            let to = from + script[from + 1..].find("\n}\n").expect("its end") + 4;
            script[from..to].to_string()
        };
        let program = format!(
            "set -u\n{}\n{}\n{}\n{function}\nFS_API_PORT=1; app_scheme=http; app_hostport=app.test\nstrip_client_auth_headers='            header_up -X-Internal-Token'\n\
             for route in \"${{CADDY_PROXY_ROUTES[@]}}\"; do\n  case \"$route\" in /browser*|/hosting*|/cool*) caddy_proxy_handle $route; echo ;; esac\ndone\n",
            block("\nCADDY_PROXY_ROUTES=(\n"),
            block("\nCADDY_COLLABORA_ALLOWED=(\n"),
            block("\nCADDY_COLLABORA_DENIED=(\n"),
        );
        let output = std::process::Command::new("bash").arg("-c").arg(program).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    }

    /// Collabora is reached through an allow list, not a deny list
    /// (security-review-fixes-2026-10-12.md SE-51, SE-52): the public site proxies
    /// to coolwsd only what the app uses, and every other `/browser`,
    /// `/hosting` and `/cool` request is a 403. coolwsd takes the REST that
    /// converts, thumbnails and extracts an uploaded file from any private
    /// address, which is where the Docker gateway Caddy comes from. The
    /// matching is on the decoded, uncleaned path: Caddy's own `path` matcher
    /// cleans it, and coolwsd gets the raw one.
    #[test]
    fn collabora_is_proxied_to_the_allow_list_only() {
        let script = repo_file("../../async-setup.sh");
        assert!(!script.contains("CADDY_BLOCKED_PATHS"), "the deny list is gone");
        let handles = collabora_handles();
        for family in ["browser", "hosting", "cool"] {
            let handle = handles.split(&format!("    handle /{family}* {{\n")).nth(1).unwrap_or_else(|| panic!("handle /{family}*"));
            let handle = &handle[..handle.find("\n    }\n").unwrap()];
            // What is taken out of the allowed first, and 403 for the rest.
            assert!(handle.contains(&format!("@{family}_denied vars_regexp {{http.request.uri.path}} ")), "{handle}");
            assert!(handle.contains(&format!("respond @{family}_denied 403\n")), "{handle}");
            assert!(handle.trim_end().ends_with("respond 403\n        }"), "{handle}");
            // Every proxy line has a matcher; none is a bare reverse_proxy.
            for line in handle.lines().filter(|line| line.contains("reverse_proxy")) {
                assert!(line.trim_start().starts_with(&format!("reverse_proxy @{family}_")), "{line}");
            }
            // The path is the raw one, never the cleaned `path` matcher.
            assert!(!handle.contains("path /") && !handle.contains(" path "), "{handle}");
        }
        // The allow table has one row per entrance and each is anchored.
        let table = script.split("\nCADDY_COLLABORA_ALLOWED=(\n").nth(1).unwrap();
        let table = &table[..table.find("\n)\n").unwrap()];
        for row in table.lines().filter(|row| row.trim_start().starts_with('\'')) {
            let row = row.trim().trim_matches('\'');
            let (methods, regex) = row.split_once(' ').unwrap();
            assert!(regex.starts_with('^') && regex.ends_with('$'), "unanchored: {row}");
            assert!(!regex.contains('{') && !regex.contains('}'), "Caddy reads braces as placeholders: {row}");
            assert!(methods.split(',').all(|m| matches!(m, "GET" | "HEAD" | "POST")), "{row}");
        }
    }

    /// The same, through a real Caddy (2.6 or later) in front of a stub that
    /// answers with an X-Stub header: what the app's Collabora client asks for reaches the
    /// stub, and the entrances coolwsd has for uploaded files and for
    /// administration do not, with every spelling of the path that Caddy's
    /// cleaning and decoding make a difference in (SE-51, SE-52). The requests
    /// for the allowed ones are what the client sent in a real session with
    /// the dev coolwsd (a spreadsheet opened read-only, then an export and an
    /// image insert). Skipped where there is no caddy.
    #[test]
    fn a_real_caddy_passes_what_the_collabora_client_asks_for_and_nothing_else() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};
        if std::process::Command::new("caddy").arg("version").output().map(|o| !o.status.success()).unwrap_or(true) {
            eprintln!("no caddy on the PATH: skipped");
            return;
        }
        let free_port = || TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let (stub_port, site_port) = (free_port(), free_port());
        let stub = TcpListener::bind(("127.0.0.1", stub_port)).unwrap();
        std::thread::spawn(move || {
            for stream in stub.incoming().flatten() {
                std::thread::spawn(move || {
                    let mut stream = stream;
                    let mut seen = Vec::new();
                    let mut chunk = [0u8; 1024];
                    while !seen.windows(4).any(|w| w == b"\r\n\r\n") {
                        match stream.read(&mut chunk) {
                            Ok(0) | Err(_) => return,
                            Ok(n) => seen.extend_from_slice(&chunk[..n]),
                        }
                    }
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nX-Stub: upstream\r\nContent-Length: 8\r\nConnection: close\r\n\r\nUPSTREAM");
                });
            }
        });
        let handles = collabora_handles().replace("127.0.0.1:9980", &format!("127.0.0.1:{stub_port}"));
        let caddyfile = format!(
            "{{\n    admin off\n    auto_https off\n}}\nhttp://127.0.0.1:{site_port} {{\n{handles}    handle {{\n        respond \"APP\" 200\n    }}\n}}\n"
        );
        let dir = std::env::temp_dir().join(format!("rag-caddy-se51-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Caddyfile"), caddyfile).unwrap();
        struct Caddy(std::process::Child, std::path::PathBuf);
        impl Drop for Caddy {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
                let _ = std::fs::remove_dir_all(&self.1);
            }
        }
        let child = std::process::Command::new("caddy")
            .args(["run", "--config", "Caddyfile", "--adapter", "caddyfile"])
            .current_dir(&dir)
            .env("HOME", &dir)
            .env("XDG_DATA_HOME", &dir)
            .env("XDG_CONFIG_HOME", &dir)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let _caddy = Caddy(child, dir);
        let ready = (0..100).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(100));
            TcpStream::connect(("127.0.0.1", site_port)).is_ok()
        });
        assert!(ready, "caddy did not start");
        // (status, whether the stub answered)
        let ask = |method: &str, path: &str| -> (u16, bool) {
            let mut stream = TcpStream::connect(("127.0.0.1", site_port)).unwrap();
            stream.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
            write!(stream, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").unwrap();
            let mut answer = String::new();
            let _ = stream.read_to_string(&mut answer);
            let status = answer.split_whitespace().nth(1).and_then(|code| code.parse().ok()).unwrap_or(0);
            (status, answer.to_ascii_lowercase().contains("x-stub: upstream"))
        };
        let wopi = "http%3A%2F%2Fhost.docker.internal%3A28080%2Fapi%2Fwopi%2Ffiles%2F9b4ec08b-f764-46e4-b69c-16f8d6a3046f";
        // What the client asked for.
        let allowed: Vec<(&str, String)> = vec![
            ("GET", format!("/cool/ws?WOPISrc={wopi}&access_token=t&access_token_ttl=0&no_auth_header=&compat=")),
            ("GET", format!("/cool/clipboard?WOPISrc={wopi}&ServerId=A19F55B9&ViewId=0&Tag=1")),
            ("POST", format!("/cool/clipboard?WOPISrc={wopi}")),
            ("POST", format!("/cool/{wopi}/insertfile?WOPISrc={wopi}&compat=/ws")),
            ("GET", format!("/cool/{wopi}/download/T65Q5lmKyF3sgxDS1H4fMnbxOb4ASO3FQWGGHvUhLE8eBWzjKc23Ar61d4RoppoL?WOPISrc={wopi}&compat=/ws")),
            ("GET", "/hosting/discovery".into()),
            ("HEAD", "/hosting/discovery".into()),
            ("GET", "/browser/825c9caa93/bundle.js".into()),
            ("GET", "/browser/825c9caa93/images/dark/lc_shareas.svg".into()),
            ("GET", "/browser/825c9caa93/l10n/uno/ja.json".into()),
            ("GET", "/browser/825c9caa93/src/app/TaskWorker.js".into()),
        ];
        for (method, path) in &allowed {
            let (status, reached) = ask(method, path);
            assert!(reached && status == 200, "{method} {path} did not reach coolwsd: {status}");
        }
        // What coolwsd has and the app does not use, and the spellings that
        // are another entrance to coolwsd than the one Caddy sees.
        let wopi_path = format!("/cool/{wopi}");
        let denied: Vec<(&str, String)> = vec![
            ("POST", "/cool/get-thumbnail".into()),
            ("POST", "/cool/get-thumbnail/png".into()),
            ("POST", "/cool/convert-to/pdf".into()),
            ("POST", "/cool/extract-link-targets".into()),
            ("POST", "/cool/extract-document-structure".into()),
            ("POST", "/cool/transform-document-structure".into()),
            ("POST", "/cool/render-search-result".into()),
            ("GET", "/cool/adminws".into()),
            ("GET", "/cool/getMetrics".into()),
            ("GET", "/cool/status".into()),
            ("GET", "/cool/relateddocument".into()),
            ("GET", "/cool/signature".into()),
            ("GET", "/hosting/capabilities".into()),
            ("GET", "/hosting".into()),
            ("POST", "/hosting/discovery".into()),
            ("POST", "/cool/ws".into()),
            ("GET", "/cool".into()),
            ("GET", "/cool/".into()),
            ("GET", format!("{wopi_path}/ws")),
            ("GET", format!("{wopi_path}/insertfile")),
            ("POST", "/browser/825c9caa93/bundle.js".into()),
            ("GET", "/browser/dist/bundle.js".into()),
            ("GET", "/browser/dist/admin/admin.html".into()),
            ("GET", "/browser/825c9caa93/admin/admin.html".into()),
            ("GET", "/browser/825c9caa93/admin-bundle.js".into()),
            ("GET", "/browser/825c9caa93/ADMIN/admin.html".into()),
            ("GET", "/browser/825c9caa93/adminIntegratorSettings.html".into()),
            ("GET", "/browser/825c9caa93/".into()),
            // Dot segments, encoded or not: Caddy cleans them away, coolwsd does not.
            ("POST", "/cool/convert-to/../ws".into()),
            ("POST", "/cool/convert-to/%2e%2e/clipboard".into()),
            ("POST", "/cool/convert-to%2f..%2fclipboard".into()),
            ("POST", "/cool/convert-to/./../clipboard".into()),
            ("GET", "/cool/ws/../convert-to".into()),
            ("GET", "/browser/825c9caa93/../../cool/getMetrics".into()),
            ("GET", "/browser/825c9caa93/%2e%2e/%2e%2e/cool/getMetrics".into()),
            ("GET", "/browser/825c9caa93/..%2f..%2fcool/getMetrics".into()),
            ("GET", "/browser/825c9caa93/%252e%252e/x".into()),
            ("GET", "/browser/825c9caa93/./bundle.js".into()),
            ("GET", "/browser/825c9caa93//bundle.js".into()),
            ("POST", format!("{wopi_path}/../../convert-to")),
            ("POST", "/cool/http%3A%2F%2Fhost%2Fapi%2Fwopi%2Ffiles%2Fa%2F..%2F..%2F..%2Fconvert-to/insertfile".into()),
            // Doubled slashes, a trailing one, other cases and path parameters.
            ("POST", "/cool//convert-to".into()),
            ("POST", "/cool/clipboard/".into()),
            ("GET", "/cool/ws/".into()),
            ("GET", "/cool/ws;x=y".into()),
            ("GET", "/cool/WS".into()),
            ("GET", "/Cool/Ws".into()),
            ("GET", "/cool/ws%2f".into()),
        ];
        for (method, path) in &denied {
            let (status, reached) = ask(method, path);
            assert!(!reached && status == 403, "{method} {path} was not turned away: {status} (reached coolwsd: {reached})");
        }
        // Not Collabora's: the rest of the site is untouched.
        assert_eq!(ask("GET", "/"), (200, false));
    }

    /// coolwsd is also closed on its own side (security-review-2026-10-12.md
    /// SE-52): its REST that converts, thumbnails and extracts an uploaded file
    /// (`convert-to`, `get-thumbnail`) is filtered only by the client address,
    /// and what Caddy and Docker deliver comes from the bridge gateway, a
    /// private address the image's default `net.post_allow` (192.168/16,
    /// 172.16/12, 10/8 and loopback) lets in. The app never calls that REST,
    /// so the compose narrows every entry the image has to loopback. The
    /// override is by index (`host[N]`), so it names more than the 5 entries
    /// of the pinned image: an entry a newer image adds stays closed too.
    /// With the default list, `POST /cool/convert-to/pdf` from the gateway
    /// answered 200 with the PDF; with this one, 403, while the WebSocket, the
    /// export and the image insert of a spreadsheet opened through the same
    /// gateway are untouched (checked against the dev coolwsd).
    #[test]
    fn collabora_post_allow_is_loopback_only() {
        let script = repo_file("../../async-setup.sh");
        let function = {
            let from = script.find("\ncollabora_extra_params() {\n").expect("collabora_extra_params");
            let to = from + script[from + 1..].find("\n}\n").expect("its end") + 4;
            script[from..to].to_string()
        };
        let output = std::process::Command::new("bash")
            .arg("-c")
            .arg(format!("set -u\n{function}\ncollabora_extra_params\n"))
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let params = String::from_utf8(output.stdout).unwrap();
        // The two it always had.
        assert!(params.contains("--o:ssl.enable=false"), "{params}");
        assert!(params.contains("--o:ssl.termination=true"), "{params}");
        let mut indexes = Vec::new();
        for word in params.split_whitespace().filter(|w| w.starts_with("--o:net.post_allow.host[")) {
            let (key, value) = word.split_once('=').expect(word);
            let index: usize = key.trim_start_matches("--o:net.post_allow.host[").trim_end_matches(']').parse().expect(word);
            // Loopback and nothing else: no private range, no wildcard.
            assert!(value == "127.0.0.1/32" || value == "::1/128", "{word}");
            indexes.push(index);
        }
        indexes.sort_unstable();
        assert_eq!(indexes, (0..indexes.len()).collect::<Vec<_>>(), "no index skipped: {params}");
        assert!(indexes.len() >= 8, "the pinned image has 5 entries; room for more: {params}");
        // And it is what the collabora service is given.
        let compose = script.split("\n  collabora:\n").nth(1).expect("the collabora service");
        let compose = &compose[..compose.find("\n  authentik-postgresql:").unwrap()];
        assert!(compose.contains("extra_params: \"$(collabora_extra_params)\""), "{compose}");
        assert!(!compose.contains("--o:ssl.enable=false"), "the flags live in one place");
    }

    /// The text of one function of async-setup.sh.
    fn setup_function_text(name: &str) -> String {
        let script = repo_file("../../async-setup.sh");
        let from = script.find(&format!("\n{name}() {{\n")).unwrap_or_else(|| panic!("{name} is not in async-setup.sh"));
        // The first `}` in column 0 that is not the end of a heredoc's text
        // (`}` and then `EOF`, as in an nft table).
        let mut at = from + 1;
        let to = loop {
            at += script[at..].find("\n}\n").expect("its end") + 3;
            if !script[at..].starts_with("EOF\n") {
                break at;
            }
        };
        script[from..to].to_string()
    }

    /// Runs functions of async-setup.sh in bash after `prelude` (stubs, variables)
    /// and gives (succeeded, stdout, stderr) of `call`.
    fn run_setup_functions(names: &[&str], prelude: &str, call: &str) -> (bool, String, String) {
        let functions: String = names.iter().map(|name| setup_function_text(name)).collect();
        let output = std::process::Command::new("bash")
            .arg("-c")
            .arg(format!("set -u\n{prelude}\n{functions}\n{call}\n"))
            .output()
            .unwrap();
        (
            output.status.success(),
            String::from_utf8(output.stdout).unwrap(),
            String::from_utf8(output.stderr).unwrap(),
        )
    }

    /// Runs one function of async-setup.sh in bash and gives its output.
    fn run_setup_function(name: &str, args: &[&str]) -> String {
        let function = setup_function_text(name);
        let output = std::process::Command::new("bash")
            .arg("-c")
            .arg(format!("set -u\n{function}\n{name} \"$@\"\n"))
            .arg("bash")
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    }

    /// What a document can make the Office engine fetch is closed too
    /// (security-review-2026-10-12.md SE-53). coolwsd's `net.lok_allow` is the
    /// list of hosts a file's own content (a linked image, an external cell
    /// reference, WEBSERVICE) may be fetched from, and the image's default is
    /// the three private ranges, loopback and localhost: from the container,
    /// that is the Docker bridge's gateway, the LXD container's other
    /// addresses and the LAN. `post_allow` hosts (`allow="true"`) and the WOPI
    /// host are added to it by coolwsd, so all of the lists are written: the
    /// WOPI host stays (it is the app's own address), nothing else does.
    /// The key without an index is another key than `host[0]`: it is the
    /// first entry, which the default `post_allow` has as 192.168.0.0/16, so
    /// it is written too (with the indexed ones only, a Docker bridge in
    /// 192.168.x let the REST through).
    #[test]
    fn collabora_external_data_is_closed() {
        let params = run_setup_function("collabora_extra_params", &[]);
        let mut lok = Vec::new();
        let mut post_allow = Vec::new();
        for word in params.split_whitespace() {
            let (key, value) = word.split_once('=').expect(word);
            if let Some(index) = key.strip_prefix("--o:net.lok_allow.host") {
                // Matches nothing: not a range, not a name.
                assert_eq!(value, "a^", "{word}");
                lok.push(index.to_string());
            } else if let Some(index) = key.strip_prefix("--o:net.post_allow.host") {
                assert!(value == "127.0.0.1/32" || value == "::1/128", "{word}");
                post_allow.push(index.to_string());
            }
        }
        let mut expected: Vec<String> = vec![String::new()];
        expected.extend((0..8).map(|i| format!("[{i}]")));
        lok.sort();
        post_allow.sort();
        expected.sort();
        assert_eq!(lok, expected, "lok_allow: the key without an index and 0..8: {params}");
        assert_eq!(post_allow, expected, "post_allow: the key without an index and 0..8: {params}");
        // REST keeps its source filter; the hosts stop counting as data sources.
        assert!(params.split_whitespace().any(|w| w == "--o:net.post_allow[@allow]=false"), "{params}");
    }

    /// The network Collabora is on lets a new connection out to the app's port
    /// only (security-review-2026-10-12.md SE-53): the engine that parses
    /// documents could otherwise reach, through Docker's NAT, the LXD
    /// container's other listeners, the LXD bridge and the LAN. The compose
    /// uses a network the setup makes (as for Authentik's), so that its bridge
    /// is known; the rules are in the loopback guard's file, for the bridge.
    #[test]
    fn the_office_network_only_reaches_the_app_port() {
        let script = repo_file("../../async-setup.sh");
        let compose = script.split("docker-compose.yml <<EOF\n").nth(1).expect("the compose file");
        let compose = &compose[..compose.find("\nEOF\n").unwrap()];
        assert!(compose.contains("  office:\n    external: true\n    name: ragstack_office\n"), "{compose}");
        assert!(script.contains("docker network create --label rag-system.network=office"));
        // The table: what comes in from the bridge, and what is forwarded.
        let table = run_setup_function("guard_office_table", &["rag-office", "28080", "10.172.186.5,10.172.186.6"]);
        for line in [
            "add table inet rag_office_guard\n",
            "delete table inet rag_office_guard\n",
            "    iifname \"rag-office\" ct state new tcp dport 28080 fib daddr type local accept\n    iifname \"rag-office\" ct state new reject\n",
            "    iifname \"rag-office\" ct state new ip daddr { 10.172.186.5, 10.172.186.6 } tcp dport 28080 accept\n    iifname \"rag-office\" ct state new reject\n",
        ] {
            assert!(table.contains(line), "{line}\n{table}");
        }
        assert!(table.contains("hook input") && table.contains("hook forward"), "{table}");
        // No address for the app (it is this container's, reached by the gateway): nothing is forwarded.
        let local = run_setup_function("guard_office_table", &["rag-office", "28080"]);
        assert!(!local.contains("ip daddr"), "{local}");
        assert_eq!(local.matches("reject").count(), 2, "{local}");
        // The guard's file carries it, and stopping the guard removes it.
        let guard = script.split("\nwrite_loopback_guard() {\n").nth(1).expect("write_loopback_guard");
        // Up to the next function (the nft tables in it have `}` in column 0).
        let guard = &guard[..guard.find("\nwrite_loopback_guard_early() {").unwrap()];
        assert!(guard.contains("office_table=\"$(guard_office_table_for_setup \"${1:-}\")\""), "{guard}");
        assert!(guard.contains("\n${office_table}\n"), "{guard}");
        assert!(guard.contains("ExecStop=-/usr/sbin/nft delete table inet rag_office_guard"), "{guard}");
    }

    /// What the setup takes from FS_WOPI_CALLBACK_URL for the office network:
    /// the port of the table, and the address of a WOPI host that is another
    /// machine. Run with the bridge, the resolver and `die` stood in for.
    #[test]
    fn the_office_table_follows_the_wopi_url() {
        let names = ["wopi_callback_target", "wopi_host_address", "guard_office_table", "guard_office_table_for_setup"];
        let prelude = r#"
            die() { echo "DIE: $*" >&2; exit 1; }
            log() { echo "$*" >&2; }
            office_network_bridge() { printf '%s' "${TEST_BRIDGE-rag-office}"; }
            getent() { [[ "$2" == "wopi.example" ]] && printf '10.0.0.7 STREAM wopi.example\n10.0.0.7 DGRAM\n127.0.1.1 STREAM\n'; return 0; }
        "#;
        let run = |url: &str, bridge: &str, call: &str| {
            run_setup_functions(&names, &format!("{prelude}\nFS_WOPI_CALLBACK_URL='{url}'\nTEST_BRIDGE='{bridge}'"), call)
        };
        // The default: the port of the app, nothing forwarded.
        let (ok, table, _) = run("http://host.docker.internal:28080", "rag-office", "guard_office_table_for_setup");
        assert!(ok && table.contains("tcp dport 28080 fib daddr type local accept") && !table.contains("ip daddr"), "{table}");
        // No port: the scheme's.
        let (ok, table, _) = run("https://host.docker.internal", "rag-office", "guard_office_table_for_setup");
        assert!(ok && table.contains("tcp dport 443 "), "{table}");
        let (ok, table, _) = run("http://host.docker.internal", "rag-office", "guard_office_table_for_setup");
        assert!(ok && table.contains("tcp dport 80 "), "{table}");
        // Another machine, by name: its one address (loopback is not one) is forwarded.
        let (ok, table, _) = run("https://user@wopi.example:8443/x", "rag-office", "guard_office_table_for_setup");
        assert!(ok && table.contains("ip daddr { 10.0.0.7 } tcp dport 8443 accept"), "{table}");
        assert!(!table.contains("127.0.1.1"), "{table}");
        let (ok, address, _) = run("http://wopi.example", "rag-office", "wopi_host_address wopi.example");
        assert_eq!((ok, address.as_str()), (true, "10.0.0.7\n"));
        // A name that does not resolve: a warning, and nothing forwarded.
        let (ok, table, warning) = run("http://nowhere.example:80", "rag-office", "guard_office_table_for_setup");
        assert!(ok && !table.contains("ip daddr") && warning.contains("WARNING"), "{table}{warning}");
        // No network: no table where it is not asked for (the parallel phase).
        let (ok, table, _) = run("http://host.docker.internal:28080", "", "guard_office_table_for_setup");
        assert!(ok && table.is_empty(), "{table}");
        // And a stop where it is (a Docker that could not be asked must not
        // write a static.nft without the table).
        let (ok, table, message) = run("http://host.docker.internal:28080", "", "guard_office_table_for_setup require");
        assert!(!ok && table.is_empty() && message.contains("rag_office_guard"), "{table}{message}");
        // An AI node has no Docker, and is not asked for one.
        let (ok, table, _) = run("http://host.docker.internal:28080", "", "RAG_NODE_ROLE=ai guard_office_table_for_setup require");
        assert!(ok && table.is_empty(), "{table}");
    }

    /// The callers after the compose was written ask for the network; the
    /// compose names the WOPI host's address, so that Collabora does not need
    /// Docker's resolver, which the guard's forward rules would stop.
    #[test]
    fn the_office_network_is_required_where_it_has_been_made() {
        let script = repo_file("../../async-setup.sh");
        let early = setup_function_text("write_loopback_guard_early");
        assert!(early.contains("write_loopback_guard require\n"), "{early}");
        let services = setup_function_text("write_systemd_services");
        assert!(services.contains("write_loopback_guard require\n"), "{services}");
        // install_ollama runs beside the job that makes the network.
        let ollama = setup_function_text("install_ollama");
        assert!(ollama.contains("  write_loopback_guard\n"), "{ollama}");
        let compose = script.split("docker-compose.yml <<EOF\n").nth(1).expect("the compose file");
        assert!(compose.contains("      - \"host.docker.internal:host-gateway\"\n${wopi_extra_host}    environment:"), "{compose}");
        let setup = setup_function_text("write_support_compose");
        assert!(setup.contains("wopi_address=\"$(wopi_host_address \"$wopi_host\")\""), "{setup}");
    }

    /// Samba locks an account after wrong passwords: through the LXD proxy
    /// every try comes from 127.0.0.1, so the count per account is the one
    /// limit there is (security-review-fixes-2026-10-07.md SC-75).
    #[test]
    fn samba_locks_an_account_after_wrong_passwords() {
        let script = repo_file("../../async-setup.sh");
        let samba = script.split("cat >/etc/samba/smb.conf <<EOF\n").nth(1).expect("the Samba setup");
        let samba = &samba[..samba.find("\n}\n").unwrap()];
        for policy in ["\"bad lockout attempt\" -C 10", "\"lockout duration\" -C 30", "\"reset count minutes\" -C 30"] {
            assert!(samba.contains(&format!("pdbedit -P {policy} >/dev/null\n")), "{policy}");
        }
    }

    /// The defaults used to be written out by hand in four places and drifted
    /// (rag-score-threshold-2026-10-13.md). `bootstrap/setup.rs` now reads `AppConfig::default()`;
    /// the settings table in async-setup.sh and the web form's
    /// `defaultUnifiedConfig` cannot, so they are held to it here.
    #[test]
    fn the_setup_table_and_the_web_form_use_the_same_defaults() {
        let rust = rust_defaults();

        // async-setup.sh: `NAME|flags|default|description`, NAME = FIELD or FS_FIELD.
        let script = repo_file("../../async-setup.sh");
        let table: BTreeMap<&str, &str> = script
            .lines()
            .filter_map(|line| {
                let mut columns = line.splitn(4, '|');
                let name = columns.next()?;
                let flags = columns.next()?;
                let default = columns.next()?;
                columns.next()?;
                let is_name = !name.is_empty()
                    && name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
                (is_name && flags.chars().all(|c| c.is_ascii_lowercase())).then_some((name, default))
            })
            .collect();

        // types/config.ts: the `defaultUnifiedConfig` object literal.
        let form = repo_file("../frontend-web/src/types/config.ts");
        let start = form
            .find("export const defaultUnifiedConfig")
            .expect("defaultUnifiedConfig not found");
        let body = &form[start..];
        let body = &body[..body.find("\n});").expect("end of defaultUnifiedConfig")];
        let mut web: BTreeMap<&str, String> = BTreeMap::new();
        for line in body.lines() {
            let Some((name, value)) = line.trim().split_once(": ") else { continue };
            let value = value.trim_end_matches(',');
            // `lang || 'ja'` falls back to the literal.
            let value = value.rsplit("|| ").next().unwrap_or(value);
            let literal = if let Some(text) = value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
                text.to_string()
            } else if value == "true" || value == "false" {
                value.to_string()
            } else if let Ok(product) = value
                .split(" * ")
                .map(|factor| factor.parse::<u64>())
                .product::<Result<u64, _>>()
            {
                product.to_string()
            } else {
                continue;
            };
            web.insert(name, literal);
        }

        let mut compared = (0, 0);
        let mut mismatches = Vec::new();
        for (field, expected) in &rust {
            let upper = field.to_ascii_uppercase();
            let row = table
                .get(upper.as_str())
                .or_else(|| table.get(format!("FS_{upper}").as_str()));
            // `!code` / `!secret` rows are computed by the script, and an empty
            // default leaves the variable unset, which is the app's own default.
            if let Some(default) =
                row.filter(|default| !default.is_empty() && !default.starts_with('!'))
            {
                compared.0 += 1;
                if *default != expected && !differs_on_purpose(field, "setup table") {
                    mismatches.push(format!("async-setup.sh {field}: {default:?} != {expected:?}"));
                }
            }
            if let Some(value) = web.get(field.as_str()) {
                compared.1 += 1;
                if value != expected && !differs_on_purpose(field, "web form") {
                    mismatches.push(format!("types/config.ts {field}: {value:?} != {expected:?}"));
                }
            }
        }
        assert!(mismatches.is_empty(), "defaults differ from AppConfig::default():\n{}", mismatches.join("\n"));
        // The parsers above must keep finding the rows; a silent zero would pass.
        assert!(compared.0 >= 25, "only {} setup-table rows compared", compared.0);
        assert!(compared.1 >= 25, "only {} web-form fields compared", compared.1);
    }
}
