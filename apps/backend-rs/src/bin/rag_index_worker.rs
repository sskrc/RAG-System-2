fn main() {
    // Before anything else: the programs this worker starts on uploaded files
    // run as the same user, and must not read its keys from
    // /proc/<pid>/environ (security-review-2026-10-06.md SR-38).
    let undumpable = fs::workers::rag_index_worker::forbid_inspection();
    fs::common::logging::init();
    if let Err(error) = undumpable {
        tracing::error!(%error, "RAG index worker could not make itself undumpable");
        std::process::exit(1);
    }
    // Its ffmpeg, ffprobe, pdftotext and soffice run as a uid of their own,
    // through the converter broker (security-review-2026-10-07.md SC-18).
    fs::common::converter::use_broker();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to build Tokio runtime");

    if let Err(error) = runtime.block_on(fs::workers::rag_index_worker::run()) {
        tracing::error!(%error, "RAG index worker exited with error");
        std::process::exit(1);
    }
}
