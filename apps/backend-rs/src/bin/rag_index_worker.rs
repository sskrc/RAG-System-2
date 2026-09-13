fn main() {
    fs::common::logging::init();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to build Tokio runtime");

    if let Err(error) = runtime.block_on(fs::workers::rag_index_worker::run()) {
        tracing::error!(%error, "RAG index worker exited with error");
        std::process::exit(1);
    }
}
