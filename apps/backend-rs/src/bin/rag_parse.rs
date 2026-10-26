//! The parser helper: one parse of an uploaded file per run, as the converter
//! user (`common::parse_helper` starts it, `common::parse_run` is what it does).

fn main() {
    // Before anything else: the file it reads is a stranger's, and what it
    // runs under must not be read from /proc/<pid>/environ.
    let undumpable = rag_core::process::forbid_inspection();
    if let Err(error) = undumpable {
        use std::io::Write;
        let _ = writeln!(std::io::stderr(), "the parser helper could not make itself undumpable: {error}");
        std::process::exit(1);
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(fs::entry::rag_parse_main(&args));
}
