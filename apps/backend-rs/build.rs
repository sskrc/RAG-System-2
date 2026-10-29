//! The commit this backend is built from, for the version it reports
//! (common/build_version.rs, build-version-2026-10-29.md). The setup passes it
//! in the environment: the container's tree has no git, and the host wrote
//! scripts/build-info.sh's lines into the archive (setup/container/60-builds.sh).
//! Cargo compares those by value, so a setup run again on the same commit
//! compiles nothing. Elsewhere (dev, CI, a cargo run by hand) the same script
//! reads the tree's git.

use std::path::Path;
use std::process::Command;

const KEYS: [&str; 3] = ["RAG_BUILD_COMMIT", "RAG_BUILD_COMMITTED_AT", "RAG_BUILD_DIRTY"];

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    for key in KEYS {
        println!("cargo:rerun-if-env-changed={key}");
    }
    let lines: Vec<String> = if std::env::var_os(KEYS[0]).is_some() {
        KEYS.iter().map(|key| format!("{key}={}", std::env::var(key).unwrap_or_default())).collect()
    } else {
        from_git()
    };
    for key in KEYS {
        let value = lines.iter().find_map(|line| line.strip_prefix(key)?.strip_prefix('=')).unwrap_or_default();
        println!("cargo:rustc-env={key}={value}");
    }
}

/// The script's lines, with the files that change them watched; none (the
/// version without a commit) when the tree has no git to read.
fn from_git() -> Vec<String> {
    let manifest = std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR");
    let root = Path::new(&manifest).join("../..");
    if !root.join(".git").exists() {
        println!("cargo:warning=no RAG_BUILD_COMMIT and no git in {}: the version has no commit", root.display());
        return Vec::new();
    }
    let script = root.join("scripts/build-info.sh");
    let run = |args: &[&str]| -> Result<String, String> {
        let out = Command::new("bash").arg(&script).args(args).output().map_err(|err| err.to_string())?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
        }
    };
    match run(&[]).and_then(|lines| Ok((lines, run(&["--watch"])?))) {
        Ok((lines, watch)) => {
            for path in watch.lines() {
                println!("cargo:rerun-if-changed={path}");
            }
            lines.lines().map(str::to_owned).collect()
        }
        Err(err) => {
            println!("cargo:warning=scripts/build-info.sh failed, the version has no commit: {err}");
            Vec::new()
        }
    }
}
