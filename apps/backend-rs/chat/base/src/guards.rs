//! What the chat's confinement crate may not become: a reader of the environment
//! beyond the proxy variables, a crate that builds on more than the backend's
//! `rag-core`, a second way to start a program, a printer.
//!
//! What this crate held beyond these (the converters, the HTTP clients, the
//! input guard of ffmpeg, the log's setup) is `rag-core`'s now, and its guards
//! hold it (ai-chat-move-back-c11-2026-11-20.md lists each guard of the crate's
//! former file and where it went).
//!
//! Each rule is a function that reads one source (`*_findings`), held by a test
//! over the crate's sources and by a test of samples that break it in every way
//! the rule looks for (`the_guards_find_what_they_look_for`).

use crate::source_scan::{production_code, rust_sources};
use crate::source_tokens::alias_pairs;

/// Every source of the crate but this file (its words are the patterns) and the
/// readers of the tests, with its text. There are a good many: a test that found
/// none would pass on nothing.
fn sources() -> Vec<(String, String)> {
    let found: Vec<(String, String)> = rust_sources()
        .into_iter()
        .filter(|(rel, _)| rel != "src/guards.rs")
        .map(|(rel, path)| {
            let text = std::fs::read_to_string(&path).unwrap();
            (rel, text)
        })
        .collect();
    assert!(found.len() >= 4, "only {} sources were read: the guards find them wrongly", found.len());
    found
}

/// Whether `code` has `word` as a word of its own (not the start or the end of
/// a longer name: `environ` is not in `environment_names`).
fn has_word(code: &str, word: &str) -> bool {
    let ident = |c: char| c.is_ascii_alphanumeric() || c == '_';
    code.match_indices(word).any(|(at, _)| {
        !code[..at].chars().next_back().is_some_and(ident) && !code[at + word.len()..].chars().next().is_some_and(ident)
    })
}

/// The aliases `text` makes of one of `names` (`use std::env as e`): a name
/// that a rule looks for, under a name it does not. `Err`: the source is not
/// Rust's tokens.
fn aliases_of(text: &str, names: &[&str]) -> Vec<String> {
    match alias_pairs(text) {
        Ok(pairs) => pairs.into_iter().filter(|(named, _)| names.contains(&named.as_str())).map(|(named, alias)| format!("aliases `{named}` as `{alias}`")).collect(),
        Err(error) => vec![format!("is not Rust's tokens: {error}")],
    }
}

/// What of `text` (the source `rel`) reads the environment beyond `env.rs`.
fn environment_findings(rel: &str, text: &str) -> Vec<String> {
    let mut found = Vec::new();
    if rel != "src/env.rs" {
        found.extend(aliases_of(text, &["env", "var", "var_os", "vars", "vars_os", "set_var", "remove_var", "getenv", "secure_getenv", "environ", "env_raw", "environment_matching", "environment_names"]));
    }
    for (n, code) in production_code(text) {
        let mut said = |what: String| found.push(format!("{rel}:{}: {what}: {}", n + 1, code.trim()));
        if rel != "src/env.rs" {
            let std_env = code.match_indices("std::env::").any(|(at, _)| !code[at..].starts_with("std::env::temp_dir()"));
            if std_env || code.contains("use std::env") {
                said("names `std::env`".to_string());
            }
            for read in ["env::var", "env::{", "set_var", "remove_var", "var_os", "vars_os", "env_raw", "environment_matching", "environment_names"] {
                if has_word(&code, read) || code.contains(read) && read.contains("::") {
                    said(format!("reads the environment itself (`{read}`)"));
                }
            }
        }
        for read in ["getenv", "secure_getenv", "environ", "__environ"] {
            if has_word(&code, read) {
                said(format!("reads the environment through libc (`{read}`)"));
            }
        }
    }
    found
}

/// Of the environment this crate reads the proxy variables, by name, and only in
/// `env.rs` (`proxy_variable`, which asks the backend's `rag_core::env`). The
/// stdio MCP servers' names are the server's to read (`environment_names`), and
/// the converters' (`environment_matching`) are `rag-core`'s.
#[test]
fn the_base_reads_the_environment_only_in_env() {
    let mut found = Vec::new();
    for (rel, text) in sources() {
        found.extend(environment_findings(&rel, &text));
    }
    assert!(found.is_empty(), "the crate reads the environment beyond `env`:\n{}", found.join("\n"));
}

/// The dependencies of the manifest's sections (`[dependencies]`,
/// `[dev-dependencies]`, ..., and a table of one, `[dependencies.name]`): their
/// names and what each says (the rest of its line, or the lines of its table).
fn dependencies(manifest: &str) -> Vec<(String, String)> {
    enum At {
        Elsewhere,
        List,
        Table(usize),
    }
    let mut found: Vec<(String, String)> = Vec::new();
    let mut at = At::Elsewhere;
    for line in manifest.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with('#')) {
        if line.starts_with('[') {
            let header = line.trim_matches(['[', ']']);
            at = match header.split_once("dependencies.") {
                Some((_, name)) => {
                    found.push((name.to_string(), String::new()));
                    At::Table(found.len() - 1)
                }
                None if header.ends_with("dependencies") => At::List,
                None => At::Elsewhere,
            };
            continue;
        }
        match at {
            At::List => {
                if let Some((name, rest)) = line.split_once('=') {
                    found.push((name.trim().to_string(), rest.trim().to_string()));
                }
            }
            At::Table(index) => {
                found[index].1.push_str(line);
                found[index].1.push('\n');
            }
            At::Elsewhere => {}
        }
    }
    found
}

/// The crate builds on the backend's `rag-core` and on none of AI-Router's and
/// of the chat's other crates (the harness builds on it, not it on the harness):
/// the one dependency by a path is `rag-core`'s.
#[test]
fn the_base_builds_on_rag_core_and_no_other_crate_of_the_chats() {
    let manifest = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml")).unwrap();
    let read = dependencies(&manifest);
    assert!(read.iter().any(|(name, _)| name == "libc") && read.iter().any(|(name, _)| name == "rag-core"), "the manifest's dependencies are not read: {read:?}");
    for (name, rest) in &read {
        let package = rest.split("package").nth(1).and_then(|rest| rest.split('"').nth(1)).unwrap_or(name);
        assert!(!(rest.contains("git") || rest.contains("path") && package != "rag-core"), "{name} is read by a path or from a repository: {rest}");
        assert!(!package.starts_with("ai-") && !package.starts_with("ai_") && package != "llm-wire" && package != "llm_wire", "the crate builds on {package}");
    }
    let samples = dependencies("[dependencies]\nlibc = \"0.2\"\n[dev-dependencies.ai-router-core]\npath = \"x\"\n[features]\nx = []\n");
    assert_eq!(samples.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), ["libc", "ai-router-core"]);
    assert!(samples[1].1.contains("path"), "{samples:?}");
}

/// What of `text` (the source `rel`) starts a program: none does. A program is
/// started through `rag_core::converter` (a uid of its own, no network, an
/// emptied environment, a workspace); the confinement helpers of this crate
/// that need one (`setpriv`) are in its tests.
fn program_findings(rel: &str, text: &str) -> Vec<String> {
    let mut found = aliases_of(text, &["Command", "process"]);
    for (n, code) in production_code(text) {
        for start in ["Command::new(", "Command::from(", "Command as", "libc::exec", "libc::fork", "libc::vfork", "posix_spawn", "libc::system(", "libc::clone("] {
            if code.contains(start) {
                found.push(format!("{rel}:{}: starts a program (`{start}`): {}", n + 1, code.trim()));
            }
        }
    }
    found
}

#[test]
fn a_program_is_started_through_rag_cores_converter_alone() {
    let mut found = Vec::new();
    for (rel, text) in sources() {
        found.extend(program_findings(&rel, &text));
    }
    assert!(found.is_empty(), "start a program through rag_core::converter (SR-44):\n{}", found.join("\n"));
}

/// What of `text` (the source `rel`) prints.
fn print_findings(rel: &str, text: &str) -> Vec<String> {
    let mut found = aliases_of(text, &["print", "println", "eprint", "eprintln", "dbg", "stdout", "stderr"]);
    for (n, code) in production_code(text) {
        let tight: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        for print in ["print!", "println!", "dbg!", "io::stdout", "io::stderr", "libc::printf"] {
            if tight.contains(print) {
                found.push(format!("{rel}:{}: prints (`{print}`): {}", n + 1, code.trim()));
            }
        }
    }
    found
}

/// The crate prints nothing: it logs through tracing, which the binary installs.
#[test]
fn the_base_prints_nothing() {
    let mut found = Vec::new();
    for (rel, text) in sources() {
        found.extend(print_findings(&rel, &text));
    }
    assert!(found.is_empty(), "log through tracing:\n{}", found.join("\n"));
}

/// Each rule finds every form it looks for, an alias's too, and lets the
/// sources it allows be.
#[test]
fn the_guards_find_what_they_look_for() {
    type Finder = fn(&str, &str) -> Vec<String>;
    let broken: &[(Finder, &str, &str)] = &[
        (environment_findings, "src/mcp_confine.rs", "use std::env as e;\nfn f() { e::var(\"X\"); }"),
        (environment_findings, "src/mcp_confine.rs", "use std::{env as e};\nfn f() { e::args(); }"),
        (environment_findings, "src/mcp_confine.rs", "fn f() { std::env::var(\"X\"); }"),
        (environment_findings, "src/mcp_confine.rs", "fn f() { ::std::env::vars_os(); }"),
        (environment_findings, "src/mcp_confine.rs", "use std::env::{var};\nfn f() { var(\"X\"); }"),
        (environment_findings, "src/mcp_confine.rs", "fn f() { unsafe { libc::getenv(c\"X\".as_ptr()) }; }"),
        (environment_findings, "src/mcp_confine.rs", "fn f() { rag_core::env::env_raw(\"X\"); }"),
        (environment_findings, "src/mcp_confine.rs", "use rag_core::env::env_raw as read_it;\nfn f() { read_it(\"X\"); }"),
        (program_findings, "src/mcp_confine.rs", "fn f() { std::process::Command::new(\"sh\"); }"),
        (program_findings, "src/mcp_confine.rs", "use std::process::Command as Cmd;\nfn f() { Cmd::new(\"sh\"); }"),
        (program_findings, "src/mcp_confine.rs", "fn f() { tokio::process::Command::from(c); }"),
        (program_findings, "src/mcp_confine.rs", "fn f() { unsafe { libc::fork() }; }"),
        (print_findings, "src/mcp_confine.rs", "fn f() { println!(\"x\"); }"),
        (print_findings, "src/mcp_confine.rs", "fn f() { eprintln!(\"x\"); }"),
        (print_findings, "src/mcp_confine.rs", "fn f() { dbg!(x); }"),
        (print_findings, "src/mcp_confine.rs", "use std::println as say;\nfn f() { say!(\"x\"); }"),
        (print_findings, "src/mcp_confine.rs", "fn f() { let _ = std::io::stderr(); }"),
    ];
    for (finder, rel, source) in broken {
        assert!(!finder(rel, source).is_empty(), "{rel}: {source:?} got past");
    }
    let quiet: &[(Finder, &str, &str)] = &[
        (environment_findings, "src/env.rs", "pub(crate) fn proxy_variable(name: &str) -> Option<String> { rag_core::env::env_raw(name) }"),
        (environment_findings, "src/mcp_confine.rs", "fn f() { let b = std::env::temp_dir(); }"),
        (environment_findings, "src/mcp_confine.rs", "// std::env::var(\"X\")\nfn f() { let a = \"env::var\"; let environment = 1; }"),
        (program_findings, "src/mcp_confine.rs", "#[cfg(test)]\nmod tests { fn t() { std::process::Command::new(\"sh\"); } }"),
        (print_findings, "src/mcp_confine.rs", "#[cfg(test)]\nmod tests { fn t() { println!(\"x\"); } }"),
    ];
    for (finder, rel, source) in quiet {
        assert_eq!(finder(rel, source), Vec::<String>::new(), "{rel}: {source:?} was found");
    }
    assert!(has_word("libc::getenv(x)", "getenv") && !has_word("environment_names()", "environ") && !has_word("my_getenv()", "getenv"));
}
