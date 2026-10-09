fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // Before anything else: its ffmpeg and whisper.cpp run as the same user,
    // and must not read its AI token from /proc/<pid>/environ
    // (security-review-2026-10-07.md SC-47).
    let undumpable = fs::common::process::forbid_inspection();
    fs::common::logging::init();
    if let Err(error) = undumpable {
        tracing::error!(%error, "the Whisper service could not make itself undumpable");
        std::process::exit(1);
    }
    // Its ffmpeg runs as a uid of its own, through the converter broker
    // (SC-18).
    fs::common::converter::use_broker();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    runtime.block_on(fs::workers::whisper_service::run())
}
